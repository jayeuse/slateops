"""Manager-added module guards under department manage and Office edition (spec 3.4, Q4)."""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated, Any, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
from app.common.listing import ListQuerySpec, execute_standard_list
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
from app.systems.manage.licensing.editions import Feature
from app.systems.manage.licensing.limits import feature_gate
from app.systems.openview.automations import service as calc_service
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.guards import service
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.guards.schemas import (
    GuardConditionInput,
    GuardCreateRequest,
    GuardListRequest,
    GuardListResponse,
    GuardResponse,
    GuardSortField,
    GuardUpdateRequest,
    StatusMove,
)
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.relationships.errors import RelationshipError
from app.systems.sandbox.relationships.locking import (
    lock_modules,
    lock_row,
    wait_briefly_for_locks,
)


def _private_cache(response: Response) -> None:
    response.headers.update(service.CACHE)


router = APIRouter(
    tags=["automations"],
    dependencies=[Depends(_private_cache), Depends(feature_gate(Feature.AUTOMATIONS))],
)
Identity = Annotated[CurrentIdentity, Depends(get_current_identity)]
Database = Annotated[Session, Depends(get_db)]
IfMatch = Annotated[str | None, Header()]

GUARD_LIST_SPEC = ListQuerySpec(
    sort_fields={
        GuardSortField.POSITION: cast(ColumnElement[Any], ModuleGuard.position),
        GuardSortField.NAME: cast(ColumnElement[Any], ModuleGuard.name),
    },
    default_sort=GuardSortField.POSITION,
    tie_breaker=cast(ColumnElement[Any], ModuleGuard.id),
    search_fields=(cast(ColumnElement[str], ModuleGuard.name),),
    deleted_field=cast(ColumnElement[bool], ModuleGuard.is_deleted),
)


@contextmanager
def _database_errors(db: Session) -> Iterator[None]:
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
            409, detail="Unable to save the guard", headers=service.CACHE
        ) from error
    except SQLAlchemyError as error:
        db.rollback()
        raise HTTPException(
            503,
            detail="Guards are temporarily unavailable",
            headers=service.CACHE,
        ) from error


def _managed_module(db: Session, identity: CurrentIdentity, module_id: UUID) -> tuple[Module, User]:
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


def _guard(db: Session, guard_id: UUID) -> ModuleGuard:
    guard = db.get(ModuleGuard, guard_id)
    if guard is None or guard.is_deleted:
        raise HTTPException(404, detail="Guard not found", headers=service.CACHE)
    return guard


def _locked_guard(db: Session, guard_id: UUID) -> ModuleGuard:
    guard = lock_row(db, ModuleGuard, guard_id)
    if guard is None or guard.is_deleted:
        raise HTTPException(404, detail="Guard not found", headers=service.CACHE)
    return guard


@router.get(
    "/modules/{module_id}/guards",
    response_model=GuardListResponse,
    operation_id="list_module_guards",
)
def list_module_guards(
    module_id: UUID,
    identity: Identity,
    db: Database,
    params: Annotated[GuardListRequest, Query()],
) -> GuardListResponse:
    """List guards on a module; requires department manage (spec 3.4, AC-4)."""

    with _database_errors(db):
        module, actor = _managed_module(db, identity, module_id)
        require_department_manage(db, actor, module.department_id)
        statement = select(ModuleGuard).where(
            ModuleGuard.org_id == module.org_id,
            ModuleGuard.module_id == module.id,
        )
        result = execute_standard_list(db, statement, params, GUARD_LIST_SPEC)
        return GuardListResponse.model_validate(
            {"items": result.items, "pagination": result.pagination},
            from_attributes=True,
        )


@router.post(
    "/modules/{module_id}/guards",
    response_model=GuardResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="create_module_guard",
)
def create_module_guard(
    module_id: UUID,
    payload: GuardCreateRequest,
    identity: Identity,
    db: Database,
    response: Response,
) -> GuardResponse:
    """Create a synchronous guard owned by the module's department (spec 3.4)."""

    with _database_errors(db):
        module, actor = _managed_module(db, identity, module_id)
        _lock_department_module(db, module, actor)
        guards = service.active_guards(db, module.id)
        if service.guard_name_in_use(guards, payload.name):
            raise calc_service.conflict(
                "guard_name_conflict", f"A guard named {payload.name} already exists"
            )
        if len(guards) >= service.GUARD_LIMIT:
            raise calc_service.conflict(
                "limit_reached",
                f"The module already holds {service.GUARD_LIMIT} guards",
            )
        fields = calc_service.active_fields(db, module.id)
        validated = service.validate_guard_definition(
            fields=fields,
            kind=payload.kind,
            conditions=payload.conditions,
            required_field_id=payload.required_field_id,
            status_field_id=payload.status_field_id,
            moves=payload.moves,
            severity=payload.severity,
            actor=actor,
            db=db,
        )
        if payload.kind == "status_path" and any(
            g.kind == "status_path" and g.status_field_id == validated.get("status_field_id")
            for g in guards
        ):
            raise calc_service.conflict(
                "status_path_exists", "This field already has a status path"
            )
        message = payload.name if payload.kind == "status_path" else (payload.message or "")
        guard = ModuleGuard(
            org_id=module.org_id,
            module_id=module.id,
            added_by_department_id=module.department_id,
            name=payload.name,
            kind=payload.kind,
            severity=payload.severity,
            match=payload.match,
            conditions=validated["conditions"],
            required_field_id=validated["required_field_id"],
            status_field_id=validated.get("status_field_id"),
            moves=validated.get("moves"),
            message=message,
            enabled=payload.enabled,
            repair=None,
            position=len(guards),
        )
        db.add(guard)
        db.commit()
        db.refresh(guard)
        response.headers["Location"] = f"/api/guards/{guard.id}"
        return GuardResponse.model_validate(guard)


@router.patch(
    "/guards/{guard_id}",
    response_model=GuardResponse,
    responses={
        412: {"description": "If-Match does not match the guard's updated_at"},
        428: {"description": "If-Match header is missing"},
    },
    operation_id="update_module_guard",
)
def update_module_guard(
    guard_id: UUID,
    payload: GuardUpdateRequest,
    identity: Identity,
    db: Database,
    if_match: IfMatch = None,
) -> GuardResponse:
    """Update a guard; clears repair when conditions/required field are valid (spec 3.4)."""

    with _database_errors(db):
        guard = _guard(db, guard_id)
        module, actor = _managed_module(db, identity, guard.module_id)
        _lock_department_module(db, module, actor)
        guard = _locked_guard(db, guard_id)
        service.require_current_guard_revision(guard, if_match)
        guards = service.active_guards(db, module.id)

        next_name = payload.name if payload.name is not None else guard.name
        if payload.name is not None and service.guard_name_in_use(
            guards, next_name, excluding=guard.id
        ):
            raise calc_service.conflict(
                "guard_name_conflict", f"A guard named {next_name} already exists"
            )

        next_kind = payload.kind if payload.kind is not None else guard.kind
        if next_kind != guard.kind and "status_path" in (next_kind, guard.kind):
            raise service.guard_invalid(
                "Cannot change guard kind to or from status_path; delete and add instead",
                reason="kind_change_not_allowed",
            )
        next_severity = payload.severity if payload.severity is not None else guard.severity
        if next_kind == "status_path" and next_severity != "refuse":
            raise service.guard_invalid("Status paths must have severity 'refuse'")
        next_match = payload.match if payload.match is not None else guard.match
        next_message = (
            next_name
            if next_kind == "status_path"
            else (payload.message if payload.message is not None else guard.message)
        )
        next_enabled = payload.enabled if payload.enabled is not None else guard.enabled

        if "required_field_id" in payload.model_fields_set:
            next_required_field_id = payload.required_field_id
        elif payload.kind == "condition":
            next_required_field_id = None
        else:
            next_required_field_id = guard.required_field_id

        if "status_field_id" in payload.model_fields_set:
            next_status_field_id = payload.status_field_id
        else:
            next_status_field_id = guard.status_field_id

        moves_changed = "moves" in payload.model_fields_set
        next_moves: list[StatusMove | dict[str, Any]] | None = (
            (list(payload.moves) if payload.moves is not None else None)
            if moves_changed
            else (list(guard.moves) if guard.moves is not None else None)
        )
        if next_kind != "status_path" and (
            next_status_field_id is not None or next_moves is not None
        ):
            raise service.guard_invalid(
                "status_field_id and moves are only allowed for status_path guards"
            )

        conditions_changed = payload.conditions is not None
        structure_changed = (
            conditions_changed
            or payload.kind is not None
            or "required_field_id" in payload.model_fields_set
            or "status_field_id" in payload.model_fields_set
            or moves_changed
        )
        next_conditions: list[GuardConditionInput | dict[str, Any]] = (
            list(payload.conditions)
            if payload.conditions is not None
            else list(guard.conditions)
        )

        if structure_changed or (guard.repair is not None and next_enabled):
            fields = calc_service.active_fields(db, module.id)
            validated = service.validate_guard_definition(
                fields=fields,
                kind=next_kind,
                conditions=next_conditions,
                required_field_id=next_required_field_id,
                status_field_id=next_status_field_id,
                moves=next_moves,
                severity=next_severity,
                actor=actor,
                db=db,
            )
            if next_kind == "status_path" and any(
                g.id != guard.id
                and g.kind == "status_path"
                and g.status_field_id == validated.get("status_field_id")
                for g in guards
            ):
                raise calc_service.conflict(
                    "status_path_exists", "This field already has a status path"
                )
            guard.conditions = validated["conditions"]
            guard.required_field_id = validated["required_field_id"]
            guard.status_field_id = validated.get("status_field_id")
            guard.moves = validated.get("moves")
            # Repair forced the path off, so an echoed "off" is not the manager's
            # choice: a fixed path is enforced again.
            if next_kind == "status_path" and guard.repair is not None:
                next_enabled = True
            guard.repair = None

        guard.name = next_name
        guard.kind = next_kind
        guard.severity = next_severity
        guard.match = next_match
        guard.message = next_message
        guard.enabled = next_enabled
        db.commit()
        db.refresh(guard)
        return GuardResponse.model_validate(guard)


@router.delete(
    "/guards/{guard_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="close_module_guard",
)
def close_module_guard(
    guard_id: UUID,
    identity: Identity,
    db: Database,
) -> Response:
    """Soft-close a guard and compact module guard positions (spec 3.4)."""

    with _database_errors(db):
        guard = _guard(db, guard_id)
        module, actor = _managed_module(db, identity, guard.module_id)
        _lock_department_module(db, module, actor)
        guard = _locked_guard(db, guard_id)
        guards = service.active_guards(db, module.id)
        service.close_and_compact_guard(db, guard, guards)
        db.commit()
        return Response(status_code=204, headers=service.CACHE)
