"""Per-event automation engine, savepoint isolation, and terminalization (spec 3)."""

from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.manage.audit.context import ACTOR_LABEL_LENGTH, AUDIT_CONTEXT_KEY, AuditContext
from app.systems.manage.licensing.editions import Feature
from app.systems.manage.licensing.limits import has_feature
from app.systems.sandbox.automations.apply import (
    AutomationActionFailed,
    AutomationActionRefused,
    apply_plan,
)
from app.systems.sandbox.automations.conditions import (
    WhoFacts,
    evaluate_conditions,
    evaluate_conditions_with_details,
)
from app.systems.sandbox.automations.models import Automation, AutomationRun
from app.systems.sandbox.automations.plan import plan_actions
from app.systems.sandbox.automations.when import when_matches
from app.systems.sandbox.calculated import settle_effects
from app.systems.sandbox.calculated.settle import RecordChange, SettleCause, settle_records
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.evaluate import GuardRefused, guard_refusal_message
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_events.models import (
    MAX_AUTOMATION_DEPTH,
    TIME_EVENT_KINDS,
    RecordEvent,
)
from app.systems.sandbox.record_events.outbox import (
    enqueue_child_created_event,
    enqueue_child_field_event,
)
from app.systems.sandbox.records.assignment_notifications import notify_record_assignments
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.mutation_validation import RecordValidationError
from app.systems.sandbox.relationships.errors import RelationshipConflict, RelationshipInvalid


def _enabled_action_target_module_ids(db: Session, org_id: UUID, module_id: UUID) -> set[UUID]:
    target_ids: set[UUID] = set()
    rows = db.scalars(
        select(Automation.actions).where(
            Automation.org_id == org_id,
            Automation.module_id == module_id,
            Automation.enabled.is_(True),
            Automation.repair.is_(None),
            Automation.is_deleted.is_(False),
        )
    ).all()
    for actions in rows:
        for action in actions or ():
            if isinstance(action, Mapping) and action.get("kind") == "create_record":
                raw_mid = action.get("module_id")
                if isinstance(raw_mid, str):
                    try:
                        target_ids.add(UUID(raw_mid))
                    except ValueError:
                        continue
    return target_ids


def _lock_modules_key_share(db: Session, event_module_id: UUID, module_ids: list[UUID]) -> None:
    db.execute(
        select(Module.id)
        .where(
            Module.id.in_(module_ids),
            or_(Module.id == event_module_id, Module.is_deleted.is_(False)),
        )
        .order_by(Module.id)
        .with_for_update(read=True, key_share=True)
    )


def lock_event_modules(db: Session, event: RecordEvent) -> None:
    """Lock the event's module and any live AX-CR target modules in one sorted statement."""

    module_ids = [event.module_id]
    org_id = getattr(event, "org_id", None)
    if (
        org_id is not None
        and event.event_kind != "schedule"
        and has_feature(db, Feature.AUTOMATIONS)
    ):
        targets = _enabled_action_target_module_ids(db, org_id, event.module_id)
        if targets:
            module_ids = sorted({event.module_id, *targets})
    _lock_modules_key_share(db, event.module_id, module_ids)


def _load_enabled_rules(db: Session, org_id: UUID, module_id: UUID) -> list[Automation]:
    return list(
        db.scalars(
            select(Automation)
            .where(
                Automation.org_id == org_id,
                Automation.module_id == module_id,
                Automation.enabled.is_(True),
                Automation.repair.is_(None),
                Automation.is_deleted.is_(False),
            )
            .order_by(Automation.position, Automation.created_at, Automation.id)
            .with_for_update(read=True)
        ).all()
    )


def _existing_run_rule_ids(db: Session, event_id: UUID) -> set[UUID]:
    return set(
        db.scalars(
            select(AutomationRun.automation_id).where(AutomationRun.event_id == event_id)
        ).all()
    )


def lock_module_fields(db: Session, module_id: UUID) -> dict[UUID, Field]:
    """The fields of a module, locked against a change until the run ends."""

    return {
        field.id: field
        for field in db.scalars(
            select(Field)
            .where(Field.module_id == module_id)
            .order_by(Field.id)
            .with_for_update(read=True)
        ).all()
    }


def _load_module_fields_map(db: Session, module_id: UUID) -> dict[UUID, Field]:
    return {
        field.id: field
        for field in db.scalars(select(Field).where(Field.module_id == module_id)).all()
    }


def set_automation_audit_context(db: Session, rule: Automation) -> None:
    db.info[AUDIT_CONTEXT_KEY] = AuditContext(
        performed_by=None,
        actor_label=f"Automation: {rule.name}"[:ACTOR_LABEL_LENGTH],
        request_id=uuid7(),
        request_method="AUTOMATION",
        request_path=f"/internal/automations/{rule.id}",
    )


def record_outer_run(
    db: Session,
    *,
    event: RecordEvent,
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


def run_one_rule(
    db: Session,
    *,
    event: RecordEvent,
    root: RecordEvent,
    rule: Automation,
    record: Record,
    source_module: Module,
    fields_by_id: Mapping[UUID, Field],
    own_calc_ids: list[UUID],
) -> None:
    budget_before = root.action_budget
    nested = db.begin_nested()
    try:
        run = AutomationRun(
            org_id=event.org_id,
            event_id=event.id,
            automation_id=rule.id,
            record_id=record.id,
            state="succeeded",
            message=None,
            summary=[],
        )
        db.add(run)
        db.flush()
        set_automation_audit_context(db, rule)

        own_calculated = (
            settle_effects.calculated_values(db, record.org_id, [record.id], own_calc_ids).get(
                record.id, {}
            )
            if own_calc_ids
            else {}
        )
        if any(isinstance(cond, Mapping) and "who" in cond for cond in rule.conditions or ()):
            who = WhoFacts(
                person=event.performed_by,
                people=(
                    (
                        event.values
                        if event.event_kind == "record-created"
                        else event.previous_values
                    )
                    or {}
                ),
            )
            conditions_met, cond_details = evaluate_conditions_with_details(
                db,
                rule,
                record,
                fields_by_id,
                own_calculated=own_calculated,
                lock_targets=True,
                who=who,
            )
            no_person_skip = any(item.get("reason") == "no_person" for item in cond_details)
        else:
            conditions_met = evaluate_conditions(
                db, rule, record, fields_by_id, own_calculated=own_calculated, lock_targets=True
            )
            no_person_skip = False
        if not conditions_met:
            run.state = "skipped"
            run.message = (
                "Conditions not met: no person made this change"
                if no_person_skip
                else "Conditions not met"
            )
            nested.commit()
            return

        action_count = len(rule.actions or ())
        if event.depth >= MAX_AUTOMATION_DEPTH:
            run.state = "stopped_loop"
            run.message = "Stopped: loop (10 steps)"
            nested.commit()
            return
        if root.action_budget < action_count:
            run.state = "stopped_loop"
            run.message = "Stopped: loop (action limit)"
            nested.commit()
            return

        plan = plan_actions(
            db,
            rule,
            record,
            fields_by_id,
            owner_department_id=source_module.department_id,
            own_calculated=own_calculated,
            source_module=source_module,
        )
        if plan.refusal is not None:
            nested.rollback()
            root.action_budget = budget_before
            record_outer_run(
                db,
                event=event,
                rule=rule,
                record_id=record.id,
                state="refused",
                message=plan.refusal.message,
            )
            return
        if plan.failure is not None:
            nested.rollback()
            root.action_budget = budget_before
            record_outer_run(
                db,
                event=event,
                rule=rule,
                record_id=record.id,
                state="failed",
                message=plan.failure.message,
            )
            return

        source_fields = list(fields_by_id.values())
        applied = apply_plan(
            db,
            plan,
            rule=rule,
            record=record,
            source_module=source_module,
            source_fields=source_fields,
            run_id=run.id,
        )
        root.action_budget -= applied.applied_count

        changes: list[RecordChange] = []
        changes_without_event: set[UUID] = set()
        if applied.source_previous is not None:
            notify_record_assignments(
                db, record, previous=applied.source_previous, fields=source_fields
            )
            src_child = enqueue_child_field_event(
                db,
                record=record,
                previous=applied.source_previous,
                parent=event,
                action_budget=root.action_budget,
            )
            changes.append(
                RecordChange(
                    record=record, previous_data=applied.source_previous, event=src_child
                )
            )
            if src_child is None:
                changes_without_event.add(record.id)

        created_modules: dict[UUID, tuple[Field, ...]] = {}
        for created, created_fields in applied.created_records:
            created_modules[created.module_id] = created_fields
            created_child = enqueue_child_created_event(
                db, record=created, parent=event, action_budget=root.action_budget
            )
            changes.append(
                RecordChange(record=created, event=created_child, created=True)
            )
            if created_child is None:
                changes_without_event.add(created.id)

        if changes:
            loaded_fields: list[Field] = []
            if applied.source_previous is not None:
                loaded_fields = source_fields
            elif len(created_modules) == 1:
                loaded_fields = list(next(iter(created_modules.values())))
            locked_ids = {record.id} if record.id not in changes_without_event else set()
            settle_records(
                db,
                changes,
                cause=SettleCause(
                    root_id=event.root_event_id or event.id,
                    depth=event.depth + 1,
                    budget=root.action_budget,
                ),
                loaded_fields=loaded_fields,
                locked_record_ids=locked_ids,
            )

        run.state = "succeeded"
        run.summary = applied.summary
        nested.commit()
    except GuardRefused as error:
        nested.rollback()
        root.action_budget = budget_before
        db.expire(record)
        record_outer_run(
            db,
            event=event,
            rule=rule,
            record_id=record.id,
            state="failed",
            message=guard_refusal_message(db, error),
        )
    except RecordValidationError as error:
        nested.rollback()
        root.action_budget = budget_before
        db.expire(record)
        msg = "; ".join(issue.message for issue in error.issues) or str(error)
        record_outer_run(
            db, event=event, rule=rule, record_id=record.id, state="failed", message=msg
        )
    except (RelationshipConflict, RelationshipInvalid) as error:
        nested.rollback()
        root.action_budget = budget_before
        db.expire(record)
        record_outer_run(
            db,
            event=event,
            rule=rule,
            record_id=record.id,
            state="failed",
            message=str(error.detail),
        )
    except AutomationActionRefused as error:
        nested.rollback()
        root.action_budget = budget_before
        db.expire(record)
        record_outer_run(
            db,
            event=event,
            rule=rule,
            record_id=record.id,
            state="refused",
            message=str(error),
        )
    except AutomationActionFailed as error:
        nested.rollback()
        root.action_budget = budget_before
        db.expire(record)
        record_outer_run(
            db,
            event=event,
            rule=rule,
            record_id=record.id,
            state="failed",
            message=str(error),
        )
    except Exception:
        nested.rollback()
        root.action_budget = budget_before
        raise


def run_automations(
    db: Session,
    event: RecordEvent,
    root: RecordEvent,
    fields_by_id: Mapping[UUID, Field],
    *,
    record: Record | None = None,
) -> None:
    """Run all enabled non-repaired rules for ``event`` (spec 3.1)."""

    org_id = getattr(event, "org_id", None)
    if (
        org_id is None
        or event.event_kind in ("schedule", *TIME_EVENT_KINDS)
        or event.record_id is None
    ):
        return
    if not has_feature(db, Feature.AUTOMATIONS):
        return
    rules = _load_enabled_rules(db, org_id, event.module_id)
    if not rules:
        return
    source_module = db.get(Module, event.module_id)
    if source_module is None or source_module.is_deleted:
        return
    target_record = record if record is not None else db.get(Record, event.record_id)
    if target_record is None or target_record.is_deleted:
        return

    existing_runs = _existing_run_rule_ids(db, event.id)
    own_calc_ids = [
        f.id
        for f in fields_by_id.values()
        if not f.is_deleted
        and f.type == FieldType.CALCULATED
        and f.config.get("repair") is None
    ]
    for rule in rules:
        if rule.id in existing_runs:
            continue
        if not when_matches(event, rule, fields_by_id):
            continue
        run_one_rule(
            db,
            event=event,
            root=root,
            rule=rule,
            record=target_record,
            source_module=source_module,
            fields_by_id=fields_by_id,
            own_calc_ids=own_calc_ids,
        )


def terminalize_automations(db: Session, event: RecordEvent) -> None:
    """Write ``failed`` runs for matched enabled rules when an event hits max attempts."""

    org_id = getattr(event, "org_id", None)
    if org_id is None or event.event_kind == "schedule":
        return
    if not has_feature(db, Feature.AUTOMATIONS):
        return
    if event.event_kind in TIME_EVENT_KINDS:
        from app.systems.sandbox.automations.time_run import terminalize_time_event

        terminalize_time_event(db, event)
        return
    if event.record_id is None:
        return
    rules = _load_enabled_rules(db, org_id, event.module_id)
    if not rules:
        return
    existing_runs = _existing_run_rule_ids(db, event.id)
    fields_by_id = (
        _load_module_fields_map(db, event.module_id)
        if any(r.when_kind == "threshold-crossed" for r in rules)
        else {}
    )
    for rule in rules:
        if rule.id in existing_runs:
            continue
        if not when_matches(event, rule, fields_by_id):
            continue
        record_outer_run(
            db,
            event=event,
            rule=rule,
            record_id=event.record_id,
            state="failed",
            message="Stopped after 5 failed attempts",
        )
