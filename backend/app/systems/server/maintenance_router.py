"""Server admin work: backups, version, server rules, events, audit and messages."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.headers import IdempotencyKey
from app.common.listing import StandardListResponse
from app.core.database import get_db
from app.systems.manage.audit.models import SecurityEventOutcome
from app.systems.manage.audit.schemas import SecurityEventIngestRequest
from app.systems.manage.audit.security_events import append_security_event
from app.systems.manage.backups import actions, downloads
from app.systems.manage.backups import service as backups_service
from app.systems.manage.backups.actions import ExportSecretRoute, backup_error
from app.systems.manage.backups.models import BackupRun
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
from app.systems.manage.jobs.registry import JobStateError, _retry_backup
from app.systems.server.access import ServerAdmin, ServerIdentity
from app.systems.server.maintenance_records import router as records_router
from app.systems.server.maintenance_rules import router as rules_router

router = APIRouter()
secret_router = APIRouter(route_class=ExportSecretRoute)
Database = Annotated[Session, Depends(get_db)]


def _job_error(code: str, status: int = 409) -> HTTPException:
    messages = {
        "job_not_found": "Job not found",
        "job_not_retryable": "This job cannot be retried",
        "job_retry_key_required": "Backup retry requires an Idempotency-Key",
        "jobs_unavailable": "Job metadata is unavailable",
    }
    return HTTPException(
        status,
        detail={"code": code, "message": messages[code]},
        headers={"Cache-Control": "no-store"},
    )


@router.get(
    "/backups/status",
    response_model=BackupStatusResponse,
    operation_id="server_get_backup_status",
)
def get_status(db: Database, response: Response) -> BackupStatusResponse:
    return actions.get_backup_status(db, response)


@router.patch(
    "/backups/status",
    response_model=BackupStatusResponse,
    operation_id="server_update_backup_policy",
)
def update_policy(
    payload: BackupPolicyUpdate, actor: ServerAdmin, db: Database, response: Response
) -> BackupStatusResponse:
    return actions.update_backup_policy(db, actor.id, payload, response)


@router.post(
    "/backups",
    response_model=BackupRunResponse,
    status_code=201,
    operation_id="server_queue_backup",
    responses={201: {"headers": {"Location": {"schema": {"type": "string"}}}}},
)
def queue_backup(
    payload: BackupCreate,
    actor: ServerAdmin,
    db: Database,
    response: Response,
    idempotency_key: Annotated[
        IdempotencyKey, Header(description="Required durable request identity")
    ],
) -> BackupRunResponse:
    return actions.queue_backup_run(
        db, actor.id, payload, idempotency_key, response, location_prefix="/api/server"
    )


@router.get(
    "/backups",
    response_model=StandardListResponse[BackupRunResponse],
    operation_id="server_list_backups",
)
def list_backups(
    params: Annotated[BackupListRequest, Query()], db: Database, response: Response
) -> StandardListResponse[BackupRunResponse]:
    return actions.list_backup_runs(db, params, response)


@router.post(
    "/backups/{run_id}/retry",
    response_model=BackupRunResponse,
    status_code=201,
    operation_id="server_retry_backup",
    responses={201: {"headers": {"Location": {"schema": {"type": "string"}}}}},
)
def retry_backup(
    run_id: UUID,
    actor: ServerAdmin,
    db: Database,
    response: Response,
    idempotency_key: Annotated[
        IdempotencyKey, Header(description="Required durable request identity")
    ],
) -> BackupRunResponse:
    try:
        result_id, replay = _retry_backup(db, "backup", run_id, actor.id, idempotency_key)
        if not replay:
            append_security_event(
                db,
                SecurityEventIngestRequest(
                    event_type="job.retry",
                    outcome=SecurityEventOutcome.SUCCESS,
                    source="jobs",
                    operation_id=result_id,
                    actor_id=actor.id,
                    subject_id=run_id,
                    metadata={"kind": "backup", "result_id": str(result_id)},
                ),
            )
        instance = backups_service.installation_id(db)
        run = db.get(BackupRun, result_id)
        if run is None:
            raise JobStateError("job_not_found")
        result = backups_service.run_response(run, instance)
        db.commit()
    except JobStateError as error:
        db.rollback()
        code = str(error)
        raise _job_error(
            code,
            404 if code == "job_not_found" else 422 if code == "job_retry_key_required" else 409,
        ) from error
    except backups_service.BackupStateError as error:
        db.rollback()
        raise backup_error(str(error)) from error
    except SQLAlchemyError as error:
        db.rollback()
        raise _job_error("jobs_unavailable", 503) from error
    response.headers.update(
        {"Cache-Control": "no-store", "Location": f"/api/server/backups?run_id={result.id}"}
    )
    return result


@router.get("/version", response_model=VersionResponse, operation_id="server_get_running_version")
def get_version(request: Request, db: Database, response: Response) -> VersionResponse:
    return actions.get_running_version(db, request.app.version, response)


@secret_router.post(
    "/backups/exports",
    response_model=BackupExportResponse,
    status_code=201,
    operation_id="server_queue_backup_export",
    responses={201: {"headers": {"Location": {"schema": {"type": "string"}}}}},
)
def queue_backup_export(
    payload: BackupExportCreate,
    actor: ServerAdmin,
    db: Database,
    response: Response,
    idempotency_key: Annotated[IdempotencyKey, Header()],
) -> BackupExportResponse:
    return actions.queue_export_operation(
        db, actor.id, payload, idempotency_key, response, location_prefix="/api/server"
    )


@router.get(
    "/backups/exports/{export_id}",
    response_model=BackupExportResponse,
    operation_id="server_get_backup_export",
)
def get_backup_export(export_id: UUID, db: Database, response: Response) -> BackupExportResponse:
    return actions.get_export_operation(db, export_id, response)


@secret_router.post(
    "/backups/exports/{export_id}/download-admission",
    response_model=ExportDownloadAdmissionResponse,
    operation_id="server_admit_backup_export_download",
)
def admit_backup_export_download(
    export_id: UUID,
    payload: ExportDownloadAdmissionRequest,
    identity: ServerIdentity,
    db: Database,
    request: Request,
    response: Response,
) -> ExportDownloadAdmissionResponse:
    if not identity.cookie_authenticated:
        raise downloads.error("export_admission_required", 403)
    actor = downloads.fresh_server_admin(db, identity.user.id)
    return actions.admit_export_download(
        db,
        request,
        response,
        export_id,
        payload,
        actor_id=actor.id,
        email=actor.email,
        cookie_prefix="/api/server",
        server_admin=True,
    )


@router.get(
    "/backups/exports/{export_id}/content",
    operation_id="server_download_backup_export_content",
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
    identity: ServerIdentity,
) -> Response:
    if not identity.cookie_authenticated:
        raise downloads.error("export_admission_required", 403)
    return await downloads.content_response(db, request, export_id, server_admin=True)


router.include_router(secret_router)
router.include_router(rules_router)
router.include_router(records_router)
