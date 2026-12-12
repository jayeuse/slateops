"""Automation-only record event execution."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.sandbox.automations.engine import lock_event_modules, run_automations
from app.systems.sandbox.fields.models import Field
from app.systems.sandbox.record_triggers.execution import (
    ClaimedTriggerEvent,
    locked_claim,
)
from app.systems.sandbox.record_triggers.models import (
    RecordTriggerEvent,
    TriggerEventState,
)
from app.systems.sandbox.records.models import Record


def execute_claim(db: Session, claim: ClaimedTriggerEvent) -> bool:
    """Execute one claimed event as the workspace, running automations only.

    In-flight trigger schedules drain through the same path: ``run_automations``
    skips them, so the event succeeds with no runs.
    """

    event = locked_claim(db, claim)
    if event is None:
        return False
    root = _locked_root(db, event)
    lock_event_modules(db, event)
    fields = _lock_module_fields(db, event.module_id)
    record = _locked_record(db, event)
    run_automations(db, event, root, fields, record=record)
    event.state = TriggerEventState.SUCCEEDED
    event.lease_token = None
    event.lease_expires_at = None
    # Only this run reads the copies. A failed attempt rolls back and keeps them for its retry.
    event.values = {}
    event.previous_values = {}
    db.flush()
    return True


def _locked_root(db: Session, event: RecordTriggerEvent) -> RecordTriggerEvent:
    if event.root_event_id is None:
        return event
    root = db.scalar(
        select(RecordTriggerEvent)
        .where(RecordTriggerEvent.id == event.root_event_id)
        .with_for_update()
    )
    if root is None:
        raise RuntimeError("Trigger root event is unavailable")
    return root


def _lock_module_fields(db: Session, module_id: UUID) -> dict[UUID, Field]:
    fields = list(
        db.scalars(
            select(Field)
            .where(Field.module_id == module_id)
            .order_by(Field.id)
            .with_for_update(read=True)
        )
    )
    return {field.id: field for field in fields}


def _locked_record(db: Session, event: RecordTriggerEvent) -> Record | None:
    if event.record_id is None:
        return None
    return db.scalar(
        select(Record).where(Record.id == event.record_id).with_for_update()
    )
