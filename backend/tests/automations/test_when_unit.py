"""Unit tests for automation When matching (spec 3.2, no DB)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from uuid6 import uuid7

from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.automations.when import when_matches
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent, TriggerEventState

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f3001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f3002")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000f3003")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _field(
    field_id: UUID,
    name: str,
    field_type: FieldType = FieldType.NUMBER,
    *,
    config: dict[str, Any] | None = None,
) -> Field:
    return Field(
        id=field_id,
        org_id=ORG_ID,
        module_id=MODULE_ID,
        name=name,
        type=field_type,
        required=False,
        position=0,
        is_deleted=False,
        config=config or {},
        created_at=NOW,
        updated_at=NOW,
    )


def _rule(
    *,
    when_kind: str,
    when_field_id: UUID | None = None,
    when_condition: dict[str, Any] | None = None,
) -> Automation:
    return Automation(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        added_by_department_id=DEPT_ID,
        name="Rule",
        enabled=True,
        when_kind=when_kind,
        when_field_id=when_field_id,
        when_condition=when_condition,
        match="all",
        conditions=[],
        actions=[{"kind": "set_field", "field_id": str(uuid7()), "value": {"literal": 1}}],
        repair=None,
        position=0,
        is_deleted=False,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )


def _event(
    event_kind: str,
    *,
    changed: list[str] | None = None,
    values: dict[str, Any] | None = None,
    previous: dict[str, Any] | None = None,
) -> RecordTriggerEvent:
    return RecordTriggerEvent(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        record_id=uuid7() if event_kind != "schedule" else None,
        event_kind=event_kind,
        changed_field_ids=changed or [],
        values=values or {},
        previous_values=previous or {},
        depth=0,
        action_budget=100,
        state=TriggerEventState.RUNNING,
        attempt_count=1,
        next_attempt_at=NOW,
    )


@pytest.mark.parametrize(
    ("when_kind", "field_offset", "event_kind", "changed", "expected"),
    [
        ("record-created", None, "record-created", [], True),
        ("record-created", None, "field-changed", ["f1"], False),
        ("record-created", None, "schedule", [], False),
        ("field-changed", None, "field-changed", ["f1"], True),
        ("field-changed", None, "record-created", [], False),
        ("field-changed", "match", "field-changed", ["match"], True),
        ("field-changed", "match", "field-changed", ["other"], False),
        ("field-changed", "match", "schedule", ["match"], False),
        ("date-reached", "match", "record-created", [], False),
        ("date-reached", "match", "field-changed", ["match"], False),
        ("schedule", None, "record-created", [], False),
        ("schedule", None, "field-changed", ["f1"], False),
        ("record-created", None, "daily-check", [], False),
        ("record-created", None, "date-reached", [], False),
        ("record-created", None, "rule-schedule", [], False),
        ("field-changed", None, "daily-check", ["f1"], False),
        ("field-changed", None, "date-reached", ["f1"], False),
        ("field-changed", None, "rule-schedule", ["f1"], False),
    ],
)
def test_when_matches_created_and_field_changed(
    when_kind: str,
    field_offset: str | None,
    event_kind: str,
    changed: list[str],
    expected: bool,
) -> None:
    target_id = uuid7()
    when_field_id = target_id if field_offset == "match" else None
    changed_ids = [str(target_id) if item == "match" else item for item in changed]
    rule = _rule(when_kind=when_kind, when_field_id=when_field_id)
    event = _event(event_kind, changed=changed_ids)

    assert when_matches(event, rule, {}) is expected


def test_threshold_crossed_matches_once_per_crossing_including_calculated_fields() -> None:
    budget_id = uuid7()
    remaining_id = uuid7()
    fields = {
        budget_id: _field(budget_id, "Budget", FieldType.NUMBER),
        remaining_id: _field(
            remaining_id,
            "Remaining",
            FieldType.CALCULATED,
            config={"kind": "rollup", "result_type": "decimal"},
        ),
    }
    cond = {
        "left": f"{{f:{remaining_id}}}",
        "operator": "<",
        "right": f"{{f:{budget_id}}} * 0.1",
    }
    rule = _rule(
        when_kind="threshold-crossed",
        when_field_id=remaining_id,
        when_condition=cond,
    )

    # Crosses from 200 to 50 (< 10% of 1000 = 100): matches.
    crossing = _event(
        "field-changed",
        changed=[str(remaining_id)],
        values={str(budget_id): 1000, str(remaining_id): "50"},
        previous={str(budget_id): 1000, str(remaining_id): "200"},
    )
    assert when_matches(crossing, rule, fields) is True

    # Next save keeps Remaining below 100 (50 -> 20): does NOT match again.
    already_below = _event(
        "field-changed",
        changed=[str(remaining_id)],
        values={str(budget_id): 1000, str(remaining_id): "20"},
        previous={str(budget_id): 1000, str(remaining_id): "50"},
    )
    assert when_matches(already_below, rule, fields) is False

    # Previous value missing (null) and new value < 100: matches.
    from_null = _event(
        "field-changed",
        changed=[str(remaining_id)],
        values={str(budget_id): 1000, str(remaining_id): "50"},
        previous={str(budget_id): 1000},
    )
    assert when_matches(from_null, rule, fields) is True

    # Unrelated field changed: does not match.
    other_change = _event(
        "field-changed",
        changed=[str(budget_id)],
        values={str(budget_id): 1000, str(remaining_id): "50"},
        previous={str(budget_id): 2000, str(remaining_id): "200"},
    )
    assert when_matches(other_change, rule, fields) is False

    # Malformed threshold rule without condition never crashes or matches.
    broken = _rule(when_kind="threshold-crossed", when_field_id=remaining_id, when_condition=None)
    assert when_matches(crossing, broken, fields) is False
