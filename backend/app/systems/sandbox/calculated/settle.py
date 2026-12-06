"""The post-write recompute seam for calculated fields (spec 4.1, steps 1 and 6).

Every record write path calls :func:`settle_records` in its own transaction, after
the data write and before the commit (decision D6): a stored value is always live
and never typed (D7). S1 computes formulas only; S2 adds parents, locks, link
fan-out, events and SSE (steps 2 to 5), and S3 adds guards (step 7), each inside
this same function so each write path is edited once.

Value rows are written per row (``db.get`` then set, else ``db.add``): the audit
listener refuses bulk ORM execution, and the table is unaudited because the value
always follows from the audited record write (D6a). ``None`` is stored as a row
with a null value, so a reader can tell "no value" from "never computed".
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation, localcontext
from math import isfinite
from typing import TYPE_CHECKING, Any, cast
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.expressions.evaluate import evaluate
from app.common.expressions.grammar import (
    ExpressionError,
    Node,
    PathRef,
    parse_stored,
    references,
)
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import _canonical_decimal
from app.systems.sandbox.records.models import Record

if TYPE_CHECKING:
    from app.systems.sandbox.record_triggers.models import RecordTriggerEvent

# A backfill bounds its flush size (spec 1.3); the routes half calls it under the
# module row lock of the field's create or edit transaction (spec 3.2).
BACKFILL_CHUNK = 500


@dataclass(frozen=True)
class RecordChange:
    """One record a write path changed, with what the write knows about it.

    ``previous_data`` is the data before the write; ``event`` is the record's own
    trigger event when the path enqueued one; ``old_parent_ids`` names the link
    targets a relink removed (S2 reads them).
    """

    record: Record
    previous_data: dict[str, Any] | None = None
    event: "RecordTriggerEvent | None" = None
    old_parent_ids: tuple[UUID, ...] = ()


@dataclass(frozen=True)
class SettleCause:
    """The write that caused the recompute. Duck-typed at runtime; S2's event fan-out
    (D6b) reads ``depth`` and ``budget``, so the fields are pinned now."""

    root_id: UUID
    depth: int
    budget: int


@dataclass(frozen=True)
class Settled:
    """What the seam did; guard warnings ride along from S3."""

    warnings: list[str] = field(default_factory=list)


def record_cause() -> SettleCause:
    """The cause of a record's own write: a fresh root at depth 0 (spec 4.4)."""

    return SettleCause(root_id=uuid7(), depth=0, budget=100)


def compute_formulas(
    fields: Sequence[Field], data: Mapping[str, Any], calculated: Mapping[str, Any]
) -> dict[str, Decimal | None]:
    """Every live formula of one record, in dependency order (pure).

    ``fields`` are the module's live calculated fields; ``data`` is the record's
    stored data and ``calculated`` holds values this seam does not compute (S2
    lookups). A missing or non-numeric operand and a division by zero give
    ``None``; a repaired field (spec 4.1 step 6) is absent from the result.
    """

    result: dict[str, Decimal | None] = {}
    parsed: dict[str, Node] = {}
    for item in fields:
        config = item.config
        if config.get("kind") != "formula" or config.get("repair") is not None:
            continue
        result[str(item.id)] = None
        expression = config.get("expression")
        if not isinstance(expression, str):
            continue
        try:
            # Keyed by the stored reference form, so the tree's references match.
            parsed[f"f:{item.id}"] = parse_stored(expression).node
        except ExpressionError:
            continue  # the save checked the stored form; a corrupt one stores no value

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

    def operand(key: str) -> Decimal | None:
        field_id = key.removeprefix("f:")
        if field_id in result:
            return result[field_id]  # another formula of this record, already computed
        if field_id in data:
            return _operand(data[field_id])
        return _operand(calculated[field_id]) if field_id in calculated else None

    def no_rollup(path: PathRef, function: str) -> Decimal | None:
        raise ValueError("a formula never reads through a link (spec 2, Q13)")

    for key in order:
        try:
            result[key.removeprefix("f:")] = evaluate(parsed[key], operand, no_rollup)
        except (ValueError, ArithmeticError):
            pass  # a link path in a formula (S2) or Decimal arithmetic failure leaves None
    return result


def _operand(value: Any) -> Decimal | None:
    """The decimal one stored record value gives a formula, or ``None`` when the
    value is missing or not numeric (a text or select value is never a number)."""

    if isinstance(value, bool):
        return None
    if isinstance(value, Decimal):
        return value
    if isinstance(value, int):
        return Decimal(value)
    if isinstance(value, float):
        return Decimal(str(value)) if isfinite(value) else None
    if isinstance(value, str):
        try:
            amount = Decimal(value)
        except InvalidOperation:
            return None
        return amount if amount.is_finite() else None
    return None


def settle_records(
    db: Session,
    changes: Sequence[RecordChange],
    *,
    cause: SettleCause,
    loaded_fields: Sequence[Field] = (),
) -> Settled:
    """Recompute each changed record's formulas and store one value row per formula,
    through the caller's transaction (spec 4.1, steps 1 and 6; D6).

    ``loaded_fields`` are one module's live fields that the caller already read; they
    spare the module's second field read (the route statement budgets)."""

    _ = cause  # steps 2 to 5 and 7 (parents, events, SSE, guards) land with S2 and S3
    fields_by_module: dict[UUID, list[Field]] = {}
    for loaded in loaded_fields[:1]:
        fields_by_module[loaded.module_id] = [
            field
            for field in loaded_fields
            if field.type == FieldType.CALCULATED and not field.is_deleted
        ]
    for change in changes:
        record = change.record
        if record.module_id not in fields_by_module:
            fields_by_module[record.module_id] = _calculated_fields(db, record.module_id)
        for field_id, amount in compute_formulas(
            fields_by_module[record.module_id], record.data, {}
        ).items():
            _write_value(db, record, UUID(field_id), amount)
    return Settled()


def backfill_field(db: Session, target: Field) -> int:
    """Store a value row for every live record of the field's module (spec 3.2, AC-3),
    in chunks with a flush each. Returns the number of rows written; a repaired or
    non-formula target writes none."""

    fields = _calculated_fields(db, target.module_id)
    key = str(target.id)
    written = 0
    cursor: UUID | None = None
    while True:
        statement = select(Record).where(
            Record.module_id == target.module_id, Record.is_deleted.is_(False)
        )
        if cursor is not None:
            statement = statement.where(Record.id > cursor)
        records = list(
            db.scalars(statement.order_by(Record.id).limit(BACKFILL_CHUNK)).all()
        )
        if not records:
            return written
        cursor = records[-1].id
        for record in records:
            values = compute_formulas(fields, record.data, {})
            if key not in values:
                return written  # the target is repaired or not a live formula
            for field_id, amount in values.items():
                _write_value(db, record, UUID(field_id), amount)
                written += 1
        db.flush()


def _calculated_fields(db: Session, module_id: UUID) -> list[Field]:
    """The module's live calculated fields, the input of every recompute."""

    return list(
        db.scalars(
            select(Field).where(
                Field.module_id == module_id,
                Field.is_deleted.is_(False),
                Field.type == FieldType.CALCULATED,
            )
        ).all()
    )


def _write_value(db: Session, record: Record, field_id: UUID, amount: Decimal | None) -> None:
    """One value row, per-row ORM: update the row when it exists, add it when not
    (the audit listener refuses bulk writes; the table is unaudited, D6a)."""

    stored = _stored_decimal(amount)
    row = db.get(CalculatedValue, (record.org_id, record.id, field_id))
    if row is None:
        db.add(
            CalculatedValue(
                org_id=record.org_id, record_id=record.id, field_id=field_id, value=stored
            )
        )
    else:
        row.value = stored


_STORED_DECIMAL_QUANTUM = Decimal("0.000000000000000001")


def _stored_decimal(amount: Decimal | None) -> dict[str, Any] | None:
    """The JSON shape a record stores for a decimal: the canonical string the value
    column holds for a decimal result (``fields.validation``), or null for no value."""

    if amount is None or not amount.is_finite():
        return None
    try:
        with localcontext() as context:
            context.prec = 80
            quantized = amount.quantize(_STORED_DECIMAL_QUANTUM, rounding=ROUND_HALF_UP)
            rendered = format(quantized, "f")
        canonical = _canonical_decimal(rendered, "value")
    except (ValueError, ArithmeticError):
        # The record's decimal shape holds at most 38 integer digits and 18 fractional
        # digits; a result outside it stores no value rather than failing save.
        return None
    return cast("dict[str, Any] | None", canonical)
