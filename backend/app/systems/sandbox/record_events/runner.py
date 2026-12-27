"""Automation-only record event execution."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.sandbox.automations.engine import (
    lock_event_modules,
    lock_module_fields,
    run_automations,
)
from app.systems.sandbox.record_events.execution import (
    ClaimedRecordEvent,
    finish_event,
    locked_claim,
)
from app.systems.sandbox.record_events.models import (
    RecordEvent,
)
from app.systems.sandbox.records.models import Record


def execute_claim(db: Session, claim: ClaimedRecordEvent) -> bool:
    """Execute one claimed event as the workspace, running automations only.

    Drained schedule rows finish through the same path: ``run_automations``
    skips them, so the event succeeds with no runs.
    """

    event = locked_claim(db, claim)
    if event is None:
        return False
    root = _locked_root(db, event)
    lock_event_modules(db, event)
    fields = lock_module_fields(db, event.module_id)
    record = _locked_record(db, event)
    run_automations(db, event, root, fields, record=record)
    finish_event(db, event)
    return True


def _locked_root(db: Session, event: RecordEvent) -> RecordEvent:
    if event.root_event_id is None:
        return event
    root = db.scalar(
        select(RecordEvent)
        .where(RecordEvent.id == event.root_event_id)
        .with_for_update()
    )
    if root is None:
        raise RuntimeError("Record root event is unavailable")
    return root


def _locked_record(db: Session, event: RecordEvent) -> Record | None:
    if event.record_id is None:
        return None
    return db.scalar(
        select(Record).where(Record.id == event.record_id).with_for_update()
    )
