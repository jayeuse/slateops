"""Edge paths of time-formula evaluation, date operands, clock, and save rules (spec 3)."""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.common.expressions import evaluate as expr_evaluate
from app.common.expressions.grammar import Call, Number, Ref, parse_stored
from app.core.database.organization_scope import (
    ORGANIZATION_SCOPE_KEY,
    worker_organization,
)
from app.systems.openview.automations import service
from app.systems.openview.automations.operand_types import _check_node, require_numeric_operands
from app.systems.sandbox.calculated import clock, formulas
from app.systems.sandbox.fields.models import Field, FieldType
from tests.expressions.test_expression_time_unit import (
    ORG_ID,
    SOURCE_ID,
    TARGET_ID,
    _field,
    _module,
)


def _no_rollup(_path: object, _function: str) -> None:
    return None


def test_evaluate_days_and_today_reject_incomplete_nodes() -> None:
    """DAYS needs two date operands, TODAY outside DAYS is empty, and no dates give none."""

    one_argument = Call("DAYS", (Ref("f:due"),))
    assert expr_evaluate.evaluate(one_argument, lambda _k: None, _no_rollup) is None

    standalone_today = Call("TODAY", ())
    assert expr_evaluate.evaluate(standalone_today, lambda _k: None, _no_rollup) is None

    numeric_operand = Call("DAYS", (Number("1"), Call("TODAY", ())))
    assert (
        expr_evaluate.evaluate(
            numeric_operand,
            lambda _k: None,
            _no_rollup,
            today=date(2026, 3, 5),
        )
        is None
    )

    with_date = Call("DAYS", (Ref("f:due"), Call("TODAY", ())))
    assert (
        expr_evaluate.evaluate(
            with_date,
            lambda _k: None,
            _no_rollup,
            dates=None,
            today=date(2026, 3, 5),
        )
        is None
    )
    assert (
        expr_evaluate.evaluate(
            with_date,
            lambda _k: None,
            _no_rollup,
            dates=lambda _k: date(2026, 3, 1),
            today=date(2026, 3, 5),
        )
        is not None
    )


def test_formula_walkers_follow_negation_and_nesting() -> None:
    """A negated or nested DAYS call still marks its field as time/date based."""

    due = _field(SOURCE_ID, "Due date", FieldType.DATE)
    start = _field(SOURCE_ID, "Start", FieldType.DATE)
    negated = _field(
        SOURCE_ID,
        "Negated span",
        FieldType.CALCULATED,
        config={
            "kind": "formula",
            "result_type": "decimal",
            "expression": f"-DAYS({{f:{due.id}}}, {{f:{start.id}}})",
            "repair": None,
        },
    )
    nested = _field(
        SOURCE_ID,
        "Nested span",
        FieldType.CALCULATED,
        config={
            "kind": "formula",
            "result_type": "decimal",
            "expression": f"ROUND(DAYS({{f:{due.id}}}, {{f:{start.id}}}), 0)",
            "repair": None,
        },
    )
    negated_today = _field(
        SOURCE_ID,
        "Negated today",
        FieldType.CALCULATED,
        config={
            "kind": "formula",
            "result_type": "decimal",
            "expression": f"-DAYS({{f:{due.id}}}, TODAY())",
            "repair": None,
        },
    )

    assert formulas.has_days_call([nested]) is True
    assert formulas.has_days_call([negated, nested]) is True
    assert formulas.has_days_call([due, start]) is False
    assert formulas.time_based_ids([negated, nested]) == set()
    assert formulas.time_based_ids([negated_today]) == {str(negated_today.id)}


def test_operand_date_reads_datetime_dates_and_rejects_other_values() -> None:
    """A date operand accepts stored datetimes and dates, and refuses other JSON values."""

    manila = ZoneInfo("Asia/Manila")
    at_utc = datetime(2026, 3, 5, 16, 30, tzinfo=UTC)

    assert formulas.operand_date(at_utc, FieldType.DATE, manila) == date(2026, 3, 5)
    assert formulas.operand_date(at_utc, FieldType.DATETIME, manila) == date(2026, 3, 6)
    assert formulas.operand_date(at_utc.replace(tzinfo=None), FieldType.DATETIME, UTC) == date(
        2026, 3, 5
    )
    assert formulas.operand_date(date(2026, 3, 1), FieldType.DATE, manila) == date(2026, 3, 1)
    assert formulas.operand_date(object(), FieldType.DATE, manila) is None
    assert formulas.operand_date("12.5", FieldType.NUMBER, manila) is None
    assert formulas.operand_date("2026-03-05T16:30:00Z", None, manila) == date(2026, 3, 6)
    assert formulas.operand_date("2026-03-05", None, manila) == date(2026, 3, 5)


def test_numeric_operand_walker_skips_other_refs_and_negations() -> None:
    """A non-field reference is skipped; a negated field is checked as a number."""

    assert _check_node(Ref("s:1"), {}, in_days=False) is None
    salary = _field(SOURCE_ID, "Salary", FieldType.DECIMAL)
    node = parse_stored(f"-{{f:{salary.id}}}").node
    assert require_numeric_operands([salary], node) is None


def test_compute_formulas_days_on_a_non_date_field_stays_empty() -> None:
    """A stored DAYS call whose operand is not a date yields no value instead of failing."""

    salary = _field(SOURCE_ID, "Salary", FieldType.DECIMAL)
    broken = _field(
        SOURCE_ID,
        "Bad span",
        FieldType.CALCULATED,
        config={
            "kind": "formula",
            "result_type": "decimal",
            "expression": f"DAYS({{f:{salary.id}}}, TODAY())",
            "repair": None,
        },
    )

    computed = formulas.compute_formulas(
        [salary, broken],
        {str(salary.id): "100"},
        {},
        today=date(2026, 3, 5),
        zone=ZoneInfo("UTC"),
    )
    assert computed == {str(broken.id): None}


class _ScalarSession(Session):
    """A session double that answers the clock's two scalar reads in order."""

    def __init__(self, values: list[Any]) -> None:
        super().__init__()
        self._values = values
        self._transaction = object()

    def scalar(self, _statement: Any) -> Any:
        return self._values.pop(0) if self._values else None

    def get_transaction(self) -> object:
        return self._transaction


def test_clock_falls_back_to_utc_and_reads_an_unbound_org() -> None:
    """Unbound, missing, and invalid organization zones fall back to UTC, once per transaction."""

    with worker_organization(None):
        fallback = _ScalarSession([ORG_ID, "Asia/Manila"])
        assert clock.organization_zone(fallback) == ZoneInfo("Asia/Manila")

        unbound = _ScalarSession([None])
        assert clock.organization_zone(unbound) == ZoneInfo("UTC")

        invalid = _ScalarSession(["Not/AZone"])
        invalid.info[ORGANIZATION_SCOPE_KEY] = ORG_ID
        assert clock.organization_zone(invalid) == ZoneInfo("UTC")

        naive_today = _ScalarSession(["Asia/Manila"])
        naive_today.info[ORGANIZATION_SCOPE_KEY] = ORG_ID
        assert clock.organization_today(
            naive_today, now=datetime(2026, 3, 5, 16, 30)
        ) == date(2026, 3, 6)


def _relationship(
    module_id: UUID, target_id: UUID, name: str, *, multiple_targets: bool
) -> Field:
    return _field(
        module_id,
        name,
        FieldType.RELATIONSHIP,
        target_module_id=target_id,
        multiple_targets=multiple_targets,
    )


def test_rollup_may_not_mix_a_time_based_own_field_or_today() -> None:
    """A direct time-based operand or TODAY() is refused beside a link path (spec 3.3)."""

    source = _module(SOURCE_ID, "Source")
    target = _module(TARGET_ID, "Target")
    due = _field(TARGET_ID, "Due date", FieldType.DATE)
    start = _field(TARGET_ID, "Start", FieldType.DATE)
    duration = _field(
        TARGET_ID,
        "Duration",
        FieldType.CALCULATED,
        config={
            "kind": "formula",
            "result_type": "decimal",
            "expression": f"DAYS({{f:{start.id}}}, {{f:{due.id}}})",
            "repair": None,
        },
    )
    own_due = _field(SOURCE_ID, "Own due", FieldType.DATE)
    own_start = _field(SOURCE_ID, "Own start", FieldType.DATE)
    own_days = _field(
        SOURCE_ID,
        "Days past due",
        FieldType.CALCULATED,
        config={
            "kind": "formula",
            "result_type": "decimal",
            "expression": f"DAYS({{f:{own_due.id}}}, TODAY())",
            "repair": None,
        },
    )
    in_link = _relationship(TARGET_ID, SOURCE_ID, "Tasks", multiple_targets=False)
    out_link = _relationship(SOURCE_ID, TARGET_ID, "Task", multiple_targets=False)
    target_fields = [due, start, duration, in_link]
    own_fields = [own_due, own_start, own_days, out_link]
    modules = {SOURCE_ID: source, TARGET_ID: target}

    for expression in (
        "SUM({Tasks → Duration}) + {Days past due}",
        "SUM({Tasks → Duration}) + DAYS({Own start}, TODAY())",
    ):
        with pytest.raises(HTTPException) as refused:
            service.calculated_config(
                SOURCE_ID,
                own_fields,
                expression,
                name="Parent calc",
                links=[in_link, out_link],
                linked_fields=target_fields,
                modules=modules,
            )
        assert refused.value.detail["reason"] == "time_based_source"
