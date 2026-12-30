"""Server admin routes for viewing accounts, managing licenses and ending sessions."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.common.listing import StandardListResponse
from app.core.database import get_db
from app.systems.server import account_listing, account_records
from app.systems.server.access import ServerIdentity
from app.systems.server.license_schemas import (
    AccountActionRequest,
    AccountDisableRequest,
    AccountLicenseDelete,
    AccountLicenseUpdate,
    SecretBodyRoute,
    ServerAccountActionResponse,
    ServerAccountLicenseResponse,
    ServerAccountListRequest,
    ServerAccountRow,
    ServerEndSessionsResponse,
)

router = APIRouter(prefix="/accounts", route_class=SecretBodyRoute)
Database = Annotated[Session, Depends(get_db)]


@router.get(
    "",
    response_model=StandardListResponse[ServerAccountRow],
    operation_id="server_list_accounts",
)
def list_accounts(
    params: Annotated[ServerAccountListRequest, Query()],
    db: Database,
    response: Response,
) -> StandardListResponse[ServerAccountRow]:
    response.headers["Cache-Control"] = "no-store"
    return account_listing.list_server_accounts(db, params)


@router.put(
    "/{user_id}/license",
    response_model=ServerAccountLicenseResponse,
    operation_id="server_set_account_license",
)
def set_account_license(
    user_id: UUID,
    payload: AccountLicenseUpdate,
    identity: ServerIdentity,
    db: Database,
    response: Response,
) -> ServerAccountLicenseResponse:
    response.headers["Cache-Control"] = "no-store"
    return account_records.set_account_license(db, identity, user_id, payload)


@router.delete(
    "/{user_id}/license",
    status_code=204,
    operation_id="server_end_account_license",
)
def end_account_license(
    user_id: UUID,
    payload: AccountLicenseDelete,
    identity: ServerIdentity,
    db: Database,
) -> Response:
    account_records.end_account_license(db, identity, user_id, payload.revision, payload.password)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.post(
    "/{user_id}/disable",
    response_model=ServerAccountActionResponse,
    operation_id="server_disable_account",
)
def disable_account(
    user_id: UUID,
    payload: AccountDisableRequest,
    identity: ServerIdentity,
    db: Database,
    response: Response,
) -> ServerAccountActionResponse:
    response.headers["Cache-Control"] = "no-store"
    return account_records.disable_account(db, identity, user_id, payload.reason, payload.password)


@router.post(
    "/{user_id}/enable",
    response_model=ServerAccountActionResponse,
    operation_id="server_enable_account",
)
def enable_account(
    user_id: UUID,
    payload: AccountActionRequest,
    identity: ServerIdentity,
    db: Database,
    response: Response,
) -> ServerAccountActionResponse:
    response.headers["Cache-Control"] = "no-store"
    return account_records.enable_account(db, identity, user_id, payload.password)


@router.post(
    "/{user_id}/end-sessions",
    response_model=ServerEndSessionsResponse,
    operation_id="server_end_account_sessions",
)
def end_account_sessions(
    user_id: UUID,
    payload: AccountActionRequest,
    identity: ServerIdentity,
    db: Database,
    response: Response,
) -> ServerEndSessionsResponse:
    response.headers["Cache-Control"] = "no-store"
    return account_records.end_account_sessions(db, identity, user_id, payload.password)
