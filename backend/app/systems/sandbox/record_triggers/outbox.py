"""Transactional event enqueueing for published Sandbox triggers."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.database.organization_scope import bound_organization_column
from app.systems.manage.audit.context import AUDIT_CONTEXT_KEY, AuditContext, get_audit_context
from app.systems.manage.licensing.editions import Feature
from app.systems.manage.licensing.limits import has_feature
from app.systems.sandbox.record_triggers.models import (
    RecordTrigger,
    RecordTriggerEvent,
    TriggerEventState,
)
from app.systems.sandbox.records.models import Record


def enqueue_record_event(
    db: Session, record: Record, *, previous: dict[str, object] | None
) -> RecordTriggerEvent | None:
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
    event = RecordTriggerEvent(
        org_id=record.org_id,
        record_id=record.id,
        module_id=record.module_id,
        event_kind=kind,
        changed_field_ids=changed,
        values=current,
        previous_values=before,
        performed_by=actor_id,
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=utc_now(),
    )
    db.add(event)
    return event


def enqueue_child_field_event(
    db: Session,
    *,
    record: Record,
    previous: dict[str, object],
    parent: RecordTriggerEvent,
    action_budget: int,
) -> RecordTriggerEvent | None:
    """Queue one next-depth change event when a trigger actually changed a record."""

    current = dict(record.data)
    changed = sorted(
        key for key in set(previous) | set(current) if previous.get(key) != current.get(key)
    )
    if not changed or parent.depth >= 10 or action_budget <= 0:
        return None
    child = RecordTriggerEvent(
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
        state=TriggerEventState.PENDING,
        next_attempt_at=utc_now(),
    )
    db.add(child)
    return child


def enqueue_child_created_event(
    db: Session,
    *,
    record: Record,
    parent: RecordTriggerEvent,
    action_budget: int,
) -> RecordTriggerEvent | None:
    """Queue one next-depth creation event when an automation creates a record."""

    if parent.depth >= 10 or action_budget <= 0:
        return None
    current = dict(record.data)
    child = RecordTriggerEvent(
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
        state=TriggerEventState.PENDING,
        next_attempt_at=utc_now(),
    )
    db.add(child)
    return child


@dataclass(frozen=True, slots=True)
class ScheduleDefinition:
    """When one published schedule fires: a local minute, daily or on one weekday."""

    timezone: str
    local_time: str
    weekday: int | None


def schedule_definitions(db: Session) -> list[ScheduleDefinition]:
    """The live published schedules of the bound organization, in one statement."""

    rows = db.execute(
        select(
            RecordTrigger.workspace_timezone,
            RecordTrigger.schedule_time,
            RecordTrigger.schedule_frequency,
            RecordTrigger.schedule_weekday,
        ).where(
            # Row-level security binds the runtime too; the clause names it (G3).
            RecordTrigger.org_id == bound_organization_column(),
            RecordTrigger.enabled.is_(True),
            RecordTrigger.is_deleted.is_(False),
            RecordTrigger.suspended_at.is_(None),
            RecordTrigger.event_kind == "schedule",
        )
    ).all()
    return [
        ScheduleDefinition(
            zone, str(local_time), weekday if frequency == "weekly" else None
        )
        for zone, local_time, frequency, weekday in rows
        if zone and local_time
    ]


def next_schedule_minute(
    definitions: list[ScheduleDefinition], *, after: datetime
) -> datetime | None:
    """The first minute, from the minute of ``after``, in which a definition fires (UTC).

    It matches ``enqueue_due_schedules``: the local ``HH:MM`` (and ISO weekday) of the
    instant. A local time that a clock change skips never fires, there or here.
    """

    floor = after.astimezone(UTC).replace(second=0, microsecond=0)
    earliest: datetime | None = None
    for definition in definitions:
        try:
            zone = ZoneInfo(definition.timezone)
            hour, minute = (int(part) for part in definition.local_time.split(":"))
            clock = time(hour, minute)
        except (ZoneInfoNotFoundError, ValueError):
            continue
        start = floor.astimezone(zone).date()
        for offset in range(9):
            day = start + timedelta(days=offset)
            if definition.weekday is not None and day.isoweekday() != definition.weekday:
                continue
            candidate = datetime.combine(day, clock, tzinfo=zone).astimezone(UTC)
            if candidate.astimezone(zone).strftime("%H:%M") != definition.local_time:
                continue
            if candidate >= floor:
                earliest = candidate if earliest is None else min(earliest, candidate)
                break
    return earliest


def enqueue_due_schedules(db: Session, *, now: datetime | None = None) -> int:
    """Queue each due published schedule once per definition/local minute."""

    if not has_feature(db, Feature.AUTOMATIONS):  # Desk runs no automation (ED-7)
        return 0
    instant = now or utc_now()
    queued = 0
    definitions = db.scalars(
        select(RecordTrigger).where(
            RecordTrigger.enabled.is_(True),
            RecordTrigger.is_deleted.is_(False),
            RecordTrigger.suspended_at.is_(None),
            RecordTrigger.event_kind == "schedule",
        )
    ).all()
    for definition in definitions:
        local = instant.astimezone(ZoneInfo(definition.workspace_timezone))
        if definition.schedule_time != local.strftime("%H:%M"):
            continue
        if (
            definition.schedule_frequency == "weekly"
            and definition.schedule_weekday != local.isoweekday()
        ):
            continue
        key = f"{definition.id}:{local:%Y-%m-%dT%H:%M}"
        upper_record_id = db.scalar(
            select(Record.id)
            .where(Record.module_id == definition.module_id, Record.is_deleted.is_(False))
            .order_by(Record.id.desc())
            .limit(1)
        )
        event = RecordTriggerEvent(
            org_id=definition.org_id,
            module_id=definition.module_id,
            scheduled_trigger_id=definition.id,
            event_kind="schedule",
            changed_field_ids=[],
            values={},
            previous_values={},
            performed_by=None,
            depth=0,
            action_budget=100,
            schedule_upper_record_id=upper_record_id,
            schedule_key=key,
            state=TriggerEventState.PENDING,
            next_attempt_at=instant,
        )
        db.info[AUDIT_CONTEXT_KEY] = AuditContext(
            performed_by=None,
            request_id=uuid7(),
            request_method="TRIGGER",
            request_path=f"/internal/sandbox/triggers/{definition.id}/schedule",
        )
        nested = db.begin_nested()
        db.add(event)
        try:
            db.flush()
        except IntegrityError:
            nested.rollback()
            continue
        nested.commit()
        queued += 1
    return queued
