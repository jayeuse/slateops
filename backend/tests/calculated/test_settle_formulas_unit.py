"""U5a: formula recompute and the settle seam, without a database.

Pins the interface of ``app.systems.sandbox.calculated.settle``:
``compute_formulas(fields, data, calculated)`` is a pure function over the module's
live calculated fields (the ``Field`` ORM objects), ``settle_records(db, changes,
*, cause)`` writes one unaudited ``CalculatedValue`` row per formula, and a value of
``None`` is stored as a null row. References AC-3 (Take-home pay updates on save),
D6 (values are stored and recomputed in the same transaction) and D7 (a calculated
value is always live, never typed).
"""

from __future__ import annotations

import importlib
from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock
from uuid import UUID

import pytest
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.fields.models import Field
from app.systems.sandbox.fields.validation import _canonical_decimal
from app.systems.sandbox.records.models import Record

SETTLE_MODULE = "app.systems.sandbox.calculated.settle"
ORG_ID = UUID("018f0000-0000-7000-8000-0000000a0001")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000a0002")


def _settle_module() -> Any:
    """Import the module late so a missing one fails each test with a clear reason."""
    try:
        return importlib.import_module(SETTLE_MODULE)
    except ModuleNotFoundError as error:
        pytest.fail(f"{SETTLE_MODULE} is missing: {error}", pytrace=False)


def _api(name: str) -> Any:
    module = _settle_module()
    value = getattr(module, name, None)
    if value is None:
        pytest.fail(f"{SETTLE_MODULE} must define {name}", pytrace=False)
    return value


def _ref(field_id: UUID) -> str:
    """The stored form of a same-record field reference (spec section 2)."""
    return "{f:" + str(field_id) + "}"


def _formula(
    field_id: UUID,
    name: str,
    expression: str,
    position: int,
    *,
    repair: dict[str, str] | None = None,
) -> Field:
    """A live calculated formula field, as the module stores it in ``config``."""

    return Field(
        id=field_id,
        org_id=ORG_ID,
        module_id=MODULE_ID,
        name=name,
        type="calculated",
        required=False,
        position=position,
        is_deleted=False,
        config={
            "expression": expression,
            "kind": "formula",
            "result_type": "decimal",
            "repair": repair,
        },
    )


def _stored(value: Decimal) -> str:
    """The JSON shape a record stores for a decimal (the exact storage helper)."""

    return _canonical_decimal(str(value), "value")


def _cause() -> Any:
    """The settle cause value object; S1 only requires that it is accepted."""

    return SimpleNamespace(root_id=uuid7(), depth=0, budget=100)


class _Rows:
    """The small slice of a SQLAlchemy result the seam reads: ``.all()`` and iteration."""

    def __init__(self, rows: list[Any]) -> None:
        self._rows = list(rows)

    def all(self) -> list[Any]:
        return list(self._rows)

    def first(self) -> Any:
        return self._rows[0] if self._rows else None

    def scalars(self) -> _Rows:
        return self

    def unique(self) -> _Rows:
        return self

    def __iter__(self) -> Any:
        return iter(self._rows)


def _identity(value: Any) -> tuple[Any, ...] | None:
    if isinstance(value, dict):
        try:
            return (value["org_id"], value["record_id"], value["field_id"])
        except KeyError:
            return None
    if isinstance(value, (tuple, list)):
        return tuple(value)
    return None


def test_take_home_pay_subtracts_tax() -> None:
    """AC-3: Take-home pay = {Salary} - {Tax}; 15,000 - 2,250 = 12,750."""

    compute_formulas = _api("compute_formulas")
    salary, tax, take_home = uuid7(), uuid7(), uuid7()
    fields = [_formula(take_home, "Take-home pay", f"{_ref(salary)} - {_ref(tax)}", 0)]

    result = compute_formulas(fields, {str(salary): 15000, str(tax): 2250}, {})

    assert result == {str(take_home): Decimal("12750")}


def test_a_formula_may_read_another_formula_in_dependency_order() -> None:
    """A formula chain computes its dependencies first, whatever order the fields arrive in."""

    compute_formulas = _api("compute_formulas")
    salary, base, bonus, total = uuid7(), uuid7(), uuid7(), uuid7()
    fields = [
        _formula(total, "Total", f"{_ref(base)} + {_ref(bonus)}", 0),
        _formula(bonus, "Bonus", f"{_ref(base)} * 2", 1),
        _formula(base, "Base", _ref(salary), 2),
    ]

    result = compute_formulas(fields, {str(salary): 1000}, {})

    assert result == {
        str(base): Decimal("1000"),
        str(bonus): Decimal("2000"),
        str(total): Decimal("3000"),
    }


def test_a_missing_operand_gives_no_value() -> None:
    """D6: an unknown operand is not a number, so the formula has no value (never 0)."""

    compute_formulas = _api("compute_formulas")
    salary, tax, take_home = uuid7(), uuid7(), uuid7()
    fields = [_formula(take_home, "Take-home pay", f"{_ref(salary)} - {_ref(tax)}", 0)]

    result = compute_formulas(fields, {str(salary): 15000}, {})

    assert result == {str(take_home): None}


def test_division_by_zero_gives_no_value() -> None:
    """D8: a division by zero gives ``None``, never an error."""

    compute_formulas = _api("compute_formulas")
    salary, tax, result_field = uuid7(), uuid7(), uuid7()
    fields = [_formula(result_field, "Ratio", f"{_ref(salary)} / {_ref(tax)}", 0)]

    result = compute_formulas(fields, {str(salary): 100, str(tax): 0}, {})

    assert result == {str(result_field): None}


def test_a_repaired_field_is_skipped() -> None:
    """Spec 4.1 step 6: a field with ``config.repair`` set keeps no value."""

    compute_formulas = _api("compute_formulas")
    salary, good, repaired = uuid7(), uuid7(), uuid7()
    fields = [
        _formula(good, "Good", _ref(salary), 0),
        _formula(
            repaired,
            "Repaired",
            _ref(salary),
            1,
            repair={"reason": "field_closed", "field_id": str(salary)},
        ),
    ]

    result = compute_formulas(fields, {str(salary): 1000}, {})

    assert result[str(good)] == Decimal("1000")
    assert str(repaired) not in result


def test_decimal_strings_from_record_data_are_numeric_operands() -> None:
    """Spec 4.1: decimals are stored as canonical strings and evaluate as decimals."""

    compute_formulas = _api("compute_formulas")
    salary, tax, take_home = uuid7(), uuid7(), uuid7()
    fields = [_formula(take_home, "Take-home pay", f"{_ref(salary)} - {_ref(tax)}", 0)]

    result = compute_formulas(fields, {str(salary): "15000.50", str(tax): "0.50"}, {})

    assert result == {str(take_home): Decimal("15000.00")}


def test_a_formula_reading_a_text_field_is_not_computed() -> None:
    """A non-numeric operand gives no value instead of raising on the conversion."""

    compute_formulas = _api("compute_formulas")
    title, doubled = uuid7(), uuid7()
    fields = [_formula(doubled, "Doubled", f"{_ref(title)} + 1", 0)]

    result = compute_formulas(fields, {str(title): "full-time"}, {})

    assert result == {str(doubled): None}


def test_settle_writes_one_row_per_formula_and_stores_none_as_its_null_row() -> None:
    """D6: per-row ORM writes; an existing row is updated, and ``None`` stays a null row."""

    settle_records = _api("settle_records")
    RecordChange = _api("RecordChange")
    record_id = uuid7()
    salary, tax, missing, take_home, unreachable = uuid7(), uuid7(), uuid7(), uuid7(), uuid7()
    take_home_field = _formula(
        take_home, "Take-home pay", f"{_ref(salary)} - {_ref(tax)}", 0
    )
    unreachable_field = _formula(
        unreachable, "Unreachable", f"{_ref(missing)} - {_ref(tax)}", 1
    )
    record = Record(
        id=record_id,
        org_id=ORG_ID,
        module_id=MODULE_ID,
        is_deleted=False,
        data={str(salary): 15000, str(tax): 2250},
    )
    existing = CalculatedValue(
        org_id=ORG_ID, record_id=record_id, field_id=unreachable, value="999"
    )

    db = Mock(spec=Session)
    db.scalars.side_effect = lambda *args, **kwargs: _Rows([take_home_field, unreachable_field])
    db.execute.side_effect = lambda *args, **kwargs: _Rows([take_home_field, unreachable_field])
    wanted = (ORG_ID, record_id, unreachable)

    def _get(model: Any, key: Any = None, ident: Any = None, **kwargs: Any) -> Any:
        return existing if _identity(key if key is not None else ident) == wanted else None

    db.get.side_effect = _get

    settled = settle_records(
        db,
        [RecordChange(record=record, previous_data=None)],
        cause=_cause(),
    )

    assert settled.warnings == []
    added = [call.args[0] for call in db.add.call_args_list]
    assert len(added) == 1
    row = added[0]
    assert isinstance(row, CalculatedValue)
    assert (row.org_id, row.record_id, row.field_id) == (ORG_ID, record_id, take_home)
    assert row.value == _stored(Decimal("12750"))
    assert existing.value is None
