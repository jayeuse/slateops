"""U11: module-guard route error mapping and mutation branches (no DB).

Covers what the edition/permission route test does not:
- ``_database_errors``: RelationshipError 409, IntegrityError 409, SQLAlchemyError 503
- ``_managed_module`` hidden module 404 and ``_lock_department_module`` closed module 404
  and unmanaged/missing department 403
- guard lookup 404 before and after the row lock
- create name conflict and guard limit
- update name conflict, required-field semantics, repair clearing, validation calls
- close soft-deletes and compacts positions
"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from uuid6 import uuid7

from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
from app.core.database import get_db
from app.systems.access.users.models import User
from app.systems.openview.automations import _routing
from app.systems.openview.automations import guards_router as router_mod
from app.systems.openview.automations import service as calc_service
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards import service as guard_service
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.relationships.errors import RelationshipConflict

ORG_ID = UUID("018f0000-0000-7000-8000-0000000e2001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000e2002")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000e2003")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)
ACTOR_ID = UUID("018f0000-0000-7000-8000-0000000e2004")


def _module() -> Module:
    module = Module(
        id=MODULE_ID,
        org_id=ORG_ID,
        department_id=DEPT_ID,
        module_name="Receivable",
        is_deleted=False,
    )
    module.deleted_at = None
    return module


def _department() -> Department:
    department = Department(
        id=DEPT_ID, org_id=ORG_ID, department_name="Payroll", is_deleted=False
    )
    department.deleted_at = None
    return department


def _actor() -> User:
    return User(
        id=ACTOR_ID,
        username="mgr",
        email="mgr@example.com",
        status="active",
        is_deleted=False,
    )


def _guard(
    guard_id: UUID | None = None,
    *,
    name: str = "Guard",
    kind: str = "condition",
    conditions: list[dict[str, Any]] | None = None,
    required_field_id: UUID | None = None,
    repair: dict[str, Any] | None = None,
    position: int = 0,
) -> ModuleGuard:
    return ModuleGuard(
        id=guard_id or uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        added_by_department_id=DEPT_ID,
        name=name,
        kind=kind,
        severity="refuse",
        match="all",
        conditions=conditions
        if conditions is not None
        else [{"left": f"{{f:{uuid7()}}}", "operator": "=", "right": {"literal": 1}}],
        required_field_id=required_field_id,
        message="Guard failed",
        enabled=True,
        repair=repair,
        position=position,
        is_deleted=False,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )


class _FakeDB:
    def __init__(self, *, module: Module | None, guard: ModuleGuard | None = None) -> None:
        self.info: dict[str, Any] = {}
        self.module = module
        self.guard = guard
        self.department: Department | None = _department()
        self.scalars_result: list[Any] = []
        self.added: list[Any] = []
        self.commits = 0
        self.rollbacks = 0
        self.refreshes = 0
        self.commit_error: Exception | None = None

    def get(self, model: Any, ident: Any, **_kw: Any) -> Any:
        if model is Module:
            return self.module
        if model is ModuleGuard:
            return self.guard
        return None

    def scalar(self, *_a: Any, **_kw: Any) -> Any:
        return self.department

    def scalars(self, *_a: Any, **_kw: Any) -> Any:
        return SimpleNamespace(all=lambda: list(self.scalars_result))

    def add(self, obj: Any) -> None:
        if isinstance(obj, ModuleGuard):
            if obj.id is None:
                obj.id = uuid7()
            if obj.created_at is None:
                obj.created_at = NOW
            if obj.updated_at is None:
                obj.updated_at = NOW
            obj.is_deleted = False
        self.added.append(obj)

    def commit(self) -> None:
        if self.commit_error is not None:
            raise self.commit_error
        self.commits += 1

    def rollback(self) -> None:
        self.rollbacks += 1

    def flush(self) -> None:
        return None

    def refresh(self, _obj: Any) -> None:
        self.refreshes += 1


def _client(db: _FakeDB, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    import app.systems.manage.licensing.limits as limits

    monkeypatch.setattr(limits, "require_feature", lambda _db, _feature: None)
    app = FastAPI()
    app.include_router(router_mod.router, prefix="/api")
    actor = _actor()
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: actor
    app.dependency_overrides[get_current_identity] = lambda: CurrentIdentity(
        actor, uuid7(), False, False
    )
    return TestClient(app)


def _allow(monkeypatch: pytest.MonkeyPatch) -> None:
    actor = _actor()
    monkeypatch.setattr(_routing, "require_module_access", lambda *_a, **_kw: None)
    monkeypatch.setattr(_routing, "require_fresh_module_access", lambda *_a, **_kw: actor)
    monkeypatch.setattr(router_mod, "require_department_manage", lambda *_a, **_kw: None)
    monkeypatch.setattr(_routing, "require_department_manage", lambda *_a, **_kw: None)
    monkeypatch.setattr(_routing, "wait_briefly_for_locks", lambda _db: None)
    monkeypatch.setattr(_routing, "lock_modules", lambda _db, _ids: {})


def _payload(name: str = "Guard") -> dict[str, Any]:
    return {
        "name": name,
        "kind": "condition",
        "severity": "refuse",
        "match": "all",
        "conditions": [
            {"left": f"{{f:{uuid7()}}}", "operator": "=", "right": {"literal": 1}}
        ],
        "message": "Guard failed",
    }


def test_route_errors_map_relationship_integrity_and_database_failures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Domain and persistence failures answer their documented status without leaking detail."""

    db = _FakeDB(module=_module())
    client = _client(db, monkeypatch)

    monkeypatch.setattr(
        router_mod,
        "_managed_module",
        lambda *_a, **_kw: (_ for _ in ()).throw(RelationshipConflict("Link unavailable")),
    )
    response = client.get(f"/api/modules/{MODULE_ID}/guards")
    assert response.status_code == 409
    assert response.json()["detail"] == "Link unavailable"
    assert response.headers["cache-control"] == "private, no-store"

    _allow(monkeypatch)
    monkeypatch.setattr(
        router_mod, "_managed_module", lambda _db, _identity, _mid: (_module(), _actor())
    )
    monkeypatch.setattr(router_mod, "_lock_department_module", lambda *_a, **_kw: None)
    monkeypatch.setattr(calc_service, "active_fields", lambda _db, _mid: [])
    monkeypatch.setattr(
        guard_service,
        "validate_guard_definition",
        lambda **_kw: {"conditions": [], "required_field_id": None},
    )

    db.commit_error = IntegrityError("INSERT", {}, Exception("duplicate"))
    response = client.post(f"/api/modules/{MODULE_ID}/guards", json=_payload())
    assert response.status_code == 409
    assert response.json()["detail"] == "Unable to save the guard"
    assert db.rollbacks == 2

    db.commit_error = SQLAlchemyError("database down")
    response = client.post(f"/api/modules/{MODULE_ID}/guards", json=_payload())
    assert response.status_code == 503
    assert response.json()["detail"] == "Guards are temporarily unavailable"
    assert db.rollbacks == 3


def test_managed_module_answers_hidden_module_and_forbidden_department(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A missing module is 404; a module without a live managed department is 403."""

    _allow(monkeypatch)

    db = _FakeDB(module=None)
    client = _client(db, monkeypatch)
    response = client.post(f"/api/modules/{MODULE_ID}/guards", json=_payload())
    assert response.status_code == 404
    assert response.json()["detail"] == "Module not found"

    db = _FakeDB(module=_module())
    db.department = None
    client = _client(db, monkeypatch)
    response = client.post(f"/api/modules/{MODULE_ID}/guards", json=_payload())
    assert response.status_code == 403
    assert response.json()["detail"] == "Forbidden"


def test_lock_department_module_hides_a_module_closed_after_the_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The lock re-reads the module; a close that landed first is still a hidden 404."""

    _allow(monkeypatch)
    closed = _module()
    closed.is_deleted = True
    db = _FakeDB(module=closed)
    client = _client(db, monkeypatch)
    monkeypatch.setattr(
        router_mod, "_managed_module", lambda _db, _identity, _mid: (closed, _actor())
    )
    response = client.post(f"/api/modules/{MODULE_ID}/guards", json=_payload())
    assert response.status_code == 404
    assert response.json()["detail"] == "Module not found"


def test_guard_lookup_answers_404_before_and_after_the_row_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A missing or closed guard is 404 whether read directly or through the lock helper."""

    _allow(monkeypatch)
    guard_id = uuid7()

    db = _FakeDB(module=_module(), guard=None)
    client = _client(db, monkeypatch)
    response = client.delete(f"/api/guards/{guard_id}")
    assert response.status_code == 404
    assert response.json()["detail"] == "Guard not found"

    guard = _guard(guard_id)
    db.guard = guard
    monkeypatch.setattr(router_mod, "lock_row", lambda *_a, **_kw: None)
    client = _client(db, monkeypatch)
    monkeypatch.setattr(
        router_mod, "_managed_module", lambda _db, _identity, _mid: (_module(), _actor())
    )
    monkeypatch.setattr(router_mod, "_lock_department_module", lambda *_a, **_kw: None)
    response = client.patch(
        f"/api/guards/{guard_id}",
        json={"message": "New message"},
        headers={"If-Match": f'"{guard.updated_at.isoformat()}"'},
    )
    assert response.status_code == 404
    assert response.json()["detail"] == "Guard not found"


def test_create_answers_name_conflict_guard_limit_and_stores_a_normalized_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Creation refuses duplicates and the 50-guard limit, then stores the validated shape."""

    _allow(monkeypatch)
    db = _FakeDB(module=_module(), guard=None)
    client = _client(db, monkeypatch)

    db.scalars_result = [_guard(name="Taken")]
    response = client.post(f"/api/modules/{MODULE_ID}/guards", json=_payload("Taken"))
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "guard_name_conflict"

    db.scalars_result = [_guard(name=f"Guard {index}", position=index) for index in range(50)]
    response = client.post(f"/api/modules/{MODULE_ID}/guards", json=_payload("Fresh"))
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "limit_reached"

    normalized = {
        "conditions": [
            {"left": f"{{f:{uuid7()}}}", "operator": "=", "right": {"literal": "1"}}
        ],
        "required_field_id": None,
    }
    monkeypatch.setattr(calc_service, "active_fields", lambda _db, _mid: [])
    monkeypatch.setattr(
        guard_service, "validate_guard_definition", lambda **_kw: dict(normalized)
    )
    db.scalars_result = []
    response = client.post(f"/api/modules/{MODULE_ID}/guards", json=_payload())

    assert response.status_code == 201
    assert response.headers["location"] == f"/api/guards/{db.added[0].id}"
    assert db.added[0].conditions == normalized["conditions"]
    assert db.added[0].position == 0
    assert db.commits == 1 and db.refreshes == 1


def test_update_applies_name_conflict_required_field_and_repair_rules(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """PATCH resolves required_field_id by payload, validates structure, and clears repair."""

    _allow(monkeypatch)
    monkeypatch.setattr(
        router_mod, "_managed_module", lambda _db, _identity, _mid: (_module(), _actor())
    )
    monkeypatch.setattr(router_mod, "_lock_department_module", lambda *_a, **_kw: None)
    calls: list[dict[str, Any]] = []
    validated = {
        "conditions": [
            {"left": f"{{f:{uuid7()}}}", "operator": "=", "right": {"literal": "2"}}
        ],
        "required_field_id": None,
    }

    def _validate(**kwargs: Any) -> dict[str, Any]:
        calls.append(kwargs)
        return dict(validated)

    monkeypatch.setattr(guard_service, "validate_guard_definition", _validate)
    monkeypatch.setattr(calc_service, "active_fields", lambda _db, _mid: [])

    def _patch(
        guard: ModuleGuard, payload: dict[str, Any]
    ) -> tuple[Any, _FakeDB]:
        db = _FakeDB(module=_module(), guard=guard)
        db.scalars_result = [guard]
        monkeypatch.setattr(router_mod, "lock_row", lambda *_a, **_kw: guard)
        client = _client(db, monkeypatch)
        response = client.patch(
            f"/api/guards/{guard.id}",
            json=payload,
            headers={"If-Match": f'"{guard.updated_at.isoformat()}"'},
        )
        return response, db

    guard = _guard(name="First")
    response, db = _patch(guard, {"required_field_id": None})
    assert response.status_code == 200
    assert calls and calls[-1]["required_field_id"] is None
    assert guard.required_field_id is None
    assert guard.conditions == validated["conditions"]
    assert db.commits == 1

    required_id = uuid7()
    guard = _guard(name="Second", kind="required_when", required_field_id=required_id)
    response, _db = _patch(guard, {"kind": "condition"})
    assert response.status_code == 200
    assert guard.kind == "condition"
    assert guard.required_field_id is None

    calls.clear()
    guard = _guard(name="Third", kind="required_when", required_field_id=required_id)
    guard.repair = {"reason": "field_closed", "field_id": str(uuid7())}
    response, _db = _patch(guard, {"enabled": True})
    assert response.status_code == 200
    assert calls and calls[-1]["required_field_id"] == required_id
    assert guard.repair is None
    assert guard.enabled is True

    calls.clear()
    guard = _guard(name="Fourth")
    other = _guard(name="Taken")
    db = _FakeDB(module=_module(), guard=guard)
    db.scalars_result = [guard, other]
    monkeypatch.setattr(router_mod, "lock_row", lambda *_a, **_kw: guard)
    client = _client(db, monkeypatch)
    response = client.patch(
        f"/api/guards/{guard.id}",
        json={"name": "Taken"},
        headers={"If-Match": f'"{guard.updated_at.isoformat()}"'},
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "guard_name_conflict"

    calls.clear()
    guard = _guard(name="Fifth")
    db = _FakeDB(module=_module(), guard=guard)
    db.scalars_result = [guard]
    monkeypatch.setattr(router_mod, "lock_row", lambda *_a, **_kw: guard)
    client = _client(db, monkeypatch)
    response = client.patch(
        f"/api/guards/{guard.id}",
        json={"message": "Changed"},
        headers={"If-Match": f'"{guard.updated_at.isoformat()}"'},
    )
    assert response.status_code == 200
    assert calls == []
    assert guard.message == "Changed"


def test_close_guard_soft_deletes_and_compacts_positions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """DELETE closes the guard and leaves the module's live positions dense."""

    _allow(monkeypatch)
    monkeypatch.setattr(
        router_mod, "_managed_module", lambda _db, _identity, _mid: (_module(), _actor())
    )
    monkeypatch.setattr(router_mod, "_lock_department_module", lambda *_a, **_kw: None)
    first = _guard(name="First", position=0)
    target = _guard(name="Target", position=1)
    last = _guard(name="Last", position=2)
    db = _FakeDB(module=_module(), guard=target)
    db.scalars_result = [first, target, last]
    monkeypatch.setattr(router_mod, "lock_row", lambda *_a, **_kw: target)
    client = _client(db, monkeypatch)

    response = client.delete(f"/api/guards/{target.id}")

    assert response.status_code == 204
    assert target.is_deleted is True
    assert target.deleted_at is not None
    assert (first.position, last.position) == (0, 1)
    assert db.commits == 1


def test_create_keeps_a_field_reference_in_the_stored_form(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A valid decimal condition stores ids, not editor names, through the real validator."""

    _allow(monkeypatch)
    field = Field(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        name="Amount",
        type=FieldType.DECIMAL,
        required=False,
        position=0,
        is_deleted=False,
        config={},
        created_at=NOW,
        updated_at=NOW,
    )
    db = _FakeDB(module=_module(), guard=None)
    client = _client(db, monkeypatch)
    monkeypatch.setattr(calc_service, "active_fields", lambda _db, _mid: [field])

    response = client.post(
        f"/api/modules/{MODULE_ID}/guards",
        json={
            "name": "Positive",
            "kind": "condition",
            "severity": "refuse",
            "conditions": [
                {"left": "{Amount}", "operator": ">", "right": {"literal": 0}}
            ],
            "message": "Amount must be positive",
        },
    )

    assert response.status_code == 201
    assert db.added[0].conditions == [
        {"left": f"{{f:{field.id}}}", "operator": ">", "right": {"literal": "0"}}
    ]
