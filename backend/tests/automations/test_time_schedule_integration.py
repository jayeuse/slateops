"""T-U5: scheduled rule enqueueing, execution, missed runs, reach checks, and failures."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User, UserRole
from app.systems.boards.kanban_models import BoardCard, BoardStage
from app.systems.boards.models import Board, BoardScope, BoardStatus
from app.systems.comms.conversations.models import CommsCategory, CommsConversation, CommsMember
from app.systems.comms.settings.models import CommsSettings
from app.systems.manage.audit.models import AuditLog
from app.systems.manage.licensing import license_file
from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.models import InstallationLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from app.systems.sandbox.automations import time_run
from app.systems.sandbox.automations.apply import AutomationActionFailed, AutomationActionRefused
from app.systems.sandbox.automations.engine import MAX_AUTOMATION_DEPTH
from app.systems.sandbox.automations.models import Automation, AutomationPost, AutomationRun
from app.systems.sandbox.automations.time_enqueue import enqueue_time_work
from app.systems.sandbox.automations.time_plan import plan_scheduled_actions
from app.systems.sandbox.automations.time_run import execute_time_claim
from app.systems.sandbox.calculated import clock
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.guards.schemas import GuardError, GuardRefused
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers import execution as trigger_execution
from app.systems.sandbox.record_triggers.execution import claim_due_events, mark_claim_failed
from app.systems.sandbox.record_triggers.models import (
    TIME_EVENT_KINDS,
    RecordTriggerEvent,
    RecordTriggerRun,
    TriggerEventState,
)
from app.systems.sandbox.record_triggers.runner import execute_claim
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.mutation_validation import (
    RecordValidationError,
    RecordValidationIssue,
)
from app.systems.sandbox.relationships.errors import RelationshipConflict, RelationshipInvalid
from tests.licensing.support import development_public_key, install, license_text
from tests.rbac.support import add_department, add_module, add_user, make_group_access, organization

pytestmark = pytest.mark.integration


@dataclass
class _ScheduleWorld:
    db: Session
    org: WorkspaceProfile
    dept: Department
    other_dept: Department
    payroll: Module
    tasks: Module
    other_mod: Module
    task_title: Field
    task_count: Field
    task_double: Field
    channel: CommsConversation
    other_channel: CommsConversation
    board: Board
    stage: BoardStage
    manager: User
    reader: User
    outsider: User


def _manila_utc(year: int, month: int, day: int, hour: int = 8, minute: int = 0) -> datetime:
    return datetime(year, month, day, hour, minute, tzinfo=UTC) - timedelta(hours=8)


def _drain_time_work(
    db: Session, *, at: datetime, monkeypatch: pytest.MonkeyPatch
) -> list[UUID]:
    monkeypatch.setattr(clock, "utc_now", lambda: at)
    monkeypatch.setattr(trigger_execution, "utc_now", lambda: at)
    enqueue_time_work(db, now=at)
    db.commit()
    executed: list[UUID] = []
    while claims := claim_due_events(db):
        db.commit()
        for claim in claims:
            executor = execute_time_claim if claim.event_kind in TIME_EVENT_KINDS else execute_claim
            assert executor(db, claim)
            db.commit()
            executed.append(claim.id)
    return executed


@pytest.fixture
def schedule_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> Iterator[_ScheduleWorld]:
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
    other_dept = add_department(db, f"Finance {suffix}")
    payroll = add_module(db, dept, f"Payrolls {suffix}")
    tasks = add_module(db, dept, f"Tasks {suffix}")
    other_mod = add_module(db, other_dept, f"Ledger {suffix}")

    manager = add_user(db, f"sched-mgr-{suffix}", role=UserRole.MEMBER)
    reader = add_user(db, f"sched-rdr-{suffix}", role=UserRole.MEMBER)
    outsider = add_user(db, f"sched-out-{suffix}", role=UserRole.MEMBER)
    make_group_access(db, [manager], dept, None, level=AccessLevel.MANAGE)
    make_group_access(db, [reader], dept, payroll, level=AccessLevel.READ)
    make_group_access(db, [outsider], other_dept, None, level=AccessLevel.MANAGE)

    task_title = Field(
        org_id=org.id,
        module_id=tasks.id,
        name="Title",
        type=FieldType.TEXT,
        required=True,
        position=0,
        config={},
    )
    task_count = Field(
        org_id=org.id,
        module_id=tasks.id,
        name="Count",
        type=FieldType.INTEGER,
        required=False,
        position=1,
        config={},
    )
    db.add_all([task_title, task_count])
    db.flush()

    task_double = Field(
        org_id=org.id,
        module_id=tasks.id,
        name="Double",
        type=FieldType.CALCULATED,
        required=False,
        position=2,
        added_by_department_id=dept.id,
        config={
            "kind": "formula",
            "result_type": "decimal",
            "expression": f"{{f:{task_count.id}}} * 2",
            "repair": None,
        },
    )
    db.add(task_double)

    cat = CommsCategory(
        id=uuid7(), org_id=org.id, name=f"Payroll {suffix}", position=0, department_id=dept.id
    )
    other_cat = CommsCategory(
        id=uuid7(),
        org_id=org.id,
        name=f"Finance {suffix}",
        position=0,
        department_id=other_dept.id,
    )
    db.add_all([cat, other_cat])
    db.flush()

    channel = CommsConversation(
        id=uuid7(),
        org_id=org.id,
        kind="channel",
        scope="department",
        category_id=cat.id,
        department_id=dept.id,
        name="payroll",
        topic="",
        position=0,
        created_by=manager.id,
    )
    other_channel = CommsConversation(
        id=uuid7(),
        org_id=org.id,
        kind="channel",
        scope="department",
        category_id=other_cat.id,
        department_id=other_dept.id,
        name="finance",
        topic="",
        position=0,
        created_by=outsider.id,
    )
    db.add_all([channel, other_channel])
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
        org_id=org.id, board_id=board.id, name="Todo", color="chart-1", position=0
    )
    db.add(stage)
    db.commit()

    try:
        yield _ScheduleWorld(
            db=db,
            org=org,
            dept=dept,
            other_dept=other_dept,
            payroll=payroll,
            tasks=tasks,
            other_mod=other_mod,
            task_title=task_title,
            task_count=task_count,
            task_double=task_double,
            channel=channel,
            other_channel=other_channel,
            board=board,
            stage=stage,
            manager=manager,
            reader=reader,
            outsider=outsider,
        )
    finally:
        for row in db.scalars(select(InstallationLicense)).all():
            db.delete(row)
        db.commit()
        forget_cached_state()


def _add_schedule_rule(
    w: _ScheduleWorld,
    *,
    name: str,
    schedule: dict[str, Any],
    actions: list[dict[str, Any]],
    updated_at: datetime,
    enabled: bool = True,
) -> Automation:
    rule = Automation(
        org_id=w.org.id,
        module_id=w.payroll.id,
        added_by_department_id=w.dept.id,
        name=name,
        enabled=enabled,
        enabled_by=w.manager.id if enabled else None,
        when_kind="schedule",
        when_field_id=None,
        when_condition=None,
        when_offset_days=None,
        schedule=schedule,
        match="all",
        conditions=[],
        actions=actions,
        position=0,
        created_at=updated_at,
        updated_at=updated_at,
    )
    w.db.add(rule)
    w.db.flush()
    return rule


def test_monthly_schedule_runs_once_per_occurrence_with_all_recordless_actions_ac_t9_t11_t15(
    schedule_world: _ScheduleWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-T9, AC-T11, AC-T15: monthly [15, 'last'] posts, adds card, notifies, creates record."""

    w = schedule_world
    rule = _add_schedule_rule(
        w,
        name="Release payroll",
        schedule={"cadence": "monthly", "time": "08:00", "month_days": [15, "last"]},
        updated_at=datetime(2027, 2, 1, 0, 0, tzinfo=UTC),
        actions=[
            {"kind": "post", "conversation_id": str(w.channel.id), "message": "Release payroll"},
            {
                "kind": "board_card",
                "title": "Release payroll",
                "description": "Monthly run",
                "stage_id": str(w.stage.id),
            },
            {
                "kind": "notify",
                "user_ids": [str(w.reader.id), str(w.outsider.id)],
                "group_ids": [],
                "user_field_ids": [],
                "message": "Payroll ready",
            },
            {
                "kind": "create_record",
                "module_id": str(w.tasks.id),
                "link_field_id": None,
                "values": [
                    {"field_id": str(w.task_title.id), "value": {"literal": "Run payroll"}},
                    {"field_id": str(w.task_count.id), "value": {"literal": 5}},
                ],
            },
        ],
    )
    w.db.commit()

    # Before 08:00 on Feb 15 -> nothing runs (updated_at is Feb 1).
    _drain_time_work(w.db, at=_manila_utc(2027, 2, 15, 7, 59), monkeypatch=monkeypatch)
    assert w.db.scalars(select(AutomationRun)).all() == []

    # 2027-02-15 08:00 local -> runs once; 30 s later -> no second run.
    _drain_time_work(w.db, at=_manila_utc(2027, 2, 15, 8, 0), monkeypatch=monkeypatch)
    _drain_time_work(w.db, at=_manila_utc(2027, 2, 15, 8, 1), monkeypatch=monkeypatch)

    runs = list(
        w.db.scalars(
            select(AutomationRun).where(AutomationRun.automation_id == rule.id)
        ).all()
    )
    assert len(runs) == 1
    assert runs[0].record_id is None
    assert runs[0].state == "succeeded"

    posts = list(
        w.db.scalars(select(AutomationPost).where(AutomationPost.run_id == runs[0].id)).all()
    )
    assert len(posts) == 1
    assert posts[0].body == "Automation: Release payroll — Release payroll"

    cards = list(w.db.scalars(select(BoardCard)).all())
    assert len(cards) == 1
    assert cards[0].title == "Release payroll"

    notifs = list(
        w.db.scalars(
            select(InAppNotification).where(
                InAppNotification.kind == NotificationKind.AUTOMATION_NOTICE,
                InAppNotification.subject_id == runs[0].id,
            )
        ).all()
    )
    # Outsider cannot read module, so only reader is notified.
    assert [n.recipient_id for n in notifs] == [w.reader.id]

    created_recs = list(
        w.db.scalars(select(Record).where(Record.module_id == w.tasks.id)).all()
    )
    assert len(created_recs) == 1
    assert created_recs[0].data[str(w.task_title.id)] == "Run payroll"
    calc_val = w.db.get(CalculatedValue, (w.org.id, created_recs[0].id, w.task_double.id))
    assert calc_val is not None
    assert calc_val.value == "10"

    # AC-T15: audit labeled "Automation: Release payroll" with no person.
    audit_rows = list(
        w.db.scalars(select(AuditLog).where(AuditLog.entity_id == created_recs[0].id)).all()
    )
    assert any(
        row.actor_label == "Automation: Release payroll" and row.performed_by is None
        for row in audit_rows
    )

    # 2027-02-28, 2028-02-15, 2028-02-29 each run once (total 4 runs).
    for dt in (
        _manila_utc(2027, 2, 28, 8, 0),
        _manila_utc(2028, 2, 15, 8, 0),
        _manila_utc(2028, 2, 29, 8, 0),
    ):
        _drain_time_work(w.db, at=dt, monkeypatch=monkeypatch)

    all_runs = list(
        w.db.scalars(select(AutomationRun).where(AutomationRun.automation_id == rule.id)).all()
    )
    assert len(all_runs) == 4
    assert all(r.record_id is None and r.state == "succeeded" for r in all_runs)


def test_schedule_missed_runs_24h_window_and_saved_after_occurrence_ac_t10(
    schedule_world: _ScheduleWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-T10: missed run <= 24h runs once; > 24h skipped; saved after occurrence skipped."""

    w = schedule_world
    rule_catch = _add_schedule_rule(
        w,
        name="Monthly 15th",
        schedule={"cadence": "monthly", "time": "08:00", "month_days": [15]},
        updated_at=datetime(2027, 2, 1, 0, 0, tzinfo=UTC),
        actions=[{"kind": "post", "conversation_id": str(w.channel.id), "message": "Catch"}],
    )
    rule_late_save = _add_schedule_rule(
        w,
        name="Saved at 08:10",
        schedule={"cadence": "daily", "time": "08:00"},
        updated_at=_manila_utc(2027, 2, 15, 8, 10),
        actions=[{"kind": "post", "conversation_id": str(w.channel.id), "message": "Late"}],
    )
    w.db.commit()

    # Server back at 2027-02-15 09:30 -> rule_catch runs once; rule_late_save does NOT run.
    _drain_time_work(w.db, at=_manila_utc(2027, 2, 15, 9, 30), monkeypatch=monkeypatch)
    assert (
        len(
            w.db.scalars(
                select(AutomationRun).where(AutomationRun.automation_id == rule_catch.id)
            ).all()
        )
        == 1
    )
    assert (
        w.db.scalars(
            select(AutomationRun).where(AutomationRun.automation_id == rule_late_save.id)
        ).all()
        == []
    )

    # New monthly rule saved Mar 1; server off Mar 15 07:00 until Mar 16 10:00 (> 24h) -> skipped.
    rule_expired = _add_schedule_rule(
        w,
        name="Missed >24h",
        schedule={"cadence": "monthly", "time": "08:00", "month_days": [15]},
        updated_at=datetime(2027, 3, 1, 0, 0, tzinfo=UTC),
        actions=[{"kind": "post", "conversation_id": str(w.channel.id), "message": "Missed"}],
    )
    w.db.commit()
    _drain_time_work(w.db, at=_manila_utc(2027, 3, 16, 10, 0), monkeypatch=monkeypatch)
    assert (
        w.db.scalars(
            select(AutomationRun).where(AutomationRun.automation_id == rule_expired.id)
        ).all()
        == []
    )


def test_schedule_runtime_reach_disabled_terminal_failure_and_desk_gate(
    schedule_world: _ScheduleWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Reach refusal at run time, switch-off after enqueue, 5-failure terminalization, Desk gate."""

    w = schedule_world
    # 1. Cross-department channel inserted on rule -> refused at run time with outside_department.
    bad_reach_rule = _add_schedule_rule(
        w,
        name="Outside post",
        schedule={"cadence": "daily", "time": "08:00"},
        updated_at=datetime(2027, 2, 1, 0, 0, tzinfo=UTC),
        actions=[
            {"kind": "post", "conversation_id": str(w.other_channel.id), "message": "Nope"}
        ],
    )
    w.db.commit()
    _drain_time_work(w.db, at=_manila_utc(2027, 2, 15, 8, 0), monkeypatch=monkeypatch)
    refused = w.db.scalar(
        select(AutomationRun).where(AutomationRun.automation_id == bad_reach_rule.id)
    )
    assert refused is not None
    assert refused.state == "refused"
    assert refused.record_id is None
    assert refused.message == "Outside the department"
    bad_reach_rule.enabled = False

    # 2. Switch-off between enqueue and claim writes no run.
    toggle_rule = _add_schedule_rule(
        w,
        name="Toggled off",
        schedule={"cadence": "daily", "time": "09:00"},
        updated_at=datetime(2027, 2, 1, 0, 0, tzinfo=UTC),
        actions=[{"kind": "post", "conversation_id": str(w.channel.id), "message": "Hi"}],
    )
    w.db.commit()
    at_9 = _manila_utc(2027, 2, 15, 9, 0)
    monkeypatch.setattr(clock, "utc_now", lambda: at_9)
    monkeypatch.setattr(trigger_execution, "utc_now", lambda: at_9)
    assert enqueue_time_work(w.db, now=at_9) == 1
    w.db.commit()
    toggle_rule.enabled = False
    w.db.commit()
    claim = claim_due_events(w.db)[0]
    w.db.commit()
    assert execute_time_claim(w.db, claim)
    w.db.commit()
    assert (
        w.db.scalars(
            select(AutomationRun).where(AutomationRun.automation_id == toggle_rule.id)
        ).all()
        == []
    )

    # 3. 5th failure terminalizes rule-schedule with record_id=None and no trigger runs.
    toggle_rule.enabled = True
    ev_fail = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.payroll.id,
        record_id=None,
        automation_id=toggle_rule.id,
        event_kind="rule-schedule",
        depth=0,
        action_budget=100,
        attempt_count=4,
        state=TriggerEventState.PENDING,
        next_attempt_at=at_9 - timedelta(seconds=1),
    )
    w.db.add(ev_fail)
    w.db.commit()
    fail_claim = claim_due_events(w.db)[0]
    w.db.commit()
    assert mark_claim_failed(w.db, fail_claim) is True
    w.db.commit()
    fail_run = w.db.scalar(
        select(AutomationRun).where(AutomationRun.event_id == ev_fail.id)
    )
    assert fail_run is not None
    assert fail_run.record_id is None
    assert fail_run.state == "failed"
    assert fail_run.message == "Stopped after 5 failed attempts"
    assert w.db.scalars(select(RecordTriggerRun)).all() == []

    # 4. Desk edition queues nothing.
    for row in w.db.scalars(select(InstallationLicense)).all():
        w.db.delete(row)
    w.db.flush()
    install(w.db, license_text(Edition.DESK))
    w.db.commit()
    forget_cached_state()
    assert enqueue_time_work(w.db, now=_manila_utc(2027, 2, 16, 9, 0)) == 0


def _plan_rule(w: _ScheduleWorld, actions: list[dict[str, Any]]) -> Automation:
    return Automation(
        org_id=w.org.id,
        module_id=w.payroll.id,
        added_by_department_id=w.dept.id,
        name="Planned rule",
        enabled=True,
        when_kind="schedule",
        schedule={"cadence": "daily", "time": "08:00"},
        match="all",
        conditions=[],
        actions=actions,
        position=0,
    )


def test_scheduled_plan_refuses_each_invalid_action_part(
    schedule_world: _ScheduleWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every read-only plan failure maps to a message, and an outside target to a refusal."""

    w = schedule_world
    owner = w.dept.id
    closed = add_module(w.db, w.dept, f"Closed {uuid7().hex[-8:]}")
    no_fields = add_module(w.db, w.dept, f"Fields {uuid7().hex[-8:]}")
    w.db.flush()
    closed.is_deleted = True
    closed.deleted_at = datetime.now(UTC)
    closed_field = Field(
        org_id=w.org.id,
        module_id=w.tasks.id,
        name="Closed field",
        type=FieldType.TEXT,
        required=False,
        position=3,
        config={},
    )
    w.db.add(closed_field)
    w.db.flush()
    closed_field.is_deleted = True
    closed_field.deleted_at = datetime.now(UTC)
    w.db.flush()

    def _failed(actions: list[dict[str, Any]]) -> str:
        plan = plan_scheduled_actions(w.db, _plan_rule(w, actions), owner_department_id=owner)
        assert plan.failure is not None, plan
        return plan.failure.message

    post = {"kind": "post", "conversation_id": str(w.channel.id), "message": "Hi"}
    assert "closing '}'" in _failed([{**post, "message": "{"}])
    assert (
        _failed([{**post, "message": "Task {Expiry}"}])
        == "Templates on a schedule cannot reference fields"
    )
    assert (
        _failed(
            [
                {
                    "kind": "create_record",
                    "module_id": "not-a-uuid",
                    "link_field_id": None,
                    "values": [],
                }
            ]
        )
        == "Target module is invalid"
    )
    assert "cannot link to a source record" in _failed(
        [
            {
                "kind": "create_record",
                "module_id": str(w.tasks.id),
                "link_field_id": str(uuid7()),
                "values": [],
            }
        ]
    )
    assert _failed(
        [{"kind": "create_record", "module_id": str(closed.id), "values": []}]
    ) == "Target module is closed or unavailable"
    assert _failed(
        [{"kind": "create_record", "module_id": str(no_fields.id), "values": []}]
    ) == "Target module has no active fields"
    assert _failed(
        [{"kind": "create_record", "module_id": str(w.tasks.id), "values": [123]}]
    ) == "Create record value entry is invalid"
    assert _failed(
        [
            {
                "kind": "create_record",
                "module_id": str(w.tasks.id),
                "values": [{"field_id": "bad", "value": {"literal": 1}}],
            }
        ]
    ) == "Create record target field is invalid"
    assert _failed(
        [
            {
                "kind": "create_record",
                "module_id": str(w.tasks.id),
                "values": [{"field_id": str(closed_field.id), "value": {"literal": "x"}}],
            }
        ]
    ) == "Target field is closed or unavailable"
    assert "not a writable field" in _failed(
        [
            {
                "kind": "create_record",
                "module_id": str(w.tasks.id),
                "values": [{"field_id": str(w.task_double.id), "value": {"literal": 1}}],
            }
        ]
    )
    assert _failed(
        [
            {
                "kind": "create_record",
                "module_id": str(w.tasks.id),
                "values": [{"field_id": str(w.task_title.id), "value": {"copy": "x"}}],
            }
        ]
    ) == "Create record on a schedule supports fixed values only"
    assert "Field is required" in _failed(
        [{"kind": "create_record", "module_id": str(w.tasks.id), "values": []}]
    )
    assert _failed(
        [{"kind": "set_field", "field_id": str(w.task_title.id), "value": {"literal": "x"}}]
    ) == "Set field is not available on a schedule"
    assert _failed([{"kind": "delete_record"}]) == "Unsupported action kind: delete_record"
    assert _failed(
        [
            {
                "kind": "notify",
                "user_ids": [],
                "group_ids": [],
                "user_field_ids": [str(uuid7())],
                "message": "Hi",
            }
        ]
    ) == "Notify on a schedule cannot use a user field"

    outside = plan_scheduled_actions(
        w.db,
        _plan_rule(
            w,
            [
                {
                    "kind": "create_record",
                    "module_id": str(w.other_mod.id),
                    "values": [],
                }
            ],
        ),
        owner_department_id=owner,
    )
    assert outside.refusal is not None
    assert outside.refusal.code == "outside_department"

    from fastapi import HTTPException

    from app.systems.sandbox.automations import time_plan

    def _limit(*_args: Any, **_kwargs: Any) -> None:
        raise HTTPException(403, detail={"message": "Record limit reached"})

    monkeypatch.setattr(time_plan, "require_records", _limit)
    assert _failed(
        [{"kind": "create_record", "module_id": str(w.tasks.id), "values": []}]
    ) == "Record limit reached"


def test_scheduled_rule_stops_at_depth_or_action_budget(
    schedule_world: _ScheduleWorld,
) -> None:
    """A scheduled run never applies past depth 10 or the event's remaining budget."""

    w = schedule_world
    rule = _add_schedule_rule(
        w,
        name="Bounded",
        schedule={"cadence": "daily", "time": "08:00"},
        updated_at=datetime(2027, 2, 1, tzinfo=UTC),
        actions=[{"kind": "post", "conversation_id": str(w.channel.id), "message": "Hi"}],
    )
    w.db.commit()

    at = datetime.now(UTC) - timedelta(seconds=1)
    root = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.payroll.id,
        record_id=None,
        event_kind="daily-check",
        values={},
        schedule_upper_record_id=None,
        schedule_key=f"depth-root-{uuid7().hex}",
        depth=0,
        action_budget=100,
        state=TriggerEventState.SUCCEEDED,
        next_attempt_at=at,
    )
    w.db.add(root)
    w.db.flush()
    deep = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.payroll.id,
        record_id=None,
        automation_id=rule.id,
        event_kind="rule-schedule",
        depth=MAX_AUTOMATION_DEPTH,
        root_event_id=root.id,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=at,
    )
    broke = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.payroll.id,
        record_id=None,
        automation_id=rule.id,
        event_kind="rule-schedule",
        depth=0,
        action_budget=0,
        state=TriggerEventState.PENDING,
        next_attempt_at=at,
    )
    w.db.add_all([deep, broke])
    w.db.commit()

    for expected_message in ("Stopped: loop (10 steps)", "Stopped: loop (action limit)"):
        claim = claim_due_events(w.db, limit=1)[0]
        w.db.commit()
        assert execute_time_claim(w.db, claim)
        w.db.commit()
        run = w.db.scalar(
            select(AutomationRun).where(AutomationRun.event_id == claim.id)
        )
        assert run is not None
        assert run.state == "stopped_loop"
        assert run.message == expected_message


def test_scheduled_rule_maps_each_apply_failure_to_a_run_state(
    schedule_world: _ScheduleWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Guard, validation, relationship, refused, and failed actions map to run outcomes."""

    w = schedule_world
    amount = Field(
        org_id=w.org.id,
        module_id=w.payroll.id,
        name="Amount",
        type=FieldType.INTEGER,
        required=False,
        position=0,
        config={},
    )
    w.db.add(amount)
    w.db.flush()
    guard = ModuleGuard(
        id=uuid7(),
        org_id=w.org.id,
        module_id=w.payroll.id,
        added_by_department_id=w.dept.id,
        name="Blocked",
        kind="condition",
        severity="refuse",
        match="all",
        conditions=[
            {"left": f"{{f:{amount.id}}}", "operator": ">", "right": {"literal": 0}}
        ],
        required_field_id=None,
        status_field_id=None,
        moves=None,
        message="Blocked",
        enabled=True,
        repair=None,
        position=0,
        is_deleted=False,
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
    )
    w.db.add(guard)
    rule = _add_schedule_rule(
        w,
        name="Mapped",
        schedule={"cadence": "daily", "time": "08:00"},
        updated_at=datetime(2027, 2, 1, tzinfo=UTC),
        actions=[{"kind": "post", "conversation_id": str(w.channel.id), "message": "Hi"}],
    )
    w.db.commit()

    cases: list[tuple[Exception, str, str]] = [
        (
            GuardRefused([GuardError(guard.id, uuid7(), "blocked")]),
            "failed",
            "Refused by guard Blocked",
        ),
        (
            RecordValidationError(
                [RecordValidationIssue("required", None, "Title is required")], False
            ),
            "failed",
            "Title is required",
        ),
        (RelationshipConflict("already linked"), "failed", "already linked"),
        (RelationshipInvalid("bad link"), "failed", "bad link"),
        (AutomationActionRefused("Outside the department"), "refused", "Outside the department"),
        (AutomationActionFailed("Target is stale"), "failed", "Target is stale"),
    ]
    at = datetime.now(UTC) - timedelta(minutes=1)
    for index, (error, expected_state, expected_message) in enumerate(cases):
        event = RecordTriggerEvent(
            org_id=w.org.id,
            module_id=w.payroll.id,
            record_id=None,
            automation_id=rule.id,
            event_kind="rule-schedule",
            depth=0,
            action_budget=100,
            state=TriggerEventState.PENDING,
            next_attempt_at=at + timedelta(seconds=index),
        )
        w.db.add(event)
        w.db.commit()
        claim = claim_due_events(w.db, limit=1)[0]

        def _raise(*_args: Any, _error: Exception = error, **_kwargs: Any) -> None:
            raise _error

        with monkeypatch.context() as patched:
            patched.setattr(time_run, "apply_plan", _raise)
            assert execute_time_claim(w.db, claim)
        w.db.commit()
        run = w.db.scalar(select(AutomationRun).where(AutomationRun.event_id == event.id))
        assert run is not None, error
        assert run.state == expected_state
        assert run.message == expected_message
        w.db.refresh(event)
        assert event.action_budget == 100

    crashed = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.payroll.id,
        record_id=None,
        automation_id=rule.id,
        event_kind="rule-schedule",
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=at + timedelta(seconds=30),
    )
    w.db.add(crashed)
    w.db.commit()
    crash_claim = claim_due_events(w.db, limit=1)[0]
    before = len(w.db.scalars(select(AutomationRun)).all())

    def _explode(*_args: Any, **_kwargs: Any) -> None:
        raise RuntimeError("boom")

    with monkeypatch.context() as patched:
        patched.setattr(time_run, "apply_plan", _explode)
        with pytest.raises(RuntimeError, match="boom"):
            execute_time_claim(w.db, crash_claim)
    w.db.refresh(crashed)
    assert crashed.action_budget == 100
    assert len(w.db.scalars(select(AutomationRun)).all()) == before


def test_scheduled_rule_finishes_for_a_deleted_module(schedule_world: _ScheduleWorld) -> None:
    """A module deleted between enqueue and claim ends the event without a run."""

    w = schedule_world
    rule = _add_schedule_rule(
        w,
        name="Deleted module",
        schedule={"cadence": "daily", "time": "08:00"},
        updated_at=datetime(2027, 2, 1, tzinfo=UTC),
        actions=[{"kind": "post", "conversation_id": str(w.channel.id), "message": "Hi"}],
    )
    event = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.payroll.id,
        record_id=None,
        automation_id=rule.id,
        event_kind="rule-schedule",
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime.now(UTC) - timedelta(seconds=1),
    )
    w.db.add(event)
    w.db.flush()
    w.payroll.is_deleted = True
    w.payroll.deleted_at = datetime.now(UTC)
    w.db.commit()

    claim = claim_due_events(w.db, limit=1)[0]
    assert execute_time_claim(w.db, claim)
    w.db.commit()
    w.db.refresh(event)
    assert event.state == TriggerEventState.SUCCEEDED
    assert w.db.scalar(select(AutomationRun).where(AutomationRun.event_id == event.id)) is None


def test_scheduled_run_records_a_plan_failure_and_finishes(
    schedule_world: _ScheduleWorld,
) -> None:
    """A rule changed after queueing to a record-only action fails its one run."""

    w = schedule_world
    rule = _add_schedule_rule(
        w,
        name="Changed after queue",
        schedule={"cadence": "daily", "time": "08:00"},
        updated_at=datetime(2027, 2, 1, tzinfo=UTC),
        actions=[
            {
                "kind": "set_field",
                "field_id": str(w.task_title.id),
                "value": {"literal": "x"},
            }
        ],
    )
    event = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.payroll.id,
        record_id=None,
        automation_id=rule.id,
        event_kind="rule-schedule",
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime.now(UTC) - timedelta(seconds=1),
    )
    w.db.add(event)
    w.db.commit()

    claim = claim_due_events(w.db, limit=1)[0]
    assert execute_time_claim(w.db, claim)
    w.db.commit()
    run = w.db.scalar(select(AutomationRun).where(AutomationRun.event_id == event.id))
    assert run is not None
    assert run.state == "failed"
    assert run.message == "Set field is not available on a schedule"
    w.db.refresh(event)
    assert event.state == TriggerEventState.SUCCEEDED
