"""U5b: the calculated-field HTTP contract, with no database (AC-3, AC-4, D2, D4).

These tests pin the route layer only. A real PostgreSQL integration test covers the
persisted field, provenance, dense positions and the real access rows
(``test_calculated_fields_integration.py``); here a fake session supplies the rows and
the access helpers and the settle backfill are replaced, so a failure points at the
route contract rather than at SQL.

Pinned interface (the implementation must provide it):

- ``app.systems.openview.automations.router`` exports ``router`` and imports these
  names at module scope, so tests can replace them:
  ``require_module_access``, ``require_fresh_module_access``, ``require_department_manage``
  (from ``access/policy/checks.py``) and the ``settle`` module.
- ``app.systems.openview.automations.schemas`` holds the request/response models.
- ``app.systems.sandbox.calculated.settle.backfill_field(db, field)`` is called by
  create and by a valid PATCH inside the same transaction.
- The route pipeline reads the module (``db.get(Module, ...)`` or a ``select(Module)``),
  checks READ on the module (404 when hidden), rechecks fresh READ access, then requires
  department ``manage`` (403 ``{"detail": "Forbidden"}``).
- A handler loads the module's active fields through ``select(Field)`` and computes the
  new position from them; the fake session answers those statement shapes.
- ``If-Match`` carries the ``updated_at`` value exactly as the API serializes it
  (ISO-8601, ``Z`` for UTC); a missing header answers 428 and a stale one 412.
"""

from __future__ import annotations

from dataclasses import dataclass
from dataclasses import field as dataclass_field
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
from app.core.database import get_db
from app.systems.access.policy.checks import forbidden, module_hidden
from app.systems.access.users.models import User, UserRole
from app.systems.openview.automations import _routing
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module

ROUTER_MODULE = "app.systems.openview.automations.router"
SETTLE_MODULE = "app.systems.sandbox.calculated.settle"
ORG_ID = UUID("01a5b000-0000-7000-8000-000000000001")
DEPARTMENT_ID = UUID("01a5b000-0000-7000-8000-000000000002")
MODULE_ID = UUID("01a5b000-0000-7000-8000-000000000003")
NOW = datetime(2026, 12, 6, 12, 0, tzinfo=UTC)


def _router_module() -> Any:
    """Import the router late so a missing package fails one test with a clear reason."""

    try:
        module = __import__(ROUTER_MODULE, fromlist=["router"])
    except ModuleNotFoundError as error:
        pytest.fail(f"{ROUTER_MODULE} is missing: {error}", pytrace=False)
    if not hasattr(module, "router"):
        pytest.fail(f"{ROUTER_MODULE} must export an APIRouter named router", pytrace=False)
    return module


def _settle_module() -> Any:
    try:
        return __import__(SETTLE_MODULE, fromlist=["backfill_field"])
    except ModuleNotFoundError as error:
        pytest.fail(f"{SETTLE_MODULE} is missing: {error}", pytrace=False)


def make_user(name: str, *, role: str = UserRole.MEMBER) -> User:
    """The actor object only; the role lives on the membership, which these tests mock."""

    assert role in {UserRole.MEMBER, UserRole.ADMIN, UserRole.GUEST}
    return User(
        id=uuid7(),
        username=name,
        email=f"{name}@example.com",
        status="active",
        is_deleted=False,
    )


def make_department() -> Department:
    department = Department(
        id=DEPARTMENT_ID, org_id=ORG_ID, department_name="Payroll", is_deleted=False
    )
    department.deleted_at = None
    return department


def make_module() -> Module:
    module = Module(
        id=MODULE_ID,
        org_id=ORG_ID,
        department_id=DEPARTMENT_ID,
        module_name="Paylist",
        is_deleted=False,
    )
    module.deleted_at = None
    return module


def make_field(
    module: Module,
    name: str,
    *,
    position: int,
    field_type: FieldType = FieldType.DECIMAL,
    config: dict[str, Any] | None = None,
    updated_at: datetime | None = None,
) -> Field:
    current = updated_at or NOW
    item = Field(
        id=uuid7(),
        org_id=module.org_id,
        module_id=module.id,
        name=name,
        type=field_type,
        required=False,
        position=position,
        config=config or {},
        is_deleted=False,
    )
    item.created_at = current
    item.updated_at = current
    item.deleted_at = None
    item.performed_by = None
    return item


def calculated_config(field: Field, expression: str, **extra: Any) -> dict[str, Any]:
    """A stored calculated config naming ``field``'s id inside ``expression``."""

    return {
        "expression": expression,
        "kind": "formula",
        "result_type": "decimal",
        "repair": None,
        **extra,
    }


def stored_ref(thing: Field) -> str:
    return f"{{f:{thing.id}}}"


def etag(item: Field) -> str:
    """The ``updated_at`` header form a client reads back from the API."""

    assert item.updated_at is not None
    return item.updated_at.isoformat().replace("+00:00", "Z")


class _ScalarRows:
    def __init__(self, rows: list[Any]) -> None:
        self._rows = rows

    def all(self) -> list[Any]:
        return list(self._rows)

    def first(self) -> Any | None:
        return self._rows[0] if self._rows else None

    def unique(self) -> _ScalarRows:
        return self

    def __iter__(self):
        return iter(self._rows)


class _Result(_ScalarRows):
    def scalars(self) -> _ScalarRows:
        return _ScalarRows(self._rows)

    def scalar_one(self) -> Any:
        return self._rows[0]

    def scalar_one_or_none(self) -> Any | None:
        return self._rows[0] if self._rows else None


class FakeSession:
    """A row-returning stand-in for the request session, keyed by ORM entity.

    It answers ``db.get``, ``select(Entity)``, ``func.count`` and the usual result
    readers. Filters and ordering are not applied; tests give it exactly the rows the
    handler should see, so the route logic under test decides the outcome.
    """

    def __init__(
        self,
        *,
        module: Module,
        department: Department,
        fields: list[Field],
    ) -> None:
        self.module = module
        self.department = department
        self.fields = fields
        self.info: dict[str, Any] = {}
        self.added: list[Any] = []
        self.deleted: list[Any] = []
        self.commits = 0
        self.flushes = 0
        self._by_id: dict[Any, dict[UUID, Any]] = {
            Module: {module.id: module},
            Department: {department.id: department},
            Field: {item.id: item for item in fields},
        }

    def get(self, model: Any, identifier: UUID, **_kwargs: Any) -> Any | None:
        if model is Field:
            return next((item for item in self.fields if item.id == identifier), None)
        return self._by_id.get(model, {}).get(identifier)

    def add(self, item: Any) -> None:
        self.added.append(item)
        if isinstance(item, Field):
            self.fields.append(item)
            self._by_id[Field][item.id] = item

    def add_all(self, items: list[Any]) -> None:
        for item in items:
            self.add(item)

    def flush(self) -> None:
        self.flushes += 1
        for item in self.added:
            if getattr(item, "id", None) is None:
                item.id = uuid7()
            if getattr(item, "created_at", None) is None:
                item.created_at = NOW
            if getattr(item, "updated_at", None) is None:
                item.updated_at = NOW
            if getattr(item, "deleted_at", "missing") == "missing":
                item.deleted_at = None
            if getattr(item, "is_deleted", None) is None:
                item.is_deleted = False
            if getattr(item, "performed_by", "missing") == "missing":
                item.performed_by = None

    def commit(self) -> None:
        self.commits += 1

    def rollback(self) -> None:
        return None

    def refresh(self, _item: Any, **_kwargs: Any) -> None:
        return None

    def delete(self, item: Any) -> None:
        self.deleted.append(item)
        item.is_deleted = True

    def expire_all(self) -> None:
        return None

    def in_nested_transaction(self) -> bool:
        return False

    def get_transaction(self) -> None:
        return None

    def get_nested_transaction(self) -> None:
        return None

    def connection(self) -> Any:
        return SimpleNamespace(exec_driver_sql=lambda *_args, **_kwargs: None)

    def scalar(self, statement: Any, *_args: Any, **_kwargs: Any) -> Any | None:
        rows = self._rows(statement)
        return rows[0] if rows else None

    def scalars(self, statement: Any, *_args: Any, **_kwargs: Any) -> _ScalarRows:
        return _ScalarRows(self._rows(statement))

    def execute(self, statement: Any, *_args: Any, **_kwargs: Any) -> _Result:
        return _Result(self._rows(statement))

    def _rows(self, statement: Any) -> list[Any]:
        descriptions = getattr(statement, "column_descriptions", None) or []
        entity = descriptions[0].get("entity") if descriptions else None
        if entity is Module:
            return [self.module]
        if entity is Department:
            return [self.department]
        if entity is Field:
            return sorted(
                (item for item in self.fields if not item.is_deleted),
                key=lambda item: item.position,
            )
        expression = descriptions[0].get("expr") if descriptions else None
        if expression is not None and getattr(expression, "name", "") == "count":
            for source in statement.get_final_froms():
                if getattr(source, "name", None) == Field.__tablename__:
                    return [len([item for item in self.fields if not item.is_deleted])]
        return []


@dataclass
class World:
    actor: User = dataclass_field(default_factory=lambda: make_user("manager"))
    department: Department = dataclass_field(default_factory=make_department)
    module: Module = dataclass_field(default_factory=make_module)
    fields: list[Field] = dataclass_field(default_factory=list)
    db: FakeSession = dataclass_field(init=False)

    def __post_init__(self) -> None:
        self.db = FakeSession(module=self.module, department=self.department, fields=self.fields)


def _base_world() -> World:
    world = World()
    salary = make_field(world.module, "Salary", position=0)
    tax = make_field(world.module, "Tax", position=1)
    total = make_field(
        world.module,
        "Total",
        position=2,
        field_type=FieldType.CALCULATED,
        config=calculated_config(salary, f"{stored_ref(salary)} + {stored_ref(tax)}"),
    )
    world.fields.extend([salary, tax, total])
    return world


def _install_access(monkeypatch: pytest.MonkeyPatch, world: World, outcome: str) -> None:
    router_module = _router_module()

    def module_access(*_args: Any, **_kwargs: Any) -> None:
        if outcome == "hidden":
            raise module_hidden()

    def fresh(*_args: Any, **_kwargs: Any) -> User:
        return world.actor

    def department_manage(*_args: Any, **_kwargs: Any) -> None:
        if outcome in {"module_manager", "writer", "guest"}:
            raise forbidden()

    monkeypatch.setattr(_routing, "require_module_access", module_access)
    monkeypatch.setattr(_routing, "require_fresh_module_access", fresh)
    monkeypatch.setattr(router_module, "require_department_manage", department_manage)
    monkeypatch.setattr(_routing, "require_department_manage", department_manage)


def _install_backfill(monkeypatch: pytest.MonkeyPatch) -> list[Field]:
    calls: list[Field] = []

    def spy(_db: Session, item: Field) -> None:
        calls.append(item)

    router_module = _router_module()
    monkeypatch.setattr(_settle_module(), "backfill_field", spy)
    if hasattr(router_module, "backfill_field"):
        monkeypatch.setattr(router_module, "backfill_field", spy)
    return calls


def _client(
    world: World,
    monkeypatch: pytest.MonkeyPatch,
    *,
    outcome: str = "admin",
    authenticated: bool = True,
) -> TestClient:
    router_module = _router_module()
    _install_access(monkeypatch, world, outcome)
    application = FastAPI()
    application.include_router(router_module.router, prefix="/api")
    application.dependency_overrides[get_db] = lambda: world.db
    if authenticated:
        identity = CurrentIdentity(world.actor, uuid7(), False, False)
        application.dependency_overrides[get_current_user] = lambda: world.actor
        application.dependency_overrides[get_current_identity] = lambda: identity
    return TestClient(application)


def _check(client: TestClient, world: World, body: dict[str, Any]) -> Any:
    return client.post(f"/api/modules/{world.module.id}/calculated-field-checks", json=body)


def _create(client: TestClient, world: World, body: dict[str, Any]) -> Any:
    return client.post(f"/api/modules/{world.module.id}/calculated-fields", json=body)


def _patch(client: TestClient, item: Field, body: dict[str, Any]) -> Any:
    return client.patch(
        f"/api/calculated-fields/{item.id}", json=body, headers={"If-Match": etag(item)}
    )


def _delete(client: TestClient, item: Field) -> Any:
    return client.delete(f"/api/calculated-fields/{item.id}")


SUCCESS = {"check": 200, "create": 201, "patch": 200, "delete": 204}


def _request(client: TestClient, world: World, route: str) -> Any:
    if route == "check":
        return _check(client, world, {"name": "Reminder", "expression": "{Salary} - {Tax}"})
    if route == "create":
        return _create(client, world, {"name": "Take-home pay", "expression": "{Salary} - {Tax}"})
    if route == "patch":
        target = world.fields[2]
        return _patch(client, target, {"expression": "{Salary} - {Tax}"})
    if route == "delete":
        return _delete(client, world.fields[2])
    raise AssertionError(f"unknown route {route}")


def test_routes_are_registered_under_api() -> None:
    from app.main import create_app

    paths = set(create_app().openapi()["paths"])

    assert "/api/modules/{module_id}/calculated-field-checks" in paths
    assert "/api/modules/{module_id}/calculated-fields" in paths
    assert "/api/calculated-fields/{field_id}" in paths


@pytest.mark.parametrize("route", ["check", "create", "patch", "delete"])
@pytest.mark.parametrize(
    ("outcome", "denied"),
    [
        ("admin", None),
        ("manager", None),
        ("module_manager", 403),
        ("writer", 403),
        ("guest", 403),
        ("hidden", 404),
    ],
)
def test_every_route_requires_department_manage(
    monkeypatch: pytest.MonkeyPatch, route: str, outcome: str, denied: int | None
) -> None:
    """AC-4, D2: admin and department manage pass; module manage, write, read and guest
    do not; an unreadable module is hidden. The check route follows the same rule."""

    world = _base_world()
    _install_backfill(monkeypatch)
    response = _request(_client(world, monkeypatch, outcome=outcome), world, route)

    if denied is None:
        assert response.status_code == SUCCESS[route], response.text
        assert response.headers["cache-control"] == "private, no-store"
    else:
        assert response.status_code == denied
        expected_detail = "Forbidden" if denied == 403 else "Module not found"
        assert response.json() == {"detail": expected_detail}


def test_unauthenticated_write_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _base_world()
    client = _client(world, monkeypatch, authenticated=False)

    response = _create(client, world, {"name": "Total", "expression": "{Salary}"})

    assert response.status_code == 401


def test_check_returns_the_editor_shape_and_writes_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = World()
    salary = make_field(world.module, "Salary", position=0)
    tax = make_field(world.module, "Tax", position=1)
    world.fields.extend([salary, tax])
    _install_backfill(monkeypatch)

    response = _check(
        _client(world, monkeypatch),
        world,
        {"name": "Take-home pay", "expression": "{Salary} - {Tax}"},
    )

    assert response.status_code == 200, response.text
    assert response.json() == {
        "expression": f"{stored_ref(salary)} - {stored_ref(tax)}",
        "kind": "formula",
        "result_type": "decimal",
        "preview": None,
        "warnings": [],
    }
    assert world.db.added == [] and world.db.commits == 0
    assert response.headers["cache-control"] == "private, no-store"


@pytest.mark.parametrize(
    ("expression", "reason"),
    [
        ("{Salary} +", "syntax"),
        ("{Missing} + 1", "unknown_column"),
    ],
)
def test_check_refuses_a_bad_expression(
    monkeypatch: pytest.MonkeyPatch, expression: str, reason: str
) -> None:
    world = World()
    world.fields.append(make_field(world.module, "Salary", position=0))
    _install_backfill(monkeypatch)

    response = _check(_client(world, monkeypatch), world, {"expression": expression})

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "expression_invalid"
    assert response.json()["detail"]["reason"] == reason
    assert "reference" in response.json()["detail"]


def test_check_refuses_a_non_numeric_field(monkeypatch: pytest.MonkeyPatch) -> None:
    world = World()
    world.fields.extend(
        [
            make_field(world.module, "Salary", position=0),
            make_field(world.module, "Status", position=1, field_type=FieldType.TEXT),
        ]
    )
    _install_backfill(monkeypatch)

    response = _check(_client(world, monkeypatch), world, {"expression": "{Status} + 1"})

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "expression_invalid"
    assert response.json()["detail"]["reason"] in {"unknown_column", "not_numeric", "type_mismatch"}


def test_check_refuses_a_loop(monkeypatch: pytest.MonkeyPatch) -> None:
    """Spec 2: formulas may use other calculated fields and the sheet graph rules
    apply, so a loop is refused (AC-3, D8)."""

    world = World()
    first = make_field(world.module, "First", position=0, field_type=FieldType.CALCULATED)
    second = make_field(world.module, "Second", position=1, field_type=FieldType.CALCULATED)
    first.config = calculated_config(first, stored_ref(second))
    second.config = calculated_config(second, stored_ref(first))
    world.fields.extend([first, second])
    _install_backfill(monkeypatch)

    response = _check(
        _client(world, monkeypatch), world, {"expression": f"{stored_ref(first)} + 1"}
    )

    assert response.status_code == 422
    assert response.json()["detail"]["reason"] == "loop"


def test_check_forbids_extra_input(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _base_world()
    _install_backfill(monkeypatch)

    response = _check(
        _client(world, monkeypatch),
        world,
        {"name": "Reminder", "expression": "1 + 1", "kind": "formula"},
    )

    assert response.status_code == 422


def test_create_stores_the_field_with_provenance_and_backfills(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-3, D4: a formula field appended at the active-field count, owned by the
    module's department, backfilled in the same transaction."""

    world = World()
    salary = make_field(world.module, "Salary", position=0)
    tax = make_field(world.module, "Tax", position=1)
    world.fields.extend([salary, tax])
    backfill = _install_backfill(monkeypatch)

    response = _create(
        _client(world, monkeypatch),
        world,
        {"name": "Take-home pay", "expression": "{Salary} - {Tax}"},
    )

    assert response.status_code == 201, response.text
    body = response.json()
    assert response.headers["location"] == f"/api/fields/{body['id']}"
    assert response.headers["cache-control"] == "private, no-store"
    assert body["module_id"] == str(world.module.id)
    assert body["type"] == "calculated"
    assert body["added_by_department_id"] == str(world.department.id)
    assert body["position"] == 2
    assert body["config"] == {
        "expression": f"{stored_ref(salary)} - {stored_ref(tax)}",
        "kind": "formula",
        "result_type": "decimal",
        "repair": None,
    }
    assert len(backfill) == 1 and backfill[0].name == "Take-home pay"
    assert backfill[0].id == UUID(body["id"])


def test_create_answers_field_name_conflict(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _base_world()
    world.fields.append(
        make_field(world.module, "Take-home pay", position=3, field_type=FieldType.TEXT)
    )
    _install_backfill(monkeypatch)

    response = _create(
        _client(world, monkeypatch),
        world,
        {"name": "Take-home pay", "expression": "{Salary} - {Tax}"},
    )

    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "field_name_conflict"


def test_create_answers_limit_reached(monkeypatch: pytest.MonkeyPatch) -> None:
    world = World()
    operand = make_field(world.module, "Salary", position=0)
    world.fields.append(operand)
    for index in range(1, 51):
        world.fields.append(
            make_field(
                world.module,
                f"Calculated {index}",
                position=index,
                field_type=FieldType.CALCULATED,
                config=calculated_config(operand, f"{stored_ref(operand)} * 2"),
            )
        )
    _install_backfill(monkeypatch)

    response = _create(
        _client(world, monkeypatch),
        world,
        {"name": "One too many", "expression": f"{stored_ref(operand)} + 1"},
    )

    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "limit_reached"


def test_create_refuses_an_invalid_expression(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _base_world()
    _install_backfill(monkeypatch)

    response = _create(
        _client(world, monkeypatch),
        world,
        {"name": "Broken", "expression": "{Missing} + 1"},
    )

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "expression_invalid"


def test_create_reads_a_live_formula_and_refuses_a_repaired_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Spec 2: a formula may use another live calculated field of the module, but one
    that needs repair computes nothing and is not a readable operand."""

    world = World()
    salary = make_field(world.module, "Salary", position=0)
    live = make_field(
        world.module,
        "Take-home pay",
        position=1,
        field_type=FieldType.CALCULATED,
        config=calculated_config(salary, stored_ref(salary)),
    )
    repaired = make_field(
        world.module,
        "Old bonus",
        position=2,
        field_type=FieldType.CALCULATED,
        config=calculated_config(
            salary,
            stored_ref(salary),
            repair={"reason": "field_closed", "field_id": str(salary.id)},
        ),
    )
    world.fields.extend([salary, live, repaired])
    _install_backfill(monkeypatch)
    client = _client(world, monkeypatch)

    accepted = _create(
        client, world, {"name": "Double pay", "expression": "{Take-home pay} * 2"}
    )
    refused = _create(
        client, world, {"name": "Old bonus doubled", "expression": "{Old bonus} * 2"}
    )

    assert accepted.status_code == 201, accepted.text
    assert accepted.json()["config"]["expression"] == f"{stored_ref(live)} * 2"
    assert refused.status_code == 422, refused.text
    detail = refused.json()["detail"]
    assert detail["code"] == "expression_invalid"
    assert detail["reason"] == "unknown_column"


def test_create_forbids_extra_input(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _base_world()
    _install_backfill(monkeypatch)

    response = _create(
        _client(world, monkeypatch),
        world,
        {"name": "Extra", "expression": "1 + 1", "repair": None},
    )

    assert response.status_code == 422


def test_patch_requires_if_match(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _base_world()
    _install_backfill(monkeypatch)

    response = _client(world, monkeypatch).patch(
        f"/api/calculated-fields/{world.fields[2].id}", json={"name": "Renamed"}
    )

    assert response.status_code == 428


def test_patch_rejects_a_stale_if_match(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _base_world()
    _install_backfill(monkeypatch)
    stale = (NOW - timedelta(hours=1)).isoformat().replace("+00:00", "Z")

    response = _client(world, monkeypatch).patch(
        f"/api/calculated-fields/{world.fields[2].id}",
        json={"name": "Renamed"},
        headers={"If-Match": stale},
    )

    assert response.status_code == 412


def test_patch_clears_repair_and_backfills(monkeypatch: pytest.MonkeyPatch) -> None:
    """D16, AC-3: saving a valid expression repairs the field and recomputes it."""

    world = World()
    salary = make_field(world.module, "Salary", position=0)
    tax = make_field(world.module, "Tax", position=1)
    target = make_field(
        world.module,
        "Take-home pay",
        position=2,
        field_type=FieldType.CALCULATED,
        config=calculated_config(
            salary,
            stored_ref(salary),
            repair={"reason": "field_closed", "field_id": str(tax.id)},
        ),
    )
    world.fields.extend([salary, tax, target])
    backfill = _install_backfill(monkeypatch)

    response = _patch(_client(world, monkeypatch), target, {"expression": "{Salary} - {Tax}"})

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["config"]["expression"] == f"{stored_ref(salary)} - {stored_ref(tax)}"
    assert body["config"]["repair"] is None
    assert len(backfill) == 1 and backfill[0].id == target.id


def test_patch_answers_field_name_conflict(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _base_world()
    _install_backfill(monkeypatch)

    response = _patch(_client(world, monkeypatch), world.fields[2], {"name": "Salary"})

    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "field_name_conflict"


def test_patch_refuses_an_invalid_expression(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _base_world()
    _install_backfill(monkeypatch)

    response = _patch(_client(world, monkeypatch), world.fields[2], {"expression": "{Missing} + 1"})

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "expression_invalid"


def test_patch_does_not_address_a_plain_field(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _base_world()
    _install_backfill(monkeypatch)

    response = _patch(_client(world, monkeypatch), world.fields[0], {"name": "Wages"})

    assert response.status_code == 404


def test_delete_soft_closes_and_keeps_positions_dense(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-3, spec 3.2: later active fields move up one; positions stay dense from 0."""

    world = World()
    fields = [make_field(world.module, f"Field {index}", position=index) for index in range(5)]
    for item in (fields[2], fields[3], fields[4]):
        item.type = FieldType.CALCULATED
        item.config = calculated_config(fields[0], stored_ref(fields[0]))
    world.fields.extend(fields)
    _install_backfill(monkeypatch)

    response = _delete(_client(world, monkeypatch), fields[3])

    assert response.status_code == 204 and response.content == b""
    assert fields[3].is_deleted is True and fields[3].deleted_at is not None
    active = sorted((item for item in fields if not item.is_deleted), key=lambda i: i.position)
    assert [item.position for item in active] == [0, 1, 2, 3]
    assert fields[4].position == 3


def test_delete_answers_field_in_use(monkeypatch: pytest.MonkeyPatch) -> None:
    """Spec 3.2 and section 6: a referenced field is refused with its dependents and
    nothing changes."""

    world = World()
    operand = make_field(world.module, "Salary", position=0)
    target = make_field(
        world.module,
        "Bonus",
        position=1,
        field_type=FieldType.CALCULATED,
        config=calculated_config(operand, stored_ref(operand)),
    )
    dependent = make_field(
        world.module,
        "Total pay",
        position=2,
        field_type=FieldType.CALCULATED,
        config=calculated_config(target, f"{stored_ref(target)} + 1"),
    )
    world.fields.extend([operand, target, dependent])
    _install_backfill(monkeypatch)

    response = _delete(_client(world, monkeypatch), target)

    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["code"] == "field_in_use"
    assert [(item["id"], item["name"]) for item in detail["dependents"]] == [
        (str(dependent.id), "Total pay")
    ]
    assert detail["dependents"][0]["kind"] == "calculated_field"
    assert target.is_deleted is False and dependent.position == 2


def test_create_refuses_when_module_closes_before_lock_modules(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """N2: _lock_department_module must recheck module.is_deleted after lock_modules."""

    world = _base_world()
    _install_backfill(monkeypatch)
    real_lock_modules = _routing.lock_modules

    def close_during_lock(db: Session, module_ids: list[UUID]) -> None:
        real_lock_modules(db, module_ids)
        world.module.is_deleted = True

    monkeypatch.setattr(_routing, "lock_modules", close_during_lock)

    response = _create(
        _client(world, monkeypatch),
        world,
        {"name": "Take-home pay", "expression": "{Salary} - {Tax}"},
    )

    assert response.status_code in {404, 409}


def test_create_runs_wait_briefly_for_locks_before_department_for_share(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """N3: wait_briefly_for_locks(db) must run before the department FOR SHARE select."""

    world = _base_world()
    _install_backfill(monkeypatch)
    events: list[str] = []
    real_connection = world.db.connection
    real_scalar = world.db.scalar
    txn = object()

    def spy_connection() -> Any:
        conn = real_connection()
        real_exec = conn.exec_driver_sql

        def spy_exec(sql: str, *args: Any, **kwargs: Any) -> Any:
            if "lock_timeout" in sql:
                events.append("lock_timeout")
            return real_exec(sql, *args, **kwargs)

        conn.exec_driver_sql = spy_exec
        return conn

    def spy_scalar(statement: Any, *args: Any, **kwargs: Any) -> Any:
        descriptions = getattr(statement, "column_descriptions", None) or []
        entity = descriptions[0].get("entity") if descriptions else None
        if entity is Department:
            events.append("department_for_share")
        return real_scalar(statement, *args, **kwargs)

    monkeypatch.setattr(world.db, "get_transaction", lambda: txn)
    monkeypatch.setattr(world.db, "connection", spy_connection)
    monkeypatch.setattr(world.db, "scalar", spy_scalar)

    response = _create(
        _client(world, monkeypatch),
        world,
        {"name": "Take-home pay", "expression": "{Salary} - {Tax}"},
    )

    assert response.status_code == 201
    assert "lock_timeout" in events and "department_for_share" in events
    assert events.index("lock_timeout") < events.index("department_for_share")


def test_patch_name_only_skips_backfill_while_expression_change_backfills(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """N6: a PATCH that changes only the name must not backfill; an expression change must."""

    world = _base_world()
    target = world.fields[2]
    backfills = _install_backfill(monkeypatch)
    client = _client(world, monkeypatch)

    renamed = _patch(client, target, {"name": "Net Pay"})
    assert renamed.status_code == 200
    assert backfills == []

    re_expressed = _patch(client, target, {"expression": "{Salary} * 2"})
    assert re_expressed.status_code == 200
    assert [item.id for item in backfills] == [target.id]
