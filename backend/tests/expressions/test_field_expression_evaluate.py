"""U1 shared expressions: the Decimal evaluator (D8, AC-3, AC-6).

A field stores its value, so it evaluates in Python, unlike a sheet column that compiles
to SQL. This file pins the contract of ``evaluate(node, values, rollup)``: Decimal
arithmetic, ``None`` for a missing operand or a division by zero, ``ROUND`` with
``ROUND_HALF_UP``, and aggregate paths answered by the ``rollup`` callable with the
function name (CF-2, CF-3).
"""

from decimal import Decimal

import pytest

from app.common.expressions.evaluate import evaluate
from app.common.expressions.grammar import Binary, Call, Negate, Number, Ref
from app.common.expressions.paths import PathRef
from tests.expressions.support import BUDGET, ROLLUP_LINK, SALARY

BUDGET_KEY = f"f:{BUDGET}"
INCOME_KEY = f"f:{SALARY}"


def _values(amounts: dict[str, str]):
    return lambda key: None if key not in amounts else Decimal(amounts[key])


def _no_rollup(path: PathRef, function: str) -> Decimal | None:
    raise AssertionError(f"unexpected rollup {path} {function}")


def test_a_rollup_path_is_answered_by_the_rollup_callable() -> None:
    node = Binary("-", Ref(BUDGET_KEY),
                  Call("SUM", (PathRef(ROLLUP_LINK, "in", SALARY),)))
    calls: list[tuple[PathRef, str]] = []

    def rollup(path: PathRef, function: str) -> Decimal | None:
        calls.append((path, function))
        return Decimal("15000") * 3  # three paylists of 15,000

    result = evaluate(node, _values({BUDGET_KEY: "1000000"}), rollup)
    assert result == Decimal("955000")
    assert calls == [(PathRef(ROLLUP_LINK, "in", SALARY), "SUM")]


def test_count_returns_the_link_count_as_a_decimal() -> None:
    node = Call("COUNT", (PathRef(ROLLUP_LINK, "in", None),))
    assert evaluate(node, _values({}), lambda path, function: Decimal("3")) == Decimal("3")


@pytest.mark.parametrize(("income", "expected"), [
    ("0", "0"),
    ("250000", "15000"),
    ("500000", "15000"),
])
def test_min_and_max_work_on_decimal_brackets(income: str, expected: str) -> None:
    """15% of the first 100,000, never negative: MAX(0, MIN({Income}, 100000) * 15 / 100)."""

    node = Call("MAX", (
        Number("0"),
        Binary("/", Binary("*", Call("MIN", (Ref(INCOME_KEY), Number("100000"))),
                           Number("15")), Number("100")),
    ))
    assert evaluate(node, _values({INCOME_KEY: income}), _no_rollup) == Decimal(expected)


def test_a_missing_operand_gives_none() -> None:
    assert evaluate(Binary("+", Ref(INCOME_KEY), Number("1")), _values({}),
                    _no_rollup) is None
    assert evaluate(Negate(Ref(INCOME_KEY)), _values({}), _no_rollup) is None
    assert evaluate(Call("ROUND", (Ref(INCOME_KEY), Number("2"))), _values({}),
                    _no_rollup) is None


@pytest.mark.parametrize("divisor", ["0", "0.00"])
def test_a_division_by_zero_gives_none(divisor: str) -> None:
    node = Binary("/", Number("1"), Number(divisor))
    assert evaluate(node, _values({}), _no_rollup) is None


def test_an_empty_rollup_gives_none() -> None:
    node = Call("SUM", (PathRef(ROLLUP_LINK, "in", SALARY),))
    assert evaluate(node, _values({}), lambda path, function: None) is None


@pytest.mark.parametrize(("number", "places", "expected"), [
    ("2.5", "0", "3"),
    ("-2.5", "0", "-3"),
    ("1.005", "2", "1.01"),
])
def test_round_uses_half_up(number: str, places: str, expected: str) -> None:
    node = Call("ROUND", (Number(number), Number(places)))
    assert evaluate(node, _values({}), _no_rollup) == Decimal(expected)


def test_the_result_is_a_decimal_not_a_float() -> None:
    result = evaluate(Binary("/", Number("1"), Number("3")), _values({}), _no_rollup)
    assert isinstance(result, Decimal)
