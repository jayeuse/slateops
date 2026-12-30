"""Pause and resume an organization (docs/specs/cloud-accounts.md O3 and O8)."""

from uuid import UUID

from fastapi import HTTPException
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity
from app.core.base_model import utc_now
from app.core.database.organization_scope import scope_session
from app.systems.access.users.models import User, UserStatus
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.server.account_records import (
    confirm_server_admin_password,
    record_event,
    refusal,
)
from app.systems.server.level_records import restore_organization_scope
from app.systems.server.organization_listing import organization_status
from app.systems.server.organization_schemas import ServerOrganizationActionResponse


def _lock_organization(db: Session, org_id: UUID) -> WorkspaceProfile:
    org = db.scalar(
        select(WorkspaceProfile)
        .where(WorkspaceProfile.id == org_id, WorkspaceProfile.is_deleted.is_(False))
        .execution_options(populate_existing=True)
        .with_for_update(of=WorkspaceProfile)
    )
    if org is None:
        db.rollback()
        raise HTTPException(404, detail="Not Found", headers={"Cache-Control": "no-store"})
    return org


def _save(
    db: Session, org: WorkspaceProfile, *, event_type: str, actor_id: UUID, reason: str | None
) -> ServerOrganizationActionResponse:
    """Write the change to the organization's own audit list and to the server's list."""

    try:
        org.performed_by = actor_id
        with restore_organization_scope(db):
            scope_session(db, org.id)
            db.flush()
        record_event(
            db,
            event_type=event_type,
            source="server.organizations",
            actor_id=actor_id,
            subject_id=org.owner_user_id,
            reason=reason,
            metadata={"organization_id": str(org.id)},
        )
        result = ServerOrganizationActionResponse(
            id=org.id, status=organization_status(org), paused_at=org.paused_at
        )
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        raise refusal(
            "organization_unavailable", "Unable to change the organization", 503
        ) from error
    return result


def pause_organization(
    db: Session, identity: CurrentIdentity, org_id: UUID, reason: str, password: SecretStr
) -> ServerOrganizationActionResponse:
    confirm_server_admin_password(db, identity, password)
    org = _lock_organization(db, org_id)
    if org.paused_at is not None:
        db.rollback()
        raise refusal("organization_state", "This organization is already paused", 409)
    org.paused_at = utc_now()
    org.pause_reason = reason
    return _save(db, org, event_type="server.organization_paused",
                 actor_id=identity.user.id, reason=reason)


def resume_organization(
    db: Session, identity: CurrentIdentity, org_id: UUID, password: SecretStr
) -> ServerOrganizationActionResponse:
    confirm_server_admin_password(db, identity, password)
    # The account before its organization, as in disable_account: the owner of an open
    # organization can always act.
    owner_id = db.scalar(
        select(WorkspaceProfile.owner_user_id).where(WorkspaceProfile.id == org_id)
    )
    owner = (
        db.scalar(
            select(User)
            .where(User.id == owner_id)
            .execution_options(populate_existing=True)
            .with_for_update(of=User, read=True)
        )
        if owner_id is not None
        else None
    )
    org = _lock_organization(db, org_id)
    if org.paused_at is None or org.owner_user_id != owner_id:
        db.rollback()
        raise refusal("organization_state", "This organization is not paused", 409)
    if owner is not None and owner.status == UserStatus.DISABLED.value:
        db.rollback()
        raise refusal("owner_disabled", "The owner's account is turned off", 409)
    org.paused_at = None
    org.pause_reason = None
    return _save(db, org, event_type="server.organization_resumed",
                 actor_id=identity.user.id, reason=None)
