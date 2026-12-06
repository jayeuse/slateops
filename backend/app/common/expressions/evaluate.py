"""The Decimal evaluator for field expressions (automations D8, section 2).

A calculated field stores its value, so it is computed in Python, unlike a sheet
column that compiles to SQL. The tree is the parser's fixed node set; nothing else
runs. A missing operand gives ``None``; a division by zero gives ``None``;
``ROUND`` uses ``ROUND_HALF_UP``. An aggregate over a link path is answered by the
``rollup`` callable with the function name; a lookup (one single-valued path as the
whole expression) copies its source value instead of computing.
"""

from collections.abc import Callable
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


def evaluate(node: Node, values: _Values, rollup: _Rollup) -> Decimal | None:
    """The value of one tree, or ``None`` when an operand is missing.

    ``values`` answers a field reference (``None`` when the record holds nothing);
    ``rollup`` answers an aggregate over a link path, with the function name, and
    ``None`` when the link holds no records. Arithmetic failures (such as overflow
    or invalid ``ROUND`` precision) return ``None`` rather than failing a save.
    """

    try:
        return _evaluate(node, values, rollup)
    except ArithmeticError:
        return None


def _evaluate(node: Node, values: _Values, rollup: _Rollup) -> Decimal | None:
    if isinstance(node, Number):
        return node.value
    if isinstance(node, PathRef):
        raise ValueError("a lookup copies its source value; it does not compute")
    if isinstance(node, Ref):
        return values(node.key)
    if isinstance(node, Negate):
        value = _evaluate(node.operand, values, rollup)
        return None if value is None else -value
    if isinstance(node, Binary):
        left = _evaluate(node.left, values, rollup)
        right = _evaluate(node.right, values, rollup)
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
    return _call(node, values, rollup)


def _call(node: Call, values: _Values, rollup: _Rollup) -> Decimal | None:
    amounts: list[Decimal] = []
    for argument in node.arguments:
        if isinstance(argument, PathRef):
            amount = rollup(argument, node.function)
        else:
            amount = evaluate(argument, values, rollup)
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
