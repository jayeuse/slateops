"""Server admin routes for the organizations of the server."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.common.listing import StandardListResponse
from app.core.database import get_db
from app.systems.server import organization_listing, organization_records
from app.systems.server.access import ServerIdentity
from app.systems.server.license_schemas import AccountActionRequest, SecretBodyRoute
from app.systems.server.organization_schemas import (
    OrganizationPauseRequest,
    ServerOrganizationActionResponse,
    ServerOrganizationListRequest,
    ServerOrganizationRow,
)

router = APIRouter(prefix="/organizations", route_class=SecretBodyRoute)
Database = Annotated[Session, Depends(get_db)]


@router.get(
    "",
    response_model=StandardListResponse[ServerOrganizationRow],
    operation_id="server_list_organizations",
)
def list_organizations(
    params: Annotated[ServerOrganizationListRequest, Query()],
    db: Database,
    response: Response,
) -> StandardListResponse[ServerOrganizationRow]:
    response.headers["Cache-Control"] = "no-store"
    return organization_listing.list_server_organizations(db, params)


@router.post(
    "/{org_id}/pause",
    response_model=ServerOrganizationActionResponse,
    operation_id="server_pause_organization",
)
def pause_organization(
    org_id: UUID,
    payload: OrganizationPauseRequest,
    identity: ServerIdentity,
    db: Database,
    response: Response,
) -> ServerOrganizationActionResponse:
    response.headers["Cache-Control"] = "no-store"
    return organization_records.pause_organization(
        db, identity, org_id, payload.reason, payload.password
    )


@router.post(
    "/{org_id}/resume",
    response_model=ServerOrganizationActionResponse,
    operation_id="server_resume_organization",
)
def resume_organization(
    org_id: UUID,
    payload: AccountActionRequest,
    identity: ServerIdentity,
    db: Database,
    response: Response,
) -> ServerOrganizationActionResponse:
    response.headers["Cache-Control"] = "no-store"
    return organization_records.resume_organization(db, identity, org_id, payload.password)
