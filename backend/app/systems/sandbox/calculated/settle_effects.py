"""Dependent effects, backfill, value storage, and request-level field cache helpers."""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation, localcontext
from math import isfinite
from typing import TYPE_CHECKING, Any, cast
from uuid import UUID

from sqlalchemy import and_, exists, or_, select
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.database.organization_scope import session_organization
from app.systems.manage.audit.context import get_audit_context
from app.systems.manage.audit.listeners import REALTIME_INVALIDATION_KEY
from app.systems.manage.licensing.editions import Feature
from app.systems.platform.events.models import event_for_entity
from app.systems.sandbox.calculated import rollups
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import _canonical_decimal
from app.systems.sandbox.record_events.models import (
    EVENT_ACTION_BUDGET,
    MAX_AUTOMATION_DEPTH,
    RecordEvent,
    RecordEventState,
)
from app.systems.sandbox.records.models import Record

if TYPE_CHECKING:
    from app.systems.sandbox.calculated.settle import RecordChange, SettleCause

BACKFILL_CHUNK = 500
_STORED_DECIMAL_QUANTUM = Decimal("0.000000000000000001")


def operand_decimal(value: Any) -> Decimal | None:
    """The decimal one stored record value gives a formula, or ``None``."""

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


def stored_decimal(amount: Decimal | None) -> dict[str, Any] | None:
    """The JSON shape a record stores for a decimal, or null for no value."""

    if amount is None or not amount.is_finite():
        return None
    try:
        with localcontext() as context:
            context.prec = 80
            quantized = amount.quantize(_STORED_DECIMAL_QUANTUM, rounding=ROUND_HALF_UP)
            rendered = format(quantized, "f")
        canonical = _canonical_decimal(rendered, "value")
    except (ValueError, ArithmeticError):
        return None
    return cast("dict[str, Any] | None", canonical)


def write_value(db: Session, record: Record, field_id: UUID, amount: Decimal | None) -> None:
    write_raw_value(db, record, field_id, stored_decimal(amount))


def write_raw_value(db: Session, record: Record, field_id: UUID, stored: Any) -> None:
    """One value row, per-row ORM (the audit listener refuses bulk writes; D6a)."""

    row = db.get(CalculatedValue, (record.org_id, record.id, field_id))
    if row is None:
        db.add(
            CalculatedValue(
                org_id=record.org_id, record_id=record.id, field_id=field_id, value=stored
            )
        )
    else:
        row.value = stored


def resolve_target_records(
    db: Session, target_ids: set[UUID], already_locked: set[UUID]
) -> list[Record]:
    """Lock unlocked live records in sorted order, keeping already-locked live ones."""

    if not target_ids:
        return []
    to_lock = target_ids - already_locked
    locked = rollups.lock_records_sorted(db, to_lock) if to_lock else []
    by_id = {rec.id: rec for rec in locked}
    for rid in sorted(target_ids & already_locked):
        existing = db.get(Record, rid)
        if existing is not None and not existing.is_deleted:
            by_id[rid] = existing
    return [by_id[rid] for rid in sorted(by_id)]


def merge_into_record_event(
    event: RecordEvent,
    changed_ids: Sequence[str],
    new_vals: Mapping[str, Any],
    old_vals: Mapping[str, Any],
) -> None:
    """Fold same-record calculated changes into the record's own event (spec 4.4)."""

    event.changed_field_ids = sorted(set(event.changed_field_ids) | set(changed_ids))
    merged_values = dict(event.values)
    merged_prev = dict(event.previous_values)
    for fid in changed_ids:
        merged_values[fid] = new_vals.get(fid)
        if fid in old_vals and old_vals[fid] is not None:
            merged_prev[fid] = old_vals[fid]
    event.values = merged_values
    event.previous_values = merged_prev


def emit_dependent_effects(
    db: Session,
    changes: Sequence[RecordChange],
    cause: SettleCause,
    own_link_changed: list[tuple[Record, list[str], dict[str, Any], dict[str, Any]]],
    changed_dependents: list[tuple[Record, list[str], dict[str, Any], dict[str, Any]]],
) -> None:
    """Append SSE invalidations and D6b ``field-changed`` events for dependent records."""

    info = getattr(db, "info", None)
    for rec, _changed_ids, _new_vals, _old_vals in (*own_link_changed, *changed_dependents):
        if isinstance(info, dict):
            invalidation = event_for_entity(
                "records", entity_id=rec.id, module_id=rec.module_id, org_id=rec.org_id
            )
            if invalidation is not None:
                info.setdefault(REALTIME_INVALIDATION_KEY, []).append(invalidation)

    if not own_link_changed and not changed_dependents:
        return
    if not rollups.has_feature(db, Feature.AUTOMATIONS):
        return

    ref_event = next((c.event for c in changes if c.event is not None), None)
    if ref_event is not None:
        root_id: UUID | None = ref_event.root_event_id or ref_event.id
        depth = ref_event.depth + 1
        budget = ref_event.action_budget
    elif cause.root_id is not None:
        root_id = cause.root_id
        depth = cause.depth + 1
        budget = cause.budget
    else:
        root_id = None
        depth = 0
        budget = EVENT_ACTION_BUDGET

    actor_id = get_audit_context(db).performed_by if isinstance(info, dict) else None

    # Link writes enqueue root events for own source lookup changes too (Q3).
    for rec, changed_ids, new_vals, old_vals in own_link_changed:
        db.add(
            RecordEvent(
                org_id=rec.org_id,
                record_id=rec.id,
                module_id=rec.module_id,
                event_kind="field-changed",
                changed_field_ids=sorted(changed_ids),
                values={**rec.data, **new_vals},
                previous_values={**rec.data, **old_vals},
                performed_by=actor_id,
                root_event_id=None,
                depth=0,
                action_budget=EVENT_ACTION_BUDGET,
                state=RecordEventState.PENDING,
                next_attempt_at=utc_now(),
            )
        )

    if not changed_dependents or depth > MAX_AUTOMATION_DEPTH or budget <= 0:
        return
    if root_id is not None and ref_event is not None:
        db.flush()
    for rec, changed_ids, new_vals, old_vals in changed_dependents:
        db.add(
            RecordEvent(
                org_id=rec.org_id,
                record_id=rec.id,
                module_id=rec.module_id,
                event_kind="field-changed",
                changed_field_ids=sorted(changed_ids),
                values={**rec.data, **new_vals},
                previous_values={**rec.data, **old_vals},
                performed_by=actor_id,
                root_event_id=root_id,
                depth=depth,
                action_budget=budget,
                state=RecordEventState.PENDING,
                next_attempt_at=utc_now(),
            )
        )


def module_fields_with_calculated_cache(db: Session, module_id: UUID) -> list[Field]:
    """Load one module's fields plus the org's active calculated fields in one query."""

    org_id = session_organization(db)
    if org_id is None or not issubclass(type(db), Session):
        return list(db.scalars(select(Field).where(Field.module_id == module_id)).all())
    from app.systems.sandbox.guards.evaluate import remember_org_has_guards
    from app.systems.sandbox.guards.models import ModuleGuard, enforced_guard_clause

    has_guards_col = exists(
        select(1).where(
            ModuleGuard.org_id == org_id,
            ModuleGuard.is_deleted.is_(False),
            enforced_guard_clause(),
        )
    ).label("has_guards")
    result_rows = list(
        db.execute(
            select(Field, has_guards_col).where(
                or_(
                    Field.module_id == module_id,
                    and_(
                        Field.org_id == org_id,
                        Field.type == FieldType.CALCULATED,
                        Field.is_deleted.is_(False),
                    ),
                )
            )
        ).all()
    )
    rows = [row[0] for row in result_rows]
    if result_rows:
        remember_org_has_guards(db, org_id, bool(result_rows[0][1]))
    calc_fields = [f for f in rows if f.type == FieldType.CALCULATED and not f.is_deleted]
    rollups.remember_org_calculated_fields(db, org_id, calc_fields)
    return [f for f in rows if f.module_id == module_id]


def prelock_batch_parents(
    db: Session,
    org_id: UUID,
    item_record_ids: Iterable[UUID],
) -> set[UUID]:
    """Pre-lock parent/source records sorted before a batch loop; 0 queries without rollups."""

    from app.systems.sandbox.calculated import settle

    ids = set(item_record_ids)
    if not ids:
        return set()
    all_calc = rollups.org_calculated_fields(db, org_id)
    if not rollups.has_rollup_or_lookup(all_calc):
        return set()
    _lookups, _rollups, in_links, out_links, _m = settle._collect_path_specs(all_calc)
    target_ids = (
        rollups.discover_parent_ids(db, org_id, ids, in_links)
        | rollups.discover_out_source_ids(db, org_id, ids, out_links)
    ) - ids
    if not target_ids:
        return set()
    locked = rollups.lock_records_sorted(db, target_ids)
    return {rec.id for rec in locked}


def _calculated_fields(db: Session, module_id: UUID) -> list[Field]:
    """The module's live calculated fields, the input of backfill."""

    return list(
        db.scalars(
            select(Field).where(
                Field.module_id == module_id,
                Field.is_deleted.is_(False),
                Field.type == FieldType.CALCULATED,
            )
        ).all()
    )


def backfill_field(db: Session, target: Field) -> int:
    """Store a value row for every live record of the field's module (spec 3.2, AC-3)."""

    from app.systems.sandbox.calculated import clock, formulas, settle

    if target.config.get("repair") is not None:
        return 0
    fields = _calculated_fields(db, target.module_id)
    key = str(target.id)
    if not any(str(f.id) == key and f.config.get("repair") is None for f in fields):
        return 0
    has_time = bool(formulas.time_based_ids(fields))
    today = clock.organization_today(db) if has_time else None
    zone = (
        clock.organization_zone(db)
        if has_time or formulas.has_days_call(fields)
        else None
    )
    lookups_by_mod, rollups_by_mod, _in, _out, _m = settle._collect_path_specs(fields)
    need_links = bool(lookups_by_mod or rollups_by_mod)
    fields_by_id: dict[UUID, Field] = {f.id: f for f in fields}
    if need_links:
        source_ids = {
            UUID(path.field)
            for pairs in lookups_by_mod.values()
            for _f, path in pairs
            if path.field is not None
        } | {
            UUID(path.field)
            for triples in rollups_by_mod.values()
            for _f, path, _fn in triples
            if path.field is not None
        }
        missing = source_ids - fields_by_id.keys()
        if missing:
            for item in db.scalars(select(Field).where(Field.id.in_(sorted(missing)))).all():
                fields_by_id[item.id] = item
    rollup_queries = [(path, fn) for _f, path, fn in rollups_by_mod.get(target.module_id, ())]

    written = 0
    cursor: UUID | None = None
    while True:
        statement = select(Record).where(
            Record.module_id == target.module_id, Record.is_deleted.is_(False)
        )
        if cursor is not None:
            statement = statement.where(Record.id > cursor)
        records = list(db.scalars(statement.order_by(Record.id).limit(BACKFILL_CHUNK)).all())
        if not records:
            return written
        cursor = records[-1].id
        if not need_links:
            for record in records:
                values = settle.compute_formulas(fields, record.data, {}, today=today, zone=zone)
                if key not in values:
                    return written
                for field_id, amount in values.items():
                    write_value(db, record, UUID(field_id), amount)
                    written += 1
        else:
            org_id = target.org_id
            chunk_lookups = rollups.compute_lookups(
                db, org_id, records, lookups_by_mod, fields_by_id
            )
            chunk_rollups = (
                rollups.fetch_rollup_aggregates(
                    db, org_id, rollup_queries, [r.id for r in records], fields_by_id
                )
                if rollup_queries
                else {}
            )
            for record in records:
                rec_rollups = {k[1:]: v for k, v in chunk_rollups.items() if k[0] == record.id}
                computed = settle._compute_record_calculated(
                    fields,
                    record.data,
                    lookups=chunk_lookups.get(record.id, {}),
                    rollup_answers=rec_rollups,
                    today=today,
                    zone=zone,
                )
                for field_id, raw_val in computed.items():
                    write_raw_value(db, record, UUID(field_id), raw_val)
                    written += 1
        db.flush()


def calculated_field_ids(fields: Sequence[Field]) -> list[UUID]:
    return [field.id for field in fields if field.type == FieldType.CALCULATED]


def live_calculated_ids(fields: Sequence[Field]) -> list[UUID]:
    """A write response's ``calculated``: the module's non-deleted calculated fields."""

    return [
        field.id
        for field in fields
        if not field.is_deleted and field.type == FieldType.CALCULATED
    ]


def calculated_values(
    db: Session,
    org_id: UUID,
    record_ids: Sequence[UUID],
    field_ids: Sequence[UUID],
) -> dict[UUID, dict[str, Any]]:
    """One value-table query per page: ``{record_id: {field_id: value}}`` (spec 3.5)."""

    if not record_ids or not field_ids:
        return {}
    by_record: dict[UUID, dict[str, Any]] = {}
    for record_id, field_id, value in db.execute(
        select(CalculatedValue.record_id, CalculatedValue.field_id, CalculatedValue.value).where(
            CalculatedValue.org_id == org_id,
            CalculatedValue.record_id.in_(record_ids),
            CalculatedValue.field_id.in_(field_ids),
        )
    ):
        by_record.setdefault(record_id, {})[str(field_id)] = value
    return by_record
