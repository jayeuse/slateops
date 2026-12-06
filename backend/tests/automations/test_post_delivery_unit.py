"""Unit tests for AX-CM post planning, apply, outbox delivery, retries, and worker lane."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import Mock
from uuid import UUID, uuid5

import pytest
from fastapi import HTTPException
from sqlalchemy import Engine
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.observability import failure_cause
from app.systems.comms.conversations.models import CommsConversation
from app.systems.comms.jobs import worker as comms_worker
from app.systems.comms.messages.models import CommsMessage
from app.systems.comms.messages.service import (
    InvalidSend,
    SendMessageResult,
    SendRateLimited,
)
from app.systems.manage.audit.context import AUDIT_CONTEXT_KEY, AuditContext
from app.systems.sandbox.automations import apply as apply_mod
from app.systems.sandbox.automations import delivery as delivery_mod
from app.systems.sandbox.automations import plan as plan_mod
from app.systems.sandbox.automations.models import (
    AUTOMATION_POST_NS,
    Automation,
    AutomationPost,
)
from app.systems.sandbox.automations.schemas import POST_MESSAGE_MAX_LENGTH
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f8001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f8002")
OTHER_DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f8003")
PAYLIST_ID = UUID("018f0000-0000-7000-8000-0000000f8004")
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


def _channel(
    conv_id: UUID,
    name: str = "payroll",
    *,
    kind: str = "channel",
    scope: str = "department",
    department_id: UUID | None = DEPT_ID,
    deleted: bool = False,
    archived_at: datetime | None = None,
) -> CommsConversation:
    return CommsConversation(
        id=conv_id,
        org_id=ORG_ID,
        kind=kind,
        scope=scope,
        department_id=department_id,
        name=name,
        created_by=uuid7(),
        is_deleted=deleted,
        deleted_at=NOW if deleted else None,
        archived_at=archived_at,
    )


def _rule(
    actions: list[dict[str, Any]], *, name: str = "Post Rule", enabled_by: UUID | None = None
) -> Automation:
    return Automation(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=PAYLIST_ID,
        added_by_department_id=DEPT_ID,
        name=name,
        enabled=True,
        enabled_by=enabled_by,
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


def test_plan_and_apply_post_creates_outbox_with_deterministic_key_and_refuses_other_dept(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    channel_id = uuid7()
    other_channel_id = uuid7()
    poster_id = uuid7()
    run_id = uuid7()
    record = Record(id=uuid7(), org_id=ORG_ID, module_id=PAYLIST_ID, data={})

    dept_conv = _channel(channel_id, "payroll")
    other_conv = _channel(other_channel_id, "finance", department_id=OTHER_DEPT_ID)
    archived_conv = _channel(uuid7(), "old", archived_at=NOW)

    monkeypatch.setattr(plan_mod, "load_template_context", lambda *_a, **_kw: (None, {}))
    db = Mock(spec=Session)
    db.get.side_effect = lambda model, key: (
        {
            channel_id: dept_conv,
            other_channel_id: other_conv,
            archived_conv.id: archived_conv,
        }.get(key)
        if model is CommsConversation
        else None
    )

    rule = _rule(
        [{"kind": "post", "conversation_id": str(channel_id), "message": "Approved"}],
        name="Payroll Alert",
        enabled_by=poster_id,
    )
    planned = plan_mod.plan_actions(
        db, rule, record, {}, owner_department_id=DEPT_ID, own_calculated={}
    )
    assert planned.refusal is None
    assert planned.failure is None
    db.add.assert_not_called()
    assert planned.actions[0].outcome == "applied"
    assert planned.actions[0].detail["channel_name"] == "payroll"
    assert planned.actions[0].detail["summary"] == "Posted in #payroll"
    assert planned.actions[0].post is not None
    assert planned.actions[0].post.body == "Automation: Payroll Alert — Approved"

    # Moved/other-department channel -> refused (AC-E4).
    refused = plan_mod.plan_actions(
        db,
        _rule([{"kind": "post", "conversation_id": str(other_channel_id), "message": "Hi"}]),
        record,
        {},
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert refused.refusal is not None
    assert refused.refusal.code == "outside_department"

    # Archived channel -> failed.
    failed = plan_mod.plan_actions(
        db,
        _rule([{"kind": "post", "conversation_id": str(archived_conv.id), "message": "Hi"}]),
        record,
        {},
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert failed.failure is not None

    # Apply creates AutomationPost with deterministic client_key = uuid5(ns, f"{run_id}:{idx}").
    added: list[Any] = []
    db_apply = Mock(spec=Session)
    db_apply.add.side_effect = lambda obj: (setattr(obj, "id", uuid7()), added.append(obj))
    applied = apply_mod.apply_plan(
        db_apply,
        planned,
        rule=rule,
        record=record,
        source_module=_module(),
        source_fields=(),
        run_id=run_id,
    )
    posts = [item for item in added if isinstance(item, AutomationPost)]
    assert len(posts) == 1
    assert posts[0].state == "pending"
    assert posts[0].author_id == poster_id
    assert posts[0].client_key == uuid5(AUTOMATION_POST_NS, f"{run_id}:0")
    assert len(posts[0].body) <= POST_MESSAGE_MAX_LENGTH
    assert applied.applied_count == 1
    assert applied.summary[0]["detail"]["post_id"] == str(posts[0].id)


class _FakeDeliveryDB:
    def __init__(self, post: AutomationPost, user: Any, conv: CommsConversation | None) -> None:
        self.post = post
        self.user = user
        self.conv = conv
        self.info: dict[str, Any] = {
            AUDIT_CONTEXT_KEY: AuditContext(
                performed_by=None,
                request_id=uuid7(),
                request_method="AUTOMATION",
                request_path="/internal/automations/posts",
            )
        }
        self.committed = 0

    def __enter__(self) -> _FakeDeliveryDB:
        return self

    def __exit__(self, *_args: Any) -> None:
        return None

    def get(self, model: Any, ident: Any, **_kw: Any) -> Any:
        if model is AutomationPost and ident == self.post.id:
            return self.post
        if self.user is not None and ident == self.user.id:
            return self.user
        if self.conv is not None and model is CommsConversation and ident == self.conv.id:
            return self.conv
        return None

    def scalar(self, *_a: Any, **_kw: Any) -> Any:
        return self.post

    def scalars(self, *_a: Any, **_kw: Any) -> Any:
        return SimpleNamespace(all=lambda: [self.post])

    def commit(self) -> None:
        self.committed += 1


def test_delivery_marks_sent_handles_refusals_and_backs_off_retries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    author_id = uuid7()
    conv_id = uuid7()
    author = SimpleNamespace(id=author_id, display_name="Mara", username="mara")
    conv = _channel(conv_id, "payroll")

    def make_post() -> AutomationPost:
        return AutomationPost(
            id=uuid7(),
            org_id=ORG_ID,
            run_id=uuid7(),
            action_index=0,
            conversation_id=conv_id,
            author_id=author_id,
            client_key=uuid7(),
            body="Automation: Rule — Pay ready",
            state="pending",
            attempts=0,
            next_attempt_at=NOW,
        )

    # 1. Success path: send_message sends once, finalize sets sent & message_id, publish called.
    post = make_post()
    fake_db = _FakeDeliveryDB(post, author, conv)
    published: list[list[dict[str, Any]]] = []
    msg_id = uuid7()

    def fake_send(_db: Any, **kwargs: Any) -> SendMessageResult:
        kwargs["authorize"](False)
        msg = CommsMessage(
            id=msg_id,
            org_id=ORG_ID,
            conversation_id=conv_id,
            author_id=author_id,
            seq=1,
            client_key=post.client_key,
            body=post.body,
            send_fingerprint="fp",
        )
        kwargs["finalize"](msg)
        return SendMessageResult(message=msg, replayed=False)

    monkeypatch.setattr(delivery_mod, "_session", lambda *_a, **_kw: fake_db)
    monkeypatch.setattr(delivery_mod, "authorize_send", lambda *_a, **_kw: None)
    monkeypatch.setattr(delivery_mod, "send_message", fake_send)
    monkeypatch.setattr(delivery_mod, "take_committed_events", lambda _db: [{"type": "message"}])

    delivery_mod.deliver_automation_posts(
        Mock(), ORG_ID, publish=published.append, now=NOW
    )
    assert post.state == "sent"
    assert post.message_id == msg_id
    assert post.failure is None
    assert published == [[{"type": "message"}]]

    # Missing author triggers permanent refusal failure.
    no_author_post = make_post()
    no_author_db = _FakeDeliveryDB(no_author_post, None, conv)
    monkeypatch.setattr(delivery_mod, "_session", lambda *_a, **_kw: no_author_db)
    delivery_mod._deliver_one_post(
        Mock(), ORG_ID, no_author_post.id, publish=lambda _e: None, now=NOW
    )
    assert no_author_post.state == "failed"
    assert no_author_post.failure == "Post failed: Poster cannot post in #payroll"

    # Non-pending post is skipped cleanly.
    sent_db = _FakeDeliveryDB(post, author, conv)
    monkeypatch.setattr(delivery_mod, "_session", lambda *_a, **_kw: sent_db)
    assert (
        delivery_mod._deliver_one_post(Mock(), ORG_ID, post.id, publish=lambda _e: None, now=NOW)
        is None
    )

    # 2. Comms refusal -> failed with "Post failed: <person> cannot post in #<channel>".
    for exc in (HTTPException(403, "denied"), InvalidSend("Channel unavailable")):
        refused_post = make_post()
        refused_db = _FakeDeliveryDB(refused_post, author, conv)
        monkeypatch.setattr(
            delivery_mod, "_session", lambda *_a, db_obj=refused_db, **_kw: db_obj
        )
        monkeypatch.setattr(delivery_mod, "send_message", Mock(side_effect=exc))
        delivery_mod._deliver_one_post(
            Mock(), ORG_ID, refused_post.id, publish=lambda _e: None, now=NOW
        )
        assert refused_post.state == "failed"
        assert refused_post.failure == "Post failed: Mara cannot post in #payroll"

    # 3. Rate limit / DB error -> exponential backoff 2**attempts, failed after 5.
    retry_post = make_post()
    retry_db = _FakeDeliveryDB(retry_post, author, conv)
    monkeypatch.setattr(delivery_mod, "_session", lambda *_a, **_kw: retry_db)
    monkeypatch.setattr(delivery_mod, "send_message", Mock(side_effect=SendRateLimited(10)))
    for expected_attempt in range(1, 5):
        delivery_mod._deliver_one_post(
            Mock(), ORG_ID, retry_post.id, publish=lambda _e: None, now=NOW
        )
        assert retry_post.state == "pending"
        assert retry_post.attempts == expected_attempt
        assert retry_post.next_attempt_at == NOW + timedelta(seconds=2**expected_attempt)

    # 5th attempt -> permanently failed.
    monkeypatch.setattr(
        delivery_mod,
        "send_message",
        Mock(side_effect=OperationalError("stmt", {}, Exception("db down"))),
    )
    delivery_mod._deliver_one_post(
        Mock(), ORG_ID, retry_post.id, publish=lambda _e: None, now=NOW
    )
    assert retry_post.attempts == 5
    assert retry_post.state == "failed"
    assert retry_post.failure is not None

    # 429 HTTPException also takes retryable backoff path.
    rate_post = make_post()
    rate_db = _FakeDeliveryDB(rate_post, author, conv)
    monkeypatch.setattr(delivery_mod, "_session", lambda *_a, **_kw: rate_db)
    monkeypatch.setattr(delivery_mod, "send_message", Mock(side_effect=HTTPException(429, "slow")))
    delivery_mod._deliver_one_post(Mock(), ORG_ID, rate_post.id, publish=lambda _e: None, now=NOW)
    assert rate_post.state == "pending"
    assert rate_post.attempts == 1
    assert rate_post.next_attempt_at == NOW + timedelta(seconds=2)


def test_comms_worker_runs_automation_posts_lane_and_isolates_failures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ran: list[str] = []
    monkeypatch.setattr(comms_worker, "current_worker_organization", lambda: ORG_ID)
    monkeypatch.setattr(comms_worker, "execute_due_schedules", lambda *_a, **_kw: ran.append("s"))
    monkeypatch.setattr(
        comms_worker,
        "deliver_automation_posts",
        Mock(side_effect=RuntimeError("boom")),
    )
    monkeypatch.setattr(comms_worker, "execute_due_exports", lambda *_a, **_kw: ran.append("e"))
    monkeypatch.setattr(comms_worker, "run_retention_batch", lambda *_a, **_kw: None)
    monkeypatch.setattr(comms_worker, "execute_due_previews", lambda *_a, **_kw: ran.append("p"))

    with pytest.raises(ExceptionGroup) as raised:
        comms_worker.poll_comms(cast(Engine, object()), publish=lambda _: None, now=NOW)

    assert ran == ["s", "e", "p"]
    assert failure_cause(raised.value) == "automation_posts:RuntimeError"
