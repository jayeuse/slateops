"""U5b: calculated-field routes and the department-manage check (PostgreSQL).

AC-3 covers the stored field and its backfill; the real ``settle.backfill_field`` is
owned by another unit, so every route here replaces it with a recorder. AC-4 and D2
are proven against real access rows: department ``manage`` passes, module ``manage``
does not. D4 provenance (``added_by_department_id``) and dense positions are asserted
from the database, and one test proves that a manager of one organization cannot
address another organization's module.
"""

from __future__ import annotations

import importlib
from dataclasses import dataclass
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.database import get_db
from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User, UserRole
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.router import router as fields_router
from app.systems.sandbox.modules.models import Module
from tests.conftest import create_organization
from tests.live_session_support import with_live_session
from tests.rbac.support import (
    add_department,
    add_module,
    add_user,
    make_group_access,
    organization,
)

pytestmark = pytest.mark.integration


def _calculated_router():
    from app.systems.openview.automations.router import router

    return router


@pytest.fixture
def backfill(monkeypatch: pytest.MonkeyPatch) -> list[Field]:
    """Record every ``settle.backfill_field`` call; the seam itself is another unit."""

    settle = importlib.import_module("app.systems.sandbox.calculated.settle")
    calls: list[Field] = []

    def record(_db: Session, item: Field) -> None:
        calls.append(item)

    monkeypatch.setattr(settle, "backfill_field", record)
    router_module = importlib.import_module("app.systems.openview.automations.router")
    if hasattr(router_module, "backfill_field"):
        monkeypatch.setattr(router_module, "backfill_field", record)
    return calls


def make_field(
    module: Module,
    name: str,
    position: int,
    *,
    field_type: FieldType = FieldType.DECIMAL,
    config: dict[str, object] | None = None,
) -> Field:
    item = Field(
        org_id=module.org_id,
        module_id=module.id,
        name=name,
        type=field_type,
        required=False,
        position=position,
        config=config or {},
    )
    return item


def stored_ref(item: Field) -> str:
    return f"{{f:{item.id}}}"


def calculated_config(expression: str, **extra: object) -> dict[str, object]:
    return {
        "expression": expression,
        "kind": "formula",
        "result_type": "decimal",
        "repair": None,
        **extra,
    }


@dataclass
class World:
    db: Session
    department: Department
    module: Module
    salary: Field
    tax: Field
    manager: User
    module_manager: User
    writer: User
    guest: User
    admin: User
    outsider: User

    def client(self, key: str) -> TestClient:
        application = FastAPI()
        for router in (_calculated_router(), fields_router):
            application.include_router(router, prefix="/api")
        application.dependency_overrides[get_db] = lambda: self.db
        return with_live_session(TestClient(application), self.db, getattr(self, key))


@pytest.fixture
def world(integration_owner_db: Session, backfill: list[Field]) -> World:
    db = integration_owner_db
    organization(db)
    department = add_department(db, f"Payroll {uuid7().hex[-8:]}")
    module = add_module(db, department, f"Paylist {uuid7().hex[-8:]}")
    salary = make_field(module, "Salary", 0)
    tax = make_field(module, "Tax", 1)
    db.add_all([salary, tax])
    manager = add_user(db, "payroll-manager")
    make_group_access(db, [manager], department, level=AccessLevel.MANAGE)
    module_manager = add_user(db, "payroll-module-manager")
    make_group_access(db, [module_manager], department, module, level=AccessLevel.MANAGE)
    writer = add_user(db, "payroll-writer")
    make_group_access(db, [writer], department, module, level=AccessLevel.WRITE)
    guest = add_user(db, "payroll-guest", role=UserRole.GUEST)
    make_group_access(db, [guest], department, module, level=AccessLevel.READ)
    admin = add_user(db, "payroll-admin", role=UserRole.ADMIN)
    outsider = add_user(db, "payroll-outsider")
    db.flush()
    return World(
        db=db,
        department=department,
        module=module,
        salary=salary,
        tax=tax,
        manager=manager,
        module_manager=module_manager,
        writer=writer,
        guest=guest,
        admin=admin,
        outsider=outsider,
    )


def _active_fields(db: Session, module: Module) -> list[Field]:
    return list(
        db.scalars(
            select(Field).where(Field.module_id == module.id, Field.is_deleted.is_(False))
        ).all()
    )


def test_manager_create_persists_provenance_and_dense_positions(
    world: World, backfill: list[Field]
) -> None:
    """AC-3, D4: the field is stored with the module's department as provenance, and
    each create appends at the active-field count."""

    url = f"/api/modules/{world.module.id}/calculated-fields"
    with world.client("manager") as client:
        created = client.post(url, json={"name": "Take-home pay", "expression": "{Salary} - {Tax}"})
        assert created.status_code == 201, created.text
        body = created.json()
        second = client.post(url, json={"name": "Double pay", "expression": "{Take-home pay} * 2"})
        assert second.status_code == 201, second.text
        second_body = second.json()

    assert created.headers["location"] == f"/api/fields/{body['id']}"
    assert created.headers["cache-control"] == "private, no-store"
    assert body["type"] == "calculated"
    assert body["added_by_department_id"] == str(world.department.id)
    assert body["position"] == 2
    assert body["config"] == {
        "expression": f"{stored_ref(world.salary)} - {stored_ref(world.tax)}",
        "kind": "formula",
        "result_type": "decimal",
        "repair": None,
    }
    assert second_body["position"] == 3

    world.db.expire_all()
    stored = world.db.get(Field, UUID(body["id"]))
    assert stored is not None
    assert stored.type == "calculated"
    assert stored.added_by_department_id == world.department.id
    assert stored.position == 2
    assert stored.config["expression"] == body["config"]["expression"]
    active = sorted(_active_fields(world.db, world.module), key=lambda item: item.position)
    assert [item.position for item in active] == [0, 1, 2, 3]
    assert {item.id for item in backfill} >= {UUID(body["id"]), UUID(second_body["id"])}


def test_delete_soft_closes_and_moves_later_fields_up(world: World, backfill: list[Field]) -> None:
    """AC-3, spec 3.2: a delete closes the field and keeps positions dense from 0."""

    first = make_field(
        world.module,
        "Calculated A",
        2,
        field_type=FieldType.CALCULATED,
        config=calculated_config(stored_ref(world.salary)),
    )
    second = make_field(
        world.module,
        "Calculated B",
        3,
        field_type=FieldType.CALCULATED,
        config=calculated_config(stored_ref(world.salary)),
    )
    third = make_field(
        world.module,
        "Calculated C",
        4,
        field_type=FieldType.CALCULATED,
        config=calculated_config(stored_ref(world.salary)),
    )
    world.db.add_all([first, second, third])
    world.db.flush()

    with world.client("manager") as client:
        removed = client.delete(f"/api/calculated-fields/{second.id}")

    assert removed.status_code == 204 and removed.content == b""
    world.db.expire_all()
    closed = world.db.get(Field, second.id)
    assert closed is not None and closed.is_deleted is True and closed.deleted_at is not None
    active = sorted(_active_fields(world.db, world.module), key=lambda item: item.position)
    assert [item.position for item in active] == [0, 1, 2, 3]
    assert world.db.get(Field, third.id).position == 3


def test_patch_clears_repair_and_backfills(world: World, backfill: list[Field]) -> None:
    """D16, AC-3: a valid expression repairs the field, stores the new expression and
    recomputes it in the same transaction."""

    target = make_field(
        world.module,
        "Bonus",
        2,
        field_type=FieldType.CALCULATED,
        config=calculated_config(
            stored_ref(world.salary),
            repair={"reason": "field_closed", "field_id": str(world.tax.id)},
        ),
    )
    world.db.add(target)
    world.db.flush()

    with world.client("manager") as client:
        current = client.get(f"/api/fields/{target.id}")
        assert current.status_code == 200, current.text
        repaired = client.patch(
            f"/api/calculated-fields/{target.id}",
            json={"expression": "{Salary} - {Tax}"},
            headers={"If-Match": current.json()["updated_at"]},
        )

    assert repaired.status_code == 200, repaired.text
    body = repaired.json()
    assert body["config"]["expression"] == (f"{stored_ref(world.salary)} - {stored_ref(world.tax)}")
    assert body["config"]["repair"] is None
    assert [item.id for item in backfill] == [target.id]
    world.db.expire_all()
    stored = world.db.get(Field, target.id)
    assert stored is not None and stored.config["repair"] is None


@pytest.mark.parametrize(
    ("actor", "expected"),
    [
        ("manager", 201),
        ("admin", 201),
        ("module_manager", 403),
        ("writer", 403),
        ("guest", 403),
        ("outsider", 404),
    ],
)
def test_create_requires_department_manage_on_real_access_rows(
    world: World, backfill: list[Field], actor: str, expected: int
) -> None:
    """AC-4, D2: department manage and admins pass; module manage, write, guest and a
    member with no access do not, and an unreadable module is hidden."""

    with world.client(actor) as client:
        response = client.post(
            f"/api/modules/{world.module.id}/calculated-fields",
            json={"name": f"Field {actor}", "expression": "{Salary} - {Tax}"},
        )

    assert response.status_code == expected, response.text
    if expected == 403:
        assert response.json() == {"detail": "Forbidden"}
    if expected == 404:
        assert response.json() == {"detail": "Module not found"}


def test_manager_cannot_address_another_organizations_module(
    world: World, backfill: list[Field]
) -> None:
    """D2, D4: the department rule is scoped to the bound organization; another
    organization's module is hidden, not actionable."""

    with world.client("manager") as client:
        other = create_organization(world.db)
        department = Department(org_id=other.id, department_name=f"Other {uuid7().hex[-8:]}")
        world.db.add(department)
        world.db.flush()
        module = Module(
            org_id=other.id,
            department_id=department.id,
            module_name=f"Other module {uuid7().hex[-8:]}",
        )
        world.db.add(module)
        world.db.flush()
        response = client.post(
            f"/api/modules/{module.id}/calculated-fields",
            json={"name": "Leaked", "expression": "1 + 1"},
        )

    assert response.status_code == 404
    assert response.json() == {"detail": "Module not found"}
