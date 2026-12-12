"""U11: guard evaluation branches and transaction cache (no DB, spec 5).

Covers the comparison rules per field type, malformed stored conditions, numeric and
link expressions, required_when skips, warn-guard read projections, settle step 7
target assembly, and the ``GuardRefused`` to 409 translation.
"""

from __future__ import annotations

from contextlib import nullcontext
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards import evaluate
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.guards.schemas import GuardError, GuardRefused
from app.systems.sandbox.records.models import Record

ORG_ID = UUID("018f0000-0000-7000-8000-0000000e1001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000e1002")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000e1003")
OTHER_MODULE_ID = UUID("018f0000-0000-7000-8000-0000000e1004")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _field(
    field_id: UUID,
    name: str,
    field_type: FieldType = FieldType.DECIMAL,
    *,
    module_id: UUID = MODULE_ID,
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
        position=0,
        is_deleted=deleted,
        config=config or {},
        created_at=NOW,
        updated_at=NOW,
    )


def _guard(
    guard_id: UUID,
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
    module_id: UUID = MODULE_ID,
) -> ModuleGuard:
    return ModuleGuard(
        id=guard_id,
        org_id=ORG_ID,
        module_id=module_id,
        added_by_department_id=DEPT_ID,
        name=f"guard-{guard_id}",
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


def _triggers(
    condition: dict[str, Any],
    data: dict[str, Any],
    calculated: dict[str, Any],
    fields_by_id: dict[UUID, Field],
) -> bool:
    guard = _guard(uuid7(), conditions=[condition])
    errors, warnings = evaluate.evaluate_guards_for_record(
        [guard], uuid7(), data, calculated, fields_by_id
    )
    assert warnings == []
    return bool(errors)


def test_org_guard_cache_is_limited_to_one_transaction_and_organization() -> None:
    """The guard-existence cache is dropped on commit, rollback, or another transaction."""

    db = Session()
    try:
        evaluate.remember_org_has_guards(db, ORG_ID, True)
        assert evaluate._GUARD_CACHE_KEY not in db.info

        db.begin()
        evaluate.remember_org_has_guards(db, ORG_ID, True)
        assert evaluate.recall_org_has_guards(db, ORG_ID) is True

        db.info[evaluate._GUARD_CACHE_KEY] = (object(), ORG_ID, True)
        assert evaluate.recall_org_has_guards(db, ORG_ID) is None
        assert evaluate._GUARD_CACHE_KEY not in db.info

        evaluate.remember_org_has_guards(db, ORG_ID, True)
        assert evaluate.recall_org_has_guards(db, uuid7()) is None
        assert evaluate._GUARD_CACHE_KEY not in db.info

        evaluate.remember_org_has_guards(db, ORG_ID, False)
        evaluate.clear_org_guards_cache(db)
        assert evaluate._GUARD_CACHE_KEY not in db.info
    finally:
        db.close()

    non_session = SimpleNamespace(info={})
    assert evaluate.recall_org_has_guards(non_session, ORG_ID) is None
    evaluate.remember_org_has_guards(non_session, ORG_ID, True)
    evaluate.clear_org_guards_cache(non_session)


def test_has_org_guards_answers_from_cache_feature_gate_and_one_query(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """One statement answers guard existence per transaction; Desk answers without a query."""

    class _HasGuardsDB:
        def __init__(self) -> None:
            self.info: dict[str, Any] = {}
            self.queries = 0

        def scalar(self, *_a: Any, **_kw: Any) -> Any:
            self.queries += 1
            return True

    db = _HasGuardsDB()
    monkeypatch.setattr(evaluate.rollups, "has_feature", lambda _db, _feature: True)
    assert evaluate.has_org_guards(db, ORG_ID) is True
    assert evaluate.has_org_guards(db, ORG_ID) is True
    assert db.queries == 2

    cached_session = SimpleNamespace(info={}, scalar=lambda *_a, **_kw: False)
    evaluate.remember_org_has_guards(cached_session, ORG_ID, True)
    monkeypatch.setattr(evaluate, "recall_org_has_guards", lambda _db, _org: True)
    assert evaluate.has_org_guards(cached_session, ORG_ID) is True

    monkeypatch.setattr(evaluate.rollups, "has_feature", lambda _db, _feature: False)
    monkeypatch.setattr(evaluate, "recall_org_has_guards", lambda _db, _org: None)
    desk = _HasGuardsDB()
    assert evaluate.has_org_guards(desk, ORG_ID) is False
    assert desk.queries == 0

    class _AutoflushDB(_HasGuardsDB):
        no_autoflush = nullcontext()

    monkeypatch.setattr(evaluate.rollups, "has_feature", lambda _db, _feature: True)
    assert evaluate.has_org_guards(_AutoflushDB(), ORG_ID) is True


def test_evaluate_skips_inactive_empty_and_unresolved_required_when_guards() -> None:
    """Only live enabled repair-free guards with conditions and a live required field run."""

    amount = _field(uuid7(), "Amount", FieldType.DECIMAL)
    action = _field(uuid7(), "Action", FieldType.TEXT)
    filled = _field(uuid7(), "Filled", FieldType.TEXT)
    closed = _field(uuid7(), "Closed", FieldType.TEXT, deleted=True)
    true_condition = {
        "left": f"{{f:{amount.id}}}",
        "operator": ">",
        "right": {"literal": "0"},
    }
    guards = [
        _guard(uuid7(), conditions=[true_condition], enabled=False),
        _guard(uuid7(), conditions=[true_condition], deleted=True),
        _guard(uuid7(), conditions=[true_condition], repair={"reason": "field_closed"}),
        _guard(uuid7(), conditions=[]),
        _guard(uuid7(), kind="required_when", conditions=[true_condition]),
        _guard(
            uuid7(),
            kind="required_when",
            conditions=[true_condition],
            required_field_id=uuid7(),
        ),
        _guard(
            uuid7(),
            kind="required_when",
            conditions=[true_condition],
            required_field_id=closed.id,
        ),
        _guard(
            uuid7(),
            kind="required_when",
            severity="warn",
            conditions=[true_condition],
            required_field_id=action.id,
        ),
        _guard(
            uuid7(),
            kind="required_when",
            severity="warn",
            conditions=[true_condition],
            required_field_id=filled.id,
        ),
    ]
    fields_by_id = {amount.id: amount, action.id: action, filled.id: filled, closed.id: closed}
    record_id = uuid7()

    errors, warnings = evaluate.evaluate_guards_for_record(
        guards, record_id, {str(amount.id): "5", str(filled.id): "done"}, {}, fields_by_id
    )

    assert errors == []
    assert [w.guard_id for w in warnings] == [guards[-2].id]


def test_compare_condition_evaluates_numeric_operators_and_malformed_values() -> None:
    """Numeric operands compare as decimals; a non-decimal operand never matches."""

    amount = _field(uuid7(), "Amount", FieldType.DECIMAL)
    other = _field(uuid7(), "Other", FieldType.INTEGER)
    fields = {amount.id: amount, other.id: other}
    left = f"{{f:{amount.id}}}"
    data = {str(amount.id): "10", str(other.id): "4"}

    assert _triggers({"left": left, "operator": "<=", "right": {"literal": "10"}}, data, {}, fields)
    assert _triggers({"left": left, "operator": ">", "right": {"literal": "5"}}, data, {}, fields)
    assert _triggers({"left": left, "operator": ">=", "right": {"literal": "10"}}, data, {}, fields)
    assert _triggers({"left": left, "operator": "=", "right": {"literal": "10"}}, data, {}, fields)
    assert not _triggers(
        {"left": left, "operator": "!=", "right": {"literal": "10"}}, data, {}, fields
    )
    assert not _triggers(
        {"left": left, "operator": "<", "right": {"literal": "not-a-number"}}, data, {}, fields
    )
    assert not _triggers(
        {"left": left, "operator": "<", "right": {"literal": "10"}},
        {str(amount.id): "not-a-number"},
        {},
        fields,
    )
    assert not _triggers(
        {"left": left, "operator": "<", "right": {"literal": "10"}}, {}, {}, fields
    )
    assert not _triggers({"left": left, "operator": "<", "right": 5}, data, {}, fields)
    assert not _triggers(
        {"left": left, "operator": "<", "right": f"{{f:{uuid7()}}}"}, data, {}, fields
    )
    assert _triggers(
        {"left": left, "operator": ">", "right": f"{{f:{other.id}}}"}, data, {}, fields
    )


def test_compare_condition_handles_date_datetime_boolean_select_and_type_errors() -> None:
    """Each typed field compares in its own domain; mismatched values never raise."""

    due = _field(uuid7(), "Due", FieldType.DATE)
    at = _field(uuid7(), "At", FieldType.DATETIME)
    flag = _field(uuid7(), "Flag", FieldType.BOOLEAN)
    status = _field(uuid7(), "Status", FieldType.SELECT)
    fields = {due.id: due, at.id: at, flag.id: flag, status.id: status}
    due_left = f"{{f:{due.id}}}"
    at_left = f"{{f:{at.id}}}"
    flag_left = f"{{f:{flag.id}}}"

    assert _triggers(
        {"left": due_left, "operator": "<", "right": {"literal": "2026-12-07"}},
        {str(due.id): "2026-12-06"},
        {},
        fields,
    )
    assert not _triggers(
        {"left": due_left, "operator": "<", "right": {"literal": "2026-12-07"}},
        {str(due.id): "not-a-date"},
        {},
        fields,
    )
    assert not _triggers(
        {"left": due_left, "operator": "<", "right": {"literal": 5}}, {str(due.id): 5}, {}, fields
    )
    assert _triggers(
        {"left": at_left, "operator": "<", "right": {"literal": "2026-12-07T00:00:00+00:00"}},
        {str(at.id): "2026-12-06T00:00:00+00:00"},
        {},
        fields,
    )
    assert not _triggers(
        {"left": at_left, "operator": "<", "right": {"literal": 5}}, {str(at.id): 5}, {}, fields
    )
    assert not _triggers(
        {"left": at_left, "operator": "<", "right": {"literal": "2026-12-07"}},
        {str(at.id): "not-a-datetime"},
        {},
        fields,
    )
    assert _triggers(
        {"left": flag_left, "operator": "!=", "right": {"literal": False}},
        {str(flag.id): True},
        {},
        fields,
    )
    assert not _triggers(
        {"left": flag_left, "operator": "=", "right": {"literal": True}},
        {str(flag.id): 1},
        {},
        fields,
    )
    assert not _triggers(
        {"left": flag_left, "operator": "<", "right": {"literal": True}},
        {str(flag.id): False},
        {},
        fields,
    )
    assert _triggers(
        {"left": f"{{f:{status.id}}}", "operator": "<", "right": {"literal": "b"}},
        {str(status.id): "a"},
        {},
        fields,
    )
    assert not _triggers(
        {"left": f"{{f:{status.id}}}", "operator": "<", "right": {"literal": 5}},
        {str(status.id): {"malformed": True}},
        {},
        fields,
    )


def test_compare_condition_reads_expressions_paths_and_refuses_malformed_shapes() -> None:
    """Stored expressions compute decimals; bad nodes and shapes answer no match."""

    amount = _field(uuid7(), "Amount", FieldType.DECIMAL)
    other = _field(uuid7(), "Other", FieldType.DECIMAL)
    repaired = _field(
        uuid7(),
        "Repaired",
        FieldType.CALCULATED,
        config={"kind": "formula", "result_type": "decimal", "repair": {"reason": "x"}},
    )
    calc = _field(
        uuid7(),
        "Calc",
        FieldType.CALCULATED,
        config={"kind": "formula", "result_type": "decimal", "repair": None},
    )
    fields = {amount.id: amount, other.id: other, repaired.id: repaired, calc.id: calc}
    data = {str(amount.id): "10", str(other.id): "3"}
    left = f"{{f:{amount.id}}}"

    assert _triggers(
        {
            "left": f"{{f:{amount.id}}} + {{f:{other.id}}}",
            "operator": ">",
            "right": {"literal": "12"},
        },
        data,
        {},
        fields,
    )
    assert not _triggers(
        {"left": f"{{f:{uuid7()}}}", "operator": "=", "right": {"literal": "1"}}, data, {}, fields
    )
    assert not _triggers(
        {"left": f"{{f:{repaired.id}}}", "operator": "=", "right": {"literal": "1"}},
        data,
        {},
        fields,
    )
    assert _triggers(
        {"left": f"{{f:{calc.id}}}", "operator": ">", "right": {"literal": "4"}},
        data,
        {str(calc.id): "5"},
        fields,
    )
    assert not _triggers(
        {"left": left, "operator": "~", "right": {"literal": "1"}}, data, {}, fields
    )
    assert not _triggers(
        {"left": "{" + f"l:{uuid7()}:in" + "}", "operator": ">", "right": {"literal": "0"}},
        data,
        {},
        fields,
    )
    assert not _triggers(
        {"left": "COUNT({" + f"l:{uuid7()}:in" + "})", "operator": ">", "right": {"literal": "0"}},
        data,
        {},
        fields,
    )
    assert not _triggers(
        {"left": "{broken", "operator": "=", "right": {"literal": "1"}}, data, {}, fields
    )
    assert not _triggers(
        {"left": left, "operator": "=", "right": "{broken"}, data, {}, fields
    )
    assert not _triggers(
        {"left": None, "operator": "=", "right": {"literal": "1"}}, data, {}, fields
    )
    assert not _triggers(
        {"left": left, "operator": None, "right": {"literal": "1"}}, data, {}, fields
    )
    assert not _triggers({"left": left}, data, {}, fields)
    assert _triggers({"left": left, "operator": "empty", "right": None}, {}, {}, fields)
    assert _triggers({"left": left, "operator": "not_empty", "right": None}, data, {}, fields)


def test_active_module_guards_groups_by_module_and_filters_severity() -> None:
    """One query groups live repair-free guards by module, optionally one severity."""

    first = _guard(uuid7(), position=0)
    second = _guard(uuid7(), severity="warn", module_id=OTHER_MODULE_ID, position=1)

    class _GuardQueryDB:
        def __init__(self) -> None:
            self.statements: list[Any] = []

        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            self.statements.append(statement)
            return SimpleNamespace(all=lambda: [first, second])

    db = _GuardQueryDB()
    assert evaluate._active_module_guards(db, ORG_ID, []) == {}
    grouped = evaluate._active_module_guards(
        db, ORG_ID, [MODULE_ID, OTHER_MODULE_ID, MODULE_ID], severity="refuse"
    )
    assert grouped == {MODULE_ID: [first], OTHER_MODULE_ID: [second]}
    assert "module_guards.severity" in str(db.statements[-1])


def test_record_warnings_for_rows_rechecks_only_matching_warn_guards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-10 reads re-evaluate warn guards per module; other modules stay untouched."""

    amount = _field(uuid7(), "Amount", FieldType.DECIMAL)
    guard = _guard(
        uuid7(),
        severity="warn",
        conditions=[{"left": f"{{f:{amount.id}}}", "operator": "<", "right": {"literal": "5"}}],
        message="Low amount",
    )
    record_a, record_b = uuid7(), uuid7()

    class _RowsDB:
        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            desc = getattr(statement, "column_descriptions", ())
            entity = desc[0].get("entity") if desc else None
            if entity is ModuleGuard:
                return SimpleNamespace(all=lambda: [guard])
            return SimpleNamespace(all=lambda: [])

    monkeypatch.setattr(evaluate, "has_org_guards", lambda _db, _org: True)
    monkeypatch.setattr(evaluate.rollups, "has_feature", lambda _db, _feature: True)

    result = evaluate.record_warnings_for_rows(
        _RowsDB(),
        ORG_ID,
        [
            (record_a, MODULE_ID, {str(amount.id): "1"}, {}),
            (record_b, OTHER_MODULE_ID, {}, {}),
        ],
        loaded_fields=[amount],
    )

    assert list(result) == [record_a]
    assert result[record_a] == [
        {"guard_id": guard.id, "record_id": record_a, "message": "Low amount"}
    ]
    assert evaluate.record_warnings_for_rows(_RowsDB(), ORG_ID, [], loaded_fields=[]) == {}

    monkeypatch.setattr(evaluate.rollups, "has_feature", lambda _db, _feature: False)
    assert (
        evaluate.record_warnings_for_rows(
            _RowsDB(), ORG_ID, [(record_a, MODULE_ID, {}, {})], loaded_fields=[amount]
        )
        == {}
    )
    monkeypatch.setattr(evaluate.rollups, "has_feature", lambda _db, _feature: True)

    class _NoGuardRowsDB(_RowsDB):
        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            return SimpleNamespace(all=lambda: [])

    assert (
        evaluate.record_warnings_for_rows(
            _NoGuardRowsDB(), ORG_ID, [(record_a, MODULE_ID, {}, {})], loaded_fields=[amount]
        )
        == {}
    )


def test_evaluate_settled_guards_raises_refusals_and_skips_modules_without_guards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Step 7 collects warnings across targets and raises one refusal for a refuse guard."""

    amount = _field(uuid7(), "Amount", FieldType.DECIMAL)
    warn = _guard(
        uuid7(),
        severity="warn",
        conditions=[{"left": f"{{f:{amount.id}}}", "operator": "<", "right": {"literal": "5"}}],
        message="Low amount",
    )
    refuse = _guard(
        uuid7(),
        conditions=[{"left": f"{{f:{amount.id}}}", "operator": "<", "right": {"literal": "0"}}],
        message="Negative amount",
        position=1,
    )
    record_id = uuid7()

    class _SettledDB:
        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            desc = getattr(statement, "column_descriptions", ())
            entity = desc[0].get("entity") if desc else None
            if entity is ModuleGuard:
                return SimpleNamespace(all=lambda: [warn, refuse])
            return SimpleNamespace(all=lambda: [])

    monkeypatch.setattr(evaluate, "has_org_guards", lambda _db, _org: True)
    monkeypatch.setattr(evaluate.rollups, "has_feature", lambda _db, _feature: True)

    warnings = evaluate.evaluate_settled_guards(
        _SettledDB(),
        ORG_ID,
        [(record_id, MODULE_ID, {str(amount.id): "1"}, {})],
        loaded_fields=[amount],
    )
    assert [w.message for w in warnings] == ["Low amount"]

    with pytest.raises(GuardRefused) as refused:
        evaluate.evaluate_settled_guards(
            _SettledDB(),
            ORG_ID,
            [
                (record_id, MODULE_ID, {str(amount.id): "1"}, {}),
                (uuid7(), MODULE_ID, {str(amount.id): "-1"}, {}),
                (uuid7(), OTHER_MODULE_ID, {}, {}),
            ],
            loaded_fields=[amount],
        )
    assert [error.message for error in refused.value.errors] == ["Negative amount"]

    assert evaluate.evaluate_settled_guards(_SettledDB(), ORG_ID, []) == []
    monkeypatch.setattr(evaluate.rollups, "has_feature", lambda _db, _feature: False)
    assert (
        evaluate.evaluate_settled_guards(
            _SettledDB(),
            ORG_ID,
            [(record_id, MODULE_ID, {}, {})],
            loaded_fields=[amount],
        )
        == []
    )
    monkeypatch.setattr(evaluate.rollups, "has_feature", lambda _db, _feature: True)

    class _NoGuardDB(_SettledDB):
        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            return SimpleNamespace(all=lambda: [])

    assert (
        evaluate.evaluate_settled_guards(
            _NoGuardDB(), ORG_ID, [(record_id, MODULE_ID, {}, {})], loaded_fields=[amount]
        )
        == []
    )
    assert (
        evaluate.evaluate_settled_guards(
            _NoGuardDB(), ORG_ID, [(record_id, MODULE_ID, {}, {})]
        )
        == []
    )
    assert (
        evaluate.evaluate_settled_guards(
            _SettledDB(), ORG_ID, [(record_id, MODULE_ID, {}, {})]
        )
        == []
    )


def test_evaluate_settle_step_skips_deleted_records_and_includes_dependents(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Step 7 targets every live change plus the dependents that changed with it."""

    live = Record(id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, is_deleted=False, data={})
    deleted = Record(id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, is_deleted=True, data={})
    dependent = Record(
        id=uuid7(), org_id=ORG_ID, module_id=OTHER_MODULE_ID, is_deleted=False, data={}
    )
    captured: dict[str, Any] = {}

    def _capture(_db: Any, _org: Any, targets: Any, *, loaded_fields: Any) -> list[Any]:
        captured["targets"] = list(targets)
        return []

    monkeypatch.setattr(evaluate, "evaluate_settled_guards", _capture)

    result = evaluate.evaluate_settle_step(
        SimpleNamespace(),
        ORG_ID,
        [
            SimpleNamespace(record=live),
            SimpleNamespace(record=deleted),
        ],
        {live.id: {"value": 1}},
        [(dependent, ["calc"], {"value": 2}, {})],
        loaded_fields=[],
    )

    assert result == []
    targets = captured["targets"]
    assert [target[0] for target in targets] == [live.id, dependent.id]
    assert targets[0][3] == {"value": 1}
    assert targets[1][3] == {"value": 2}


def test_settle_or_409_returns_settled_and_translates_guard_refusal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A refusal rolls back and answers the documented 409 detail."""

    class _RollbackDB:
        def __init__(self) -> None:
            self.rollbacks = 0

        def rollback(self) -> None:
            self.rollbacks += 1

    error = GuardRefused([GuardError(uuid7(), uuid7(), "Refused")])
    monkeypatch.setattr(
        "app.systems.sandbox.calculated.settle.settle_records",
        lambda *_a, **_kw: (_ for _ in ()).throw(error),
    )
    db = _RollbackDB()
    with pytest.raises(HTTPException) as raised:
        evaluate.settle_or_409(db, [], [])
    assert raised.value.status_code == 409
    assert raised.value.detail["code"] == "guard_refused"
    assert db.rollbacks == 1

    monkeypatch.setattr(
        "app.systems.sandbox.calculated.settle.settle_records",
        lambda *_a, **_kw: "settled",
    )
    assert evaluate.settle_or_409(db, [], []) == "settled"
