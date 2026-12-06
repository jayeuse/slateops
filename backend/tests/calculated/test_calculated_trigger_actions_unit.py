"""U3: a record trigger set-field action never writes a calculated field (no database).

Spec 1.1's consumer table: ``record_triggers/runner.py`` ``_apply_actions`` skips an action
whose target is calculated, as it skips a relationship target, so the record stays
unchanged. A person never types a calculated value, and the stored value is recomputed
in the value table (AC-3, D6).
"""

from unittest.mock import Mock
from uuid import UUID

from sqlalchemy.orm import Session
from uuid6 import uuid7

import app.systems.sandbox.record_triggers.runner as runner
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.record_triggers.models import (
    RecordTriggerAction,
    RecordTriggerEvent,
)
from app.systems.sandbox.records.models import Record

_CALCULATED_OPERAND_FIELD = "0192f0c4-6b1e-7c3a-9d2e-000000000003"


def _calculated_config() -> dict[str, object]:
    return {
        "expression": f"{{f:{_CALCULATED_OPERAND_FIELD}}}",
        "kind": "formula",
        "result_type": "number",
        "repair": None,
    }


def _field(
    module_id: UUID,
    field_type: FieldType,
    *,
    name: str = "Value",
    config: dict[str, object] | None = None,
) -> Field:
    field = Field(
        module_id=module_id,
        name=name,
        type=field_type,
        position=0,
        config=config or {},
    )
    field.id = uuid7()
    return field


def _set_field(field: Field, value: object, *, position: int = 0) -> RecordTriggerAction:
    return RecordTriggerAction(
        trigger_id=uuid7(),
        target_field_id=field.id,
        position=position,
        kind="set-field",
        value_kind="literal",
        literal_value={"value": value},
    )


def _database(fields: list[Field]) -> Mock:
    database = Mock(spec=Session)
    by_id = {field.id: field for field in fields}
    database.get.side_effect = lambda model, identifier: (
        by_id.get(identifier) if model is Field else None
    )
    return database


def test_calculated_target_action_is_skipped_and_keeps_the_record() -> None:
    """U3, spec 1.1: the action is skipped, the record unchanged, and the action budget
    is not spent (AC-3, D6)."""

    module_id = uuid7()
    calculated = _field(module_id, FieldType.CALCULATED, config=_calculated_config())
    record = Record(id=uuid7(), module_id=module_id, data={})
    root = RecordTriggerEvent(module_id=module_id, event_kind="field-changed", action_budget=100)

    changed = runner._apply_actions(
        _database([calculated]), record, [_set_field(calculated, 5)], root
    )

    assert changed == 0
    assert record.data == {}
    assert root.action_budget == 100


def test_a_calculated_target_does_not_block_a_later_primitive_action() -> None:
    """U3, spec 1.1: only the calculated target is skipped; a later text action still
    applies, like the relationship skip (AC-3, D6)."""

    module_id = uuid7()
    calculated = _field(module_id, FieldType.CALCULATED, config=_calculated_config())
    note = _field(module_id, FieldType.TEXT, name="Note")
    record = Record(id=uuid7(), module_id=module_id, data={})
    root = RecordTriggerEvent(module_id=module_id, event_kind="field-changed", action_budget=100)

    changed = runner._apply_actions(
        _database([calculated, note]),
        record,
        [_set_field(calculated, 5, position=0), _set_field(note, "applied", position=1)],
        root,
    )

    assert changed == 1
    assert record.data == {str(note.id): "applied"}
    assert root.action_budget == 99
