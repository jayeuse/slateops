"""The claim, lease and retry rules that every kind of scheduled work shares.

The caller owns the transaction, and the locks that must come before the work row.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.platform.scheduling.models import ScheduledWork, WorkKind, WorkState

MAX_CLAIM_BATCH = 20
MAX_ATTEMPTS = 5
LEASE_DURATION = timedelta(minutes=2)
EXHAUSTED = "attempts_exhausted"


@dataclass(frozen=True, slots=True)
class WorkClaim:
    id: UUID
    lease_token: UUID


def close_work(
    work: ScheduledWork, state: WorkState, *, now: datetime, failure_code: str | None = None
) -> None:
    """End the work in a final state and release its lease."""

    work.state = state
    work.finished_at = now
    work.failure_code = failure_code
    work.lease_token = None
    work.lease_expires_at = None


def start_attempt(
    work: ScheduledWork, *, now: datetime, exhausted_code: str = EXHAUSTED
) -> WorkClaim | None:
    """Lease locked, due work for one attempt, or fail it when no attempt is left."""

    if work.attempt_count >= MAX_ATTEMPTS:
        close_work(work, WorkState.FAILED, now=now, failure_code=exhausted_code)
        return None
    work.state = WorkState.RUNNING
    work.last_attempt_started_at = now
    work.attempt_count += 1
    work.lease_token = uuid7()
    work.lease_expires_at = now + LEASE_DURATION
    return WorkClaim(work.id, work.lease_token)


def claim_due_kind(
    db: Session,
    kind: WorkKind,
    *,
    now: datetime,
    limit: int,
    on_exhausted: Callable[[ScheduledWork], None] | None = None,
) -> list[WorkClaim]:
    """Lock due rows of one kind without waiting; expired leases become eligible again."""

    rows = list(
        db.scalars(
            select(ScheduledWork)
            .where(
                ScheduledWork.kind == kind,
                or_(
                    and_(
                        ScheduledWork.state == WorkState.PENDING,
                        ScheduledWork.next_attempt_at <= now,
                    ),
                    and_(
                        ScheduledWork.state == WorkState.RUNNING,
                        ScheduledWork.lease_expires_at <= now,
                    ),
                ),
            )
            .order_by(ScheduledWork.next_attempt_at, ScheduledWork.id)
            .limit(limit)
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        )
    )
    claims: list[WorkClaim] = []
    for work in rows:
        claim = start_attempt(work, now=now)
        if claim is not None:
            claims.append(claim)
        elif on_exhausted is not None:
            on_exhausted(work)
    return claims


def locked_claim(
    db: Session, claim: WorkClaim, kind: WorkKind, *, now: datetime
) -> ScheduledWork | None:
    """Lock the work only while this claim still holds its lease."""

    return db.scalar(
        select(ScheduledWork)
        .where(
            ScheduledWork.id == claim.id,
            ScheduledWork.kind == kind,
            ScheduledWork.state == WorkState.RUNNING,
            ScheduledWork.lease_token == claim.lease_token,
            ScheduledWork.lease_expires_at > now,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def fail_work_claim(
    db: Session, claim: WorkClaim, kind: WorkKind, *, now: datetime, retry_code: str
) -> ScheduledWork | None:
    """Release a failed lease with bounded backoff, or end the work after its last attempt.

    Returns the work, or None when this claim no longer holds the lease.
    """

    work = locked_claim(db, claim, kind, now=now)
    if work is None:
        return None
    if work.attempt_count >= MAX_ATTEMPTS:
        close_work(work, WorkState.FAILED, now=now, failure_code=EXHAUSTED)
        return work
    work.state = WorkState.PENDING
    work.next_attempt_at = now + timedelta(seconds=min(2**work.attempt_count, 300))
    work.failure_code = retry_code
    work.lease_token = None
    work.lease_expires_at = None
    return work
