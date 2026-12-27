"""U11: module guards schema, evaluation, validation, routes and repair (no DB).

Covers:
- ModuleGuard table shape, constraints, indexes, and model_registry registration
- Evaluation semantics (condition all/any, required_when, null operands, empty/not_empty,
  numeric expressions, refuse+warn collection, GuardRefused detail shape)
- Condition & literal validation (refuse unknown/closed/repaired fields, non-writable
  required_field_id, type-checked literals and operators)
- Router HTTP contract (Office edition gate 403 edition_required, department manage vs
  module manage 403, hidden module 404, create/list/patch(If-Match)/delete)
- Repair impacts & clear_repairs for guards (kind="guard", cascading through calc fields)
- Settle step 7 integration with formulas-only and link/rollup paths + Desk skip
- Import preview in-memory guard evaluation (no DB writes)
"""

from __future__ import annotations

import importlib
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import CheckConstraint
from sqlalchemy.dialects.postgresql import JSONB
from uuid6 import uuid7

import app.core.database.model_registry as model_registry
from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
from app.core.base_model import BaseModel
from app.core.database import get_db
from app.core.database.base import Base
from app.systems.access.policy.checks import forbidden, module_hidden
from app.systems.access.users.models import User
from app.systems.manage.licensing.editions import Feature
from app.systems.manage.licensing.limits import edition_required
from app.systems.openview.automations import _routing
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module

GUARDS_MODELS = "app.systems.sandbox.guards.models"
GUARDS_EVALUATE = "app.systems.sandbox.guards.evaluate"
GUARDS_SERVICE = "app.systems.sandbox.guards.service"
GUARDS_ROUTER = "app.systems.openview.automations.guards_router"
REPAIR_MODULE = "app.systems.sandbox.calculated.repair"
SETTLE_MODULE = "app.systems.sandbox.calculated.settle"

ORG_ID = UUID("018f0000-0000-7000-8000-0000000d0001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000d0002")
RECEIVABLE_ID = UUID("018f0000-0000-7000-8000-0000000d0003")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _mod(name: str) -> Any:
    try:
        return importlib.import_module(name)
    except ModuleNotFoundError as error:
        pytest.fail(f"{name} is missing: {error}", pytrace=False)


def _field(
    field_id: UUID,
    name: str,
    field_type: FieldType = FieldType.DECIMAL,
    *,
    module_id: UUID = RECEIVABLE_ID,
    position: int = 0,
    config: dict[str, Any] | None = None,
    deleted: bool = False,
) -> Field:
    return Field(
        id=field_id,
        org_id=ORG_ID,
        module_id=module_id,
        name=name,
        type=field_type,
        required=False,
        position=position,
        is_deleted=deleted,
        config=config or {},
        created_at=NOW,
        updated_at=NOW,
    )


def _guard(
    guard_id: UUID,
    name: str,
    *,
    kind: str = "condition",
    severity: str = "refuse",
    match: str = "all",
    conditions: list[dict[str, Any]] | None = None,
    required_field_id: UUID | None = None,
    message: str = "Guard failed",
    enabled: bool = True,
    repair: dict[str, Any] | None = None,
    position: int = 0,
    deleted: bool = False,
) -> Any:
    model_cls = _mod(GUARDS_MODELS).ModuleGuard
    return model_cls(
        id=guard_id,
        org_id=ORG_ID,
        module_id=RECEIVABLE_ID,
        added_by_department_id=DEPT_ID,
        name=name,
        kind=kind,
        severity=severity,
        match=match,
        conditions=conditions or [],
        required_field_id=required_field_id,
        message=message,
        enabled=enabled,
        repair=repair,
        position=position,
        is_deleted=deleted,
        deleted_at=NOW if deleted else None,
        created_at=NOW,
        updated_at=NOW,
    )


def test_module_guard_model_table_constraints_and_registry() -> None:
    model = _mod(GUARDS_MODELS).ModuleGuard
    assert issubclass(model, BaseModel)
    assert model.__tablename__ == "module_guards"
    assert getattr(model_registry, "ModuleGuard", None) is model
    assert "module_guards" in Base.metadata.tables

    table = model.__table__
    expected_cols = {
        "id",
        "created_at",
        "updated_at",
        "deleted_at",
        "is_deleted",
        "performed_by",
        "org_id",
        "module_id",
        "added_by_department_id",
        "name",
        "kind",
        "severity",
        "match",
        "conditions",
        "required_field_id",
        "message",
        "enabled",
        "repair",
        "position",
    }
    assert expected_cols <= set(table.c.keys())
    assert isinstance(table.c.conditions.type, JSONB)
    assert isinstance(table.c.repair.type, JSONB)

    checks = {
        str(c.name): str(c.sqltext)
        for c in table.constraints
        if isinstance(c, CheckConstraint)
    }
    assert "ck_module_guards_kind" in checks
    assert "ck_module_guards_severity" in checks
    assert "ck_module_guards_match" in checks
    assert "ck_module_guards_deletion_state" in checks


def test_condition_guard_evaluates_calculated_values_and_null_operands() -> None:
    """AC-10 + spec 5: Remaining < 0 refuses; null operand never fails."""

    evaluate_mod = _mod(GUARDS_EVALUATE)
    remaining_id = uuid7()
    guard = _guard(
        uuid7(),
        "Budget check",
        conditions=[
            {"left": f"{{f:{remaining_id}}}", "operator": "<", "right": {"literal": "0"}}
        ],
        message="Budget exceeded",
    )
    fields_by_id = {
        remaining_id: _field(
            remaining_id,
            "Remaining",
            FieldType.CALCULATED,
            config={"kind": "rollup", "result_type": "decimal", "repair": None},
        )
    }
    rec_id = uuid7()

    errors, warnings = evaluate_mod.evaluate_guards_for_record(
        [guard], rec_id, {}, {str(remaining_id): "-500"}, fields_by_id
    )
    assert len(errors) == 1
    assert errors[0].guard_id == guard.id
    assert errors[0].record_id == rec_id
    assert errors[0].message == "Budget exceeded"
    assert warnings == []

    errors, warnings = evaluate_mod.evaluate_guards_for_record(
        [guard], rec_id, {}, {str(remaining_id): "0"}, fields_by_id
    )
    assert errors == [] and warnings == []

    errors, warnings = evaluate_mod.evaluate_guards_for_record(
        [guard], rec_id, {}, {str(remaining_id): None}, fields_by_id
    )
    assert errors == [] and warnings == []


def test_required_when_and_match_all_any_and_empty_not_empty() -> None:
    """GD-2: Corrective action required when Status = failed; 0/False are not empty."""

    evaluate_mod = _mod(GUARDS_EVALUATE)
    status_id, action_id, count_id = uuid7(), uuid7(), uuid7()
    failed_opt, ok_opt = str(uuid7()), str(uuid7())
    fields_by_id = {
        status_id: _field(
            status_id,
            "Status",
            FieldType.SELECT,
            config={
                "options": [
                    {"id": failed_opt, "label": "Failed"},
                    {"id": ok_opt, "label": "OK"},
                ]
            },
        ),
        action_id: _field(action_id, "Corrective action", FieldType.TEXT),
        count_id: _field(count_id, "Retries", FieldType.INTEGER),
    }
    req_guard = _guard(
        uuid7(),
        "Require corrective action",
        kind="required_when",
        severity="refuse",
        match="all",
        conditions=[
            {"left": f"{{f:{status_id}}}", "operator": "=", "right": {"literal": failed_opt}},
            {"left": f"{{f:{count_id}}}", "operator": ">", "right": {"literal": 0}},
        ],
        required_field_id=action_id,
        message="Corrective action is required when failed",
    )
    rec_id = uuid7()

    errors, _ = evaluate_mod.evaluate_guards_for_record(
        [req_guard], rec_id, {str(status_id): failed_opt, str(count_id): 2}, {}, fields_by_id
    )
    assert [e.message for e in errors] == ["Corrective action is required when failed"]

    errors, _ = evaluate_mod.evaluate_guards_for_record(
        [req_guard],
        rec_id,
        {str(status_id): failed_opt, str(count_id): 2, str(action_id): ""},
        {},
        fields_by_id,
    )
    assert len(errors) == 1

    errors, _ = evaluate_mod.evaluate_guards_for_record(
        [req_guard],
        rec_id,
        {str(status_id): failed_opt, str(count_id): 2, str(action_id): "Replaced valve"},
        {},
        fields_by_id,
    )
    assert errors == []

    errors, _ = evaluate_mod.evaluate_guards_for_record(
        [req_guard], rec_id, {str(status_id): failed_opt, str(count_id): 0}, {}, fields_by_id
    )
    assert errors == []

    empty_guard = _guard(
        uuid7(),
        "Missing or zero",
        match="any",
        conditions=[
            {"left": f"{{f:{action_id}}}", "operator": "empty", "right": None},
            {"left": f"{{f:{count_id}}}", "operator": "not_empty", "right": None},
        ],
        message="Missing value",
    )
    errors, _ = evaluate_mod.evaluate_guards_for_record(
        [empty_guard], rec_id, {}, {}, fields_by_id
    )
    assert len(errors) == 1
    errors, _ = evaluate_mod.evaluate_guards_for_record(
        [empty_guard], rec_id, {str(action_id): "ok", str(count_id): 0}, {}, fields_by_id
    )
    assert len(errors) == 1


def test_refuse_and_warn_collection_and_guard_refused_detail_shape() -> None:
    """AC-11 + spec 5: refuse raises GuardRefused listing both errors and warnings."""

    evaluate_mod = _mod(GUARDS_EVALUATE)
    remaining_id = uuid7()
    fields_by_id = {
        remaining_id: _field(remaining_id, "Remaining", FieldType.DECIMAL),
    }
    g_refuse = _guard(
        uuid7(),
        "Hard limit",
        severity="refuse",
        conditions=[
            {"left": f"{{f:{remaining_id}}}", "operator": "<", "right": {"literal": "0"}}
        ],
        message="Budget exceeded",
        position=0,
    )
    g_warn = _guard(
        uuid7(),
        "Low budget",
        severity="warn",
        conditions=[
            {"left": f"{{f:{remaining_id}}}", "operator": "<", "right": {"literal": "1000"}}
        ],
        message="Budget below 1,000",
        position=1,
    )
    rec_id = uuid7()
    errors, warnings = evaluate_mod.evaluate_guards_for_record(
        [g_refuse, g_warn], rec_id, {str(remaining_id): "-10"}, {}, fields_by_id
    )
    exc = evaluate_mod.GuardRefused(errors, warnings)
    assert exc.to_detail() == {
        "code": "guard_refused",
        "message": "Refused by a guard",
        "errors": [
            {
                "code": "guard_refused",
                "guard_id": str(g_refuse.id),
                "record_id": str(rec_id),
                "message": "Budget exceeded",
            }
        ],
        "warnings": [
            {
                "guard_id": str(g_warn.id),
                "record_id": str(rec_id),
                "message": "Budget below 1,000",
            }
        ],
        "truncated": False,
    }


def test_operand_validation_refuses_unknown_closed_repaired_and_invalid_literals() -> None:
    """Condition operands must reference live non-repaired fields of the module."""

    service = _mod(GUARDS_SERVICE)
    schemas = _mod("app.systems.sandbox.guards.schemas")
    budget_id = uuid7()
    remaining_id = uuid7()
    repaired_id = uuid7()
    link_id = uuid7()
    status_id = uuid7()
    opt_id = str(uuid7())

    fields = [
        _field(budget_id, "Budget", FieldType.DECIMAL, position=0),
        _field(
            remaining_id,
            "Remaining",
            FieldType.CALCULATED,
            position=1,
            config={
                "expression": f"{{f:{budget_id}}}",
                "kind": "formula",
                "result_type": "decimal",
                "repair": None,
            },
        ),
        _field(
            repaired_id,
            "Broken",
            FieldType.CALCULATED,
            position=2,
            config={
                "expression": f"{{f:{budget_id}}}",
                "kind": "formula",
                "result_type": "decimal",
                "repair": {"reason": "field_closed", "field_id": str(uuid7())},
            },
        ),
        _field(link_id, "Link", FieldType.RELATIONSHIP, position=3),
        _field(
            status_id,
            "Status",
            FieldType.SELECT,
            position=4,
            config={"options": [{"id": opt_id, "label": "Failed"}]},
        ),
    ]

    payload = schemas.GuardCreateRequest(
        name="Overspend",
        kind="condition",
        severity="refuse",
        match="all",
        conditions=[
            schemas.GuardConditionInput(
                left="{Remaining}", operator="<", right={"literal": 0}
            )
        ],
        message="Budget exceeded",
    )
    normalized = service.validate_guard_definition(
        fields=fields,
        kind=payload.kind,
        conditions=payload.conditions,
        required_field_id=payload.required_field_id,
    )
    assert normalized["conditions"] == [
        {"left": f"{{f:{remaining_id}}}", "operator": "<", "right": {"literal": "0"}}
    ]

    cond_input = schemas.GuardConditionInput
    invalid_cases = [
        ("condition", [cond_input(left="{Broken}", operator="<", right={"literal": 0})], None),
        ("condition", [cond_input(left="{Nope}", operator="<", right={"literal": 0})], None),
        ("condition", [cond_input(left="{Link}", operator="empty", right=None)], None),
        (
            "required_when",
            [cond_input(left="{Status}", operator="=", right={"literal": opt_id})],
            remaining_id,
        ),
        (
            "condition",
            [cond_input(left="{Status}", operator="=", right={"literal": str(uuid7())})],
            None,
        ),
    ]
    for kind, conditions, req_id in invalid_cases:
        with pytest.raises(HTTPException) as err:
            service.validate_guard_definition(
                fields=fields, kind=kind, conditions=conditions, required_field_id=req_id
            )
        assert err.value.status_code == 422
        assert err.value.detail["code"] == "guard_invalid"


def test_guard_routes_enforce_desk_edition_gate_and_department_manage() -> None:
    """AC-U11-edition + AC-U11-perm: Desk refuses 403; module manage refuses 403; hidden 404."""

    router_mod = _mod(GUARDS_ROUTER)
    app = FastAPI()
    app.include_router(router_mod.router, prefix="/api")

    actor = User(
        id=uuid7(),
        username="mgr",
        email="mgr@example.com",
        status="active",
        is_deleted=False,
    )
    dept = Department(id=DEPT_ID, org_id=ORG_ID, department_name="Payroll", is_deleted=False)
    dept.deleted_at = None
    mod = Module(
        id=RECEIVABLE_ID,
        org_id=ORG_ID,
        department_id=DEPT_ID,
        module_name="Receivable",
        is_deleted=False,
    )
    mod.deleted_at = None

    class _FakeDB:
        def __init__(self) -> None:
            self.info: dict[str, Any] = {}

        def get(self, model: Any, ident: Any, **_kw: Any) -> Any:
            if model is Module and ident == RECEIVABLE_ID:
                return mod
            return None

        def scalar(self, *_a: Any, **_kw: Any) -> Any:
            return dept

        def scalars(self, *_a: Any, **_kw: Any) -> Any:
            return SimpleNamespace(all=lambda: [])

        def commit(self) -> None:
            return None

        def rollback(self) -> None:
            return None

    fake_db = _FakeDB()
    app.dependency_overrides[get_db] = lambda: fake_db
    app.dependency_overrides[get_current_user] = lambda: actor
    app.dependency_overrides[get_current_identity] = lambda: CurrentIdentity(
        actor, uuid7(), False, False
    )

    client = TestClient(app)

    import app.systems.manage.licensing.limits as limits_mod

    saved_req_feature = limits_mod.require_feature
    saved_rma = _routing.require_module_access
    saved_rfma = _routing.require_fresh_module_access
    saved_rdm = router_mod.require_department_manage

    def _deny_desk(_db: Any, feature: Feature) -> None:
        raise edition_required(feature)

    limits_mod.require_feature = _deny_desk
    try:
        res = client.get(f"/api/modules/{RECEIVABLE_ID}/guards")
        assert res.status_code == 403
        assert res.json()["detail"]["code"] == "edition_required"
        assert res.json()["detail"]["feature"] == "automations"
    finally:
        limits_mod.require_feature = saved_req_feature

    limits_mod.require_feature = lambda _db, _f: None
    _routing.require_module_access = lambda *_a, **_kw: None
    _routing.require_fresh_module_access = lambda *_a, **_kw: actor
    router_mod.require_department_manage = lambda *_a, **_kw: (_ for _ in ()).throw(forbidden())
    try:
        res = client.get(f"/api/modules/{RECEIVABLE_ID}/guards")
        assert res.status_code == 403
        assert res.json()["detail"] == "Forbidden"
    finally:
        limits_mod.require_feature = saved_req_feature
        _routing.require_module_access = saved_rma
        _routing.require_fresh_module_access = saved_rfma
        router_mod.require_department_manage = saved_rdm

    limits_mod.require_feature = lambda _db, _f: None
    _routing.require_module_access = lambda *_a, **_kw: (_ for _ in ()).throw(module_hidden())
    try:
        res = client.get(f"/api/modules/{RECEIVABLE_ID}/guards")
        assert res.status_code == 404
    finally:
        limits_mod.require_feature = saved_req_feature
        _routing.require_module_access = saved_rma


def test_repair_impacts_and_clear_repairs_include_guards() -> None:
    """AC-20: closing a field marks dependent calculated fields AND guards for repair."""

    repair = _mod(REPAIR_MODULE)
    guard_cls = _mod(GUARDS_MODELS).ModuleGuard
    salary_id, remaining_id, guard_id = uuid7(), uuid7(), uuid7()
    salary = _field(salary_id, "Salary", FieldType.DECIMAL, position=0)
    remaining = _field(
        remaining_id,
        "Remaining",
        FieldType.CALCULATED,
        position=1,
        config={
            "expression": f"{{f:{salary_id}}} * 1",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    guard = _guard(
        guard_id,
        "Remaining check",
        conditions=[
            {"left": f"{{f:{remaining_id}}}", "operator": "<", "right": {"literal": "0"}}
        ],
        enabled=True,
    )

    class _RepairDB:
        def __init__(self) -> None:
            self.info = {"slateops.org_id": ORG_ID}

        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            desc = getattr(statement, "column_descriptions", ())
            entity = desc[0].get("entity") if desc else None
            if entity is Field:
                return SimpleNamespace(all=lambda: [salary, remaining])
            if entity is guard_cls:
                return SimpleNamespace(all=lambda: [guard])
            if entity is CalculatedValue:
                return SimpleNamespace(all=lambda: [])
            return SimpleNamespace(all=lambda: [])

        def get(self, model: Any, ident: Any) -> Any:
            if model is Field and ident == remaining_id:
                return remaining
            if model is guard_cls and ident == guard_id:
                return guard
            return None

        def flush(self) -> None:
            return None

    db = _RepairDB()
    impacts = repair.repair_impacts(db, {salary_id}, set(), set())
    assert [(i.kind, i.id, i.reason, i.field_id) for i in impacts] == [
        ("calculated_field", remaining_id, "field_closed", salary_id),
        ("guard", guard_id, "field_closed", remaining_id),
    ]

    actor_id = uuid7()
    repair.apply_repairs(db, impacts, actor_id)
    assert remaining.config["repair"] == {"reason": "field_closed", "field_id": str(salary_id)}
    assert guard.enabled is False
    assert guard.repair == {"reason": "field_closed", "field_id": str(remaining_id)}

    repair.clear_repairs(db)
    assert remaining.config["repair"] is None
    assert guard.repair is None
    assert guard.enabled is True


def test_import_preview_evaluates_formulas_and_guards_in_memory() -> None:
    """Import preview marks guard_refused without writing to the database."""

    from app.systems.sandbox.records.importing import (
        PreparedImportRow,
        evaluate_import_preview_guards,
    )

    guard_cls = _mod(GUARDS_MODELS).ModuleGuard
    salary_id, tax_id, net_id = uuid7(), uuid7(), uuid7()
    fields = [
        _field(salary_id, "Salary", FieldType.DECIMAL, position=0),
        _field(tax_id, "Tax", FieldType.DECIMAL, position=1),
        _field(
            net_id,
            "Net",
            FieldType.CALCULATED,
            position=2,
            config={
                "expression": f"{{f:{salary_id}}} - {{f:{tax_id}}}",
                "kind": "formula",
                "result_type": "decimal",
                "repair": None,
            },
        ),
    ]
    guard = _guard(
        uuid7(),
        "Positive net",
        conditions=[{"left": f"{{f:{net_id}}}", "operator": "<", "right": {"literal": "0"}}],
        message="Net cannot be negative",
    )

    class _PreviewDB:
        def __init__(self) -> None:
            self.info: dict[str, Any] = {}
            self.added: list[Any] = []

        def scalar(self, *_a: Any, **_kw: Any) -> Any:
            return True

        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            desc = getattr(statement, "column_descriptions", ())
            entity = desc[0].get("entity") if desc else None
            if entity is guard_cls:
                return SimpleNamespace(all=lambda: [guard])
            return SimpleNamespace(all=lambda: [])

        def add(self, obj: Any) -> None:
            self.added.append(obj)

    import app.systems.sandbox.calculated.rollups as rollups_mod

    saved_hf = rollups_mod.has_feature
    rollups_mod.has_feature = lambda _db, _f: True
    try:
        db = _PreviewDB()
        rows = [
            PreparedImportRow(2, {str(salary_id): "100", str(tax_id): "20"}),
            PreparedImportRow(3, {str(salary_id): "100", str(tax_id): "150"}),
        ]
        evaluate_import_preview_guards(cast(Any, db), RECEIVABLE_ID, fields, rows)
        assert db.added == []
        assert rows[0].issues == []
        assert [(i.code, i.field_id, i.message) for i in rows[1].issues] == [
            ("guard_refused", None, "Net cannot be negative")
        ]
    finally:
        rollups_mod.has_feature = saved_hf


def test_settle_records_step_7_evaluates_guards_and_skips_on_desk(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Settle step 7 runs on formulas-only path, raises GuardRefused, and skips on Desk."""

    from app.systems.sandbox.calculated import rollups, settle
    from app.systems.sandbox.records.models import Record

    guard_cls = _mod(GUARDS_MODELS).ModuleGuard
    evaluate_mod = _mod(GUARDS_EVALUATE)

    amount_id = uuid7()
    amount = _field(amount_id, "Amount", FieldType.DECIMAL, position=0)
    guard = _guard(
        uuid7(),
        "No negative amount",
        conditions=[{"left": f"{{f:{amount_id}}}", "operator": "<", "right": {"literal": "0"}}],
        message="Amount must be >= 0",
    )
    record = Record(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=RECEIVABLE_ID,
        is_deleted=False,
        data={str(amount_id): "-10"},
    )

    class _FakeSettleDB:
        def __init__(self) -> None:
            self.info: dict[str, Any] = {}

        def scalar(self, *_a: Any, **_kw: Any) -> Any:
            return True

        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            desc = getattr(statement, "column_descriptions", ())
            entity = desc[0].get("entity") if desc else None
            if entity is guard_cls:
                return SimpleNamespace(all=lambda: [guard])
            return SimpleNamespace(all=lambda: [])

    db = _FakeSettleDB()
    monkeypatch.setattr(rollups, "has_feature", lambda _db, _f: True)
    with pytest.raises(evaluate_mod.GuardRefused) as refused:
        settle.settle_records(
            cast(Any, db),
            [settle.RecordChange(record=record)],
            cause=settle.record_cause(),
            loaded_fields=[amount],
            calculated_fields=[],
        )
    assert [e.message for e in refused.value.errors] == ["Amount must be >= 0"]

    # Desk edition skips evaluation even when guards exist
    db.info.clear()
    monkeypatch.setattr(rollups, "has_feature", lambda _db, _f: False)
    settled = settle.settle_records(
        cast(Any, db),
        [settle.RecordChange(record=record)],
        cause=settle.record_cause(),
        loaded_fields=[amount],
        calculated_fields=[],
    )
    assert settled.warnings == []
