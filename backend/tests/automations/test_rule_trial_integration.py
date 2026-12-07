"""E-U5: integration tests for POST /api/modules/{module_id}/automation-trials (AC-12, AC-E7)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.database import get_db
from app.systems.access.policy.models import AccessLevel, Group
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
from app.systems.openview.automations.rules_router import router as automation_rules_router
from app.systems.platform.scheduling.models import InAppNotification
from app.systems.sandbox.automations.models import (
    Automation,
    AutomationDateMark,
    AutomationPost,
    AutomationRun,
)
from app.systems.sandbox.calculated import clock
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.router import create_record
from app.systems.sandbox.records.schemas import RecordCreate
from tests.licensing.support import development_public_key, install, license_text
from tests.live_session_support import with_live_session
from tests.rbac.support import (
    add_department,
    add_module,
    add_user,
    make_group_access,
    organization,
)
from tests.sandbox_record_triggers.support import option_id

pytestmark = pytest.mark.integration


@dataclass
class _TrialWorld:
    db: Session
    dept: Department
    other_dept: Department
    paylist: Module
    disbursement: Module
    other_mod: Module
    status: Field
    amount: Field
    notes: Field
    link_to_paylist: Field
    disb_amount: Field
    disb_note: Field
    channel: CommsConversation
    other_channel: CommsConversation
    board: Board
    stage: BoardStage
    dept_manager: User
    mod_manager: User
    reader: User
    outsider: User
    reader_group: Group
    paylist_record: Record

    def client(self, user: User) -> TestClient:
        app = FastAPI()
        app.include_router(automation_rules_router, prefix="/api")
        app.dependency_overrides[get_db] = lambda: self.db
        return with_live_session(TestClient(app), self.db, user)


@pytest.fixture
def trial_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> _TrialWorld:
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
    other_mod = add_module(db, other_dept, f"Ledger {suffix}")

    dept_mgr = add_user(db, f"trial-mgr-{suffix}", role=UserRole.MEMBER)
    mod_mgr = add_user(db, f"trial-modmgr-{suffix}", role=UserRole.MEMBER)
    reader = add_user(db, f"trial-reader-{suffix}", role=UserRole.MEMBER)
    outsider = add_user(db, f"trial-outsider-{suffix}", role=UserRole.MEMBER)
    dept_mgr.display_name = "Mara Manager"
    reader.display_name = "Rita Reader"

    make_group_access(db, [dept_mgr], dept, None, level=AccessLevel.MANAGE)
    make_group_access(db, [mod_mgr], dept, paylist, level=AccessLevel.MANAGE)
    reader_access = make_group_access(db, [reader], dept, paylist, level=AccessLevel.READ)
    reader_group = db.get(Group, reader_access.group_id)
    assert reader_group is not None
    make_group_access(db, [outsider], other_dept, None, level=AccessLevel.MANAGE)

    status = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Status",
        type=FieldType.SELECT,
        required=False,
        position=0,
        config={"options": [{"id": "ready", "label": "Ready"}, {"id": "paid", "label": "Paid"}]},
    )
    amount = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Amount",
        type=FieldType.NUMBER,
        required=False,
        position=1,
        config={},
    )
    notes = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Notes",
        type=FieldType.TEXT,
        required=False,
        position=2,
        config={},
    )
    link_to_paylist = Field(
        org_id=disbursement.org_id,
        module_id=disbursement.id,
        name="Paylist",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=0,
        config={},
        relationship_target_module_id=paylist.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
    )
    disb_amount = Field(
        org_id=disbursement.org_id,
        module_id=disbursement.id,
        name="Disbursed",
        type=FieldType.NUMBER,
        required=False,
        position=1,
        config={},
    )
    disb_note = Field(
        org_id=disbursement.org_id,
        module_id=disbursement.id,
        name="Memo",
        type=FieldType.TEXT,
        required=False,
        position=2,
        config={},
    )
    db.add_all([status, amount, notes, link_to_paylist, disb_amount, disb_note])
    db.flush()

    cat = CommsCategory(
        id=uuid7(), org_id=dept.org_id, name="Payroll Comms", position=0, department_id=dept.id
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
        name="payroll",
        topic="",
        position=0,
        created_by=dept_mgr.id,
    )
    other_channel = CommsConversation(
        id=uuid7(),
        org_id=other_dept.org_id,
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
                org_id=dept.org_id,
                scope="channel",
                conversation_id=channel.id,
                values={},
            ),
            CommsMember(
                id=uuid7(),
                org_id=dept.org_id,
                conversation_id=channel.id,
                user_id=dept_mgr.id,
                role="member",
                joined_at=utc_now(),
            ),
        ]
    )

    board = Board(
        org_id=dept.org_id,
        scope=BoardScope.DEPARTMENT.value,
        department_id=dept.id,
        name="Payroll Board",
        status=BoardStatus.ACTIVE.value,
    )
    db.add(board)
    db.flush()
    stage = BoardStage(
        org_id=dept.org_id, board_id=board.id, name="To do", color="chart-1", position=0
    )
    db.add(stage)
    db.flush()

    created = create_record(
        RecordCreate(
            module_id=paylist.id,
            data={
                str(status.id): option_id(status, "Ready"),
                str(amount.id): 1200,
                str(notes.id): "Batch Q4",
            },
        ),
        dept_mgr,
        db,
    )
    paylist_record = db.get(Record, created.id)
    assert paylist_record is not None
    db.commit()

    try:
        yield _TrialWorld(
            db=db,
            dept=dept,
            other_dept=other_dept,
            paylist=paylist,
            disbursement=disbursement,
            other_mod=other_mod,
            status=status,
            amount=amount,
            notes=notes,
            link_to_paylist=link_to_paylist,
            disb_amount=disb_amount,
            disb_note=disb_note,
            channel=channel,
            other_channel=other_channel,
            board=board,
            stage=stage,
            dept_manager=dept_mgr,
            mod_manager=mod_mgr,
            reader=reader,
            outsider=outsider,
            reader_group=reader_group,
            paylist_record=paylist_record,
        )
    finally:
        for row in db.scalars(select(InstallationLicense)).all():
            db.delete(row)
        db.commit()
        forget_cached_state()


def _table_counts(db: Session) -> dict[str, int]:
    return {
        "audit_logs": db.scalar(select(func.count()).select_from(AuditLog)) or 0,
        "record_trigger_events": db.scalar(select(func.count()).select_from(RecordTriggerEvent))
        or 0,
        "automations": db.scalar(select(func.count()).select_from(Automation)) or 0,
        "automation_date_marks": db.scalar(select(func.count()).select_from(AutomationDateMark))
        or 0,
        "automation_runs": db.scalar(select(func.count()).select_from(AutomationRun)) or 0,
        "in_app_notifications": db.scalar(select(func.count()).select_from(InAppNotification)) or 0,
        "automation_posts": db.scalar(select(func.count()).select_from(AutomationPost)) or 0,
        "records": db.scalar(select(func.count()).select_from(Record)) or 0,
        "board_cards": db.scalar(select(func.count()).select_from(BoardCard)) or 0,
    }


def _full_draft_body(w: _TrialWorld, record_id: UUID) -> dict[str, Any]:
    return {
        "record_id": str(record_id),
        "automation": {
            "name": "Unsaved trial draft",
            "when_kind": "record-created",
            "match": "all",
            "conditions": [
                {
                    "left": "{Status}",
                    "operator": "=",
                    "right": {"literal": option_id(w.status, "Ready")},
                }
            ],
            "actions": [
                {
                    "kind": "set_field",
                    "field_id": str(w.amount.id),
                    "value": {"expression": "{Amount} * 0.15"},
                },
                {
                    "kind": "create_record",
                    "module_id": str(w.disbursement.id),
                    "link_field_id": str(w.link_to_paylist.id),
                    "values": [
                        {"field_id": str(w.disb_amount.id), "value": {"copy": str(w.amount.id)}},
                        {"field_id": str(w.disb_note.id), "value": {"literal": "Auto"}},
                    ],
                },
                {
                    "kind": "notify",
                    "user_ids": [],
                    "group_ids": [str(w.reader_group.id)],
                    "user_field_ids": [],
                    "message": "Paylist {Status}: {Amount} ({Notes})",
                },
                {
                    "kind": "post",
                    "conversation_id": str(w.channel.id),
                    "message": "Posted {Notes} at {Amount}",
                },
                {
                    "kind": "board_card",
                    "title": "Review {Notes}",
                    "description": "Status {Status}",
                    "stage_id": str(w.stage.id),
                },
            ],
        },
    }


def test_trial_plans_all_effects_without_writing_any_row(trial_world: _TrialWorld) -> None:
    """AC-12, AC-E7: trial on an unsaved draft plans all 5 actions and writes zero rows."""

    w = trial_world
    before_counts = _table_counts(w.db)

    with w.client(w.dept_manager) as mgr:
        res = mgr.post(
            f"/api/modules/{w.paylist.id}/automation-trials",
            json=_full_draft_body(w, w.paylist_record.id),
        )
        assert res.status_code == 200, res.text
        assert res.headers["cache-control"] == "private, no-store"
        body = res.json()
        assert body["when"] == "not_evaluated"
        assert body["conditions_met"] is True
        assert body["conditions"] == [
            {"index": 0, "met": True, "left_value": option_id(w.status, "Ready")}
        ]
        assert body["guards_note"] == "Guards run when the rule runs."
        assert body["refusals"] == []

        actions = body["actions"]
        assert len(actions) == 5
        assert actions[0] == {
            "index": 0,
            "kind": "set_field",
            "field_id": str(w.amount.id),
            "from": 1200,
            "to": 180,
            "outcome": "applied",
        }
        assert actions[1] == {
            "index": 1,
            "kind": "create_record",
            "module_id": str(w.disbursement.id),
            "link_field_id": str(w.link_to_paylist.id),
            "values": {str(w.disb_amount.id): 180, str(w.disb_note.id): "Auto"},
            "outcome": "applied",
        }
        assert actions[2] == {
            "index": 2,
            "kind": "notify",
            "recipient_count": 1,
            "recipients": [{"id": str(w.reader.id), "name": "Rita Reader"}],
            "message": "Paylist Ready: 180 (Batch Q4)",
            "outcome": "applied",
        }
        assert actions[3] == {
            "index": 3,
            "kind": "post",
            "channel_name": "payroll",
            "message": "Posted Batch Q4 at 180",
            "outcome": "applied",
        }
        assert actions[4] == {
            "index": 4,
            "kind": "board_card",
            "stage_name": "To do",
            "title": "Review Batch Q4",
            "description": "Status Ready",
            "outcome": "applied",
        }

        # Unmet conditions report condition detail and plan zero actions.
        unmet_payload = _full_draft_body(w, w.paylist_record.id)
        unmet_payload["automation"]["conditions"] = [
            {"left": "{Amount}", "operator": "<", "right": {"literal": 100}}
        ]
        unmet_res = mgr.post(f"/api/modules/{w.paylist.id}/automation-trials", json=unmet_payload)
        assert unmet_res.status_code == 200, unmet_res.text
        assert unmet_res.json()["conditions_met"] is False
        assert unmet_res.json()["conditions"] == [{"index": 0, "met": False, "left_value": 1200}]
        assert unmet_res.json()["actions"] == []

    w.db.expire_all()
    assert _table_counts(w.db) == before_counts
    refreshed = w.db.get(Record, w.paylist_record.id)
    assert refreshed is not None
    assert refreshed.data[str(w.amount.id)] == 1200


def test_trial_access_validation_hidden_record_and_desk_gate(trial_world: _TrialWorld) -> None:
    """AC-12, AC-E7, AC-E8: 403/404/422 enforcement and Desk edition block on trials."""

    w = trial_world
    payload = _full_draft_body(w, w.paylist_record.id)

    for denied_user in (w.mod_manager, w.reader):
        with w.client(denied_user) as denied_client:
            res = denied_client.post(
                f"/api/modules/{w.paylist.id}/automation-trials", json=payload
            )
            assert res.status_code == 403

    with w.client(w.outsider) as out_client:
        out_res = out_client.post(
            f"/api/modules/{w.paylist.id}/automation-trials", json=payload
        )
        assert out_res.status_code == 404

    with w.client(w.dept_manager) as mgr:
        # Hidden / missing / other-module record -> 404
        other_rec = create_record(
            RecordCreate(module_id=w.disbursement.id, data={}), w.dept_manager, w.db
        )
        w.db.commit()
        for bad_record_id in (uuid7(), other_rec.id):
            bad_res = mgr.post(
                f"/api/modules/{w.paylist.id}/automation-trials",
                json={**payload, "record_id": str(bad_record_id)},
            )
            assert bad_res.status_code == 404

        # Cross-department channel -> same 422 automation_invalid shape as save
        bad_channel_payload = _full_draft_body(w, w.paylist_record.id)
        bad_channel_payload["automation"]["actions"] = [
            {"kind": "post", "conversation_id": str(w.other_channel.id), "message": "Hi"}
        ]
        invalid_res = mgr.post(
            f"/api/modules/{w.paylist.id}/automation-trials", json=bad_channel_payload
        )
        assert invalid_res.status_code == 422
        assert invalid_res.json()["detail"]["code"] == "automation_invalid"
        assert invalid_res.json()["detail"]["reason"] == "outside_department"

    # Desk edition -> 403 edition_required
    for row in w.db.scalars(select(InstallationLicense)).all():
        w.db.delete(row)
    w.db.commit()
    forget_cached_state()
    install(w.db, license_text(Edition.DESK))
    w.db.commit()
    with w.client(w.dept_manager) as mgr:
        desk_res = mgr.post(f"/api/modules/{w.paylist.id}/automation-trials", json=payload)
        assert desk_res.status_code == 403
        assert desk_res.json()["detail"]["code"] == "edition_required"


def test_trial_date_reached_and_schedule_ac_t14(
    trial_world: _TrialWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-T14: date-reached status (waiting/due/ran/null), schedule next_runs, record_required."""

    w = trial_world
    org = organization(w.db)
    org.timezone = "Asia/Manila"
    expiry = Field(
        org_id=org.id,
        module_id=w.paylist.id,
        name="Expiry",
        type=FieldType.DATE,
        required=False,
        position=3,
        config={},
    )
    w.db.add(expiry)
    w.db.flush()

    dated_rec = create_record(
        RecordCreate(
            module_id=w.paylist.id,
            data={
                str(w.status.id): option_id(w.status, "Ready"),
                str(expiry.id): "2026-03-31",
            },
        ),
        w.dept_manager,
        w.db,
    )
    undated_rec = create_record(
        RecordCreate(
            module_id=w.paylist.id,
            data={str(w.status.id): option_id(w.status, "Ready")},
        ),
        w.dept_manager,
        w.db,
    )
    overflow_rec = create_record(
        RecordCreate(
            module_id=w.paylist.id,
            data={
                str(w.status.id): option_id(w.status, "Ready"),
                str(expiry.id): "9999-12-31",
            },
        ),
        w.dept_manager,
        w.db,
    )
    rule_a = Automation(
        org_id=org.id,
        module_id=w.paylist.id,
        added_by_department_id=w.dept.id,
        name="Near expiry",
        enabled=True,
        enabled_by=w.dept_manager.id,
        when_kind="date-reached",
        when_field_id=expiry.id,
        when_offset_days=-30,
        match="all",
        conditions=[],
        actions=[
            {
                "kind": "set_field",
                "field_id": str(w.status.id),
                "value": {"literal": option_id(w.status, "Paid")},
            }
        ],
        position=0,
    )
    w.db.add(rule_a)
    w.db.commit()

    date_draft = {
        "name": "Near expiry",
        "when_kind": "date-reached",
        "when_field_id": str(expiry.id),
        "when_offset_days": -30,
        "match": "all",
        "conditions": [],
        "actions": [
            {
                "kind": "set_field",
                "field_id": str(w.status.id),
                "value": {"literal": option_id(w.status, "Paid")},
            }
        ],
    }

    before_counts = _table_counts(w.db)
    with w.client(w.dept_manager) as mgr:
        # Missing record_id on non-schedule -> 422 record_required
        missing_rec = mgr.post(
            f"/api/modules/{w.paylist.id}/automation-trials",
            json={"record_id": None, "automation": date_draft},
        )
        assert missing_rec.status_code == 422, missing_rec.text
        assert missing_rec.json()["detail"]["code"] == "record_required"

        # 2026-02-20 in Manila -> target 2026-03-01 -> waiting
        monkeypatch.setattr(clock, "utc_now", lambda: datetime(2026, 2, 20, 4, 0, tzinfo=UTC))
        waiting_res = mgr.post(
            f"/api/modules/{w.paylist.id}/automation-trials",
            json={
                "record_id": str(dated_rec.id),
                "automation_id": str(rule_a.id),
                "automation": date_draft,
            },
        )
        assert waiting_res.status_code == 200, waiting_res.text
        w_body = waiting_res.json()
        assert w_body["when"] == "not_evaluated"
        assert w_body["next_runs"] is None
        assert w_body["date"] == {
            "field_id": str(expiry.id),
            "value": "2026-03-31",
            "target": "2026-03-01",
            "status": "waiting",
        }
        assert w_body["actions"][0]["to"] == option_id(w.status, "Paid")

        # 2026-03-02 before mark -> due
        monkeypatch.setattr(clock, "utc_now", lambda: datetime(2026, 3, 2, 4, 0, tzinfo=UTC))
        due_res = mgr.post(
            f"/api/modules/{w.paylist.id}/automation-trials",
            json={
                "record_id": str(dated_rec.id),
                "automation_id": str(rule_a.id),
                "automation": date_draft,
            },
        )
        assert due_res.status_code == 200, due_res.text
        assert due_res.json()["date"] == {
            "field_id": str(expiry.id),
            "value": "2026-03-31",
            "target": "2026-03-01",
            "status": "due",
        }

        # Record without a date -> value None, target None, status None
        undated_res = mgr.post(
            f"/api/modules/{w.paylist.id}/automation-trials",
            json={"record_id": str(undated_rec.id), "automation": date_draft},
        )
        assert undated_res.status_code == 200, undated_res.text
        assert undated_res.json()["date"] == {
            "field_id": str(expiry.id),
            "value": None,
            "target": None,
            "status": None,
        }

        # A target outside the calendar (9999-12-31 + 1 day) is not due and not a date
        overflow_draft = {**date_draft, "when_offset_days": 1}
        overflow_res = mgr.post(
            f"/api/modules/{w.paylist.id}/automation-trials",
            json={"record_id": str(overflow_rec.id), "automation": overflow_draft},
        )
        assert overflow_res.status_code == 200, overflow_res.text
        assert overflow_res.json()["date"] == {
            "field_id": str(expiry.id),
            "value": "9999-12-31",
            "target": None,
            "status": None,
        }

        # Schedule trial without record_id -> plans recordless actions + 3 UTC next_runs
        monkeypatch.setattr(clock, "utc_now", lambda: datetime(2027, 2, 1, 0, 0, tzinfo=UTC))
        sched_res = mgr.post(
            f"/api/modules/{w.paylist.id}/automation-trials",
            json={
                "automation": {
                    "name": "Release payroll",
                    "when_kind": "schedule",
                    "schedule": {
                        "cadence": "monthly",
                        "time": "08:00",
                        "month_days": [15, "last"],
                    },
                    "conditions": [],
                    "actions": [
                        {
                            "kind": "create_record",
                            "module_id": str(w.disbursement.id),
                            "link_field_id": None,
                            "values": [
                                {"field_id": str(w.disb_note.id), "value": {"literal": "Run"}}
                            ],
                        },
                        {
                            "kind": "notify",
                            "user_ids": [],
                            "group_ids": [str(w.reader_group.id)],
                            "user_field_ids": [],
                            "message": "Payroll ready",
                        },
                        {
                            "kind": "post",
                            "conversation_id": str(w.channel.id),
                            "message": "Posted in payroll",
                        },
                        {
                            "kind": "board_card",
                            "title": "Release payroll",
                            "description": "Monthly",
                            "stage_id": str(w.stage.id),
                        },
                    ],
                }
            },
        )
        assert sched_res.status_code == 200, sched_res.text
        s_body = sched_res.json()
        assert s_body["when"] == "not_evaluated"
        assert s_body["conditions_met"] is True
        assert s_body["conditions"] == []
        assert s_body["date"] is None
        assert s_body["next_runs"] == [
            "2027-02-15T00:00:00Z",
            "2027-02-28T00:00:00Z",
            "2027-03-15T00:00:00Z",
        ]
        assert s_body["actions"][0] == {
            "index": 0,
            "kind": "create_record",
            "module_id": str(w.disbursement.id),
            "link_field_id": None,
            "values": {str(w.disb_note.id): "Run"},
            "outcome": "applied",
        }
        assert len(s_body["actions"]) == 4
        assert s_body["refusals"] == []

    w.db.expire_all()
    assert _table_counts(w.db) == before_counts

    # After a mark is recorded for rule_a and dated_rec -> status is "ran"
    w.db.add(
        AutomationDateMark(
            org_id=org.id,
            automation_id=rule_a.id,
            record_id=dated_rec.id,
            target_on=date(2026, 3, 1),
        )
    )
    w.db.commit()
    after_mark_counts = _table_counts(w.db)
    monkeypatch.setattr(clock, "utc_now", lambda: datetime(2026, 3, 2, 4, 0, tzinfo=UTC))
    with w.client(w.dept_manager) as mgr:
        ran_res = mgr.post(
            f"/api/modules/{w.paylist.id}/automation-trials",
            json={
                "record_id": str(dated_rec.id),
                "automation_id": str(rule_a.id),
                "automation": date_draft,
            },
        )
        assert ran_res.status_code == 200, ran_res.text
        assert ran_res.json()["date"] == {
            "field_id": str(expiry.id),
            "value": "2026-03-31",
            "target": "2026-03-01",
            "status": "ran",
        }
    w.db.expire_all()
    assert _table_counts(w.db) == after_mark_counts
