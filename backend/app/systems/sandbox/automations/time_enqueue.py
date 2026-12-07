"""Enqueue daily checks and scheduled rule runs (spec 4.2, 6.2)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import cast
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.database.organization_scope import bound_organization_column, session_organization
from app.systems.manage.licensing.editions import Feature
from app.systems.manage.licensing.limits import has_feature
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.automations.time_schedule import latest_occurrence
from app.systems.sandbox.calculated import clock
from app.systems.sandbox.calculated.formulas import time_based_ids
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent, TriggerEventState
from app.systems.sandbox.records.models import Record


def _resolve_org_id(db: Session) -> UUID | None:
    org_id = session_organization(db)
    if org_id is not None:
        return org_id
    return db.scalar(select(bound_organization_column()))


def _key_is_queued(db: Session, key: str) -> bool:
    return (
        db.scalar(
            select(RecordTriggerEvent.id).where(RecordTriggerEvent.schedule_key == key).limit(1)
        )
        is not None
    )


def _enqueue_event_with_key(db: Session, event: RecordTriggerEvent) -> bool:
    assert event.schedule_key is not None
    if _key_is_queued(db, event.schedule_key):
        return False
    nested = db.begin_nested()
    db.add(event)
    try:
        db.flush()
    except IntegrityError:
        nested.rollback()
        return False
    nested.commit()
    return True


def _enqueue_daily_checks(
    db: Session, org_id: UUID, *, instant: datetime, zone: ZoneInfo
) -> int:
    today = instant.astimezone(zone).date()
    date_stamps: dict[UUID, int] = {}
    for module_id, max_updated in db.execute(
        select(Automation.module_id, func.max(Automation.updated_at))
        .join(Module, Module.id == Automation.module_id)
        .where(
            Automation.org_id == org_id,
            Automation.is_deleted.is_(False),
            Automation.enabled.is_(True),
            Automation.repair.is_(None),
            Automation.when_kind == "date-reached",
            Module.org_id == org_id,
            Module.is_deleted.is_(False),
        )
        .group_by(Automation.module_id)
    ).all():
        date_stamps[module_id] = int(max_updated.timestamp()) if max_updated is not None else 0

    calc_by_module: dict[UUID, list[Field]] = {}
    for field in db.scalars(
        select(Field)
        .join(Module, Module.id == Field.module_id)
        .where(
            Field.org_id == org_id,
            Field.is_deleted.is_(False),
            Field.type == FieldType.CALCULATED,
            Module.org_id == org_id,
            Module.is_deleted.is_(False),
        )
    ).all():
        calc_by_module.setdefault(field.module_id, []).append(field)

    for module_id, mod_fields in calc_by_module.items():
        if module_id not in date_stamps and time_based_ids(mod_fields):
            date_stamps[module_id] = 0

    queued = 0
    for module_id in sorted(date_stamps):
        stamp = date_stamps[module_id]
        key = f"daily:{module_id}:{today:%Y-%m-%d}:{stamp}"
        # Checked before the record scan: this runs on every worker refresh.
        if _key_is_queued(db, key):
            continue
        upper_record_id = db.scalar(
            select(Record.id)
            .where(
                Record.org_id == org_id,
                Record.module_id == module_id,
                Record.is_deleted.is_(False),
            )
            .order_by(Record.id.desc())
            .limit(1)
        )
        event = RecordTriggerEvent(
            org_id=org_id,
            module_id=module_id,
            record_id=None,
            scheduled_trigger_id=None,
            automation_id=None,
            event_kind="daily-check",
            changed_field_ids=[],
            values={"today": today.isoformat()},
            previous_values={},
            performed_by=None,
            depth=0,
            action_budget=100,
            schedule_upper_record_id=upper_record_id,
            schedule_key=key,
            state=TriggerEventState.PENDING,
            next_attempt_at=instant,
        )
        if _enqueue_event_with_key(db, event):
            queued += 1
    return queued


def _enqueue_scheduled_rules(
    db: Session, org_id: UUID, *, instant: datetime, zone: ZoneInfo
) -> int:
    rules = list(
        db.scalars(
            select(Automation)
            .join(Module, Module.id == Automation.module_id)
            .where(
                Automation.org_id == org_id,
                Automation.is_deleted.is_(False),
                Automation.enabled.is_(True),
                Automation.repair.is_(None),
                Automation.when_kind == "schedule",
                Module.org_id == org_id,
                Module.is_deleted.is_(False),
            )
            .order_by(Automation.id)
        ).all()
    )
    queued = 0
    cutoff = instant - timedelta(hours=24)
    for rule in rules:
        if not isinstance(rule.schedule, dict):
            continue
        at = latest_occurrence(rule.schedule, zone, instant)
        if at is None or at < cutoff:
            continue
        updated_at = (
            rule.updated_at
            if rule.updated_at.tzinfo is not None
            else rule.updated_at.replace(tzinfo=UTC)
        )
        if at < updated_at:
            continue
        key = f"s:{rule.id}:{at:%Y-%m-%dT%H:%MZ}"
        event = RecordTriggerEvent(
            org_id=org_id,
            module_id=rule.module_id,
            record_id=None,
            scheduled_trigger_id=None,
            automation_id=rule.id,
            event_kind="rule-schedule",
            changed_field_ids=[],
            values={},
            previous_values={},
            performed_by=None,
            depth=0,
            action_budget=100,
            schedule_upper_record_id=None,
            schedule_key=key,
            state=TriggerEventState.PENDING,
            next_attempt_at=instant,
        )
        if _enqueue_event_with_key(db, event):
            queued += 1
    return queued


def enqueue_time_work(db: Session, *, now: datetime | None = None) -> int:
    """Queue daily checks and due scheduled rule runs for one organization."""

    if not has_feature(db, Feature.AUTOMATIONS):  # Desk runs no automation (ED-7)
        return 0
    org_id = _resolve_org_id(db)
    if org_id is None:
        return 0

    instant = cast(datetime, getattr(clock, "utc_now", utc_now)()) if now is None else now
    if instant.tzinfo is None:
        instant = instant.replace(tzinfo=UTC)
    zone = clock.organization_zone(db)
    return _enqueue_daily_checks(db, org_id, instant=instant, zone=zone) + _enqueue_scheduled_rules(
        db, org_id, instant=instant, zone=zone
    )
