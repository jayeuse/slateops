"""The one check of every ``/api/server`` route, and the mode gate of the present routes."""

from typing import Annotated

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity, get_mfa_identity, mfa_required_error
from app.core.config import get_settings
from app.core.database import get_db
from app.core.integrations.supabase_auth import (
    InvalidProviderCredentials,
    SupabaseAuthUnavailable,
    get_supabase_auth_client,
    has_verified_totp,
)
from app.core.observability import log_event
from app.systems.access.identity.provider_user_cache import recent_provider_user
from app.systems.access.users.models import PlatformOperator, User

_bearer = HTTPBearer(auto_error=False)


def _hidden() -> HTTPException:
    """The answer of an address that does not exist."""

    return HTTPException(404, detail="Not Found")


def only_on_premise() -> None:
    """Hide a present server route in the cloud, where ``/api/server`` replaces it (R8)."""

    if get_settings().deployment_mode == "cloud":
        raise _hidden()


def get_server_identity(
    request: Request,
    bearer: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    db: Annotated[Session, Depends(get_db)],
) -> CurrentIdentity:
    """The session of the one server admin, after two-step sign-in and without an organization.

    Everyone else gets the answer of an unknown address, also a person who still owes a
    second step: ``get_mfa_identity`` admits that session, so the account is checked first.
    """

    if get_settings().deployment_mode != "cloud":
        raise _hidden()
    identity = get_mfa_identity(request, bearer, db)
    try:
        operators = db.scalars(select(PlatformOperator.user_id).limit(2)).all()
    except SQLAlchemyError as error:
        db.rollback()
        raise HTTPException(503, detail="Authentication service unavailable") from error
    if len(operators) != 1:
        log_event(
            "operational_attention",
            reason_code="server_admin_count_not_one",
            upstream="database",
            count=len(operators),
        )
        raise _hidden()
    if identity.user.id != operators[0]:
        raise _hidden()
    if identity.assurance_level != "aal2":
        raise mfa_required_error()
    provider_id = identity.user.supabase_user_id
    if provider_id is None:
        raise HTTPException(
            401,
            detail="Invalid authentication credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    # A cached account may admit the session. A refusal needs a fresh read of the provider.
    provider_user = recent_provider_user(provider_id)
    if provider_user is None or not has_verified_totp(provider_user):
        try:
            provider_user = get_supabase_auth_client().get_admin_user(provider_id)
        except InvalidProviderCredentials as error:
            raise HTTPException(
                401,
                detail="Invalid authentication credentials",
                headers={"WWW-Authenticate": "Bearer"},
            ) from error
        except SupabaseAuthUnavailable as error:
            raise HTTPException(503, detail="Authentication service unavailable") from error
    if not has_verified_totp(provider_user):
        raise mfa_required_error()
    return identity


def require_server_admin(
    identity: Annotated[CurrentIdentity, Depends(get_server_identity)],
) -> User:
    return identity.user


ServerIdentity = Annotated[CurrentIdentity, Depends(get_server_identity)]
ServerAdmin = Annotated[User, Depends(require_server_admin)]
