"""User account lifecycle routes backed by local identity."""

from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies import require_admin, require_fresh_exact_admin
from app.core.config import get_settings
from app.core.database import get_db
from app.systems.access.identity.session_revocation import revoke_user_sessions
from app.systems.access.policy.access_notifications import (
    AccessSnapshot,
    notify_access_changes,
    snapshot_access,
)
from app.systems.access.users.coordination import (
    ProfileValidationError,
    advance_token_cutoff,
    apply_profile_update,
    commit,
    conflict,
    end_owner_offer,
    ensure_projected_admin_remains,
    forbidden,
    leave_groups,
    lock_membership_groups,
    lock_user,
    not_found,
    organization_member,
    protect_owners,
    refuse_account_details,
    require_user_patch,
    shares_another_organization,
)
from app.systems.access.users.directory import directory_membership, membership_view
from app.systems.access.users.eligibility import is_established_user
from app.systems.access.users.membership import is_platform_operator, refused_as_member
from app.systems.access.users.models import Membership, User, UserRole, UserStatus
from app.systems.access.users.organization_sessions import clear_active_organization
from app.systems.access.users.outcomes import record_outcome
from app.systems.access.users.outcomes import record_security_event as _record_security_event
from app.systems.access.users.schemas import UserResponse, UserUpdate
from app.systems.comms.realtime.grants import lock_projection, revoke_stale
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.licensing.limits import require_person
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.security_policy import apply_role_mfa_episode
from app.systems.openview.worksheets.leave import opening_count, record_opened

router = APIRouter(prefix="/users", tags=["users"])
AdminUser = Annotated[User, Depends(require_admin)]


def _record_outcome(
    db: Session, event_type: str, outcome: SecurityEventOutcome, operation_id: UUID,
    actor_id: UUID, target_id: UUID, reason: str | None = None,
    *, metadata: dict[str, Any] | None = None,
) -> None:
    # Reads `_record_security_event` here at call time, so a test can replace either one.
    record_outcome(db, event_type, outcome, operation_id, actor_id, target_id, reason,
                   metadata=metadata, record=_record_security_event)


@router.patch("/{user_id}", response_model=UserResponse)
def update_user(
    user_id: UUID,
    payload: UserUpdate,
    admin: AdminUser,
    db: Annotated[Session, Depends(get_db)],
) -> UserResponse:
    cloud = get_settings().deployment_mode == "cloud"
    require_user_patch(payload)
    lock_projection(db)
    admin = require_fresh_exact_admin(db, admin.id, serialize_admin_changes=True)
    actor_id = admin.id
    if cloud and payload.model_fields_set & {"username", "display_name", "job_title"}:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")
    membership_groups = (
        lock_membership_groups(db, user_id) if payload.role == UserRole.ADMIN else {}
    )
    user = lock_user(db, user_id)
    membership = organization_member(db, user)
    if (
        payload.status == UserStatus.DISABLED
        or (
            payload.role is not None
            and payload.role != UserRole.ADMIN
            and membership.role == UserRole.ADMIN.value
        )
        or payload.expires_at is not None
    ):
        protect_owners(db, user)
    if (not cloud and shares_another_organization(db, user)
            and not is_platform_operator(db, actor_id)):
        if payload.model_fields_set & {"username", "display_name", "job_title"}:
            refuse_account_details(db)
        if payload.status is not None:
            return _change_membership_status(db, user, membership, payload, actor_id)
    target_id = user.id
    if not cloud and user.is_deleted:
        raise conflict("User is deleted")
    if payload.status == UserStatus.DISABLED and (
        membership.status if cloud else user.status
    ) == UserStatus.PENDING.value:
        raise conflict("Pending invitations cannot be disabled")
    role_change_requested = payload.role is not None and payload.role != membership.role
    destination_role = payload.role.value if payload.role is not None else membership.role
    if role_change_requested and membership.role == UserRole.GUEST.value:
        db.rollback()
        raise conflict("A guest keeps the guest role; invite a member instead")
    destination_status = (
        payload.status.value
        if payload.status is not None
        else (membership.status if cloud else user.status)
    )
    if payload.status == UserStatus.ACTIVE and not is_established_user(membership):
        raise conflict("Unaccepted invitations require verified acceptance")
    if payload.status == UserStatus.ACTIVE and (
        membership.status == UserStatus.DISABLED.value
        if cloud else UserStatus.DISABLED.value in (user.status, membership.status)
    ):
        require_person(db, destination_role if cloud else membership.role)  # editions.md ED-3
    if (
        payload.status is not None
        or role_change_requested
        or "expires_at" in payload.model_fields_set
    ):
        ensure_projected_admin_remains(
            db,
            user,
            membership,
            destination_role=destination_role,
            destination_status=destination_status,
            destination_expires_at=(
                payload.expires_at
                if "expires_at" in payload.model_fields_set
                else membership.expires_at
            ),
            expiry_requested="expires_at" in payload.model_fields_set,
        )
    before = (
        snapshot_access(db, (user,))
        if role_change_requested or (cloud and payload.status is not None)
        else None
    )
    if role_change_requested:
        apply_role_mfa_episode(db, membership, destination_role)
    try:
        apply_profile_update(db, user, membership, payload, destination_role=destination_role)
    except ProfileValidationError as error:
        db.rollback()
        raise conflict(str(error)) from error
    if cloud:
        membership.performed_by = actor_id
    else:
        user.performed_by = actor_id
    if (
        role_change_requested
        or payload.status is not None
        or "expires_at" in payload.model_fields_set
    ):
        end_owner_offer(membership)
    if role_change_requested and destination_role == UserRole.ADMIN.value:
        leave_groups(db, user, membership_groups, actor_id)
    if cloud and payload.status is not None:
        membership.role = destination_role
        return _commit_membership_status(db, user, membership, destination_status, actor_id, before)
    if payload.status == UserStatus.ACTIVE:
        return _activate_user(
            db,
            user,
            membership,
            actor_id=actor_id,
            target_id=target_id,
            payload=payload,
            destination_role=destination_role,
            before=before,
        )
    if payload.status == UserStatus.DISABLED:
        return _disable_user(
            db,
            user,
            membership,
            actor_id=actor_id,
            target_id=target_id,
            payload=payload,
            destination_role=destination_role,
            before=before,
        )
    membership.role = destination_role
    if payload.username is not None:
        user.username = payload.username
    notify_access_changes(db, before)
    revoke_stale(db)
    commit(db, "Username unavailable")
    return membership_view(user, membership)


def _change_membership_status(
    db: Session, user: User, membership: Membership, payload: UserUpdate, actor_id: UUID
) -> UserResponse:
    """Disable or re-enable the person in this organization only (shared accounts)."""
    if payload.status == UserStatus.ACTIVE and not is_established_user(membership):
        raise conflict("Unaccepted invitations require verified acceptance")
    if payload.status == UserStatus.ACTIVE and membership.status == UserStatus.DISABLED.value:
        require_person(db, membership.role)  # edition limit (spec editions.md ED-3)
    if payload.status == UserStatus.DISABLED and membership.status == UserStatus.PENDING.value:
        raise conflict("Pending invitations cannot be disabled")
    destination_status = payload.status.value if payload.status is not None else membership.status
    ensure_projected_admin_remains(
        db,
        user,
        membership,
        destination_role=membership.role,
        destination_status=destination_status,
    )
    before = snapshot_access(db, (user,))
    return _commit_membership_status(db, user, membership, destination_status, actor_id, before)


def _commit_membership_status(
    db: Session, user: User, membership: Membership, destination_status: str,
    actor_id: UUID, before: AccessSnapshot | None,
) -> UserResponse:
    opening = opening_count(db, user.id) if destination_status == UserStatus.DISABLED else 0
    membership.status = destination_status
    membership.performed_by = actor_id
    end_owner_offer(membership)
    if (
        get_settings().deployment_mode == "cloud"
        and destination_status == UserStatus.DISABLED
    ):
        clear_active_organization(db, user.id, membership.org_id)
    notify_access_changes(db, before)
    revoke_stale(db)
    commit(db, "Unable to update membership")
    record_opened(db, opening, "membership_disabled", actor_id, user.id, _record_outcome)
    return membership_view(user, membership)


def remove_membership(
    db: Session, user: User, membership: Membership, actor_id: UUID
) -> Response:
    """End a membership of this organization only; the caller decides who may do it."""

    ensure_projected_admin_remains(
        db, user, membership,
        destination_role=membership.role, destination_status=membership.status,
        destination_deleted=True,
    )
    before, opening = snapshot_access(db, (user,)), opening_count(db, user.id)
    cloud = get_settings().deployment_mode == "cloud"
    if cloud:
        membership.former_email = user.email
        membership.former_name = (
            user.display_name if membership.invitation_accepted_at is not None else None
        )
        clear_active_organization(db, user.id, membership.org_id)
    end_owner_offer(membership)
    membership.is_deleted, membership.deleted_at = True, datetime.now(UTC)
    membership.performed_by = actor_id
    notify_access_changes(db, before)
    revoke_stale(db)
    commit(db, "Unable to remove membership")
    if cloud:
        forget_cached_state()  # one person less can end the read-only state (P5)
    record_opened(db, opening, "membership_removed", actor_id, user.id, _record_outcome)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _remove_membership(db: Session, user: User, membership: Membership, actor_id: UUID) -> Response:
    if user.id == actor_id:
        raise forbidden("You cannot remove yourself")
    return remove_membership(db, user, membership, actor_id)


def _activate_user(
    db: Session,
    user: User,
    membership: Membership,
    *,
    actor_id: UUID,
    target_id: UUID,
    payload: UserUpdate,
    destination_role: str,
    before: AccessSnapshot | None,
) -> UserResponse:
    operation_id = uuid7()
    _record_outcome(
        db, "user.authentication_activation", SecurityEventOutcome.ATTEMPT,
        operation_id, actor_id, target_id,
    )
    try:
        ensure_projected_admin_remains(
            db, user, membership,
            destination_role=destination_role, destination_status=UserStatus.ACTIVE.value,
        )
        membership.role = destination_role
        if payload.username is not None:
            user.username = payload.username
        user.status = UserStatus.ACTIVE.value
        notify_access_changes(db, before)
        revoke_stale(db)
        commit(db, "Username unavailable")
    except HTTPException as error:
        if db.in_transaction():
            db.rollback()
        _record_outcome(
            db, "user.authentication_activation", SecurityEventOutcome.PARTIAL,
            operation_id, actor_id, target_id, "local activation finalization failed",
        )
        raise error
    _record_outcome(
        db, "user.authentication_activation", SecurityEventOutcome.SUCCESS,
        operation_id, actor_id, target_id,
    )
    return membership_view(user, membership)


def _disable_user(
    db: Session,
    user: User,
    membership: Membership,
    *,
    actor_id: UUID,
    target_id: UUID,
    payload: UserUpdate,
    destination_role: str,
    before: AccessSnapshot | None,
) -> UserResponse:
    operation_id, opening = uuid7(), opening_count(db, user.id)
    _record_outcome(
        db, "user.authentication_disable", SecurityEventOutcome.ATTEMPT,
        operation_id, actor_id, target_id,
    )
    membership.role = destination_role
    if payload.username is not None:
        user.username = payload.username
    user.status = UserStatus.DISABLED.value
    advance_token_cutoff(user)
    revoke_user_sessions(db, user.id, except_session_id=None)
    try:
        notify_access_changes(db, before)
        revoke_stale(db)
        commit(db, "Username unavailable")
    except HTTPException as error:
        _record_outcome(
            db, "user.authentication_disable", SecurityEventOutcome.FAILURE,
            operation_id, actor_id, target_id, "local disable finalization failed",
        )
        raise error
    _record_outcome(
        db, "user.authentication_disable", SecurityEventOutcome.SUCCESS,
        operation_id, actor_id, target_id,
    )
    record_opened(db, opening, "account_disabled", actor_id, target_id, _record_outcome)
    return membership_view(user, membership)


@router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_user(
    user_id: UUID,
    admin: AdminUser,
    db: Annotated[Session, Depends(get_db)],
) -> Response:
    lock_projection(db)
    admin = require_fresh_exact_admin(db, admin.id, serialize_admin_changes=True)
    actor_id = admin.id
    user = lock_user(db, user_id)
    membership = organization_member(db, user)
    protect_owners(db, user)
    if get_settings().deployment_mode == "cloud" or (
        shares_another_organization(db, user) and not is_platform_operator(db, actor_id)
    ):
        return _remove_membership(db, user, membership, actor_id)
    target_id = user.id
    if user.is_deleted:
        raise conflict("User is already deleted")
    if target_id == actor_id:
        raise forbidden("You cannot delete your own account")
    ensure_projected_admin_remains(
        db,
        user,
        membership,
        destination_role=membership.role,
        destination_status=user.status,
        destination_deleted=True,
    )
    operation_id, opening = uuid7(), opening_count(db, user.id)
    user.is_deleted = True
    user.deleted_at = datetime.now(UTC)
    if user.status != UserStatus.PENDING.value:
        user.status = UserStatus.DISABLED.value
    advance_token_cutoff(user)
    revoke_user_sessions(db, user.id, except_session_id=None)
    _record_outcome(
        db, "user.authentication_disable", SecurityEventOutcome.ATTEMPT,
        operation_id, actor_id, target_id,
    )
    try:
        revoke_stale(db)
        commit(db, "Unable to delete user")
    except HTTPException as error:
        _record_outcome(
            db, "user.authentication_disable", SecurityEventOutcome.FAILURE,
            operation_id, actor_id, target_id, "local delete finalization failed",
        )
        raise error
    _record_outcome(
        db, "user.authentication_disable", SecurityEventOutcome.SUCCESS,
        operation_id, actor_id, target_id,
    )
    record_opened(db, opening, "account_deleted", actor_id, target_id, _record_outcome)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{user_id}/restore", response_model=UserResponse)
def restore_user(
    user_id: UUID,
    admin: AdminUser,
    db: Annotated[Session, Depends(get_db)],
) -> UserResponse:
    lock_projection(db)
    admin = require_fresh_exact_admin(db, admin.id, serialize_admin_changes=True)
    actor_id = admin.id
    user = lock_user(db, user_id)
    membership = directory_membership(db, user.id)
    if membership is None:
        raise not_found("User")
    target_id = user.id
    cloud = get_settings().deployment_mode == "cloud"
    if not membership.is_deleted and (cloud or not user.is_deleted):
        raise conflict("User is not deleted")
    if cloud and membership.performed_by == user.id:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "person_left",
                "message": "This person left the organization. Invite them again.",
            },
        )
    if not is_established_user(membership):
        raise conflict("Unaccepted invitations cannot be restored")
    if refused_as_member(db, target_id) or (cloud and user.is_deleted):
        db.rollback()
        raise conflict("This person cannot be invited right now")
    require_person(db, membership.role)  # edition limit (spec editions.md ED-3)
    if not user.is_deleted:
        before = snapshot_access(db, (user,))
        membership.is_deleted, membership.deleted_at = False, None
        membership.status, membership.performed_by = UserStatus.ACTIVE.value, actor_id
        end_owner_offer(membership)
        if cloud:
            membership.former_email = None
            membership.former_name = None
        notify_access_changes(db, before)
        commit(db, "Unable to restore membership")
        return membership_view(user, membership)
    if not is_platform_operator(db, actor_id):
        db.rollback()
        raise conflict("Only the installation owner can restore a deleted account")
    operation_id = uuid7()
    _record_outcome(
        db, "user.authentication_restore", SecurityEventOutcome.ATTEMPT,
        operation_id, actor_id, target_id,
    )
    try:
        ensure_projected_admin_remains(
            db,
            user,
            membership,
            destination_role=membership.role,
            destination_status=UserStatus.ACTIVE.value,
        )
        user.is_deleted = False
        user.deleted_at = None
        user.status = UserStatus.ACTIVE.value
        commit(db, "Unable to restore user")
    except HTTPException as error:
        if db.in_transaction():
            db.rollback()
        _record_outcome(
            db, "user.authentication_restore", SecurityEventOutcome.PARTIAL,
            operation_id, actor_id, target_id, "local restore finalization failed",
        )
        raise error
    _record_outcome(
        db, "user.authentication_restore", SecurityEventOutcome.SUCCESS,
        operation_id, actor_id, target_id,
    )
    return membership_view(user, membership)
