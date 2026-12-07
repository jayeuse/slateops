"""T-U3: rule definitions, time validation, targets time_zone, and Desk gate (PostgreSQL)."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import get_current_user
from app.core.database import get_db
from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User, UserRole
from app.systems.boards.kanban_models import BoardStage
from app.systems.boards.models import Board, BoardScope, BoardStatus
from app.systems.comms.conversations.models import CommsCategory, CommsConversation, CommsMember
from app.systems.comms.settings.models import CommsSettings
from app.systems.manage.audit.context import set_audit_actor
from app.systems.manage.licensing import license_file
from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.models import InstallationLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.openview.automations.rules_router import router as automation_rules_router
from app.systems.sandbox.automations.models import Automation, AutomationRun
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent, TriggerEventState
from tests.licensing.support import development_public_key, install, license_text
from tests.live_session_support import with_live_session
from tests.organization_scope_support import scoped_override
from tests.rbac.support import add_department, add_module, add_user, make_group_access, organization

pytestmark = pytest.mark.integration


@dataclass
class _RuleTimeWorld:
    db: Session
    org: WorkspaceProfile
    dept: Department
    products: Module
    tasks: Module
    expiry: Field
    event_at: Field
    status: Field
    days_past: Field
    days_chain: Field
    owner_user_field: Field
    task_title: Field
    link_to_products: Field
    channel: CommsConversation
    stage: BoardStage
    manager: User
    writer: User

    def client(self, user: User) -> TestClient:
        app = FastAPI()
        app.include_router(automation_rules_router, prefix="/api")
        app.dependency_overrides[get_db] = lambda: self.db
        client = with_live_session(TestClient(app), self.db, user)

        def bound_user() -> User:
            set_audit_actor(self.db, user.id)
            return user

        app.dependency_overrides[get_current_user] = scoped_override(bound_user)
        return client


@pytest.fixture
def rule_time_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> Iterator[_RuleTimeWorld]:
    monkeypatch.setattr(license_file, "DEVELOPMENT_PUBLIC_KEY", development_public_key())
    forget_cached_state()
    db = integration_owner_db
    for row in db.scalars(select(InstallationLicense)).all():
        db.delete(row)
    db.flush()
    install(db, license_text(Edition.OFFICE))

    org = organization(db)
    org.timezone = "Asia/Manila"
    db.flush()

    suffix = uuid7().hex[-8:]
    dept = add_department(db, f"Payroll {suffix}")
    products = add_module(db, dept, f"Products {suffix}")
    tasks = add_module(db, dept, f"Tasks {suffix}")

    manager = add_user(db, f"rt-mgr-{suffix}", role=UserRole.MEMBER)
    writer = add_user(db, f"rt-writer-{suffix}", role=UserRole.MEMBER)
    make_group_access(db, [manager], dept, None, level=AccessLevel.MANAGE)
    make_group_access(db, [writer], dept, products, level=AccessLevel.WRITE)

    expiry = Field(
        org_id=org.id,
        module_id=products.id,
        name="Expiry",
        type=FieldType.DATE,
        required=False,
        position=0,
        config={},
    )
    event_at = Field(
        org_id=org.id,
        module_id=products.id,
        name="Event at",
        type=FieldType.DATETIME,
        required=False,
        position=1,
        config={},
    )
    status = Field(
        org_id=org.id,
        module_id=products.id,
        name="Status",
        type=FieldType.SELECT,
        required=False,
        position=2,
        config={
            "options": [
                {"id": "active", "label": "Active"},
                {"id": "near", "label": "Near expiry"},
                {"id": "expired", "label": "Expired"},
            ]
        },
    )
    owner_user_field = Field(
        org_id=org.id,
        module_id=products.id,
        name="Owner",
        type=FieldType.USER,
        required=False,
        position=3,
        config={},
    )
    task_title = Field(
        org_id=org.id,
        module_id=tasks.id,
        name="Title",
        type=FieldType.TEXT,
        required=False,
        position=0,
        config={},
    )
    link_to_products = Field(
        org_id=org.id,
        module_id=tasks.id,
        name="Product",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=1,
        relationship_target_module_id=products.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
        config={},
    )
    db.add_all([expiry, event_at, status, owner_user_field, task_title, link_to_products])
    db.flush()

    days_past = Field(
        org_id=org.id,
        module_id=products.id,
        name="Days past due",
        type=FieldType.CALCULATED,
        required=False,
        position=4,
        added_by_department_id=dept.id,
        config={
            "kind": "formula",
            "result_type": "decimal",
            "expression": f"DAYS({{f:{expiry.id}}}, TODAY())",
            "repair": None,
        },
    )
    db.add(days_past)
    db.flush()
    days_chain = Field(
        org_id=org.id,
        module_id=products.id,
        name="Days plus one",
        type=FieldType.CALCULATED,
        required=False,
        position=5,
        added_by_department_id=dept.id,
        config={
            "kind": "formula",
            "result_type": "decimal",
            "expression": f"{{f:{days_past.id}}} + 1",
            "repair": None,
        },
    )
    db.add(days_chain)

    cat = CommsCategory(
        id=uuid7(),
        org_id=org.id,
        name=f"Payroll Comms {suffix}",
        position=0,
        department_id=dept.id,
    )
    db.add(cat)
    db.flush()
    channel = CommsConversation(
        id=uuid7(),
        org_id=org.id,
        kind="channel",
        scope="department",
        category_id=cat.id,
        department_id=dept.id,
        name="#payroll",
        topic="",
        position=0,
        created_by=manager.id,
    )
    db.add(channel)
    db.flush()
    db.add_all(
        [
            CommsSettings(
                id=uuid7(),
                org_id=org.id,
                scope="channel",
                conversation_id=channel.id,
                values={},
            ),
            CommsMember(
                id=uuid7(),
                org_id=org.id,
                conversation_id=channel.id,
                user_id=manager.id,
                role="member",
                joined_at=datetime.now(UTC),
            ),
        ]
    )

    board = Board(
        org_id=org.id,
        scope=BoardScope.DEPARTMENT.value,
        department_id=dept.id,
        name=f"Payroll Board {suffix}",
        status=BoardStatus.ACTIVE.value,
    )
    db.add(board)
    db.flush()
    stage = BoardStage(
        org_id=org.id,
        board_id=board.id,
        name="Todo",
        position=0,
        color="chart-1",
    )
    db.add(stage)
    db.commit()

    try:
        yield _RuleTimeWorld(
            db=db,
            org=org,
            dept=dept,
            products=products,
            tasks=tasks,
            expiry=expiry,
            event_at=event_at,
            status=status,
            days_past=days_past,
            days_chain=days_chain,
            owner_user_field=owner_user_field,
            task_title=task_title,
            link_to_products=link_to_products,
            channel=channel,
            stage=stage,
            manager=manager,
            writer=writer,
        )
    finally:
        for row in db.scalars(select(InstallationLicense)).all():
            db.delete(row)
        db.commit()
        forget_cached_state()


def _set_status_action(w: _RuleTimeWorld) -> list[dict[str, Any]]:
    return [
        {
            "kind": "set_field",
            "field_id": str(w.status.id),
            "value": {"literal": "near"},
        }
    ]


def test_date_reached_crud_and_validation(rule_time_world: _RuleTimeWorld) -> None:
    """Section 5.1: date-reached rule save, patch, date/datetime field check, offset bounds."""

    w = rule_time_world
    with w.client(w.manager) as client:
        # Targets response carries organization time_zone (9.1)
        targets = client.get(f"/api/modules/{w.products.id}/automation-targets")
        assert targets.status_code == 200, targets.text
        assert targets.json()["time_zone"] == "Asia/Manila"

        # Valid date-reached on DATE field with negative offset
        res = client.post(
            f"/api/modules/{w.products.id}/automations",
            json={
                "name": "30 days before Expiry",
                "when_kind": "date-reached",
                "when_field_id": str(w.expiry.id),
                "when_offset_days": -30,
                "match": "all",
                "conditions": [],
                "actions": _set_status_action(w),
            },
        )
        assert res.status_code == 201, res.text
        created = res.json()
        assert created["when_kind"] == "date-reached"
        assert created["when_field_id"] == str(w.expiry.id)
        assert created["when_offset_days"] == -30
        assert created["schedule"] is None

        # Patch offset and switch field to DATETIME, plus enable
        patched = client.patch(
            f"/api/automations/{created['id']}",
            headers={"If-Match": f'"{created["updated_at"]}"'},
            json={
                "when_field_id": str(w.event_at.id),
                "when_offset_days": 1,
                "enabled": True,
            },
        )
        assert patched.status_code == 200, patched.text
        assert patched.json()["when_field_id"] == str(w.event_at.id)
        assert patched.json()["when_offset_days"] == 1
        assert patched.json()["enabled"] is True

        # Non-date field and calculated field refused with not_a_date
        for bad_field in (w.status.id, w.days_past.id):
            bad = client.post(
                f"/api/modules/{w.products.id}/automations",
                json={
                    "name": f"Bad date field {bad_field}",
                    "when_kind": "date-reached",
                    "when_field_id": str(bad_field),
                    "when_offset_days": 0,
                    "actions": _set_status_action(w),
                },
            )
            assert bad.status_code == 422, bad.text
            detail = bad.json()["detail"]
            assert detail["code"] == "automation_invalid"
            assert detail["path"] == "when_field_id"
            assert detail["reason"] == "not_a_date"

        # Offset out of -365..365 or missing refused with offset_out_of_range
        for bad_offset in (-366, 366, None):
            bad = client.post(
                f"/api/modules/{w.products.id}/automations",
                json={
                    "name": f"Bad offset {bad_offset}",
                    "when_kind": "date-reached",
                    "when_field_id": str(w.expiry.id),
                    "when_offset_days": bad_offset,
                    "actions": _set_status_action(w),
                },
            )
            assert bad.status_code == 422, bad.text
            detail = bad.json()["detail"]
            assert detail["code"] == "automation_invalid"
            assert detail["path"] == "when_offset_days"
            assert detail["reason"] == "offset_out_of_range"


def test_time_based_when_field_refused_ac_t7(rule_time_world: _RuleTimeWorld) -> None:
    """AC-T7 (save part): time-based fields cannot be When field for field-changed/threshold."""

    w = rule_time_world
    with w.client(w.manager) as client:
        for field in (w.days_past, w.days_chain):
            fc = client.post(
                f"/api/modules/{w.products.id}/automations",
                json={
                    "name": f"FC {field.name}",
                    "when_kind": "field-changed",
                    "when_field_id": str(field.id),
                    "actions": _set_status_action(w),
                },
            )
            assert fc.status_code == 422, fc.text
            assert fc.json()["detail"]["code"] == "automation_invalid"
            assert fc.json()["detail"]["path"] == "when_field_id"
            assert fc.json()["detail"]["reason"] == "when_time_based"

        tc = client.post(
            f"/api/modules/{w.products.id}/automations",
            json={
                "name": "Crosses 30",
                "when_kind": "threshold-crossed",
                "when_field_id": str(w.days_past.id),
                "when_condition": {
                    "left": f"{{f:{w.days_past.id}}}",
                    "operator": ">",
                    "right": {"literal": 30},
                },
                "actions": _set_status_action(w),
            },
        )
        assert tc.status_code == 422, tc.text
        assert tc.json()["detail"]["code"] == "automation_invalid"
        assert tc.json()["detail"]["path"] == "when_field_id"
        assert tc.json()["detail"]["reason"] == "when_time_based"


def test_schedule_save_validation_and_needs_record_ac_t9_ac_t11(
    rule_time_world: _RuleTimeWorld,
) -> None:
    """AC-T9 (save part) & AC-T11 (save part): schedule cadence, month days, and needs_record."""

    w = rule_time_world
    with w.client(w.manager) as client:
        # Valid monthly schedule with post, board_card, notify (user_ids), create_record (no link)
        valid_res = client.post(
            f"/api/modules/{w.products.id}/automations",
            json={
                "name": "Release payroll",
                "when_kind": "schedule",
                "schedule": {"cadence": "monthly", "time": "08:00", "month_days": [15, "last"]},
                "conditions": [],
                "actions": [
                    {
                        "kind": "post",
                        "conversation_id": str(w.channel.id),
                        "message": "Payroll is ready",
                    },
                    {
                        "kind": "board_card",
                        "title": "Release payroll",
                        "description": "Monthly run",
                        "stage_id": str(w.stage.id),
                    },
                    {
                        "kind": "notify",
                        "user_ids": [str(w.writer.id)],
                        "group_ids": [],
                        "user_field_ids": [],
                        "message": "Check payroll",
                    },
                    {
                        "kind": "create_record",
                        "module_id": str(w.tasks.id),
                        "link_field_id": None,
                        "values": [
                            {"field_id": str(w.task_title.id), "value": {"literal": "Run payroll"}}
                        ],
                    },
                ],
            },
        )
        assert valid_res.status_code == 201, valid_res.text
        body = valid_res.json()
        assert body["when_kind"] == "schedule"
        assert body["schedule"] == {
            "cadence": "monthly",
            "time": "08:00",
            "weekday": None,
            "month_days": [15, "last"],
        }

        # Month days 29..31 refused with exact message
        for bad_day in (29, 30, 31):
            bad_month = client.post(
                f"/api/modules/{w.products.id}/automations",
                json={
                    "name": f"Day {bad_day}",
                    "when_kind": "schedule",
                    "schedule": {"cadence": "monthly", "time": "08:00", "month_days": [bad_day]},
                    "actions": [
                        {
                            "kind": "post",
                            "conversation_id": str(w.channel.id),
                            "message": "Hi",
                        }
                    ],
                },
            )
            assert bad_month.status_code == 422, bad_month.text
            detail = bad_month.json()["detail"]
            assert detail["code"] == "automation_invalid"
            assert detail["path"] == "schedule.month_days"
            assert detail["message"] == "Choose 1 to 28, or Last day, so the rule runs every month"

        # Invalid schedule time / weekday
        for bad_sched, exp_path in [
            ({"cadence": "daily", "time": "24:00"}, "schedule.time"),
            ({"cadence": "weekly", "time": "08:00", "weekday": 8}, "schedule.weekday"),
            ({"cadence": "daily", "time": "08:00", "weekday": 1}, "schedule.weekday"),
        ]:
            bad_s = client.post(
                f"/api/modules/{w.products.id}/automations",
                json={
                    "name": f"Bad sched {exp_path}",
                    "when_kind": "schedule",
                    "schedule": bad_sched,
                    "actions": [
                        {"kind": "post", "conversation_id": str(w.channel.id), "message": "Hi"}
                    ],
                },
            )
            assert bad_s.status_code == 422, bad_s.text
            assert bad_s.json()["detail"]["path"] == exp_path

        # AC-T11 needs_record refusals with path of each part
        plain_post = {"kind": "post", "conversation_id": str(w.channel.id), "message": "Hi"}
        needs_record_cases: list[tuple[dict[str, Any], str]] = [
            (
                {
                    "conditions": [
                        {
                            "left": f"{{f:{w.status.id}}}",
                            "operator": "=",
                            "right": {"literal": "active"},
                        }
                    ],
                    "actions": [plain_post],
                },
                "conditions[0]",
            ),
            (
                {"conditions": [], "actions": _set_status_action(w)},
                "actions[0]",
            ),
            (
                {
                    "conditions": [],
                    "actions": [
                        {
                            "kind": "create_record",
                            "module_id": str(w.tasks.id),
                            "link_field_id": str(w.link_to_products.id),
                            "values": [],
                        }
                    ],
                },
                "actions[0].link_field_id",
            ),
            (
                {
                    "conditions": [],
                    "actions": [
                        {
                            "kind": "create_record",
                            "module_id": str(w.tasks.id),
                            "link_field_id": None,
                            "values": [
                                {
                                    "field_id": str(w.task_title.id),
                                    "value": {"copy": str(w.status.id)},
                                }
                            ],
                        }
                    ],
                },
                "actions[0].values[0].value",
            ),
            (
                {
                    "conditions": [],
                    "actions": [
                        {
                            "kind": "notify",
                            "user_ids": [],
                            "group_ids": [],
                            "user_field_ids": [str(w.owner_user_field.id)],
                            "message": "Hi",
                        }
                    ],
                },
                "actions[0].user_field_ids",
            ),
            (
                {
                    "conditions": [],
                    "actions": [
                        {
                            "kind": "post",
                            "conversation_id": str(w.channel.id),
                            "message": "Product {Expiry}",
                        }
                    ],
                },
                "actions[0].message",
            ),
            (
                {
                    "conditions": [],
                    "actions": [
                        {
                            "kind": "board_card",
                            "title": "Card {Expiry}",
                            "stage_id": str(w.stage.id),
                        }
                    ],
                },
                "actions[0].title",
            ),
        ]
        for idx, (patch_fields, expected_path) in enumerate(needs_record_cases):
            res = client.post(
                f"/api/modules/{w.products.id}/automations",
                json={
                    "name": f"Needs record {idx}",
                    "when_kind": "schedule",
                    "schedule": {"cadence": "daily", "time": "08:00"},
                    **patch_fields,
                },
            )
            assert res.status_code == 422, f"{expected_path}: {res.text}"
            detail = res.json()["detail"]
            assert detail["code"] == "automation_invalid"
            assert detail["reason"] == "needs_record"
            assert detail["path"] == expected_path


def test_run_response_allows_null_record_id_and_desk_blocks_time_routes_ac_t16(
    rule_time_world: _RuleTimeWorld,
) -> None:
    """AutomationRunResponse accepts record_id=None; Desk blocks time rules with 403."""

    w = rule_time_world
    rule = Automation(
        org_id=w.org.id,
        module_id=w.products.id,
        added_by_department_id=w.dept.id,
        name="Daily post",
        enabled=True,
        when_kind="schedule",
        schedule={"cadence": "daily", "time": "08:00"},
        match="all",
        conditions=[],
        actions=[{"kind": "post", "conversation_id": str(w.channel.id), "message": "Hi"}],
        position=0,
    )
    ev = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=None,
        event_kind="rule-schedule",
        state=TriggerEventState.SUCCEEDED,
        next_attempt_at=datetime.now(UTC),
    )
    w.db.add(rule)
    w.db.flush()
    ev.automation_id = rule.id
    w.db.add(ev)
    w.db.flush()
    run = AutomationRun(
        org_id=w.org.id,
        event_id=ev.id,
        automation_id=rule.id,
        record_id=None,
        state="succeeded",
        summary=[],
    )
    w.db.add(run)
    w.db.commit()

    with w.client(w.manager) as client:
        runs_res = client.get(f"/api/automations/{rule.id}/runs")
        assert runs_res.status_code == 200, runs_res.text
        items = runs_res.json()["items"]
        assert len(items) == 1
        assert items[0]["record_id"] is None
        assert items[0]["record_title"] is None

    for row in w.db.scalars(select(InstallationLicense)).all():
        w.db.delete(row)
    w.db.flush()
    install(w.db, license_text(Edition.DESK))
    w.db.commit()
    forget_cached_state()

    with w.client(w.manager) as client:
        desk_res = client.post(
            f"/api/modules/{w.products.id}/automations",
            json={
                "name": "Desk date rule",
                "when_kind": "date-reached",
                "when_field_id": str(w.expiry.id),
                "when_offset_days": 0,
                "actions": _set_status_action(w),
            },
        )
        assert desk_res.status_code == 403
        assert desk_res.json()["detail"]["code"] == "edition_required"
