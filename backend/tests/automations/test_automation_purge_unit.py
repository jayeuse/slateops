"""Unit tests for automation lifecycle purge inventory helpers (no DB)."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from typing import Any, cast
from uuid import UUID

from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from app.systems.sandbox.automations.models import Automation, AutomationPost, AutomationRun
from app.systems.sandbox.lifecycle.automation_dependencies import load_automation_purge_dependencies
from app.systems.sandbox.lifecycle.planning_scope import LifecycleScope
from app.systems.sandbox.lifecycle.schemas import LifecycleBlockerCode, LifecycleTargetType
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent, TriggerEventState

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f3001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f3002")
MOD_ID = UUID("018f0000-0000-7000-8000-0000000f3003")
REC_ID = UUID("018f0000-0000-7000-8000-0000000f3004")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _fp(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()


def test_load_automation_purge_dependencies_handles_terminal_and_pending_states() -> None:
    auto = Automation(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MOD_ID,
        added_by_department_id=DEPT_ID,
        name="Rule",
        enabled=False,
        when_kind="record-created",
        match="all",
        conditions=[],
        actions=[{"kind": "post", "conversation_id": str(uuid7()), "message": "Hi"}],
        position=0,
        is_deleted=False,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )
    ev_done = RecordTriggerEvent(
        id=uuid7(),
        org_id=ORG_ID,
        record_id=REC_ID,
        module_id=MOD_ID,
        event_kind="record-created",
        state=TriggerEventState.SUCCEEDED,
        next_attempt_at=NOW,
        created_at=NOW,
        updated_at=NOW,
    )
    ev_pending = RecordTriggerEvent(
        id=uuid7(),
        org_id=ORG_ID,
        record_id=REC_ID,
        module_id=MOD_ID,
        event_kind="record-created",
        state=TriggerEventState.PENDING,
        next_attempt_at=NOW,
        created_at=NOW,
        updated_at=NOW,
    )
    run_done = AutomationRun(
        id=uuid7(),
        org_id=ORG_ID,
        event_id=ev_done.id,
        automation_id=auto.id,
        record_id=REC_ID,
        state="succeeded",
        summary=[],
        created_at=NOW,
    )
    run_pending = AutomationRun(
        id=uuid7(),
        org_id=ORG_ID,
        event_id=ev_pending.id,
        automation_id=auto.id,
        record_id=REC_ID,
        state="succeeded",
        summary=[],
        created_at=NOW,
    )
    post_sent = AutomationPost(
        id=uuid7(),
        org_id=ORG_ID,
        run_id=run_done.id,
        action_index=0,
        conversation_id=uuid7(),
        author_id=uuid7(),
        client_key=uuid7(),
        body="Automation: Rule — Hi",
        state="sent",
        attempts=1,
        next_attempt_at=NOW,
        created_at=NOW,
        updated_at=NOW,
    )
    post_pending = AutomationPost(
        id=uuid7(),
        org_id=ORG_ID,
        run_id=run_done.id,
        action_index=1,
        conversation_id=uuid7(),
        author_id=uuid7(),
        client_key=uuid7(),
        body="Automation: Rule — Pending",
        state="pending",
        attempts=0,
        next_attempt_at=NOW,
        created_at=NOW,
        updated_at=NOW,
    )
    notice = InAppNotification(
        id=uuid7(),
        org_id=ORG_ID,
        kind=NotificationKind.AUTOMATION_NOTICE,
        subject_type="automation_run",
        subject_id=run_done.id,
        recipient_id=uuid7(),
        is_deleted=False,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )

    class _FakeDB:
        def scalars(self, stmt: Any) -> Any:
            sql = str(stmt)
            if "automation_posts" in sql:
                return [post_sent, post_pending]
            if "in_app_notifications" in sql:
                return [notice]
            return [run_done, run_pending]

    scope = LifecycleScope((), (), (), (), (), (), (auto,))
    rows, blockers, ids, notice_ids = load_automation_purge_dependencies(
        cast(Session, _FakeDB()),
        scope,
        [ev_done.id, ev_pending.id],
        {ev_done.id: ev_done, ev_pending.id: ev_pending},
        [REC_ID],
        LifecycleTargetType.MODULE,
        _fp,
    )

    assert [r.entity_type for r in rows] == [
        "automations",
        "automation_runs",
        "automation_runs",
        "automation_posts",
        "automation_posts",
        "in_app_notifications",
    ]
    assert [(b.code, b.entity_type, b.entity_id) for b in blockers] == [
        (LifecycleBlockerCode.PURGE_TRIGGER_DEPENDENCY, "automation_runs", run_pending.id),
        (LifecycleBlockerCode.PURGE_TRIGGER_DEPENDENCY, "automation_posts", post_pending.id),
    ]
    assert ids == {
        "automation_runs": (run_done.id, run_pending.id),
        "automation_posts": (post_sent.id, post_pending.id),
    }
    assert notice_ids == (notice.id,)
