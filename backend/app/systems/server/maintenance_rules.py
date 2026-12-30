"""Installation-wide rules for the server admin, without an organization."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.database import get_db
from app.core.integrations.supabase_auth import SupabaseAuthUnavailable
from app.systems.manage.backups.downloads import fresh_server_admin
from app.systems.manage.workspace.models import PlatformSettings
from app.systems.manage.workspace.security_policy import (
    DEADLINE_FIELDS,
    clamp_session_deadlines,
    load_platform_policy,
    lock_identity_session,
    lock_live_sessions,
    lock_platform_settings,
    locked_session_valid,
    snapshot_deadlines,
)
from app.systems.manage.workspace.security_router import _unavailable, record_policy_change_event
from app.systems.manage.workspace.security_schemas import (
    PlatformSecurityResponse,
    PlatformSecurityUpdate,
)
from app.systems.server.access import ServerIdentity

router = APIRouter()
Database = Annotated[Session, Depends(get_db)]


@router.get("/rules", response_model=PlatformSecurityResponse, operation_id="server_get_rules")
def get_rules(db: Database, response: Response) -> PlatformSecurityResponse:
    response.headers["Cache-Control"] = "no-store"
    try:
        return PlatformSecurityResponse.model_validate(load_platform_policy(db))
    except SupabaseAuthUnavailable as error:
        db.rollback()
        raise _unavailable(error) from error


@router.patch("/rules", response_model=PlatformSecurityResponse, operation_id="server_update_rules")
def update_rules(
    payload: PlatformSecurityUpdate,
    request: Request,
    identity: ServerIdentity,
    db: Database,
    response: Response,
) -> PlatformSecurityResponse:
    actor_id = identity.user.id
    changed = payload.model_fields_set - {"revision"}
    try:
        fresh_server_admin(db, actor_id)
        platform = lock_platform_settings(db)
        session = lock_identity_session(db, identity.session_id)
        if changed & DEADLINE_FIELDS:
            lock_live_sessions(db)
    except (SQLAlchemyError, SupabaseAuthUnavailable) as error:
        db.rollback()
        raise _unavailable(error) from error
    if not isinstance(platform, PlatformSettings):
        db.rollback()
        raise _unavailable(None)
    if payload.revision != platform.revision:
        db.rollback()
        raise HTTPException(
            409,
            detail={
                "code": "stale_revision",
                "message": "Server rules have changed",
            },
        )
    old_deadlines = snapshot_deadlines(platform)
    actual_changes = sorted(
        field for field in changed if getattr(platform, field) != getattr(payload, field)
    )
    for field in changed:
        setattr(platform, field, getattr(payload, field))
    platform.revision += 1
    platform.performed_by = actor_id
    try:
        if not locked_session_valid(session, actor_id, old_deadlines):
            db.rollback()
            raise HTTPException(401, detail="Invalid authentication credentials")
        if changed & DEADLINE_FIELDS:
            clamp_session_deadlines(db, old_deadlines, platform)
        if actual_changes:
            record_policy_change_event(
                db,
                actor_id=actor_id,
                fields=actual_changes,
                revision=platform.revision,
                client_host=request.client.host if request.client else None,
                operation_id=uuid7(),
                org_id=None,
            )
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        raise _unavailable(error) from error
    response.headers["Cache-Control"] = "no-store"
    return PlatformSecurityResponse.model_validate(platform)
