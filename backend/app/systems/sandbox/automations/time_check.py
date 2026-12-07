"""Chunked daily check: recompute time-based formulas and queue date-reached runs (spec 4.3)."""

from __future__ import annotations

from datetime import date, datetime
from typing import cast
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import exists, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.systems.sandbox.automations.models import Automation, AutomationDateMark
from app.systems.sandbox.automations.time_schedule import target_date
from app.systems.sandbox.calculated import clock, formulas, settle_effects
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.execution import release_schedule_continuation
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent, TriggerEventState
from app.systems.sandbox.records.models import Record

DAILY_RECORD_CHUNK = 100
DAILY_EVENT_LIMIT = 500


def _complete_daily_event(db: Session, event: RecordTriggerEvent) -> None:
    event.state = TriggerEventState.SUCCEEDED
    event.lease_token = None
    event.lease_expires_at = None
    event.values = {}
    event.previous_values = {}
    db.flush()


def _recompute_record_time_fields(
    db: Session,
    record: Record,
    live_fields: list[Field],
    time_ids: set[str],
    existing_calc: dict[str, object],
    *,
    today: date,
    zone: ZoneInfo,
) -> None:
    if not time_ids:
        return
    computed = formulas.compute_formulas(
        live_fields, record.data, existing_calc, today=today, zone=zone
    )
    for fid_str in time_ids:
        amount = computed.get(fid_str)
        new_stored = settle_effects.stored_decimal(amount)
        if new_stored != existing_calc.get(fid_str):
            settle_effects.write_value(db, record, UUID(fid_str), amount)


def run_daily_check(db: Session, event: RecordTriggerEvent, _root: RecordTriggerEvent) -> None:
    """Process one bounded chunk (up to 100 records, 500 queued events) of a daily check."""

    mod = db.scalar(
        select(Module)
        .where(Module.id == event.module_id)
        .with_for_update(read=True, key_share=True)
    )
    fields = list(
        db.scalars(
            select(Field)
            .where(Field.module_id == event.module_id)
            .order_by(Field.id)
            .with_for_update(read=True)
        ).all()
    )
    if mod is None or mod.is_deleted or event.schedule_upper_record_id is None:
        _complete_daily_event(db, event)
        return

    statement = select(Record).where(
        Record.module_id == event.module_id,
        Record.is_deleted.is_(False),
    )
    if event.schedule_cursor_record_id is not None:
        statement = statement.where(Record.id > event.schedule_cursor_record_id)
    statement = statement.where(Record.id <= event.schedule_upper_record_id).order_by(Record.id)
    records = list(db.scalars(statement.limit(DAILY_RECORD_CHUNK).with_for_update()).all())
    if not records:
        _complete_daily_event(db, event)
        return

    raw_today = event.values.get("today") if isinstance(event.values, dict) else None
    today = (
        date.fromisoformat(raw_today)
        if isinstance(raw_today, str)
        else clock.organization_today(db)
    )
    zone = clock.organization_zone(db)

    live_fields = [f for f in fields if not f.is_deleted]
    fields_by_id = {f.id: f for f in live_fields}
    time_ids = formulas.time_based_ids(live_fields)
    all_calc_ids = [
        f.id
        for f in live_fields
        if f.type == FieldType.CALCULATED and f.config.get("repair") is None
    ]
    existing_calc = (
        settle_effects.calculated_values(
            db, event.org_id, [r.id for r in records], all_calc_ids
        )
        if time_ids and all_calc_ids
        else {}
    )

    rules = list(
        db.scalars(
            select(Automation)
            .where(
                Automation.org_id == event.org_id,
                Automation.module_id == event.module_id,
                Automation.enabled.is_(True),
                Automation.repair.is_(None),
                Automation.is_deleted.is_(False),
                Automation.when_kind == "date-reached",
            )
            .order_by(Automation.position, Automation.created_at, Automation.id)
            .with_for_update(read=True)
        ).all()
    )
    marks: dict[tuple[UUID, UUID], AutomationDateMark] = {}
    if rules:
        marks = {
            (m.automation_id, m.record_id): m
            for m in db.scalars(
                select(AutomationDateMark)
                .where(
                    AutomationDateMark.org_id == event.org_id,
                    AutomationDateMark.automation_id.in_([r.id for r in rules]),
                    AutomationDateMark.record_id.in_([r.id for r in records]),
                )
                .with_for_update()
            ).all()
        }

    now = cast(datetime, getattr(clock, "utc_now", utc_now)())
    queued_count = 0
    last_finished_record_id: UUID | None = None
    for record in records:
        _recompute_record_time_fields(
            db,
            record,
            live_fields,
            time_ids,
            dict(existing_calc.get(record.id, {})),
            today=today,
            zone=zone,
        )
        due: list[tuple[date, int, datetime, UUID, Automation, date]] = []
        for rule in rules:
            if rule.when_field_id is None or rule.when_offset_days is None:
                continue
            field = fields_by_id.get(rule.when_field_id)
            if (
                field is None
                or field.is_deleted
                or field.type not in {FieldType.DATE, FieldType.DATETIME}
            ):
                continue
            d = formulas.operand_date(record.data.get(str(field.id)), field.type, zone)
            if d is None:
                continue
            target = target_date(d, rule.when_offset_days)
            if target is None or target > today:
                continue
            mark = marks.get((rule.id, record.id))
            if mark is not None and mark.target_on == target:
                continue
            due.append((target, rule.position, rule.created_at, rule.id, rule, d))

        due.sort(key=lambda item: (item[0], item[1], item[2], item[3]))
        for target, _pos, _cat, _rid, rule, d in due:
            mark = marks.get((rule.id, record.id))
            if mark is None:
                mark = AutomationDateMark(
                    org_id=event.org_id,
                    automation_id=rule.id,
                    record_id=record.id,
                    target_on=target,
                    marked_at=now,
                )
                db.add(mark)
                marks[(rule.id, record.id)] = mark
            else:
                mark.target_on = target
                mark.marked_at = now
            dr_event = RecordTriggerEvent(
                id=uuid7(),
                org_id=event.org_id,
                module_id=event.module_id,
                record_id=record.id,
                automation_id=rule.id,
                event_kind="date-reached",
                changed_field_ids=[],
                values={"date": d.isoformat(), "target": target.isoformat()},
                previous_values={},
                performed_by=None,
                depth=0,
                action_budget=100,
                schedule_key=f"d:{rule.id}:{record.id}:{target.isoformat()}",
                state=TriggerEventState.PENDING,
                next_attempt_at=now,
            )
            nested = db.begin_nested()
            db.add(dr_event)
            try:
                db.flush()
            except IntegrityError:
                nested.rollback()
            else:
                nested.commit()
                queued_count += 1

        last_finished_record_id = record.id
        if queued_count >= DAILY_EVENT_LIMIT:
            break

    finished_chunk = last_finished_record_id == records[-1].id
    has_more = not finished_chunk or bool(
        db.scalar(
            select(
                exists().where(
                    Record.module_id == event.module_id,
                    Record.is_deleted.is_(False),
                    Record.id > last_finished_record_id,
                    Record.id <= event.schedule_upper_record_id,
                )
            )
        )
    )
    if has_more and last_finished_record_id is not None:
        event.schedule_cursor_record_id = last_finished_record_id
        release_schedule_continuation(event)
        db.flush()
    else:
        _complete_daily_event(db, event)
