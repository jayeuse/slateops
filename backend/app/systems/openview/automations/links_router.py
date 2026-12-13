"""Manager-added in-department links: the D4 exception for relationship fields (spec 3.3)."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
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
from app.systems.openview.automations.router import _database_errors
from app.systems.openview.automations.schemas import LinkCreateRequest
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.schemas import FieldResponse
from app.systems.sandbox.modules.models import Module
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


@router.post(
    "/modules/{module_id}/links",
    response_model=FieldResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="create_module_link",
)
def create_module_link(
    module_id: UUID,
    payload: LinkCreateRequest,
    identity: Identity,
    db: Database,
    response: Response,
) -> FieldResponse:
    """Create a manager-owned link between two live modules of the same department (D4, AC-5)."""

    with _database_errors(db):
        module, actor = _managed_module(db, identity, module_id)
        require_module_access(db, actor, payload.target_module_id, AccessLevel.READ)
        target = db.get(Module, payload.target_module_id)
        if target is None or target.is_deleted or target.deleted_at is not None:
            raise module_hidden()

        wait_briefly_for_locks(db)
        department_id = module.department_id
        department = db.scalar(
            select(Department).where(Department.id == department_id).with_for_update(read=True)
        )
        lock_modules(db, [module.id, target.id])
        if (
            module.is_deleted
            or module.deleted_at is not None
            or target.is_deleted
            or target.deleted_at is not None
        ):
            raise module_hidden()
        if (
            department is None
            or department.is_deleted
            or department.deleted_at is not None
            or module.department_id != department_id
        ):
            raise forbidden()
        require_department_manage(db, actor, module.department_id)

        if target.id == module.id:
            raise HTTPException(
                422,
                detail={
                    "code": "self_link",
                    "message": "A relationship cannot link a module to itself",
                },
                headers=service.CACHE,
            )
        if target.department_id != module.department_id:
            raise service.conflict(
                "link_outside_department",
                "Department links must target a module in the same department",
            )
        fields = service.active_fields(db, module.id)
        if service.name_in_use(fields, payload.name):
            raise service.conflict(
                "field_name_conflict", f"A field named {payload.name} already exists"
            )
        field = Field(
            org_id=module.org_id,
            module_id=module.id,
            name=payload.name,
            type=FieldType.RELATIONSHIP,
            required=False,
            position=len(fields),
            config={},
            relationship_target_module_id=target.id,
            relationship_multiple_targets=payload.multiple_targets,
            relationship_multiple_sources=payload.multiple_sources,
            added_by_department_id=module.department_id,
        )
        db.add(field)
        db.flush()
        db.commit()
        db.refresh(field)
        response.headers["Location"] = f"/api/fields/{field.id}"
        return FieldResponse.model_validate(field)


@router.delete(
    "/links/{field_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="close_module_link",
)
def close_module_link(
    field_id: UUID,
    identity: Identity,
    db: Database,
) -> Response:
    """Soft-close a manager-added link; refuses bound Sandbox links or in-use links (spec 3.3)."""

    with _database_errors(db):
        field = db.get(Field, field_id)
        if field is None or field.is_deleted or field.type != FieldType.RELATIONSHIP:
            raise HTTPException(404, detail="Field not found", headers=service.CACHE)
        module, actor = _managed_module(db, identity, field.module_id)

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

        field = lock_row(db, Field, field_id)
        if field is None or field.is_deleted or field.type != FieldType.RELATIONSHIP:
            raise HTTPException(404, detail="Field not found", headers=service.CACHE)
        if field.added_by_department_id is None:
            raise service.conflict(
                "not_manager_link",
                "Only department links added in OpenView can be deleted here",
            )
        org_calc = service.org_calculated_fields(db, module.org_id)
        used = service.dependents(org_calc, field)
        if used:
            raise service.conflict(
                "field_in_use",
                f"{field.name} is used by other calculated fields",
                dependents=used,
            )
        fields = service.active_fields(db, module.id)
        service.close_and_compact(db, field, fields)
        db.commit()
        return Response(status_code=204, headers=service.CACHE)
