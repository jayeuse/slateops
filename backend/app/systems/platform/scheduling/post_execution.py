"""Bounded scheduled Board post publication without recipient fanout."""

import logging
from datetime import datetime
from uuid import UUID

from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.database.session import AuditSession, worker_audit_session
from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.membership import current_membership
from app.systems.access.users.models import User, UserRole, UserStatus
from app.systems.boards.access import has_level
from app.systems.boards.models import Board, BoardStatus
from app.systems.boards.posts.models import BoardPost, BoardPostRevision
from app.systems.boards.posts.service import manager, publish_locked
from app.systems.platform.scheduling.claims import (
    MAX_CLAIM_BATCH,
    WorkClaim,
    claim_due_kind,
    close_work,
    fail_work_claim,
    locked_claim,
)
from app.systems.platform.scheduling.models import ScheduledWork, WorkKind, WorkState
from app.systems.platform.scheduling.service import _utc_instant

logger = logging.getLogger(__name__)


def _current(now: datetime | None) -> datetime:
    return _utc_instant(now or utc_now())


def _session(engine: Engine) -> AuditSession:
    return worker_audit_session(engine, method="SCHEDULE", path="/internal/boards/post-scheduler")


def claim_due_post_work(
    db: Session, *, now: datetime | None = None, limit: int = MAX_CLAIM_BATCH
) -> list[WorkClaim]:
    """Claim only due post work, including expired leases, without waiting."""

    if not 1 <= limit <= MAX_CLAIM_BATCH:
        raise ValueError("Post claim limit is out of range")
    current = _current(now)
    return claim_due_kind(db, WorkKind.POST_PUBLISH, now=current, limit=limit)


def _current_actor(db: Session, actor_id: UUID) -> User | None:
    actor = db.scalar(
        select(User)
        .where(User.id == actor_id)
        .with_for_update(of=User)
        .execution_options(populate_existing=True)
    )
    if (
        actor is None
        or actor.is_deleted
        or actor.deleted_at is not None
        or actor.status != UserStatus.ACTIVE.value
    ):
        return None
    # A scheduled post publishes only while its author may still change content.
    membership = current_membership(db, actor)
    if membership is None or membership.role == UserRole.GUEST.value:
        return None
    return actor


def finalize_post_claim(
    db: Session, claim: WorkClaim, *, now: datetime | None = None
) -> UUID | None:
    """Stage one publication and result together; caller owns commit or rollback."""

    current = _current(now)
    source = db.execute(
        select(ScheduledWork.post_id, ScheduledWork.scheduling_actor_id).where(
            ScheduledWork.id == claim.id,
            ScheduledWork.kind == WorkKind.POST_PUBLISH,
        )
    ).one_or_none()
    if source is None or source.post_id is None or source.scheduling_actor_id is None:
        return None
    board_id = db.scalar(
        select(BoardPost.board_id).where(BoardPost.id == source.post_id)
    )
    if board_id is None:
        return None
    # Board mutations lock this parent before post children and work rows.
    board = db.scalar(
        select(Board)
        .where(Board.id == board_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    item = db.scalar(
        select(BoardPost)
        .where(BoardPost.id == source.post_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    actor = _current_actor(db, source.scheduling_actor_id)
    board_access = (
        board is not None and actor is not None and has_level(db, actor, board, AccessLevel.WRITE)
    )
    publication_access = (
        board is not None
        and item is not None
        and actor is not None
        and (item.author_id == actor.id or manager(db, board, actor))
    )
    work = locked_claim(db, claim, WorkKind.POST_PUBLISH, now=current)
    if work is None or work.post_id != source.post_id:
        return None
    if (
        board is None
        or board.is_deleted
        or board.deleted_at is not None
        or board.status != BoardStatus.ACTIVE
        or item is None
        or item.board_id != board.id
        or item.is_deleted
        or item.deleted_at is not None
        or item.status != "scheduled"
        or item.revision != work.source_revision
        or item.publish_at != work.scheduled_for
        or work.scheduled_for > current
        or (item.expires_at is not None and item.expires_at <= current)
        or not board_access
        or not publication_access
        or actor is None
        or actor.id != work.scheduling_actor_id
    ):
        close_work(work, WorkState.CANCELED, now=current, failure_code="source_unavailable")
        return None
    # A prior publication with this key cannot be the output of a still-running
    # work row: successful publication and work completion commit atomically.
    if (
        db.scalar(
            select(BoardPostRevision.id).where(
                BoardPostRevision.post_id == item.id,
                BoardPostRevision.publication_key == work.id,
            )
        )
        is not None
    ):
        close_work(work, WorkState.CANCELED, now=current, failure_code="publication_key_conflict")
        return None
    revision = publish_locked(
        db,
        board,
        item,
        actor,
        publication_key=work.id,
        published_at=current,
        board_revision=board.revision,
        post_revision=work.source_revision,
        scheduled_work=work,
    )
    db.flush()
    close_work(work, WorkState.SUCCEEDED, now=current)
    work.publication_result_id = revision.id
    return revision.id


def fail_post_work(db: Session, claim: WorkClaim, *, now: datetime | None = None) -> bool:
    """Release only a current post lease with bounded retry/backoff."""

    work = fail_work_claim(
        db, claim, WorkKind.POST_PUBLISH, now=_current(now), retry_code="publication_failed"
    )
    return work is not None


def execute_post_claim(
    engine: Engine, claim: WorkClaim, *, now: datetime | None = None
) -> UUID | None:
    """Commit one lease's publication or schedule a retry after rollback."""

    try:
        with _session(engine) as db:
            result_id = finalize_post_claim(db, claim, now=now)
            db.commit()
            return result_id
    except Exception:
        logger.warning("Scheduled post attempt failed; applying bounded retry")
        with _session(engine) as db:
            if fail_post_work(db, claim, now=now):
                db.commit()
        return None


def execute_due_post_publications(
    engine: Engine, *, now: datetime | None = None, limit: int = MAX_CLAIM_BATCH
) -> list[UUID]:
    """Claim and execute one bounded post-only batch."""

    current = _current(now)
    with _session(engine) as db:
        claims = claim_due_post_work(db, now=current, limit=limit)
        db.commit()
    completed: list[UUID] = []
    for claim in claims:
        result_id = execute_post_claim(engine, claim, now=now)
        if result_id is not None:
            completed.append(result_id)
    return completed
