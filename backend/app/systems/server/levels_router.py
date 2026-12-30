"""Server admin routes for viewing, previewing and updating cloud license levels."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.systems.manage.licensing.editions import Level
from app.systems.server import level_records
from app.systems.server.access import ServerIdentity
from app.systems.server.license_schemas import (
    LicenseLevelPreviewQuery,
    LicenseLevelPreviewResponse,
    LicenseLevelResponse,
    LicenseLevelsResponse,
    LicenseLevelUpdate,
    SecretBodyRoute,
)

router = APIRouter(prefix="/license-levels", route_class=SecretBodyRoute)
Database = Annotated[Session, Depends(get_db)]


@router.get(
    "",
    response_model=LicenseLevelsResponse,
    operation_id="server_list_license_levels",
)
def list_license_levels(db: Database, response: Response) -> LicenseLevelsResponse:
    response.headers["Cache-Control"] = "no-store"
    return level_records.list_license_levels(db)


@router.put(
    "/{level}",
    response_model=LicenseLevelResponse,
    operation_id="server_update_license_level",
)
def update_license_level(
    level: Level,
    payload: LicenseLevelUpdate,
    identity: ServerIdentity,
    db: Database,
    response: Response,
) -> LicenseLevelResponse:
    response.headers["Cache-Control"] = "no-store"
    return level_records.update_license_level(db, identity, level, payload)


@router.get(
    "/{level}/preview",
    response_model=LicenseLevelPreviewResponse,
    operation_id="server_preview_license_level",
)
def preview_license_level(
    level: Level,
    params: Annotated[LicenseLevelPreviewQuery, Query()],
    db: Database,
    response: Response,
) -> LicenseLevelPreviewResponse:
    response.headers["Cache-Control"] = "no-store"
    return level_records.preview_license_level(db, level, params.as_overrides())
