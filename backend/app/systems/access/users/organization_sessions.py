"""Organization-scoped identity session updates for cloud deployments."""

from collections.abc import Collection
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Select, or_, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from app.core.base_model import utc_now
from app.systems.access.identity.models import IdentitySession
from app.systems.access.identity.session_revocation import revoke_session
from app.systems.access.users.eligibility import established_user_clause
from app.systems.access.users.membership import never_installation_account
from app.systems.access.users.models import Membership, User, UserStatus
from app.systems.manage.workspace.models import WorkspaceProfile


def _acting_member(org_id: UUID, *, cloud: bool) -> tuple[ColumnElement[bool], ...]:
    """The people whose sign-ins ``org_id`` manages: in the cloud, only who can act there now."""
    in_organization = Membership.org_id == org_id
    if not cloud:
        return (in_organization,)
    return (
        in_organization,
        Membership.status == UserStatus.ACTIVE.value,
        Membership.is_deleted.is_(False),
        established_user_clause(),
        or_(Membership.expires_at.is_(None), Membership.expires_at > utc_now()),
        never_installation_account(),
    )


def visible_member_accounts(org_id: UUID, *, cloud: bool) -> Select[UUID]:
    """Return user IDs whose sessions are visible and manageable in ``org_id``."""
    return select(Membership.user_id).where(*_acting_member(org_id, cloud=cloud))


def organization_session_filters(org_id: UUID) -> tuple[ColumnElement[bool], ...]:
    """Return cloud session-list predicates excluding ended sessions."""
    return (
        IdentitySession.active_org_id == org_id,
        ~IdentitySession.ended_org_ids.contains([org_id]),
    )


def active_member_filter(
    user_id: UUID, org_id: UUID, *, cloud: bool
) -> tuple[ColumnElement[bool], ...]:
    """Return membership predicates for looking up a session target."""
    return (Membership.user_id == user_id, *_acting_member(org_id, cloud=cloud))


def lock_accounts(db: Session, user_ids: Select[UUID] | Collection[UUID]) -> None:
    """Order this end of a session before or after a membership change of the same person.

    A membership change locks the ``User`` row first, then the sessions. The same order here
    makes ``other_accepted_live_user_ids`` read the finished change.
    """
    list(
        db.scalars(
            select(User.id)
            .where(User.id.in_(user_ids))
            .order_by(User.id)
            .with_for_update(of=User, read=True)
        )
    )


def _now(now: datetime | None = None) -> datetime:
    timestamp = now or utc_now()
    return timestamp if timestamp.tzinfo is not None else timestamp.replace(tzinfo=UTC)


def other_accepted_live_user_ids(
    db: Session,
    user_ids: Collection[UUID],
    org_id: UUID,
    *,
    now: datetime | None = None,
) -> set[UUID]:
    """Return users holding an accepted, active, unexpired membership outside ``org_id``."""
    if not user_ids:
        return set()
    timestamp = _now(now)
    return set(
        db.scalars(
            select(Membership.user_id)
            .join(WorkspaceProfile, WorkspaceProfile.id == Membership.org_id)
            .where(
                Membership.user_id.in_(user_ids),
                Membership.org_id != org_id,
                Membership.status == UserStatus.ACTIVE.value,
                Membership.is_deleted.is_(False),
                Membership.invitation_accepted_at.is_not(None),
                or_(Membership.expires_at.is_(None), Membership.expires_at > timestamp),
                WorkspaceProfile.is_deleted.is_(False),
                never_installation_account(),
            )
        )
    )


def clear_active_organization(db: Session, user_id: UUID, org_id: UUID) -> None:
    """Clear ``org_id`` as the default organization on a person's sessions."""
    for session in db.scalars(
        select(IdentitySession)
        .where(
            IdentitySession.user_id == user_id,
            IdentitySession.active_org_id == org_id,
        )
        .order_by(IdentitySession.id)
        .execution_options(populate_existing=True)
        .with_for_update(of=IdentitySession)
    ):
        session.active_org_id = None


def end_organization_session(
    db: Session,
    session: IdentitySession,
    org_id: UUID,
    *,
    keep_session: bool,
    now: datetime | None = None,
) -> bool:
    """End ``org_id`` on one session, revoking only when no other live membership exists."""
    if keep_session:
        changed = False
        ended = list(session.ended_org_ids or ())
        if org_id not in ended:
            session.ended_org_ids = [*ended, org_id]
            changed = True
        if session.active_org_id == org_id:
            session.active_org_id = None
            changed = True
        return changed
    return revoke_session(db, session.id, session.user_id, now=now)


def end_single_organization_session(
    db: Session,
    session_id: UUID,
    user_id: UUID,
    org_id: UUID,
    *,
    now: datetime | None = None,
) -> bool:
    """End one session active in ``org_id``, keeping it alive for other organizations."""
    lock_accounts(db, (user_id,))
    session = db.get(IdentitySession, session_id, with_for_update=True)
    if (
        session is None
        or session.user_id != user_id
        or session.active_org_id != org_id
        or session.revoked_at is not None
    ):
        return False
    timestamp = _now(now)
    other_live = other_accepted_live_user_ids(db, (user_id,), org_id, now=timestamp)
    return end_organization_session(
        db, session, org_id, keep_session=user_id in other_live, now=timestamp
    )


def end_organization_user_sessions(
    db: Session,
    user_id: UUID,
    org_id: UUID,
    *,
    except_session_id: UUID | None,
    now: datetime | None = None,
) -> int:
    """End ``org_id`` across every live session of ``user_id``."""
    timestamp = _now(now)
    lock_accounts(db, (user_id,))
    sessions = list(
        db.scalars(
            select(IdentitySession)
            .where(
                IdentitySession.user_id == user_id,
                IdentitySession.revoked_at.is_(None),
                IdentitySession.expires_at > timestamp,
            )
            .order_by(IdentitySession.id)
            .execution_options(populate_existing=True)
            .with_for_update(of=IdentitySession)
        )
    )
    if not sessions:
        return 0
    other_live = other_accepted_live_user_ids(db, (user_id,), org_id, now=timestamp)
    keep_session = user_id in other_live
    changed = 0
    for session in sessions:
        if session.id != except_session_id and end_organization_session(
            db, session, org_id, keep_session=keep_session, now=timestamp
        ):
            changed += 1
    return changed


def end_organization_sessions(
    db: Session,
    sessions: Collection[IdentitySession],
    org_id: UUID,
    *,
    skipped_owner: UUID | None,
    now: datetime,
    cloud: bool,
) -> tuple[set[UUID], int]:
    """End ``org_id`` across locked sessions; return ``(affected_users, skipped_count)``."""
    if cloud:
        user_ids = {item.user_id for item in sessions}
        other_live = other_accepted_live_user_ids(db, user_ids, org_id, now=now)
        affected = {
            item.user_id
            for item in sessions
            if item.user_id != skipped_owner
            and end_organization_session(
                db, item, org_id, keep_session=item.user_id in other_live, now=now
            )
        }
        return affected, 0
    shared = set(
        db.scalars(
            select(Membership.user_id).where(
                Membership.user_id.in_({item.user_id for item in sessions}),
                Membership.org_id != org_id,
                Membership.is_deleted.is_(False),
            )
        )
    )
    affected = {
        item.user_id
        for item in sessions
        if item.user_id not in shared
        and item.user_id != skipped_owner
        and revoke_session(db, item.id, item.user_id, now=now)
    }
    return affected, len(shared)
