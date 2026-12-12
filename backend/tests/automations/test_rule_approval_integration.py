"""S8 cross-department approval integration tests (spec `automations-approval`, AP-1 to AP-9).

Covers:
- AP-1, AP-2: a cross-department create saves off with "Waiting for Finance approval"; a
  Finance manager approves and the owner can then enable it; a Payroll-only manager cannot.
- AP-3: editing the cross action clears approvals and switches off; editing When, If or a
  same-department action keeps them.
- AP-4, AP-5: withdraw switches off; enable without approval is 409 approval_required; a
  stale fingerprint is 409 approval_stale.
- AP-6: a run without a current approval is refused with "Waiting for <Department> approval"
  and writes nothing.
- AP-7: a third-department manager and a module-level manager are refused; another
  organization's ids answer 404.
- AP-8: cross-department notify/post/Board actions stay refused at save.
- AP-9: the target manager sees only the cross-department actions.
- A2, A4: approve and withdraw are audited; closing the automation deletes approvals.
- RLS: ``automation_approvals`` rows stay inside the bound organization.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.database import get_db
from app.core.database.organization_scope import apply_connection_scope
from app.systems.access.policy import checks as checks_module
from app.systems.access.policy.models import AccessLevel, GroupAccess
from app.systems.access.users.models import User, UserRole
from app.systems.boards.kanban_models import BoardStage
from app.systems.boards.models import Board, BoardScope, BoardStatus
from app.systems.comms.conversations.models import CommsCategory, CommsConversation
from app.systems.manage.audit.models import AuditLog
from app.systems.manage.licensing import license_file
from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.models import InstallationLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.openview.automations import approvals_router as approvals_router_module
from app.systems.openview.automations.approvals_router import router as approvals_router
from app.systems.openview.automations.rules_router import router as rules_router
from app.systems.sandbox.automations import approvals as approvals_module
from app.systems.sandbox.automations.models import Automation, AutomationApproval, AutomationRun
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.execution import claim_due_events
from app.systems.sandbox.record_triggers.runner import execute_claim
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.router import create_record
from app.systems.sandbox.records.schemas import RecordCreate
from tests.conftest import guarded_create_engine
from tests.licensing.support import development_public_key, install, license_text
from tests.live_session_support import with_live_session
from tests.rbac.support import add_department, add_module, add_user, make_group_access

pytestmark = pytest.mark.integration


@dataclass
class _ApprovalWorld:
    db: Session
    dept: Department
    finance: Department
    ops: Department
    paylist: Module
    disbursement: Module
    status: Field
    take_home: Field
    amount: Field
    note: Field
    link: Field
    finance_channel: CommsConversation
    finance_stage: BoardStage
    payroll_manager: User
    finance_manager: User
    ops_manager: User
    module_manager: User
    blind_manager: User
    writer: User
    admin: User
    outsider: User
    finance_grant: GroupAccess

    def client(self, user: User) -> TestClient:
        app = FastAPI()
        app.include_router(rules_router, prefix="/api")
        app.include_router(approvals_router, prefix="/api")
        app.dependency_overrides[get_db] = lambda: self.db
        return with_live_session(TestClient(app), self.db, user)


@pytest.fixture
def approval_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> Iterator[_ApprovalWorld]:
    monkeypatch.setattr(license_file, "DEVELOPMENT_PUBLIC_KEY", development_public_key())
    forget_cached_state()
    db = integration_owner_db
    install(db, license_text(Edition.OFFICE))

    suffix = uuid7().hex[-8:]
    dept = add_department(db, f"Payroll {suffix}")
    finance = add_department(db, f"Finance {suffix}")
    ops = add_department(db, f"Ops {suffix}")
    paylist = add_module(db, dept, f"Paylists {suffix}")
    disbursement = add_module(db, finance, f"Disbursements {suffix}")
    add_module(db, ops, f"Ledger {suffix}")

    payroll_manager = add_user(db, f"appr-payroll-{suffix}", role=UserRole.MEMBER)
    finance_manager = add_user(db, f"appr-finance-{suffix}", role=UserRole.MEMBER)
    ops_manager = add_user(db, f"appr-ops-{suffix}", role=UserRole.MEMBER)
    module_manager = add_user(db, f"appr-module-{suffix}", role=UserRole.MEMBER)
    blind_manager = add_user(db, f"appr-blind-{suffix}", role=UserRole.MEMBER)
    writer = add_user(db, f"appr-writer-{suffix}", role=UserRole.MEMBER)
    admin = add_user(db, f"appr-admin-{suffix}", role=UserRole.ADMIN)
    outsider = add_user(db, f"appr-outsider-{suffix}", role=UserRole.MEMBER)

    make_group_access(db, [payroll_manager], dept, None, level=AccessLevel.MANAGE)
    # A cross-department create needs the saver to read the foreign module (S8 review).
    make_group_access(db, [payroll_manager], finance, disbursement, level=AccessLevel.READ)
    finance_grant = make_group_access(
        db, [finance_manager], finance, None, level=AccessLevel.MANAGE
    )
    make_group_access(db, [ops_manager], ops, None, level=AccessLevel.MANAGE)
    make_group_access(db, [module_manager], dept, paylist, level=AccessLevel.MANAGE)
    make_group_access(db, [blind_manager], dept, None, level=AccessLevel.MANAGE)
    make_group_access(db, [writer], dept, paylist, level=AccessLevel.WRITE)

    status = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Status",
        type=FieldType.SELECT,
        required=False,
        position=0,
        config={"options": [{"id": "draft", "label": "Draft"}, {"id": "paid", "label": "Paid"}]},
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
    db.add_all([status, salary])
    db.flush()
    take_home = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Take-home",
        type=FieldType.CALCULATED,
        required=False,
        position=2,
        config={
            "expression": f"{{f:{salary.id}}} * 0.8",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
        added_by_department_id=dept.id,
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
    note = Field(
        org_id=disbursement.org_id,
        module_id=disbursement.id,
        name="Note",
        type=FieldType.TEXT,
        required=False,
        position=1,
        config={},
    )
    link = Field(
        org_id=disbursement.org_id,
        module_id=disbursement.id,
        name="Paylist",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=2,
        config={},
        relationship_target_module_id=paylist.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=False,
    )
    db.add_all([take_home, amount, note, link])

    category = CommsCategory(
        id=uuid7(),
        org_id=finance.org_id,
        name=f"Finance Comms {suffix}",
        position=0,
        department_id=finance.id,
    )
    db.add(category)
    db.flush()
    finance_channel = CommsConversation(
        id=uuid7(),
        org_id=finance.org_id,
        kind="channel",
        scope="department",
        category_id=category.id,
        department_id=finance.id,
        name=f"#finance-{suffix}",
        topic="",
        position=0,
        created_by=finance_manager.id,
    )
    finance_board = Board(
        org_id=finance.org_id,
        scope=BoardScope.DEPARTMENT.value,
        department_id=finance.id,
        name=f"Finance Board {suffix}",
        status=BoardStatus.ACTIVE.value,
    )
    db.add_all([finance_channel, finance_board])
    db.flush()
    finance_stage = BoardStage(
        org_id=finance.org_id,
        board_id=finance_board.id,
        name="Finance queue",
        position=0,
        color="chart-2",
    )
    db.add(finance_stage)
    db.commit()

    try:
        yield _ApprovalWorld(
            db=db,
            dept=dept,
            finance=finance,
            ops=ops,
            paylist=paylist,
            disbursement=disbursement,
            status=status,
            take_home=take_home,
            amount=amount,
            note=note,
            link=link,
            finance_channel=finance_channel,
            finance_stage=finance_stage,
            payroll_manager=payroll_manager,
            finance_manager=finance_manager,
            ops_manager=ops_manager,
            module_manager=module_manager,
            blind_manager=blind_manager,
            writer=writer,
            admin=admin,
            outsider=outsider,
            finance_grant=finance_grant,
        )
    finally:
        for row in db.scalars(select(InstallationLicense)).all():
            db.delete(row)
        db.commit()
        forget_cached_state()


def _cross_rule(
    client: TestClient,
    world: _ApprovalWorld,
    *,
    name: str = "Create disbursement",
    copy_value: Any = "120",
) -> dict[str, Any]:
    body = {
        "name": name,
        "when_kind": "record-created",
        "match": "all",
        "conditions": [],
        "actions": [
            {
                "kind": "create_record",
                "module_id": str(world.disbursement.id),
                "link_field_id": str(world.link.id),
                "values": [
                    {"field_id": str(world.amount.id), "value": {"literal": copy_value}},
                    {"field_id": str(world.note.id), "value": {"literal": "From Payroll"}},
                ],
            },
            {
                "kind": "set_field",
                "field_id": str(world.status.id),
                "value": {"literal": "paid"},
            },
        ],
    }
    response = client.post(f"/api/modules/{world.paylist.id}/automations", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def _approve(
    client: TestClient, world: _ApprovalWorld, automation_id: str, fingerprint: str
) -> Any:
    return client.post(
        f"/api/departments/{world.finance.id}/automation-approvals/{automation_id}/approve",
        json={"fingerprint": fingerprint},
    )


def _drain(db: Session, *, max_steps: int = 20) -> int:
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


def test_cross_department_approval_lifecycle_and_permissions(
    approval_world: _ApprovalWorld,
) -> None:
    """AP-1 to AP-5, AP-9, A4: waiting, approve, enable, edit clears, withdraw, audit, delete."""

    w = approval_world
    with w.client(w.payroll_manager) as payroll:
        created = _cross_rule(payroll, w)
        rule_id = UUID(created["id"])
        assert created["enabled"] is False
        assert created["approvals"] == [
            {
                "department_id": str(w.finance.id),
                "department_name": w.finance.department_name,
                "state": "waiting",
            }
        ]
        assert created["actions"][0]["cross_department"] is True

        # Targets offer the Finance module with its department name (spec API table).
        targets = payroll.get(f"/api/modules/{w.paylist.id}/automation-targets")
        assert targets.status_code == 200
        finance_module = next(
            item for item in targets.json()["modules"] if item["id"] == str(w.disbursement.id)
        )
        assert finance_module["department_id"] == str(w.finance.id)
        assert finance_module["department_name"] == w.finance.department_name
        assert [link["name"] for link in finance_module["links_to_this"]] == ["Paylist"]

        # AP-5: enabling without approval is 409 approval_required with the missing department.
        blocked = payroll.patch(
            f"/api/automations/{rule_id}",
            json={"enabled": True},
            headers={"If-Match": f'"{created["updated_at"]}"'},
        )
        assert blocked.status_code == 409
        assert blocked.json()["detail"]["code"] == "approval_required"
        assert blocked.json()["detail"]["departments"] == [
            {"id": str(w.finance.id), "name": w.finance.department_name}
        ]

        # AP-2: the Payroll manager cannot approve Finance's row (403, not 404).
        denied = payroll.post(
            f"/api/departments/{w.finance.id}/automation-approvals/{rule_id}/approve",
            json={"fingerprint": "0" * 64},
        )
        assert denied.status_code == 403

    with w.client(w.finance_manager) as finance_manager:
        listing = finance_manager.get(f"/api/departments/{w.finance.id}/automation-approvals")
        assert listing.status_code == 200, listing.text
        items = listing.json()["items"]
        assert [item["automation_id"] for item in items] == [str(rule_id)]
        item = items[0]
        assert item["state"] == "waiting"
        assert item["automation_name"] == "Create disbursement"
        assert item["source_department_id"] == str(w.dept.id)
        assert item["source_department_name"] == w.dept.department_name
        assert item["source_module_name"] == w.paylist.module_name
        # AP-9: only the cross-department action, with the values it copies.
        assert len(item["actions"]) == 1
        action = item["actions"][0]
        assert action["module_name"] == w.disbursement.module_name
        assert action["link_field_name"] == "Paylist"
        assert action["values"][0]["field_name"] == "Amount"
        assert action["values"][1]["field_name"] == "Note"
        assert action["values"][1]["value"] == {"literal": "From Payroll"}

        stale = _approve(finance_manager, w, str(rule_id), "0" * 64)
        assert stale.status_code == 409
        assert stale.json()["detail"]["code"] == "approval_stale"
        assert (
            w.db.scalar(
                select(AutomationApproval).where(
                    AutomationApproval.automation_id == rule_id
                )
            )
            is None
        )

        approved = _approve(finance_manager, w, str(rule_id), item["fingerprint"])
        assert approved.status_code == 200, approved.text
        assert approved.json()["state"] == "approved"
        assert approved.json()["approved_by_name"] == w.finance_manager.username
        assert approved.json()["approved_at"] is not None

    with w.client(w.payroll_manager) as payroll:
        current = payroll.get(f"/api/automations/{rule_id}").json()
        assert current["approvals"][0]["state"] == "approved"

        enabled = payroll.patch(
            f"/api/automations/{rule_id}",
            json={"enabled": True},
            headers={"If-Match": f'"{current["updated_at"]}"'},
        )
        assert enabled.status_code == 200, enabled.text
        assert enabled.json()["enabled"] is True

        # AP-3: changing When, If or a same-department action keeps the approval.
        when_change = payroll.patch(
            f"/api/automations/{rule_id}",
            json={
                "conditions": [
                    {"left": "{Status}", "operator": "=", "right": {"literal": "draft"}}
                ]
            },
            headers={"If-Match": f'"{enabled.json()["updated_at"]}"'},
        )
        assert when_change.status_code == 200, when_change.text
        assert when_change.json()["enabled"] is True
        assert when_change.json()["approvals"][0]["state"] == "approved"

        same_dept_change = payroll.patch(
            f"/api/automations/{rule_id}",
            json={
                "actions": [
                    when_change.json()["actions"][0],
                    {
                        "kind": "set_field",
                        "field_id": str(w.status.id),
                        "value": {"literal": "draft"},
                    },
                ]
            },
            headers={"If-Match": f'"{when_change.json()["updated_at"]}"'},
        )
        assert same_dept_change.status_code == 200, same_dept_change.text
        assert same_dept_change.json()["enabled"] is True
        assert same_dept_change.json()["approvals"][0]["state"] == "approved"

        # AP-3: changing a copied value clears the approval and switches off (A4).
        cross_change = payroll.patch(
            f"/api/automations/{rule_id}",
            json={
                "actions": [
                    {
                        "kind": "create_record",
                        "module_id": str(w.disbursement.id),
                        "link_field_id": str(w.link.id),
                        "values": [
                            {"field_id": str(w.amount.id), "value": {"literal": "999"}},
                            {"field_id": str(w.note.id), "value": {"literal": "From Payroll"}},
                        ],
                    },
                    same_dept_change.json()["actions"][1],
                ]
            },
            headers={"If-Match": f'"{same_dept_change.json()["updated_at"]}"'},
        )
        assert cross_change.status_code == 200, cross_change.text
        assert cross_change.json()["enabled"] is False
        assert cross_change.json()["enabled_by"] is None
        assert cross_change.json()["approvals"][0]["state"] == "waiting"
        assert (
            w.db.scalar(
                select(AutomationApproval).where(
                    AutomationApproval.automation_id == rule_id
                )
            )
            is None
        )

    with w.client(w.finance_manager) as finance_manager:
        listing = finance_manager.get(f"/api/departments/{w.finance.id}/automation-approvals")
        item = listing.json()["items"][0]
        assert item["state"] == "waiting"
        assert _approve(finance_manager, w, str(rule_id), item["fingerprint"]).status_code == 200

        # AP-4, A8: withdraw deletes the row and switches the automation off.
        withdrawn = finance_manager.delete(
            f"/api/departments/{w.finance.id}/automation-approvals/{rule_id}"
        )
        assert withdrawn.status_code == 204
        w.db.expire_all()
        refreshed = w.db.get(Automation, rule_id)
        assert refreshed is not None
        assert refreshed.enabled is False
        assert refreshed.enabled_by is None
        assert (
            w.db.scalar(
                select(AutomationApproval).where(
                    AutomationApproval.automation_id == rule_id
                )
            )
            is None
        )
        assert (
            finance_manager.get(f"/api/departments/{w.finance.id}/automation-approvals")
            .json()["items"][0]["state"]
            == "waiting"
        )

    # A2: approve and withdraw are audited.
    actions = [
        (str(row.action), row.performed_by)
        for row in w.db.scalars(
            select(AuditLog)
            .where(AuditLog.entity_type == "automation_approvals")
            .order_by(AuditLog.created_at, AuditLog.id)
        ).all()
    ]
    assert ("create", w.finance_manager.id) in actions
    assert ("delete", w.finance_manager.id) in actions

    # A4: closing the automation deletes its approvals.
    with w.client(w.finance_manager) as finance_manager:
        listing = finance_manager.get(f"/api/departments/{w.finance.id}/automation-approvals")
        _approve(
            finance_manager,
            w,
            str(rule_id),
            listing.json()["items"][0]["fingerprint"],
        )
    with w.client(w.payroll_manager) as payroll:
        assert payroll.delete(f"/api/automations/{rule_id}").status_code == 204
    w.db.expire_all()
    assert (
        w.db.scalar(
            select(AutomationApproval).where(AutomationApproval.automation_id == rule_id)
        )
        is None
    )


def test_approval_permissions_and_other_department_actions(
    approval_world: _ApprovalWorld,
) -> None:
    """AP-7, AP-8: target-department manage only; notify/post/Board stay department-only."""

    w = approval_world
    with w.client(w.payroll_manager) as payroll:
        created = _cross_rule(payroll, w, name="Permission rule")
        rule_id = created["id"]

    for denied in (w.ops_manager, w.module_manager, w.outsider):
        with w.client(denied) as client:
            assert (
                client.get(f"/api/departments/{w.finance.id}/automation-approvals").status_code
                == 403
            )
            assert (
                client.post(
                    f"/api/departments/{w.finance.id}/automation-approvals/{rule_id}/approve",
                    json={"fingerprint": "0" * 64},
                ).status_code
                == 403
            )
            assert (
                client.delete(
                    f"/api/departments/{w.finance.id}/automation-approvals/{rule_id}"
                ).status_code
                == 403
            )

    with w.client(w.admin) as admin:
        assert admin.get(f"/api/departments/{w.finance.id}/automation-approvals").status_code == 200

    # Another organization's ids answer 404, never data from this organization.
    with w.client(w.finance_manager) as finance_manager:
        other_department = uuid7()
        assert (
            finance_manager.get(
                f"/api/departments/{other_department}/automation-approvals"
            ).status_code
            == 404
        )
        assert (
            finance_manager.post(
                f"/api/departments/{other_department}/automation-approvals/{uuid7()}/approve",
                json={"fingerprint": "0" * 64},
            ).status_code
            == 404
        )
        assert (
            finance_manager.get(f"/api/departments/{w.finance.id}/automation-approvals")
            .json()["items"][0]["automation_id"]
            == rule_id
        )

    # AP-8: a cross-department post or Board stage is still refused at save.
    with w.client(w.payroll_manager) as payroll:
        targets = payroll.get(f"/api/modules/{w.paylist.id}/automation-targets").json()
        assert str(w.finance_channel.id) not in {item["id"] for item in targets["channels"]}
        # The Finance Board is not offered; Payroll has none.
        assert targets["board"] is None
        for action in (
            {
                "kind": "post",
                "conversation_id": str(w.finance_channel.id),
                "message": "Hi",
            },
            {
                "kind": "board_card",
                "title": "Hi",
                "stage_id": str(w.finance_stage.id),
            },
        ):
            refused = payroll.post(
                f"/api/modules/{w.paylist.id}/automations",
                json={
                    "name": f"Refused {action['kind']}",
                    "when_kind": "record-created",
                    "match": "all",
                    "conditions": [],
                    "actions": [action],
                },
            )
            assert refused.status_code == 422, refused.text
            assert refused.json()["detail"]["reason"] == "outside_department"


def test_foreign_target_requires_read_access(approval_world: _ApprovalWorld) -> None:
    """S8 review: an unreadable foreign module stays hidden and is refused like an unknown one."""

    w = approval_world
    hidden_target = {
        "name": "Hidden disbursement",
        "when_kind": "record-created",
        "match": "all",
        "conditions": [],
        "actions": [
            {
                "kind": "create_record",
                "module_id": str(w.disbursement.id),
                "link_field_id": str(w.link.id),
                "values": [{"field_id": str(w.amount.id), "value": {"literal": "10"}}],
            }
        ],
    }
    with w.client(w.blind_manager) as blind:
        targets = blind.get(f"/api/modules/{w.paylist.id}/automation-targets")
        assert targets.status_code == 200
        assert str(w.disbursement.id) not in {item["id"] for item in targets.json()["modules"]}
        blocked = blind.post(f"/api/modules/{w.paylist.id}/automations", json=hidden_target)
        unknown = blind.post(
            f"/api/modules/{w.paylist.id}/automations",
            json={
                **hidden_target,
                "actions": [{**hidden_target["actions"][0], "module_id": str(uuid7())}],
            },
        )
    assert blocked.status_code == 422, blocked.text
    assert unknown.status_code == 422, unknown.text
    # Refused the same way as an unknown module: the foreign module stays hidden.
    assert blocked.json()["detail"] == unknown.json()["detail"]
    assert blocked.json()["detail"]["reason"] == "outside_department"

    with w.client(w.payroll_manager) as payroll:
        offered = {
            item["id"]: item
            for item in payroll.get(
                f"/api/modules/{w.paylist.id}/automation-targets"
            ).json()["modules"]
        }
    finance_module = offered[str(w.disbursement.id)]
    assert finance_module["department_id"] == str(w.finance.id)
    assert finance_module["department_name"] == w.finance.department_name


def test_approve_rechecks_department_manage_under_lock(
    approval_world: _ApprovalWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """S8 review: a revoked target-department manager cannot approve; no row is written."""

    w = approval_world
    with w.client(w.payroll_manager) as payroll:
        created = _cross_rule(payroll, w, name="Fresh approval")
        rule_id = UUID(created["id"])
    with w.client(w.finance_manager) as finance_manager:
        listing = finance_manager.get(f"/api/departments/{w.finance.id}/automation-approvals")
        item = next(
            entry for entry in listing.json()["items"] if entry["automation_id"] == str(rule_id)
        )
        # The level read at the start of the transaction is stale once the grant is removed;
        # only the locked fresh check can refuse the approval.
        monkeypatch.setattr(
            approvals_router_module, "require_department_manage", lambda *_a, **_kw: None
        )
        fresh_calls: list[UUID] = []
        real_fresh = checks_module.require_fresh_department_manage

        def record_fresh(*args: Any, **kwargs: Any) -> Any:
            fresh_calls.append(kwargs["department_id"])
            return real_fresh(*args, **kwargs)

        monkeypatch.setattr(
            approvals_router_module, "require_fresh_department_manage", record_fresh
        )
        w.db.delete(w.finance_grant)
        w.db.flush()
        denied = _approve(finance_manager, w, str(rule_id), item["fingerprint"])
    assert fresh_calls == [w.finance.id]
    assert denied.status_code == 403, denied.text
    w.db.expire_all()
    assert (
        w.db.scalar(select(AutomationApproval).where(AutomationApproval.automation_id == rule_id))
        is None
    )


def test_approve_refuses_an_automation_that_needs_repair(approval_world: _ApprovalWorld) -> None:
    """S8 review: an automation marked for repair cannot be approved."""

    w = approval_world
    with w.client(w.payroll_manager) as payroll:
        created = _cross_rule(payroll, w, name="Repair approval")
        rule_id = UUID(created["id"])
    rule = w.db.get(Automation, rule_id)
    assert rule is not None
    rule.repair = {"reason": "field_closed", "field_id": str(w.amount.id)}
    w.db.commit()

    with w.client(w.finance_manager) as finance_manager:
        listing = finance_manager.get(f"/api/departments/{w.finance.id}/automation-approvals")
        item = next(
            entry for entry in listing.json()["items"] if entry["automation_id"] == str(rule_id)
        )
        refused = _approve(finance_manager, w, str(rule_id), item["fingerprint"])
    assert refused.status_code == 409, refused.text
    assert refused.json()["detail"]["code"] == "automation_needs_repair"
    assert refused.json()["detail"]["message"] == "Repair this automation before enabling it"
    w.db.expire_all()
    assert (
        w.db.scalar(select(AutomationApproval).where(AutomationApproval.automation_id == rule_id))
        is None
    )


def test_approval_list_skips_a_closed_source_module(approval_world: _ApprovalWorld) -> None:
    """S8 review: the A9 list and approve agree that a closed source module hides its automation."""

    w = approval_world
    with w.client(w.payroll_manager) as payroll:
        created = _cross_rule(payroll, w, name="Closed module rule")
        rule_id = created["id"]
    module = w.db.get(Module, w.paylist.id)
    assert module is not None
    module.is_deleted = True
    module.deleted_at = utc_now()
    w.db.commit()

    with w.client(w.finance_manager) as finance_manager:
        listing = finance_manager.get(f"/api/departments/{w.finance.id}/automation-approvals")
        assert listing.status_code == 200
        assert rule_id not in {item["automation_id"] for item in listing.json()["items"]}
        approve = _approve(finance_manager, w, rule_id, "0" * 64)
    assert approve.status_code == 404


def test_approve_reports_stale_when_the_item_is_no_longer_listed(
    approval_world: _ApprovalWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """S8 review: a concurrent change that removes the cross action answers 409, never 500."""

    w = approval_world
    with w.client(w.payroll_manager) as payroll:
        created = _cross_rule(payroll, w, name="Stale approval item")
        rule_id = UUID(created["id"])
    with w.client(w.finance_manager) as finance_manager:
        listing = finance_manager.get(f"/api/departments/{w.finance.id}/automation-approvals")
        item = next(
            entry for entry in listing.json()["items"] if entry["automation_id"] == str(rule_id)
        )
        monkeypatch.setattr(
            approvals_module, "department_approval_items", lambda *_a, **_kw: []
        )
        stale = _approve(finance_manager, w, str(rule_id), item["fingerprint"])
    assert stale.status_code == 409, stale.text
    assert stale.json()["detail"]["code"] == "approval_stale"


def test_run_without_current_approval_is_refused_and_writes_nothing(
    approval_world: _ApprovalWorld,
) -> None:
    """AP-6, A6: missing or stale approval gives refused with the waiting message, no writes."""

    w = approval_world
    rule = Automation(
        org_id=w.paylist.org_id,
        module_id=w.paylist.id,
        added_by_department_id=w.dept.id,
        name="Approved cross create",
        enabled=True,
        enabled_by=w.payroll_manager.id,
        when_kind="record-created",
        match="all",
        conditions=[],
        actions=[
            {
                "kind": "create_record",
                "module_id": str(w.disbursement.id),
                "link_field_id": str(w.link.id),
                "values": [{"field_id": str(w.amount.id), "value": {"literal": "50"}}],
            }
        ],
        position=0,
    )
    w.db.add(rule)
    w.db.commit()
    message = f"Waiting for {w.finance.department_name} approval"

    def target_count() -> int:
        return len(
            w.db.scalars(
                select(Record).where(
                    Record.module_id == w.disbursement.id, Record.is_deleted.is_(False)
                )
            ).all()
        )

    def run(refused: bool) -> None:
        source = create_record(RecordCreate(module_id=w.paylist.id, data={}), w.writer, w.db)
        w.db.commit()
        assert _drain(w.db) >= 1
        run_row = w.db.scalar(
            select(AutomationRun)
            .where(
                AutomationRun.record_id == source.id,
                AutomationRun.automation_id == rule.id,
            )
            .order_by(AutomationRun.created_at.desc(), AutomationRun.id.desc())
        )
        assert run_row is not None
        if refused:
            assert run_row.state == "refused"
            assert run_row.message == message
        else:
            assert run_row.state == "succeeded", run_row.message

    before = target_count()
    run(refused=True)
    assert target_count() == before

    with w.client(w.finance_manager) as finance_manager:
        listing = finance_manager.get(f"/api/departments/{w.finance.id}/automation-approvals")
        item = next(
            entry for entry in listing.json()["items"] if entry["automation_id"] == str(rule.id)
        )
        assert _approve(finance_manager, w, str(rule.id), item["fingerprint"]).status_code == 200

    run(refused=False)
    assert target_count() == before + 1

    approval = w.db.scalar(
        select(AutomationApproval).where(AutomationApproval.automation_id == rule.id)
    )
    assert approval is not None
    approval.fingerprint = "0" * 64
    w.db.commit()

    run(refused=True)
    assert target_count() == before + 1


def test_approval_rls_isolates_organizations(integration_owner_db: Session) -> None:
    """A2, AP-7: the runtime role sees only the bound organization's approval rows."""

    owner = guarded_create_engine(os.environ["MIGRATION_DATABASE_URL"])
    runtime = guarded_create_engine(os.environ["TEST_DATABASE_URL"])
    org_a, org_b = uuid7(), uuid7()
    dept_a, dept_b = uuid7(), uuid7()
    finance_a, finance_b = uuid7(), uuid7()
    mod_a, mod_b = uuid7(), uuid7()
    auto_a, auto_b = uuid7(), uuid7()
    approval_a, approval_b = uuid7(), uuid7()
    approver_id = uuid7()
    del integration_owner_db

    with owner.begin() as conn:
        conn.execute(
            User.__table__.insert().values(
                id=approver_id,
                email=f"approval-rls-{uuid7().hex[-8:]}@example.test",
                username=f"approval-rls-{uuid7().hex[-8:]}",
                status="active",
            )
        )
        for org_id, dept_id, finance_id, mod_id, auto_id, approval_id in (
            (org_a, dept_a, finance_a, mod_a, auto_a, approval_a),
            (org_b, dept_b, finance_b, mod_b, auto_b, approval_b),
        ):
            conn.execute(
                WorkspaceProfile.__table__.insert().values(
                    id=org_id,
                    slug=f"rls-approval-{uuid7().hex[-8:]}",
                    display_name="RLS",
                    timezone="UTC",
                    locale="en-US",
                )
            )
            for department_id, name in ((dept_id, "Payroll"), (finance_id, "Finance")):
                conn.execute(
                    Department.__table__.insert().values(
                        id=department_id, org_id=org_id, department_name=f"{name}-{org_id.hex[:6]}"
                    )
                )
            conn.execute(
                Module.__table__.insert().values(
                    id=mod_id,
                    org_id=org_id,
                    department_id=dept_id,
                    module_name=f"M-{org_id.hex[:6]}",
                )
            )
            conn.execute(
                Automation.__table__.insert().values(
                    id=auto_id,
                    org_id=org_id,
                    module_id=mod_id,
                    added_by_department_id=dept_id,
                    name=f"Rule-{org_id.hex[:6]}",
                    when_kind="record-created",
                    match="all",
                    conditions=[],
                    actions=[{"kind": "board_card", "title": "x", "stage_id": str(uuid7())}],
                    enabled=False,
                    position=0,
                )
            )
            conn.execute(
                AutomationApproval.__table__.insert().values(
                    id=approval_id,
                    org_id=org_id,
                    automation_id=auto_id,
                    department_id=finance_id,
                    fingerprint="a" * 64,
                    approved_by=approver_id,
                )
            )
    try:
        with runtime.connect() as conn:
            assert set(conn.scalars(text("SELECT id FROM public.automation_approvals"))) == set()
            conn.rollback()
            apply_connection_scope(conn, org_a)
            assert set(conn.scalars(text("SELECT id FROM public.automation_approvals"))) == {
                approval_a
            }
            conn.rollback()
            apply_connection_scope(conn, org_b)
            assert set(conn.scalars(text("SELECT id FROM public.automation_approvals"))) == {
                approval_b
            }
            conn.commit()
    finally:
        with owner.begin() as conn:
            for tbl in (
                "automation_approvals",
                "automations",
                "modules",
                "departments",
            ):
                conn.execute(
                    text(f"DELETE FROM public.{tbl} WHERE org_id IN (:a, :b)"),
                    {"a": org_a, "b": org_b},
                )
            conn.execute(
                text("DELETE FROM public.organizations WHERE id IN (:a, :b)"),
                {"a": org_a, "b": org_b},
            )
            conn.execute(
                text("DELETE FROM public.users WHERE id = :id"), {"id": approver_id}
            )
        owner.dispose()
        runtime.dispose()
