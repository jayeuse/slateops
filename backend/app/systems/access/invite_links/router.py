"""Cloud HTTP routes for organization invite links and join requests."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.common.dependencies import auth as auth_dependencies
from app.common.dependencies.auth import (
    CurrentIdentity,
    get_account_identity,
    get_current_identity,
    require_admin,
)
from app.core.database import get_db
from app.systems.access.auth.request_security import require_browser_origin, source
from app.systems.access.auth.rules_router import only_in_the_cloud
from app.systems.access.identity.provider_actions import anonymous_rate_limits_enabled
from app.systems.access.invite_links.joining import (
    delete_my_join_request as run_delete_my_join_request,
)
from app.systems.access.invite_links.joining import (
    join_by_link as run_join_by_link,
)
from app.systems.access.invite_links.joining import (
    list_my_join_requests as run_list_my_join_requests,
)
from app.systems.access.invite_links.joining import (
    preview_invite_link as run_preview_invite_link,
)
from app.systems.access.invite_links.links import (
    create_invite_link as run_create_invite_link,
)
from app.systems.access.invite_links.links import (
    list_invite_links as run_list_invite_links,
)
from app.systems.access.invite_links.links import (
    turn_off_invite_link as run_turn_off_invite_link,
)
from app.systems.access.invite_links.requests import (
    approve_join_request as run_approve_join_request,
)
from app.systems.access.invite_links.requests import (
    decline_join_request as run_decline_join_request,
)
from app.systems.access.invite_links.requests import (
    list_join_requests as run_list_join_requests,
)
from app.systems.access.invite_links.schemas import (
    InviteLinkCreateRequest,
    InviteLinkCreateResponse,
    InviteLinkListResponse,
    JoinCodeRequest,
    JoinPreviewResponse,
    JoinRequestListResponse,
    JoinResponse,
    MyJoinRequestListResponse,
)

router = APIRouter(
    prefix="/auth",
    tags=["auth"],
    dependencies=[Depends(only_in_the_cloud)],
)
Database = Annotated[Session, Depends(get_db)]
OrgIdentity = Annotated[CurrentIdentity, Depends(get_current_identity)]
AccountIdentity = Annotated[CurrentIdentity, Depends(get_account_identity)]
_optional_bearer = HTTPBearer(auto_error=False)


def _optional_identity(
    request: Request,
    bearer: HTTPAuthorizationCredentials | None,
    db: Session,
) -> CurrentIdentity | None:
    cookie_token = request.cookies.get("slateops_access")
    refresh_cookie = request.cookies.get("slateops_refresh")
    bearer_token = bearer.credentials if bearer is not None else None
    if request.headers.get("authorization") and (cookie_token or refresh_cookie):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication credentials",
            headers={"Cache-Control": "no-store", "WWW-Authenticate": "Bearer"},
        )
    if not cookie_token and not bearer_token:
        return None
    try:
        return auth_dependencies.get_account_identity(request, bearer, db)
    except HTTPException as error:
        if error.status_code in {status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN}:
            db.rollback()
            return None
        raise


@router.get(
    "/invite-links",
    response_model=InviteLinkListResponse,
    operation_id="auth_list_invite_links",
    dependencies=[Depends(require_admin)],
)
def get_invite_links(
    identity: OrgIdentity, db: Database, response: Response
) -> InviteLinkListResponse:
    response.headers["Cache-Control"] = "no-store"
    return run_list_invite_links(db, identity)


@router.post(
    "/invite-links",
    response_model=InviteLinkCreateResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="auth_create_invite_link",
    dependencies=[Depends(require_admin)],
)
def create_invite_link(
    payload: InviteLinkCreateRequest,
    identity: OrgIdentity,
    db: Database,
    response: Response,
) -> InviteLinkCreateResponse:
    response.headers["Cache-Control"] = "no-store"
    return run_create_invite_link(db, identity, payload)


@router.post(
    "/invite-links/{link_id}/turn-off",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="auth_turn_off_invite_link",
    dependencies=[Depends(require_admin)],
)
def turn_off_invite_link(link_id: UUID, identity: OrgIdentity, db: Database) -> Response:
    return run_turn_off_invite_link(db, identity, link_id)


@router.get(
    "/join-requests",
    response_model=JoinRequestListResponse,
    operation_id="auth_list_join_requests",
    dependencies=[Depends(require_admin)],
)
def get_join_requests(
    identity: OrgIdentity, db: Database, response: Response
) -> JoinRequestListResponse:
    response.headers["Cache-Control"] = "no-store"
    return run_list_join_requests(db, identity)


@router.post(
    "/join-requests/{request_id}/approve",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="auth_approve_join_request",
    dependencies=[Depends(require_admin)],
)
def approve_join_request(request_id: UUID, identity: OrgIdentity, db: Database) -> Response:
    return run_approve_join_request(db, identity, request_id)


@router.post(
    "/join-requests/{request_id}/decline",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="auth_decline_join_request",
    dependencies=[Depends(require_admin)],
)
def decline_join_request(request_id: UUID, identity: OrgIdentity, db: Database) -> Response:
    return run_decline_join_request(db, identity, request_id)


@router.post(
    "/join/preview",
    response_model=JoinPreviewResponse,
    operation_id="auth_preview_invite_link",
)
def preview_invite_link(
    payload: JoinCodeRequest,
    request: Request,
    response: Response,
    db: Database,
    bearer: Annotated[HTTPAuthorizationCredentials | None, Depends(_optional_bearer)],
) -> JoinPreviewResponse:
    require_browser_origin(request)
    identity = _optional_identity(request, bearer, db)
    response.headers["Cache-Control"] = "no-store"
    return run_preview_invite_link(
        db,
        raw_code=payload.code,
        identity=identity,
        source=source(request),
        enforce_rate_limit=anonymous_rate_limits_enabled(),
    )


@router.post(
    "/join",
    response_model=JoinResponse,
    operation_id="auth_join_by_link",
)
def join_by_link(
    payload: JoinCodeRequest,
    request: Request,
    response: Response,
    identity: AccountIdentity,
    db: Database,
) -> JoinResponse:
    response.headers["Cache-Control"] = "no-store"
    return run_join_by_link(
        db,
        identity=identity,
        raw_code=payload.code,
        source=source(request),
        enforce_rate_limit=anonymous_rate_limits_enabled(),
    )


@router.get(
    "/my-join-requests",
    response_model=MyJoinRequestListResponse,
    operation_id="auth_list_my_join_requests",
)
def get_my_join_requests(
    identity: AccountIdentity, db: Database, response: Response
) -> MyJoinRequestListResponse:
    response.headers["Cache-Control"] = "no-store"
    return run_list_my_join_requests(db, identity)


@router.delete(
    "/my-join-requests/{request_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="auth_delete_my_join_request",
)
def delete_my_join_request(request_id: UUID, identity: AccountIdentity, db: Database) -> Response:
    return run_delete_my_join_request(db, identity, request_id)
