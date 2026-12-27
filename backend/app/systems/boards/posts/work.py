"""Board-owned coordination of post source changes with durable work."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.systems.boards.posts.models import BoardPost
from app.systems.platform.scheduling.claims import close_work
from app.systems.platform.scheduling.models import (
    InAppNotification,
    ScheduledWork,
    WorkKind,
    WorkState,
)


def cancel_post_work(db: Session, item: BoardPost) -> None:
    """Invalidate outstanding work after the caller locked Board then post."""

    current = utc_now()
    outstanding = db.scalars(
        select(ScheduledWork)
        .where(
            ScheduledWork.kind == WorkKind.POST_PUBLISH,
            ScheduledWork.post_id == item.id,
            ScheduledWork.state.in_((WorkState.PENDING, WorkState.RUNNING)),
        )
        .order_by(ScheduledWork.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    for work in outstanding:
        close_work(work, WorkState.CANCELED, now=current, failure_code="schedule_changed")


def delete_post_work(db: Session, item: BoardPost) -> None:
    """Delete all dependent references before the caller deletes immutable revisions."""

    rows = list(
        db.scalars(
            select(ScheduledWork)
            .where(
                ScheduledWork.kind == WorkKind.POST_PUBLISH,
                ScheduledWork.post_id == item.id,
            )
            .order_by(ScheduledWork.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    )
    if not rows:
        return
    notifications = db.scalars(
        select(InAppNotification)
        .where(InAppNotification.work_id.in_([work.id for work in rows]))
        .order_by(InAppNotification.id)
        .with_for_update()
    )
    for notification in notifications:
        db.delete(notification)
    db.flush()
    for work in rows:
        db.delete(work)
    db.flush()
