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
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.fields.models import Field, FieldType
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


@pytest.mark.parametrize(
    ("left_value", "operator", "right_value", "expected"),
    [
        ("1000", "/", "12", "83.333333333333333333"),
        ("100", "/", "0.25", "400"),
        ("0", "*", "0.0000001", "0"),
        ("5", "/", "2", "2.5"),
    ],
    ids=["1000/12-18-places-half-up", "100/0.25-exponent", "0*0.0000001-exponent", "5/2"],
)
def test_settle_rounds_excess_fractional_digits_and_normalizes_exponent_notation(
    left_value: str,
    operator: str,
    right_value: str,
    expected: str,
) -> None:
    """B1: _stored_decimal must round >18 fractional digits (ROUND_HALF_UP) and normalize
    exponent notation instead of storing null."""

    settle_records = _api("settle_records")
    RecordChange = _api("RecordChange")
    left_id, right_id, target_id, record_id = uuid7(), uuid7(), uuid7(), uuid7()
    target_field = _formula(
        target_id, "Result", f"{_ref(left_id)} {operator} {_ref(right_id)}", 0
    )
    record = Record(
        id=record_id,
        org_id=ORG_ID,
        module_id=MODULE_ID,
        is_deleted=False,
        data={str(left_id): left_value, str(right_id): right_value},
    )

    db = Mock(spec=Session)
    db.scalars.side_effect = lambda *_args, **_kwargs: _Rows([target_field])
    db.get.return_value = None

    settle_records(db, [RecordChange(record=record, previous_data=None)], cause=_cause())

    added = [call.args[0] for call in db.add.call_args_list]
    assert len(added) == 1
    assert isinstance(added[0], CalculatedValue)
    assert added[0].value == expected


def test_settle_stores_null_when_result_exceeds_38_integer_digits() -> None:
    """B1: a result with >38 integer digits cannot fit the decimal column and stores null."""

    settle_records = _api("settle_records")
    RecordChange = _api("RecordChange")
    left_id, target_id, record_id = uuid7(), uuid7(), uuid7()
    target_field = _formula(target_id, "Result", f"{_ref(left_id)} * 10", 0)
    record = Record(
        id=record_id,
        org_id=ORG_ID,
        module_id=MODULE_ID,
        is_deleted=False,
        data={str(left_id): "9" * 38},
    )

    db = Mock(spec=Session)
    db.scalars.side_effect = lambda *_args, **_kwargs: _Rows([target_field])
    db.get.return_value = None

    settle_records(db, [RecordChange(record=record, previous_data=None)], cause=_cause())

    added = [call.args[0] for call in db.add.call_args_list]
    assert len(added) == 1
    assert isinstance(added[0], CalculatedValue)
    assert added[0].value is None


@pytest.mark.parametrize(
    ("expression_template", "operand_value"),
    [
        ("ROUND({ref}, 10)", "1" + "0" * 18),
        ("ROUND({ref}, 2)", "1" + "0" * 26),
        ("{ref} * 10", "9e999999"),
    ],
    ids=["round-19-int-digits", "round-27-int-digits", "product-overflow"],
)
def test_compute_formulas_returns_none_on_decimal_arithmetic_errors(
    expression_template: str,
    operand_value: str,
) -> None:
    """B2a: Decimal InvalidOperation/Overflow in ROUND or arithmetic must return None."""

    compute_formulas = _api("compute_formulas")
    operand_id, target_id = uuid7(), uuid7()
    fields = [
        _formula(target_id, "Result", expression_template.format(ref=_ref(operand_id)), 0),
    ]

    result = compute_formulas(fields, {str(operand_id): operand_value}, {})

    assert result == {str(target_id): None}


def test_backfill_field_recomputes_every_transitive_reader_when_expression_changes() -> None:
    """B3a: backfill_field for A must also recompute transitive readers B={A}*2 and C={B}+1."""

    backfill_field = _api("backfill_field")
    salary_id, a_id, b_id, c_id, unrelated_id, record_id = (
        uuid7(),
        uuid7(),
        uuid7(),
        uuid7(),
        uuid7(),
        uuid7(),
    )
    field_a = _formula(a_id, "A", f"{_ref(salary_id)} + 100", 0)
    field_b = _formula(b_id, "B", f"{_ref(a_id)} * 2", 1)
    field_c = _formula(c_id, "C", f"{_ref(b_id)} + 1", 2)
    field_unrelated = _formula(unrelated_id, "Unrelated", f"{_ref(salary_id)} * 3", 3)
    record = Record(
        id=record_id,
        org_id=ORG_ID,
        module_id=MODULE_ID,
        is_deleted=False,
        data={str(salary_id): 1000},
    )
    existing = {
        (ORG_ID, record_id, a_id): CalculatedValue(
            org_id=ORG_ID, record_id=record_id, field_id=a_id, value="1000"
        ),
        (ORG_ID, record_id, b_id): CalculatedValue(
            org_id=ORG_ID, record_id=record_id, field_id=b_id, value="2000"
        ),
        (ORG_ID, record_id, c_id): CalculatedValue(
            org_id=ORG_ID, record_id=record_id, field_id=c_id, value="2001"
        ),
        # Every live formula has a stored row after the record's own settle, so the
        # unrelated formula's row exists too and a backfill updates it in place.
        (ORG_ID, record_id, unrelated_id): CalculatedValue(
            org_id=ORG_ID, record_id=record_id, field_id=unrelated_id, value="3000"
        ),
    }

    db = Mock(spec=Session)
    record_calls = 0

    def _scalars(statement: Any, *_args: Any, **_kwargs: Any) -> _Rows:
        nonlocal record_calls
        entity = statement.column_descriptions[0].get("entity")
        if entity is Field:
            return _Rows([field_a, field_b, field_c, field_unrelated])
        if entity is Record:
            record_calls += 1
            return _Rows([record] if record_calls == 1 else [])
        return _Rows([])

    db.scalars.side_effect = _scalars
    db.get.side_effect = lambda _model, key, **_kwargs: existing.get(_identity(key))

    backfill_field(db, field_a)

    assert existing[(ORG_ID, record_id, a_id)].value == "1100"
    assert existing[(ORG_ID, record_id, b_id)].value == "2200"
    assert existing[(ORG_ID, record_id, c_id)].value == "2201"
    assert db.add.call_count == 0


def test_time_context_reads_a_zone_only_for_datetimes(monkeypatch: pytest.MonkeyPatch) -> None:
    """A DAYS formula between plain dates needs no zone; a datetime field does."""

    settle = _settle_module()
    first = Field(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        name="Start",
        type=FieldType.DATE,
        required=False,
        position=0,
        config={},
    )
    second = Field(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        name="End",
        type=FieldType.DATE,
        required=False,
        position=1,
        config={},
    )
    at = Field(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        name="At",
        type=FieldType.DATETIME,
        required=False,
        position=2,
        config={},
    )
    span = _formula(
        uuid7(),
        "Span",
        f"DAYS({_ref(first.id)}, {_ref(second.id)})",
        3,
    )
    plain = _formula(uuid7(), "Plain", f"{_ref(first.id)} * 1", 4)
    zone_calls = 0

    def _zone(_db: Any) -> ZoneInfo:
        nonlocal zone_calls
        zone_calls += 1
        return ZoneInfo("Asia/Manila")

    monkeypatch.setattr(settle.clock, "organization_zone", _zone)
    db = SimpleNamespace(info={})

    assert settle._time_context(db, [span], known_fields=[first, second]) == (None, None)
    assert zone_calls == 0
    assert settle._time_context(db, [span], known_fields=[first, at]) == (
        None,
        ZoneInfo("Asia/Manila"),
    )
    assert zone_calls == 1
    assert settle._time_context(db, [span]) == (None, ZoneInfo("Asia/Manila"))
    assert settle._time_context(db, [plain], known_fields=[first, second]) == (None, None)
    assert zone_calls == 2
