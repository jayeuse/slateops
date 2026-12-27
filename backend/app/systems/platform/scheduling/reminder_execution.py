"""Event reminder delivery: each due occurrence notifies every current Board reader once."""

import logging
from datetime import datetime
from uuid import UUID

from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.database.session import AuditSession, worker_audit_session
from app.systems.boards.access import board_reader_ids
from app.systems.boards.items.event_models import BoardEvent
from app.systems.boards.items.reminder_models import BoardEventReminder
from app.systems.boards.items.reminder_service import (
    REMINDER_DELIVERY_GRACE,
    occurrence_at,
    reminder_due_at,
)
from app.systems.boards.models import Board, BoardStatus
from app.systems.platform.scheduling.claims import (
    MAX_CLAIM_BATCH,
    WorkClaim,
    claim_due_kind,
    close_work,
    fail_work_claim,
    locked_claim,
)
from app.systems.platform.scheduling.materializer import materialize_event_reminders
from app.systems.platform.scheduling.models import (
    InAppNotification,
    NotificationKind,
    ScheduledWork,
    WorkKind,
    WorkState,
)
from app.systems.platform.scheduling.service import _utc_instant

logger = logging.getLogger(__name__)


def _current(now: datetime | None) -> datetime:
    return _utc_instant(now or utc_now())


def _session(engine: Engine) -> AuditSession:
    return worker_audit_session(engine, method="SCHEDULE", path="/internal/boards/event-reminders")


def claim_due_reminder_work(
    db: Session, *, now: datetime | None = None, limit: int = MAX_CLAIM_BATCH
) -> list[WorkClaim]:
    """Claim only due reminder rows; expired leases may be recovered."""

    if not 1 <= limit <= MAX_CLAIM_BATCH:
        raise ValueError("Reminder claim limit is out of range")
    current = _current(now)
    return claim_due_kind(db, WorkKind.EVENT_REMINDER, now=current, limit=limit)


def finalize_reminder_claim(
    db: Session, claim: WorkClaim, *, now: datetime | None = None
) -> list[UUID]:
    """Stage one notification for each current reader, only while the occurrence still exists.

    Returns the IDs of the new notifications; the caller owns commit or rollback.
    """

    source = db.execute(
        select(ScheduledWork.reminder_id, ScheduledWork.occurrence_start_at).where(
            ScheduledWork.id == claim.id,
            ScheduledWork.kind == WorkKind.EVENT_REMINDER,
        )
    ).one_or_none()
    if source is None or source.reminder_id is None or source.occurrence_start_at is None:
        return []
    parents = db.execute(
        select(BoardEventReminder.board_id, BoardEventReminder.event_id).where(
            BoardEventReminder.id == source.reminder_id
        )
    ).one_or_none()
    if parents is None:
        return []
    # Board writers lock the Board before the event and the reminder.
    board = db.scalar(
        select(Board)
        .where(Board.id == parents.board_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    event = db.scalar(
        select(BoardEvent)
        .where(BoardEvent.id == parents.event_id, BoardEvent.board_id == parents.board_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    reminder = db.scalar(
        select(BoardEventReminder)
        .where(BoardEventReminder.id == source.reminder_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    current = _current(now)
    work = locked_claim(db, claim, WorkKind.EVENT_REMINDER, now=current)
    if work is None or work.reminder_id != source.reminder_id:
        return []
    current = _current(now)
    if work.lease_expires_at is None or work.lease_expires_at <= current:
        return []
    if work.scheduled_for < current - REMINDER_DELIVERY_GRACE:
        close_work(work, WorkState.CANCELED, now=current, failure_code="reminder_expired")
        return []
    start = source.occurrence_start_at
    if (
        board is None
        or board.status != BoardStatus.ACTIVE
        or board.is_deleted
        or board.deleted_at is not None
        or event is None
        or event.is_deleted
        or event.deleted_at is not None
        or event.archived
        or not event.in_calendar
        or reminder is None
        or reminder.is_deleted
        or reminder.event_id != event.id
        or occurrence_at(event, start) is None
        or reminder_due_at(start, reminder.timing) != work.scheduled_for
        or work.scheduled_for > current
    ):
        close_work(work, WorkState.CANCELED, now=current, failure_code="source_unavailable")
        return []
    delivered = set(
        db.scalars(
            select(InAppNotification.recipient_id).where(InAppNotification.work_id == work.id)
        )
    )
    notices = [
        InAppNotification(
            org_id=event.org_id,
            work_id=work.id,
            recipient_id=recipient_id,
            kind=NotificationKind.EVENT_REMINDER,
            subject_type="board_event",
            subject_id=event.id,
        )
        for recipient_id in sorted(board_reader_ids(db, board))
        if recipient_id not in delivered
    ]
    db.add_all(notices)
    db.flush()
    close_work(work, WorkState.SUCCEEDED, now=current)
    return [notice.id for notice in notices]


def fail_reminder_work(db: Session, claim: WorkClaim, *, now: datetime | None = None) -> bool:
    work = fail_work_claim(
        db, claim, WorkKind.EVENT_REMINDER, now=_current(now), retry_code="delivery_failed"
    )
    return work is not None


def execute_reminder_claim(
    engine: Engine, claim: WorkClaim, *, now: datetime | None = None
) -> list[UUID]:
    try:
        with _session(engine) as db:
            notice_ids = finalize_reminder_claim(db, claim, now=now)
            db.commit()
            return notice_ids
    except Exception:
        logger.warning("Event reminder delivery failed; applying bounded retry")
        with _session(engine) as db:
            if fail_reminder_work(db, claim, now=now):
                db.commit()
        return []


def execute_due_reminders(
    engine: Engine, *, now: datetime | None = None, limit: int = MAX_CLAIM_BATCH
) -> list[UUID]:
    current = _current(now)
    with _session(engine) as db:
        materialize_event_reminders(db, now=current)
        db.commit()
    with _session(engine) as db:
        claims = claim_due_reminder_work(db, now=current, limit=limit)
        db.commit()
    delivered: list[UUID] = []
    for claim in claims:
        delivered.extend(execute_reminder_claim(engine, claim, now=now))
    return delivered
