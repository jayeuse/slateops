"""In-app notices emitted when a person confirms lost-device recovery."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.database.organization_scope import (
    ORGANIZATION_SCOPE_KEY,
    scope_session,
    session_organization,
)
from app.systems.access.users.eligibility import (
    established_user_clause,
    is_active_account,
    is_active_membership,
)
from app.systems.access.users.membership import (
    never_installation_account,
    refused_as_member,
)
from app.systems.access.users.models import Membership, User, UserStatus
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.manage.workspace.security_policy import mfa_role_required
from app.systems.platform.scheduling.notification_creation import (
    notify_device_recovery_organization,
)


def notify_device_recovery(db: Session, *, user_id: UUID, ready_at: datetime) -> None:
    """Add ``device-recovery`` notices in each open organization of ``user_id``.

    The caller holds the user row lock, has no bound organization, and owns the commit.
    """

    del ready_at
    if refused_as_member(db, user_id):
        return
    now = utc_now()
    user = db.scalar(
        select(User)
        .where(User.id == user_id)
        .execution_options(populate_existing=True)
    )
    if user is None or not is_active_account(db, user, now=now):
        return
    rows = db.execute(
        select(WorkspaceProfile, Membership)
        .join(Membership, Membership.org_id == WorkspaceProfile.id)
        .where(
            Membership.user_id == user.id,
            Membership.status == UserStatus.ACTIVE.value,
            Membership.is_deleted.is_(False),
            WorkspaceProfile.is_deleted.is_(False),
            WorkspaceProfile.paused_at.is_(None),
            established_user_clause(),
            never_installation_account(),
            or_(Membership.expires_at.is_(None), Membership.expires_at > now),
        )
        .order_by(WorkspaceProfile.id)
        .execution_options(populate_existing=True)
    ).tuples().all()
    targets = [
        (org.id, mfa_role_required(org, membership.role))
        for org, membership in rows
        if is_active_membership(user, membership, now=now)
    ]
    if not targets:
        return
    previous_org = session_organization(db)
    try:
        for org_id, notify_admins in targets:
            scope_session(db, org_id)
            notify_device_recovery_organization(
                db, org_id=org_id, user_id=user.id, notify_admins=notify_admins
            )
            db.flush()
    finally:
        if db.is_active:
            scope_session(db, previous_org)
        elif isinstance(getattr(db, "info", None), dict):
            db.info[ORGANIZATION_SCOPE_KEY] = previous_org
