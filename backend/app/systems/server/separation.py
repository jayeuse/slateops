"""Separate the single server admin from every organization before cloud mode."""

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import lock_administrator_changes
from app.common.normalization import normalize_email
from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.database.organization_scope import scope_session
from app.systems.access.identity.models import IdentitySession
from app.systems.access.identity.session_revocation import revoke_user_sessions
from app.systems.access.policy.models import Group, GroupMember
from app.systems.access.users.coordination import active_admin_count
from app.systems.access.users.eligibility import is_established_user
from app.systems.access.users.models import Membership, PlatformOperator, User, UserRole, UserStatus
from app.systems.comms.realtime.grants import lock_projection, revoke_stale
from app.systems.manage.audit.context import AUDIT_CONTEXT_KEY, AuditContext
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import append_security_event
from app.systems.manage.workspace.models import WorkspaceProfile

SeparationStatus = Literal["already_separated", "ready", "separated"]


class SeparationError(RuntimeError):
    """A safe refusal with a stable code and no email, secret, or provider ID."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True, slots=True)
class SeparationResult:
    status: SeparationStatus
    server_admin_username: str
    new_owner_username: str | None
    organizations: tuple[str, ...]
    transferred_organizations: int
    removed_memberships: int
    revoked_sessions: int


def _operator_ids(db: Session) -> list[UUID]:
    return list(
        db.scalars(
            select(PlatformOperator.user_id)
            .order_by(PlatformOperator.id)
            .execution_options(populate_existing=True)
        ).all()
    )


def _owned_organizations(db: Session, operator_id: UUID, *, lock: bool) -> list[WorkspaceProfile]:
    statement = (
        select(WorkspaceProfile)
        .where(
            WorkspaceProfile.owner_user_id == operator_id,
            WorkspaceProfile.is_deleted.is_(False),
        )
        .order_by(WorkspaceProfile.id)
        .execution_options(populate_existing=True)
    )
    if lock:
        statement = statement.with_for_update()
    return list(db.scalars(statement).all())


def _active_memberships(db: Session, user_id: UUID, *, lock: bool) -> list[Membership]:
    statement = (
        select(Membership)
        .where(Membership.user_id == user_id, Membership.is_deleted.is_(False))
        .order_by(Membership.org_id, Membership.id)
        .execution_options(populate_existing=True)
    )
    if lock:
        statement = statement.with_for_update()
    return list(db.scalars(statement).all())


def _find_new_owner(db: Session, email: str, operator_id: UUID) -> User:
    try:
        normalized = normalize_email(email)
    except ValueError:
        raise SeparationError("invalid_input", "The new owner email is invalid") from None
    candidate = db.scalar(
        select(User).where(User.email == normalized).execution_options(populate_existing=True)
    )
    if (
        candidate is None
        or candidate.is_deleted
        or candidate.status != UserStatus.ACTIVE.value
    ):
        raise SeparationError("new_owner_not_found", "The new owner account is not active")
    if candidate.id == operator_id:
        raise SeparationError(
            "new_owner_is_server_admin",
            "The new owner must be a different account from the server admin",
        )
    return candidate


def _is_eligible_admin(membership: Membership | None) -> bool:
    if membership is None or membership.is_deleted:
        return False
    if (
        membership.role != UserRole.ADMIN.value
        or membership.status != UserStatus.ACTIVE.value
        or not is_established_user(membership)
    ):
        return False
    return membership.expires_at is None


def _validate_new_owner_memberships(
    db: Session,
    new_owner_id: UUID,
    owned_orgs: list[WorkspaceProfile],
    *,
    lock: bool,
) -> None:
    for org in owned_orgs:
        statement = (
            select(Membership)
            .where(
                Membership.org_id == org.id,
                Membership.user_id == new_owner_id,
                Membership.is_deleted.is_(False),
            )
            .execution_options(populate_existing=True)
        )
        if lock:
            statement = statement.with_for_update()
        membership = db.scalar(statement)
        if not _is_eligible_admin(membership):
            raise SeparationError(
                "new_owner_not_administrator",
                "The new owner must be an active administrator without an end date "
                "in each owned organization",
            )


def _validate_remaining_admins(
    db: Session,
    operator: User,
    membership_by_org: dict[UUID, Membership],
    non_transferred_org_ids: list[UUID],
) -> None:
    if operator.is_deleted or operator.status != UserStatus.ACTIVE.value:
        return
    # In cloud mode active_admin_count excludes PlatformOperator via never_installation_account.
    minimum = 1 if get_settings().deployment_mode == "cloud" else 2
    for org_id in non_transferred_org_ids:
        if not _is_eligible_admin(membership_by_org.get(org_id)):
            continue
        scope_session(db, org_id)
        try:
            count = active_admin_count(db, durable=True)
        finally:
            scope_session(db, None)
        if count < minimum:
            raise SeparationError(
                "last_administrator",
                "The server admin is the only active administrator without an end date "
                "in an organization",
            )


def _lock_groups(db: Session, group_ids: set[UUID]) -> dict[UUID, Group]:
    if not group_ids:
        return {}
    rows = db.scalars(
        select(Group)
        .where(Group.id.in_(group_ids))
        .order_by(Group.id)
        .execution_options(populate_existing=True)
        .with_for_update()
    ).all()
    return {row.id: row for row in rows}


def _leave_org_groups(db: Session, operator_id: UUID, groups: dict[UUID, Group]) -> None:
    memberships = list(
        db.scalars(
            select(GroupMember)
            .where(GroupMember.user_id == operator_id)
            .order_by(GroupMember.group_id)
            .with_for_update()
        )
    )
    missing = {row.group_id for row in memberships} - set(groups)
    if missing:
        groups = {**groups, **_lock_groups(db, missing)}
    for item in memberships:
        db.delete(item)
        group = groups[item.group_id]
        group.revision += 1


def _organization_names(db: Session, org_ids: list[UUID]) -> tuple[str, ...]:
    if not org_ids:
        return ()
    rows = db.execute(
        select(WorkspaceProfile.id, WorkspaceProfile.display_name).where(
            WorkspaceProfile.id.in_(org_ids)
        )
    ).all()
    names = {row[0]: row[1] for row in rows}
    return tuple(names[org_id] for org_id in org_ids if org_id in names)


def _active_session_count(db: Session, user_id: UUID) -> int:
    return int(
        db.scalar(
            select(func.count())
            .select_from(IdentitySession)
            .where(
                IdentitySession.user_id == user_id,
                IdentitySession.revoked_at.is_(None),
            )
        )
        or 0
    )


def separate_server_admin(
    db: Session,
    *,
    new_owner_email: str,
    check: bool,
) -> SeparationResult:
    """Transfer owned organizations to ``new_owner_email`` and remove operator memberships."""

    if isinstance(getattr(db, "info", None), dict):
        db.info[AUDIT_CONTEXT_KEY] = AuditContext(actor_label="separate_server_admin")
    now = utc_now()
    try:
        normalized_email = normalize_email(new_owner_email)
    except ValueError:
        raise SeparationError("invalid_input", "The new owner email is invalid") from None

    operator_ids = _operator_ids(db)
    if len(operator_ids) != 1:
        raise SeparationError("server_admin_count", "Exactly one server admin account is required")
    operator_id = operator_ids[0]
    operator = db.get(User, operator_id, populate_existing=True)
    if operator is None:
        raise SeparationError("server_admin_count", "Server admin account was not found")

    owned_orgs = _owned_organizations(db, operator_id, lock=False)
    operator_memberships = _active_memberships(db, operator_id, lock=False)
    if not owned_orgs and not operator_memberships:
        return SeparationResult(
            status="already_separated",
            server_admin_username=operator.username,
            new_owner_username=None,
            organizations=(),
            transferred_organizations=0,
            removed_memberships=0,
            revoked_sessions=0,
        )

    new_owner = _find_new_owner(db, normalized_email, operator_id)
    _validate_new_owner_memberships(db, new_owner.id, owned_orgs, lock=False)
    affected_org_ids = sorted(
        {org.id for org in owned_orgs} | {row.org_id for row in operator_memberships}
    )
    owned_ids = {org.id for org in owned_orgs}
    membership_by_org = {row.org_id: row for row in operator_memberships}
    _validate_remaining_admins(
        db,
        operator,
        membership_by_org,
        [org_id for org_id in affected_org_ids if org_id not in owned_ids],
    )

    if check:
        org_names = _organization_names(db, affected_org_ids)
        active_sessions = _active_session_count(db, operator_id)
        summary = SeparationResult(
            status="ready",
            server_admin_username=operator.username,
            new_owner_username=new_owner.username,
            organizations=org_names,
            transferred_organizations=len(owned_orgs),
            removed_memberships=len(operator_memberships),
            revoked_sessions=active_sessions,
        )
        db.rollback()
        return summary

    # Follow the existing owner/administrator lock order across each affected organization.
    groups_by_org: dict[UUID, dict[UUID, Group]] = {}
    for org_id in affected_org_ids:
        scope_session(db, org_id)
        lock_projection(db)
        lock_administrator_changes(db, exclusive=True, org_id=org_id)
    for org_id in affected_org_ids:
        scope_session(db, org_id)
        group_ids = set(
            db.scalars(
                select(GroupMember.group_id).where(GroupMember.user_id == operator_id)
            ).all()
        )
        groups_by_org[org_id] = _lock_groups(db, group_ids)

    locked_users = {
        user.id: user
        for user in db.scalars(
            select(User)
            .where(User.id.in_(sorted({operator_id, new_owner.id})))
            .order_by(User.id)
            .execution_options(populate_existing=True)
            .with_for_update(of=User)
        ).all()
    }
    scope_session(db, None)
    if _operator_ids(db) != [operator_id]:
        raise SeparationError(
            "server_admin_count", "Server admin account changed during separation"
        )
    locked_operator = locked_users.get(operator_id)
    locked_new_owner = locked_users.get(new_owner.id)
    if locked_operator is None:
        raise SeparationError("server_admin_count", "Server admin account was not found")

    owned_orgs = _owned_organizations(db, operator_id, lock=True)
    operator_memberships = _active_memberships(db, operator_id, lock=True)
    if not owned_orgs and not operator_memberships:
        summary = SeparationResult(
            status="already_separated",
            server_admin_username=locked_operator.username,
            new_owner_username=None,
            organizations=(),
            transferred_organizations=0,
            removed_memberships=0,
            revoked_sessions=0,
        )
        db.rollback()
        return summary

    if not ({org.id for org in owned_orgs} | {row.org_id for row in operator_memberships}) <= set(
        affected_org_ids
    ):
        raise SeparationError("state_changed", "Organizations changed during separation; rerun")
    if (
        locked_new_owner is None
        or locked_new_owner.is_deleted
        or locked_new_owner.status != UserStatus.ACTIVE.value
        or locked_new_owner.email != normalized_email
    ):
        raise SeparationError("new_owner_not_found", "The new owner account is not active")
    if locked_new_owner.id == locked_operator.id:
        raise SeparationError(
            "new_owner_is_server_admin",
            "The new owner must be a different account from the server admin",
        )
    _validate_new_owner_memberships(db, locked_new_owner.id, owned_orgs, lock=True)

    owned_by_id = {org.id: org for org in owned_orgs}
    membership_by_org = {row.org_id: row for row in operator_memberships}
    _validate_remaining_admins(
        db,
        locked_operator,
        membership_by_org,
        [org_id for org_id in affected_org_ids if org_id not in owned_by_id],
    )
    org_names = tuple(
        owned_by_id[org_id].display_name if org_id in owned_by_id else name
        for org_id, name in zip(
            affected_org_ids, _organization_names(db, affected_org_ids), strict=False
        )
    )
    operator_username = locked_operator.username
    new_owner_username = locked_new_owner.username
    transferred_count = len(owned_orgs)
    removed_count = len(operator_memberships)
    operation_id = uuid7()

    for org_id in affected_org_ids:
        scope_session(db, org_id)
        org = owned_by_id.get(org_id)
        if org is not None:
            org.owner_user_id = locked_new_owner.id
        membership = membership_by_org.get(org_id)
        if membership is not None:
            membership.is_deleted = True
            membership.deleted_at = now
        _leave_org_groups(db, operator_id, groups_by_org[org_id])
        revoke_stale(db)
        if org is not None:
            append_security_event(
                db,
                SecurityEventIngestRequest(
                    event_type="organization.owner_changed",
                    outcome=SecurityEventOutcome.SUCCESS,
                    source="server.separation",
                    operation_id=operation_id,
                    actor_id=operator_id,
                    subject_id=locked_new_owner.id,
                    reason="server admin separated from organization",
                    metadata={
                        "previous_owner_id": str(operator_id),
                        "new_owner_id": str(locked_new_owner.id),
                    },
                ),
                org_id=org_id,
            )
        # Flush audit rows queued by after_flush_postexec before switching org scope.
        db.flush()
        if db.new or db.dirty or db.deleted:
            db.flush()

    scope_session(db, None)
    revoked_sessions = revoke_user_sessions(db, operator_id, except_session_id=None, now=now)
    append_security_event(
        db,
        SecurityEventIngestRequest(
            event_type="identity.server_admin_separated",
            outcome=SecurityEventOutcome.SUCCESS,
            source="server.separation",
            operation_id=operation_id,
            actor_id=operator_id,
            subject_id=operator_id,
            reason="server admin separated from all organizations",
            metadata={
                "transferred_organizations": transferred_count,
                "removed_memberships": removed_count,
                "revoked_sessions": revoked_sessions,
            },
        ),
        org_id=None,
    )
    db.commit()
    return SeparationResult(
        status="separated",
        server_admin_username=operator_username,
        new_owner_username=new_owner_username,
        organizations=org_names,
        transferred_organizations=transferred_count,
        removed_memberships=removed_count,
        revoked_sessions=revoked_sessions,
    )
