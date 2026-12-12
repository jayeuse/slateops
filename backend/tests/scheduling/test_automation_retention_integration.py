"""E-U7 (AC-E13): automation run/post retention and trigger event gating on PostgreSQL."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.systems.access.users.models import User
from app.systems.comms.conversations.models import CommsCategory, CommsConversation
from app.systems.sandbox.automations.models import Automation, AutomationPost, AutomationRun
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent, TriggerEventState
from app.systems.sandbox.records.models import Record
from tests.platform_scheduling.retention_support import NOW, sweep
from tests.rbac.support import add_department, add_module, add_user

pytestmark = pytest.mark.integration

DAY = timedelta(days=1)
SECOND = timedelta(seconds=1)


@dataclass(frozen=True)
class _RetentionWorld:
    db: Session
    actor: User
    module: Module
    record: Record
    automation: Automation
    channel: CommsConversation


@pytest.fixture
def retention_world(integration_db: Session) -> _RetentionWorld:
    actor = add_user(integration_db)
    dept = add_department(integration_db, f"Retention {uuid7().hex[-8:]}")
    module = add_module(integration_db, dept, f"Records {uuid7().hex[-8:]}")
    record = Record(org_id=module.org_id, module_id=module.id, data={})
    automation = Automation(
        org_id=module.org_id,
        module_id=module.id,
        added_by_department_id=module.department_id,
        name=f"Retention rule {uuid7().hex[:6]}",
        when_kind="record-created",
        match="all",
        conditions=[],
        actions=[{"kind": "board_card", "title": "Check"}],
        enabled=False,
        position=0,
    )
    category = CommsCategory(
        id=uuid7(),
        org_id=module.org_id,
        name="Retention Comms",
        position=0,
        department_id=module.department_id,
    )
    integration_db.add_all([record, automation, category])
    integration_db.flush()
    channel = CommsConversation(
        id=uuid7(),
        org_id=module.org_id,
        kind="channel",
        scope="department",
        category_id=category.id,
        department_id=module.department_id,
        name="retention-channel",
        topic="",
        position=0,
        created_by=actor.id,
    )
    integration_db.add(channel)
    integration_db.flush()
    return _RetentionWorld(integration_db, actor, module, record, automation, channel)


def _event(
    world: _RetentionWorld, state: TriggerEventState, age: timedelta
) -> RecordTriggerEvent:
    ev = RecordTriggerEvent(
        org_id=world.module.org_id,
        record_id=world.record.id,
        module_id=world.module.id,
        event_kind="record-created",
        state=state,
        next_attempt_at=NOW - age,
    )
    world.db.add(ev)
    world.db.flush()
    return ev


def _run(world: _RetentionWorld, event_id: UUID, age: timedelta) -> AutomationRun:
    run = AutomationRun(
        org_id=world.module.org_id,
        event_id=event_id,
        automation_id=world.automation.id,
        record_id=world.record.id,
        state="succeeded",
        summary=[],
        created_at=NOW - age,
    )
    world.db.add(run)
    world.db.flush()
    return run


def _post(world: _RetentionWorld, run_id: UUID, *, state: str) -> AutomationPost:
    post = AutomationPost(
        org_id=world.module.org_id,
        run_id=run_id,
        action_index=0,
        conversation_id=world.channel.id,
        author_id=world.actor.id,
        client_key=uuid7(),
        body="Automation: Retention — update",
        state=state,
        attempts=1 if state != "pending" else 0,
        next_attempt_at=utc_now(),
    )
    world.db.add(post)
    world.db.flush()
    return post


def _ids(db: Session, model: Any, ids: list[UUID]) -> set[UUID]:
    return set(db.scalars(select(model.id).where(model.id.in_(ids))))


def test_trim_automation_runs_respects_90_day_age_pending_posts_and_event_refs(
    retention_world: _RetentionWorld,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-E13: old runs with sent/no posts delete (cascading posts); pending posts & refs hold."""

    w = retention_world
    db = w.db

    # 1) Old run (>90d) with sent post on an old event -> run, post, and event all deleted.
    ev_old_sent_id = _event(w, TriggerEventState.SUCCEEDED, 91 * DAY).id
    run_old_sent_id = _run(w, ev_old_sent_id, 90 * DAY + SECOND).id
    post_sent_id = _post(w, run_old_sent_id, state="sent").id

    # 2) Old run (>90d) with pending post on an old event -> run, post, AND event are kept.
    ev_old_pending_id = _event(w, TriggerEventState.SUCCEEDED, 91 * DAY).id
    run_old_pending_id = _run(w, ev_old_pending_id, 90 * DAY + SECOND).id
    post_pending_id = _post(w, run_old_pending_id, state="pending").id

    # 3) Run <=90d (89d) on a >30d succeeded event -> run kept, and event kept while run exists.
    ev_young_run_id = _event(w, TriggerEventState.SUCCEEDED, 40 * DAY).id
    run_young_id = _run(w, ev_young_run_id, 89 * DAY).id

    # 4) Old event (>30d) with a run that has NO posts and is >90d -> run and event deleted.
    ev_old_no_post_id = _event(w, TriggerEventState.SUCCEEDED, 95 * DAY).id
    run_old_no_post_id = _run(w, ev_old_no_post_id, 95 * DAY).id

    sweep(db, monkeypatch)

    assert _ids(
        db,
        AutomationRun,
        [run_old_sent_id, run_old_pending_id, run_young_id, run_old_no_post_id],
    ) == {run_old_pending_id, run_young_id}

    assert _ids(db, AutomationPost, [post_sent_id, post_pending_id]) == {post_pending_id}

    assert _ids(
        db,
        RecordTriggerEvent,
        [ev_old_sent_id, ev_old_pending_id, ev_young_run_id, ev_old_no_post_id],
    ) == {ev_old_pending_id, ev_young_run_id}

    # Once the pending post becomes sent, the next sweep deletes the run, post, and event.
    pending_row = db.get(AutomationPost, post_pending_id)
    assert pending_row is not None
    pending_row.state = "sent"
    db.flush()

    sweep(db, monkeypatch)

    assert _ids(db, AutomationRun, [run_old_pending_id, run_young_id]) == {run_young_id}
    assert _ids(db, AutomationPost, [post_pending_id]) == set()
    assert _ids(db, RecordTriggerEvent, [ev_old_pending_id, ev_young_run_id]) == {ev_young_run_id}
