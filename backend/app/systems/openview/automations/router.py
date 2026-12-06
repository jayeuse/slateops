"""Manager-added calculated fields: the D4 exception to the Sandbox-only field
writes (spec 3.2, ``docs/specs/automations-calculated-fields.md``).

The access pipeline follows spec 3.1: READ on the module and the fresh-account
recheck first (access locks before structure locks), then the department row
``FOR SHARE`` and the module row ``FOR UPDATE``, then department-level
``manage``. The settle seam (``backfill_field``) is another unit's; this router
calls it as a module so the tests replace it.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
from app.core.database import get_db
from app.systems.access.policy.checks import (
    forbidden,
    module_hidden,
    require_department_manage,
    require_fresh_module_access,
    require_module_access,
)
from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User
from app.systems.openview.automations import service
from app.systems.openview.automations.schemas import (
    CalculatedFieldCheckRequest,
    CalculatedFieldCheckResponse,
    CalculatedFieldCreateRequest,
    CalculatedFieldUpdateRequest,
)
from app.systems.sandbox.calculated import settle
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.schemas import FieldResponse
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.relationships.errors import RelationshipError
from app.systems.sandbox.relationships.locking import (
    lock_modules,
    lock_row,
    wait_briefly_for_locks,
)


def _private_cache(response: Response) -> None:
    response.headers.update(service.CACHE)


router = APIRouter(tags=["automations"], dependencies=[Depends(_private_cache)])
Identity = Annotated[CurrentIdentity, Depends(get_current_identity)]
Database = Annotated[Session, Depends(get_db)]
IfMatch = Annotated[str | None, Header()]


@contextmanager
def _database_errors(db: Session) -> Iterator[None]:
    """Roll back, then translate persistence failures into safe route-local errors."""

    try:
        yield
    except HTTPException as error:
        db.rollback()
        error.headers = {**(error.headers or {}), **service.CACHE}
        raise
    except RelationshipError as error:
        db.rollback()
        raise HTTPException(
            error.status_code, detail=error.detail, headers=service.CACHE
        ) from error
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(
            409, detail="Unable to save the calculated field", headers=service.CACHE
        ) from error
    except SQLAlchemyError as error:
        db.rollback()
        raise HTTPException(
            503,
            detail="Calculated fields are temporarily unavailable",
            headers=service.CACHE,
        ) from error


def _managed_module(db: Session, identity: CurrentIdentity, module_id: UUID) -> tuple[Module, User]:
    """READ on the module (a hidden one is a 404), then the fresh recheck that locks
    the actor's authority rows until commit (spec 3.1)."""

    user = get_current_user(identity)
    require_module_access(db, user, module_id, AccessLevel.READ)
    actor = require_fresh_module_access(
        db,
        actor_id=user.id,
        session_id=identity.session_id,
        module_id=module_id,
        level=AccessLevel.READ,
    )
    module = db.get(Module, module_id)
    if module is None or module.is_deleted or module.deleted_at is not None:
        raise module_hidden()
    return module, actor


def _lock_department_module(db: Session, module: Module, actor: User) -> None:
    """The department row ``FOR SHARE``, then the module row ``FOR UPDATE``
    (spec 3.1): never a share lock on the module first, because two concurrent
    writers upgrading it deadlock. A module that moved departments between the
    read and the lock fails closed; the manager retries against the new one."""

    wait_briefly_for_locks(db)
    department_id = module.department_id
    department = db.scalar(
        select(Department).where(Department.id == department_id).with_for_update(read=True)
    )
    lock_modules(db, [module.id])
    if module.is_deleted or module.deleted_at is not None:
        raise module_hidden()
    if (
        department is None
        or department.is_deleted
        or department.deleted_at is not None
        or module.department_id != department_id
    ):
        raise forbidden()
    require_department_manage(db, actor, module.department_id)


def _calculated_field(db: Session, field_id: UUID) -> Field:
    """An unlocked first read: a missing, closed or non-calculated field is a 404
    before any access decision names it."""

    field = db.get(Field, field_id)
    if field is None or field.is_deleted or field.type != FieldType.CALCULATED:
        raise HTTPException(404, detail="Field not found", headers=service.CACHE)
    return field


def _locked_calculated_field(db: Session, field_id: UUID) -> Field:
    """The structure lock, taken only after the access locks (spec 3.1)."""

    field = lock_row(db, Field, field_id)
    if field is None or field.is_deleted or field.type != FieldType.CALCULATED:
        raise HTTPException(404, detail="Field not found", headers=service.CACHE)
    return field


@router.post(
    "/modules/{module_id}/calculated-field-checks",
    response_model=CalculatedFieldCheckResponse,
    operation_id="check_module_calculated_field",
)
def check_calculated_field(
    module_id: UUID, payload: CalculatedFieldCheckRequest, identity: Identity, db: Database
) -> CalculatedFieldCheckResponse:
    """The editor's live check: the stored expression, its kind and result type, a
    preview on the first live record, and the D9 warnings (none in S1). Writes nothing."""

    with _database_errors(db):
        module, actor = _managed_module(db, identity, module_id)
        require_department_manage(db, actor, module.department_id)
        fields = service.active_fields(db, module.id)
        name = payload.name or "the new field"
        config = service.calculated_config(module.id, fields, payload.expression, name=name)
        preview = service.preview_value(db, module.id, fields, config, name)
        return CalculatedFieldCheckResponse(
            expression=config["expression"],
            kind=config["kind"],
            result_type=config["result_type"],
            preview=preview,
            warnings=[],
        )


@router.post(
    "/modules/{module_id}/calculated-fields",
    response_model=FieldResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="create_module_calculated_field",
)
def create_calculated_field(
    module_id: UUID,
    payload: CalculatedFieldCreateRequest,
    identity: Identity,
    db: Database,
    response: Response,
) -> FieldResponse:
    """Append a calculated field owned by the module's department (D4) and backfill
    every live record in the same transaction (AC-3)."""

    with _database_errors(db):
        module, actor = _managed_module(db, identity, module_id)
        _lock_department_module(db, module, actor)
        fields = service.active_fields(db, module.id)
        if service.name_in_use(fields, payload.name):
            raise service.conflict(
                "field_name_conflict", f"A field named {payload.name} already exists"
            )
        if service.calculated_count(fields) >= service.CALCULATED_FIELD_LIMIT:
            raise service.conflict(
                "limit_reached",
                f"The module already holds {service.CALCULATED_FIELD_LIMIT} calculated fields",
            )
        config = service.calculated_config(
            module.id, fields, payload.expression, name=payload.name
        )
        field = Field(
            org_id=module.org_id,
            module_id=module.id,
            name=payload.name,
            type=FieldType.CALCULATED,
            required=False,
            position=len(fields),
            config=config,
            added_by_department_id=module.department_id,
        )
        db.add(field)
        db.flush()
        settle.backfill_field(db, field)
        db.commit()
        db.refresh(field)
        response.headers["Location"] = f"/api/fields/{field.id}"
        return FieldResponse.model_validate(field)


@router.patch(
    "/calculated-fields/{field_id}",
    response_model=FieldResponse,
    responses={
        412: {"description": "If-Match does not match the field's updated_at"},
        428: {"description": "If-Match header is missing"},
    },
    operation_id="update_calculated_field",
)
def update_calculated_field(
    field_id: UUID,
    payload: CalculatedFieldUpdateRequest,
    identity: Identity,
    db: Database,
    if_match: IfMatch = None,
) -> FieldResponse:
    """Rename a calculated field or save a new expression: a valid expression clears
    ``repair`` and recomputes every live record in the same transaction (D16, AC-3)."""

    with _database_errors(db):
        field = _calculated_field(db, field_id)
        module, actor = _managed_module(db, identity, field.module_id)
        _lock_department_module(db, module, actor)
        field = _locked_calculated_field(db, field_id)
        service.require_current_revision(field, if_match)
        fields = service.active_fields(db, module.id)
        if payload.name is not None and service.name_in_use(
            fields, payload.name, excluding=field.id
        ):
            raise service.conflict(
                "field_name_conflict", f"A field named {payload.name} already exists"
            )
        should_backfill = False
        if payload.expression is not None:
            new_config = service.calculated_config(
                module.id,
                fields,
                payload.expression,
                name=payload.name or field.name,
                replacing=field,
            )
            should_backfill = new_config != field.config
            field.config = new_config
        if payload.name is not None:
            field.name = payload.name
        db.flush()
        if should_backfill:
            settle.backfill_field(db, field)
        db.commit()
        db.refresh(field)
        return FieldResponse.model_validate(field)


@router.delete(
    "/calculated-fields/{field_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="close_calculated_field",
)
def close_calculated_field(
    field_id: UUID, identity: Identity, db: Database
) -> Response:
    """Soft-close a calculated field; later active fields move up so positions stay
    dense from 0. A field another calculated field reads is refused with its
    dependents (spec 3.2, section 6)."""

    with _database_errors(db):
        field = _calculated_field(db, field_id)
        module, actor = _managed_module(db, identity, field.module_id)
        _lock_department_module(db, module, actor)
        field = _locked_calculated_field(db, field_id)
        fields = service.active_fields(db, module.id)
        used = service.dependents(fields, field)
        if used:
            raise service.conflict(
                "field_in_use",
                f"{field.name} is used by other calculated fields",
                dependents=used,
            )
        service.close_and_compact(db, field, fields)
        db.commit()
        return Response(status_code=204, headers=service.CACHE)
