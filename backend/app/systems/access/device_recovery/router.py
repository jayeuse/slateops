"""Cloud recovery-code and 24-hour lost-device routes under ``/api/auth/mfa``."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import (
    CurrentIdentity,
    get_account_identity,
    get_mfa_identity,
    mfa_required_error,
)
from app.core.database import get_db
from app.core.integrations.supabase_auth import (
    SupabaseAuthUnavailable,
    get_supabase_auth_client,
)
from app.systems.access.auth.request_security import require_browser_origin, source
from app.systems.access.auth.rules_router import only_in_the_cloud
from app.systems.access.device_recovery import codes, waits
from app.systems.access.device_recovery.devices import (
    DeviceLinkInvalid,
    NoVerifiedDevice,
    PasswordIncorrect,
    PasswordRecentlyRecovered,
    RecoveryCommandOnly,
    RecoveryNotAccepted,
    no_store_error,
)
from app.systems.access.device_recovery.schemas import (
    LostDeviceConfirmRequest,
    LostDeviceConfirmResponse,
    LostDeviceRunningResponse,
    LostDeviceSentResponse,
    PasswordOnlyRequest,
    RecoveryCodeRemovedResponse,
    RecoveryCodesResponse,
    RedactedBodyRoute,
    UseRecoveryCodeRequest,
)
from app.systems.access.identity import provider_actions
from app.systems.access.identity.contracts import IdentityRateLimited, InvalidCredentials
from app.systems.access.identity.mfa import MFARequired
from app.systems.access.users import email_setup

router = APIRouter(
    prefix="/auth/mfa",
    tags=["auth"],
    route_class=RedactedBodyRoute,
    dependencies=[Depends(only_in_the_cloud)],
)

_HANDLED: tuple[type[Exception], ...] = (
    IdentityRateLimited,
    MFARequired,
    PasswordIncorrect,
    RecoveryNotAccepted,
    NoVerifiedDevice,
    PasswordRecentlyRecovered,
    RecoveryCommandOnly,
    DeviceLinkInvalid,
    email_setup.EmailNotConfigured,
    InvalidCredentials,
    SupabaseAuthUnavailable,
    SQLAlchemyError,
)


def _map_error(error: Exception) -> HTTPException:
    if isinstance(error, IdentityRateLimited):
        return no_store_error(429, "too_many_attempts", "Too many attempts",
                              retry_after=error.retry_after)
    if isinstance(error, MFARequired):
        exc = mfa_required_error()
        return no_store_error(exc.status_code, "mfa_required",
                              "Complete multi-factor authentication to continue")
    if isinstance(error, PasswordIncorrect):
        return no_store_error(403, "password_incorrect", "The password is not correct.")
    if isinstance(error, RecoveryNotAccepted):
        return no_store_error(400, "recovery_not_accepted",
                              "The password or the code is not correct.")
    if isinstance(error, NoVerifiedDevice):
        return no_store_error(409, "no_device", "Add a sign-in device first.")
    if isinstance(error, RecoveryCommandOnly):
        return no_store_error(409, "recovery_command_only",
                              "This account is recovered on the server.")
    if isinstance(error, PasswordRecentlyRecovered):
        return no_store_error(
            409,
            "password_recently_recovered",
            "You recently reset your password by email. "
            "Use a recovery code or your sign-in device.",
        )
    if isinstance(error, DeviceLinkInvalid):
        return no_store_error(400, "device_link_invalid",
                              "This link does not work. Ask for a new one.")
    if isinstance(error, email_setup.EmailNotConfigured):
        return no_store_error(503, email_setup.CODE, email_setup.MESSAGE)
    if isinstance(error, InvalidCredentials):
        return no_store_error(401, "invalid_credentials", "Invalid authentication credentials")
    return no_store_error(503, "recovery_unavailable", "Recovery service unavailable")


@router.post("/recovery-codes", response_model=RecoveryCodesResponse)
def replace_recovery_codes(
    payload: PasswordOnlyRequest,
    request: Request,
    response: Response,
    identity: Annotated[CurrentIdentity, Depends(get_account_identity)],
    db: Annotated[Session, Depends(get_db)],
) -> RecoveryCodesResponse:
    response.headers["Cache-Control"] = "no-store"
    try:
        generated = codes.regenerate_recovery_codes(
            db,
            identity.user.id,
            identity.session_id,
            identity.assurance_level,
            payload.password.get_secret_value(),
            get_supabase_auth_client(),
            source=source(request),
        )
    except _HANDLED as error:
        db.rollback()
        raise _map_error(error) from error
    return RecoveryCodesResponse(recovery_codes=generated)


@router.post("/recovery-code", response_model=RecoveryCodeRemovedResponse)
def redeem_recovery_code(
    payload: UseRecoveryCodeRequest,
    request: Request,
    response: Response,
    identity: Annotated[CurrentIdentity, Depends(get_mfa_identity)],
    db: Annotated[Session, Depends(get_db)],
) -> RecoveryCodeRemovedResponse:
    response.headers["Cache-Control"] = "no-store"
    try:
        codes.use_recovery_code(
            db,
            identity.user.id,
            identity.session_id,
            payload.password.get_secret_value(),
            payload.code.get_secret_value(),
            get_supabase_auth_client(),
            source=source(request),
        )
    except _HANDLED as error:
        db.rollback()
        raise _map_error(error) from error
    return RecoveryCodeRemovedResponse()


@router.post(
    "/lost-device",
    response_model=LostDeviceSentResponse | LostDeviceRunningResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
def start_lost_device_recovery(
    payload: PasswordOnlyRequest,
    request: Request,
    identity: Annotated[CurrentIdentity, Depends(get_mfa_identity)],
    db: Annotated[Session, Depends(get_db)],
) -> JSONResponse:
    try:
        code, body = waits.request_wait(
            db,
            identity.user.id,
            identity.session_id,
            payload.password.get_secret_value(),
            get_supabase_auth_client(),
            source=source(request),
        )
    except _HANDLED as error:
        db.rollback()
        raise _map_error(error) from error
    model = (
        LostDeviceSentResponse.model_validate(body)
        if code == 202
        else LostDeviceRunningResponse.model_validate(body)
    )
    return JSONResponse(
        status_code=code,
        content=model.model_dump(mode="json"),
        headers={"Cache-Control": "no-store"},
    )


@router.post("/lost-device/confirm", response_model=LostDeviceConfirmResponse)
def confirm_lost_device(
    payload: LostDeviceConfirmRequest,
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_db)],
) -> LostDeviceConfirmResponse:
    response.headers["Cache-Control"] = "no-store"
    require_browser_origin(request)
    try:
        ready_at = waits.confirm_wait(
            db,
            payload.token_hash.get_secret_value(),
            get_supabase_auth_client(),
            source=source(request),
            enforce_rate_limit=provider_actions.anonymous_rate_limits_enabled(),
        )
    except _HANDLED as error:
        db.rollback()
        raise _map_error(error) from error
    return LostDeviceConfirmResponse(ready_at=ready_at)


@router.post("/lost-device/stop", status_code=status.HTTP_204_NO_CONTENT)
def stop_lost_device_recovery(
    identity: Annotated[CurrentIdentity, Depends(get_account_identity)],
    db: Annotated[Session, Depends(get_db)],
) -> Response:
    try:
        waits.stop_wait(db, identity.user.id, identity.session_id)
    except _HANDLED as error:
        db.rollback()
        raise _map_error(error) from error
    return Response(status_code=status.HTTP_204_NO_CONTENT, headers={"Cache-Control": "no-store"})
