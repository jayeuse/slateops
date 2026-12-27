"""U9: department links, rollup/lookup validation, D9 warnings, and record explanation (no DB).

Covers:
- AC-9 (Plan AC-4/AC-5): POST /api/modules/{module_id}/links and DELETE /api/links/{field_id}
  (department manage required, cross-department refused 409, self-link refused 422,
  bound link delete refused 409 not_manager_link, in-use link refused 409 field_in_use)
- Rollup/lookup config validation (Q6 one-hop, Q13 no out-path inside arithmetic,
  cross-dept link refused, non-numeric rollup operand refused)
- AC-8 (D9): check route emits readers_cannot_read_source warning when target readers
  do not superset this module's readers
- AC-7: GET /api/records/{record_id}/calculated returns operands, link name, count, and
  linked_records only when caller can read the linked module
"""

from __future__ import annotations

import importlib
from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from uuid6 import uuid7

from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
from app.core.database import get_db
from app.systems.access.policy.checks import forbidden, module_hidden
from app.systems.access.users.models import User
from app.systems.openview.automations import _routing
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record

AUTOMATIONS_ROUTER = "app.systems.openview.automations.router"
LINKS_ROUTER = "app.systems.openview.automations.links_router"
RECORD_CALC_ROUTER = "app.systems.openview.automations.record_calculated_router"
AUTOMATIONS_SERVICE = "app.systems.openview.automations.service"

ORG_ID = UUID("01a5c000-0000-7000-8000-000000000001")
DEPT_ID = UUID("01a5c000-0000-7000-8000-000000000002")
OTHER_DEPT_ID = UUID("01a5c000-0000-7000-8000-000000000003")
PAYLIST_ID = UUID("01a5c000-0000-7000-8000-000000000004")
RECEIVABLE_ID = UUID("01a5c000-0000-7000-8000-000000000005")
OTHER_MOD_ID = UUID("01a5c000-0000-7000-8000-000000000006")
NOW = datetime(2026, 12, 6, 12, 0, tzinfo=UTC)


def _mod(name: str) -> Any:
    try:
        return importlib.import_module(name)
    except ModuleNotFoundError as error:
        pytest.fail(f"{name} is missing: {error}", pytrace=False)


def _user(name: str = "manager") -> User:
    return User(
        id=uuid7(), username=name, email=f"{name}@example.com", status="active", is_deleted=False
    )


def _dept(dept_id: UUID = DEPT_ID, name: str = "Payroll") -> Department:
    dept = Department(id=dept_id, org_id=ORG_ID, department_name=name, is_deleted=False)
    dept.deleted_at = None
    return dept


def _module(mod_id: UUID, dept_id: UUID, name: str) -> Module:
    mod = Module(
        id=mod_id, org_id=ORG_ID, department_id=dept_id, module_name=name, is_deleted=False
    )
    mod.deleted_at = None
    return mod


def _field(
    module: Module,
    name: str,
    position: int,
    field_type: FieldType = FieldType.NUMBER,
    *,
    config: dict[str, Any] | None = None,
    target_module_id: UUID | None = None,
    multiple_targets: bool | None = None,
    multiple_sources: bool | None = None,
    added_by_department_id: UUID | None = None,
) -> Field:
    item = Field(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=module.id,
        name=name,
        type=field_type,
        required=False,
        position=position,
        config=config or {},
        relationship_target_module_id=target_module_id,
        relationship_multiple_targets=multiple_targets,
        relationship_multiple_sources=multiple_sources,
        added_by_department_id=added_by_department_id,
        is_deleted=False,
    )
    item.created_at = NOW
    item.updated_at = NOW
    item.deleted_at = None
    item.performed_by = None
    return item


class _Rows(list[Any]):
    def all(self) -> list[Any]:
        return list(self)

    def first(self) -> Any | None:
        return self[0] if self else None


class _FakeSession:
    def __init__(self, departments: list[Department], modules: list[Module], fields: list[Field]):
        self.departments = {d.id: d for d in departments}
        self.modules = {m.id: m for m in modules}
        self.fields = list(fields)
        self.info: dict[str, Any] = {}
        self.added: list[Any] = []
        self.commits = 0

    def get(self, model: Any, ident: UUID, **_kwargs: Any) -> Any | None:
        if model is Department:
            return self.departments.get(ident)
        if model is Module:
            return self.modules.get(ident)
        if model is Field:
            return next((f for f in self.fields if f.id == ident), None)
        return None

    def scalar(self, statement: Any, *_args: Any, **_kwargs: Any) -> Any | None:
        rows = self._rows(statement)
        return rows[0] if rows else None

    def scalars(self, statement: Any, *_args: Any, **_kwargs: Any) -> _Rows:
        return _Rows(self._rows(statement))

    def execute(self, statement: Any, *_args: Any, **_kwargs: Any) -> _Rows:
        return _Rows(self._rows(statement))

    def _rows(self, statement: Any) -> list[Any]:
        descriptions = getattr(statement, "column_descriptions", None) or []
        entity = descriptions[0].get("entity") if descriptions else None
        if entity is Department:
            return list(self.departments.values())
        if entity is Module:
            return list(self.modules.values())
        if entity is Field:
            return [f for f in self.fields if not f.is_deleted]
        return []

    def add(self, item: Any) -> None:
        self.added.append(item)
        if isinstance(item, Field):
            if item.id is None:
                item.id = uuid7()
            item.created_at = NOW
            item.updated_at = NOW
            item.deleted_at = None
            item.is_deleted = False
            item.performed_by = None
            self.fields.append(item)

    def flush(self) -> None:
        for item in self.added:
            if getattr(item, "id", None) is None:
                item.id = uuid7()

    def commit(self) -> None:
        self.commits += 1

    def rollback(self) -> None:
        return None

    def refresh(self, _item: Any, **_kwargs: Any) -> None:
        return None

    def in_nested_transaction(self) -> bool:
        return False

    def get_transaction(self) -> None:
        return None

    def get_nested_transaction(self) -> None:
        return None

    def connection(self) -> Any:
        return SimpleNamespace(exec_driver_sql=lambda *_args, **_kwargs: None)


def _links_client(
    db: _FakeSession,
    monkeypatch: pytest.MonkeyPatch,
    *,
    dept_manage: bool = True,
    hidden_targets: set[UUID] | None = None,
) -> TestClient:
    links = _mod(LINKS_ROUTER)
    actor = _user()
    hidden = hidden_targets or set()

    def mod_access(_db: Any, _user: Any, mod_id: UUID, _level: Any) -> None:
        if mod_id in hidden:
            raise module_hidden()

    def fresh_access(_db: Any, *, module_id: UUID, **_kw: Any) -> User:
        if module_id in hidden:
            raise module_hidden()
        return actor

    def dept_check(_db: Any, _actor: Any, _dept_id: UUID) -> None:
        if not dept_manage:
            raise forbidden()

    monkeypatch.setattr(links, "require_module_access", mod_access)
    monkeypatch.setattr(_routing, "require_module_access", mod_access)
    monkeypatch.setattr(_routing, "require_fresh_module_access", fresh_access)
    monkeypatch.setattr(links, "require_department_manage", dept_check)
    monkeypatch.setattr(_routing, "require_department_manage", dept_check)

    app = FastAPI()
    app.include_router(links.router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: actor
    app.dependency_overrides[get_current_identity] = lambda: CurrentIdentity(
        actor, uuid7(), False, False
    )
    return TestClient(app)


def test_links_routes_registered_under_api() -> None:
    from app.main import create_app

    paths = set(create_app().openapi()["paths"])
    assert "/api/modules/{module_id}/links" in paths
    assert "/api/links/{field_id}" in paths
    assert "/api/records/{record_id}/calculated" in paths


def test_create_in_department_link_succeeds_with_provenance(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-9 / Plan AC-5: manager creates an in-department link with added_by_department_id."""

    dept = _dept()
    paylist = _module(PAYLIST_ID, DEPT_ID, "Paylist")
    receivable = _module(RECEIVABLE_ID, DEPT_ID, "Receivable")
    salary = _field(paylist, "Salary", 0)
    db = _FakeSession([dept], [paylist, receivable], [salary])
    client = _links_client(db, monkeypatch)

    resp = client.post(
        f"/api/modules/{PAYLIST_ID}/links",
        json={
            "name": "Receivable",
            "target_module_id": str(RECEIVABLE_ID),
            "multiple_targets": False,
            "multiple_sources": True,
        },
    )

    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["type"] == "relationship"
    assert body["relationship_target_module_id"] == str(RECEIVABLE_ID)
    assert body["relationship_multiple_targets"] is False
    assert body["relationship_multiple_sources"] is True
    assert body["added_by_department_id"] == str(DEPT_ID)
    assert body["position"] == 1
    assert resp.headers["cache-control"] == "private, no-store"


def test_create_link_refuses_cross_department_self_link_and_non_manager(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-9: cross-department link -> 409; self-link -> 422; module-only-manage -> 403."""

    dept = _dept()
    other_dept = _dept(OTHER_DEPT_ID, "Finance")
    paylist = _module(PAYLIST_ID, DEPT_ID, "Paylist")
    other_mod = _module(OTHER_MOD_ID, OTHER_DEPT_ID, "Invoices")
    db = _FakeSession([dept, other_dept], [paylist, other_mod], [])

    cross = _links_client(db, monkeypatch).post(
        f"/api/modules/{PAYLIST_ID}/links",
        json={
            "name": "Invoice",
            "target_module_id": str(OTHER_MOD_ID),
            "multiple_targets": False,
            "multiple_sources": True,
        },
    )
    assert cross.status_code == 409
    assert cross.json()["detail"]["code"] == "link_outside_department"

    self_link = _links_client(db, monkeypatch).post(
        f"/api/modules/{PAYLIST_ID}/links",
        json={
            "name": "Self",
            "target_module_id": str(PAYLIST_ID),
            "multiple_targets": False,
            "multiple_sources": True,
        },
    )
    assert self_link.status_code == 422
    assert self_link.json()["detail"]["code"] == "self_link"

    denied = _links_client(db, monkeypatch, dept_manage=False).post(
        f"/api/modules/{PAYLIST_ID}/links",
        json={
            "name": "Invoice",
            "target_module_id": str(OTHER_MOD_ID),
            "multiple_targets": False,
            "multiple_sources": True,
        },
    )
    assert denied.status_code == 403


def test_delete_link_refuses_sandbox_bound_link_and_in_use_link(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Spec 3.3: DELETE /api/links/{id} refuses Sandbox links (not_manager_link) and used links."""

    dept = _dept()
    paylist = _module(PAYLIST_ID, DEPT_ID, "Paylist")
    receivable = _module(RECEIVABLE_ID, DEPT_ID, "Receivable")
    bound_link = _field(
        paylist,
        "Bound",
        0,
        FieldType.RELATIONSHIP,
        target_module_id=RECEIVABLE_ID,
        multiple_targets=False,
        multiple_sources=True,
        added_by_department_id=None,
    )
    mgr_link = _field(
        paylist,
        "Receivable",
        1,
        FieldType.RELATIONSHIP,
        target_module_id=RECEIVABLE_ID,
        multiple_targets=False,
        multiple_sources=True,
        added_by_department_id=DEPT_ID,
    )
    salary = _field(paylist, "Salary", 2)
    rollup = _field(
        receivable,
        "Total",
        0,
        FieldType.CALCULATED,
        config={
            "expression": f"SUM({{l:{mgr_link.id}:in:{salary.id}}})",
            "kind": "rollup",
            "result_type": "decimal",
            "repair": None,
        },
    )
    db = _FakeSession([dept], [paylist, receivable], [bound_link, mgr_link, salary, rollup])
    client = _links_client(db, monkeypatch)

    resp_bound = client.delete(f"/api/links/{bound_link.id}")
    assert resp_bound.status_code == 409
    assert resp_bound.json()["detail"]["code"] == "not_manager_link"

    resp_used = client.delete(f"/api/links/{mgr_link.id}")
    assert resp_used.status_code == 409
    assert resp_used.json()["detail"]["code"] == "field_in_use"
    assert resp_used.json()["detail"]["dependents"][0]["id"] == str(rollup.id)


def test_calculated_config_accepts_rollup_and_lookup_and_enforces_q6_and_q13() -> None:
    """Spec 2, Q6, Q13: rollup/lookup config parsing, one-hop, and no out-path in arithmetic."""

    service = _mod(AUTOMATIONS_SERVICE)
    paylist = _module(PAYLIST_ID, DEPT_ID, "Paylist")
    receivable = _module(RECEIVABLE_ID, DEPT_ID, "Receivable")
    budget = _field(receivable, "Budget", 0, FieldType.NUMBER)
    salary = _field(paylist, "Salary", 0, FieldType.DECIMAL)
    title = _field(paylist, "Employee", 1, FieldType.TEXT)
    link = _field(
        paylist,
        "Receivable",
        2,
        FieldType.RELATIONSHIP,
        target_module_id=RECEIVABLE_ID,
        multiple_targets=False,
        multiple_sources=True,
        added_by_department_id=DEPT_ID,
    )
    existing_rollup = _field(
        receivable,
        "Remaining",
        1,
        FieldType.CALCULATED,
        config={
            "expression": f"{{f:{budget.id}}} - SUM({{l:{link.id}:in:{salary.id}}})",
            "kind": "rollup",
            "result_type": "decimal",
            "repair": None,
        },
    )
    all_fields = [budget, salary, title, link, existing_rollup]
    modules = {PAYLIST_ID: paylist, RECEIVABLE_ID: receivable}

    # Valid rollup on Receivable
    cfg_rollup = service.calculated_config(
        RECEIVABLE_ID,
        [budget, existing_rollup],
        "{Budget} - SUM({Paylist → Salary})",
        name="Remaining 2",
        links=[link],
        linked_fields=all_fields,
        modules=modules,
    )
    assert cfg_rollup["kind"] == "rollup"
    assert cfg_rollup["result_type"] == "decimal"
    assert cfg_rollup["expression"] == f"{{f:{budget.id}}} - SUM({{l:{link.id}:in:{salary.id}}})"

    # Valid lookup on Paylist
    cfg_lookup = service.calculated_config(
        PAYLIST_ID,
        [salary, title, link],
        "{Receivable → Budget}",
        name="Client budget",
        links=[link],
        linked_fields=all_fields,
        modules=modules,
    )
    assert cfg_lookup["kind"] == "lookup"
    assert cfg_lookup["result_type"] == "number"
    assert cfg_lookup["source_field_id"] == str(budget.id)

    # Q13: out-path inside arithmetic refused
    with pytest.raises(HTTPException) as out_arith:
        service.calculated_config(
            PAYLIST_ID,
            [salary, link],
            "{Receivable → Budget} + 1",
            name="Bad",
            links=[link],
            linked_fields=all_fields,
            modules=modules,
        )
    assert out_arith.value.status_code == 422
    assert out_arith.value.detail["reason"] == "path_usage"

    # Q6: one-hop refuses reading another rollup
    with pytest.raises(HTTPException) as hop_err:
        service.calculated_config(
            PAYLIST_ID,
            [salary, link],
            "{Receivable → Remaining}",
            name="Bad hop",
            links=[link],
            linked_fields=all_fields,
            modules=modules,
        )
    assert hop_err.value.status_code == 422

    # Non-numeric rollup operand refused
    with pytest.raises(HTTPException) as text_err:
        service.calculated_config(
            RECEIVABLE_ID,
            [budget],
            "SUM({Paylist → Employee})",
            name="Bad text sum",
            links=[link],
            linked_fields=all_fields,
            modules=modules,
        )
    assert text_err.value.status_code == 422
    assert text_err.value.detail["reason"] == "not_numeric"


def test_d9_warning_emitted_when_linked_readers_do_not_superset_module_readers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-8 / D9: readers_cannot_read_source warning when linked readers miss a reader."""

    service = _mod(AUTOMATIONS_SERVICE)
    receivable = _module(RECEIVABLE_ID, DEPT_ID, "Receivable")
    paylist = _module(PAYLIST_ID, DEPT_ID, "Paylist")
    link = _field(
        paylist,
        "Receivable",
        0,
        FieldType.RELATIONSHIP,
        target_module_id=RECEIVABLE_ID,
        multiple_targets=False,
        multiple_sources=True,
    )
    reader_r, manager_m = uuid7(), uuid7()
    ops = _mod("app.systems.openview.automations.calculated_ops")
    monkeypatch.setattr(
        ops,
        "module_reader_ids",
        lambda _db, mod_id: frozenset({reader_r, manager_m})
        if mod_id == RECEIVABLE_ID
        else frozenset({manager_m}),
    )

    from app.common.expressions.grammar import parse_stored

    node = parse_stored(f"COUNT({{l:{link.id}:in}})").node
    warnings = service.d9_warnings(
        Mock(),
        RECEIVABLE_ID,
        node,
        links=[link],
        modules={PAYLIST_ID: paylist, RECEIVABLE_ID: receivable},
    )

    assert len(warnings) == 1
    assert warnings[0].code == "readers_cannot_read_source"
    assert warnings[0].module_id == PAYLIST_ID
    assert warnings[0].module_name == "Paylist"


def test_record_calculated_endpoint_hides_linked_titles_without_read_access(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-7 / Spec 3.5: GET /api/records/{id}/calculated hides linked records if unreadable."""

    rc = _mod(RECORD_CALC_ROUTER)
    paylist = _module(PAYLIST_ID, DEPT_ID, "Paylist")
    receivable = _module(RECEIVABLE_ID, DEPT_ID, "Receivable")
    budget = _field(receivable, "Budget", 0, FieldType.NUMBER)
    salary = _field(paylist, "Salary", 0, FieldType.NUMBER)
    link = _field(
        paylist,
        "Receivable",
        1,
        FieldType.RELATIONSHIP,
        target_module_id=RECEIVABLE_ID,
        multiple_targets=False,
        multiple_sources=True,
    )
    remaining = _field(
        receivable,
        "Remaining",
        1,
        FieldType.CALCULATED,
        config={
            "expression": f"{{f:{budget.id}}} - SUM({{l:{link.id}:in:{salary.id}}})",
            "kind": "rollup",
            "result_type": "decimal",
            "repair": None,
        },
    )
    rec = Record(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=RECEIVABLE_ID,
        is_deleted=False,
        data={str(budget.id): 1000},
    )
    actor = _user("reader")
    monkeypatch.setattr(rc, "record_access", lambda *_a, **_kw: (rec, "read"))
    monkeypatch.setattr(
        rc,
        "explain_record_calculated",
        lambda _db, _user, _rec: rc.RecordCalculatedResponse(
            record_id=rec.id,
            fields=[
                rc.RecordCalculatedField(
                    field_id=remaining.id,
                    name="Remaining",
                    kind="rollup",
                    result_type="decimal",
                    value="900",
                    state="ok",
                    explanation=rc.RecordCalculatedExplanation(
                        operands=[
                            rc.RecordCalculatedOperand(
                                field_id=budget.id, label="Budget", value=1000
                            )
                        ],
                        links=[
                            rc.RecordCalculatedLink(
                                link_id=link.id,
                                link_name="Receivable",
                                linked_module_id=PAYLIST_ID,
                                linked_module_name="Paylist",
                                function="SUM",
                                aggregate_value="100",
                                linked_count=2,
                                can_read_linked_module=False,
                                linked_records=[],
                            )
                        ],
                    ),
                )
            ],
        ),
    )

    app = FastAPI()
    app.include_router(rc.router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: Mock()
    app.dependency_overrides[get_current_user] = lambda: actor
    client = TestClient(app)

    resp = client.get(f"/api/records/{rec.id}/calculated")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["fields"][0]["value"] == "900"
    assert body["fields"][0]["explanation"]["links"][0]["linked_count"] == 2
    assert body["fields"][0]["explanation"]["links"][0]["linked_records"] == []


def test_explain_record_calculated_direct_populates_operands_and_hides_unreadable_linked_titles(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-7: direct explain_record_calculated builds operand labels and gates titles."""

    rc = _mod(RECORD_CALC_ROUTER)
    paylist = _module(PAYLIST_ID, DEPT_ID, "Paylist")
    receivable = _module(RECEIVABLE_ID, DEPT_ID, "Receivable")
    budget = _field(receivable, "Budget", 0, FieldType.NUMBER)
    salary = _field(paylist, "Salary", 0, FieldType.NUMBER)
    link = _field(
        paylist,
        "Receivable",
        1,
        FieldType.RELATIONSHIP,
        target_module_id=RECEIVABLE_ID,
        multiple_targets=False,
        multiple_sources=True,
    )
    remaining = _field(
        receivable,
        "Remaining",
        1,
        FieldType.CALCULATED,
        config={
            "expression": f"{{f:{budget.id}}} - SUM({{l:{link.id}:in:{salary.id}}})",
            "kind": "rollup",
            "result_type": "decimal",
            "repair": None,
        },
    )
    rec = Record(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=RECEIVABLE_ID,
        is_deleted=False,
        data={str(budget.id): 1000},
    )
    actor = _user("reader")

    db = Mock()
    db.scalars.side_effect = [
        [budget, remaining],
        SimpleNamespace(all=lambda: [link]),
        SimpleNamespace(all=lambda: [paylist]),
        SimpleNamespace(all=lambda: [salary]),
    ]
    db.execute.return_value = SimpleNamespace(all=lambda: [(rec.id, remaining.id, "900")])
    db.scalar.return_value = 2
    monkeypatch.setattr(rc, "can_read_module", lambda *_a, **_kw: False)
    monkeypatch.setattr(
        rc.rollups,
        "fetch_rollup_aggregates",
        lambda *_a, **_kw: {(rec.id, str(link.id), "in", str(salary.id), "SUM"): Decimal("100")},
    )

    resp = rc.explain_record_calculated(db, actor, rec)
    assert len(resp.fields) == 1
    item = resp.fields[0]
    assert item.state == "ok"
    assert item.value == "900"
    assert item.explanation is not None
    assert item.explanation.operands[0].label == "Budget"
    assert item.explanation.operands[0].value == 1000
    # The reader cannot read the Paylist module, so only the count and the aggregate remain.
    assert item.explanation.links[0].link_name is None
    assert item.explanation.links[0].linked_module_id is None
    assert item.explanation.links[0].linked_module_name is None
    assert item.explanation.links[0].linked_count == 2
    assert item.explanation.links[0].can_read_linked_module is False
    assert item.explanation.links[0].linked_records == []
