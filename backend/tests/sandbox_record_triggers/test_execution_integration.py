"""PostgreSQL guarantees for automation-only record event execution."""

from __future__ import annotations

from datetime import timedelta
from unittest.mock import Mock
from uuid import UUID

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.systems.access.users.models import UserRole
from app.systems.manage.audit.context import set_audit_actor
from app.systems.manage.audit.models import AuditAction, AuditLog
from app.systems.platform.scheduling.models import InAppNotification
from app.systems.sandbox.automations.models import Automation, AutomationRun
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.publications.models import SandboxPublication
from app.systems.sandbox.record_triggers import execution as trigger_execution
from app.systems.sandbox.record_triggers import runner
from app.systems.sandbox.record_triggers.execution import (
    claim_due_events,
    mark_claim_failed,
)
from app.systems.sandbox.record_triggers.models import (
    RecordTrigger,
    RecordTriggerEvent,
    TriggerEventState,
)
from app.systems.sandbox.record_triggers.runner import execute_claim
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.router import create_record, update_record
from app.systems.sandbox.records.schemas import RecordCreate, RecordUpdate
from tests.rbac.support import add_department, add_module, add_user, make_group_access
from tests.record_versions import record_version
from tests.sandbox_publications.support import bound_field, bound_module, publish_structure

pytestmark = pytest.mark.integration


def _world(db: Session) -> tuple[object, Department, Module, Field, Field]:
    actor = add_user(db, role=UserRole.ADMIN)
    dept = add_department(db, f"Queue {uuid7().hex[-8:]}")
    module = add_module(db, dept, f"Records {uuid7().hex[-8:]}")
    title = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Title",
        type=FieldType.TEXT,
        required=False,
        position=0,
        config={},
    )
    status = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Status",
        type=FieldType.TEXT,
        required=False,
        position=1,
        config={},
    )
    db.add_all([title, status])
    db.flush()
    return actor, dept, module, title, status


def _add_rule(
    db: Session,
    dept: Department,
    module: Module,
    status: Field,
    *,
    name: str = "Set status",
    when_kind: str = "field-changed",
    value: str = "In progress",
) -> Automation:
    rule = Automation(
        org_id=module.org_id,
        module_id=module.id,
        added_by_department_id=dept.id,
        name=name,
        enabled=True,
        when_kind=when_kind,
        match="all",
        conditions=[],
        actions=[
            {"kind": "set_field", "field_id": str(status.id), "value": {"literal": value}}
        ],
        position=0,
    )
    db.add(rule)
    db.flush()
    return rule


def test_record_mutations_enqueue_once_and_execute_with_automation_audit(
    integration_owner_db: Session,
) -> None:
    actor, dept, module, title, status = _world(integration_owner_db)
    db = integration_owner_db
    set_audit_actor(db, actor.id)
    rule = _add_rule(db, dept, module, status)
    record = create_record(
        RecordCreate(
            module_id=module.id,
            data={str(title.id): "REQ-001", str(status.id): "Open"},
        ),
        actor,
        db,
    )
    assert db.scalar(select(func.count()).select_from(RecordTriggerEvent)) == 1

    update_record(
        record.id,
        RecordUpdate(data=dict(record.data)),
        actor,
        db,
        if_match=record_version(db, record.id),
    )
    assert db.scalar(select(func.count()).select_from(RecordTriggerEvent)) == 1

    update_record(
        record.id,
        RecordUpdate(data={**record.data, str(title.id): "REQ-001-edited"}),
        actor,
        db,
        if_match=record_version(db, record.id),
    )
    assert db.scalar(select(func.count()).select_from(RecordTriggerEvent)) == 2

    # One record's events run one at a time: its edit is claimed after its creation ran.
    claims = []
    for _event in range(2):
        claimed = claim_due_events(db)
        db.commit()
        assert len(claimed) == 1
        claims.extend(claimed)
        execute_claim(db, claimed[0])
        db.commit()
    claimed_events = list(
        db.scalars(
            select(RecordTriggerEvent).where(
                RecordTriggerEvent.id.in_([claim.id for claim in claims])
            )
        )
    )
    # The person who saved is kept on the queued event, for "who made the change".
    assert [event.performed_by for event in claimed_events] == [actor.id, actor.id]

    record_row = db.get(Record, record.id)
    assert record_row is not None
    db.refresh(record_row)
    record = record_row
    assert record.data[str(status.id)] == "In progress"
    # The creation event matches no When, so only the edit wrote a run.
    assert (
        db.scalar(
            select(func.count())
            .select_from(AutomationRun)
            .where(AutomationRun.automation_id == rule.id)
        )
        == 1
    )
    assert db.scalar(select(func.count()).select_from(RecordTriggerEvent)) == 3
    root = db.scalar(
        select(RecordTriggerEvent).where(
            RecordTriggerEvent.event_kind == "field-changed",
            RecordTriggerEvent.depth == 0,
        )
    )
    assert root is not None and root.action_budget == 99
    child = db.scalar(select(RecordTriggerEvent).where(RecordTriggerEvent.depth == 1))
    assert child is not None and child.root_event_id == root.id
    assert child.performed_by is None
    automation_audit = db.scalar(
        select(AuditLog)
        .where(
            AuditLog.entity_id == record.id,
            AuditLog.request_method == "AUTOMATION",
        )
        .order_by(AuditLog.created_at.desc())
    )
    assert automation_audit is not None
    assert automation_audit.performed_by is None
    assert automation_audit.actor_label == "Automation: Set status"
    assert automation_audit.request_path == f"/internal/automations/{rule.id}"
    assert record.performed_by is None
    assert (
        db.scalar(
            select(func.count()).select_from(AuditLog).where(AuditLog.request_method == "TRIGGER")
        )
        == 0
    )
    assert execute_claim(db, claims[-1]) is False


def test_record_save_and_its_automation_run_keep_their_audit_with_no_event_rows_dbi3(
    integration_owner_db: Session,
) -> None:
    # DBI-3 (D2): an event is queue state, so its create, lease and finish write no audit row.
    # What a person or an automation did stays audited: the save, the automation's
    # record change and its notification. Automation runs are queue support, like events.
    assert RecordTriggerEvent.__audit_enabled__ is False
    assert AutomationRun.__audit_enabled__ is False
    db = integration_owner_db
    actor, dept, module, title, _status = _world(db)
    assignee_field = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Assignee",
        type="user",
        position=4,
        required=False,
        config={},
    )
    db.add(assignee_field)
    assignee = add_user(db, role=UserRole.MEMBER)
    make_group_access(db, [assignee], db.get(Department, module.department_id), module)
    _add_rule(
        db,
        dept,
        module,
        assignee_field,
        name="Assign owner",
        when_kind="record-created",
        value=str(assignee.id),
    )
    db.commit()

    record = create_record(
        RecordCreate(
            module_id=module.id,
            data={str(title.id): "REQ-AUDIT"},
        ),
        actor,
        db,
    )
    db.commit()

    def audit_of(entity_type: str, entity_ids: list[UUID]) -> list[AuditLog]:
        return list(
            db.scalars(
                select(AuditLog).where(
                    AuditLog.entity_type == entity_type, AuditLog.entity_id.in_(entity_ids)
                )
            )
        )

    assert [row.request_method for row in audit_of("records", [record.id])] == ["POST"]

    while claims := claim_due_events(db):
        db.commit()
        for claim in claims:
            assert execute_claim(db, claim)
            db.commit()

    events = list(
        db.scalars(select(RecordTriggerEvent.id).where(RecordTriggerEvent.record_id == record.id))
    )
    assert len(events) >= 1
    assert audit_of("record_trigger_events", events) == []
    runs = list(
        db.scalars(select(AutomationRun.id).where(AutomationRun.event_id.in_(events)))
    )
    assert runs
    assert audit_of("automation_runs", runs) == []
    assert [
        row.action
        for row in audit_of("records", [record.id])
        if row.request_method == "AUTOMATION"
    ] == [AuditAction.UPDATE]
    notification = db.scalar(
        select(InAppNotification.id).where(
            InAppNotification.kind == "record-assigned",
            InAppNotification.subject_id == record.id,
            InAppNotification.recipient_id == assignee.id,
        )
    )
    assert notification is not None
    assert [row.action for row in audit_of("in_app_notifications", [notification])] == [
        AuditAction.CREATE
    ]


def test_succeeded_event_drops_its_value_copies_and_a_retry_reads_them_dbi14(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    # DBI-14: only the runner reads an event's values. A failed attempt keeps them, so its
    # retry decides from the same values even when the record has moved on; success clears them.
    db = integration_owner_db
    actor, dept, module, title, status = _world(db)
    _add_rule(db, dept, module, status, when_kind="record-created")
    db.commit()

    record = create_record(
        RecordCreate(module_id=module.id, data={str(title.id): "REQ-VALUES"}),
        actor,
        db,
    )
    db.commit()
    claim = claim_due_events(db)[0]
    db.commit()
    with monkeypatch.context() as patched:
        patched.setattr(runner, "run_automations", Mock(side_effect=RuntimeError("stopped")))
        with pytest.raises(RuntimeError, match="stopped"):
            execute_claim(db, claim)
    db.rollback()
    assert mark_claim_failed(db, claim) is False
    db.commit()
    event = db.get(RecordTriggerEvent, claim.id)
    assert event is not None
    db.refresh(event)
    assert event.state == TriggerEventState.PENDING
    assert event.values[str(title.id)] == "REQ-VALUES"

    event.next_attempt_at = utc_now()
    db.commit()
    retry = claim_due_events(db)[0]
    db.commit()
    assert retry.id == claim.id
    assert execute_claim(db, retry)
    db.commit()

    row = db.get(Record, record.id)
    assert row is not None
    db.refresh(row)
    assert row.data[str(status.id)] == "In progress"
    db.refresh(event)
    assert event.state == TriggerEventState.SUCCEEDED
    assert event.values == {}
    assert event.previous_values == {}


def test_failed_claim_retries_exactly_five_times(integration_owner_db: Session) -> None:
    db = integration_owner_db
    _actor, dept, module, title, status = _world(db)
    rule = _add_rule(db, dept, module, status, when_kind="record-created")
    record = Record(
        org_id=module.org_id,
        module_id=module.id,
        data={str(title.id): "REQ-RETRY"},
    )
    db.add(record)
    db.flush()
    event = RecordTriggerEvent(
        org_id=module.org_id,
        record_id=record.id,
        module_id=module.id,
        event_kind="record-created",
        changed_field_ids=[],
        values={},
        previous_values={},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=utc_now(),
    )
    db.add(event)
    db.commit()

    for attempt in range(1, 6):
        event.next_attempt_at = utc_now()
        db.commit()
        claim = claim_due_events(db)[0]
        db.commit()
        terminal = mark_claim_failed(db, claim)
        db.commit()
        db.refresh(event)
        assert event.attempt_count == attempt
        assert terminal is (attempt == 5)
        assert event.state == (
            TriggerEventState.FAILED if attempt == 5 else TriggerEventState.PENDING
        )

    run = db.scalar(
        select(AutomationRun).where(
            AutomationRun.event_id == event.id,
            AutomationRun.automation_id == rule.id,
        )
    )
    assert run is not None
    assert run.state == "failed"
    assert run.message == "Stopped after 5 failed attempts"

    crashed_fifth_attempt = RecordTriggerEvent(
        org_id=module.org_id,
        record_id=record.id,
        module_id=module.id,
        event_kind="record-created",
        changed_field_ids=[],
        values=dict(record.data),
        previous_values={},
        depth=0,
        action_budget=100,
        state=TriggerEventState.RUNNING,
        attempt_count=5,
        next_attempt_at=utc_now() - timedelta(minutes=1),
        lease_token=uuid7(),
        lease_expires_at=utc_now() - timedelta(seconds=1),
    )
    db.add(crashed_fifth_attempt)
    db.commit()

    assert claim_due_events(db) == []
    db.commit()
    db.refresh(crashed_fifth_attempt)
    assert crashed_fifth_attempt.state == TriggerEventState.FAILED
    assert crashed_fifth_attempt.attempt_count == 5
    assert crashed_fifth_attempt.values == record.data


def test_an_unmatched_schedule_event_terminalizes_with_no_runs(
    integration_owner_db: Session,
) -> None:
    # In-flight trigger schedules drain: automations skip them, terminal state writes no runs.
    # The schedule event keeps its retired trigger subject so the subject check passes.
    db = integration_owner_db
    actor, _published = publish_structure(db)
    module = bound_module(db, "sample-requests")
    title = bound_field(db, "field", "sample-requests:sample-field-requests-title")
    publication = db.scalar(
        select(SandboxPublication).order_by(SandboxPublication.created_at.desc())
    )
    assert publication is not None
    definition = RecordTrigger(
        org_id=module.org_id,
        publication_id=publication.id,
        published_version_id=publication.version_id,
        publisher_id=actor.id,
        module_id=module.id,
        name="Drain in-flight schedules",
        enabled=True,
        priority=0,
        event_kind="schedule",
        workspace_timezone="UTC",
        condition_operator="all",
    )
    db.add(definition)
    db.flush()
    record = Record(
        org_id=module.org_id,
        module_id=module.id,
        data={str(title.id): "REQ-DRAIN"},
    )
    db.add(record)
    db.flush()
    event = RecordTriggerEvent(
        org_id=module.org_id,
        module_id=module.id,
        scheduled_trigger_id=definition.id,
        event_kind="schedule",
        changed_field_ids=[],
        values={},
        previous_values={},
        depth=0,
        action_budget=100,
        attempt_count=4,
        state=TriggerEventState.PENDING,
        next_attempt_at=utc_now() - timedelta(seconds=1),
    )
    db.add(event)
    db.commit()

    claim = claim_due_events(db)[0]
    db.commit()
    assert execute_claim(db, claim)
    db.commit()
    db.refresh(event)
    assert event.state == TriggerEventState.SUCCEEDED
    assert db.scalars(select(AutomationRun)).all() == []

    failing = RecordTriggerEvent(
        org_id=module.org_id,
        module_id=module.id,
        scheduled_trigger_id=definition.id,
        event_kind="schedule",
        changed_field_ids=[],
        values={},
        previous_values={},
        depth=0,
        action_budget=100,
        attempt_count=4,
        state=TriggerEventState.PENDING,
        next_attempt_at=utc_now() - timedelta(seconds=1),
    )
    db.add(failing)
    db.commit()
    failing_claim = claim_due_events(db)[0]
    db.commit()
    assert mark_claim_failed(db, failing_claim) is True
    db.commit()
    db.refresh(failing)
    assert failing.state == TriggerEventState.FAILED
    assert db.scalars(select(AutomationRun)).all() == []


def test_releasing_an_unprocessed_claim_does_not_spend_an_attempt(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    _actor, _dept, module, title, _status = _world(db)
    record = Record(
        org_id=module.org_id,
        module_id=module.id,
        data={str(title.id): "REQ-SHUTDOWN"},
    )
    db.add(record)
    db.flush()
    event = RecordTriggerEvent(
        org_id=module.org_id,
        record_id=record.id,
        module_id=module.id,
        event_kind="record-created",
        changed_field_ids=[],
        values=dict(record.data),
        previous_values={},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=utc_now(),
    )
    db.add(event)
    db.commit()

    claim = claim_due_events(db)[0]
    db.commit()
    assert trigger_execution.release_claim(db, claim)
    db.commit()
    db.refresh(event)

    assert event.state == TriggerEventState.PENDING
    assert event.attempt_count == 0
    assert event.lease_token is None
    assert event.lease_expires_at is None
    replacement = claim_due_events(db)
    db.commit()
    assert [item.id for item in replacement] == [event.id]
    db.refresh(event)
    assert event.attempt_count == 1


def test_runtime_role_can_write_and_read_execution_rows(integration_db: Session) -> None:
    _actor, _dept, module, title, _status = _world(integration_db)
    record = Record(
        org_id=module.org_id,
        module_id=module.id,
        data={str(title.id): "REQ-RUNTIME"},
    )
    integration_db.add(record)
    integration_db.flush()
    event = RecordTriggerEvent(
        org_id=module.org_id,
        record_id=record.id,
        module_id=module.id,
        event_kind="record-created",
        changed_field_ids=[],
        values={},
        previous_values={},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=utc_now(),
    )
    integration_db.add(event)
    integration_db.commit()

    claim = claim_due_events(integration_db)[0]
    integration_db.commit()
    assert mark_claim_failed(integration_db, claim) is False
    integration_db.commit()

    assert integration_db.get(RecordTriggerEvent, event.id) is not None
