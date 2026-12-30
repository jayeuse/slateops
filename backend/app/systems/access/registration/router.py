"""Public cloud registration routes."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import require_allowed_source
from app.core.database import get_db
from app.systems.access.auth.request_security import require_browser_origin, source
from app.systems.access.auth.rules_router import only_in_the_cloud
from app.systems.access.identity.provider_actions import anonymous_rate_limits_enabled
from app.systems.access.registration.schemas import (
    PublicRegistrationSettingsResponse,
    RegistrationAcceptedResponse,
    RegistrationCreateRequest,
)
from app.systems.access.registration.service import (
    RegistrationRefusal,
    public_registration_settings,
    request_registration,
)
from app.systems.access.registration.worker import wake_account_emails

router = APIRouter(
    prefix="/auth",
    tags=["auth"],
    dependencies=[Depends(only_in_the_cloud)],
)
Database = Annotated[Session, Depends(get_db)]


@router.get(
    "/registration",
    response_model=PublicRegistrationSettingsResponse,
    operation_id="auth_get_registration",
)
def get_registration(db: Database, response: Response) -> PublicRegistrationSettingsResponse:
    response.headers["Cache-Control"] = "no-store"
    return public_registration_settings(db)


@router.post(
    "/registration",
    response_model=RegistrationAcceptedResponse,
    status_code=status.HTTP_202_ACCEPTED,
    operation_id="auth_create_registration",
)
def create_registration(
    payload: RegistrationCreateRequest,
    request: Request,
    response: Response,
    db: Database,
) -> RegistrationAcceptedResponse:
    require_browser_origin(request)
    require_allowed_source(request, db)
    try:
        request_registration(
            db,
            payload,
            source=source(request),
            enforce_rate_limit=anonymous_rate_limits_enabled(),
        )
    except RegistrationRefusal as error:
        headers = {"Cache-Control": "no-store"}
        if error.retry_after is not None:
            headers["Retry-After"] = str(error.retry_after)
        raise HTTPException(
            status_code=error.status_code,
            detail={"code": error.code, "message": error.message},
            headers=headers,
        ) from error
    except SQLAlchemyError as error:
        db.rollback()
        raise HTTPException(
            status_code=503,
            detail={"code": "registration_unavailable", "message": "Registration is unavailable."},
            headers={"Cache-Control": "no-store"},
        ) from error
    wake_account_emails()
    response.headers["Cache-Control"] = "no-store"
    return RegistrationAcceptedResponse()
