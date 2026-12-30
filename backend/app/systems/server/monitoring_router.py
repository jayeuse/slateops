"""Server admin reads: status, outages, live use, errors, jobs, diagnostics and email."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.listing import StandardListResponse
from app.core.base_model import utc_now
from app.core.database import get_db
from app.systems.access.users import email_setup
from app.systems.manage.backups.service import BackupStateError
from app.systems.manage.health import diagnostics, history, installation, service, usage
from app.systems.manage.health.schemas import (
    HealthPeriodListResponse,
    SystemStatusResponse,
    SystemUsageResponse,
    UsageJobs,
)
from app.systems.server import monitoring_errors, monitoring_jobs
from app.systems.server.access import ServerAdmin
from app.systems.server.schemas import (
    ServerEmailStatus,
    ServerErrorItem,
    ServerErrorsListRequest,
    ServerJobCount,
    ServerJobsResponse,
)

router = APIRouter()
Database = Annotated[Session, Depends(get_db)]


@router.get("/status", response_model=SystemStatusResponse, operation_id="server_get_status")
def get_server_status(request: Request, person: ServerAdmin, db: Database) -> SystemStatusResponse:
    return service.system_status(db, person, request.app.version, include_organization=False)


@router.get(
    "/health-periods",
    response_model=HealthPeriodListResponse,
    operation_id="server_list_health_periods",
)
def list_server_health_periods(
    person: ServerAdmin,
    db: Database,
    limit: Annotated[int, Query(ge=1, le=100)] = 5,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> HealthPeriodListResponse:
    return history.health_periods_response(db, limit, offset)


@router.get("/usage", response_model=SystemUsageResponse, operation_id="server_get_usage")
def get_server_usage(person: ServerAdmin, db: Database) -> SystemUsageResponse:
    # No pooled connection may idle in a transaction while machine or cross-org reads run.
    db.rollback()
    status = installation.installation_status(db, person)
    db.rollback()
    active = monitoring_jobs.cached_active_jobs()
    jobs = UsageJobs(workers=status.workers if status else [], active=active)
    response = usage.system_usage(db, person, jobs=jobs, all_organizations=True)
    db.rollback()
    return response


@router.get(
    "/errors",
    response_model=StandardListResponse[ServerErrorItem],
    operation_id="server_list_errors",
)
def list_server_errors(
    params: Annotated[ServerErrorsListRequest, Query()],
    person: ServerAdmin,
    db: Database,
) -> StandardListResponse[ServerErrorItem]:
    db.rollback()
    return monitoring_errors.list_server_errors(params)


@router.get("/jobs", response_model=ServerJobsResponse, operation_id="server_get_jobs")
def get_server_jobs(person: ServerAdmin, db: Database) -> ServerJobsResponse:
    db.rollback()
    try:
        rows = monitoring_jobs.all_organizations_job_counts()
    except (BackupStateError, SQLAlchemyError) as error:
        db.rollback()
        raise HTTPException(
            503,
            detail={"code": "jobs_unavailable", "message": "Job metadata is unavailable"},
            headers={"Cache-Control": "no-store"},
        ) from error
    return ServerJobsResponse(
        counts=[ServerJobCount(kind=kind, state=state, count=count) for kind, state, count in rows]
    )


@router.get(
    "/diagnostics",
    response_model=diagnostics.ServerDiagnostics,
    operation_id="server_download_diagnostics",
)
def download_server_diagnostics(
    request: Request, person: ServerAdmin, db: Database
) -> JSONResponse:
    now = utc_now()
    content = diagnostics.server_file(db, person, request.app.version, now)
    return diagnostics.download_response(content, diagnostics.file_name("installation", now))


@router.get("/email", response_model=ServerEmailStatus, operation_id="server_get_email")
def get_server_email(person: ServerAdmin, db: Database) -> ServerEmailStatus:
    configured = email_setup.email_configured()
    accepted_at, failed_at = history.email_signals(db)
    db.rollback()
    smtp = "ready" if configured else "not_configured"
    status = history.email_word(smtp, accepted_at, failed_at, utc_now())
    return ServerEmailStatus(
        configured=configured,
        status=status,
        last_accepted_at=accepted_at,
        last_failed_at=failed_at,
    )
