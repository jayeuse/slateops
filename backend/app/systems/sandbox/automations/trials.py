"""Read-only automation draft trial orchestration and response mapping (spec 5, 7, AC-12)."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from decimal import Decimal
from typing import Any, cast
from uuid import UUID

from fastapi import HTTPException
from pydantic import JsonValue
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.systems.access.users.display_names import user_display_name
from app.systems.access.users.models import User
from app.systems.manage.audit.context import get_audit_context
from app.systems.sandbox.automations.conditions import WhoFacts, evaluate_conditions_with_details
from app.systems.sandbox.automations.models import Automation, AutomationDateMark
from app.systems.sandbox.automations.plan import plan_actions
from app.systems.sandbox.automations.plan_types import ActionPlan, PlannedAction
from app.systems.sandbox.automations.schemas import AutomationCreateRequest
from app.systems.sandbox.automations.time_plan import plan_scheduled_actions
from app.systems.sandbox.automations.time_schedule import next_occurrences, target_date
from app.systems.sandbox.automations.trial_schemas import (
    AutomationTrialRequest,
    AutomationTrialResponse,
    TrialBoardCardAction,
    TrialConditionResult,
    TrialCreateRecordAction,
    TrialDateInfo,
    TrialDateStatus,
    TrialNotifyAction,
    TrialNotifyRecipient,
    TrialPlannedAction,
    TrialPostAction,
    TrialRefusal,
    TrialSetFieldAction,
)
from app.systems.sandbox.calculated import clock, formulas, settle_effects
from app.systems.sandbox.fields.condition_types import DATE_TYPES
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record


def _json_safe(value: Any) -> JsonValue:
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, Mapping):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    return str(value)


def resolve_trial_record(
    db: Session,
    module: Module,
    payload: AutomationTrialRequest,
    *,
    headers: Mapping[str, str],
) -> Record | None:
    """Load the target record for a trial, or enforce 422 record_required unless scheduled."""

    if payload.record_id is not None:
        record = db.get(Record, payload.record_id)
        if (
            record is None
            or record.org_id != module.org_id
            or record.module_id != module.id
            or record.is_deleted
            or record.deleted_at is not None
        ):
            raise HTTPException(404, detail="Record not found", headers=dict(headers))
        return record
    if payload.automation.when_kind != "schedule":
        raise HTTPException(
            422,
            detail={
                "code": "record_required",
                "message": "Select a record to try this automation",
            },
            headers=dict(headers),
        )
    return None


def _map_planned_action(item: PlannedAction) -> TrialPlannedAction:
    detail = item.detail
    if item.kind == "set_field":
        if item.outcome == "applied":
            from_val = _json_safe(detail.get("from"))
            to_val = _json_safe(detail.get("to"))
        elif item.outcome == "unchanged":
            val = _json_safe(detail.get("value"))
            from_val = val
            to_val = val
        else:
            from_val = None
            to_val = None
        return TrialSetFieldAction(
            index=item.index,
            field_id=UUID(str(detail["field_id"])),
            from_value=from_val,
            to=to_val,
            outcome=item.outcome,
            reason=str(detail["reason"]) if detail.get("reason") is not None else None,
        )
    if item.kind == "create_record":
        raw_values = detail.get("values") or {}
        values: dict[str, JsonValue] = (
            {str(k): _json_safe(v) for k, v in raw_values.items()}
            if isinstance(raw_values, Mapping)
            else {}
        )
        raw_link = detail.get("link_field_id")
        return TrialCreateRecordAction(
            index=item.index,
            module_id=UUID(str(detail["module_id"])),
            link_field_id=UUID(str(raw_link)) if raw_link is not None else None,
            values=values,
            outcome=item.outcome,
        )
    if item.kind == "notify":
        recipients = [
            TrialNotifyRecipient(id=UUID(str(entry["id"])), name=str(entry.get("name", "")))
            for entry in (detail.get("recipients") or ())
            if isinstance(entry, Mapping)
        ]
        return TrialNotifyAction(
            index=item.index,
            recipient_count=int(detail.get("recipient_count", 0)),
            recipients=recipients,
            message=str(detail.get("message", "")),
            outcome=item.outcome,
        )
    if item.kind == "post":
        return TrialPostAction(
            index=item.index,
            channel_name=str(detail.get("channel_name", "")),
            message=str(detail.get("message", "")),
            outcome=item.outcome,
        )
    if item.kind == "board_card":
        raw_stage = detail.get("stage_name")
        raw_desc = detail.get("description")
        return TrialBoardCardAction(
            index=item.index,
            stage_name=str(raw_stage) if raw_stage is not None else None,
            title=str(detail.get("title", "")),
            description=str(raw_desc) if raw_desc is not None else None,
            outcome=item.outcome,
        )
    raise ValueError(f"Unsupported planned action kind: {item.kind}")


def _map_refusals(plan: ActionPlan) -> list[TrialRefusal]:
    refusals: list[TrialRefusal] = []
    if plan.refusal is not None:
        refusals.append(
            TrialRefusal(
                index=plan.refusal.index,
                code=plan.refusal.code,
                message=plan.refusal.message,
            )
        )
    if plan.failure is not None:
        refusals.append(
            TrialRefusal(
                index=plan.failure.index,
                code="action_failed",
                message=plan.failure.message,
            )
        )
    return refusals


def _who_trial_context(
    db: Session,
    conditions: list[dict[str, Any]],
    actor: User | None,
) -> tuple[UUID | None, str | None]:
    has_who = any(isinstance(cond, Mapping) and "who" in cond for cond in conditions)
    if actor is not None:
        return actor.id, user_display_name(actor.display_name, actor.username) if has_who else None
    person = (
        get_audit_context(db).performed_by
        if isinstance(getattr(db, "info", None), dict)
        else None
    )
    if not has_who or person is None:
        return person, None
    user = db.get(User, person)
    return person, user_display_name(user.display_name, user.username) if user is not None else None


def _date_trial_info(
    db: Session,
    *,
    module: Module,
    rule: Automation,
    record: Record,
    fields_by_id: Mapping[UUID, Field],
    automation_id: UUID | None,
) -> TrialDateInfo | None:
    if (
        rule.when_kind != "date-reached"
        or rule.when_field_id is None
        or rule.when_offset_days is None
    ):
        return None
    when_field = fields_by_id.get(rule.when_field_id)
    zone = clock.organization_zone(db)
    date_val = (
        formulas.operand_date(
            record.data.get(str(rule.when_field_id)),
            when_field.type,
            zone,
        )
        if when_field is not None
        and not when_field.is_deleted
        and when_field.type in DATE_TYPES
        else None
    )
    if date_val is None:
        return TrialDateInfo(field_id=rule.when_field_id, value=None, target=None, status=None)
    due_on = target_date(date_val, rule.when_offset_days)
    if due_on is None:
        return TrialDateInfo(
            field_id=rule.when_field_id, value=date_val.isoformat(), target=None, status=None
        )
    today = clock.organization_today(db)
    status: TrialDateStatus
    mark: AutomationDateMark | None = None
    if automation_id is not None:
        saved = db.scalar(
            select(Automation.id).where(
                Automation.id == automation_id,
                Automation.org_id == module.org_id,
                Automation.module_id == module.id,
                Automation.is_deleted.is_(False),
            )
        )
        if saved is not None:
            mark = db.get(AutomationDateMark, (module.org_id, automation_id, record.id))
    if mark is not None and mark.target_on == due_on:
        status = "ran"
    elif due_on > today:
        status = "waiting"
    else:
        status = "due"
    return TrialDateInfo(
        field_id=rule.when_field_id,
        value=date_val.isoformat(),
        target=due_on.isoformat(),
        status=status,
    )


def run_automation_trial(
    db: Session,
    *,
    module: Module,
    record: Record | None,
    draft: AutomationCreateRequest,
    validated: Mapping[str, Any],
    actor: User | None = None,
    automation_id: UUID | None = None,
) -> AutomationTrialResponse:
    """Evaluate conditions and read-only action plan for an unsaved automation draft."""

    rule = Automation(
        org_id=module.org_id,
        module_id=module.id,
        name=draft.name,
        when_kind=validated["when_kind"],
        when_field_id=validated["when_field_id"],
        when_condition=validated["when_condition"],
        when_offset_days=validated.get("when_offset_days"),
        schedule=validated.get("schedule"),
        match=draft.match,
        conditions=list(validated["conditions"]),
        actions=list(validated["actions"]),
    )
    if rule.when_kind == "schedule":
        zone = clock.organization_zone(db)
        now = cast(datetime, getattr(clock, "utc_now", utc_now)())
        next_runs = next_occurrences(rule.schedule or {}, zone, now, count=3)
        plan = plan_scheduled_actions(db, rule, owner_department_id=module.department_id)
        return AutomationTrialResponse(
            when="not_evaluated",
            conditions_met=True,
            conditions=[],
            actions=[_map_planned_action(item) for item in plan.actions],
            refusals=_map_refusals(plan),
            who_as=None,
            date=None,
            next_runs=next_runs,
        )

    assert record is not None
    fields_by_id = {
        field.id: field
        for field in db.scalars(select(Field).where(Field.module_id == module.id)).all()
    }
    date_info = _date_trial_info(
        db,
        module=module,
        rule=rule,
        record=record,
        fields_by_id=fields_by_id,
        automation_id=automation_id,
    )
    own_calc_ids = [
        f.id
        for f in fields_by_id.values()
        if not f.is_deleted
        and f.type == FieldType.CALCULATED
        and f.config.get("repair") is None
    ]
    own_calculated = (
        settle_effects.calculated_values(db, record.org_id, [record.id], own_calc_ids).get(
            record.id, {}
        )
        if own_calc_ids
        else {}
    )
    person, who_as = _who_trial_context(db, rule.conditions, actor)
    conditions_met, cond_details = evaluate_conditions_with_details(
        db,
        rule,
        record,
        fields_by_id,
        own_calculated=own_calculated,
        lock_targets=False,
        who=WhoFacts(person=person, people=record.data),
    )
    conditions = [
        TrialConditionResult(
            index=item["index"],
            met=item["met"],
            left_value=_json_safe(item.get("left_value")),
            reason=item.get("reason"),
        )
        for item in cond_details
    ]
    if not conditions_met:
        return AutomationTrialResponse(
            when="not_evaluated",
            conditions_met=False,
            conditions=conditions,
            actions=[],
            refusals=[],
            who_as=who_as,
            date=date_info,
            next_runs=None,
        )

    plan = plan_actions(
        db,
        rule,
        record,
        fields_by_id,
        owner_department_id=module.department_id,
        own_calculated=own_calculated,
        source_module=module,
    )
    return AutomationTrialResponse(
        when="not_evaluated",
        conditions_met=True,
        conditions=conditions,
        actions=[_map_planned_action(item) for item in plan.actions],
        refusals=_map_refusals(plan),
        who_as=who_as,
        date=date_info,
        next_runs=None,
    )
