"""SP-U5: integration tests for event person stamping and CO-3 ('who made the change') rules.

Covers:
- AC-SP13: ``is_field`` and ``is_not_field`` on user saves vs rule-caused events (``no_person``
  skip message, negations also not met with no person, and ``previous_values`` on edits).
- AC-SP14: D6b dependent events carry the saving person (``in_group`` met for Leads member,
  not met for non-member, ``no_person`` when rule-caused); Try evaluates CO-3 as the person
  trying and returns ``who_as``.
- Spec 5.1 route validation: 422 ``group_not_manageable``, ``field_unavailable``, and
  ``who_not_allowed_in_when``.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import get_current_user
from app.core.database import get_db
from app.systems.access.policy.models import AccessLevel, Group
from app.systems.access.users.models import User, UserRole
from app.systems.manage.audit.context import set_audit_actor
from app.systems.manage.licensing import license_file
from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.models import InstallationLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.openview.automations.rules_router import router as automation_rules_router
from app.systems.sandbox.automations.models import AutomationRun
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.execution import claim_due_events
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent, TriggerEventState
from app.systems.sandbox.record_triggers.runner import execute_claim
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.router import router as records_router
from app.systems.sandbox.relationships.router import router as relationships_router
from tests.licensing.support import development_public_key, install, license_text
from tests.live_session_support import with_live_session
from tests.organization_scope_support import scoped_override
from tests.rbac.support import add_department, add_module, add_user, make_group_access
from tests.record_versions import record_version

pytestmark = pytest.mark.integration


@dataclass
class _WhoWorld:
    db: Session
    dept: Department
    other_dept: Department
    requests: Module
    paylist: Module
    receivable: Module
    status: Field
    approver: Field
    requested_by: Field
    notes: Field
    audit_note: Field
    trigger_flag: Field
    salary: Field
    auto_trigger: Field
    link_field: Field
    budget: Field
    remaining: Field
    recv_flag: Field
    dept_manager: User
    member_a: User
    member_b: User
    leads_group: Group
    other_group: Group

    def client(self, user: User) -> TestClient:
        app = FastAPI()
        app.include_router(automation_rules_router, prefix="/api")
        app.include_router(records_router, prefix="/api")
        app.include_router(relationships_router, prefix="/api")
        app.dependency_overrides[get_db] = lambda: self.db
        client = with_live_session(TestClient(app), self.db, user)

        def _bound_user() -> User:
            set_audit_actor(self.db, user.id)
            return user

        app.dependency_overrides[get_current_user] = scoped_override(_bound_user)
        return client


def _drain_claims(db: Session, *, max_steps: int = 12) -> int:
    total = 0
    for _ in range(max_steps):
        claims = claim_due_events(db)
        if not claims:
            break
        db.commit()
        for claim in claims:
            execute_claim(db, claim)
            db.commit()
            total += 1
    return total


def _create_and_enable_rule(client: TestClient, module_id: UUID, body: dict[str, Any]) -> UUID:
    created = client.post(f"/api/modules/{module_id}/automations", json=body)
    assert created.status_code == 201, created.text
    rule_id = UUID(created.json()["id"])
    updated_at = created.json()["updated_at"]
    enabled = client.patch(
        f"/api/automations/{rule_id}",
        json={"enabled": True},
        headers={"If-Match": f'"{updated_at}"'},
    )
    assert enabled.status_code == 200, enabled.text
    return rule_id


@pytest.fixture
def who_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> _WhoWorld:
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
    requests = add_module(db, dept, f"Requests {suffix}")
    paylist = add_module(db, dept, f"Paylists {suffix}")
    receivable = add_module(db, dept, f"Receivables {suffix}")

    dept_mgr = add_user(db, f"who-mgr-{suffix}", role=UserRole.MEMBER)
    member_a = add_user(db, f"who-a-{suffix}", role=UserRole.MEMBER)
    member_b = add_user(db, f"who-b-{suffix}", role=UserRole.MEMBER)
    outsider = add_user(db, f"who-out-{suffix}", role=UserRole.MEMBER)
    dept_mgr.display_name = "Mara Manager"
    member_a.display_name = "Alice Lead"
    member_b.display_name = "Bob Member"

    make_group_access(db, [dept_mgr], dept, None, level=AccessLevel.MANAGE)
    leads_access = make_group_access(db, [member_a], dept, requests, level=AccessLevel.WRITE)
    leads_group = db.get(Group, leads_access.group_id)
    assert leads_group is not None
    make_group_access(db, [member_a, member_b], dept, paylist, level=AccessLevel.WRITE)
    make_group_access(db, [member_b], dept, requests, level=AccessLevel.WRITE)
    make_group_access(db, [member_a, member_b], dept, receivable, level=AccessLevel.READ)
    other_access = make_group_access(db, [outsider], other_dept, None, level=AccessLevel.MANAGE)
    other_group = db.get(Group, other_access.group_id)
    assert other_group is not None

    status = Field(
        org_id=requests.org_id,
        module_id=requests.id,
        name="Status",
        type=FieldType.SELECT,
        required=False,
        position=0,
        config={
            "options": [
                {"id": "draft", "label": "Draft"},
                {"id": "submitted", "label": "Submitted"},
                {"id": "approved", "label": "Approved"},
            ]
        },
    )
    approver = Field(
        org_id=requests.org_id,
        module_id=requests.id,
        name="Approver",
        type=FieldType.USER,
        required=False,
        position=1,
        config={},
    )
    requested_by = Field(
        org_id=requests.org_id,
        module_id=requests.id,
        name="Requested by",
        type=FieldType.USER,
        required=False,
        position=2,
        config={},
    )
    notes = Field(
        org_id=requests.org_id,
        module_id=requests.id,
        name="Notes",
        type=FieldType.TEXT,
        required=False,
        position=3,
        config={},
    )
    audit_note = Field(
        org_id=requests.org_id,
        module_id=requests.id,
        name="Audit note",
        type=FieldType.TEXT,
        required=False,
        position=4,
        config={},
    )
    trigger_flag = Field(
        org_id=requests.org_id,
        module_id=requests.id,
        name="Trigger flag",
        type=FieldType.TEXT,
        required=False,
        position=5,
        config={},
    )

    salary = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Salary",
        type=FieldType.NUMBER,
        required=False,
        position=0,
        config={},
    )
    auto_trigger = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Auto trigger",
        type=FieldType.TEXT,
        required=False,
        position=1,
        config={},
    )
    link_field = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Receivable",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=2,
        added_by_department_id=dept.id,
        relationship_target_module_id=receivable.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
        config={},
    )
    budget = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Budget",
        type=FieldType.NUMBER,
        required=False,
        position=0,
        config={},
    )
    recv_flag = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Flag",
        type=FieldType.TEXT,
        required=False,
        position=1,
        config={},
    )
    db.add_all(
        [
            status,
            approver,
            requested_by,
            notes,
            audit_note,
            trigger_flag,
            salary,
            auto_trigger,
            link_field,
            budget,
            recv_flag,
        ]
    )
    db.flush()

    remaining = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Remaining",
        type=FieldType.CALCULATED,
        required=False,
        position=2,
        added_by_department_id=dept.id,
        config={
            "expression": f"{{f:{budget.id}}} - SUM({{l:{link_field.id}:in:{salary.id}}})",
            "kind": "rollup",
            "result_type": "decimal",
            "repair": None,
        },
    )
    db.add(remaining)
    db.commit()

    return _WhoWorld(
        db=db,
        dept=dept,
        other_dept=other_dept,
        requests=requests,
        paylist=paylist,
        receivable=receivable,
        status=status,
        approver=approver,
        requested_by=requested_by,
        notes=notes,
        audit_note=audit_note,
        trigger_flag=trigger_flag,
        salary=salary,
        auto_trigger=auto_trigger,
        link_field=link_field,
        budget=budget,
        remaining=remaining,
        recv_flag=recv_flag,
        dept_manager=dept_mgr,
        member_a=member_a,
        member_b=member_b,
        leads_group=leads_group,
        other_group=other_group,
    )


def test_co3_save_validation_routes(who_world: _WhoWorld) -> None:
    """Spec 5.1: route save validation rejects cross-dept group, non-user field, and when CO-3."""

    w = who_world
    with w.client(w.dept_manager) as mgr:
        bad_group = mgr.post(
            f"/api/modules/{w.requests.id}/automations",
            json={
                "name": "Bad group",
                "when_kind": "field-changed",
                "when_field_id": str(w.status.id),
                "conditions": [{"who": "in_group", "group_id": str(w.other_group.id)}],
                "actions": [
                    {"kind": "set_field", "field_id": str(w.notes.id), "value": {"literal": "x"}}
                ],
            },
        )
        assert bad_group.status_code == 422, bad_group.text
        assert bad_group.json()["detail"]["reason"] == "group_not_manageable"

        bad_field = mgr.post(
            f"/api/modules/{w.requests.id}/automations",
            json={
                "name": "Bad field",
                "when_kind": "field-changed",
                "when_field_id": str(w.status.id),
                "conditions": [{"who": "is_field", "field_id": str(w.notes.id)}],
                "actions": [
                    {"kind": "set_field", "field_id": str(w.notes.id), "value": {"literal": "x"}}
                ],
            },
        )
        assert bad_field.status_code == 422, bad_field.text
        assert bad_field.json()["detail"]["reason"] == "field_unavailable"

        bad_when = mgr.post(
            f"/api/modules/{w.requests.id}/automations",
            json={
                "name": "Bad when",
                "when_kind": "threshold-crossed",
                "when_field_id": str(w.status.id),
                "when_condition": {"who": "in_group", "group_id": str(w.leads_group.id)},
                "conditions": [],
                "actions": [
                    {"kind": "set_field", "field_id": str(w.notes.id), "value": {"literal": "x"}}
                ],
            },
        )
        assert bad_when.status_code == 422, bad_when.text
        assert bad_when.json()["detail"]["reason"] == "who_not_allowed_in_when"


def test_ac_sp13_who_field_conditions_on_user_save_and_rule_chain(
    who_world: _WhoWorld,
) -> None:
    """AC-SP13: is_field runs for Approver, skips for B, and no-person fails both + negation."""

    w = who_world
    with w.client(w.dept_manager) as mgr:
        rule_is_approver = _create_and_enable_rule(
            mgr,
            w.requests.id,
            {
                "name": "Approver rule",
                "when_kind": "field-changed",
                "when_field_id": str(w.status.id),
                "conditions": [{"who": "is_field", "field_id": str(w.approver.id)}],
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": str(w.notes.id),
                        "value": {"literal": "by-approver"},
                    }
                ],
            },
        )
        rule_not_requester = _create_and_enable_rule(
            mgr,
            w.requests.id,
            {
                "name": "Not requester rule",
                "when_kind": "field-changed",
                "when_field_id": str(w.status.id),
                "conditions": [{"who": "is_not_field", "field_id": str(w.requested_by.id)}],
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": str(w.audit_note.id),
                        "value": {"literal": "not-requester"},
                    }
                ],
            },
        )
        _create_and_enable_rule(
            mgr,
            w.requests.id,
            {
                "name": "Auto approve",
                "when_kind": "field-changed",
                "when_field_id": str(w.trigger_flag.id),
                "conditions": [
                    {"left": "{Trigger flag}", "operator": "=", "right": {"literal": "go"}}
                ],
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": str(w.status.id),
                        "value": {"literal": "approved"},
                    }
                ],
            },
        )

    # B creates the request: Requested by = B, Approver = A, Status = draft.
    with w.client(w.member_b) as client_b:
        created = client_b.post(
            "/api/records",
            json={
                "module_id": str(w.requests.id),
                "data": {
                    str(w.status.id): "draft",
                    str(w.approver.id): str(w.member_a.id),
                    str(w.requested_by.id): str(w.member_b.id),
                },
            },
        )
        assert created.status_code == 201, created.text
        rec_id = UUID(created.json()["id"])

    create_ev = w.db.scalar(
        select(RecordTriggerEvent).where(
            RecordTriggerEvent.record_id == rec_id,
            RecordTriggerEvent.event_kind == "record-created",
        )
    )
    assert create_ev is not None
    assert create_ev.performed_by == w.member_b.id
    _drain_claims(w.db)

    # A changes Status to submitted (and also tries changing Approver to B in same save ->
    # SP-D3/SQ8 reads Approver from previous_values = A, so both rules succeed).
    with w.client(w.member_a) as client_a:
        rec = w.db.get(Record, rec_id)
        assert rec is not None
        edit_a = client_a.patch(
            f"/api/records/{rec_id}",
            json={
                "data": {
                    **rec.data,
                    str(w.status.id): "submitted",
                    str(w.approver.id): str(w.member_b.id),
                }
            },
            headers={"If-Match": record_version(w.db, rec_id)},
        )
        assert edit_a.status_code == 200, edit_a.text
    _drain_claims(w.db)

    rec = w.db.get(Record, rec_id)
    w.db.refresh(rec)
    assert rec is not None
    assert rec.data.get(str(w.notes.id)) == "by-approver"
    assert rec.data.get(str(w.audit_note.id)) == "not-requester"

    # Reset Approver back to A and Notes/Audit note to empty; then B changes Status -> skipped.
    with w.client(w.member_a) as client_a:
        reset = client_a.patch(
            f"/api/records/{rec_id}",
            json={
                "data": {
                    str(w.status.id): "submitted",
                    str(w.approver.id): str(w.member_a.id),
                    str(w.requested_by.id): str(w.member_b.id),
                    str(w.notes.id): "",
                    str(w.audit_note.id): "",
                }
            },
            headers={"If-Match": record_version(w.db, rec_id)},
        )
        assert reset.status_code == 200, reset.text
    _drain_claims(w.db)

    with w.client(w.member_b) as client_b:
        rec = w.db.get(Record, rec_id)
        assert rec is not None
        edit_b = client_b.patch(
            f"/api/records/{rec_id}",
            json={"data": {**rec.data, str(w.status.id): "draft"}},
            headers={"If-Match": record_version(w.db, rec_id)},
        )
        assert edit_b.status_code == 200, edit_b.text
    _drain_claims(w.db)

    b_runs = list(
        w.db.scalars(
            select(AutomationRun)
            .where(
                AutomationRun.record_id == rec_id,
                AutomationRun.automation_id.in_([rule_is_approver, rule_not_requester]),
            )
            .order_by(AutomationRun.created_at.desc(), AutomationRun.id.desc())
            .limit(2)
        ).all()
    )
    assert all(r.state == "skipped" and r.message == "Conditions not met" for r in b_runs)

    # Rule-caused Status change: B sets trigger_flag = "go" -> Auto approve sets Status = approved.
    # The child event has performed_by=None, so both is_field and is_not_field skip with no-person.
    with w.client(w.member_b) as client_b:
        rec = w.db.get(Record, rec_id)
        assert rec is not None
        trigger_save = client_b.patch(
            f"/api/records/{rec_id}",
            json={"data": {**rec.data, str(w.trigger_flag.id): "go"}},
            headers={"If-Match": record_version(w.db, rec_id)},
        )
        assert trigger_save.status_code == 200, trigger_save.text
    _drain_claims(w.db)

    child_ev = w.db.scalar(
        select(RecordTriggerEvent)
        .where(
            RecordTriggerEvent.record_id == rec_id,
            RecordTriggerEvent.depth == 1,
            RecordTriggerEvent.state == TriggerEventState.SUCCEEDED,
        )
        .order_by(RecordTriggerEvent.created_at.desc(), RecordTriggerEvent.id.desc())
        .limit(1)
    )
    assert child_ev is not None
    assert child_ev.performed_by is None

    no_person_runs = list(
        w.db.scalars(
            select(AutomationRun).where(
                AutomationRun.event_id == child_ev.id,
                AutomationRun.automation_id.in_([rule_is_approver, rule_not_requester]),
            )
        ).all()
    )
    assert len(no_person_runs) == 2
    assert all(
        r.state == "skipped" and r.message == "Conditions not met: no person made this change"
        for r in no_person_runs
    )

    with w.client(w.dept_manager) as mgr:
        runs_resp = mgr.get(f"/api/automations/{rule_not_requester}/runs")
        assert runs_resp.status_code == 200
        assert runs_resp.json()["items"][0]["message"] == (
            "Conditions not met: no person made this change"
        )


def test_ac_sp14_d6b_event_person_and_group_condition_and_trial(
    who_world: _WhoWorld,
) -> None:
    """AC-SP14: D6b carries saver's person for in_group; rule D6b has None; Try sets who_as."""

    w = who_world
    with w.client(w.dept_manager) as mgr:
        recv_rule = _create_and_enable_rule(
            mgr,
            w.receivable.id,
            {
                "name": "Leads remaining watcher",
                "when_kind": "field-changed",
                "when_field_id": str(w.remaining.id),
                "conditions": [{"who": "in_group", "group_id": str(w.leads_group.id)}],
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": str(w.recv_flag.id),
                        "value": {"literal": "lead-save"},
                    }
                ],
            },
        )
        _create_and_enable_rule(
            mgr,
            w.paylist.id,
            {
                "name": "Auto bump salary",
                "when_kind": "field-changed",
                "when_field_id": str(w.auto_trigger.id),
                "conditions": [
                    {"left": "{Auto trigger}", "operator": "=", "right": {"literal": "bump"}}
                ],
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": str(w.salary.id),
                        "value": {"literal": 300},
                    }
                ],
            },
        )

    # Admin / manager creates Receivable + Paylist and links them.
    with w.client(w.dept_manager) as mgr:
        # Give dept_manager write on receivable/paylist via manage access (already has dept manage).
        recv_res = mgr.post(
            "/api/records",
            json={"module_id": str(w.receivable.id), "data": {str(w.budget.id): 1000}},
        )
        assert recv_res.status_code == 201, recv_res.text
        recv_id = UUID(recv_res.json()["id"])

        pay_res = mgr.post(
            "/api/records",
            json={"module_id": str(w.paylist.id), "data": {str(w.salary.id): 100}},
        )
        assert pay_res.status_code == 201, pay_res.text
        pay_id = UUID(pay_res.json()["id"])

        link_res = mgr.post(
            "/api/relationships",
            json={
                "field_id": str(w.link_field.id),
                "source_record_id": str(pay_id),
                "target_record_id": str(recv_id),
            },
        )
        assert link_res.status_code == 201, link_res.text
    _drain_claims(w.db)

    # 1. Member A (in Leads) updates Paylist Salary -> D6b event on Receivable has performed_by = A.
    with w.client(w.member_a) as client_a:
        pay_rec = w.db.get(Record, pay_id)
        assert pay_rec is not None
        edit_a = client_a.patch(
            f"/api/records/{pay_id}",
            json={"data": {**pay_rec.data, str(w.salary.id): 200}},
            headers={"If-Match": record_version(w.db, pay_id)},
        )
        assert edit_a.status_code == 200, edit_a.text

    d6b_a = w.db.scalar(
        select(RecordTriggerEvent).where(
            RecordTriggerEvent.record_id == recv_id,
            RecordTriggerEvent.state == TriggerEventState.PENDING,
        )
    )
    assert d6b_a is not None
    assert d6b_a.performed_by == w.member_a.id
    _drain_claims(w.db)

    recv_rec = w.db.get(Record, recv_id)
    w.db.refresh(recv_rec)
    assert recv_rec is not None
    assert recv_rec.data.get(str(w.recv_flag.id)) == "lead-save"

    # 2. Member B (not in Leads) updates Paylist Salary -> D6b event has B, rule is skipped.
    with w.client(w.member_b) as client_b:
        pay_rec = w.db.get(Record, pay_id)
        assert pay_rec is not None
        edit_b = client_b.patch(
            f"/api/records/{pay_id}",
            json={"data": {**pay_rec.data, str(w.salary.id): 250}},
            headers={"If-Match": record_version(w.db, pay_id)},
        )
        assert edit_b.status_code == 200, edit_b.text

    d6b_b = w.db.scalar(
        select(RecordTriggerEvent).where(
            RecordTriggerEvent.record_id == recv_id,
            RecordTriggerEvent.state == TriggerEventState.PENDING,
        )
    )
    assert d6b_b is not None
    assert d6b_b.performed_by == w.member_b.id
    _drain_claims(w.db)

    b_run = w.db.scalar(
        select(AutomationRun).where(
            AutomationRun.event_id == d6b_b.id,
            AutomationRun.automation_id == recv_rule,
        )
    )
    assert b_run is not None
    assert b_run.state == "skipped"
    assert b_run.message == "Conditions not met"

    # 3. Rule-caused Salary change -> D6b event has performed_by=None -> no-person skip.
    with w.client(w.member_a) as client_a:
        pay_rec = w.db.get(Record, pay_id)
        assert pay_rec is not None
        edit_auto = client_a.patch(
            f"/api/records/{pay_id}",
            json={"data": {**pay_rec.data, str(w.auto_trigger.id): "bump"}},
            headers={"If-Match": record_version(w.db, pay_id)},
        )
        assert edit_auto.status_code == 200, edit_auto.text
    _drain_claims(w.db)

    d6b_rule = w.db.scalar(
        select(RecordTriggerEvent)
        .where(
            RecordTriggerEvent.record_id == recv_id,
            RecordTriggerEvent.depth >= 2,
        )
        .order_by(RecordTriggerEvent.created_at.desc(), RecordTriggerEvent.id.desc())
        .limit(1)
    )
    assert d6b_rule is not None
    assert d6b_rule.performed_by is None
    rule_run = w.db.scalar(
        select(AutomationRun).where(
            AutomationRun.event_id == d6b_rule.id,
            AutomationRun.automation_id == recv_rule,
        )
    )
    assert rule_run is not None
    assert rule_run.state == "skipped"
    assert rule_run.message == "Conditions not met: no person made this change"

    # 4. Try evaluates CO-3 as the person trying and returns who_as.
    with w.client(w.dept_manager) as mgr:
        trial_res = mgr.post(
            f"/api/modules/{w.receivable.id}/automation-trials",
            json={
                "record_id": str(recv_id),
                "automation": {
                    "name": "Try who",
                    "when_kind": "field-changed",
                    "when_field_id": str(w.remaining.id),
                    "conditions": [{"who": "not_in_group", "group_id": str(w.leads_group.id)}],
                    "actions": [
                        {
                            "kind": "set_field",
                            "field_id": str(w.recv_flag.id),
                            "value": {"literal": "tried"},
                        }
                    ],
                },
            },
        )
        assert trial_res.status_code == 200, trial_res.text
        trial_body = trial_res.json()
        assert trial_body["who_as"] == "Mara Manager"
        assert trial_body["conditions_met"] is True
        assert trial_body["conditions"] == [{"index": 0, "met": True, "left_value": None}]
