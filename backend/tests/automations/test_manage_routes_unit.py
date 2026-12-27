"""One contract for the four routers a department manager uses to change a module's rules.

Calculated fields, guards, automations and links share the access check, the lock and the
translation of database errors; each keeps its own words.
"""

from collections.abc import Callable
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError, OperationalError

from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
from app.core.database import get_db
from app.systems.access.policy.checks import forbidden, module_hidden
from app.systems.access.users.models import User
from app.systems.manage.licensing import limits
from app.systems.openview.automations import guards_router, links_router, rules_router
from app.systems.openview.automations import router as calculated_router
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import FieldType
from app.systems.sandbox.modules.models import Module

ORG_ID = UUID("018f0000-0000-7000-8000-0000000e5001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000e5002")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000e5003")
ITEM_ID = UUID("018f0000-0000-7000-8000-0000000e5004")
ACTOR_ID = UUID("018f0000-0000-7000-8000-0000000e5005")
SESSION_ID = UUID("018f0000-0000-7000-8000-0000000e5006")

ROUTERS = [
    pytest.param(
        calculated_router,
        f"/api/calculated-fields/{ITEM_ID}",
        "Unable to save the calculated field",
        "Calculated fields are temporarily unavailable",
        id="calculated fields",
    ),
    pytest.param(
        guards_router,
        f"/api/guards/{ITEM_ID}",
        "Unable to save the guard",
        "Guards are temporarily unavailable",
        id="guards",
    ),
    pytest.param(
        rules_router,
        f"/api/automations/{ITEM_ID}",
        "Unable to save the automation",
        "Automations are temporarily unavailable",
        id="automations",
    ),
    pytest.param(
        links_router,
        f"/api/links/{ITEM_ID}",
        "Unable to save the calculated field",
        "Calculated fields are temporarily unavailable",
        id="links",
    ),
]


class _FakeDB:
    """Holds one open module and one item of it; a hook runs when the department is locked."""

    def __init__(self, item: Any) -> None:
        self.info: dict[str, Any] = {}
        self.item = item
        self.module = Module(
            id=MODULE_ID,
            org_id=ORG_ID,
            department_id=DEPT_ID,
            module_name="Paylist",
            is_deleted=False,
        )
        self.department = Department(
            id=DEPT_ID, org_id=ORG_ID, department_name="Payroll", is_deleted=False
        )
        self.get_error: Exception | None = None
        self.on_department_lock: Callable[[], None] = lambda: None
        self.commits = 0
        self.rollbacks = 0

    def get(self, model: Any, _ident: Any, **_kw: Any) -> Any:
        if self.get_error is not None:
            raise self.get_error
        return self.module if model is Module else self.item

    def scalar(self, *_a: Any, **_kw: Any) -> Any:
        self.on_department_lock()
        return self.department

    def connection(self) -> Any:
        return SimpleNamespace(exec_driver_sql=lambda *_a, **_kw: None)

    def get_transaction(self) -> Any:
        return self

    def get_nested_transaction(self) -> None:
        return None

    def commit(self) -> None:
        self.commits += 1

    def rollback(self) -> None:
        self.rollbacks += 1


def _item(router: Any) -> Any:
    kind = FieldType.RELATIONSHIP if router is links_router else FieldType.CALCULATED
    return SimpleNamespace(
        id=ITEM_ID,
        module_id=MODULE_ID,
        type=kind,
        is_deleted=False,
        deleted_at=None,
        added_by_department_id=DEPT_ID,
        updated_at=datetime(2026, 12, 6, 14, 0, tzinfo=UTC),
    )


def _delete(
    router: Any,
    path: str,
    db: _FakeDB,
    monkeypatch: pytest.MonkeyPatch,
    *,
    hidden: bool = False,
    manages: bool = True,
) -> Any:
    actor = User(id=ACTOR_ID, username="mgr", email="mgr@example.com", status="active")

    def module_access(*_a: Any, **_kw: Any) -> None:
        if hidden:
            raise module_hidden()

    def department_manage(*_a: Any, **_kw: Any) -> None:
        if not manages:
            raise forbidden()

    access = router
    monkeypatch.setattr(access, "require_module_access", module_access)
    monkeypatch.setattr(access, "require_fresh_module_access", lambda *_a, **_kw: actor)
    monkeypatch.setattr(access, "require_department_manage", department_manage)
    monkeypatch.setattr(limits, "require_feature", lambda _db, _feature: None)

    app = FastAPI()
    app.include_router(router.router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: actor
    app.dependency_overrides[get_current_identity] = lambda: CurrentIdentity(
        actor, SESSION_ID, False, False
    )
    return TestClient(app).delete(path)


@pytest.mark.parametrize(("router", "path", "conflict", "outage"), ROUTERS)
def test_a_hidden_module_is_not_found_and_a_reader_is_refused(
    router: Any, path: str, conflict: str, outage: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = _FakeDB(_item(router))

    hidden = _delete(router, path, db, monkeypatch, hidden=True)
    reader = _delete(router, path, db, monkeypatch, manages=False)

    assert (hidden.status_code, reader.status_code) == (404, 403)
    assert hidden.headers["cache-control"] == "private, no-store"
    assert reader.headers["cache-control"] == "private, no-store"
    assert db.commits == 0
    assert db.item.is_deleted is False


@pytest.mark.parametrize(("router", "path", "conflict", "outage"), ROUTERS)
def test_a_module_that_closes_during_the_lock_is_not_found_and_saves_nothing(
    router: Any, path: str, conflict: str, outage: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = _FakeDB(_item(router))
    db.on_department_lock = lambda: setattr(db.module, "is_deleted", True)

    response = _delete(router, path, db, monkeypatch)

    assert response.status_code == 404
    assert (db.commits, db.rollbacks) == (0, 1)
    assert db.item.is_deleted is False


@pytest.mark.parametrize(("router", "path", "conflict", "outage"), ROUTERS)
def test_a_module_that_moves_during_the_lock_is_refused_and_saves_nothing(
    router: Any, path: str, conflict: str, outage: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = _FakeDB(_item(router))
    db.on_department_lock = lambda: setattr(db.module, "department_id", ITEM_ID)

    response = _delete(router, path, db, monkeypatch)

    assert response.status_code == 403
    assert (db.commits, db.rollbacks) == (0, 1)
    assert db.item.is_deleted is False


@pytest.mark.parametrize(("router", "path", "conflict", "outage"), ROUTERS)
def test_database_failures_answer_in_the_words_of_the_router(
    router: Any, path: str, conflict: str, outage: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = _FakeDB(_item(router))

    db.get_error = IntegrityError("DELETE", {}, Exception("hidden detail"))
    refused = _delete(router, path, db, monkeypatch)
    db.get_error = OperationalError("DELETE", {}, Exception("hidden detail"))
    down = _delete(router, path, db, monkeypatch)

    assert (refused.status_code, refused.json()) == (409, {"detail": conflict})
    assert (down.status_code, down.json()) == (503, {"detail": outage})
    assert refused.headers["cache-control"] == "private, no-store"
    assert down.headers["cache-control"] == "private, no-store"
    assert (db.commits, db.rollbacks) == (0, 2)
