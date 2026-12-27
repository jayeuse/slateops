"""Pin or unpin a post without unpublishing it."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.common.dependencies import get_current_user
from app.common.dependencies.headers import private_no_store
from app.core.database import get_db
from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User
from app.systems.boards.posts.listing import display_join
from app.systems.boards.posts.models import BoardPost, BoardPostRevision
from app.systems.boards.posts.schemas import PostMutationResponse, PostPin
from app.systems.boards.posts.service import (
    check_board,
    check_post,
    commit,
    conflict,
    mutation,
    not_found,
)
from app.systems.boards.router import _board_with_access
from app.systems.platform.scheduling.models import ScheduledWork, WorkKind, WorkState

router = APIRouter(prefix="/boards", tags=["boards"], dependencies=[Depends(private_no_store)])
Reader = Annotated[User, Depends(get_current_user)]
Database = Annotated[Session, Depends(get_db)]


@router.post("/{board_id}/posts/{post_id}/pin", response_model=PostMutationResponse)
def pin_post(
    board_id: UUID, post_id: UUID, payload: PostPin, actor: Reader, db: Database
) -> PostMutationResponse:
    board = _board_with_access(db, actor, board_id, AccessLevel.MANAGE, lock=True)
    replacing = payload.pinned and payload.replace_pinned
    other_ids = (
        db.scalars(
            select(BoardPost.id).join(BoardPostRevision, display_join()).where(
                BoardPost.board_id == board.id, BoardPost.id != post_id,
                BoardPost.is_deleted.is_(False), BoardPost.deleted_at.is_(None),
                BoardPost.status != "archived", BoardPost.pinned.is_(True),
            )
        )
        if replacing else ()
    )

    rows = {
        row.id: row
        for row in db.scalars(
            select(BoardPost).where(
                BoardPost.id.in_(sorted({post_id, *other_ids})), BoardPost.board_id == board.id,
                BoardPost.is_deleted.is_(False), BoardPost.deleted_at.is_(None),
            ).order_by(BoardPost.id).with_for_update().execution_options(populate_existing=True)
        )
    }
    item = rows.get(post_id)
    if item is None:
        raise not_found()
    check_board(board, payload.board_revision)
    if item.status == "archived":
        raise conflict("post_archived", "Restore the post before pinning it")
    check_post(item, payload.post_revision)

    changed = [row for row in rows.values() if replacing and row.id != post_id and row.pinned]
    for other in changed:
        other.pinned, other.revision = False, other.revision + 1
    if item.pinned != payload.pinned:
        item.pinned, item.revision = payload.pinned, item.revision + 1
        changed.append(item)

    if changed:
        # A waiting publication keeps its place: it follows the post to its new revision.
        revisions = {row.id: row.revision for row in changed}
        pending = select(ScheduledWork).where(
            ScheduledWork.kind == WorkKind.POST_PUBLISH,
            ScheduledWork.post_id.in_(sorted(revisions)),
            ScheduledWork.state.in_((WorkState.PENDING, WorkState.RUNNING)),
        ).order_by(ScheduledWork.id).with_for_update().execution_options(populate_existing=True)
        for work in db.scalars(pending):
            if work.post_id is not None:
                work.source_revision = revisions[work.post_id]
        board.revision += 1
        commit(db)
    return mutation(item, board)
