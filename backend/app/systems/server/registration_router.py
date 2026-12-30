"""Server admin routes for cloud registration settings and codes."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.systems.access.registration.schemas import (
    RegistrationCodeCreatedResponse,
    RegistrationCodeCreateRequest,
    ServerRegistrationResponse,
    ServerRegistrationUpdate,
)
from app.systems.server import registration_records
from app.systems.server.access import ServerIdentity
from app.systems.server.license_schemas import SecretBodyRoute

router = APIRouter(prefix="/registration", route_class=SecretBodyRoute)
Database = Annotated[Session, Depends(get_db)]


@router.get(
    "",
    response_model=ServerRegistrationResponse,
    operation_id="server_get_registration",
)
def get_registration(db: Database, response: Response) -> ServerRegistrationResponse:
    response.headers["Cache-Control"] = "no-store"
    return registration_records.get_registration(db)


@router.put(
    "",
    response_model=ServerRegistrationResponse,
    operation_id="server_update_registration",
)
def update_registration(
    payload: ServerRegistrationUpdate,
    identity: ServerIdentity,
    db: Database,
    response: Response,
) -> ServerRegistrationResponse:
    response.headers["Cache-Control"] = "no-store"
    return registration_records.update_registration(db, identity, payload)


@router.post(
    "/codes",
    response_model=RegistrationCodeCreatedResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="server_create_registration_code",
)
def create_registration_code(
    payload: RegistrationCodeCreateRequest,
    identity: ServerIdentity,
    db: Database,
    response: Response,
) -> RegistrationCodeCreatedResponse:
    response.headers["Cache-Control"] = "no-store"
    return registration_records.create_registration_code(db, identity, payload)


@router.post(
    "/codes/{code_id}/end",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="server_end_registration_code",
)
def end_registration_code(
    code_id: UUID,
    identity: ServerIdentity,
    db: Database,
) -> Response:
    registration_records.end_registration_code(db, identity, code_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT, headers={"Cache-Control": "no-store"})
