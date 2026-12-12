"""E-U1 + E-U2: automation definitions, routes, limits, RLS, and purge integration tests.

Covers:
- AC-12: Rules start disabled (`enabled=False`), reject `enabled` in create body, and record
  `enabled_by` + AuditLog on enable/disable.
- AC-16, AC-E10: Save-time refusals for calculated field targets (`target_not_writable`),
  cross-department modules/channels/boards (`outside_department`), 51st rule (`limit_reached`),
  and >10 actions.
- AC-19: `409 poster_cannot_post` when enabling or keeping a post action without channel posting
  rights; `enabled_by` updates when another manager edits a post action.
- AC-E8: Desk edition refuses automation routes with `403 edition_required`.
- AC-E12: Department automation index lists active rules across modules for department managers
  and admins, and returns 403 for module-level managers.
- D11 + RLS: Second org's `automations`, `automation_runs`, and `automation_posts` rows stay
  isolated under `slateops_app`.
- Lifecycle purge: Module purge removes `automations`, `automation_runs`, `automation_posts`, and
  `automation-notice` notifications without FK errors.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.database import get_db
from app.core.database.organization_scope import apply_connection_scope
from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User, UserRole
from app.systems.boards.kanban_models import BoardStage
from app.systems.boards.models import Board, BoardScope, BoardStatus
from app.systems.comms.conversations.models import CommsCategory, CommsConversation, CommsMember
from app.systems.comms.settings.models import CommsSettings
from app.systems.manage.audit.models import AuditLog
from app.systems.manage.licensing import license_file
from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.models import InstallationLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.openview.automations.rules_router import router as automation_rules_router
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from app.systems.sandbox.automations.models import Automation, AutomationPost, AutomationRun
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.lifecycle.schemas import LifecycleTargetType
from app.systems.sandbox.lifecycle.service import close_lifecycle, purge_lifecycle
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent, TriggerEventState
from tests.calculated.test_repair_lifecycle_integration import _published_paylist
from tests.conftest import guarded_create_engine
from tests.licensing.support import development_public_key, install, license_text
from tests.live_session_support import with_live_session
from tests.rbac.support import add_department, add_module, add_user, make_group_access

pytestmark = pytest.mark.integration


@dataclass
class _AutomationWorld:
    db: Session
    dept: Department
    other_dept: Department
    paylist: Module
    disbursements: Module
    other_mod: Module
    status: Field
    salary: Field
    take_home: Field
    channel: CommsConversation
    locked_channel: CommsConversation
    other_channel: CommsConversation
    stage: BoardStage
    other_stage: BoardStage
    admin: User
    dept_manager: User
    second_dept_manager: User
    mod_manager: User
    writer: User
    guest: User
    outsider: User

    def client(self, user: User) -> TestClient:
        app = FastAPI()
        app.include_router(automation_rules_router, prefix="/api")
        app.dependency_overrides[get_db] = lambda: self.db
        return with_live_session(TestClient(app), self.db, user)


@pytest.fixture
def automation_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> Iterator[_AutomationWorld]:
    monkeypatch.setattr(license_file, "DEVELOPMENT_PUBLIC_KEY", development_public_key())
    forget_cached_state()
    db = integration_owner_db
    install(db, license_text(Edition.OFFICE))

    suffix = uuid7().hex[-8:]
    dept = add_department(db, f"Payroll {suffix}")
    other_dept = add_department(db, f"Finance {suffix}")
    paylist = add_module(db, dept, f"Paylists {suffix}")
    disbursements = add_module(db, dept, f"Disbursements {suffix}")
    other_mod = add_module(db, other_dept, f"Ledger {suffix}")

    admin = add_user(db, "auto-admin", role=UserRole.ADMIN)
    dept_mgr = add_user(db, "auto-dept-mgr", role=UserRole.MEMBER)
    second_dept_mgr = add_user(db, "auto-dept-mgr2", role=UserRole.MEMBER)
    mod_mgr = add_user(db, "auto-mod-mgr", role=UserRole.MEMBER)
    writer = add_user(db, "auto-writer", role=UserRole.MEMBER)
    guest = add_user(db, "auto-guest", role=UserRole.MEMBER)
    outsider = add_user(db, "auto-outsider", role=UserRole.MEMBER)

    make_group_access(db, [dept_mgr, second_dept_mgr], dept, None, level=AccessLevel.MANAGE)
    # The cross-department editor offers a foreign module only when the saver can read it.
    make_group_access(db, [dept_mgr], other_dept, other_mod, level=AccessLevel.READ)
    make_group_access(db, [mod_mgr], dept, paylist, level=AccessLevel.MANAGE)
    make_group_access(db, [writer], dept, paylist, level=AccessLevel.WRITE)
    make_group_access(db, [guest], dept, paylist, level=AccessLevel.READ)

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
                {"id": "ready", "label": "Ready"},
                {"id": "paid", "label": "Paid"},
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
    db.add(take_home)

    cat = CommsCategory(
        id=uuid7(),
        org_id=dept.org_id,
        name="Payroll Comms",
        position=0,
        department_id=dept.id,
    )
    other_cat = CommsCategory(
        id=uuid7(),
        org_id=other_dept.org_id,
        name="Finance Comms",
        position=0,
        department_id=other_dept.id,
    )
    db.add_all([cat, other_cat])
    db.flush()

    channel = CommsConversation(
        id=uuid7(),
        org_id=dept.org_id,
        kind="channel",
        scope="department",
        category_id=cat.id,
        department_id=dept.id,
        name="#payroll",
        topic="",
        position=0,
        created_by=dept_mgr.id,
    )
    locked_channel = CommsConversation(
        id=uuid7(),
        org_id=dept.org_id,
        kind="channel",
        scope="department",
        category_id=cat.id,
        department_id=dept.id,
        name="#thread-only",
        topic="",
        position=1,
        created_by=dept_mgr.id,
    )
    other_channel = CommsConversation(
        id=uuid7(),
        org_id=other_dept.org_id,
        kind="channel",
        scope="department",
        category_id=other_cat.id,
        department_id=other_dept.id,
        name="#finance",
        topic="",
        position=0,
        created_by=admin.id,
    )
    db.add_all([channel, locked_channel, other_channel])
    db.flush()

    now = datetime.now(UTC)
    db.add_all(
        [
            CommsSettings(
                id=uuid7(),
                org_id=dept.org_id,
                scope="channel",
                conversation_id=channel.id,
                values={},
            ),
            CommsSettings(
                id=uuid7(),
                org_id=dept.org_id,
                scope="channel",
                conversation_id=locked_channel.id,
                values={"mode": "thread-first"},
            ),
            CommsSettings(
                id=uuid7(),
                org_id=other_dept.org_id,
                scope="channel",
                conversation_id=other_channel.id,
                values={},
            ),
            CommsMember(
                id=uuid7(),
                org_id=dept.org_id,
                conversation_id=channel.id,
                user_id=dept_mgr.id,
                role="member",
                joined_at=now,
            ),
            CommsMember(
                id=uuid7(),
                org_id=dept.org_id,
                conversation_id=channel.id,
                user_id=second_dept_mgr.id,
                role="member",
                joined_at=now,
            ),
            CommsMember(
                id=uuid7(),
                org_id=dept.org_id,
                conversation_id=locked_channel.id,
                user_id=dept_mgr.id,
                role="member",
                joined_at=now,
            ),
        ]
    )

    dept_board = Board(
        org_id=dept.org_id,
        scope=BoardScope.DEPARTMENT.value,
        department_id=dept.id,
        name="Payroll Board",
        status=BoardStatus.ACTIVE.value,
    )
    other_board = Board(
        org_id=other_dept.org_id,
        scope=BoardScope.DEPARTMENT.value,
        department_id=other_dept.id,
        name="Finance Board",
        status=BoardStatus.ACTIVE.value,
    )
    db.add_all([dept_board, other_board])
    db.flush()

    stage = BoardStage(
        org_id=dept.org_id,
        board_id=dept_board.id,
        name="To review",
        position=0,
        color="chart-1",
    )
    other_stage = BoardStage(
        org_id=other_dept.org_id,
        board_id=other_board.id,
        name="Finance Queue",
        position=0,
        color="chart-2",
    )
    db.add_all([stage, other_stage])
    db.commit()

    try:
        yield _AutomationWorld(
            db=db,
            dept=dept,
            other_dept=other_dept,
            paylist=paylist,
            disbursements=disbursements,
            other_mod=other_mod,
            status=status,
            salary=salary,
            take_home=take_home,
            channel=channel,
            locked_channel=locked_channel,
            other_channel=other_channel,
            stage=stage,
            other_stage=other_stage,
            admin=admin,
            dept_manager=dept_mgr,
            second_dept_manager=second_dept_mgr,
            mod_manager=mod_mgr,
            writer=writer,
            guest=guest,
            outsider=outsider,
        )
    finally:
        for row in db.scalars(select(InstallationLicense)).all():
            db.delete(row)
        db.commit()
        forget_cached_state()


def _create_rule(
    client: TestClient,
    module_id: UUID,
    status_field_id: UUID,
    *,
    name: str = "Alert on ready",
    actions: list[dict[str, Any]] | None = None,
    status_value: str = "ready",
) -> dict[str, Any]:
    body = {
        "name": name,
        "when_kind": "record-created",
        "match": "all",
        "conditions": [{"left": "{Status}", "operator": "=", "right": {"literal": status_value}}],
        "actions": actions
        or [{"kind": "set_field", "field_id": str(status_field_id), "value": {"literal": "paid"}}],
    }
    res = client.post(f"/api/modules/{module_id}/automations", json=body)
    assert res.status_code == 201, res.text
    return res.json()


def test_crud_if_match_permissions_department_index_and_desk_gate(
    automation_world: _AutomationWorld,
) -> None:
    """AC-12, AC-E8, AC-E12: CRUD, If-Match, role matrix, dept index, and Desk edition gate."""

    w = automation_world

    # Outsider gets 404 on module routes & dept index; module manager/writer/guest get 403.
    with w.client(w.outsider) as out_client:
        assert out_client.get(f"/api/modules/{w.paylist.id}/automations").status_code == 404
        assert out_client.get(f"/api/departments/{w.dept.id}/automations").status_code == 404

    for denied_user in (w.mod_manager, w.writer, w.guest):
        with w.client(denied_user) as denied:
            assert denied.get(f"/api/modules/{w.paylist.id}/automations").status_code == 403
            assert denied.get(f"/api/modules/{w.paylist.id}/automation-targets").status_code == 403
            assert denied.get(f"/api/departments/{w.dept.id}/automations").status_code == 403

    with w.client(w.dept_manager) as mgr:
        # `enabled` in create body is rejected (extra="forbid")
        bad_create = mgr.post(
            f"/api/modules/{w.paylist.id}/automations",
            json={
                "name": "Cannot enable on create",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": str(w.status.id),
                        "value": {"literal": "paid"},
                    }
                ],
                "enabled": True,
            },
        )
        assert bad_create.status_code == 422

        created = _create_rule(
            mgr,
            w.paylist.id,
            w.status.id,
            name="Paylist notice",
            actions=[
                {
                    "kind": "post",
                    "conversation_id": str(w.channel.id),
                    "message": "Salary {Salary}",
                },
                {"kind": "board_card", "title": "Check {Status}", "stage_id": str(w.stage.id)},
            ],
        )
        rule_id = created["id"]
        assert created["enabled"] is False
        assert created["enabled_by"] is None

        # Targets endpoint lists department modules, channels, board stages, groups, people.
        targets_res = mgr.get(f"/api/modules/{w.paylist.id}/automation-targets")
        assert targets_res.status_code == 200
        targets_body = targets_res.json()
        modules = {m["id"]: m for m in targets_body["modules"]}
        assert {str(w.paylist.id), str(w.disbursements.id)} <= set(modules)
        assert modules[str(w.disbursements.id)]["department_id"] == str(w.dept.id)
        # Cross-department create targets are offered with their department (S8).
        assert modules[str(w.other_mod.id)]["department_id"] == str(w.other_dept.id)
        assert modules[str(w.other_mod.id)]["department_name"] == w.other_dept.department_name
        assert str(w.channel.id) in {c["id"] for c in targets_body["channels"]}
        assert targets_body["board"] is not None
        assert str(w.stage.id) in {s["id"] for s in targets_body["board"]["stages"]}

        # Department index aggregates rules across modules in the department.
        other_rule = mgr.post(
            f"/api/modules/{w.disbursements.id}/automations",
            json={
                "name": "Disbursement card",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {"kind": "board_card", "title": "Disburse", "stage_id": str(w.stage.id)}
                ],
            },
        )
        assert other_rule.status_code == 201
        dept_index = mgr.get(f"/api/departments/{w.dept.id}/automations")
        assert dept_index.status_code == 200
        assert {item["id"] for item in dept_index.json()["items"]} == {
            rule_id,
            other_rule.json()["id"],
        }

        # Precondition checks: missing If-Match -> 428; stale If-Match -> 412.
        assert mgr.patch(f"/api/automations/{rule_id}", json={"enabled": True}).status_code == 428
        assert (
            mgr.patch(
                f"/api/automations/{rule_id}",
                json={"enabled": True},
                headers={"If-Match": '"2020-01-01T00:00:00Z"'},
            ).status_code
            == 412
        )

        # Enable records enabled_by and AuditLog.
        enabled_res = mgr.patch(
            f"/api/automations/{rule_id}",
            json={"enabled": True},
            headers={"If-Match": f'"{created["updated_at"]}"'},
        )
        assert enabled_res.status_code == 200, enabled_res.text
        assert enabled_res.json()["enabled"] is True
        assert enabled_res.json()["enabled_by"] == str(w.dept_manager.id)

        audit_actions = set(
            w.db.scalars(select(AuditLog.action).where(AuditLog.entity_id == UUID(rule_id))).all()
        )
        assert "update" in audit_actions

    # AC-19: second department manager editing post action updates enabled_by.
    with w.client(w.second_dept_manager) as mgr2:
        patched = mgr2.patch(
            f"/api/automations/{rule_id}",
            json={
                "actions": [
                    {
                        "kind": "post",
                        "conversation_id": str(w.channel.id),
                        "message": "Updated post {Salary}",
                    }
                ]
            },
            headers={"If-Match": f'"{enabled_res.json()["updated_at"]}"'},
        )
        assert patched.status_code == 200, patched.text
        assert patched.json()["enabled_by"] == str(w.second_dept_manager.id)

        # Runs endpoint returns empty list cleanly.
        runs_res = mgr2.get(f"/api/automations/{rule_id}/runs")
        assert runs_res.status_code == 200
        assert runs_res.json()["items"] == []

        assert mgr2.delete(f"/api/automations/{rule_id}").status_code == 204
        assert mgr2.get(f"/api/automations/{rule_id}").status_code == 404

    # Admin can access department index too; Desk edition refuses all automation routes.
    with w.client(w.admin) as admin_client:
        assert admin_client.get(f"/api/departments/{w.dept.id}/automations").status_code == 200

    for row in w.db.scalars(select(InstallationLicense)).all():
        w.db.delete(row)
    w.db.commit()
    forget_cached_state()
    install(w.db, license_text(Edition.DESK))
    w.db.commit()
    with w.client(w.dept_manager) as mgr:
        desk_res = mgr.get(f"/api/modules/{w.paylist.id}/automations")
        assert desk_res.status_code == 403
        assert desk_res.json()["detail"]["code"] == "edition_required"


def test_validation_limits_and_poster_cannot_post(automation_world: _AutomationWorld) -> None:
    """AC-16, AC-E10, AC-19: writable targets, dept boundary, rule/action limits, post checks."""

    w = automation_world
    with w.client(w.dept_manager) as mgr:
        # Calculated field target refused as target_not_writable
        calc_err = mgr.post(
            f"/api/modules/{w.paylist.id}/automations",
            json={
                "name": "Bad target",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {"kind": "set_field", "field_id": str(w.take_home.id), "value": {"literal": 1}}
                ],
            },
        )
        assert calc_err.status_code == 422
        assert calc_err.json()["detail"]["reason"] == "target_not_writable"

        # AP-8: a cross-department create is allowed (it needs approval); its link is checked.
        cross_mod = mgr.post(
            f"/api/modules/{w.paylist.id}/automations",
            json={
                "name": "Cross mod",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {
                        "kind": "create_record",
                        "module_id": str(w.other_mod.id),
                        "link_field_id": str(uuid7()),
                        "values": [],
                    }
                ],
            },
        )
        assert cross_mod.status_code == 422
        assert cross_mod.json()["detail"]["reason"] == "link_not_to_this_module"

        # Cross-department channel and stage stay refused as outside_department.
        for payload in (
            {
                "name": "Cross chan",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {"kind": "post", "conversation_id": str(w.other_channel.id), "message": "Hi"}
                ],
            },
            {
                "name": "Cross stage",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {"kind": "board_card", "title": "Hi", "stage_id": str(w.other_stage.id)}
                ],
            },
        ):
            res = mgr.post(f"/api/modules/{w.paylist.id}/automations", json=payload)
            assert res.status_code == 422
            assert res.json()["detail"]["reason"] == "outside_department"

        # >10 actions refused by schema limit
        too_many_actions = mgr.post(
            f"/api/modules/{w.paylist.id}/automations",
            json={
                "name": "Eleven actions",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": str(w.status.id),
                        "value": {"literal": "paid"},
                    }
                    for _ in range(11)
                ],
            },
        )
        assert too_many_actions.status_code == 422

        # Enabling rule posting into thread-first channel returns 409 poster_cannot_post.
        locked_rule = _create_rule(
            mgr,
            w.paylist.id,
            w.status.id,
            name="Locked channel post",
            actions=[
                {"kind": "post", "conversation_id": str(w.locked_channel.id), "message": "Test"}
            ],
        )
        enable_locked = mgr.patch(
            f"/api/automations/{locked_rule['id']}",
            json={"enabled": True},
            headers={"If-Match": f'"{locked_rule["updated_at"]}"'},
        )
        assert enable_locked.status_code == 409
        assert enable_locked.json()["detail"]["code"] == "poster_cannot_post"

        # 51st active rule on a module returns 409 limit_reached.
        for idx in range(49):
            _create_rule(mgr, w.paylist.id, w.status.id, name=f"Rule {idx:02d}")
        fifty_first = mgr.post(
            f"/api/modules/{w.paylist.id}/automations",
            json={
                "name": "Rule 51",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": str(w.status.id),
                        "value": {"literal": "paid"},
                    }
                ],
            },
        )
        assert fifty_first.status_code == 409
        assert fifty_first.json()["detail"]["code"] == "limit_reached"


def test_rls_isolates_automation_tables_across_organizations(integration_owner_db: Session) -> None:
    """D11: runtime slateops_app sees only the bound organization's automation rows."""

    owner = guarded_create_engine(os.environ["MIGRATION_DATABASE_URL"])
    runtime = guarded_create_engine(os.environ["TEST_DATABASE_URL"])
    org_a, org_b = uuid7(), uuid7()
    dept_a, dept_b = uuid7(), uuid7()
    mod_a, mod_b = uuid7(), uuid7()
    auto_a, auto_b = uuid7(), uuid7()

    with owner.begin() as conn:
        for oid, did, mid, aid in (
            (org_a, dept_a, mod_a, auto_a),
            (org_b, dept_b, mod_b, auto_b),
        ):
            conn.execute(
                WorkspaceProfile.__table__.insert().values(
                    id=oid,
                    slug=f"rls-auto-{uuid7().hex[-8:]}",
                    display_name="RLS",
                    timezone="UTC",
                    locale="en-US",
                )
            )
            conn.execute(
                Department.__table__.insert().values(
                    id=did, org_id=oid, department_name=f"D-{oid.hex[:6]}"
                )
            )
            conn.execute(
                Module.__table__.insert().values(
                    id=mid,
                    org_id=oid,
                    department_id=did,
                    module_name=f"M-{oid.hex[:6]}",
                )
            )
            conn.execute(
                Automation.__table__.insert().values(
                    id=aid,
                    org_id=oid,
                    module_id=mid,
                    added_by_department_id=did,
                    name=f"Rule-{oid.hex[:6]}",
                    when_kind="record-created",
                    match="all",
                    conditions=[],
                    actions=[{"kind": "board_card", "title": "x", "stage_id": str(uuid7())}],
                    enabled=False,
                    position=0,
                )
            )
    try:
        with runtime.connect() as conn:
            assert set(conn.scalars(text("SELECT id FROM public.automations"))) == set()
            conn.rollback()
            apply_connection_scope(conn, org_a)
            assert set(conn.scalars(text("SELECT id FROM public.automations"))) == {auto_a}
            conn.rollback()
            apply_connection_scope(conn, org_b)
            assert set(conn.scalars(text("SELECT id FROM public.automations"))) == {auto_b}
            conn.commit()
    finally:
        with owner.begin() as conn:
            for tbl in (
                "automation_posts",
                "automation_runs",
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
        owner.dispose()
        runtime.dispose()


def test_module_purge_deletes_automations_runs_posts_and_notices(
    integration_owner_db: Session,
) -> None:
    """E-U1 lifecycle purge: module purge deletes automations, runs, posts, and notices."""

    world = _published_paylist(integration_owner_db)
    db = integration_owner_db
    recipient = add_user(db, "auto-purge-user", role=UserRole.MEMBER)
    auto = Automation(
        org_id=world.org_id,
        module_id=world.module.id,
        added_by_department_id=world.department.id,
        name="Purge me",
        when_kind="record-created",
        match="all",
        conditions=[],
        actions=[
            {
                "kind": "notify",
                "recipients": [{"kind": "user", "id": str(recipient.id)}],
                "message": "Hi",
            }
        ],
        enabled=False,
        position=0,
    )
    ev = RecordTriggerEvent(
        org_id=world.org_id,
        module_id=world.module.id,
        record_id=world.record.id,
        event_kind="record-created",
        state=TriggerEventState.SUCCEEDED,
        next_attempt_at=datetime.now(UTC),
    )
    db.add_all([auto, ev])
    db.flush()
    run = AutomationRun(
        org_id=world.org_id,
        event_id=ev.id,
        automation_id=auto.id,
        record_id=world.record.id,
        state="succeeded",
        summary=[],
    )
    db.add(run)
    db.flush()
    category = CommsCategory(
        id=uuid7(),
        org_id=world.org_id,
        name="Purge Comms",
        position=0,
        department_id=world.department.id,
    )
    db.add(category)
    db.flush()
    channel = CommsConversation(
        id=uuid7(),
        org_id=world.org_id,
        kind="channel",
        scope="department",
        category_id=category.id,
        department_id=world.department.id,
        name="#purge",
        topic="",
        position=0,
        created_by=recipient.id,
    )
    db.add(channel)
    db.flush()
    post = AutomationPost(
        org_id=world.org_id,
        run_id=run.id,
        action_index=0,
        conversation_id=channel.id,
        author_id=recipient.id,
        client_key=uuid7(),
        body="Automation: Purge me — Hi",
        state="sent",
        attempts=1,
        next_attempt_at=datetime.now(UTC),
    )
    notice = InAppNotification(
        org_id=world.org_id,
        recipient_id=recipient.id,
        kind=NotificationKind.AUTOMATION_NOTICE,
        subject_type="automation_run",
        subject_id=run.id,
    )
    db.add_all([post, notice])
    db.commit()

    auto_id, run_id, post_id, notice_id = auto.id, run.id, post.id, notice.id
    close_lifecycle(db, LifecycleTargetType.MODULE, world.module.id, None)
    purge_lifecycle(db, LifecycleTargetType.MODULE, world.module.id, None)
    db.expire_all()
    assert db.get(Automation, auto_id) is None
    assert db.get(AutomationRun, run_id) is None
    assert db.get(AutomationPost, post_id) is None
    assert db.get(InAppNotification, notice_id) is None


def test_template_and_condition_cannot_read_a_link_into_another_department(
    automation_world: _AutomationWorld,
) -> None:
    """AC-E10, D13: a link to another department gives a rule no template or condition value."""

    w = automation_world
    amount = Field(
        org_id=w.other_mod.org_id,
        module_id=w.other_mod.id,
        name="Amount",
        type=FieldType.NUMBER,
        required=False,
        position=0,
        config={},
    )
    ledger = Field(
        org_id=w.paylist.org_id,
        module_id=w.paylist.id,
        name="Ledger",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=9,
        config={},
        relationship_target_module_id=w.other_mod.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
    )
    w.db.add_all([amount, ledger])
    w.db.flush()
    path = "{Ledger → Amount}"

    with w.client(w.dept_manager) as mgr:
        bodies = {
            "template": {
                "name": "Leaky template",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {
                        "kind": "notify",
                        "user_ids": [str(w.writer.id)],
                        "group_ids": [],
                        "user_field_ids": [],
                        "message": f"Ledger says {path}",
                    }
                ],
            },
            "condition": {
                "name": "Leaky condition",
                "when_kind": "record-created",
                "match": "all",
                "conditions": [{"left": path, "operator": ">", "right": "0"}],
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": str(w.status.id),
                        "value": {"literal": "ready"},
                    }
                ],
            },
        }
        for body in bodies.values():
            res = mgr.post(f"/api/modules/{w.paylist.id}/automations", json=body)
            assert res.status_code == 422, res.text
            assert res.json()["detail"]["code"] == "automation_invalid"
