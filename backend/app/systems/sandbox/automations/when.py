"""Pure event matching for automation When clauses (spec 3.2)."""

from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.fields.models import Field
from app.systems.sandbox.guards.evaluate import _compare_condition
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent


def when_matches(
    event: RecordTriggerEvent,
    rule: Automation,
    fields_by_id: Mapping[UUID, Field],
) -> bool:
    """Return True when ``event`` matches ``rule``'s When clause without DB access."""

    if event.event_kind == "schedule":
        return False
    if rule.when_kind == "record-created":
        return event.event_kind == "record-created"
    if event.event_kind != "field-changed":
        return False
    if rule.when_kind == "field-changed":
        if rule.when_field_id is None:
            return True
        return str(rule.when_field_id) in event.changed_field_ids
    if rule.when_kind != "threshold-crossed":
        return False
    if rule.when_field_id is None or str(rule.when_field_id) not in event.changed_field_ids:
        return False
    condition = rule.when_condition
    if not isinstance(condition, Mapping):
        return False
    values = event.values or {}
    previous = event.previous_values or {}
    return _compare_condition(
        condition, values, values, fields_by_id
    ) and not _compare_condition(condition, previous, previous, fields_by_id)
