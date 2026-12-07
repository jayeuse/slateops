"""Read-only automation draft trial orchestration and response mapping (spec 5, AC-12, AC-E7)."""

from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from typing import Any
from uuid import UUID

from pydantic import JsonValue
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.access.users.models import User
from app.systems.manage.audit.context import get_audit_context
from app.systems.sandbox.automations.conditions import WhoFacts, evaluate_conditions_with_details
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.automations.plan import plan_actions
from app.systems.sandbox.automations.plan_types import ActionPlan, PlannedAction
from app.systems.sandbox.automations.schemas import (
    AutomationCreateRequest,
    AutomationTrialResponse,
    TrialBoardCardAction,
    TrialConditionResult,
    TrialCreateRecordAction,
    TrialNotifyAction,
    TrialNotifyRecipient,
    TrialPlannedAction,
    TrialPostAction,
    TrialRefusal,
    TrialSetFieldAction,
)
from app.systems.sandbox.calculated import settle_effects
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
        return TrialCreateRecordAction(
            index=item.index,
            module_id=UUID(str(detail["module_id"])),
            link_field_id=UUID(str(detail["link_field_id"])),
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
        return actor.id, (actor.display_name or actor.username) if has_who else None
    person = (
        get_audit_context(db).performed_by
        if isinstance(getattr(db, "info", None), dict)
        else None
    )
    if not has_who or person is None:
        return person, None
    user = db.get(User, person)
    return person, (user.display_name or user.username) if user is not None else None


def run_automation_trial(
    db: Session,
    *,
    module: Module,
    record: Record,
    draft: AutomationCreateRequest,
    validated: Mapping[str, Any],
    actor: User | None = None,
) -> AutomationTrialResponse:
    """Evaluate conditions and read-only action plan for an unsaved automation draft."""

    rule = Automation(
        org_id=module.org_id,
        module_id=module.id,
        name=draft.name,
        when_kind=validated["when_kind"],
        when_field_id=validated["when_field_id"],
        when_condition=validated["when_condition"],
        match=draft.match,
        conditions=list(validated["conditions"]),
        actions=list(validated["actions"]),
    )
    fields_by_id = {
        field.id: field
        for field in db.scalars(select(Field).where(Field.module_id == module.id)).all()
    }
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
    )
