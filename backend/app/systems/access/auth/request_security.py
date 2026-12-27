"""Small request-level credential helpers for local identity routes."""

from fastapi import HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials

from app.common.dependencies import CurrentIdentity
from app.core.config import get_settings
from app.core.config.development import browser_origin_is_permitted


def require_browser_origin(request: Request) -> None:
    if not browser_origin_is_permitted(get_settings(), request.headers.get("origin")):
        raise HTTPException(status_code=403, detail="Invalid request origin")


def source(request: Request) -> str | None:
    return request.client.host if request.client is not None else None


def reject_mixed_credentials(request: Request) -> None:
    if request.headers.get("authorization") and (
        request.cookies.get("slateops_access") or request.cookies.get("slateops_refresh")
    ):
        raise HTTPException(status_code=401, detail="Invalid authentication credentials")


def bearer_credentials(request: Request) -> HTTPAuthorizationCredentials | None:
    scheme, _, credentials = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not credentials:
        return None
    return HTTPAuthorizationCredentials(scheme="Bearer", credentials=credentials)


def identity_access_token(request: Request, identity: CurrentIdentity) -> str | None:
    """The access token that signed this person in: the cookie of a browser, else the header."""

    if identity.cookie_authenticated:
        return request.cookies.get("slateops_access")
    bearer = bearer_credentials(request)
    return bearer.credentials if bearer is not None else None


def require_completed_identity(identity: CurrentIdentity) -> CurrentIdentity:
    if identity.setup_only:
        raise HTTPException(status_code=401, detail="Invalid authentication credentials")
    return identity
