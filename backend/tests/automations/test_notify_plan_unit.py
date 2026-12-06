"""Unit tests for AX-NT notify planning, apply, deduplication, and read-time rendering."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, cast
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.access.users.models import User
from app.systems.platform.scheduling import automation_notifications as auto_notif
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from app.systems.sandbox.automations import apply as apply_mod
from app.systems.sandbox.automations import plan as plan_mod
from app.systems.sandbox.automations import plan_outside as outside_mod
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.automations.schemas import MAX_NOTIFY_RECIPIENTS
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f7001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f7002")
PAYLIST_ID = UUID("018f0000-0000-7000-8000-0000000f7003")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _module() -> Module:
    return Module(
        id=PAYLIST_ID,
        org_id=ORG_ID,
        department_id=DEPT_ID,
        module_name="Paylists",
        is_deleted=False,
        deleted_at=None,
    )


def _field(field_id: UUID, name: str, field_type: FieldType, *, deleted: bool = False) -> Field:
    return Field(
        id=field_id,
        org_id=ORG_ID,
        module_id=PAYLIST_ID,
        name=name,
        type=field_type,
        required=False,
        position=0,
        is_deleted=deleted,
        config={},
        created_at=NOW,
        updated_at=NOW,
    )


def _rule(actions: list[dict[str, Any]]) -> Automation:
    return Automation(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=PAYLIST_ID,
        added_by_department_id=DEPT_ID,
        name="Notify Rule",
        enabled=True,
        enabled_by=uuid7(),
        when_kind="record-created",
        when_field_id=None,
        when_condition=None,
        match="all",
        conditions=[],
        actions=actions,
        repair=None,
        position=0,
        is_deleted=False,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )


def test_plan_notify_resolves_filters_readers_dedupes_and_caps_at_50(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assignee_fid = uuid7()
    name_fid = uuid7()
    group_id = uuid7()
    u_direct = uuid7()
    u_non_reader = uuid7()
    u_group_only = uuid7()
    u_field_only = uuid7()

    own_fields = {
        assignee_fid: _field(assignee_fid, "Assignee", FieldType.USER),
        name_fid: _field(name_fid, "Title", FieldType.TEXT),
    }
    record = Record(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=PAYLIST_ID,
        data={str(name_fid): "Payroll #1", str(assignee_fid): str(u_direct)},
    )
    snapshot = dict(record.data)

    # First action sets Assignee to u_field_only; second and third notify and overlap on u_direct.
    rule = _rule(
        [
            {
                "kind": "set_field",
                "field_id": str(assignee_fid),
                "value": {"literal": str(u_field_only)},
            },
            {
                "kind": "notify",
                "user_ids": [str(u_direct), str(u_non_reader)],
                "group_ids": [str(group_id)],
                "user_field_ids": [str(assignee_fid)],
                "message": f"Check {{f:{name_fid}}}",
            },
            {
                "kind": "notify",
                "user_ids": [str(u_direct), str(u_group_only)],
                "group_ids": [],
                "user_field_ids": [],
                "message": "Second notice",
            },
        ]
    )

    readers = frozenset({u_direct, u_group_only, u_field_only})
    db = Mock(spec=Session)
    monkeypatch.setattr(outside_mod, "module_reader_ids", lambda _db, _mid: readers)
    monkeypatch.setattr(
        outside_mod,
        "_group_member_ids",
        lambda _db, _org, gids: {u_group_only, u_non_reader} if group_id in gids else set(),
    )
    monkeypatch.setattr(
        outside_mod,
        "_user_display_names",
        lambda _db, uids: {uid: f"User {str(uid)[:4]}" for uid in uids},
    )
    monkeypatch.setattr(
        plan_mod,
        "load_template_context",
        lambda *_a, **_kw: (None, {}),
    )
    # Bypass live-user DB query on set_field for unit isolation.
    monkeypatch.setattr(plan_mod, "validate_live_user_assignments", lambda *_a, **_kw: None)

    planned = plan_mod.plan_actions(
        db, rule, record, own_fields, owner_department_id=DEPT_ID, own_calculated={}
    )
    assert planned.refusal is None
    assert planned.failure is None
    db.add.assert_not_called()
    db.flush.assert_not_called()
    assert record.data == snapshot

    n1 = planned.actions[1]
    assert n1.kind == "notify"
    assert n1.outcome == "applied"
    assert n1.detail["message"] == "Check Payroll #1"
    assert n1.detail["recipient_count"] == 3
    assert set(n1.detail["recipient_ids"]) == {str(u_direct), str(u_group_only), str(u_field_only)}
    assert str(u_non_reader) not in n1.detail["recipient_ids"]
    assert n1.detail["summary"] == "Notified 3 people"
    assert n1.notify is not None
    assert set(n1.notify.recipient_ids) == {u_direct, u_group_only, u_field_only}

    # Action 2 overlaps completely with action 1 -> deduplicated to 0 new InAppNotification inserts.
    n2 = planned.actions[2]
    assert n2.notify is not None
    assert n2.notify.recipient_ids == ()

    # Now test 73 eligible readers -> capped at 50 with "Notified 50 of 73 people".
    many_users = [uuid7() for _ in range(73)]
    monkeypatch.setattr(outside_mod, "module_reader_ids", lambda _db, _mid: frozenset(many_users))
    cap_plan = plan_mod.plan_actions(
        db,
        _rule(
            [
                {
                    "kind": "notify",
                    "user_ids": [str(u) for u in many_users],
                    "group_ids": [],
                    "user_field_ids": [],
                    "message": "Cap check",
                }
            ]
        ),
        record,
        own_fields,
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    cap_action = cap_plan.actions[0]
    assert cap_action.outcome == "applied"
    assert cap_action.detail["recipient_count"] == MAX_NOTIFY_RECIPIENTS
    assert cap_action.detail["summary"] == "Notified 50 of 73 people"
    assert cap_action.notify is not None
    assert len(cap_action.notify.recipient_ids) == MAX_NOTIFY_RECIPIENTS


def test_plan_and_apply_notify_skips_empty_readers_and_writes_once_per_recipient(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    u1, u2 = uuid7(), uuid7()
    record = Record(id=uuid7(), org_id=ORG_ID, module_id=PAYLIST_ID, data={})
    rule = _rule(
        [
            {
                "kind": "notify",
                "user_ids": [str(u1)],
                "group_ids": [],
                "user_field_ids": [],
                "message": "None read",
            }
        ]
    )
    db = Mock(spec=Session)
    monkeypatch.setattr(outside_mod, "module_reader_ids", lambda _db, _mid: frozenset())
    monkeypatch.setattr(plan_mod, "load_template_context", lambda *_a, **_kw: (None, {}))

    empty_plan = plan_mod.plan_actions(
        db, rule, record, {}, owner_department_id=DEPT_ID, own_calculated={}
    )
    assert empty_plan.actions[0].outcome == "skipped"
    assert empty_plan.actions[0].detail["recipient_count"] == 0

    run_id = uuid7()
    added: list[Any] = []
    db_apply = Mock(spec=Session)
    db_apply.add.side_effect = added.append

    plan = plan_mod.ActionPlan(
        actions=(
            plan_mod.PlannedAction(
                index=0,
                kind="notify",
                outcome="applied",
                detail={
                    "recipient_count": 2,
                    "recipient_ids": [str(u1), str(u2)],
                    "message": "First",
                    "summary": "Notified 2 people",
                },
                notify=outside_mod.PlannedNotify(
                    recipient_ids=(u1, u2), total_candidates=2, message="First"
                ),
            ),
            plan_mod.PlannedAction(
                index=1,
                kind="notify",
                outcome="applied",
                detail={
                    "recipient_count": 1,
                    "recipient_ids": [str(u1)],
                    "message": "Second",
                    "summary": "Notified 1 person",
                },
                notify=outside_mod.PlannedNotify(
                    recipient_ids=(), total_candidates=1, message="Second"
                ),
            ),
        )
    )
    applied = apply_mod.apply_plan(
        db_apply,
        plan,
        rule=rule,
        record=record,
        source_module=_module(),
        source_fields=(),
        run_id=run_id,
    )
    notifs = [row for row in added if isinstance(row, InAppNotification)]
    assert len(notifs) == 2
    assert {(n.kind, n.subject_type, n.subject_id, n.recipient_id) for n in notifs} == {
        (NotificationKind.AUTOMATION_NOTICE, "automation_run", run_id, u1),
        (NotificationKind.AUTOMATION_NOTICE, "automation_run", run_id, u2),
    }
    assert applied.applied_count == 2


def test_build_automation_notice_picks_first_matching_notify_message() -> None:
    reader_id = uuid7()
    other_id = uuid7()
    run_id = uuid7()
    record_id = uuid7()
    user = User(id=reader_id, email="r@example.com", username="reader")
    notif = InAppNotification(
        id=uuid7(),
        org_id=ORG_ID,
        recipient_id=reader_id,
        kind=NotificationKind.AUTOMATION_NOTICE,
        subject_type="automation_run",
        subject_id=run_id,
        read_at=None,
        created_at=NOW,
    )
    details = {
        run_id: auto_notif.AutomationNoticeDetail(
            record_id=record_id,
            module_id=PAYLIST_ID,
            automation_name="Payroll Rule",
            summary=[
                {
                    "index": 0,
                    "kind": "notify",
                    "outcome": "applied",
                    "detail": {"recipient_ids": [str(other_id)], "message": "Other only"},
                },
                {
                    "index": 1,
                    "kind": "notify",
                    "outcome": "applied",
                    "detail": {"recipient_ids": [str(reader_id)], "message": "First for reader"},
                },
                {
                    "index": 2,
                    "kind": "notify",
                    "outcome": "applied",
                    "detail": {"recipient_ids": [str(reader_id)], "message": "Second for reader"},
                },
            ],
        )
    }

    built = auto_notif.build_automation_notice(
        Mock(spec=Session), notif, user=user, details=details
    )
    assert built.kind == "automation-notice"
    assert built.subject_type == "automation_run"
    assert built.module_id == PAYLIST_ID
    assert built.record_id == record_id
    assert built.automation_name == "Payroll Rule"
    assert built.message == "First for reader"

    # Wrong subject type -> 404.
    bad = InAppNotification(
        id=uuid7(),
        org_id=ORG_ID,
        recipient_id=reader_id,
        kind=NotificationKind.AUTOMATION_NOTICE,
        subject_type="record",
        subject_id=run_id,
        read_at=None,
        created_at=NOW,
    )
    with pytest.raises(HTTPException) as err:
        auto_notif.build_automation_notice(
            Mock(spec=Session), bad, user=user, details=details
        )
    assert err.value.status_code == 404

    # Batch helper handles empty set, query path, and missing run id.
    assert auto_notif.automation_notice_details(Mock(spec=Session), set()) == {}
    db_meta = Mock(spec=Session)
    db_meta.execute.return_value.tuples.return_value = [
        (run_id, record_id, PAYLIST_ID, "Payroll Rule", [])
    ]
    loaded = auto_notif.automation_notice_details(db_meta, {run_id})
    assert loaded[run_id].automation_name == "Payroll Rule"
    no_msg = auto_notif.build_automation_notice(db_meta, notif, user=user, details=None)
    assert no_msg.message is None

    db_missing = Mock(spec=Session)
    db_missing.execute.return_value.tuples.return_value = []
    with pytest.raises(HTTPException) as err_missing:
        auto_notif.build_automation_notice(db_missing, notif, user=user, details=None)
    assert err_missing.value.status_code == 404


def test_plan_notify_helpers_and_invalid_user_field_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    record = Record(id=uuid7(), org_id=ORG_ID, module_id=PAYLIST_ID, data={})
    bad_fid = uuid7()
    repaired_fid = uuid7()
    fields = {
        bad_fid: _field(bad_fid, "Text", FieldType.TEXT),
        repaired_fid: Field(
            id=repaired_fid,
            org_id=ORG_ID,
            module_id=PAYLIST_ID,
            name="BrokenUser",
            type=FieldType.CALCULATED,
            required=False,
            position=0,
            is_deleted=False,
            config={"kind": "lookup", "result_type": "user", "repair": {"reason": "link_closed"}},
            created_at=NOW,
            updated_at=NOW,
        ),
    }

    db = Mock(spec=Session)
    uid = uuid7()
    db.scalars.return_value.all.return_value = [uid]
    db.execute.return_value.all.return_value = [(uid, "Ada", "ada")]
    assert outside_mod._group_member_ids(db, ORG_ID, []) == set()
    assert outside_mod._group_member_ids(db, ORG_ID, [uuid7()]) == {uid}
    assert outside_mod._user_display_names(db, []) == {}
    assert outside_mod._user_display_names(db, [uid]) == {uid: "Ada"}

    monkeypatch.setattr(plan_mod, "load_template_context", lambda *_a, **_kw: (None, {}))
    monkeypatch.setattr(outside_mod, "module_reader_ids", lambda *_a, **_kw: frozenset())

    for action in (
        {"kind": "notify", "user_ids": ["not-uuid"], "message": "Hi"},
        {"kind": "notify", "user_field_ids": [str(bad_fid)], "message": "Hi"},
        {"kind": "notify", "user_field_ids": [str(repaired_fid)], "message": "Hi"},
    ):
        res = plan_mod.plan_actions(
            db,
            _rule([cast(dict[str, Any], action)]),
            record,
            fields,
            owner_department_id=DEPT_ID,
            own_calculated={},
        )
        assert res.failure is not None
