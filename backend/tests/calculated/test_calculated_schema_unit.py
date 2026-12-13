"""U2: calculated field type, provenance column, and value table shape (no database).

The spec's U2 contract: ``FieldType.CALCULATED``, ``fields.added_by_department_id``
with its composite department reference and provenance check, and the unaudited
``calculated_values`` table with its key, index and cascading references.
"""

from __future__ import annotations

import importlib
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import CheckConstraint
from sqlalchemy.dialects.postgresql import JSONB
from uuid6 import uuid7

import app.core.database.model_registry as model_registry
from app.core.base_model import BaseModel
from app.core.database.base import Base
from app.systems.sandbox.fields.models import Field, FieldType

CALCULATED_MODEL_MODULE = "app.systems.sandbox.calculated.models"

# The field types that shipped before U2; the widened check keeps every one of them.
LEGACY_FIELD_TYPES = (
    "text",
    "long_text",
    "email",
    "url",
    "number",
    "decimal",
    "int",
    "boolean",
    "date",
    "datetime",
    "select",
    "user",
    "relationship",
)


def _calculated_model() -> Any:
    """Import the model late so a missing module fails one test with a clear reason."""
    try:
        module = importlib.import_module(CALCULATED_MODEL_MODULE)
    except ModuleNotFoundError as error:
        pytest.fail(f"{CALCULATED_MODEL_MODULE} is missing: {error}", pytrace=False)
    model = getattr(module, "CalculatedValue", None)
    if model is None:
        pytest.fail(f"{CALCULATED_MODEL_MODULE} must define CalculatedValue", pytrace=False)
    return model


def _calculated_table() -> Any:
    return _calculated_model().__table__


def _check_texts(table: Any) -> dict[str, str]:
    return {
        str(constraint.name): str(constraint.sqltext)
        for constraint in table.constraints
        if isinstance(constraint, CheckConstraint)
    }


def _constraints_for(table: Any, columns: list[str]) -> list[Any]:
    return [
        constraint
        for constraint in table.foreign_key_constraints
        if [element.parent.name for element in constraint.elements] == columns
    ]


def _referred_columns(constraint: Any) -> list[str]:
    return [element.column.name for element in constraint.elements]


def test_calculated_field_type_exists_and_keeps_its_wire_value() -> None:
    assert getattr(FieldType, "CALCULATED", None) is not None, "FieldType.CALCULATED is missing"
    assert FieldType.CALCULATED == "calculated"


def test_fields_type_check_allows_calculated_and_keeps_legacy_types() -> None:
    sqltext = _check_texts(Field.__table__)["ck_fields_type"]

    assert "'calculated'" in sqltext
    missing = [value for value in LEGACY_FIELD_TYPES if f"'{value}'" not in sqltext]
    assert missing == []


def test_fields_added_by_department_id_references_departments_per_organization() -> None:
    table = Field.__table__
    column = table.c.get("added_by_department_id")

    assert column is not None, "fields.added_by_department_id is missing"
    assert column.nullable, "fields.added_by_department_id must be nullable"
    constraints = _constraints_for(table, ["org_id", "added_by_department_id"])
    assert len(constraints) == 1, "expected one (org_id, added_by_department_id) foreign key"
    constraint = constraints[0]
    assert constraint.referred_table.name == "departments"
    assert _referred_columns(constraint) == ["org_id", "id"]
    assert (constraint.ondelete or "").upper() == "RESTRICT"


def test_a_check_limits_provenance_to_calculated_and_relationship_fields() -> None:
    checks = _check_texts(Field.__table__)
    matching = [sqltext for sqltext in checks.values() if "added_by_department_id" in sqltext]

    assert len(matching) == 1, "expected one check constraint on added_by_department_id"
    sqltext = matching[0]
    assert "IS NULL" in sqltext
    assert "'calculated'" in sqltext
    assert "'relationship'" in sqltext


def test_relationship_metadata_still_forces_an_empty_config() -> None:
    sqltext = _check_texts(Field.__table__)["ck_fields_relationship_metadata"]

    assert "config = '{}'::jsonb" in sqltext


def test_calculated_values_is_an_unaudited_base_table() -> None:
    model = _calculated_model()

    assert issubclass(model, Base)
    assert not issubclass(model, BaseModel), "calculated_values must inherit Base, not BaseModel"
    assert getattr(model, "__audit_enabled__", True) is False
    assert model.__tablename__ == "calculated_values"


def test_calculated_values_columns() -> None:
    table = _calculated_table()

    assert set(table.c.keys()) == {
        "org_id",
        "record_id",
        "field_id",
        "value",
        "computed_at",
    }
    assert isinstance(table.c.value.type, JSONB)
    assert table.c.value.nullable, "value is nullable"
    assert table.c.computed_at.type.timezone is True
    assert not table.c.computed_at.nullable
    assert "now()" in str(table.c.computed_at.server_default.arg)


def test_calculated_values_key_and_module_index() -> None:
    table = _calculated_table()

    assert {column.name for column in table.primary_key.columns} == {
        "org_id",
        "record_id",
        "field_id",
    }
    indexes = [
        [column.name for column in index.columns] for index in table.indexes if not index.unique
    ]
    assert ["org_id", "field_id"] in indexes


def test_calculated_values_references_cascade_from_records_and_fields() -> None:
    table = _calculated_table()

    record_key = _constraints_for(table, ["org_id", "record_id"])
    assert len(record_key) == 1, "expected one (org_id, record_id) foreign key"
    assert record_key[0].referred_table.name == "records"
    assert _referred_columns(record_key[0]) == ["org_id", "id"]
    assert (record_key[0].ondelete or "").upper() == "CASCADE"

    field_key = _constraints_for(table, ["org_id", "field_id"])
    assert len(field_key) == 1, "expected one (org_id, field_id) foreign key"
    assert field_key[0].referred_table.name == "fields"
    assert _referred_columns(field_key[0]) == ["org_id", "id"]
    assert (field_key[0].ondelete or "").upper() == "CASCADE"

    organization_key = _constraints_for(table, ["org_id"])
    assert len(organization_key) == 1, "expected one org_id foreign key"
    assert organization_key[0].referred_table.name == "organizations"
    assert _referred_columns(organization_key[0]) == ["id"]


def test_calculated_values_is_registered_for_alembic() -> None:
    model = _calculated_model()

    assert getattr(model_registry, "CalculatedValue", None) is model
    assert "calculated_values" in Base.metadata.tables


def test_field_response_exposes_added_by_department_id() -> None:
    from app.systems.sandbox.fields.schemas import FieldResponse

    department_id = uuid7()
    base = dict(
        id=uuid7(),
        module_id=uuid7(),
        name="Remaining",
        type=FieldType.CALCULATED,
        position=0,
        config={
            "expression": f"{{f:{uuid7()}}}",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
        deleted_at=None,
        is_deleted=False,
        performed_by=None,
    )

    assert FieldResponse(**base, added_by_department_id=department_id
                          ).added_by_department_id == department_id
    assert FieldResponse(**base).added_by_department_id is None
