"""Save-time validation for date-reached and scheduled rules (spec 3.4, 5.1, 6.1, 6.3)."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import Any

from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.automations.schemas import (
    AutomationConditionInput,
    AutomationCreateRequest,
    AutomationUpdateRequest,
    BoardCardActionInput,
    CreateRecordActionInput,
    LiteralValueSpec,
    NotifyActionInput,
    PostActionInput,
    ScheduleSpec,
    SetFieldActionInput,
)
from app.systems.sandbox.automations.templates import TemplateInvalidError, parse_template
from app.systems.sandbox.automations.validate_actions import automation_invalid, available_field
from app.systems.sandbox.calculated.formulas import time_based_ids
from app.systems.sandbox.fields.condition_types import DATE_TYPES
from app.systems.sandbox.fields.models import Field

_TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
_MONTH_DAYS_MSG = "Choose 1 to 28, or Last day, so the rule runs every month"


def _has_template_token(text: str) -> bool:
    try:
        return any(part.is_token for part in parse_template(text))
    except TemplateInvalidError:
        return False


def _validate_schedule_spec(schedule: ScheduleSpec) -> dict[str, Any]:
    if not _TIME_RE.match(schedule.time):
        raise automation_invalid(
            "Schedule time must be HH:MM (00:00 to 23:59)",
            path="schedule.time",
            reason="schedule_invalid",
        )
    if schedule.cadence == "daily":
        if schedule.weekday is not None:
            raise automation_invalid(
                "Daily schedule does not take weekday",
                path="schedule.weekday",
                reason="schedule_invalid",
            )
        if schedule.month_days is not None:
            raise automation_invalid(
                "Daily schedule does not take month_days",
                path="schedule.month_days",
                reason="schedule_invalid",
            )
        return {"cadence": "daily", "time": schedule.time}
    if schedule.cadence == "weekly":
        if schedule.month_days is not None:
            raise automation_invalid(
                "Weekly schedule does not take month_days",
                path="schedule.month_days",
                reason="schedule_invalid",
            )
        if (
            schedule.weekday is None
            or isinstance(schedule.weekday, bool)
            or not (1 <= schedule.weekday <= 7)
        ):
            raise automation_invalid(
                "Weekly schedule weekday must be 1 (Monday) to 7 (Sunday)",
                path="schedule.weekday",
                reason="schedule_invalid",
            )
        return {"cadence": "weekly", "time": schedule.time, "weekday": schedule.weekday}

    if schedule.weekday is not None:
        raise automation_invalid(
            "Monthly schedule does not take weekday",
            path="schedule.weekday",
            reason="schedule_invalid",
        )
    days = schedule.month_days
    if not days or len(days) > 31:
        raise automation_invalid(
            _MONTH_DAYS_MSG, path="schedule.month_days", reason="schedule_invalid"
        )
    for item in days:
        if item == "last":
            continue
        if isinstance(item, bool) or not isinstance(item, int) or not (1 <= item <= 28):
            raise automation_invalid(
                _MONTH_DAYS_MSG, path="schedule.month_days", reason="schedule_invalid"
            )
    if len(set(days)) != len(days):
        raise automation_invalid(
            "Month days must be distinct", path="schedule.month_days", reason="schedule_invalid"
        )
    return {"cadence": "monthly", "time": schedule.time, "month_days": list(days)}


def _validate_schedule_recordless(payload: AutomationCreateRequest) -> None:
    if payload.conditions:
        raise automation_invalid(
            "A scheduled rule has no record, so it cannot have conditions",
            path="conditions[0]",
            reason="needs_record",
        )
    for idx, action in enumerate(payload.actions):
        prefix = f"actions[{idx}]"
        if isinstance(action, SetFieldActionInput):
            raise automation_invalid(
                "Set field is not available on a schedule", path=prefix, reason="needs_record"
            )
        if isinstance(action, CreateRecordActionInput):
            if action.link_field_id is not None:
                raise automation_invalid(
                    "Create record on a schedule cannot link to a source record",
                    path=f"{prefix}.link_field_id",
                    reason="needs_record",
                )
            for val_idx, entry in enumerate(action.values):
                if not isinstance(entry.value, LiteralValueSpec):
                    raise automation_invalid(
                        "Create record on a schedule supports fixed values only",
                        path=f"{prefix}.values[{val_idx}].value",
                        reason="needs_record",
                    )
        elif isinstance(action, NotifyActionInput):
            if action.user_field_ids:
                raise automation_invalid(
                    "Notify on a schedule cannot use a user field",
                    path=f"{prefix}.user_field_ids",
                    reason="needs_record",
                )
            if _has_template_token(action.message):
                raise automation_invalid(
                    "Templates on a schedule cannot reference fields",
                    path=f"{prefix}.message",
                    reason="needs_record",
                )
        elif isinstance(action, PostActionInput):
            if _has_template_token(action.message):
                raise automation_invalid(
                    "Templates on a schedule cannot reference fields",
                    path=f"{prefix}.message",
                    reason="needs_record",
                )
        elif isinstance(action, BoardCardActionInput):
            if _has_template_token(action.title):
                raise automation_invalid(
                    "Templates on a schedule cannot reference fields",
                    path=f"{prefix}.title",
                    reason="needs_record",
                )
            if action.description and _has_template_token(action.description):
                raise automation_invalid(
                    "Templates on a schedule cannot reference fields",
                    path=f"{prefix}.description",
                    reason="needs_record",
                )


def validate_time_rule(
    *,
    payload: AutomationCreateRequest,
    own_fields: Sequence[Field],
    own_fields_by_id: Mapping[str, Field],
) -> tuple[int | None, dict[str, Any] | None]:
    """Validate time-rule When shapes, time-based When fields, and recordless schedule parts."""

    if payload.when_kind != "date-reached" and payload.when_offset_days is not None:
        raise automation_invalid(
            f"{payload.when_kind} automations do not take when_offset_days",
            path="when_offset_days",
            reason="expression_invalid",
        )
    if payload.when_kind != "schedule" and payload.schedule is not None:
        raise automation_invalid(
            f"{payload.when_kind} automations do not take schedule",
            path="schedule",
            reason="expression_invalid",
        )
    if (
        payload.when_kind in {"field-changed", "threshold-crossed"}
        and payload.when_field_id is not None
    ):
        field = available_field(own_fields_by_id, payload.when_field_id, path="when_field_id")
        if str(field.id) in time_based_ids(own_fields):
            raise automation_invalid(
                f'{{{field.name}}} changes every day. Use "A date is reached" instead.',
                path="when_field_id",
                reason="when_time_based",
            )
        return None, None
    if payload.when_kind == "date-reached":
        if payload.when_field_id is None:
            raise automation_invalid(
                "date-reached automations require when_field_id",
                path="when_field_id",
                reason="field_unavailable",
            )
        field = available_field(own_fields_by_id, payload.when_field_id, path="when_field_id")
        if field.type not in DATE_TYPES:
            raise automation_invalid(
                f"{field.name} must be a stored date or datetime field",
                path="when_field_id",
                reason="not_a_date",
            )
        if payload.when_condition is not None:
            raise automation_invalid(
                "date-reached automations do not take when_condition",
                path="when_condition",
                reason="expression_invalid",
            )
        if payload.when_offset_days is None or not (-365 <= payload.when_offset_days <= 365):
            raise automation_invalid(
                "when_offset_days must be between -365 and 365",
                path="when_offset_days",
                reason="offset_out_of_range",
            )
        return payload.when_offset_days, None
    if payload.when_kind == "schedule":
        if payload.when_field_id is not None:
            raise automation_invalid(
                "schedule automations do not take when_field_id",
                path="when_field_id",
                reason="field_unavailable",
            )
        if payload.when_condition is not None:
            raise automation_invalid(
                "schedule automations do not take when_condition",
                path="when_condition",
                reason="expression_invalid",
            )
        if payload.schedule is None:
            raise automation_invalid(
                "schedule automations require schedule",
                path="schedule",
                reason="schedule_invalid",
            )
        normalized_schedule = _validate_schedule_spec(payload.schedule)
        _validate_schedule_recordless(payload)
        return None, normalized_schedule
    return None, None


def merge_when_update(payload: AutomationUpdateRequest, rule: Automation) -> dict[str, Any]:
    """Combine PATCH When fields with the existing rule before full validation."""

    next_kind = payload.when_kind if payload.when_kind is not None else rule.when_kind
    if "when_field_id" in payload.model_fields_set:
        next_field_id = payload.when_field_id
    elif payload.when_kind in {"record-created", "schedule"}:
        next_field_id = None
    else:
        next_field_id = rule.when_field_id

    if "when_condition" in payload.model_fields_set:
        next_condition: AutomationConditionInput | dict[str, Any] | None = payload.when_condition
    elif payload.when_kind is not None and payload.when_kind != "threshold-crossed":
        next_condition = None
    else:
        next_condition = rule.when_condition

    if "when_offset_days" in payload.model_fields_set:
        next_offset = payload.when_offset_days
    elif payload.when_kind is not None and payload.when_kind != "date-reached":
        next_offset = None
    else:
        next_offset = rule.when_offset_days

    if "schedule" in payload.model_fields_set:
        next_schedule: ScheduleSpec | dict[str, Any] | None = payload.schedule
    elif payload.when_kind is not None and payload.when_kind != "schedule":
        next_schedule = None
    else:
        next_schedule = rule.schedule

    return {
        "when_kind": next_kind,
        "when_field_id": next_field_id,
        "when_condition": next_condition,
        "when_offset_days": next_offset,
        "schedule": next_schedule,
    }
