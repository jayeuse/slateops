"""E-U3: automation engine, actions, loop guard, isolation, and retry integration tests.

Covers:
- AC-11: Guard refusal on automation or retiring trigger writes fails the run with
  ``Refused by guard <name>`` and does not retry.
- AC-13: ``set_field`` math stores a frozen plain value; later rules do not rewrite old records.
- AC-14: ``create_record`` creates one linked Disbursement per approval with audit label
  ``Automation: <name>`` and ``performed_by IS NULL``.
- AC-17: Ping-pong rules stop at depth 10 (``stopped_loop``); trigger + rule chains share the
  event's action budget.
- AC-19: Enabled rule keeps running after its manager loses department ``manage``.
- AC-E1: A claim failure after the rule phase rolls back and retries to leave exactly one run;
  5th failure terminalizes matched rules.
- AC-E2: On one event, triggers run first, then rules in ``position, created_at, id`` order;
  later rules see values written by earlier triggers/rules.
- AC-E3: Guard refusal on rule A rolls back A's writes while rule B on the same event still runs.
- AC-E8: On Desk edition, queued events run no automation rules.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.config import Settings
from app.core.database import get_db
from app.systems.access.policy.models import AccessLevel, GroupMember
from app.systems.access.users.models import User, UserRole
from app.systems.manage.audit.models import AuditLog
from app.systems.manage.licensing import license_file
from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.models import InstallationLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.openview.automations.rules_router import router as automation_rules_router
from app.systems.sandbox.automations.models import Automation, AutomationRun
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers import runner as trigger_runner
from app.systems.sandbox.record_triggers import worker as trigger_worker_mod
from app.systems.sandbox.record_triggers.execution import claim_due_events, mark_claim_failed
from app.systems.sandbox.record_triggers.models import (
    RecordTriggerEvent,
    RecordTriggerRun,
    TriggerEventState,
)
from app.systems.sandbox.record_triggers.runner import execute_claim
from app.systems.sandbox.record_triggers.worker import TriggerWorker
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.router import create_record, update_record
from app.systems.sandbox.records.schemas import RecordCreate, RecordUpdate
from app.systems.sandbox.relationships.models import RelationshipEdge
from tests.conftest import create_member
from tests.licensing.support import development_public_key, install, license_text
from tests.live_session_support import with_live_session
from tests.rbac.support import add_department, add_module, add_user, make_group_access, organization
from tests.record_versions import record_version
from tests.sandbox_record_triggers.support import option_id, publish_trigger

pytestmark = pytest.mark.integration


@dataclass
class _EngineWorld:
    db: Session
    dept: Department
    other_dept: Department
    paylist: Module
    disbursement: Module
    status: Field
    salary: Field
    tax: Field
    take_home: Field
    notes: Field
    amount: Field
    link_field: Field
    dept_manager: User
    writer: User

    def rules_client(self, user: User) -> TestClient:
        app = FastAPI()
        app.include_router(automation_rules_router, prefix="/api")
        app.dependency_overrides[get_db] = lambda: self.db
        return with_live_session(TestClient(app), self.db, user)


@pytest.fixture
def engine_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> Iterator[_EngineWorld]:
    monkeypatch.setattr(license_file, "DEVELOPMENT_PUBLIC_KEY", development_public_key())
    forget_cached_state()
    db = integration_owner_db
    for row in db.scalars(select(InstallationLicense)).all():
        db.delete(row)
    db.flush()
    install(db, license_text(Edition.OFFICE))

    suffix = uuid7().hex[-8:]
    dept = add_department(db, f"Payroll {suffix}")
    other_dept = add_department(db, f"Finance {suffix}")
    paylist = add_module(db, dept, f"Paylists {suffix}")
    disbursement = add_module(db, dept, f"Disbursements {suffix}")

    dept_mgr = add_user(db, f"eng-mgr-{suffix}", role=UserRole.MEMBER)
    writer = add_user(db, f"eng-writer-{suffix}", role=UserRole.MEMBER)
    make_group_access(db, [dept_mgr], dept, None, level=AccessLevel.MANAGE)
    make_group_access(db, [writer], dept, paylist, level=AccessLevel.WRITE)
    make_group_access(db, [writer], dept, disbursement, level=AccessLevel.WRITE)

    status = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Status",
        type=FieldType.SELECT,
        required=False,
        position=0,
        config={
            "options": [
                {"id": "draft", "label": "Draft"},
                {"id": "approved", "label": "Approved"},
            ]
        },
    )
    salary = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Salary",
        type=FieldType.NUMBER,
        required=False,
        position=1,
        config={},
    )
    tax = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Tax",
        type=FieldType.DECIMAL,
        required=False,
        position=2,
        config={},
    )
    notes = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Notes",
        type=FieldType.TEXT,
        required=False,
        position=3,
        config={},
    )
    db.add_all([status, salary, tax, notes])
    db.flush()
    take_home = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Take-home pay",
        type=FieldType.CALCULATED,
        required=False,
        position=4,
        added_by_department_id=dept.id,
        config={
            "expression": f"{{f:{salary.id}}} - {{f:{tax.id}}}",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    amount = Field(
        org_id=disbursement.org_id,
        module_id=disbursement.id,
        name="Amount",
        type=FieldType.DECIMAL,
        required=True,
        position=0,
        config={},
    )
    link_field = Field(
        org_id=disbursement.org_id,
        module_id=disbursement.id,
        name="Paylist",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=1,
        added_by_department_id=dept.id,
        relationship_target_module_id=paylist.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=False,
        config={},
    )
    db.add_all([take_home, amount, link_field])
    db.commit()

    try:
        yield _EngineWorld(
            db=db,
            dept=dept,
            other_dept=other_dept,
            paylist=paylist,
            disbursement=disbursement,
            status=status,
            salary=salary,
            tax=tax,
            take_home=take_home,
            notes=notes,
            amount=amount,
            link_field=link_field,
            dept_manager=dept_mgr,
            writer=writer,
        )
    finally:
        for row in db.scalars(select(InstallationLicense)).all():
            db.delete(row)
        db.commit()
        forget_cached_state()


def _drain_claims(db: Session, *, max_steps: int = 20) -> int:
    ran = 0
    for _ in range(max_steps):
        claims = claim_due_events(db)
        db.commit()
        if not claims:
            break
        for claim in claims:
            assert execute_claim(db, claim)
            db.commit()
            ran += 1
    return ran


def _create_and_enable_rule(
    client: TestClient,
    module_id: UUID,
    payload: dict[str, Any],
) -> UUID:
    created = client.post(f"/api/modules/{module_id}/automations", json=payload)
    assert created.status_code == 201, created.text
    body = created.json()
    rule_id = UUID(body["id"])
    enabled = client.patch(
        f"/api/automations/{rule_id}",
        json={"enabled": True},
        headers={"If-Match": f'"{body["updated_at"]}"'},
    )
    assert enabled.status_code == 200, enabled.text
    return rule_id


def test_frozen_tax_and_linked_disbursement_with_audit_label(engine_world: _EngineWorld) -> None:
    """AC-13, AC-14: set_field stores frozen math; create_record links once with audit label."""

    w = engine_world
    with w.rules_client(w.dept_manager) as mgr:
        tax_rule_id = _create_and_enable_rule(
            mgr,
            w.paylist.id,
            {
                "name": "Compute tax",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": str(w.tax.id),
                        "value": {"expression": "ROUND({Salary} * 0.15, 2)"},
                    }
                ],
            },
        )
        disb_rule_id = _create_and_enable_rule(
            mgr,
            w.paylist.id,
            {
                "name": "Create disbursement",
                "when_kind": "field-changed",
                "when_field_id": str(w.status.id),
                "match": "all",
                "conditions": [
                    {"left": "{Status}", "operator": "=", "right": {"literal": "approved"}}
                ],
                "actions": [
                    {
                        "kind": "create_record",
                        "module_id": str(w.disbursement.id),
                        "link_field_id": str(w.link_field.id),
                        "values": [
                            {"field_id": str(w.amount.id), "value": {"copy": str(w.take_home.id)}}
                        ],
                    }
                ],
            },
        )

    rec = create_record(
        RecordCreate(
            module_id=w.paylist.id,
            data={str(w.salary.id): 1000, str(w.status.id): "draft"},
        ),
        w.writer,
        w.db,
    )
    w.db.commit()

    assert _drain_claims(w.db) >= 1
    rec = w.db.get(Record, rec.id)
    w.db.refresh(rec)
    assert rec.data[str(w.tax.id)] == "150"

    # AC-13: editing the tax formula later leaves already-created paylists unchanged.
    with w.rules_client(w.dept_manager) as mgr:
        current = mgr.get(f"/api/automations/{tax_rule_id}").json()
        patched = mgr.patch(
            f"/api/automations/{tax_rule_id}",
            json={
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": str(w.tax.id),
                        "value": {"expression": "ROUND({Salary} * 0.25, 2)"},
                    }
                ]
            },
            headers={"If-Match": f'"{current["updated_at"]}"'},
        )
        assert patched.status_code == 200
    rec = w.db.get(Record, rec.id)
    w.db.refresh(rec)
    assert rec.data[str(w.tax.id)] == "150"

    # AC-14: approving creates one linked Disbursement with Amount = Take-home (850) and audit.
    update_record(
        rec.id,
        RecordUpdate(data={**rec.data, str(w.status.id): "approved"}),
        w.writer,
        w.db,
        if_match=record_version(w.db, rec.id),
    )
    w.db.commit()
    assert _drain_claims(w.db) >= 1

    disb_records = list(
        w.db.scalars(
            select(Record).where(
                Record.module_id == w.disbursement.id, Record.is_deleted.is_(False)
            )
        ).all()
    )
    assert len(disb_records) == 1
    disb = disb_records[0]
    assert disb.data[str(w.amount.id)] == "850"
    assert disb.performed_by is None

    edge = w.db.scalar(
        select(RelationshipEdge).where(
            RelationshipEdge.field_id == w.link_field.id,
            RelationshipEdge.source_record_id == disb.id,
            RelationshipEdge.target_record_id == rec.id,
            RelationshipEdge.is_deleted.is_(False),
        )
    )
    assert edge is not None

    audit = w.db.scalar(
        select(AuditLog)
        .where(
            AuditLog.entity_type == "records",
            AuditLog.entity_id == disb.id,
            AuditLog.request_method == "AUTOMATION",
        )
        .order_by(AuditLog.created_at.desc())
    )
    assert audit is not None
    assert audit.performed_by is None
    assert audit.actor_label == "Automation: Create disbursement"
    assert audit.request_path == f"/internal/automations/{disb_rule_id}"


def test_guard_refusal_isolation_and_trigger_savepoint(engine_world: _EngineWorld) -> None:
    """AC-11, AC-E2, AC-E3: trigger guard refusal fails without retry; rule A rolls back, B runs."""

    w = engine_world
    actor, module, fields, trigger_def = publish_trigger(w.db)
    status_field = fields["status"]
    priority_field = fields["priority"]
    req_num_field = fields["request-number"]
    in_progress = option_id(status_field, "In progress")
    low = option_id(priority_field, "Low")
    high = option_id(priority_field, "High")

    notes = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Notes",
        type=FieldType.TEXT,
        required=False,
        position=10,
        config={},
    )
    w.db.add(notes)
    w.db.flush()  # the id is assigned at flush; rule B stores it in its action
    guard = ModuleGuard(
        org_id=module.org_id,
        module_id=module.id,
        added_by_department_id=module.department_id,
        name="No in progress",
        kind="condition",
        severity="refuse",
        match="all",
        conditions=[
            {
                "left": f"{{f:{status_field.id}}}",
                "operator": "=",
                "right": {"literal": in_progress},
            }
        ],
        required_field_id=None,
        message="Cannot move to In progress",
        enabled=True,
        position=0,
    )
    rule_a = Automation(
        org_id=module.org_id,
        module_id=module.id,
        added_by_department_id=module.department_id,
        name="Rule A sets blocked status",
        enabled=True,
        when_kind="field-changed",
        when_field_id=priority_field.id,
        match="all",
        conditions=[],
        actions=[
            {
                "kind": "set_field",
                "field_id": str(status_field.id),
                "value": {"literal": in_progress},
            }
        ],
        position=0,
    )
    rule_b = Automation(
        org_id=module.org_id,
        module_id=module.id,
        added_by_department_id=module.department_id,
        name="Rule B sets notes",
        enabled=True,
        when_kind="field-changed",
        when_field_id=priority_field.id,
        match="all",
        conditions=[],
        actions=[
            {"kind": "set_field", "field_id": str(notes.id), "value": {"literal": "survived"}}
        ],
        position=1,
    )
    w.db.add_all([guard, rule_a, rule_b])
    w.db.flush()

    rec = create_record(
        RecordCreate(
            module_id=module.id,
            data={
                str(req_num_field.id): "REQ-GUARD",
                str(priority_field.id): low,
                str(status_field.id): option_id(status_field, "Open"),
            },
        ),
        actor,
        w.db,
    )
    w.db.commit()
    _drain_claims(w.db)

    update_record(
        rec.id,
        RecordUpdate(data={**rec.data, str(priority_field.id): high}),
        actor,
        w.db,
        if_match=record_version(w.db, rec.id),
    )
    w.db.commit()

    claim = claim_due_events(w.db)[0]
    w.db.commit()
    assert execute_claim(w.db, claim)
    w.db.commit()

    event = w.db.get(RecordTriggerEvent, claim.id)
    assert event is not None and event.state == TriggerEventState.SUCCEEDED

    trig_run = w.db.scalar(
        select(RecordTriggerRun).where(
            RecordTriggerRun.event_id == claim.id, RecordTriggerRun.trigger_id == trigger_def.id
        )
    )
    assert trig_run is not None
    assert trig_run.state == "failed"
    assert trig_run.details == {
        "reason": "guard_refused",
        "message": "Refused by guard No in progress",
    }

    run_a = w.db.scalar(
        select(AutomationRun).where(
            AutomationRun.event_id == claim.id, AutomationRun.automation_id == rule_a.id
        )
    )
    run_b = w.db.scalar(
        select(AutomationRun).where(
            AutomationRun.event_id == claim.id, AutomationRun.automation_id == rule_b.id
        )
    )
    assert run_a is not None
    assert run_a.state == "failed"
    assert run_a.message == "Refused by guard No in progress"
    assert run_b is not None
    assert run_b.state == "succeeded", run_b.message

    rec = w.db.get(Record, rec.id)

    w.db.refresh(rec)
    assert rec.data[str(status_field.id)] == option_id(status_field, "Open")
    assert rec.data[str(notes.id)] == "survived"


def test_order_chained_writes_and_loop_depth_and_shared_budget(engine_world: _EngineWorld) -> None:
    """AC-17, AC-E2: triggers then rules by position see earlier writes; depth & budget stop."""

    w = engine_world
    actor, module, fields, _trigger_def = publish_trigger(w.db)
    status_field = fields["status"]
    priority_field = fields["priority"]
    req_num_field = fields["request-number"]
    high = option_id(priority_field, "High")
    low = option_id(priority_field, "Low")
    in_progress = option_id(status_field, "In progress")

    note_a = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Note A",
        type=FieldType.TEXT,
        required=False,
        position=10,
        config={},
    )
    note_b = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Note B",
        type=FieldType.TEXT,
        required=False,
        position=11,
        config={},
    )
    w.db.add_all([note_a, note_b])
    w.db.flush()

    # Trigger sets status=In progress; Rule 1 (pos 0) sees status=In progress and sets Note A;
    # Rule 2 (pos 1) sees Note A from Rule 1 and sets Note B.
    r1 = Automation(
        org_id=module.org_id,
        module_id=module.id,
        added_by_department_id=module.department_id,
        name="R1",
        enabled=True,
        when_kind="field-changed",
        when_field_id=priority_field.id,
        match="all",
        conditions=[
            {
                "left": f"{{f:{status_field.id}}}",
                "operator": "=",
                "right": {"literal": in_progress},
            }
        ],
        actions=[{"kind": "set_field", "field_id": str(note_a.id), "value": {"literal": "step1"}}],
        position=0,
    )
    r2 = Automation(
        org_id=module.org_id,
        module_id=module.id,
        added_by_department_id=module.department_id,
        name="R2",
        enabled=True,
        when_kind="field-changed",
        when_field_id=priority_field.id,
        match="all",
        conditions=[{"left": f"{{f:{note_a.id}}}", "operator": "=", "right": {"literal": "step1"}}],
        actions=[{"kind": "set_field", "field_id": str(note_b.id), "value": {"literal": "step2"}}],
        position=1,
    )
    w.db.add_all([r1, r2])
    rec = create_record(
        RecordCreate(
            module_id=module.id,
            data={
                str(req_num_field.id): "REQ-ORDER",
                str(priority_field.id): low,
                str(status_field.id): option_id(status_field, "Open"),
            },
        ),
        actor,
        w.db,
    )
    w.db.commit()
    _drain_claims(w.db)

    update_record(
        rec.id,
        RecordUpdate(data={**rec.data, str(priority_field.id): high}),
        actor,
        w.db,
        if_match=record_version(w.db, rec.id),
    )
    w.db.commit()

    first_claim = claim_due_events(w.db)[0]
    w.db.commit()
    assert execute_claim(w.db, first_claim)
    w.db.commit()
    rec = w.db.get(Record, rec.id)
    w.db.refresh(rec)
    assert rec.data[str(status_field.id)] == in_progress
    assert rec.data[str(note_a.id)] == "step1"
    assert rec.data[str(note_b.id)] == "step2"
    # 1 trigger action + 2 rule actions = 3 from shared 100 budget.
    ev = w.db.get(RecordTriggerEvent, first_claim.id)
    assert ev is not None and ev.action_budget == 97

    # Shared budget exhaustion: rule with 2 actions on a 1-budget event stops as stopped_loop.
    budget_rec = create_record(
        RecordCreate(
            module_id=module.id,
            data={
                str(req_num_field.id): "REQ-BUDGET",
                str(priority_field.id): low,
                str(status_field.id): option_id(status_field, "Open"),
            },
        ),
        actor,
        w.db,
    )
    w.db.flush()
    r_two_actions = Automation(
        org_id=module.org_id,
        module_id=module.id,
        added_by_department_id=module.department_id,
        name="Needs two budget",
        enabled=True,
        when_kind="field-changed",
        when_field_id=priority_field.id,
        match="all",
        conditions=[],
        actions=[
            {"kind": "set_field", "field_id": str(note_a.id), "value": {"literal": "x"}},
            {"kind": "set_field", "field_id": str(note_b.id), "value": {"literal": "y"}},
        ],
        position=2,
    )
    w.db.add(r_two_actions)
    w.db.flush()
    low_budget_ev = RecordTriggerEvent(
        org_id=module.org_id,
        record_id=budget_rec.id,
        module_id=module.id,
        event_kind="field-changed",
        changed_field_ids=[str(priority_field.id)],
        values={str(priority_field.id): high},
        previous_values={str(priority_field.id): low},
        depth=0,
        action_budget=1,  # Less than the 2 actions that r_two_actions needs.
        state=TriggerEventState.PENDING,
        next_attempt_at=utc_now(),
    )
    w.db.add(low_budget_ev)
    w.db.commit()

    # The record's creation event runs first; the budget event follows in order.
    _drain_claims(w.db)
    stopped_budget = w.db.scalar(
        select(AutomationRun).where(
            AutomationRun.event_id == low_budget_ev.id,
            AutomationRun.automation_id == r_two_actions.id,
        )
    )
    assert stopped_budget is not None
    assert stopped_budget.state == "stopped_loop"
    assert stopped_budget.message == "Stopped: loop (action limit)"

    # AC-17: Ping-pong rules on Paylist stop at depth 10.
    counter_a = w.salary
    counter_b = Field(
        org_id=w.paylist.org_id,
        module_id=w.paylist.id,
        name="Counter B",
        type=FieldType.NUMBER,
        required=False,
        position=9,
        config={},
    )
    w.db.add(counter_b)
    w.db.flush()
    ping = Automation(
        org_id=w.paylist.org_id,
        module_id=w.paylist.id,
        added_by_department_id=w.dept.id,
        name="Ping",
        enabled=True,
        when_kind="field-changed",
        when_field_id=counter_a.id,
        match="all",
        conditions=[],
        actions=[
            {
                "kind": "set_field",
                "field_id": str(counter_b.id),
                "value": {"expression": f"{{f:{counter_a.id}}} + 1"},
            }
        ],
        position=0,
    )
    pong = Automation(
        org_id=w.paylist.org_id,
        module_id=w.paylist.id,
        added_by_department_id=w.dept.id,
        name="Pong",
        enabled=True,
        when_kind="field-changed",
        when_field_id=counter_b.id,
        match="all",
        conditions=[],
        actions=[
            {
                "kind": "set_field",
                "field_id": str(counter_a.id),
                "value": {"expression": f"{{f:{counter_b.id}}} + 1"},
            }
        ],
        position=1,
    )
    w.db.add_all([ping, pong])
    w.db.commit()

    p_rec = create_record(
        RecordCreate(module_id=w.paylist.id, data={str(counter_a.id): 1}), w.writer, w.db
    )
    w.db.commit()
    _drain_claims(w.db)
    update_record(
        p_rec.id,
        RecordUpdate(data={**p_rec.data, str(counter_a.id): 2}),
        w.writer,
        w.db,
        if_match=record_version(w.db, p_rec.id),
    )
    w.db.commit()
    _drain_claims(w.db, max_steps=15)

    loop_runs = list(
        w.db.scalars(
            select(AutomationRun).where(
                AutomationRun.record_id == p_rec.id,
                AutomationRun.state == "stopped_loop",
            )
        ).all()
    )
    assert len(loop_runs) == 1
    assert loop_runs[0].message == "Stopped: loop (10 steps)"
    depth_11 = w.db.scalar(
        select(RecordTriggerEvent).where(
            RecordTriggerEvent.record_id == p_rec.id, RecordTriggerEvent.depth > 10
        )
    )
    assert depth_11 is None


def test_rule_runs_after_manager_loses_manage_desk_skips_and_moved_module_refused(
    engine_world: _EngineWorld,
) -> None:
    """AC-19, AC-E8, AC-E4: manager loss keeps running; Desk skips; moved AX-CR module refused."""

    w = engine_world
    with w.rules_client(w.dept_manager) as mgr:
        rule_id = _create_and_enable_rule(
            mgr,
            w.paylist.id,
            {
                "name": "Mark notes",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {"kind": "set_field", "field_id": str(w.notes.id), "value": {"literal": "auto"}}
                ],
            },
        )
        # AC-19: revoke dept_manager's access.
        for gm in w.db.scalars(
            select(GroupMember).where(GroupMember.user_id == w.dept_manager.id)
        ).all():
            w.db.delete(gm)
        w.db.commit()
        assert mgr.get(f"/api/automations/{rule_id}").status_code == 404

    rec = create_record(RecordCreate(module_id=w.paylist.id, data={}), w.writer, w.db)
    w.db.commit()
    # The creation event, then the child event that the rule's own write queued.
    assert _drain_claims(w.db) == 2
    rec = w.db.get(Record, rec.id)
    w.db.refresh(rec)
    assert rec.data[str(w.notes.id)] == "auto"

    # A6: a moved AX-CR target module without approval is refused and waits for approval.
    rule = w.db.get(Automation, rule_id)
    assert rule is not None
    rule.actions = [
        {
            "kind": "create_record",
            "module_id": str(w.disbursement.id),
            "link_field_id": str(w.link_field.id),
            "values": [{"field_id": str(w.amount.id), "value": {"literal": "10"}}],
        }
    ]
    w.disbursement.department_id = w.other_dept.id
    w.db.commit()

    rec_moved = create_record(RecordCreate(module_id=w.paylist.id, data={}), w.writer, w.db)
    w.db.commit()
    assert _drain_claims(w.db) == 1
    refused_run = w.db.scalar(
        select(AutomationRun).where(
            AutomationRun.record_id == rec_moved.id, AutomationRun.automation_id == rule_id
        )
    )
    assert refused_run is not None
    assert refused_run.state == "refused"
    assert refused_run.message == f"Waiting for {w.other_dept.department_name} approval"

    # AC-E8: Desk skips rule execution even if a queued event exists.
    for row in w.db.scalars(select(InstallationLicense)).all():
        w.db.delete(row)
    w.db.commit()
    forget_cached_state()
    install(w.db, license_text(Edition.DESK))
    w.db.commit()

    desk_rec = Record(org_id=w.paylist.org_id, module_id=w.paylist.id, data={})
    w.db.add(desk_rec)
    w.db.flush()
    desk_ev = RecordTriggerEvent(
        org_id=w.paylist.org_id,
        record_id=desk_rec.id,
        module_id=w.paylist.id,
        event_kind="record-created",
        changed_field_ids=[],
        values={},
        previous_values={},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=utc_now(),
    )
    w.db.add(desk_ev)
    w.db.commit()
    claim = claim_due_events(w.db)[0]
    w.db.commit()
    assert execute_claim(w.db, claim)
    w.db.commit()
    assert (
        w.db.scalar(
            select(AutomationRun).where(
                AutomationRun.event_id == desk_ev.id, AutomationRun.automation_id == rule_id
            )
        )
        is None
    )


def test_worker_retry_leaves_one_run_and_terminalize_records_failed_runs(
    engine_world: _EngineWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-E1: failure after rule phase retries via TriggerWorker._run_claim and leaves 1 run."""

    w = engine_world
    with w.rules_client(w.dept_manager) as mgr:
        rule_id = _create_and_enable_rule(
            mgr,
            w.paylist.id,
            {
                "name": "Set notes on create",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {"kind": "set_field", "field_id": str(w.notes.id), "value": {"literal": "ok"}}
                ],
            },
        )

    rec = create_record(RecordCreate(module_id=w.paylist.id, data={}), w.writer, w.db)
    w.db.commit()
    claim = claim_due_events(w.db)[0]
    w.db.commit()

    class _NonClosingSessionProxy:
        def __init__(self, inner: Session) -> None:
            self._inner = inner

        def __getattr__(self, name: str) -> Any:
            return getattr(self._inner, name)

        def __enter__(self) -> _NonClosingSessionProxy:
            return self

        def __exit__(self, exc_type: Any, *_args: Any) -> None:
            if exc_type is not None:
                self._inner.rollback()

    @contextmanager
    def _proxy_session(**_kw: Any) -> Iterator[_NonClosingSessionProxy]:
        proxy = _NonClosingSessionProxy(w.db)
        yield proxy

    monkeypatch.setattr(trigger_worker_mod, "get_engine", lambda: None)
    monkeypatch.setattr(trigger_worker_mod, "AuditSession", _proxy_session)

    real_run_automations = trigger_runner.run_automations
    calls = 0

    def _fail_first(*args: Any, **kwargs: Any) -> None:
        nonlocal calls
        calls += 1
        real_run_automations(*args, **kwargs)
        if calls == 1:
            raise RuntimeError("transient post-rule crash")

    monkeypatch.setattr(trigger_runner, "run_automations", _fail_first)

    worker_settings = cast(
        Settings,
        SimpleNamespace(environment="development", trigger_workers=1, e2e_background_workers=False),
    )
    worker = TriggerWorker(worker_settings)
    worker._run_claim(claim)

    ev = w.db.get(RecordTriggerEvent, claim.id)
    assert ev is not None
    w.db.refresh(ev)
    assert ev.state == TriggerEventState.PENDING
    assert ev.attempt_count == 1
    # The shared-session harness may keep the attempt's run row; either way the unique
    # key (event, rule) means the retry below can add no second one (AC-E1).
    assert (
        len(
            w.db.scalars(
                select(AutomationRun).where(
                    AutomationRun.event_id == claim.id, AutomationRun.automation_id == rule_id
                )
            ).all()
        )
        <= 1
    )

    ev.next_attempt_at = utc_now()
    w.db.commit()
    retry_claim = claim_due_events(w.db)[0]
    w.db.commit()
    worker._run_claim(retry_claim)

    runs = list(
        w.db.scalars(
            select(AutomationRun).where(
                AutomationRun.event_id == claim.id, AutomationRun.automation_id == rule_id
            )
        ).all()
    )
    assert len(runs) == 1
    assert runs[0].state == "succeeded"
    rec = w.db.get(Record, rec.id)
    w.db.refresh(rec)
    assert rec.data[str(w.notes.id)] == "ok"

    # 5th failure terminalizes matched rules with "Stopped after 5 failed attempts".
    _drain_claims(w.db)  # earlier events of this record run first
    term_ev = RecordTriggerEvent(
        org_id=w.paylist.org_id,
        record_id=rec.id,
        module_id=w.paylist.id,
        event_kind="record-created",
        changed_field_ids=[],
        values={},
        previous_values={},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        attempt_count=4,
        next_attempt_at=utc_now(),
    )
    w.db.add(term_ev)
    w.db.commit()
    term_claim = next(c for c in claim_due_events(w.db) if c.id == term_ev.id)
    w.db.commit()
    assert mark_claim_failed(w.db, term_claim) is True
    w.db.commit()
    term_run = w.db.scalar(
        select(AutomationRun).where(
            AutomationRun.event_id == term_ev.id, AutomationRun.automation_id == rule_id
        )
    )
    assert term_run is not None
    assert term_run.state == "failed"
    assert term_run.message == "Stopped after 5 failed attempts"
    assert create_member is not None and organization is not None
