"""Administrator list, approve and decline operations for organization join requests."""

from datetime import datetime
from typing import cast
from uuid import UUID

from fastapi import HTTPException, Response, status
from sqlalchemy import exists, select
from sqlalchemy.orm import Session

from app.common.dependencies.auth import (
    CurrentIdentity,
    lock_administrator_changes,
    require_fresh_exact_admin,
)
from app.core.base_model import utc_now
from app.systems.access.identity.mfa_observations import initialize_observation
from app.systems.access.invite_links.links import (
    lock_organization,
    lock_users,
    no_store_error,
    record_invite_event,
    require_admin_actor,
)
from app.systems.access.invite_links.models import (
    JoinRequestStatus,
    OrganizationInviteLink,
    OrganizationJoinRequest,
)
from app.systems.access.invite_links.schemas import (
    InviteLinkRole,
    JoinReason,
    JoinRequestItem,
    JoinRequestListResponse,
)
from app.systems.access.policy.access_notifications import notify_access_changes, snapshot_access
from app.systems.access.policy.models import Group
from app.systems.access.users.coordination import (
    commit,
    end_owner_offer,
    leave_groups,
    lock_membership_groups,
)
from app.systems.access.users.display_names import user_display_name
from app.systems.access.users.eligibility import is_active_account, is_active_membership
from app.systems.access.users.membership import (
    bound_organization,
    organization_membership,
    refused_as_member,
)
from app.systems.access.users.models import (
    Membership,
    PlatformOperator,
    User,
    UserRole,
    UserStatus,
)
from app.systems.comms.realtime.grants import lock_projection, revoke_stale
from app.systems.manage.licensing import usage
from app.systems.manage.licensing.editions import Limit
from app.systems.manage.licensing.limits import edition_limit
from app.systems.manage.licensing.state import current_state
from app.systems.manage.workspace.security_policy import accepted_mfa_episode
from app.systems.platform.scheduling.notification_creation import notify_invitation_accepted

MAX_JOIN_REQUESTS_LIST = 200


def _request_not_found() -> HTTPException:
    return HTTPException(
        status.HTTP_404_NOT_FOUND,
        detail="Join request not found",
        headers={"Cache-Control": "no-store"},
    )


def _request_ended() -> HTTPException:
    return no_store_error(
        status.HTTP_409_CONFLICT,
        "request_ended",
        "This request is not waiting anymore.",
    )


def require_join_room(
    db: Session,
    *,
    role: str,
    existing: Membership | None,
    now: datetime,
    for_approval: bool,
) -> None:
    """Check seat or guest room under the caller's organization lock."""

    guest = role == UserRole.GUEST.value
    limit = Limit.GUESTS if guest else Limit.SEATS
    state = current_state(db)
    allowed = state.terms.limits.get(limit)
    if allowed is None:
        return
    already_counted = bool(
        existing is not None
        and not existing.is_deleted
        and (existing.role == UserRole.GUEST.value) == guest
        and existing.status in (UserStatus.ACTIVE.value, UserStatus.PENDING.value)
        and (existing.expires_at is None or existing.expires_at > now)
    )
    if already_counted:
        return
    if usage.people(db, guests=guest) + 1 > allowed:
        db.rollback()
        if for_approval:
            err = edition_limit(limit, allowed, state.terms.name)
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=err.detail,
                headers={"Cache-Control": "no-store"},
            )
        raise no_store_error(
            status.HTTP_409_CONFLICT, "organization_full", "This organization is full."
        )


def activate_link_membership(
    db: Session,
    *,
    org_id: UUID,
    target: User,
    existing: Membership | None,
    membership_groups: dict[UUID, Group],
    role: str,
    sponsor_user_id: UUID | None,
    guest_access_ends_at: datetime | None,
    actor_id: UUID,
    now: datetime,
    notify_admins_joined: bool,
) -> Membership:
    """Create or reactivate a membership using the accepted-invitation lifecycle rules."""

    before = snapshot_access(db, (target,))
    membership = existing or Membership(org_id=org_id, user_id=target.id)
    clear_groups = existing is not None and (
        existing.is_deleted
        or existing.status == UserStatus.DISABLED.value
        or (existing.role == UserRole.GUEST.value and role == UserRole.MEMBER.value)
    )
    if existing is not None and existing.is_deleted:
        membership.worksheets_released_at = now
    membership.role = role
    membership.status = UserStatus.ACTIVE.value
    membership.sponsor_user_id = sponsor_user_id if role == UserRole.GUEST.value else None
    membership.expires_at = guest_access_ends_at if role == UserRole.GUEST.value else None
    membership.invitation_sent_at = None
    membership.invitation_email_due_at = None
    membership.provider_invitation_operation_id = None
    membership.invitation_accepted_at = now
    membership.mfa_required_since = None
    membership.is_deleted = False
    membership.deleted_at = None
    membership.former_email = None
    membership.former_name = None
    membership.performed_by = actor_id
    end_owner_offer(membership)
    db.add(membership)
    db.flush()
    accepted_mfa_episode(db, membership, now)
    if clear_groups:
        leave_groups(db, target, membership_groups, actor_id)
    initialize_observation(db, target.id)
    if notify_admins_joined:
        notify_invitation_accepted(db, target, None)
    notify_access_changes(db, before)
    revoke_stale(db)
    return membership


def list_join_requests(db: Session, identity: CurrentIdentity) -> JoinRequestListResponse:
    org_id = bound_organization(db)
    require_fresh_exact_admin(db, identity.user.id)
    rows = db.execute(
        select(OrganizationJoinRequest, User)
        .join(User, User.id == OrganizationJoinRequest.user_id)
        .where(
            OrganizationJoinRequest.org_id == org_id,
            OrganizationJoinRequest.status == JoinRequestStatus.WAITING.value,
            OrganizationJoinRequest.is_deleted.is_(False),
            User.is_deleted.is_(False),
            ~exists().where(PlatformOperator.user_id == OrganizationJoinRequest.user_id),
        )
        .order_by(OrganizationJoinRequest.created_at.asc(), OrganizationJoinRequest.id.asc())
        .limit(MAX_JOIN_REQUESTS_LIST)
    ).all()
    items = [
        JoinRequestItem(
            id=req.id,
            name=user_display_name(user.display_name, user.username),
            email=user.email,
            role=cast(InviteLinkRole, req.role),
            note=req.note,
            reason=cast(JoinReason, req.reason),
            created_at=req.created_at,
        )
        for req, user in rows
    ]
    return JoinRequestListResponse(items=items)


def _resolve_sponsor(
    db: Session,
    users: dict[UUID, User],
    *,
    preferred_id: UUID | None,
    fallback_id: UUID,
    org_id: UUID,
    now_value: datetime,
) -> UUID:
    if preferred_id is not None and preferred_id in users:
        preferred = users[preferred_id]
        membership = organization_membership(db, preferred_id, fresh=True)
        if (
            membership is not None
            and membership.org_id == org_id
            and membership.role != UserRole.GUEST.value
            and is_active_account(db, preferred, now=now_value)
            and is_active_membership(preferred, membership, now=now_value)
        ):
            return preferred_id
    return fallback_id


def approve_join_request(
    db: Session, identity: CurrentIdentity, request_id: UUID
) -> Response:
    actor_id = identity.user.id
    org_id = bound_organization(db)
    hint = db.execute(
        select(
            OrganizationJoinRequest.user_id,
            OrganizationJoinRequest.link_id,
            OrganizationJoinRequest.sponsor_user_id,
        ).where(
            OrganizationJoinRequest.org_id == org_id,
            OrganizationJoinRequest.id == request_id,
            OrganizationJoinRequest.is_deleted.is_(False),
        )
    ).one_or_none()
    if hint is None:
        raise _request_not_found()
    target_id, link_id, sponsor_hint_id = hint
    lock_projection(db)
    lock_administrator_changes(db, exclusive=True)
    membership_groups = lock_membership_groups(db, target_id)
    users = lock_users(db, (actor_id, target_id, sponsor_hint_id))
    org = lock_organization(db, org_id)
    require_admin_actor(db, users, actor_id, org.id, identity.session_id)
    db.scalar(
        select(OrganizationInviteLink.id)
        .where(
            OrganizationInviteLink.org_id == org.id,
            OrganizationInviteLink.id == link_id,
        )
        .execution_options(populate_existing=True)
        .with_for_update(of=OrganizationInviteLink)
    )
    membership = db.scalar(
        select(Membership)
        .where(Membership.org_id == org.id, Membership.user_id == target_id)
        .execution_options(populate_existing=True)
        .with_for_update(of=Membership)
    )
    req = db.scalar(
        select(OrganizationJoinRequest)
        .where(
            OrganizationJoinRequest.org_id == org.id,
            OrganizationJoinRequest.id == request_id,
            OrganizationJoinRequest.is_deleted.is_(False),
        )
        .execution_options(populate_existing=True)
        .with_for_update(of=OrganizationJoinRequest)
    )
    if req is None or req.user_id != target_id:
        db.rollback()
        raise _request_not_found()
    if req.status != JoinRequestStatus.WAITING.value:
        db.rollback()
        raise _request_ended()
    target = users.get(target_id)
    now = utc_now()
    if target is None or not is_active_account(db, target, now=now) or refused_as_member(
        db, target_id
    ):
        db.rollback()
        raise _request_ended()
    already_higher_or_same = bool(
        membership is not None
        and not membership.is_deleted
        and is_active_membership(target, membership, now=now)
        and (
            membership.role == UserRole.ADMIN.value
            or membership.role == req.role
            or (membership.role == UserRole.MEMBER.value and req.role == UserRole.GUEST.value)
        )
    )
    if not already_higher_or_same:
        sponsor_id: UUID | None = None
        if req.role == UserRole.GUEST.value:
            if req.guest_access_ends_at is None or req.guest_access_ends_at <= now:
                db.rollback()
                raise no_store_error(
                    status.HTTP_409_CONFLICT,
                    "guest_access_ended",
                    "This guest access end date has passed.",
                )
            sponsor_id = _resolve_sponsor(
                db,
                users,
                preferred_id=req.sponsor_user_id,
                fallback_id=actor_id,
                org_id=org.id,
                now_value=now,
            )
        require_join_room(db, role=req.role, existing=membership, now=now, for_approval=True)
        activate_link_membership(
            db,
            org_id=org.id,
            target=target,
            existing=membership,
            membership_groups=membership_groups,
            role=req.role,
            sponsor_user_id=sponsor_id,
            guest_access_ends_at=req.guest_access_ends_at if req.role == "guest" else None,
            actor_id=actor_id,
            now=now,
            notify_admins_joined=False,
        )
    req.status = JoinRequestStatus.APPROVED.value
    req.decided_at = now
    req.decided_by = actor_id
    req.performed_by = actor_id
    record_invite_event(
        db,
        "access.join_approved",
        org_id=org.id,
        actor_id=actor_id,
        subject_id=target.id,
        metadata={"request_id": str(req.id), "link_id": str(req.link_id), "role": req.role},
    )
    commit(db, "Unable to approve join request")
    return Response(status_code=status.HTTP_204_NO_CONTENT, headers={"Cache-Control": "no-store"})


def decline_join_request(
    db: Session, identity: CurrentIdentity, request_id: UUID
) -> Response:
    actor_id = identity.user.id
    org_id = bound_organization(db)
    hint = db.execute(
        select(OrganizationJoinRequest.user_id, OrganizationJoinRequest.link_id).where(
            OrganizationJoinRequest.org_id == org_id,
            OrganizationJoinRequest.id == request_id,
            OrganizationJoinRequest.is_deleted.is_(False),
        )
    ).one_or_none()
    if hint is None:
        raise _request_not_found()
    target_id, link_id = hint
    lock_projection(db)
    lock_administrator_changes(db, exclusive=True)
    users = lock_users(db, (actor_id, target_id))
    org = lock_organization(db, org_id)
    require_admin_actor(db, users, actor_id, org.id, identity.session_id)
    db.scalar(
        select(OrganizationInviteLink.id)
        .where(
            OrganizationInviteLink.org_id == org.id,
            OrganizationInviteLink.id == link_id,
        )
        .execution_options(populate_existing=True)
        .with_for_update(of=OrganizationInviteLink)
    )
    req = db.scalar(
        select(OrganizationJoinRequest)
        .where(
            OrganizationJoinRequest.org_id == org.id,
            OrganizationJoinRequest.id == request_id,
            OrganizationJoinRequest.is_deleted.is_(False),
        )
        .execution_options(populate_existing=True)
        .with_for_update(of=OrganizationJoinRequest)
    )
    if req is None or req.user_id != target_id:
        db.rollback()
        raise _request_not_found()
    if req.status != JoinRequestStatus.WAITING.value:
        db.rollback()
        raise _request_ended()
    req.status = JoinRequestStatus.DECLINED.value
    req.decided_at = utc_now()
    req.decided_by = actor_id
    req.performed_by = actor_id
    record_invite_event(
        db,
        "access.join_declined",
        org_id=org.id,
        actor_id=actor_id,
        subject_id=req.user_id,
        metadata={"request_id": str(req.id), "link_id": str(req.link_id), "role": req.role},
    )
    commit(db, "Unable to decline join request")
    return Response(status_code=status.HTTP_204_NO_CONTENT, headers={"Cache-Control": "no-store"})
