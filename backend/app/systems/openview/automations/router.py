"""Manager-added calculated fields: the D4 exception to Sandbox-only writes (spec 3.2)."""

from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
from app.common.expressions.grammar import parse_stored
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
from app.systems.sandbox.guards.service import guard_dependents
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
    """READ on the module (404 when hidden), then fresh recheck locking authority rows."""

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


def _lock_department_module(
    db: Session,
    module: Module,
    actor: User,
    *,
    extra_module_ids: Sequence[UUID] = (),
) -> None:
    """Department ``FOR SHARE``, then modules ``FOR UPDATE`` sorted (spec 3.1, 3.2)."""

    wait_briefly_for_locks(db)
    department_id = module.department_id
    department = db.scalar(
        select(Department).where(Department.id == department_id).with_for_update(read=True)
    )
    locked = lock_modules(db, [module.id, *extra_module_ids])
    if module.is_deleted or module.deleted_at is not None:
        raise module_hidden()
    if (
        department is None
        or department.is_deleted
        or department.deleted_at is not None
        or module.department_id != department_id
        or any(
            mod.is_deleted or mod.deleted_at is not None or mod.department_id != department_id
            for mod in locked.values()
        )
    ):
        raise forbidden()
    require_department_manage(db, actor, module.department_id)


def _calculated_field(db: Session, field_id: UUID) -> Field:
    field = db.get(Field, field_id)
    if field is None or field.is_deleted or field.type != FieldType.CALCULATED:
        raise HTTPException(404, detail="Field not found", headers=service.CACHE)
    return field


def _locked_calculated_field(db: Session, field_id: UUID) -> Field:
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
    """The editor's live check: stored expression, kind, result type, preview, D9 warnings."""

    with _database_errors(db):
        module, actor = _managed_module(db, identity, module_id)
        require_department_manage(db, actor, module.department_id)
        fields = service.active_fields(db, module.id)
        links, linked_fields, modules = service.department_link_context(db, module)
        name = payload.name or "the new field"
        config = service.calculated_config(
            module.id,
            fields,
            payload.expression,
            name=name,
            links=links,
            linked_fields=linked_fields,
            modules=modules,
        )
        preview = service.preview_value(
            db, module.id, fields, config, name, linked_fields=linked_fields
        )
        warnings = service.d9_warnings(
            db,
            module.id,
            parse_stored(config["expression"]).node,
            links=links,
            modules=modules,
        )
        return CalculatedFieldCheckResponse(
            expression=config["expression"],
            kind=config["kind"],
            result_type=config["result_type"],
            preview=preview,
            warnings=warnings,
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
    """Append a calculated field owned by the module's department (D4) and backfill."""

    with _database_errors(db):
        module, actor = _managed_module(db, identity, module_id)
        unlocked_fields = service.active_fields(db, module.id)
        unlocked_links, unlocked_linked, unlocked_mods = service.department_link_context(db, module)
        extra_mod_ids = service.linked_module_ids_for_expression(
            module.id,
            unlocked_fields,
            payload.expression,
            links=unlocked_links,
            linked_fields=unlocked_linked,
            modules=unlocked_mods,
        )
        _lock_department_module(db, module, actor, extra_module_ids=extra_mod_ids)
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
        links, linked_fields, modules = service.department_link_context(db, module)
        config = service.calculated_config(
            module.id,
            fields,
            payload.expression,
            name=payload.name,
            links=links,
            linked_fields=linked_fields,
            modules=modules,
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
    """Rename a calculated field or save a new expression; clears repair and backfills."""

    with _database_errors(db):
        field = _calculated_field(db, field_id)
        module, actor = _managed_module(db, identity, field.module_id)
        extra_mod_ids: list[UUID] = []
        if payload.expression is not None:
            unlocked_fields = service.active_fields(db, module.id)
            unlocked_links, unlocked_linked, unlocked_mods = service.department_link_context(
                db, module
            )
            extra_mod_ids = service.linked_module_ids_for_expression(
                module.id,
                unlocked_fields,
                payload.expression,
                links=unlocked_links,
                linked_fields=unlocked_linked,
                modules=unlocked_mods,
            )
        _lock_department_module(db, module, actor, extra_module_ids=extra_mod_ids)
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
            links, linked_fields, modules = service.department_link_context(db, module)
            new_config = service.calculated_config(
                module.id,
                fields,
                payload.expression,
                name=payload.name or field.name,
                replacing=field,
                links=links,
                linked_fields=linked_fields,
                modules=modules,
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
    """Soft-close a calculated field; refuses if another calculated field reads it."""

    with _database_errors(db):
        field = _calculated_field(db, field_id)
        module, actor = _managed_module(db, identity, field.module_id)
        _lock_department_module(db, module, actor)
        field = _locked_calculated_field(db, field_id)
        fields = service.active_fields(db, module.id)
        org_calc = service.org_calculated_fields(db, module.org_id)
        used = service.dependents(org_calc, field) + guard_dependents(db, module.org_id, field)
        if used:
            raise service.conflict(
                "field_in_use",
                f"{field.name} is used by other calculated fields or guards",
                dependents=used,
            )
        service.close_and_compact(db, field, fields)
        db.commit()
        return Response(status_code=204, headers=service.CACHE)
