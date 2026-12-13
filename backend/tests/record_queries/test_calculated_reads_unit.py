"""U6 read-path units: the effective type, the two response keys and the read SQL.

A calculated value is stored (D6) and follows the access of its record (D9); these
units pin the parts a database is not needed for. AC-9 (views sort, filter and chart
by a stored value) is proven through PostgreSQL in
``test_calculated_query_integration.py``; here its SQL shape is pinned.

The implementation does not exist yet, so the two new symbols are imported late: each
pin then fails on its own missing behavior instead of one collection error.
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.dialects import postgresql
from uuid6 import uuid7

from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.records.export import format_cell, xlsx_cell
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.query import (
    RecordProjection,
    comparison_value,
    compile_query,
    field_expression,
    projected_record_query,
)
from app.systems.sandbox.records.query_schemas import QueryDefinition, QueryFilter
from app.systems.sandbox.records.schemas import RecordResponse

NOW = datetime(2026, 12, 6, 9, 30, tzinfo=UTC)

RESULT_TYPES = {
    "decimal": FieldType.DECIMAL,
    "int": FieldType.INTEGER,
    "number": FieldType.NUMBER,
    "text": FieldType.TEXT,
    "date": FieldType.DATE,
    "datetime": FieldType.DATETIME,
    "select": FieldType.SELECT,
    "user": FieldType.USER,
    "boolean": FieldType.BOOLEAN,
}


def effective(field: Field) -> FieldType:
    """The U6 helper (``app.systems.sandbox.fields.effective``), imported late."""

    from app.systems.sandbox.fields.effective import effective_type

    return effective_type(field)


def read_value(record: Any, field: Field) -> Any:
    """U6's one projection read helper, imported late."""

    from app.systems.sandbox.records.query import projected_value

    return projected_value(record, field)


def stored_field(kind: FieldType, *, name: str = "Stored") -> Field:
    return Field(
        id=uuid7(),
        org_id=uuid7(),
        module_id=uuid7(),
        name=name,
        type=kind,
        required=False,
        position=0,
        config={},
    )


def calculated_field(result_type: str, *, repair: dict[str, str] | None = None) -> Field:
    return Field(
        id=uuid7(),
        org_id=uuid7(),
        module_id=uuid7(),
        name=f"Calculated {result_type}",
        type=FieldType.CALCULATED,
        required=False,
        position=1,
        config={
            "expression": "{f:00000000-0000-7000-8000-000000000000} * 1",
            "kind": "formula",
            "result_type": result_type,
            "repair": repair,
        },
    )


def compiled(expression: Any) -> str:
    return str(expression.compile(dialect=postgresql.dialect()))


def reference(field: Field, result_type: str) -> dict[str, Any]:
    return {"field_id": field.id, "expected_type": result_type}


@pytest.mark.parametrize(("result_type", "expected"), list(RESULT_TYPES.items()))
def test_effective_type_maps_each_calculated_result_type(
    result_type: str, expected: FieldType
) -> None:
    """Spec 1.1: the config ``result_type``, never the stored ``calculated`` type."""

    assert effective(calculated_field(result_type)) is expected


@pytest.mark.parametrize(
    "kind",
    [
        FieldType.TEXT,
        FieldType.LONG_TEXT,
        FieldType.NUMBER,
        FieldType.DECIMAL,
        FieldType.INTEGER,
        FieldType.DATE,
        FieldType.SELECT,
        FieldType.USER,
        FieldType.BOOLEAN,
        FieldType.RELATIONSHIP,
    ],
)
def test_effective_type_returns_the_stored_type_for_other_fields(kind: FieldType) -> None:
    assert effective(stored_field(kind)) is kind


def test_effective_type_keeps_the_result_type_while_the_field_needs_repair() -> None:
    """Spec 6: a repaired field still reads its stored column as the result type."""

    repair = {"reason": "field_closed", "field_id": str(uuid7())}

    assert effective(calculated_field("decimal", repair=repair)) is FieldType.DECIMAL


def test_record_response_defaults_the_calculated_object_and_guard_warnings() -> None:
    """Spec 3.5: both keys are additive, so a module without them answers as before."""

    response = RecordResponse(
        id=uuid7(),
        module_id=uuid7(),
        data={},
        created_at=NOW,
        updated_at=NOW,
        deleted_at=None,
        is_deleted=False,
        performed_by=None,
    )

    assert response.calculated == {}
    assert response.guard_warnings == []
    body = response.model_dump(mode="json")
    assert body["calculated"] == {} and body["guard_warnings"] == []


def test_record_response_serializes_calculated_values_beside_data() -> None:
    """Spec 1.3: values travel in ``calculated``; ``data`` never carries the key."""

    take_home = calculated_field("decimal")
    response = RecordResponse(
        id=uuid7(),
        module_id=uuid7(),
        data={},
        created_at=NOW,
        updated_at=NOW,
        deleted_at=None,
        is_deleted=False,
        performed_by=None,
        calculated={str(take_home.id): "12750"},
    )

    body = response.model_dump(mode="json")
    assert body["calculated"] == {str(take_home.id): "12750"}
    assert body["data"] == {}


def test_projected_value_reads_the_value_table_for_a_calculated_field() -> None:
    """Spec 7: export and reports read one helper, not ``row.data.get``."""

    name = stored_field(FieldType.TEXT)
    take_home = calculated_field("decimal")
    other = calculated_field("decimal")
    row = RecordProjection(
        id=uuid7(),
        module_id=uuid7(),
        created_at=NOW,
        updated_at=NOW,
        deleted_at=None,
        is_deleted=False,
        performed_by=None,
        data={str(name.id): "July"},
        calculated={str(take_home.id): "12750"},
    )

    assert read_value(row, name) == "July"
    assert read_value(row, take_home) == "12750"
    assert read_value(row, other) is None


def test_projected_value_reads_record_data_for_a_stored_field() -> None:
    name = stored_field(FieldType.TEXT)
    record = Record(id=uuid7(), data={str(name.id): "July"})

    assert read_value(record, name) == "July"
    assert read_value(record, calculated_field("decimal")) is None


@pytest.mark.parametrize(
    ("result_type", "cast_words"),
    [
        ("decimal", ("NUMERIC",)),
        ("int", ("NUMERIC", "INTEGER")),
        ("number", ("NUMERIC", "FLOAT", "DOUBLE")),
        ("date", ("DATE",)),
        ("boolean", ("BOOLEAN",)),
    ],
)
def test_field_expression_reads_the_value_table_as_the_effective_type(
    result_type: str, cast_words: tuple[str, ...]
) -> None:
    """AC-9: filter, sort, group and chart compile against the stored value table."""

    text = compiled(field_expression(calculated_field(result_type))).upper()

    assert "CALCULATED_VALUES" in text
    assert "RECORDS.ID" in text
    for column in (".ORG_ID", ".RECORD_ID", ".FIELD_ID"):
        assert column in text
    assert "CAST(" in text
    assert any(word in text for word in cast_words)


@pytest.mark.parametrize("result_type", ["text", "select", "user"])
def test_field_expression_reads_a_text_calculated_value_from_the_value_table(
    result_type: str,
) -> None:
    text = compiled(field_expression(calculated_field(result_type))).upper()

    assert "CALCULATED_VALUES" in text
    assert "RECORDS.DATA" not in text


def test_projected_record_query_adds_a_calculated_jsonb_column() -> None:
    """Spec 7: views, grouped and windowed pages carry one projected column."""

    take_home = calculated_field("decimal")
    definition = QueryDefinition(columns=[reference(take_home, "decimal")])
    projected = projected_record_query(select(Record), definition)

    assert "calculated" in projected.selected_columns.keys()
    text = compiled(projected)
    assert "calculated_values" in text
    assert "AS calculated" in text


def test_a_filter_and_sort_on_a_calculated_field_read_the_value_table() -> None:
    """AC-9: "Take-home pay > 12000", ordered by Remaining, in one statement."""

    take_home = calculated_field("decimal")
    definition = QueryDefinition(
        columns=[reference(take_home, "decimal")],
        filters=[
            {**reference(take_home, "decimal"), "operator": "gt", "value": "12000"},
        ],
        sort=[{**reference(take_home, "decimal"), "direction": "desc"}],
    )

    text = compiled(compile_query(uuid7(), definition, {take_home.id: take_home}))

    assert "calculated_values" in text
    assert "ORDER BY" in text and "DESC" in text


def test_comparison_value_types_a_calculated_filter_by_its_result_type() -> None:
    """AC-9/D6: the stored value is filtered as the result type, not as ``calculated``."""

    take_home = calculated_field("decimal")
    predicate = QueryFilter(**reference(take_home, "decimal"), operator="gt", value="12000")
    title = calculated_field("text")
    text_predicate = QueryFilter(**reference(title, "text"), operator="eq", value="July")

    assert comparison_value(take_home, predicate) == Decimal("12000")
    assert comparison_value(title, text_predicate) == "July"


def test_export_cells_type_a_calculated_value_by_its_result_type() -> None:
    """Spec 7: CSV and Excel formatting route through the effective type."""

    assert format_cell("12750", calculated_field("decimal"), "UTC", "en-US") == "12750"
    assert xlsx_cell("12750", calculated_field("decimal"), "UTC") == 12750.0
    assert xlsx_cell("2026-09-08", calculated_field("date"), "UTC") == date(2026, 9, 8)
    assert "Sep 9" in format_cell(
        "2026-09-09", calculated_field("date"), "America/Los_Angeles", "en-US"
    )
    assert format_cell(True, calculated_field("boolean"), "UTC", "en-US") == "true"


def test_the_calculated_expression_never_reads_record_data() -> None:
    """Spec 1.3: a calculated value never lives in ``records.data``."""

    text = compiled(field_expression(calculated_field("decimal")))

    assert "records.data" not in text
