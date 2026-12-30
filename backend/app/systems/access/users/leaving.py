"""A person ends the own membership of the open organization (cloud-accounts.md O5)."""

from fastapi import HTTPException, Response, status
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity, lock_administrator_changes
from app.core.base_model import utc_now
from app.systems.access.identity.models import IdentitySession
from app.systems.access.policy.checks import require_live_session
from app.systems.access.users.account_operations import remove_membership
from app.systems.access.users.coordination import lock_user
from app.systems.access.users.eligibility import is_active_account, is_active_membership
from app.systems.access.users.membership import (
    bound_organization,
    organization_paused,
    organization_required,
    refused_as_member,
)
from app.systems.access.users.models import Membership
from app.systems.comms.realtime.grants import lock_projection
from app.systems.manage.workspace.models import WorkspaceProfile


def leave_organization(db: Session, identity: CurrentIdentity) -> Response:
    """End the caller's own membership in the bound organization (cloud-accounts.md O5)."""

    actor_id = identity.user.id
    org_id = bound_organization(db)
    lock_projection(db)
    lock_administrator_changes(db, exclusive=True)
    user = lock_user(db, actor_id)
    if not is_active_account(db, user) or refused_as_member(db, actor_id):
        db.rollback()
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication credentials",
            headers={"Cache-Control": "no-store"},
        )
    org = db.scalar(
        select(WorkspaceProfile)
        .where(WorkspaceProfile.id == org_id)
        .execution_options(populate_existing=True)
        .with_for_update(of=WorkspaceProfile)
    )
    if org is None or org.is_deleted:
        db.rollback()
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            detail="Organization not found",
            headers={"Cache-Control": "no-store"},
        )
    if org.paused_at is not None:
        db.rollback()
        raise organization_paused()
    if org.owner_user_id == actor_id:
        db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail={
                "code": "owner_cannot_leave",
                "message": "Give the organization to another person first.",
            },
            headers={"Cache-Control": "no-store"},
        )
    membership = db.scalar(
        select(Membership)
        .where(
            Membership.org_id == org_id,
            Membership.user_id == actor_id,
            Membership.is_deleted.is_(False),
        )
        .execution_options(populate_existing=True)
        .with_for_update(of=Membership)
    )
    if membership is None or not is_active_membership(user, membership, now=utc_now()):
        db.rollback()
        raise organization_required()
    # The server rules lock sessions in ID order, so leaving takes its sessions in that order too.
    db.scalars(
        select(IdentitySession.id)
        .where(
            IdentitySession.user_id == actor_id,
            or_(IdentitySession.id == identity.session_id, IdentitySession.active_org_id == org_id),
        )
        .order_by(IdentitySession.id)
        .with_for_update(of=IdentitySession)
    ).all()
    require_live_session(db, actor_id=actor_id, session_id=identity.session_id)
    return remove_membership(db, user, membership, actor_id)
