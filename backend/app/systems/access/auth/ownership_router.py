"""Cloud routes to transfer organization ownership and leave an organization."""

from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity, get_current_identity
from app.core.database import get_db
from app.systems.access.auth.rules_router import only_in_the_cloud
from app.systems.access.users.leaving import leave_organization as run_leave_organization
from app.systems.access.users.ownership import (
    OwnerOfferCreate,
    OwnerOfferResponse,
    read_owner_offer,
)
from app.systems.access.users.ownership import (
    accept_owner_offer as run_accept_owner_offer,
)
from app.systems.access.users.ownership import (
    cancel_owner_offer as run_cancel_owner_offer,
)
from app.systems.access.users.ownership import (
    create_owner_offer as run_create_owner_offer,
)
from app.systems.server.license_schemas import SecretBodyRoute

router = APIRouter(
    prefix="/auth",
    tags=["auth"],
    route_class=SecretBodyRoute,
    dependencies=[Depends(only_in_the_cloud)],
)
Database = Annotated[Session, Depends(get_db)]
Identity = Annotated[CurrentIdentity, Depends(get_current_identity)]


@router.get("/owner-offer", response_model=OwnerOfferResponse, operation_id="auth_get_owner_offer")
def get_owner_offer(
    identity: Identity, db: Database, response: Response
) -> OwnerOfferResponse:
    response.headers["Cache-Control"] = "no-store"
    return read_owner_offer(db, identity)


@router.post(
    "/owner-offer",
    response_model=OwnerOfferResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="auth_create_owner_offer",
)
def create_owner_offer(
    payload: OwnerOfferCreate, identity: Identity, db: Database, response: Response
) -> OwnerOfferResponse:
    response.headers["Cache-Control"] = "no-store"
    return run_create_owner_offer(db, identity, payload)


@router.delete(
    "/owner-offer",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="auth_delete_owner_offer",
)
def delete_owner_offer(identity: Identity, db: Database) -> Response:
    return run_cancel_owner_offer(db, identity)


@router.post(
    "/owner-offer/accept",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="auth_accept_owner_offer",
)
def accept_owner_offer(identity: Identity, db: Database) -> Response:
    return run_accept_owner_offer(db, identity)


@router.post(
    "/leave-organization",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="auth_leave_organization",
)
def leave_organization(identity: Identity, db: Database) -> Response:
    return run_leave_organization(db, identity)
