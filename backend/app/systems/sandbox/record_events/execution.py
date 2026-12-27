"""Lease claims and terminal retry handling for record events."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import and_, exists, or_, select
from sqlalchemy.orm import Session, aliased
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.systems.manage.audit.context import AUDIT_CONTEXT_KEY, AuditContext
from app.systems.sandbox.record_events.models import (
    RecordEvent,
    RecordEventState,
)

MAX_ATTEMPTS = 5
MAX_CLAIM_BATCH = 20
LEASE_SECONDS = 120


@dataclass(frozen=True, slots=True)
class ClaimedRecordEvent:
    id: UUID
    lease_token: UUID
    # When the record change queued the event; the worker reports how long events wait.
    queued_at: datetime | None = None
    event_kind: str = ""


def claim_due_events(db: Session, *, limit: int = MAX_CLAIM_BATCH) -> list[ClaimedRecordEvent]:
    """Claim a bounded batch without waiting on another worker's row locks.

    One record's events run one at a time, in creation order: an event waits while an
    earlier event of its record is pending or running. Every writer that queues a
    record's event holds that record FOR UPDATE, so a record's event ids (UUIDv7) are
    created in commit order, and succeeded or failed never turns back into pending.
    A concurrent claimer therefore sees the earlier event as pending or running (and
    skips the later one) or as finished; no claimer can take two events of one record
    at once. Schedule events have no record and keep the plain due order.
    """

    if not 1 <= limit <= MAX_CLAIM_BATCH:
        raise ValueError("Record event claim limit is out of range")
    db.info[AUDIT_CONTEXT_KEY] = AuditContext(
        request_id=uuid7(),
        request_method="EVENT",
        request_path="/internal/sandbox/claims",
    )
    now = utc_now()
    earlier = aliased(RecordEvent)
    rows = list(
        db.scalars(
            select(RecordEvent)
            .where(
                RecordEvent.is_deleted.is_(False),
                or_(
                    RecordEvent.record_id.is_(None),
                    ~exists().where(
                        earlier.record_id == RecordEvent.record_id,
                        earlier.id < RecordEvent.id,
                        earlier.is_deleted.is_(False),
                        earlier.state.in_((RecordEventState.PENDING, RecordEventState.RUNNING)),
                    ),
                ),
                or_(
                    and_(
                        RecordEvent.state == RecordEventState.PENDING,
                        RecordEvent.next_attempt_at <= now,
                    ),
                    and_(
                        RecordEvent.state == RecordEventState.RUNNING,
                        RecordEvent.lease_expires_at <= now,
                    ),
                ),
            )
            .order_by(RecordEvent.next_attempt_at, RecordEvent.id)
            .limit(limit)
            .with_for_update(skip_locked=True)
        )
    )
    claims: list[ClaimedRecordEvent] = []
    for event in rows:
        if event.attempt_count >= MAX_ATTEMPTS:
            _terminalize(db, event)
            continue
        token = uuid7()
        event.state = RecordEventState.RUNNING
        event.attempt_count += 1
        event.lease_token = token
        event.lease_expires_at = now + timedelta(seconds=LEASE_SECONDS)
        claims.append(
            ClaimedRecordEvent(event.id, token, event.created_at, event.event_kind)
        )
    return claims


def locked_claim(
    db: Session, claim: ClaimedRecordEvent, *, require_unexpired: bool = True
) -> RecordEvent | None:
    clauses = [
        RecordEvent.id == claim.id,
        RecordEvent.state == RecordEventState.RUNNING,
        RecordEvent.lease_token == claim.lease_token,
    ]
    if require_unexpired:
        clauses.append(RecordEvent.lease_expires_at > utc_now())
    return db.scalar(select(RecordEvent).where(*clauses).with_for_update())


def mark_claim_failed(db: Session, claim: ClaimedRecordEvent) -> bool:
    """Count one failed lease; exactly the fifth failure is terminal."""

    event = locked_claim(db, claim, require_unexpired=False)
    if event is None:
        return False
    if event.attempt_count >= MAX_ATTEMPTS:
        _terminalize(db, event)
        return True
    event.state = RecordEventState.PENDING
    event.next_attempt_at = utc_now() + timedelta(seconds=2**event.attempt_count)
    event.lease_token = None
    event.lease_expires_at = None
    return False


def release_claim(db: Session, claim: ClaimedRecordEvent) -> bool:
    """Return an unprocessed lease to the queue without spending an attempt."""

    event = locked_claim(db, claim, require_unexpired=False)
    if event is None:
        return False
    event.attempt_count = max(0, event.attempt_count - 1)
    event.state = RecordEventState.PENDING
    event.next_attempt_at = utc_now()
    event.lease_token = None
    event.lease_expires_at = None
    return True


def release_schedule_continuation(event: RecordEvent) -> None:
    """Requeue a successful schedule chunk without spending a retry allowance."""

    event.attempt_count -= 1
    event.state = RecordEventState.PENDING
    event.next_attempt_at = utc_now()
    event.lease_token = None
    event.lease_expires_at = None


def _terminalize(db: Session, event: RecordEvent) -> None:
    from app.systems.sandbox.automations.engine import terminalize_automations

    terminalize_automations(db, event)
    event.state = RecordEventState.FAILED
    event.lease_token = None
    event.lease_expires_at = None


def finish_event(db: Session, event: RecordEvent) -> None:
    """End a claimed event as succeeded.

    Only this run reads the copies. A failed attempt rolls back and keeps them for its retry.
    """

    event.state = RecordEventState.SUCCEEDED
    event.lease_token = None
    event.lease_expires_at = None
    event.values = {}
    event.previous_values = {}
    db.flush()
