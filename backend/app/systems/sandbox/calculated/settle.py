"""The post-write recompute seam for calculated fields (spec 4.1, steps 1 to 6).

Every record and link write path calls :func:`settle_records` in its own transaction,
after the data/edge write and before the commit (decision D6): a stored value is always
live and never typed (D7).

- Step 1: recompute formulas, lookups and same-record rollups of each live changed record.
- Step 2: discover parents through ``in``-rollups and ``old_parent_ids``.
- Step 3: lock unlocked parents sorted by ID and recompute their rollups and formulas.
- Step 4: fan out ``out``-path lookups/rollups from written target records to live sources.
- Step 5: update own events, emit D6b ``field-changed`` events, and queue SSE invalidations.
- Step 6: skip fields with ``repair`` set.
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.common.expressions.evaluate import evaluate
from app.common.expressions.grammar import (
    ExpressionError,
    Node,
    PathRef,
    parse_stored,
    references,
)
from app.systems.sandbox.calculated import rollups, settle_effects
from app.systems.sandbox.calculated.settle_effects import BACKFILL_CHUNK as BACKFILL_CHUNK
from app.systems.sandbox.calculated.settle_effects import backfill_field as backfill_field
from app.systems.sandbox.calculated.settle_effects import operand_decimal as _operand
from app.systems.sandbox.calculated.settle_effects import stored_decimal as _stored_decimal
from app.systems.sandbox.calculated.settle_effects import write_raw_value as _write_raw_value
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent
from app.systems.sandbox.records.models import Record


@dataclass(frozen=True)
class RecordChange:
    """One record a write path changed, with what the write knows about it."""

    record: Record
    previous_data: dict[str, Any] | None = None
    event: RecordTriggerEvent | None = None
    old_parent_ids: tuple[UUID, ...] = ()
    # True only for a write that makes the record; status paths judge it as a start.
    created: bool = False


@dataclass(frozen=True)
class SettleCause:
    """The write that caused the recompute (spec 4.4)."""

    root_id: UUID | None
    depth: int
    budget: int


@dataclass(frozen=True)
class Settled:
    """What the seam did; guard warnings ride along from S3."""

    warnings: list[dict[str, Any]] = field(default_factory=list)


def record_cause() -> SettleCause:
    """The cause of a record's own write: depth 0, budget 100 (spec 4.4, Q3)."""

    return SettleCause(root_id=None, depth=0, budget=100)


def compute_formulas(
    fields: Sequence[Field], data: Mapping[str, Any], calculated: Mapping[str, Any]
) -> dict[str, Decimal | None]:
    """Every live formula of one record, in dependency order (pure)."""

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

    for key in order:
        try:
            result[key.removeprefix("f:")] = evaluate(parsed[key], operand, no_rollup)
        except (ValueError, ArithmeticError):
            pass
    return result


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


def _compute_record_calculated(
    fields: Sequence[Field],
    data: Mapping[str, Any],
    *,
    lookups: Mapping[str, Any],
    rollup_answers: Mapping[tuple[str, str, str | None, str], Decimal | None],
) -> dict[str, Any]:
    """Compute every live calculated field (lookup, formula, rollup) of one record."""

    stored_values: dict[str, Any] = {}
    numeric_computed: dict[str, Decimal | None] = {}
    parsed: dict[str, Node] = {}
    fields_by_key: dict[str, Field] = {}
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
            key = f"f:{fid}"
            parsed[key] = parse_stored(expression).node
            fields_by_key[key] = item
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

    for key in order:
        fid = key.removeprefix("f:")
        try:
            amount = evaluate(parsed[key], operand, rollup_fn)
        except (ValueError, ArithmeticError):
            amount = None
        numeric_computed[fid] = amount
        stored_values[fid] = _stored_decimal(amount)
    return stored_values


def _collect_path_specs(
    calc_fields: Sequence[Field],
) -> tuple[
    dict[UUID, list[tuple[Field, PathRef]]],
    dict[UUID, list[tuple[Field, PathRef, str]]],
    set[UUID],
    set[UUID],
    dict[UUID, set[UUID]],
]:
    """Index live lookup and rollup paths across ``calc_fields``."""

    lookups_by_module: dict[UUID, list[tuple[Field, PathRef]]] = {}
    rollups_by_module: dict[UUID, list[tuple[Field, PathRef, str]]] = {}
    in_links: set[UUID] = set()
    out_links: set[UUID] = set()
    source_field_ids: set[UUID] = set()
    fields_using_out_links: dict[UUID, set[UUID]] = {}
    for item in calc_fields:
        if (
            item.is_deleted
            or item.type != FieldType.CALCULATED
            or item.config.get("repair") is not None
        ):
            continue
        kind = item.config.get("kind")
        expr = item.config.get("expression")
        if kind not in {"lookup", "rollup"} or not isinstance(expr, str):
            continue
        try:
            node = parse_stored(expr).node
        except ExpressionError:
            continue
        for path, fn in rollups.parse_path_refs(node):
            link_uuid = UUID(path.link)
            if path.field is not None:
                source_field_ids.add(UUID(path.field))
            if kind == "lookup" and fn is None and path.direction == "out":
                lookups_by_module.setdefault(item.module_id, []).append((item, path))
                out_links.add(link_uuid)
                fields_using_out_links.setdefault(link_uuid, set()).add(item.module_id)
            elif fn is not None:
                rollups_by_module.setdefault(item.module_id, []).append((item, path, fn))
                if path.direction == "in":
                    in_links.add(link_uuid)
                else:
                    out_links.add(link_uuid)
                    fields_using_out_links.setdefault(link_uuid, set()).add(item.module_id)
    return lookups_by_module, rollups_by_module, in_links, out_links, fields_using_out_links


def settle_records(
    db: Session,
    changes: Sequence[RecordChange],
    *,
    cause: SettleCause,
    loaded_fields: Sequence[Field] = (),
    locked_record_ids: Iterable[UUID] = (),
    calculated_fields: Sequence[Field] | None = None,
) -> Settled:
    """Recompute calculated values and dependent rollups/lookups in the caller's transaction."""

    if not changes:
        return Settled()
    org_id = changes[0].record.org_id
    fields_by_module: dict[UUID, list[Field]] = {}
    for loaded in loaded_fields[:1]:
        fields_by_module[loaded.module_id] = [
            f for f in loaded_fields if f.type == FieldType.CALCULATED and not f.is_deleted
        ]

    if calculated_fields is not None:
        all_calc = [
            f
            for f in calculated_fields
            if f.type == FieldType.CALCULATED and not f.is_deleted
        ]
    else:
        all_calc = rollups.org_calculated_fields(db, org_id)

    for item in all_calc:
        fields_by_module.setdefault(item.module_id, [])
        if item not in fields_by_module[item.module_id]:
            fields_by_module[item.module_id].append(item)

    if not rollups.has_rollup_or_lookup(all_calc):
        computed_by_record = _settle_formulas_only(db, changes, fields_by_module)
        from app.systems.sandbox.guards.evaluate import evaluate_settle_step

        return Settled(
            warnings=evaluate_settle_step(
                db, org_id, changes, computed_by_record, (), loaded_fields
            )
        )

    return _settle_with_links(
        db,
        org_id,
        changes,
        cause=cause,
        all_calc=all_calc,
        fields_by_module=fields_by_module,
        locked_record_ids=set(locked_record_ids),
        loaded_fields=loaded_fields,
    )


def _settle_formulas_only(
    db: Session,
    changes: Sequence[RecordChange],
    fields_by_module: Mapping[UUID, list[Field]],
) -> dict[UUID, dict[str, Any]]:
    """Fast path when the organization has no live rollups or lookups (0 extra queries)."""

    computed_by_record: dict[UUID, dict[str, Any]] = {}
    for change in changes:
        record = change.record
        if record.is_deleted:
            continue
        mod_fields = fields_by_module.get(record.module_id, [])
        if not mod_fields:
            continue
        old_vals: dict[str, Any] = {}
        if change.event is not None and change.previous_data is not None:
            old_vals = {
                str(fid): val
                for (_rid, fid), val in rollups.fetch_existing_values(
                    db, record.org_id, [record.id], [f.id for f in mod_fields]
                ).items()
            }
        computed = compute_formulas(mod_fields, record.data, {})
        changed_ids: list[str] = []
        new_vals: dict[str, Any] = {}
        for field_id, amount in computed.items():
            stored = _stored_decimal(amount)
            _write_raw_value(db, record, UUID(field_id), stored)
            new_vals[field_id] = stored
            if change.event is not None and old_vals.get(field_id) != stored:
                changed_ids.append(field_id)
        computed_by_record[record.id] = new_vals
        if change.event is not None and changed_ids:
            settle_effects.merge_into_record_event(change.event, changed_ids, new_vals, old_vals)
    return computed_by_record


def _settle_with_links(
    db: Session,
    org_id: UUID,
    changes: Sequence[RecordChange],
    *,
    cause: SettleCause,
    all_calc: list[Field],
    fields_by_module: dict[UUID, list[Field]],
    locked_record_ids: set[UUID],
    loaded_fields: Sequence[Field] = (),
) -> Settled:
    lookups_by_mod, rollups_by_mod, in_links, out_links, _out_mod_map = _collect_path_specs(
        all_calc
    )
    source_field_ids = {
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
    source_modules_needed = {f.module_id for f in all_calc if f.id in source_field_ids}
    # Load primitive source fields + any modules needed for lookups/rollups.
    needed_modules = (
        {c.record.module_id for c in changes}
        | set(lookups_by_mod)
        | set(rollups_by_mod)
        | source_modules_needed
    )
    mod_map = rollups.module_fields_map(db, needed_modules) if source_field_ids else {}
    fields_by_id: dict[UUID, Field] = {f.id: f for f in all_calc}
    for flist in mod_map.values():
        for f in flist:
            fields_by_id.setdefault(f.id, f)
    # Any remaining source field (e.g. a primitive on another module)
    missing_sources = source_field_ids - fields_by_id.keys()
    if missing_sources:
        for f in db.scalars(select(Field).where(Field.id.in_(sorted(missing_sources)))).all():
            fields_by_id[f.id] = f

    # Step 1: live changed records themselves
    live_changes = [c for c in changes if not c.record.is_deleted]
    own_records = [c.record for c in live_changes]
    own_calc_field_ids = [
        f.id for r in own_records for f in fields_by_module.get(r.module_id, [])
    ]
    own_old = (
        rollups.fetch_existing_values(db, org_id, [r.id for r in own_records], own_calc_field_ids)
        if own_records and own_calc_field_ids
        else {}
    )
    own_lookups = rollups.compute_lookups(db, org_id, own_records, lookups_by_mod, fields_by_id)
    own_rollup_queries = [
        (path, fn)
        for r in own_records
        for _f, path, fn in rollups_by_mod.get(r.module_id, ())
    ]
    own_rollups = (
        rollups.fetch_rollup_aggregates(
            db, org_id, own_rollup_queries, [r.id for r in own_records], fields_by_id
        )
        if own_rollup_queries
        else {}
    )
    own_link_changed: list[tuple[Record, list[str], dict[str, Any], dict[str, Any]]] = []
    computed_by_record: dict[UUID, dict[str, Any]] = {}
    for change in live_changes:
        rec = change.record
        mod_calc = fields_by_module.get(rec.module_id, [])
        if not mod_calc:
            continue
        rec_rollups = {
            k[1:]: v for k, v in own_rollups.items() if k[0] == rec.id
        }
        computed = _compute_record_calculated(
            mod_calc,
            rec.data,
            lookups=own_lookups.get(rec.id, {}),
            rollup_answers=rec_rollups,
        )
        computed_by_record[rec.id] = computed
        old_map = {str(f.id): own_old.get((rec.id, f.id)) for f in mod_calc}
        changed_ids = [fid for fid, val in computed.items() if old_map.get(fid) != val]
        for fid, val in computed.items():
            _write_raw_value(db, rec, UUID(fid), val)
        if change.event is not None and changed_ids:
            settle_effects.merge_into_record_event(change.event, changed_ids, computed, old_map)
        elif change.event is None and changed_ids and rec.id in locked_record_ids:
            own_link_changed.append((rec, changed_ids, computed, old_map))

    # Step 2 & 3: parents discovery, sorted lock, aggregate recompute
    child_ids = {c.record.id for c in changes}
    explicit_old_parents = {
        pid for c in changes for pid in c.old_parent_ids if pid not in child_ids
    }
    discovered_parents = rollups.discover_parent_ids(db, org_id, child_ids, in_links)
    parent_ids = (discovered_parents | explicit_old_parents) - child_ids
    parents = settle_effects.resolve_target_records(db, parent_ids, locked_record_ids)

    # Step 4: lookup / out-path fan-out (target -> live source records)
    out_source_ids = rollups.discover_out_source_ids(db, org_id, child_ids, out_links)
    out_source_ids -= child_ids | parent_ids
    out_sources = settle_effects.resolve_target_records(db, out_source_ids, locked_record_ids)

    dependents = parents + out_sources
    changed_dependents: list[tuple[Record, list[str], dict[str, Any], dict[str, Any]]] = []
    if dependents:
        dep_field_ids = [f.id for r in dependents for f in fields_by_module.get(r.module_id, [])]
        dep_old = rollups.fetch_existing_values(
            db, org_id, [r.id for r in dependents], dep_field_ids
        )
        dep_lookups = rollups.compute_lookups(db, org_id, dependents, lookups_by_mod, fields_by_id)
        dep_rollup_queries = [
            (path, fn)
            for r in dependents
            for _f, path, fn in rollups_by_mod.get(r.module_id, ())
        ]
        dep_rollups = (
            rollups.fetch_rollup_aggregates(
                db, org_id, dep_rollup_queries, [r.id for r in dependents], fields_by_id
            )
            if dep_rollup_queries
            else {}
        )
        for rec in dependents:
            mod_calc = fields_by_module.get(rec.module_id, [])
            if not mod_calc:
                continue
            rec_rollups = {k[1:]: v for k, v in dep_rollups.items() if k[0] == rec.id}
            computed = _compute_record_calculated(
                mod_calc,
                rec.data,
                lookups=dep_lookups.get(rec.id, {}),
                rollup_answers=rec_rollups,
            )
            old_map = {str(f.id): dep_old.get((rec.id, f.id)) for f in mod_calc}
            changed_ids = [fid for fid, val in computed.items() if old_map.get(fid) != val]
            for fid, val in computed.items():
                _write_raw_value(db, rec, UUID(fid), val)
            if changed_ids:
                changed_dependents.append((rec, changed_ids, computed, old_map))

    # Step 5: D6b events & SSE invalidations
    settle_effects.emit_dependent_effects(db, changes, cause, own_link_changed, changed_dependents)
    # Step 7: synchronous guards (spec 5)
    from app.systems.sandbox.guards.evaluate import evaluate_settle_step

    return Settled(
        warnings=evaluate_settle_step(
            db, org_id, changes, computed_by_record, changed_dependents, loaded_fields
        )
    )
