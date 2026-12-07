"""Operand type and time-formula save rules for calculated fields (spec 3.3)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence

from app.common.expressions.grammar import (
    Binary,
    Call,
    ExpressionError,
    Negate,
    Node,
    PathRef,
    Ref,
    references,
)
from app.systems.sandbox.calculated.formulas import time_based_ids, uses_today
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType

NUMERIC_OPERANDS = frozenset({FieldType.NUMBER, FieldType.DECIMAL, FieldType.INTEGER})
DATE_OPERANDS = frozenset({FieldType.DATE, FieldType.DATETIME})


def _resolve_own_field(by_id: Mapping[str, Field], key: str) -> Field:
    item = by_id.get(key[2:])
    if item is None:
        raise ExpressionError(key, "unknown_column", f"the module has no field {{{key[2:]}}}")
    if item.type == FieldType.CALCULATED and item.config.get("repair") is not None:
        raise ExpressionError(
            key,
            "unknown_column",
            f"{{{item.name}}} needs repair before other fields can use it",
        )
    return item


def _check_node(node: Node, by_id: Mapping[str, Field], *, in_days: bool) -> None:
    if isinstance(node, PathRef):
        return
    if isinstance(node, Ref):
        if not node.key.startswith("f:"):
            return
        item = _resolve_own_field(by_id, node.key)
        if in_days:
            if effective_type(item) not in DATE_OPERANDS:
                raise ExpressionError(
                    node.key, "days_needs_dates", f"{{{item.name}}} is not a date"
                )
        elif effective_type(item) not in NUMERIC_OPERANDS:
            raise ExpressionError(node.key, "not_numeric", f"{{{item.name}}} is not a number")
        return
    if isinstance(node, Negate):
        _check_node(node.operand, by_id, in_days=False)
        return
    if isinstance(node, Binary):
        _check_node(node.left, by_id, in_days=False)
        _check_node(node.right, by_id, in_days=False)
        return
    if isinstance(node, Call):
        child_in_days = node.function == "DAYS"
        for argument in node.arguments:
            _check_node(argument, by_id, in_days=child_in_days)


def require_numeric_operands(fields: Sequence[Field], node: Node) -> None:
    """Operands are numeric fields, except ``DAYS()`` arguments which must be dates."""

    by_id = {str(item.id): item for item in fields}
    _check_node(node, by_id, in_days=False)


def validate_time_rules(
    node: Node,
    *,
    all_fields_by_id: Mapping[str, Field],
    link_refs: Sequence[tuple[PathRef, str | None]],
    allow_today: bool,
) -> None:
    """Enforce Desk ``office_only`` and rollup/lookup ``time_based_source`` rules (spec 3.3)."""

    all_time_based = time_based_ids(list(all_fields_by_id.values()))
    node_uses_today = uses_today(node)
    own_time_ref = next(
        (
            all_fields_by_id[ref[2:]]
            for ref in references(node)
            if ref.startswith("f:")
            and ref[2:] in all_time_based
            and ref[2:] in all_fields_by_id
        ),
        None,
    )
    if not allow_today and (node_uses_today or own_time_ref is not None):
        raise ExpressionError("", "office_only", "TODAY() is available in Office")
    if not link_refs:
        return
    for path, _fn in link_refs:
        if path.field is not None and path.field in all_time_based:
            src = all_fields_by_id[path.field]
            raise ExpressionError(
                f"f:{src.id}",
                "time_based_source",
                f"{{{src.name}}} changes every day, so a rollup or lookup cannot read it",
            )
    if own_time_ref is not None:
        raise ExpressionError(
            f"f:{own_time_ref.id}",
            "time_based_source",
            f"{{{own_time_ref.name}}} changes every day, so a rollup or lookup cannot read it",
        )
    if node_uses_today:
        raise ExpressionError(
            "",
            "time_based_source",
            "TODAY() cannot be used in a rollup or lookup",
        )
