"""Transactional event enqueueing for record automations."""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.systems.manage.audit.context import get_audit_context
from app.systems.manage.licensing.editions import Feature
from app.systems.manage.licensing.limits import has_feature
from app.systems.sandbox.record_events.models import (
    EVENT_ACTION_BUDGET,
    MAX_AUTOMATION_DEPTH,
    RecordEvent,
    RecordEventState,
)
from app.systems.sandbox.records.models import Record


def enqueue_record_event(
    db: Session, record: Record, *, previous: dict[str, object] | None
) -> RecordEvent | None:
    """Attach an event to the caller's record transaction only when data changed."""

    if not has_feature(db, Feature.AUTOMATIONS):  # Desk runs no automation (ED-7)
        return None
    current = dict(record.data)
    if previous is None:
        kind = "record-created"
        changed = sorted(current)
        before: dict[str, object] = {}
    else:
        changed = sorted(
            key for key in set(previous) | set(current) if previous.get(key) != current.get(key)
        )
        if not changed:
            return None
        kind = "field-changed"
        before = dict(previous)
    actor_id = (
        get_audit_context(db).performed_by
        if isinstance(getattr(db, "info", None), dict)
        else None
    )
    event = RecordEvent(
        org_id=record.org_id,
        record_id=record.id,
        module_id=record.module_id,
        event_kind=kind,
        changed_field_ids=changed,
        values=current,
        previous_values=before,
        performed_by=actor_id,
        depth=0,
        action_budget=EVENT_ACTION_BUDGET,
        state=RecordEventState.PENDING,
        next_attempt_at=utc_now(),
    )
    db.add(event)
    return event


def enqueue_child_field_event(
    db: Session,
    *,
    record: Record,
    previous: dict[str, object],
    parent: RecordEvent,
    action_budget: int,
) -> RecordEvent | None:
    """Queue one next-depth change event when a rule actually changed a record."""

    current = dict(record.data)
    changed = sorted(
        key for key in set(previous) | set(current) if previous.get(key) != current.get(key)
    )
    if not changed or parent.depth >= MAX_AUTOMATION_DEPTH or action_budget <= 0:
        return None
    child = RecordEvent(
        org_id=record.org_id,
        record_id=record.id,
        module_id=record.module_id,
        event_kind="field-changed",
        changed_field_ids=changed,
        values=current,
        previous_values=dict(previous),
        performed_by=None,
        root_event_id=parent.root_event_id or parent.id,
        depth=parent.depth + 1,
        action_budget=action_budget,
        state=RecordEventState.PENDING,
        next_attempt_at=utc_now(),
    )
    db.add(child)
    return child


def enqueue_child_created_event(
    db: Session,
    *,
    record: Record,
    parent: RecordEvent,
    action_budget: int,
) -> RecordEvent | None:
    """Queue one next-depth creation event when an automation creates a record."""

    if parent.depth >= MAX_AUTOMATION_DEPTH or action_budget <= 0:
        return None
    current = dict(record.data)
    child = RecordEvent(
        org_id=record.org_id,
        record_id=record.id,
        module_id=record.module_id,
        event_kind="record-created",
        changed_field_ids=sorted(current),
        values=current,
        previous_values={},
        performed_by=None,
        root_event_id=parent.root_event_id or parent.id,
        depth=parent.depth + 1,
        action_budget=action_budget,
        state=RecordEventState.PENDING,
        next_attempt_at=utc_now(),
    )
    db.add(child)
    return child
