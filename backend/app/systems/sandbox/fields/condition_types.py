"""The types that a condition compares and the literals that it takes."""

from datetime import date
from decimal import Decimal
from math import isfinite
from typing import Any
from uuid import UUID

from sqlalchemy.orm import Session

from app.systems.sandbox.designs.date_values import parse_datetime
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import _canonical_decimal, validate_field_value

NUMERIC_TYPES = frozenset({FieldType.NUMBER, FieldType.DECIMAL, FieldType.INTEGER})
TEXT_TYPES = frozenset({FieldType.TEXT, FieldType.LONG_TEXT, FieldType.EMAIL, FieldType.URL})
DATE_TYPES = frozenset({FieldType.DATE, FieldType.DATETIME})
ORDER_INCOMPATIBLE = frozenset({FieldType.BOOLEAN, FieldType.SELECT, FieldType.USER})


def types_compatible(left_type: FieldType, right_type: FieldType) -> bool:
    if left_type in NUMERIC_TYPES and right_type in NUMERIC_TYPES:
        return True
    if left_type in TEXT_TYPES and right_type in TEXT_TYPES:
        return True
    return left_type is right_type


def _select_config_for(db: Session | None, field: Field | None) -> dict[str, Any]:
    if field is None:
        return {}
    if field.type == FieldType.SELECT:
        return dict(field.config)
    if (
        field.type == FieldType.CALCULATED
        and field.config.get("kind") == "lookup"
        and db is not None
    ):
        raw_src = field.config.get("source_field_id")
        if isinstance(raw_src, str):
            try:
                src = db.get(Field, UUID(raw_src))
            except ValueError:
                src = None
            if src is not None and src.type == FieldType.SELECT:
                return dict(src.config)
    return {}


def validate_literal(
    db: Session | None,
    left_type: FieldType,
    left_field: Field | None,
    raw_literal: Any,
) -> Any:
    """The stored form of a literal; ``ValueError`` holds the words for the person."""

    if raw_literal is None:
        raise ValueError("Condition literal cannot be null; use empty or not_empty")
    if left_type is FieldType.DECIMAL:
        if isinstance(raw_literal, bool):
            raise ValueError("Decimal literal cannot be boolean")
        if isinstance(raw_literal, (int, float)):
            if isinstance(raw_literal, float) and not isfinite(raw_literal):
                raise ValueError("Decimal literal must be finite")
            raw_literal = str(raw_literal)
        return _canonical_decimal(raw_literal, "literal")
    if left_type is FieldType.SELECT and left_field is None:
        raise ValueError("Select literal requires a select field operand")
    config = _select_config_for(db, left_field) if left_type is FieldType.SELECT else {}
    validator = Field(
        id=left_field.id if left_field is not None else UUID(int=0),
        type=left_type,
        required=False,
        config=config,
    )
    normalized = validate_field_value(validator, raw_literal)
    if left_type is FieldType.DATE and isinstance(normalized, str):
        date.fromisoformat(normalized)
    elif left_type is FieldType.DATETIME and isinstance(normalized, str):
        if parse_datetime(normalized) is None:
            raise ValueError("Condition literal must be a valid ISO datetime")
    elif left_type in {FieldType.NUMBER, FieldType.INTEGER}:
        if isinstance(normalized, Decimal):
            return float(normalized)
    return normalized
