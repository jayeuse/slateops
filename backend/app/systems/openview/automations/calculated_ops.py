"""Validation warnings, dependents lookup, and preview evaluation for calculated fields."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.expressions.grammar import ExpressionError, Node, parse_stored, references
from app.systems.access.policy.readers import module_reader_ids
from app.systems.openview.automations.schemas import (
    CalculatedFieldPreview,
    CalculatedFieldWarning,
)
from app.systems.sandbox.calculated import clock, formulas, rollups, settle
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record


def d9_warnings(
    db: Session,
    module_id: UUID,
    node: Node,
    *,
    links: Sequence[Field],
    modules: Mapping[UUID, Module],
) -> list[CalculatedFieldWarning]:
    """Return ``readers_cannot_read_source`` warnings for linked modules (D9, AC-8)."""

    link_refs = rollups.parse_path_refs(node)
    if not link_refs:
        return []
    links_by_id = {str(link.id): link for link in links}
    linked_mod_ids: list[UUID] = []
    seen: set[UUID] = set()
    for path, _fn in link_refs:
        link = links_by_id.get(path.link)
        if link is None:
            continue
        other = link.relationship_target_module_id if path.direction == "out" else link.module_id
        if other is not None and other not in seen:
            seen.add(other)
            linked_mod_ids.append(other)
    if not linked_mod_ids:
        return []
    this_readers = module_reader_ids(db, module_id)
    warnings: list[CalculatedFieldWarning] = []
    for linked_id in linked_mod_ids:
        linked_mod = modules.get(linked_id)
        if linked_mod is None:
            continue
        if not module_reader_ids(db, linked_id).issuperset(this_readers):
            warnings.append(
                CalculatedFieldWarning(
                    code="readers_cannot_read_source",
                    module_id=linked_id,
                    module_name=linked_mod.module_name,
                )
            )
    return warnings


def dependents(fields: Sequence[Field], target: Field) -> list[dict[str, Any]]:
    """Live calculated fields whose stored expression reads ``target`` (spec 3.2, 6)."""

    key = f"f:{target.id}"
    target_str = str(target.id)
    found: list[dict[str, Any]] = []
    for item in fields:
        if item.id == target.id or item.type != FieldType.CALCULATED or item.is_deleted:
            continue
        expression = item.config.get("expression")
        if not isinstance(expression, str):
            continue
        try:
            node = parse_stored(expression).node
        except ExpressionError:
            continue
        reads_field = key in references(node)
        reads_path = any(
            path.link == target_str or path.field == target_str
            for path, _fn in rollups.parse_path_refs(node)
        )
        if reads_field or reads_path:
            found.append({"kind": "calculated_field", "id": str(item.id), "name": item.name})
    return found


def preview_value(
    db: Session,
    module_id: UUID,
    fields: list[Field],
    config: dict[str, Any],
    name: str,
    *,
    linked_fields: Sequence[Field] = (),
) -> CalculatedFieldPreview | None:
    """The first live record's value for the candidate expression, or ``None``."""

    record = db.scalar(
        select(Record)
        .where(Record.module_id == module_id, Record.is_deleted.is_(False))
        .order_by(Record.created_at, Record.id)
        .limit(1)
    )
    if record is None:
        return None
    candidate = Field(
        id=uuid7(),
        org_id=record.org_id,
        module_id=module_id,
        name=name,
        type=FieldType.CALCULATED,
        required=False,
        position=0,
        config=config,
    )
    live = [item for item in fields if item.type == FieldType.CALCULATED]
    all_fields = [*live, candidate]
    has_time = bool(formulas.time_based_ids(all_fields))
    today = clock.organization_today(db) if has_time else None
    zone = (
        clock.organization_zone(db)
        if has_time or formulas.has_days_call(all_fields)
        else None
    )
    kind = config.get("kind")
    if kind == "formula" and not any(
        item.config.get("kind") in {"rollup", "lookup"} for item in live
    ):
        values = settle.compute_formulas(all_fields, record.data, {}, today=today, zone=zone)
        return CalculatedFieldPreview(record_id=record.id, value=values.get(str(candidate.id)))
    fields_by_id = {item.id: item for item in (*fields, *linked_fields, candidate)}
    lookups_by_mod, rollups_by_mod, _i, _o, _m = settle._collect_path_specs(all_fields)
    rec_lookups = rollups.compute_lookups(
        db, record.org_id, [record], lookups_by_mod, fields_by_id
    )
    rollup_queries = [(p, fn) for _f, p, fn in rollups_by_mod.get(module_id, ())]
    rec_rollups = (
        rollups.fetch_rollup_aggregates(
            db, record.org_id, rollup_queries, [record.id], fields_by_id
        )
        if rollup_queries
        else {}
    )
    computed = settle._compute_record_calculated(
        all_fields,
        record.data,
        lookups=rec_lookups.get(record.id, {}),
        rollup_answers={k[1:]: v for k, v in rec_rollups.items() if k[0] == record.id},
        today=today,
        zone=zone,
    )
    return CalculatedFieldPreview(record_id=record.id, value=computed.get(str(candidate.id)))
