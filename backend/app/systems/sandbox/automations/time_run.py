"""Dispatch and execution for time-based automation events (spec 4.6, 5.3, 6.3)."""

from __future__ import annotations

from datetime import date
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.manage.audit.context import AUDIT_CONTEXT_KEY, AuditContext
from app.systems.manage.licensing.editions import Feature
from app.systems.manage.licensing.limits import has_feature
from app.systems.sandbox.automations.apply import (
    AutomationActionFailed,
    AutomationActionRefused,
    apply_plan,
)
from app.systems.sandbox.automations.engine import (
    ACTOR_LABEL_LENGTH,
    MAX_AUTOMATION_DEPTH,
    lock_event_modules,
    run_one_rule,
)
from app.systems.sandbox.automations.models import Automation, AutomationRun
from app.systems.sandbox.automations.time_check import run_daily_check
from app.systems.sandbox.automations.time_plan import plan_scheduled_actions
from app.systems.sandbox.automations.time_schedule import target_date
from app.systems.sandbox.calculated import clock, formulas
from app.systems.sandbox.calculated.settle import RecordChange, SettleCause, settle_records
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.evaluate import GuardRefused, guard_refusal_message
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.execution import ClaimedTriggerEvent, locked_claim
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent, TriggerEventState
from app.systems.sandbox.record_triggers.outbox import enqueue_child_created_event
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.mutation_validation import RecordValidationError
from app.systems.sandbox.relationships.errors import RelationshipConflict, RelationshipInvalid


def _finish_time_event(db: Session, event: RecordTriggerEvent) -> None:
    event.state = TriggerEventState.SUCCEEDED
    event.lease_token = None
    event.lease_expires_at = None
    event.values = {}
    event.previous_values = {}
    db.flush()


def _lock_module_fields(db: Session, module_id: UUID) -> dict[UUID, Field]:
    return {
        field.id: field
        for field in db.scalars(
            select(Field)
            .where(Field.module_id == module_id)
            .order_by(Field.id)
            .with_for_update(read=True)
        ).all()
    }


def _parse_event_target(event: RecordTriggerEvent) -> date | None:
    raw = event.values.get("target") if isinstance(event.values, dict) else None
    if not isinstance(raw, str):
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        return None


def _set_audit_context(db: Session, rule: Automation) -> None:
    db.info[AUDIT_CONTEXT_KEY] = AuditContext(
        performed_by=None,
        actor_label=f"Automation: {rule.name}"[:ACTOR_LABEL_LENGTH],
        request_id=uuid7(),
        request_method="AUTOMATION",
        request_path=f"/internal/automations/{rule.id}",
    )


def _record_outer_run(
    db: Session,
    *,
    event: RecordTriggerEvent,
    rule: Automation,
    record_id: UUID | None,
    state: str,
    message: str | None,
) -> None:
    db.add(
        AutomationRun(
            org_id=event.org_id,
            event_id=event.id,
            automation_id=rule.id,
            record_id=record_id,
            state=state,
            message=message[:500] if message is not None else None,
            summary=[],
        )
    )
    db.flush()


def _load_active_rule(
    db: Session, event: RecordTriggerEvent, *, expected_kind: str
) -> Automation | None:
    rule = (
        db.scalar(
            select(Automation)
            .where(Automation.id == event.automation_id)
            .with_for_update(read=True)
        )
        if event.automation_id is not None
        else None
    )
    if (
        rule is None
        or rule.is_deleted
        or not rule.enabled
        or rule.repair is not None
        or rule.module_id != event.module_id
        or rule.when_kind != expected_kind
    ):
        return None
    if (
        db.scalar(
            select(AutomationRun.id).where(
                AutomationRun.event_id == event.id,
                AutomationRun.automation_id == rule.id,
            )
        )
        is not None
    ):
        return None
    return rule


def run_date_reached(db: Session, event: RecordTriggerEvent, root: RecordTriggerEvent) -> None:
    """Execute one queued date-reached event under module, field, and record locks (spec 5.3)."""

    lock_event_modules(db, event)
    fields_by_id = _lock_module_fields(db, event.module_id)
    record = (
        db.scalar(select(Record).where(Record.id == event.record_id).with_for_update())
        if event.record_id is not None
        else None
    )
    rule = _load_active_rule(db, event, expected_kind="date-reached")
    if (
        rule is None
        or rule.when_field_id is None
        or rule.when_offset_days is None
        or record is None
        or record.is_deleted
    ):
        _finish_time_event(db, event)
        return

    when_field = fields_by_id.get(rule.when_field_id)
    current_date = (
        formulas.operand_date(
            record.data.get(str(rule.when_field_id)),
            when_field.type,
            clock.organization_zone(db),
        )
        if when_field is not None
        and not when_field.is_deleted
        and when_field.type in {FieldType.DATE, FieldType.DATETIME}
        else None
    )
    current_target = (
        target_date(current_date, rule.when_offset_days) if current_date is not None else None
    )
    event_target = _parse_event_target(event)
    today = clock.organization_today(db)
    if (
        current_target is None
        or event_target is None
        or current_target != event_target
        or current_target > today
    ):
        _record_outer_run(
            db,
            event=event,
            rule=rule,
            record_id=record.id,
            state="skipped",
            message="The date changed before the rule ran",
        )
        _finish_time_event(db, event)
        return

    source_module = db.get(Module, event.module_id)
    if source_module is None or source_module.is_deleted:
        _finish_time_event(db, event)
        return
    own_calc_ids = [
        f.id
        for f in fields_by_id.values()
        if not f.is_deleted
        and f.type == FieldType.CALCULATED
        and f.config.get("repair") is None
    ]
    run_one_rule(
        db,
        event=event,
        root=root,
        rule=rule,
        record=record,
        source_module=source_module,
        fields_by_id=fields_by_id,
        own_calc_ids=own_calc_ids,
    )
    _finish_time_event(db, event)


def run_scheduled_rule(db: Session, event: RecordTriggerEvent, root: RecordTriggerEvent) -> None:
    """Execute one recordless scheduled rule occurrence under module locks (spec 6.3)."""

    lock_event_modules(db, event)
    rule = _load_active_rule(db, event, expected_kind="schedule")
    if rule is None:
        _finish_time_event(db, event)
        return
    source_module = db.get(Module, event.module_id)
    if source_module is None or source_module.is_deleted:
        _finish_time_event(db, event)
        return

    budget_before = root.action_budget
    nested = db.begin_nested()
    try:
        run = AutomationRun(
            org_id=event.org_id,
            event_id=event.id,
            automation_id=rule.id,
            record_id=None,
            state="succeeded",
            message=None,
            summary=[],
        )
        db.add(run)
        db.flush()
        _set_audit_context(db, rule)

        action_count = len(rule.actions or ())
        if event.depth >= MAX_AUTOMATION_DEPTH:
            run.state = "stopped_loop"
            run.message = "Stopped: loop (10 steps)"
            nested.commit()
            _finish_time_event(db, event)
            return
        if root.action_budget < action_count:
            run.state = "stopped_loop"
            run.message = "Stopped: loop (action limit)"
            nested.commit()
            _finish_time_event(db, event)
            return

        plan = plan_scheduled_actions(
            db,
            rule,
            owner_department_id=source_module.department_id,
        )
        if plan.refusal is not None:
            nested.rollback()
            root.action_budget = budget_before
            _record_outer_run(
                db,
                event=event,
                rule=rule,
                record_id=None,
                state="refused",
                message=plan.refusal.message,
            )
            _finish_time_event(db, event)
            return
        if plan.failure is not None:
            nested.rollback()
            root.action_budget = budget_before
            _record_outer_run(
                db,
                event=event,
                rule=rule,
                record_id=None,
                state="failed",
                message=plan.failure.message,
            )
            _finish_time_event(db, event)
            return

        applied = apply_plan(
            db,
            plan,
            rule=rule,
            record=None,
            source_module=source_module,
            source_fields=(),
            run_id=run.id,
        )
        root.action_budget -= applied.applied_count

        changes: list[RecordChange] = []
        created_modules: dict[UUID, tuple[Field, ...]] = {}
        for created, created_fields in applied.created_records:
            created_modules[created.module_id] = created_fields
            created_child = enqueue_child_created_event(
                db, record=created, parent=event, action_budget=root.action_budget
            )
            changes.append(RecordChange(record=created, event=created_child, created=True))

        if changes:
            loaded_fields = (
                list(next(iter(created_modules.values()))) if len(created_modules) == 1 else []
            )
            settle_records(
                db,
                changes,
                cause=SettleCause(
                    root_id=event.root_event_id or event.id,
                    depth=event.depth + 1,
                    budget=root.action_budget,
                ),
                loaded_fields=loaded_fields,
                locked_record_ids=set(),
            )

        run.state = "succeeded"
        run.summary = applied.summary
        nested.commit()
    except GuardRefused as error:
        nested.rollback()
        root.action_budget = budget_before
        _record_outer_run(
            db,
            event=event,
            rule=rule,
            record_id=None,
            state="failed",
            message=guard_refusal_message(db, error),
        )
    except RecordValidationError as error:
        nested.rollback()
        root.action_budget = budget_before
        msg = "; ".join(issue.message for issue in error.issues) or str(error)
        _record_outer_run(
            db, event=event, rule=rule, record_id=None, state="failed", message=msg
        )
    except (RelationshipConflict, RelationshipInvalid) as error:
        nested.rollback()
        root.action_budget = budget_before
        _record_outer_run(
            db,
            event=event,
            rule=rule,
            record_id=None,
            state="failed",
            message=str(error.detail),
        )
    except AutomationActionRefused as error:
        nested.rollback()
        root.action_budget = budget_before
        _record_outer_run(
            db,
            event=event,
            rule=rule,
            record_id=None,
            state="refused",
            message=str(error),
        )
    except AutomationActionFailed as error:
        nested.rollback()
        root.action_budget = budget_before
        _record_outer_run(
            db,
            event=event,
            rule=rule,
            record_id=None,
            state="failed",
            message=str(error),
        )
    except Exception:
        nested.rollback()
        root.action_budget = budget_before
        raise

    _finish_time_event(db, event)


def execute_time_claim(db: Session, claim: ClaimedTriggerEvent) -> bool:
    """Execute one claimed time event (daily-check, date-reached, or rule-schedule)."""

    event = locked_claim(db, claim)
    if event is None:
        return False
    if not has_feature(db, Feature.AUTOMATIONS):
        _finish_time_event(db, event)
        return True
    if event.event_kind == "daily-check":
        run_daily_check(db, event, event)
        return True
    if event.event_kind == "date-reached":
        run_date_reached(db, event, event)
        return True
    if event.event_kind == "rule-schedule":
        run_scheduled_rule(db, event, event)
        return True
    return False


def terminalize_time_event(db: Session, event: RecordTriggerEvent) -> None:
    """Write one failed AutomationRun on the 5th failure for date-reached or rule-schedule."""

    if event.event_kind == "daily-check":
        return
    if event.event_kind not in {"date-reached", "rule-schedule"} or event.automation_id is None:
        return
    if event.event_kind == "date-reached" and event.record_id is None:
        return
    if (
        db.scalar(
            select(AutomationRun.id).where(
                AutomationRun.event_id == event.id,
                AutomationRun.automation_id == event.automation_id,
            )
        )
        is not None
    ):
        return
    rule = db.get(Automation, event.automation_id)
    expected_kind = "date-reached" if event.event_kind == "date-reached" else "schedule"
    if (
        rule is None
        or rule.is_deleted
        or not rule.enabled
        or rule.repair is not None
        or rule.module_id != event.module_id
        or rule.when_kind != expected_kind
    ):
        return
    _record_outer_run(
        db,
        event=event,
        rule=rule,
        record_id=event.record_id,
        state="failed",
        message="Stopped after 5 failed attempts",
    )
