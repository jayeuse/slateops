"""Configuration schema of a calculated field (spec 1.1, ``fields.config``)."""

from __future__ import annotations

from typing import Any
from uuid import UUID

_CALCULATED_KINDS = {"formula", "rollup", "lookup"}
_CALCULATED_RESULT_TYPES = {
    "number",
    "decimal",
    "int",
    "text",
    "date",
    "datetime",
    "select",
    "user",
    "boolean",
}
_CALCULATED_REPAIR_REASONS = {"field_closed", "field_retyped", "module_closed", "link_closed"}


def _canonical_uuid(value: Any, label: str) -> str:
    if not isinstance(value, str):
        raise ValueError(f"Calculated field {label} must be a UUID string")
    try:
        if str(UUID(value)) != value:
            raise ValueError
    except ValueError as error:
        raise ValueError(f"Calculated field {label} must be a canonical UUID") from error
    return value


def calculated_config(config: dict[str, Any]) -> dict[str, Any]:
    """Spec 1.1 ``fields.config`` for a calculated field (``kind`` and ``result_type``
    come from the parsed tree, never from the client)."""

    allowed = {"expression", "kind", "result_type", "repair"}
    if config.get("kind") == "lookup":
        allowed.add("source_field_id")
    if set(config).difference(allowed):
        raise ValueError(
            "Calculated fields only support expression, kind, result_type, "
            "source_field_id, and repair configuration"
        )
    expression = config.get("expression")
    if not isinstance(expression, str) or not expression.strip():
        raise ValueError("Calculated field expression must be a non-empty string")
    kind = config.get("kind")
    if kind not in _CALCULATED_KINDS:
        raise ValueError("Calculated field kind must be formula, rollup, or lookup")
    if config.get("result_type") not in _CALCULATED_RESULT_TYPES:
        raise ValueError("Calculated field result_type is unsupported")
    if kind == "lookup":
        if "source_field_id" not in config:
            raise ValueError("Calculated lookup fields require source_field_id")
        _canonical_uuid(config["source_field_id"], "source_field_id")
    repair = config.get("repair")
    if repair is not None:
        if not isinstance(repair, dict) or set(repair) != {"reason", "field_id"}:
            raise ValueError("Calculated field repair needs a reason and a field ID")
        if repair["reason"] not in _CALCULATED_REPAIR_REASONS:
            raise ValueError("Calculated field repair reason is unsupported")
        _canonical_uuid(repair["field_id"], "repair field_id")
    return config
