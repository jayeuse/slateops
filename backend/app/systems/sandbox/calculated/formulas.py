"""Pure formula dependency, time-based detection, and record evaluation (spec 3.2)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from app.common.expressions.evaluate import evaluate
from app.common.expressions.grammar import (
    Binary,
    Call,
    ExpressionError,
    Negate,
    Node,
    PathRef,
    parse_stored,
    references,
)
from app.systems.sandbox.calculated.settle_effects import (
    operand_decimal as _operand,
)
from app.systems.sandbox.calculated.settle_effects import (
    stored_decimal as _stored_decimal,
)
from app.systems.sandbox.designs.date_values import parse_datetime, valid_date
from app.systems.sandbox.fields.condition_types import DATE_TYPES
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType


def uses_today(node: Node) -> bool:
    """True when ``node`` calls ``TODAY()`` anywhere in its tree."""

    if isinstance(node, Call):
        if node.function == "TODAY":
            return True
        return any(uses_today(argument) for argument in node.arguments)
    if isinstance(node, Negate):
        return uses_today(node.operand)
    if isinstance(node, Binary):
        return uses_today(node.left) or uses_today(node.right)
    return False


def _uses_days(node: Node) -> bool:
    if isinstance(node, Call):
        if node.function == "DAYS":
            return True
        return any(_uses_days(argument) for argument in node.arguments)
    if isinstance(node, Negate):
        return _uses_days(node.operand)
    if isinstance(node, Binary):
        return _uses_days(node.left) or _uses_days(node.right)
    return False


def _parsed_formulas(fields: Sequence[Field]) -> dict[str, Node]:
    parsed: dict[str, Node] = {}
    for item in fields:
        if item.is_deleted or item.type != FieldType.CALCULATED:
            continue
        config = item.config
        if config.get("kind") != "formula" or config.get("repair") is not None:
            continue
        expression = config.get("expression")
        if not isinstance(expression, str):
            continue
        try:
            parsed[str(item.id)] = parse_stored(expression).node
        except ExpressionError:
            continue
    return parsed


def has_days_call(fields: Sequence[Field]) -> bool:
    """True when any live unrepaired formula in ``fields`` calls ``DAYS()``."""

    return any(_uses_days(node) for node in _parsed_formulas(fields).values())


def time_based_ids(fields: Sequence[Field]) -> set[str]:
    """Ids of live unrepaired formulas that call ``TODAY()`` or read one that does."""

    parsed = _parsed_formulas(fields)
    time_based = {fid for fid, node in parsed.items() if uses_today(node)}
    if not time_based:
        return set()
    refs_by_id = {
        fid: {ref.removeprefix("f:") for ref in references(node) if ref.startswith("f:")}
        for fid, node in parsed.items()
    }
    changed = True
    while changed:
        changed = False
        for fid, refs in refs_by_id.items():
            if fid not in time_based and refs & time_based:
                time_based.add(fid)
                changed = True
    return time_based


def operand_date(
    raw: Any, field_type: FieldType | None, zone: ZoneInfo | None
) -> date | None:
    """Turn a stored date or datetime value into a local ``date``, or ``None``."""

    if raw is None or isinstance(raw, (bool, int, float, Decimal)):
        return None
    tz = zone or UTC
    if isinstance(raw, datetime):
        dt = raw.replace(tzinfo=UTC) if raw.tzinfo is None else raw
        if field_type == FieldType.DATE:
            return dt.date()
        return dt.astimezone(tz).date()
    if isinstance(raw, date):
        return raw
    if not isinstance(raw, str):
        return None
    if field_type == FieldType.DATE:
        return date.fromisoformat(raw) if valid_date(raw) else None
    if field_type == FieldType.DATETIME:
        parsed_dt = parse_datetime(raw)
        return None if parsed_dt is None else parsed_dt.astimezone(tz).date()
    if field_type is not None:
        return None
    if valid_date(raw):
        return date.fromisoformat(raw)
    parsed_dt = parse_datetime(raw)
    return None if parsed_dt is None else parsed_dt.astimezone(tz).date()


def _date_lookup(
    fields_by_id: Mapping[str, Field],
    data: Mapping[str, Any],
    fallback: Mapping[str, Any],
    zone: ZoneInfo | None,
) -> Any:
    def dates(key: str) -> date | None:
        field_id = key.removeprefix("f:")
        target = fields_by_id.get(field_id)
        field_type: FieldType | None = None
        if target is not None:
            field_type = effective_type(target)
            if field_type not in DATE_TYPES:
                return None
        raw = data[field_id] if field_id in data else fallback.get(field_id)
        return operand_date(raw, field_type, zone)

    return dates


def _topological_order(parsed: Mapping[str, Node]) -> list[str]:
    order: list[str] = []
    done: set[str] = set()

    def visit(key: str, visiting: set[str]) -> None:
        if key in done or key in visiting:
            return
        visiting.add(key)
        for reference in references(parsed[key]):
            if reference in parsed:
                visit(reference, visiting)
        visiting.remove(key)
        done.add(key)
        order.append(key)

    for key in parsed:
        visit(key, set())
    return order


def compute_formulas(
    fields: Sequence[Field],
    data: Mapping[str, Any],
    calculated: Mapping[str, Any],
    *,
    today: date | None = None,
    zone: ZoneInfo | None = None,
) -> dict[str, Decimal | None]:
    """Every live formula of one record, in dependency order (pure)."""

    result: dict[str, Decimal | None] = {}
    parsed: dict[str, Node] = {}
    fields_by_id = {str(item.id): item for item in fields}
    for item in fields:
        config = item.config
        if config.get("kind") != "formula" or config.get("repair") is not None:
            continue
        result[str(item.id)] = None
        expression = config.get("expression")
        if not isinstance(expression, str):
            continue
        try:
            parsed[f"f:{item.id}"] = parse_stored(expression).node
        except ExpressionError:
            continue

    order = _topological_order(parsed)

    def operand(key: str) -> Decimal | None:
        field_id = key.removeprefix("f:")
        if field_id in result:
            return result[field_id]
        if field_id in data:
            return _operand(data[field_id])
        return _operand(calculated[field_id]) if field_id in calculated else None

    def no_rollup(_path: PathRef, _function: str) -> Decimal | None:
        raise ValueError("a formula never reads through a link (spec 2, Q13)")

    dates = _date_lookup(fields_by_id, data, calculated, zone)
    for key in order:
        try:
            result[key.removeprefix("f:")] = evaluate(
                parsed[key], operand, no_rollup, dates=dates, today=today
            )
        except (ValueError, ArithmeticError):
            pass
    return result


def _compute_record_calculated(
    fields: Sequence[Field],
    data: Mapping[str, Any],
    *,
    lookups: Mapping[str, Any],
    rollup_answers: Mapping[tuple[str, str, str | None, str], Decimal | None],
    today: date | None = None,
    zone: ZoneInfo | None = None,
) -> dict[str, Any]:
    """Compute every live calculated field (lookup, formula, rollup) of one record."""

    stored_values: dict[str, Any] = {}
    numeric_computed: dict[str, Decimal | None] = {}
    parsed: dict[str, Node] = {}
    fields_by_id = {str(item.id): item for item in fields}
    for item in fields:
        if item.is_deleted or item.type != FieldType.CALCULATED:
            continue
        config = item.config
        if config.get("repair") is not None:
            continue
        kind = config.get("kind")
        fid = str(item.id)
        if kind == "lookup":
            stored_values[fid] = lookups.get(fid)
            continue
        if kind not in {"formula", "rollup"}:
            continue
        stored_values[fid] = None
        numeric_computed[fid] = None
        expression = config.get("expression")
        if not isinstance(expression, str):
            continue
        try:
            parsed[f"f:{fid}"] = parse_stored(expression).node
        except ExpressionError:
            continue

    order = _topological_order(parsed)

    def operand(key: str) -> Decimal | None:
        field_id = key.removeprefix("f:")
        if field_id in numeric_computed:
            return numeric_computed[field_id]
        if field_id in data:
            return _operand(data[field_id])
        return _operand(stored_values[field_id]) if field_id in stored_values else None

    def rollup_fn(path: PathRef, function: str) -> Decimal | None:
        return rollup_answers.get((path.link, path.direction, path.field, function))

    dates = _date_lookup(fields_by_id, data, stored_values, zone)
    for key in order:
        fid = key.removeprefix("f:")
        try:
            amount = evaluate(parsed[key], operand, rollup_fn, dates=dates, today=today)
        except (ValueError, ArithmeticError):
            amount = None
        numeric_computed[fid] = amount
        stored_values[fid] = _stored_decimal(amount)
    return stored_values
