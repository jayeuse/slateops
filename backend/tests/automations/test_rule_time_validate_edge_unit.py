"""Save-time refusals for schedule shapes and recordless parts (spec 6.1, 6.3)."""

from __future__ import annotations

from typing import Any

import pytest
from fastapi import HTTPException
from uuid6 import uuid7

from app.systems.sandbox.automations import validate_time
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.automations.schemas import (
    AutomationCreateRequest,
    AutomationUpdateRequest,
)
from app.systems.sandbox.fields.models import Field, FieldType

MONTH_DAYS_MESSAGE = "Choose 1 to 28, or Last day, so the rule runs every month"
TEMPLATE_MESSAGE = "Templates on a schedule cannot reference fields"


def _action(**overrides: Any) -> dict[str, Any]:
    return {
        "kind": "post",
        "conversation_id": str(uuid7()),
        "message": "Hi",
        **overrides,
    }


def _payload(**overrides: Any) -> AutomationCreateRequest:
    base: dict[str, Any] = {
        "name": "Rule",
        "when_kind": "schedule",
        "schedule": {"cadence": "daily", "time": "08:00"},
        "actions": [_action()],
    }
    return AutomationCreateRequest.model_validate({**base, **overrides})


def _refusal(
    payload: AutomationCreateRequest,
    fields: list[Field] | None = None,
    *,
    reason: str,
    message: str,
) -> HTTPException:
    own_fields = fields or []
    with pytest.raises(HTTPException) as refused:
        validate_time.validate_time_rule(
            payload=payload,
            own_fields=own_fields,
            own_fields_by_id={str(field.id): field for field in own_fields},
        )
    assert refused.value.status_code == 422
    assert refused.value.detail["code"] == "automation_invalid"
    assert refused.value.detail["reason"] == reason
    assert refused.value.detail["message"] == message
    return refused.value


def test_schedule_spec_refuses_conflicting_cadence_parts() -> None:
    """Each cadence refuses the parts that belong to another cadence."""

    daily_refused = _refusal(
        _payload(schedule={"cadence": "daily", "time": "08:00", "month_days": [15]}),
        reason="schedule_invalid",
        message="Daily schedule does not take month_days",
    )
    assert daily_refused.detail["path"] == "schedule.month_days"

    weekly_refused = _refusal(
        _payload(schedule={"cadence": "weekly", "time": "08:00", "weekday": 1, "month_days": [15]}),
        reason="schedule_invalid",
        message="Weekly schedule does not take month_days",
    )
    assert weekly_refused.detail["path"] == "schedule.month_days"

    monthly_weekday = _refusal(
        _payload(
            schedule={"cadence": "monthly", "time": "08:00", "weekday": 1, "month_days": [15]}
        ),
        reason="schedule_invalid",
        message="Monthly schedule does not take weekday",
    )
    assert monthly_weekday.detail["path"] == "schedule.weekday"

    monthly_missing = _refusal(
        _payload(schedule={"cadence": "monthly", "time": "08:00"}),
        reason="schedule_invalid",
        message=MONTH_DAYS_MESSAGE,
    )
    assert monthly_missing.detail["path"] == "schedule.month_days"

    too_many = _refusal(
        _payload(
            schedule={
                "cadence": "monthly",
                "time": "08:00",
                "month_days": list(range(1, 29)) + ["last"] * 5,
            }
        ),
        reason="schedule_invalid",
        message=MONTH_DAYS_MESSAGE,
    )
    assert too_many.detail["path"] == "schedule.month_days"

    duplicates = _refusal(
        _payload(schedule={"cadence": "monthly", "time": "08:00", "month_days": [15, 15]}),
        reason="schedule_invalid",
        message="Month days must be distinct",
    )
    assert duplicates.detail["message"] == "Month days must be distinct"

    out_of_range = _refusal(
        _payload(schedule={"cadence": "monthly", "time": "08:00", "month_days": [29]}),
        reason="schedule_invalid",
        message=MONTH_DAYS_MESSAGE,
    )
    assert out_of_range.detail["message"] == (
        "Choose 1 to 28, or Last day, so the rule runs every month"
    )

    offset, normalized = validate_time.validate_time_rule(
        payload=_payload(schedule={"cadence": "weekly", "time": "09:30", "weekday": 2}),
        own_fields=[],
        own_fields_by_id={},
    )
    assert offset is None
    assert normalized == {"cadence": "weekly", "time": "09:30", "weekday": 2}


@pytest.mark.parametrize(
    "schedule,path,message",
    [
        (
            {"cadence": "daily", "time": "24:00"},
            "schedule.time",
            "Schedule time must be HH:MM (00:00 to 23:59)",
        ),
        (
            {"cadence": "daily", "time": "08:00", "weekday": 1},
            "schedule.weekday",
            "Daily schedule does not take weekday",
        ),
        *(
            (
                {"cadence": "weekly", "time": "08:00", "weekday": weekday},
                "schedule.weekday",
                "Weekly schedule weekday must be 1 (Monday) to 7 (Sunday)",
            )
            for weekday in (None, 0, 8)
        ),
        *(
            (
                {"cadence": "monthly", "time": "08:00", "month_days": [day]},
                "schedule.month_days",
                MONTH_DAYS_MESSAGE,
            )
            for day in (0, 29, 30, 31)
        ),
    ],
)
def test_schedule_spec_refuses_a_time_or_day_out_of_range(
    schedule: dict[str, Any], path: str, message: str
) -> None:
    refused = _refusal(_payload(schedule=schedule), reason="schedule_invalid", message=message)

    assert refused.detail["path"] == path


@pytest.mark.parametrize(
    "schedule,normalized",
    [
        ({"cadence": "daily", "time": "00:00"}, {"cadence": "daily", "time": "00:00"}),
        ({"cadence": "daily", "time": "23:59"}, {"cadence": "daily", "time": "23:59"}),
        (
            {"cadence": "weekly", "time": "08:00", "weekday": 1},
            {"cadence": "weekly", "time": "08:00", "weekday": 1},
        ),
        (
            {"cadence": "weekly", "time": "08:00", "weekday": 7},
            {"cadence": "weekly", "time": "08:00", "weekday": 7},
        ),
        (
            {"cadence": "monthly", "time": "08:00", "month_days": [1, 28, "last"]},
            {"cadence": "monthly", "time": "08:00", "month_days": [1, 28, "last"]},
        ),
    ],
)
def test_schedule_spec_keeps_the_first_and_last_valid_values(
    schedule: dict[str, Any], normalized: dict[str, Any]
) -> None:
    assert validate_time.validate_time_rule(
        payload=_payload(schedule=schedule), own_fields=[], own_fields_by_id={}
    ) == (None, normalized)


CREATE_RECORD = {"kind": "create_record", "module_id": str(uuid7()), "values": []}


@pytest.mark.parametrize(
    "parts,path,message",
    [
        (
            {"conditions": [{"left": "1", "operator": "=", "right": {"literal": 1}}]},
            "conditions[0]",
            "A scheduled rule has no record, so it cannot have conditions",
        ),
        (
            {
                "actions": [
                    {"kind": "set_field", "field_id": str(uuid7()), "value": {"literal": "Done"}}
                ]
            },
            "actions[0]",
            "Set field is not available on a schedule",
        ),
        (
            {"actions": [{**CREATE_RECORD, "link_field_id": str(uuid7())}]},
            "actions[0].link_field_id",
            "Create record on a schedule cannot link to a source record",
        ),
        (
            {
                "actions": [
                    {
                        **CREATE_RECORD,
                        "values": [
                            {"field_id": str(uuid7()), "value": {"literal": "Run payroll"}},
                            {"field_id": str(uuid7()), "value": {"copy": str(uuid7())}},
                        ],
                    }
                ]
            },
            "actions[0].values[1].value",
            "Create record on a schedule supports fixed values only",
        ),
        (
            {"actions": [{"kind": "notify", "user_field_ids": [str(uuid7())], "message": "Hi"}]},
            "actions[0].user_field_ids",
            "Notify on a schedule cannot use a user field",
        ),
        (
            {"actions": [_action(), _action(message="Product {Expiry}")]},
            "actions[1].message",
            TEMPLATE_MESSAGE,
        ),
        (
            {"actions": [{"kind": "board_card", "title": "Card {Expiry}"}]},
            "actions[0].title",
            TEMPLATE_MESSAGE,
        ),
    ],
)
def test_recordless_schedule_refuses_each_part_that_needs_a_record(
    parts: dict[str, Any], path: str, message: str
) -> None:
    refused = _refusal(_payload(**parts), reason="needs_record", message=message)

    assert refused.detail["path"] == path


def test_recordless_schedule_refuses_notify_and_board_tokens() -> None:
    """Templates on a schedule cannot reference a field, on any action part."""

    notify = _payload(
        actions=[
            {
                "kind": "notify",
                "user_ids": [str(uuid7())],
                "message": "Hi {Expiry}",
            }
        ]
    )
    notify_refused = _refusal(
        notify,
        reason="needs_record",
        message=TEMPLATE_MESSAGE,
    )
    assert notify_refused.detail["path"] == "actions[0].message"
    assert notify_refused.detail["reason"] == "needs_record"

    board = _payload(
        actions=[
            {
                "kind": "board_card",
                "title": "Release",
                "description": "For {Expiry}",
            }
        ]
    )
    board_refused = _refusal(
        board,
        reason="needs_record",
        message=TEMPLATE_MESSAGE,
    )
    assert board_refused.detail["path"] == "actions[0].description"


def test_template_token_probe_treats_a_malformed_template_as_plain() -> None:
    """A malformed template is not a field token; the later template check owns it."""

    assert validate_time._has_template_token("{") is False
    assert validate_time._has_template_token("{Expiry}") is True


def test_when_shape_refuses_parts_from_another_kind() -> None:
    """Offset, schedule, field, and condition are refused on the wrong When kind."""

    expiry = Field(
        id=uuid7(),
        org_id=uuid7(),
        module_id=uuid7(),
        name="Expiry",
        type=FieldType.DATE,
        required=False,
        position=0,
        config={},
    )
    offset = _refusal(
        _payload(when_kind="record-created", schedule=None, when_offset_days=1),
        reason="expression_invalid",
        message="record-created automations do not take when_offset_days",
    )
    assert offset.detail["path"] == "when_offset_days"

    stray_schedule = _refusal(
        _payload(when_kind="record-created", schedule={"cadence": "daily", "time": "08:00"}),
        reason="expression_invalid",
        message="record-created automations do not take schedule",
    )
    assert stray_schedule.detail["path"] == "schedule"

    no_field = _refusal(
        _payload(when_kind="date-reached", schedule=None, when_offset_days=0),
        reason="field_unavailable",
        message="date-reached automations require when_field_id",
    )
    assert no_field.detail["path"] == "when_field_id"

    date_condition = _refusal(
        _payload(
            when_kind="date-reached",
            schedule=None,
            when_field_id=str(expiry.id),
            when_offset_days=0,
            when_condition={"left": "1", "operator": "=", "right": {"literal": 1}},
        ),
        [expiry],
        reason="expression_invalid",
        message="date-reached automations do not take when_condition",
    )
    assert date_condition.detail["path"] == "when_condition"

    schedule_field = _refusal(
        _payload(when_field_id=str(uuid7())),
        reason="field_unavailable",
        message="schedule automations do not take when_field_id",
    )
    assert schedule_field.detail["path"] == "when_field_id"

    schedule_condition = _refusal(
        _payload(when_condition={"left": "1", "operator": "=", "right": {"literal": 1}}),
        reason="expression_invalid",
        message="schedule automations do not take when_condition",
    )
    assert schedule_condition.detail["path"] == "when_condition"

    missing_schedule = _refusal(
        _payload(schedule=None),
        reason="schedule_invalid",
        message="schedule automations require schedule",
    )
    assert missing_schedule.detail["path"] == "schedule"


def test_merge_when_update_honors_explicit_condition_and_schedule_fields() -> None:
    """A PATCH that names when_condition or schedule keeps what the request sent."""

    condition = {"left": "1", "operator": "=", "right": {"literal": 1}}
    base_rule = Automation(
        org_id=uuid7(),
        module_id=uuid7(),
        added_by_department_id=None,
        name="Rule",
        when_kind="threshold-crossed",
        when_field_id=None,
        when_condition=condition,
        when_offset_days=None,
        schedule=None,
        match="all",
        conditions=[],
        actions=[],
    )
    update = AutomationUpdateRequest.model_validate({"when_condition": condition})
    merged = validate_time.merge_when_update(update, base_rule)
    assert merged["when_condition"] == update.when_condition
    assert merged["when_condition"] is not None

    schedule = {"cadence": "weekly", "time": "08:00", "weekday": 2}
    schedule_rule = Automation(
        org_id=uuid7(),
        module_id=uuid7(),
        added_by_department_id=None,
        name="Rule",
        when_kind="schedule",
        when_field_id=None,
        when_condition=None,
        when_offset_days=None,
        schedule={"cadence": "daily", "time": "08:00"},
        match="all",
        conditions=[],
        actions=[],
    )
    schedule_update = AutomationUpdateRequest.model_validate({"schedule": schedule})
    schedule_merged = validate_time.merge_when_update(schedule_update, schedule_rule)
    assert schedule_merged["schedule"] == schedule_update.schedule
