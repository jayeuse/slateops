"""Access, locks and database errors shared by the routers a department manager uses."""

from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity, get_current_user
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
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.relationships.errors import RelationshipError
from app.systems.sandbox.relationships.locking import lock_modules, wait_briefly_for_locks


@contextmanager
def database_errors(db: Session, *, save: str, unavailable: str) -> Iterator[None]:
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
        raise HTTPException(409, detail=save, headers=service.CACHE) from error
    except SQLAlchemyError as error:
        db.rollback()
        raise HTTPException(503, detail=unavailable, headers=service.CACHE) from error


def managed_module(db: Session, identity: CurrentIdentity, module_id: UUID) -> tuple[Module, User]:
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


def lock_department_module(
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
