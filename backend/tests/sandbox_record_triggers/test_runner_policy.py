"""The claim locks one event and runs automations only, with no trigger phase."""

from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock
from uuid import UUID

from sqlalchemy.orm import Session
from uuid6 import uuid7

import app.systems.sandbox.record_triggers.runner as runner
from app.systems.sandbox.record_triggers.execution import ClaimedTriggerEvent
from app.systems.sandbox.record_triggers.models import TriggerEventState


def _claimed_event(claim: ClaimedTriggerEvent, *, record_id: UUID | None) -> SimpleNamespace:
    return SimpleNamespace(
        id=claim.id,
        module_id=uuid7(),
        event_kind="field-changed",
        root_event_id=None,
        record_id=record_id,
        values={"field": "new"},
        previous_values={"field": "old"},
        action_budget=100,
        state=TriggerEventState.RUNNING,
        lease_token=claim.lease_token,
        lease_expires_at=object(),
    )


def _staged(
    monkeypatch, *, event: SimpleNamespace, record: Any
) -> tuple[list[str], list[tuple[Any, ...]]]:
    steps: list[str] = []
    automated: list[tuple[Any, ...]] = []

    def lock_claim(_db: Session, _claim: ClaimedTriggerEvent) -> SimpleNamespace:
        steps.append("claim-lock")
        return event

    def lock_root(_db: Session, _event: object) -> SimpleNamespace:
        steps.append("root-lock")
        return event

    def lock_modules(_db: Session, _event: object) -> None:
        steps.append("module-lock")

    def lock_fields(_db: Session, _module_id: UUID) -> dict[UUID, Any]:
        steps.append("field-lock")
        return {}

    monkeypatch.setattr(runner, "locked_claim", lock_claim)
    monkeypatch.setattr(runner, "_locked_root", lock_root)
    monkeypatch.setattr(runner, "lock_event_modules", lock_modules)
    monkeypatch.setattr(runner, "_lock_module_fields", lock_fields)

    def lock_record(_db: Session, _event: object) -> Any:
        steps.append("record-lock")
        return record

    monkeypatch.setattr(runner, "_locked_record", lock_record)
    monkeypatch.setattr(
        runner,
        "run_automations",
        lambda _db, _event, _root, _fields, **kwargs: automated.append(
            (_event, _root, _fields, kwargs.get("record"))
        ),
    )
    return steps, automated


def test_claim_runs_automations_with_the_locked_record_then_succeeds(
    monkeypatch,
) -> None:
    db = Mock(spec=Session)
    claim = ClaimedTriggerEvent(id=uuid7(), lease_token=uuid7())
    record = SimpleNamespace(id=uuid7())
    event = _claimed_event(claim, record_id=record.id)
    steps, automated = _staged(monkeypatch, event=event, record=record)

    assert runner.execute_claim(db, claim)

    assert steps == ["claim-lock", "root-lock", "module-lock", "field-lock", "record-lock"]
    assert automated == [(event, event, {}, record)]
    assert event.state == TriggerEventState.SUCCEEDED
    assert event.lease_token is None
    assert event.lease_expires_at is None
    # A succeeded event drops its value copies; a failed attempt keeps them for retry.
    assert event.values == {}
    assert event.previous_values == {}


def test_a_recordless_event_drains_through_automations_without_a_record(
    monkeypatch,
) -> None:
    db = Mock(spec=Session)
    claim = ClaimedTriggerEvent(id=uuid7(), lease_token=uuid7())
    event = _claimed_event(claim, record_id=None)
    event.event_kind = "schedule"
    _steps, automated = _staged(monkeypatch, event=event, record=None)

    assert runner.execute_claim(db, claim)

    assert automated == [(event, event, {}, None)]
    assert event.state == TriggerEventState.SUCCEEDED


def test_a_gone_claim_runs_nothing(monkeypatch) -> None:
    db = Mock(spec=Session)
    claim = ClaimedTriggerEvent(id=uuid7(), lease_token=uuid7())
    automated = Mock()
    monkeypatch.setattr(runner, "locked_claim", Mock(return_value=None))
    monkeypatch.setattr(runner, "run_automations", automated)

    assert runner.execute_claim(db, claim) is False

    automated.assert_not_called()
