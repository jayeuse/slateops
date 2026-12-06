"""U9: rollup/lookup helper conversions and empty-input branches (no DB).

Covers the branches the aggregate SQL tests do not: path walking through calls and
negation, the transaction cache mismatch, empty module/record inputs, MIN aggregates,
decimal coercion by value type, and calculated-value lookup reads.
"""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from uuid import UUID

from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.expressions.grammar import Node, PathRef, parse_stored
from app.systems.sandbox.calculated import rollups
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.records.models import Record

ORG_ID = UUID("018f0000-0000-7000-8000-0000000e4001")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000e4002")
TARGET_ID = UUID("018f0000-0000-7000-8000-0000000e4003")


def _node(expression: str) -> Node:
    return parse_stored(expression).node


def _compiled(statement: Any) -> str:
    from sqlalchemy.dialects import postgresql

    return str(statement.compile(dialect=postgresql.dialect())).upper()


def _field(
    module_id: UUID,
    name: str,
    field_type: FieldType = FieldType.DECIMAL,
    *,
    config: dict[str, Any] | None = None,
) -> Field:
    return Field(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=module_id,
        name=name,
        type=field_type,
        required=False,
        position=0,
        is_deleted=False,
        config=config or {},
    )


def test_parse_path_refs_walks_negation_and_non_aggregate_call_arguments() -> None:
    """Paths inside ROUND/SUM and under negation are all collected with their function."""

    link_id, field_id = str(uuid7()), str(uuid7())
    aggregate = _node(f"ROUND(SUM({{l:{link_id}:in:{field_id}}}), 2)")
    paths = rollups.parse_path_refs(aggregate)
    assert len(paths) == 1
    path, function = paths[0]
    assert (path.link, path.direction, path.field, function) == (
        link_id,
        "in",
        field_id,
        "SUM",
    )

    negated = rollups.parse_path_refs(_node(f"-{{f:{field_id}}}"))
    assert negated == []

    negated_path = rollups.parse_path_refs(_node(f"-COUNT({{l:{link_id}:in}})"))
    assert [(path.link, function) for path, function in negated_path] == [(link_id, "COUNT")]


def test_recall_org_calculated_fields_drops_a_previous_transaction() -> None:
    """The calculated-field cache never crosses a transaction boundary."""

    field = _field(MODULE_ID, "Net")
    db = Session()
    try:
        db.begin()
        rollups.remember_org_calculated_fields(db, ORG_ID, [field])
        assert rollups.recall_org_calculated_fields(db, ORG_ID) == [field]

        db.info[rollups._CALC_CACHE_KEY] = (object(), ORG_ID, [field])
        assert rollups.recall_org_calculated_fields(db, ORG_ID) is None
        assert rollups._CALC_CACHE_KEY not in db.info
    finally:
        db.close()


def test_module_fields_map_and_locks_answer_empty_inputs_without_queries() -> None:
    """No ids means no statement for module fields and record locks."""

    class _NoQueryDB:
        def scalars(self, *_a: Any, **_kw: Any) -> Any:
            raise AssertionError("empty input must not query")

    db = _NoQueryDB()
    assert rollups.module_fields_map(db, []) == {}
    assert rollups.lock_records_sorted(db, []) == []


def test_to_decimal_coerces_by_value_type_and_rejects_non_finite() -> None:
    """Decimals come from numbers and numeric strings; booleans and infinities are null."""

    assert rollups._to_decimal(True) is None
    assert rollups._to_decimal(Decimal("1.25")) == Decimal("1.25")
    assert rollups._to_decimal(Decimal("NaN")) is None
    assert rollups._to_decimal(3) == Decimal(3)
    assert rollups._to_decimal(2.5) == Decimal("2.5")
    assert rollups._to_decimal(float("inf")) is None
    assert rollups._to_decimal("4.5") == Decimal("4.5")
    assert rollups._to_decimal("not-a-number") is None
    assert rollups._to_decimal("Infinity") is None


def test_aggregate_statement_min_branch_and_empty_rollup_inputs() -> None:
    """MIN compiles; no parent ids or no source field answers no rows without a query."""

    source = _field(MODULE_ID, "Amount")
    statement = rollups.build_rollup_aggregate_statement(
        org_id=ORG_ID,
        link_id=uuid7(),
        direction="in",
        function="MIN",
        source_field=source,
        parent_ids=[uuid7()],
    )
    assert "MIN(" in _compiled(statement)

    class _NoQueryDB:
        def execute(self, *_a: Any, **_kw: Any) -> Any:
            raise AssertionError("empty input must not query")

    db = _NoQueryDB()
    assert rollups.fetch_rollup_aggregates(db, ORG_ID, [], [], {}) == {}
    assert (
        rollups.fetch_rollup_aggregates(
            db,
            ORG_ID,
            [(PathRef(str(uuid7()), "in"), "SUM")],
            [uuid7()],
            {},
        )
        == {}
    )


def test_compute_lookups_reads_calculated_values_and_missing_sources() -> None:
    """A lookup reads primitives from record data and formulas from calculated_values."""

    link_id = uuid7()
    calc_id, text_id, missing_id = uuid7(), uuid7(), uuid7()
    lookup_calc = _field(MODULE_ID, "Calc lookup")
    lookup_text = _field(MODULE_ID, "Text lookup")
    lookup_missing = _field(MODULE_ID, "Missing lookup")
    source_record = Record(
        id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, is_deleted=False, data={}
    )
    target_record = Record(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=TARGET_ID,
        is_deleted=False,
        data={str(text_id): "plain"},
    )
    calc_source = _field(TARGET_ID, "Formula", FieldType.CALCULATED)
    text_source = _field(TARGET_ID, "Text", FieldType.TEXT)

    class _LookupDB:
        def __init__(self) -> None:
            self.calls = 0

        def execute(self, *_a: Any, **_kw: Any) -> Any:
            self.calls += 1
            if self.calls == 1:
                return SimpleNamespace(
                    all=lambda: [
                        (source_record.id, link_id, target_record),
                        (source_record.id, link_id, target_record),
                        (source_record.id, link_id, target_record),
                    ]
                )
            return SimpleNamespace(
                all=lambda: [(target_record.id, calc_source.id, "7.5")]
            )

    db = _LookupDB()
    result = rollups.compute_lookups(
        db,
        ORG_ID,
        [source_record],
        {
            MODULE_ID: [
                (lookup_calc, PathRef(str(link_id), "out", str(calc_id))),
                (lookup_text, PathRef(str(link_id), "out", str(text_id))),
                (lookup_missing, PathRef(str(link_id), "out", str(missing_id))),
            ]
        },
        {
            calc_id: calc_source,
            text_id: text_source,
        },
    )

    assert result == {
        source_record.id: {
            str(lookup_calc.id): "7.5",
            str(lookup_text.id): "plain",
            str(lookup_missing.id): None,
        }
    }
    assert db.calls == 2
