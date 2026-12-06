"""Action applier for planned automation effects (spec 4.1, 4.2, 4.6)."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.orm import Session

from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.automations.plan import ActionPlan, PlannedAction
from app.systems.sandbox.fields.models import Field
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.assignment_notifications import notify_record_assignments
from app.systems.sandbox.records.display import record_title
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.relationships.edges import stage_edge
from app.systems.sandbox.relationships.errors import RelationshipConflict


@dataclass(slots=True)
class AppliedPlan:
    summary: list[dict[str, Any]] = field(default_factory=list)
    applied_count: int = 0
    source_previous: dict[str, Any] | None = None
    created_records: list[tuple[Record, tuple[Field, ...]]] = field(default_factory=list)


def _apply_set_field(
    item: PlannedAction,
    *,
    record: Record,
    applied: AppliedPlan,
) -> dict[str, Any]:
    change = item.field_change
    assert change is not None
    if applied.source_previous is None:
        applied.source_previous = dict(record.data)
    record.data = {**record.data, str(change.field_id): change.new_value}
    applied.applied_count += 1
    return {
        "index": item.index,
        "kind": item.kind,
        "outcome": item.outcome,
        "detail": dict(item.detail),
    }


def _apply_create_record(
    db: Session,
    item: PlannedAction,
    *,
    rule: Automation,
    record: Record,
    source_module: Module,
    applied: AppliedPlan,
) -> dict[str, Any]:
    spec = item.record_create
    assert spec is not None
    link_field = next((f for f in spec.target_fields if f.id == spec.link_field_id), None)
    if link_field is None or link_field.is_deleted:
        raise RelationshipConflict("Link field is unavailable")

    new_record = Record(org_id=rule.org_id, module_id=spec.module_id, data=dict(spec.data))
    db.add(new_record)
    db.flush()
    try:
        stage_edge(db, link_field, source=new_record, target=record)
    except RelationshipConflict as error:
        if str(error.detail) == "Target already has a relationship source":
            title = record_title(db, record, source_module)
            raise RelationshipConflict(
                f"{title} already has a linked {spec.target_module_name}"
            ) from error
        raise

    notify_record_assignments(db, new_record, previous=None, fields=spec.target_fields)
    applied.created_records.append((new_record, spec.target_fields))
    applied.applied_count += 1
    detail = dict(item.detail)
    detail["record_id"] = str(new_record.id)
    return {
        "index": item.index,
        "kind": item.kind,
        "outcome": item.outcome,
        "detail": detail,
    }


def apply_plan(
    db: Session,
    plan: ActionPlan,
    *,
    rule: Automation,
    record: Record,
    source_module: Module,
    source_fields: Sequence[Field],
) -> AppliedPlan:
    """Apply a validated read-only ``ActionPlan`` inside the caller's savepoint."""

    del source_fields  # reserved for callers / E-U4 extensions
    applied = AppliedPlan()
    for item in plan.actions:
        if item.outcome != "applied":
            applied.summary.append(
                {
                    "index": item.index,
                    "kind": item.kind,
                    "outcome": item.outcome,
                    "detail": dict(item.detail),
                }
            )
            continue
        if item.kind == "set_field" and item.field_change is not None:
            applied.summary.append(_apply_set_field(item, record=record, applied=applied))
        elif item.kind == "create_record" and item.record_create is not None:
            applied.summary.append(
                _apply_create_record(
                    db,
                    item,
                    rule=rule,
                    record=record,
                    source_module=source_module,
                    applied=applied,
                )
            )
        else:
            applied.summary.append(
                {
                    "index": item.index,
                    "kind": item.kind,
                    "outcome": "skipped",
                    "detail": {"message": "not implemented here"},
                }
            )
    return applied
