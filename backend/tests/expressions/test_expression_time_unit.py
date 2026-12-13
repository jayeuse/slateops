"""T-U2: time formula grammar, Decimal evaluation, clock, and save rules (AC-T6, AC-T8)."""

from __future__ import annotations

import importlib
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException
from pydantic import TypeAdapter
from uuid6 import uuid7

from app.common.expressions import evaluate as expr_evaluate
from app.common.expressions import grammar
from app.common.expressions.grammar import (
    FIELD_FUNCTIONS,
    SHEET_FUNCTIONS,
    Call,
    ExpressionError,
    Ref,
    parse,
    parse_stored,
    references,
    renamed,
    stored_text,
)
from app.common.expressions.paths import Field as PathField
from app.common.expressions.paths import FieldResolver
from app.core.database.organization_scope import ORGANIZATION_SCOPE_KEY
from app.systems.openview.automations import service
from app.systems.openview.worksheets.expression import check_expressions
from app.systems.openview.worksheets.structure import Column
from app.systems.sandbox.calculated import settle
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from tests.expressions.support import (
    MODULE_NAMES,
    MODULE_PAYLISTS,
    SALARY,
    formula_resolver,
    rollup_resolver,
)

ORG_ID = UUID("018f0000-0000-7000-8000-0000000a9001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000a9002")
SOURCE_ID = UUID("018f0000-0000-7000-8000-0000000a9003")
TARGET_ID = UUID("018f0000-0000-7000-8000-0000000a9004")
DUE_DATE = "00000000-0000-0000-0000-000000000091"
START_DATE = "00000000-0000-0000-0000-000000000092"


def _formula_functions() -> Any:
    functions = getattr(grammar, "FORMULA_FUNCTIONS", None)
    if functions is None:
        pytest.fail("grammar.FORMULA_FUNCTIONS is not defined yet", pytrace=False)
    return functions


def _import_module(name: str) -> Any:
    try:
        return importlib.import_module(name)
    except ModuleNotFoundError as error:
        pytest.fail(f"{name} is missing: {error}", pytrace=False)


def _date_resolver() -> FieldResolver:
    return FieldResolver(
        MODULE_PAYLISTS,
        [
            PathField(DUE_DATE, "Due date", MODULE_PAYLISTS),
            PathField(START_DATE, "Start", MODULE_PAYLISTS),
            PathField(SALARY, "Salary", MODULE_PAYLISTS),
        ],
        [],
        MODULE_NAMES,
    )


def _module(module_id: UUID, name: str) -> Module:
    module = Module(
        id=module_id,
        org_id=ORG_ID,
        department_id=DEPT_ID,
        module_name=name,
        is_deleted=False,
    )
    module.deleted_at = None
    return module


def _field(
    module_id: UUID,
    name: str,
    field_type: FieldType,
    *,
    config: dict[str, Any] | None = None,
    target_module_id: UUID | None = None,
    multiple_targets: bool | None = None,
    is_deleted: bool = False,
) -> Field:
    return Field(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=module_id,
        name=name,
        type=field_type,
        required=False,
        position=0,
        is_deleted=is_deleted,
        config=config or {},
        relationship_target_module_id=target_module_id,
        relationship_multiple_targets=multiple_targets,
    )


def test_formula_functions_add_days_and_today_without_changing_sheets() -> None:
    time_functions = getattr(grammar, "TIME_FUNCTIONS", None)
    assert time_functions == frozenset({"DAYS", "TODAY"})
    assert _formula_functions() == FIELD_FUNCTIONS | frozenset({"DAYS", "TODAY"})
    assert SHEET_FUNCTIONS == frozenset({"SUM", "AVERAGE", "MIN", "MAX", "ROUND"})
    assert FIELD_FUNCTIONS == SHEET_FUNCTIONS | {"COUNT"}


def test_days_and_today_parse_store_and_rename() -> None:
    functions = _formula_functions()
    resolver = _date_resolver()
    parsed = parse("days({Due date}, today()) + 1", resolver, functions=functions)
    assert stored_text(parsed.node) == f"DAYS({{f:{DUE_DATE}}}, TODAY()) + 1"

    reloaded = parse_stored(stored_text(parsed.node))
    assert reloaded.node == parsed.node
    assert references(reloaded.node) == [f"f:{DUE_DATE}"]

    other = f"f:{START_DATE}"
    assert stored_text(renamed(reloaded.node, {f"f:{DUE_DATE}": other})) == (
        f"DAYS({{{other}}}, TODAY()) + 1"
    )

    both_today = parse("DAYS(TODAY(), TODAY())", resolver, functions=functions)
    assert stored_text(both_today.node) == "DAYS(TODAY(), TODAY())"
    assert references(both_today.node) == []


@pytest.mark.parametrize(
    "expression",
    ["TODAY()", "TODAY() + 1", "SUM(TODAY())", "-TODAY()", "ROUND(TODAY(), 0)"],
)
def test_today_outside_days_is_refused(expression: str) -> None:
    functions = _formula_functions()
    with pytest.raises(ExpressionError) as refused:
        parse(expression, _date_resolver(), functions=functions)
    assert refused.value.reason == "today_outside_days"
    assert refused.value.message == "TODAY() works only inside DAYS()"


@pytest.mark.parametrize(
    ("expression", "reason"),
    [
        ("DAYS(1, 2)", "days_needs_dates"),
        ("DAYS({Due date}, 1)", "days_needs_dates"),
        ("DAYS({Due date} + 1, TODAY())", "days_needs_dates"),
        ("DAYS(-{Due date}, TODAY())", "days_needs_dates"),
        ("DAYS(SUM({Salary}), TODAY())", "days_needs_dates"),
        ("DAYS(TODAY() + 1, {Due date})", "days_needs_dates"),
        ("DAYS({Due date})", "arguments"),
        ("DAYS({Due date}, TODAY(), {Start})", "arguments"),
        ("TODAY(1)", "arguments"),
        ("DAYS(TODAY(1), {Due date})", "arguments"),
    ],
)
def test_days_and_today_argument_errors_are_refused(expression: str, reason: str) -> None:
    functions = _formula_functions()
    with pytest.raises(ExpressionError) as refused:
        parse(expression, _date_resolver(), functions=functions)
    assert refused.value.reason == reason


def test_days_refuses_link_paths() -> None:
    functions = _formula_functions()
    with pytest.raises(ExpressionError) as refused:
        parse("DAYS({Paylists → Salary}, TODAY())", rollup_resolver(), functions=functions)
    assert refused.value.reason == "days_needs_dates"


@pytest.mark.parametrize("expression", ["DAYS({Quiz 1}, {Quiz 2})", "TODAY()"])
def test_sheets_and_field_sets_refuse_days_and_today(expression: str) -> None:
    field_expr = expression.replace("Quiz 1", "Salary").replace("Quiz 2", "Tax")
    with pytest.raises(ExpressionError) as field_err:
        parse(field_expr, formula_resolver(), functions=FIELD_FUNCTIONS)
    assert field_err.value.reason == "unknown_function"

    columns = TypeAdapter(list[Column]).validate_python(
        [
            {"key": "c1", "name": "Quiz 1", "type": "int"},
            {"key": "c2", "name": "Quiz 2", "type": "int"},
            {
                "key": "c3",
                "name": "Bad",
                "type": "computed",
                "computed": {"expression": expression},
            },
        ]
    )
    with pytest.raises(ExpressionError) as sheet_err:
        check_expressions(columns, numeric_lookups=set(), unchanged=set(), decimal_mark=".")
    assert sheet_err.value.reason == "unknown_function"


def test_evaluate_days_computes_day_difference_and_handles_missing() -> None:
    due_key = f"f:{DUE_DATE}"
    start_key = f"f:{START_DATE}"
    node = Call("DAYS", (Ref(due_key), Call("TODAY", ())))
    def no_rollup(_p: object, _f: object) -> None:
        return None


    assert (
        expr_evaluate.evaluate(
            node,
            lambda _k: None,
            no_rollup,
            dates=lambda k: date(2026, 3, 1) if k == due_key else None,
            today=date(2026, 3, 5),
        )
        == Decimal("4")
    )
    assert (
        expr_evaluate.evaluate(
            node,
            lambda _k: None,
            no_rollup,
            dates=lambda k: date(2026, 3, 10) if k == due_key else None,
            today=date(2026, 3, 5),
        )
        == Decimal("-5")
    )
    assert (
        expr_evaluate.evaluate(
            node,
            lambda _k: None,
            no_rollup,
            dates=lambda _k: None,
            today=date(2026, 3, 5),
        )
        is None
    )
    assert (
        expr_evaluate.evaluate(
            node,
            lambda _k: None,
            no_rollup,
            dates=lambda _k: date(2026, 3, 1),
            today=None,
        )
        is None
    )

    pair_node = Call("DAYS", (Ref(start_key), Ref(due_key)))
    assert (
        expr_evaluate.evaluate(
            pair_node,
            lambda _k: None,
            no_rollup,
            dates=lambda k: date(2026, 3, 1) if k == start_key else date(2026, 3, 6),
        )
        == Decimal("5")
    )


def test_clock_reads_once_per_transaction_and_computes_org_today(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = _import_module("app.systems.sandbox.calculated.clock")
    tx1 = object()
    tx2 = object()
    calls = 0

    class _FakeDB:
        def __init__(self) -> None:
            self.info: dict[str, Any] = {ORGANIZATION_SCOPE_KEY: ORG_ID}
            self.tx = tx1

        def get_transaction(self) -> Any:
            return self.tx

        def scalar(self, _stmt: Any) -> str:
            nonlocal calls
            calls += 1
            return "Asia/Manila"

    db = _FakeDB()
    assert clock.organization_zone(db) == ZoneInfo("Asia/Manila")
    assert clock.organization_zone(db) == ZoneInfo("Asia/Manila")
    assert calls == 1

    db.tx = tx2
    assert clock.organization_zone(db) == ZoneInfo("Asia/Manila")
    assert calls == 2

    assert clock.organization_today(db, now=datetime(2026, 3, 5, 3, 0, tzinfo=UTC)) == date(
        2026, 3, 5
    )
    assert clock.organization_today(db, now=datetime(2026, 3, 5, 16, 30, tzinfo=UTC)) == date(
        2026, 3, 6
    )

    monkeypatch.setattr(clock, "utc_now", lambda: datetime(2026, 3, 5, 16, 30, tzinfo=UTC))
    assert clock.organization_today(db) == date(2026, 3, 6)


def test_formulas_compute_time_and_datetime_fields_and_time_based_ids() -> None:
    formulas = _import_module("app.systems.sandbox.calculated.formulas")
    due = _field(SOURCE_ID, "Due date", FieldType.DATE)
    event_at = _field(SOURCE_ID, "Event at", FieldType.DATETIME)
    start = _field(SOURCE_ID, "Start", FieldType.DATE)
    days_past = _field(
        SOURCE_ID,
        "Days past due",
        FieldType.CALCULATED,
        config={
            "expression": f"DAYS({{f:{due.id}}}, TODAY())",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    late_fee = _field(
        SOURCE_ID,
        "Late fee",
        FieldType.CALCULATED,
        config={
            "expression": f"{{f:{days_past.id}}} * 10",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    dt_days = _field(
        SOURCE_ID,
        "Since event",
        FieldType.CALCULATED,
        config={
            "expression": f"DAYS({{f:{event_at.id}}}, TODAY())",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    duration = _field(
        SOURCE_ID,
        "Duration",
        FieldType.CALCULATED,
        config={
            "expression": f"DAYS({{f:{start.id}}}, {{f:{due.id}}})",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    repaired = _field(
        SOURCE_ID,
        "Repaired",
        FieldType.CALCULATED,
        config={
            "expression": f"DAYS({{f:{due.id}}}, TODAY())",
            "kind": "formula",
            "result_type": "decimal",
            "repair": {"reason": "field_closed"},
        },
    )

    fields = [due, event_at, start, days_past, late_fee, dt_days, duration, repaired]
    assert formulas.time_based_ids(fields) == {
        str(days_past.id),
        str(late_fee.id),
        str(dt_days.id),
    }

    data = {
        str(due.id): "2026-03-01",
        str(start.id): "2026-02-25",
        # 2026-03-05T16:30:00Z is 2026-03-06 00:30+08:00 in Asia/Manila
        str(event_at.id): "2026-03-05T16:30:00Z",
    }
    computed = settle.compute_formulas(
        fields,
        data,
        {},
        today=date(2026, 3, 6),
        zone=ZoneInfo("Asia/Manila"),
    )
    assert computed == {
        str(days_past.id): Decimal("5"),
        str(late_fee.id): Decimal("50"),
        str(dt_days.id): Decimal("0"),
        str(duration.id): Decimal("4"),
    }


def test_save_rules_refuse_date_math_desk_today_and_time_based_sources() -> None:
    source = _module(SOURCE_ID, "Source")
    target = _module(TARGET_ID, "Target")
    due = _field(TARGET_ID, "Due date", FieldType.DATE)
    start = _field(TARGET_ID, "Start", FieldType.DATE)
    event_at = _field(TARGET_ID, "Event at", FieldType.DATETIME)
    salary = _field(TARGET_ID, "Salary", FieldType.DECIMAL)
    days_past = _field(
        TARGET_ID,
        "Days past due",
        FieldType.CALCULATED,
        config={
            "expression": f"DAYS({{f:{due.id}}}, TODAY())",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    late_fee = _field(
        TARGET_ID,
        "Late fee",
        FieldType.CALCULATED,
        config={
            "expression": f"{{f:{days_past.id}}} * 10",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    duration = _field(
        TARGET_ID,
        "Duration",
        FieldType.CALCULATED,
        config={
            "expression": f"DAYS({{f:{start.id}}}, {{f:{due.id}}})",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    in_link = _field(
        TARGET_ID,
        "Tasks",
        FieldType.RELATIONSHIP,
        target_module_id=SOURCE_ID,
        multiple_targets=False,
    )
    out_link = _field(
        SOURCE_ID,
        "Task",
        FieldType.RELATIONSHIP,
        target_module_id=TARGET_ID,
        multiple_targets=False,
    )
    target_fields = [due, start, event_at, salary, days_past, late_fee, duration, in_link]
    modules = {SOURCE_ID: source, TARGET_ID: target}

    # Valid formula with TODAY() in Office
    cfg = service.calculated_config(
        TARGET_ID,
        target_fields,
        "DAYS({Due date}, TODAY())",
        name="Days past",
        links=[in_link],
        linked_fields=[],
        modules=modules,
    )
    assert cfg["kind"] == "formula"
    assert cfg["result_type"] == "decimal"

    # Valid formula with DATE and DATETIME
    dt_cfg = service.calculated_config(
        TARGET_ID,
        target_fields,
        "DAYS({Start}, {Event at})",
        name="Span",
        links=[in_link],
        linked_fields=[],
        modules=modules,
    )
    assert dt_cfg["kind"] == "formula"

    # Date field outside DAYS refused with not_numeric
    with pytest.raises(HTTPException) as not_num:
        service.calculated_config(
            TARGET_ID, target_fields, "{Due date} + 1", name="Bad", modules=modules
        )
    assert not_num.value.detail["reason"] == "not_numeric"

    # Non-date field inside DAYS refused with days_needs_dates
    with pytest.raises(HTTPException) as bad_days:
        service.calculated_config(
            TARGET_ID, target_fields, "DAYS({Salary}, TODAY())", name="Bad", modules=modules
        )
    assert bad_days.value.detail["reason"] == "days_needs_dates"

    # TODAY() on Desk refused with office_only; DAYS(Start, Due) accepted on Desk
    with pytest.raises(HTTPException) as desk_err:
        service.calculated_config(
            TARGET_ID,
            target_fields,
            "DAYS({Due date}, TODAY())",
            name="Days past",
            modules=modules,
            allow_today=False,
        )
    assert desk_err.value.detail["reason"] == "office_only"
    assert desk_err.value.detail["message"] == "TODAY() is available in Office"

    desk_ok = service.calculated_config(
        TARGET_ID,
        target_fields,
        "DAYS({Start}, {Due date})",
        name="Span",
        modules=modules,
        allow_today=False,
    )
    assert desk_ok["kind"] == "formula"

    # Rollup and lookup reading direct or indirect time-based fields refused with time_based_source
    for expr, label in [
        ("SUM({Tasks → Days past due})", "Days past due"),
        ("SUM({Tasks → Late fee})", "Late fee"),
        ("{Task → Days past due}", "Days past due"),
    ]:
        with pytest.raises(HTTPException) as tb_err:
            service.calculated_config(
                SOURCE_ID,
                [out_link],
                expr,
                name="Parent calc",
                links=[in_link, out_link],
                linked_fields=target_fields,
                modules=modules,
            )
        assert tb_err.value.detail["reason"] == "time_based_source"
        assert label in tb_err.value.detail["message"]

    # Rollup and lookup reading non-time DAYS({Start}, {Due date}) accepted
    assert (
        service.calculated_config(
            SOURCE_ID,
            [out_link],
            "SUM({Tasks → Duration})",
            name="Total span",
            links=[in_link, out_link],
            linked_fields=target_fields,
            modules=modules,
        )["kind"]
        == "rollup"
    )
    assert (
        service.calculated_config(
            SOURCE_ID,
            [out_link],
            "{Task → Duration}",
            name="Span lookup",
            links=[in_link, out_link],
            linked_fields=target_fields,
            modules=modules,
        )["kind"]
        == "lookup"
    )
