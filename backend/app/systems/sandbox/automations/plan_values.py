"""Numeric value coercion and formula refresh used by the automation planner."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Any

from app.systems.sandbox.calculated import settle, settle_effects
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType


def coerce_numeric_for_target(target_field: Field, raw_value: Any) -> Any:
    if raw_value is None:
        return None
    target_type = effective_type(target_field)
    if target_type is FieldType.DECIMAL:
        if isinstance(raw_value, Decimal):
            return settle_effects.stored_decimal(raw_value)
        if isinstance(raw_value, (int, float)) and not isinstance(raw_value, bool):
            dec = settle_effects.operand_decimal(raw_value)
            return settle_effects.stored_decimal(dec) if dec is not None else raw_value
        return raw_value
    if target_type in {FieldType.NUMBER, FieldType.INTEGER}:
        dec = (
            raw_value
            if isinstance(raw_value, Decimal)
            else settle_effects.operand_decimal(raw_value)
            if isinstance(raw_value, str)
            else None
        )
        if dec is not None:
            return int(dec) if dec == dec.to_integral_value() else float(dec)
        return raw_value
    return raw_value


def refresh_working_formulas(
    fields: Sequence[Field],
    working_data: Mapping[str, Any],
    working_calc: dict[str, Any],
) -> None:
    if not any(
        not f.is_deleted
        and f.type == FieldType.CALCULATED
        and f.config.get("kind") == "formula"
        and f.config.get("repair") is None
        for f in fields
    ):
        return
    computed = settle.compute_formulas(fields, working_data, working_calc)
    for fid, amount in computed.items():
        working_calc[fid] = settle_effects.stored_decimal(amount)
