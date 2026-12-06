"""Post-commit Comms delivery worker for AX-CM automation_posts outbox (spec 4.4, AC-E6)."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import Engine, select
from sqlalchemy.exc import SQLAlchemyError
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.database.organization_scope import scope_session
from app.core.database.session import AuditSession
from app.systems.access.users.models import User
from app.systems.comms.conversations.models import CommsConversation
from app.systems.comms.messages.admission import authorize_send
from app.systems.comms.messages.models import CommsMessage
from app.systems.comms.messages.schemas import SendRequest
from app.systems.comms.messages.service import (
    InvalidSend,
    SendConflict,
    SendMessageCommand,
    SendRateLimited,
    send_message,
)
from app.systems.comms.realtime.publication import request_events, take_committed_events
from app.systems.manage.audit.context import AUDIT_CONTEXT_KEY, AuditContext
from app.systems.sandbox.automations.models import AutomationPost

Publish = Callable[[list[dict[str, Any]]], None]
MAX_POST_ATTEMPTS = 5
_CLAIM_LEASE = timedelta(minutes=2)


class _PostAlreadyHandled(RuntimeError):
    pass


class _PostRefused(RuntimeError):
    pass


def _session(engine: Engine, org: UUID, author: UUID | None = None) -> AuditSession:
    db = AuditSession(engine)
    scope_session(db, org)
    db.info[AUDIT_CONTEXT_KEY] = AuditContext(
        performed_by=author,
        request_id=uuid7(),
        request_method="AUTOMATION",
        request_path="/internal/automations/posts",
    )
    return db


def _claim_due_post_ids(
    engine: Engine, org: UUID, *, limit: int, now: datetime
) -> list[UUID]:
    with _session(engine, org) as db:
        rows = list(
            db.scalars(
                select(AutomationPost)
                .where(
                    AutomationPost.org_id == org,
                    AutomationPost.state == "pending",
                    AutomationPost.next_attempt_at <= now,
                )
                .order_by(AutomationPost.next_attempt_at, AutomationPost.id)
                .limit(limit)
                .with_for_update(skip_locked=True)
            ).all()
        )
        for row in rows:
            row.next_attempt_at = now + _CLAIM_LEASE
        db.commit()
        return [row.id for row in rows]


def _mark_retryable_failure(
    engine: Engine, org: UUID, post_id: UUID, *, now: datetime, reason: str
) -> None:
    with _session(engine, org) as db:
        post = db.scalar(
            select(AutomationPost)
            .where(
                AutomationPost.org_id == org,
                AutomationPost.id == post_id,
                AutomationPost.state == "pending",
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if post is None:
            return
        post.attempts += 1
        if post.attempts >= MAX_POST_ATTEMPTS:
            post.state = "failed"
            post.failure = reason[:500]
        else:
            post.next_attempt_at = now + timedelta(seconds=2**post.attempts)
        db.commit()


def _mark_refusal_failure(engine: Engine, org: UUID, post_id: UUID) -> None:
    with _session(engine, org) as db:
        post = db.scalar(
            select(AutomationPost)
            .where(
                AutomationPost.org_id == org,
                AutomationPost.id == post_id,
                AutomationPost.state == "pending",
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if post is None:
            return
        author = db.get(User, post.author_id)
        conv = db.get(CommsConversation, post.conversation_id)
        person = (author.display_name or author.username) if author is not None else "Poster"
        channel = conv.name if conv is not None and conv.name else "channel"
        post.state = "failed"
        post.failure = f"Post failed: {person} cannot post in #{channel}"[:500]
        db.commit()


def _deliver_one_post(
    engine: Engine,
    org: UUID,
    post_id: UUID,
    *,
    publish: Publish,
    now: datetime | None = None,
) -> UUID | None:
    current = now or utc_now()
    context_token = request_events.set(None)
    try:
        with _session(engine, org) as db:
            post = db.get(AutomationPost, post_id, populate_existing=True)
            if post is None or post.org_id != org or post.state != "pending":
                return None
            author_id = post.author_id
            conv_id = post.conversation_id
            client_key = post.client_key
            body = post.body
            db.info[AUDIT_CONTEXT_KEY].performed_by = author_id
            author = db.get(User, author_id, populate_existing=True)
            if author is None:
                raise _PostRefused("Author unavailable")

            def authorize(_replay: bool) -> None:
                locked = db.scalar(
                    select(AutomationPost)
                    .where(
                        AutomationPost.org_id == org,
                        AutomationPost.id == post_id,
                        AutomationPost.state == "pending",
                    )
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
                if locked is None:
                    raise _PostAlreadyHandled()
                conv = db.get(CommsConversation, locked.conversation_id)
                if (
                    conv is None
                    or conv.is_deleted
                    or conv.deleted_at is not None
                    or conv.archived_at is not None
                    or conv.kind != "channel"
                    or conv.scope != "department"
                ):
                    raise InvalidSend("Channel unavailable")
                authorize_send(
                    db,
                    author,
                    locked.conversation_id,
                    SendRequest(client_key=locked.client_key, body=locked.body),
                )

            def finalize(message: CommsMessage) -> None:
                locked = db.scalar(
                    select(AutomationPost)
                    .where(
                        AutomationPost.org_id == org,
                        AutomationPost.id == post_id,
                    )
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
                if locked is None:
                    raise _PostAlreadyHandled()
                locked.state = "sent"
                locked.message_id = message.id
                locked.failure = None

            result = send_message(
                db,
                org_id=org,
                author_id=author_id,
                conversation_id=conv_id,
                command=SendMessageCommand(client_key=client_key, body=body),
                authorize=authorize,
                finalize=finalize,
            )
            events = take_committed_events(db)
            message_id = result.message.id
        publish(events)
        return message_id
    except _PostAlreadyHandled:
        return None
    except HTTPException as error:
        if error.status_code == 429:
            _mark_retryable_failure(
                engine, org, post_id, now=current, reason="Post failed: rate limited"
            )
            return None
        _mark_refusal_failure(engine, org, post_id)
        return None
    except (InvalidSend, SendConflict, _PostRefused) as error:
        if isinstance(error, SendRateLimited):
            _mark_retryable_failure(
                engine, org, post_id, now=current, reason="Post failed: rate limited"
            )
            return None
        _mark_refusal_failure(engine, org, post_id)
        return None
    except SQLAlchemyError:
        _mark_retryable_failure(
            engine, org, post_id, now=current, reason="Post failed after 5 attempts"
        )
        return None
    finally:
        request_events.reset(context_token)


def deliver_automation_posts(
    engine: Engine,
    org: UUID,
    *,
    publish: Publish,
    limit: int = 20,
    now: datetime | None = None,
) -> None:
    """Deliver pending ``automation_posts`` rows in the bound organization."""

    current = now or utc_now()
    for post_id in _claim_due_post_ids(engine, org, limit=limit, now=current):
        _deliver_one_post(engine, org, post_id, publish=publish, now=current)
