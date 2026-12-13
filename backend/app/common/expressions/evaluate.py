"""The Decimal evaluator for field expressions (automations D8, section 2).

A calculated field stores its value, so it is computed in Python, unlike a sheet
column that compiles to SQL. The tree is the parser's fixed node set; nothing else
runs. A missing operand gives ``None``; a division by zero gives ``None``;
``ROUND`` uses ``ROUND_HALF_UP``. An aggregate over a link path is answered by the
``rollup`` callable with the function name; a lookup (one single-valued path as the
whole expression) copies its source value instead of computing.
"""

from collections.abc import Callable
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from app.common.expressions.grammar import (
    Binary,
    Call,
    Negate,
    Node,
    Number,
    PathRef,
    Ref,
)

_Values = Callable[[str], Decimal | None]
_Rollup = Callable[[PathRef, str], Decimal | None]
_Dates = Callable[[str], date | None]


def evaluate(
    node: Node,
    values: _Values,
    rollup: _Rollup,
    *,
    dates: _Dates | None = None,
    today: date | None = None,
) -> Decimal | None:
    """The value of one tree, or ``None`` when an operand is missing.

    ``values`` answers a field reference (``None`` when the record holds nothing);
    ``rollup`` answers an aggregate over a link path, with the function name, and
    ``None`` when the link holds no records. ``dates`` answers a date reference for
    ``DAYS(a, b)``, and ``today`` supplies ``TODAY()``. Arithmetic failures (such as
    overflow or invalid ``ROUND`` precision) return ``None`` rather than failing a save.
    """

    try:
        return _evaluate(node, values, rollup, dates, today)
    except ArithmeticError:
        return None


def _evaluate(
    node: Node,
    values: _Values,
    rollup: _Rollup,
    dates: _Dates | None,
    today: date | None,
) -> Decimal | None:
    if isinstance(node, Number):
        return node.value
    if isinstance(node, PathRef):
        raise ValueError("a lookup copies its source value; it does not compute")
    if isinstance(node, Ref):
        return values(node.key)
    if isinstance(node, Negate):
        value = _evaluate(node.operand, values, rollup, dates, today)
        return None if value is None else -value
    if isinstance(node, Binary):
        left = _evaluate(node.left, values, rollup, dates, today)
        right = _evaluate(node.right, values, rollup, dates, today)
        if left is None or right is None:
            return None
        if node.operator == "+":
            return left + right
        if node.operator == "-":
            return left - right
        if node.operator == "*":
            return left * right
        if right == 0:  # a division by zero gives None, never an error
            return None
        return left / right
    return _call(node, values, rollup, dates, today)


def _resolve_date(arg: Node, dates: _Dates | None, today: date | None) -> date | None:
    if isinstance(arg, Call) and arg.function == "TODAY":
        return today
    if isinstance(arg, Ref) and not isinstance(arg, PathRef):
        return None if dates is None else dates(arg.key)
    return None


def _call(
    node: Call,
    values: _Values,
    rollup: _Rollup,
    dates: _Dates | None,
    today: date | None,
) -> Decimal | None:
    if node.function == "DAYS":
        if len(node.arguments) != 2:
            return None
        start = _resolve_date(node.arguments[0], dates, today)
        end = _resolve_date(node.arguments[1], dates, today)
        if start is None or end is None:
            return None
        return Decimal((end - start).days)
    if node.function == "TODAY":
        return None
    amounts: list[Decimal] = []
    for argument in node.arguments:
        if isinstance(argument, PathRef):
            amount = rollup(argument, node.function)
        else:
            amount = evaluate(argument, values, rollup, dates=dates, today=today)
        if amount is None:
            return None
        amounts.append(amount)
    if node.function == "ROUND":
        places = node.arguments[1]
        assert isinstance(places, Number)  # the parser allows only a literal here
        exponent = Decimal(1).scaleb(-int(places.text))
        return amounts[0].quantize(exponent, rounding=ROUND_HALF_UP)
    if node.function == "COUNT":
        return amounts[0]
    if node.function == "MIN":
        return min(amounts)
    if node.function == "MAX":
        return max(amounts)
    if node.function == "AVERAGE":
        return sum(amounts, Decimal(0)) / len(amounts)
    return sum(amounts, Decimal(0))
