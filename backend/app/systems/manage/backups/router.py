"""Administrator-only backup metadata. Requests queue work, never stop services."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from sqlalchemy.orm import Session

from app.common.dependencies import (
    CurrentIdentity,
    get_current_identity,
    get_current_user,
    require_fresh_exact_admin,
    require_platform_operator,
)
from app.common.dependencies.headers import IdempotencyKey
from app.common.listing import StandardListResponse
from app.core.database import get_db
from app.systems.access.users.models import User
from app.systems.manage.backups import actions, downloads
from app.systems.manage.backups.actions import (
    BACKUP_LIST_SPEC as _LIST_SPEC,
)
from app.systems.manage.backups.actions import (
    ExportSecretRoute,
)
from app.systems.manage.backups.actions import (
    backup_error as _error,
)
from app.systems.manage.backups.schemas import (
    BackupCreate,
    BackupExportCreate,
    BackupExportResponse,
    BackupListRequest,
    BackupPolicyUpdate,
    BackupRunResponse,
    BackupStatusResponse,
    ExportDownloadAdmissionRequest,
    ExportDownloadAdmissionResponse,
    VersionResponse,
)

__all__ = ["ExportSecretRoute", "_LIST_SPEC", "_error", "router", "secret_router"]

router = APIRouter(tags=["backups"])
secret_router = APIRouter(route_class=ExportSecretRoute)
Actor = Annotated[User, Depends(get_current_user)]
Database = Annotated[Session, Depends(get_db)]


@router.get(
    "/backups/status", response_model=BackupStatusResponse, operation_id="get_backup_status"
)
def get_status(actor: Actor, db: Database, response: Response) -> BackupStatusResponse:
    require_fresh_exact_admin(db, actor.id)
    require_platform_operator(db, actor.id)
    return actions.get_backup_status(db, response)


@router.patch(
    "/backups/status", response_model=BackupStatusResponse, operation_id="update_backup_policy"
)
def update_policy(
    payload: BackupPolicyUpdate, actor: Actor, db: Database, response: Response
) -> BackupStatusResponse:
    require_fresh_exact_admin(db, actor.id)
    require_platform_operator(db, actor.id)
    return actions.update_backup_policy(db, actor.id, payload, response)


@router.post(
    "/backups",
    response_model=BackupRunResponse,
    status_code=201,
    operation_id="queue_backup",
    responses={201: {"headers": {"Location": {"schema": {"type": "string"}}}}},
)
def queue_backup(
    payload: BackupCreate,
    actor: Actor,
    db: Database,
    response: Response,
    idempotency_key: Annotated[
        IdempotencyKey, Header(description="Required durable request identity")
    ],
) -> BackupRunResponse:
    require_fresh_exact_admin(db, actor.id)
    require_platform_operator(db, actor.id)
    return actions.queue_backup_run(
        db, actor.id, payload, idempotency_key, response, location_prefix="/api"
    )


@router.get(
    "/backups", response_model=StandardListResponse[BackupRunResponse], operation_id="list_backups"
)
def list_backups(
    params: Annotated[BackupListRequest, Query()], actor: Actor, db: Database, response: Response
) -> StandardListResponse[BackupRunResponse]:
    require_fresh_exact_admin(db, actor.id)
    require_platform_operator(db, actor.id)
    return actions.list_backup_runs(db, params, response)


@router.get("/version", response_model=VersionResponse, operation_id="get_running_version")
def get_version(
    request: Request, actor: Actor, db: Database, response: Response
) -> VersionResponse:
    require_fresh_exact_admin(db, actor.id)
    require_platform_operator(db, actor.id)
    return actions.get_running_version(db, request.app.version, response)


@secret_router.post(
    "/backups/exports",
    response_model=BackupExportResponse,
    status_code=201,
    operation_id="queue_backup_export",
    responses={201: {"headers": {"Location": {"schema": {"type": "string"}}}}},
)
def queue_backup_export(
    payload: BackupExportCreate,
    actor: Actor,
    db: Database,
    response: Response,
    idempotency_key: Annotated[IdempotencyKey, Header()],
) -> BackupExportResponse:
    require_fresh_exact_admin(db, actor.id)
    require_platform_operator(db, actor.id)
    return actions.queue_export_operation(
        db, actor.id, payload, idempotency_key, response, location_prefix="/api"
    )


@router.get(
    "/backups/exports/{export_id}",
    response_model=BackupExportResponse,
    operation_id="get_backup_export",
)
def get_backup_export(
    export_id: UUID, actor: Actor, db: Database, response: Response
) -> BackupExportResponse:
    require_fresh_exact_admin(db, actor.id)
    require_platform_operator(db, actor.id)
    return actions.get_export_operation(db, export_id, response)


@secret_router.post(
    "/backups/exports/{export_id}/download-admission",
    response_model=ExportDownloadAdmissionResponse,
    operation_id="admit_backup_export_download",
)
def admit_backup_export_download(
    export_id: UUID,
    payload: ExportDownloadAdmissionRequest,
    identity: Annotated[CurrentIdentity, Depends(get_current_identity)],
    db: Database,
    request: Request,
    response: Response,
) -> ExportDownloadAdmissionResponse:
    if not identity.cookie_authenticated:
        raise downloads.error("export_admission_required", 403)
    actor = require_fresh_exact_admin(db, identity.user.id)
    require_platform_operator(db, actor.id)
    return actions.admit_export_download(
        db,
        request,
        response,
        export_id,
        payload,
        actor_id=actor.id,
        email=actor.email,
        cookie_prefix="/api",
    )


@router.get(
    "/backups/exports/{export_id}/content",
    operation_id="download_backup_export_content",
    response_class=Response,
    responses={
        200: {
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            }
        }
    },
)
async def download_backup_export_content(
    export_id: UUID,
    request: Request,
    db: Database,
    identity: Annotated[CurrentIdentity, Depends(get_current_identity)],
) -> Response:
    if not identity.cookie_authenticated:
        raise downloads.error("export_admission_required", 403)
    return await downloads.content_response(db, request, export_id)


router.include_router(secret_router)
