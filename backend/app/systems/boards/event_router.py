"""Board event series, their author-set reminders, and bounded occurrence listing."""

from collections.abc import Mapping
from dataclasses import asdict, dataclass
from datetime import UTC, date, datetime
from typing import Annotated, Any, cast
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement
from uuid6 import uuid7

from app.common.dependencies import get_current_user
from app.common.listing import (
    ListQuerySpec,
    execute_standard_list,
)
from app.common.listing.schemas import PaginationMetadata
from app.core.database import get_db
from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User
from app.systems.boards.access import has_level
from app.systems.boards.event_models import BoardEvent
from app.systems.boards.event_occurrences import (
    BoardEventOccurrence,
    expand_board_event_occurrences,
    first_occurrence_after,
)
from app.systems.boards.event_purge_router import router as purge_router
from app.systems.boards.event_schemas import (
    EventArchiveFilter,
    EventCreate,
    EventDefinition,
    EventListRequest,
    EventListResponse,
    EventMutationResponse,
    EventPatch,
    EventResponse,
    EventRestoreWrite,
    EventRevisionWrite,
    EventSort,
    OccurrenceListResponse,
    OccurrenceRequest,
    OccurrenceResponse,
    OccurrenceSummary,
)
from app.systems.boards.kanban_models import BoardCard
from app.systems.boards.kanban_service import (
    active_stage,
    event_card_for,
    first_active_stage,
    now,
    place,
)
from app.systems.boards.models import Board, BoardStatus
from app.systems.boards.reminder_service import (
    TIMING_FIELDS,
    clear_pending_reminder_work,
    set_event_reminders,
    timings_by_event,
)
from app.systems.boards.router import _board_with_access

MAX_SERIES_CANDIDATES = 500
EVENT_FIELDS = (
    "title",
    "details",
    "location",
    "all_day",
    "start_date",
    "end_date",
    "start_at",
    "end_at",
    "timezone_name",
    "recurrence",
    "repeat_until",
)


def _private_cache(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(prefix="/boards", tags=["boards"], dependencies=[Depends(_private_cache)])
router.include_router(purge_router)
Reader = Annotated[User, Depends(get_current_user)]
Database = Annotated[Session, Depends(get_db)]


EVENT_LIST_SPEC = ListQuerySpec(
    sort_fields={
        EventSort.CREATED_AT: cast(ColumnElement[Any], BoardEvent.created_at),
        EventSort.TITLE: cast(ColumnElement[Any], BoardEvent.title),
    },
    default_sort=EventSort.CREATED_AT,
    tie_breaker=cast(ColumnElement[Any], BoardEvent.id),
    search_fields=(cast(ColumnElement[str], BoardEvent.title),),
    deleted_field=None,
)


def _conflict(code: str, message: str, current_revision: int | None = None) -> HTTPException:
    detail: dict[str, str | int] = {"code": code, "message": message}
    if current_revision is not None:
        detail["current_revision"] = current_revision
    return HTTPException(status.HTTP_409_CONFLICT, detail=detail)


def _not_found() -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, detail="Board event not found")


def _stage_without_kanban() -> HTTPException:
    return HTTPException(
        status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail={"code": "stage_without_kanban", "message": "Only a card in Kanban takes a stage"},
    )


def _event(db: Session, board_id: UUID, event_id: UUID, *, lock: bool = False) -> BoardEvent:
    statement = select(BoardEvent).where(
        BoardEvent.id == event_id,
        BoardEvent.board_id == board_id,
        BoardEvent.is_deleted.is_(False),
        BoardEvent.deleted_at.is_(None),
    )
    if lock:
        statement = statement.with_for_update().execution_options(populate_existing=True)
    event = db.scalar(statement)
    if event is None:
        raise _not_found()
    return event


def event_definition(event: BoardEvent) -> EventDefinition:
    values = {key: getattr(event, key) for key in EVENT_FIELDS}
    values["links"] = event.links
    try:
        if not event.all_day:
            for key in ("start_at", "end_at"):
                value = values[key]
                if isinstance(value, datetime) and value.tzinfo is not None:
                    values[key] = value.astimezone(UTC)
        return EventDefinition.model_validate(values)
    except (OSError, OverflowError, TypeError, ValueError, ValidationError) as error:
        raise _conflict("event_invalid", "Stored Board event is invalid") from error


@dataclass(frozen=True, slots=True)
class EventCardLink:
    id: UUID
    in_kanban: bool
    in_gantt: bool


def event_cards(db: Session, event_ids: list[UUID] | tuple[UUID, ...]) -> dict[UUID, EventCardLink]:
    ids = sorted(set(event_ids))
    if not ids:
        return {}
    rows = db.execute(
        select(
            BoardCard.id, BoardCard.event_id, BoardCard.in_kanban, BoardCard.in_gantt
        ).where(BoardCard.event_id.in_(ids), BoardCard.is_deleted.is_(False))
    ).all()
    return {
        event_id: EventCardLink(id=card_id, in_kanban=in_kanban, in_gantt=in_gantt)
        for card_id, event_id, in_kanban, in_gantt in rows
        if event_id is not None
    }


def _response(
    event: BoardEvent,
    board_revision: int,
    reminders: list[str],
    card: EventCardLink | None,
) -> EventResponse:
    definition = event_definition(event)
    return EventResponse(
        id=event.id,
        board_id=event.board_id,
        author_id=event.author_id,
        **definition.model_dump(),
        in_calendar=event.in_calendar,
        in_kanban=card.in_kanban if card is not None else False,
        in_gantt=card.in_gantt if card is not None else False,
        card_id=card.id if card is not None else None,
        reminders=reminders,
        archived=event.archived,
        revision=event.revision,
        board_revision=board_revision,
        created_at=event.created_at,
        updated_at=event.updated_at,
    )


def _mutation(
    event: BoardEvent, board: Board, card_id: UUID | None = None
) -> EventMutationResponse:
    return EventMutationResponse(
        id=event.id,
        event_revision=event.revision,
        board_revision=board.revision,
        card_id=card_id,
    )


def _check_board(board: Board, revision: int) -> None:
    if board.revision != revision:
        raise _conflict(
            "stale_board_revision", "Board changed; reload before saving", board.revision
        )
    if board.status != BoardStatus.ACTIVE:
        raise _conflict("board_archived", "Restore the Board before changing events")


def _check_event(event: BoardEvent, revision: int) -> None:
    if event.revision != revision:
        raise _conflict(
            "stale_event_revision", "Event changed; reload before saving", event.revision
        )


def check_event_capacity(db: Session, board: Board) -> None:
    """The caller holds the Board lock through the event change and commit."""

    count = db.scalar(
        select(func.count(BoardEvent.id)).where(
            BoardEvent.board_id == board.id,
            BoardEvent.is_deleted.is_(False),
            BoardEvent.deleted_at.is_(None),
            BoardEvent.archived.is_(False),
        )
    )
    if count is None or count >= MAX_SERIES_CANDIDATES:
        raise _conflict("event_limit_reached", "The Board has 500 active events")


def set_event_definition(event: BoardEvent, definition: EventDefinition) -> None:
    for key in EVENT_FIELDS:
        setattr(event, key, getattr(definition, key))
    event.links = [link.model_dump() for link in definition.links]


def _commit(db: Session) -> None:
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise _conflict("event_conflict", "Unable to save Board event") from error
    except SQLAlchemyError:
        db.rollback()
        raise


def event_forbidden() -> HTTPException:
    return HTTPException(
        status.HTTP_403_FORBIDDEN,
        detail={
            "code": "event_edit_forbidden",
            "message": "Only the event author or a board manager can edit event details and dates.",
        },
    )


def _can_edit(db: Session, board: Board, event: BoardEvent, actor: User) -> bool:
    return event.author_id == actor.id or has_level(db, actor, board, AccessLevel.MANAGE)


def _changeable(db: Session, board: Board, event: BoardEvent, actor: User) -> None:
    """Authors change their own events; managers change every event."""

    if not _can_edit(db, board, event, actor):
        raise event_forbidden()


def event_responses(
    db: Session, events: list[BoardEvent], board_revision: int
) -> list[EventResponse]:
    reminders = timings_by_event(db, (event.id for event in events))
    cards = event_cards(db, [event.id for event in events])
    return [
        _response(event, board_revision, reminders[event.id], cards.get(event.id))
        for event in events
    ]


@dataclass(frozen=True, slots=True)
class ExpandedBoard:
    occurrences: list[tuple[BoardEventOccurrence, EventResponse]]
    next_occurrence: BoardEventOccurrence | None


def occurrence_order(item: BoardEventOccurrence) -> tuple[str, str, str, str]:
    return (item.date, item.start, item.event_id, item.id)


def expand_candidates(
    candidates: list[BoardEvent],
    reminders: Mapping[UUID, list[str]],
    cards: Mapping[UUID, EventCardLink],
    board_revision: int,
    window_start: date,
    window_end: date,
) -> ExpandedBoard | None:
    """Expand one Board's candidate events over the window and find its next start.

    None means an event exceeds the window's occurrence limit. A stored event that is
    invalid raises the ``event_invalid`` conflict before any expansion.
    """

    responses = [
        _response(event, board_revision, reminders[event.id], cards.get(event.id))
        for event in candidates
    ]
    found: list[tuple[BoardEventOccurrence, EventResponse]] = []
    upcoming: BoardEventOccurrence | None = None
    for event, event_response in zip(candidates, responses, strict=True):
        source = BoardEvent(id=event.id, **event_definition(event).model_dump())
        expanded = expand_board_event_occurrences(source, window_start, window_end)
        if expanded.truncated:
            return None
        found.extend((item, event_response) for item in expanded.occurrences)
        following = first_occurrence_after(source, window_end)
        if following is not None and (
            upcoming is None or occurrence_order(following) < occurrence_order(upcoming)
        ):
            upcoming = following
    return ExpandedBoard(found, upcoming)


def summary(item: BoardEventOccurrence | None) -> OccurrenceSummary | None:
    return None if item is None else OccurrenceSummary(**asdict(item))


@router.get("/{board_id}/events/occurrences", response_model=OccurrenceListResponse)
def list_event_occurrences(
    board_id: UUID, actor: Reader, db: Database, params: Annotated[OccurrenceRequest, Query()]
) -> OccurrenceListResponse:
    board = _board_with_access(db, actor, board_id, AccessLevel.READ)
    statement = select(BoardEvent).where(
        BoardEvent.board_id == board.id,
        BoardEvent.is_deleted.is_(False),
        BoardEvent.deleted_at.is_(None),
        BoardEvent.archived.is_(False),
        BoardEvent.in_calendar.is_(True),
    )
    if params.search is not None:
        statement = statement.where(BoardEvent.title.icontains(params.search, autoescape=True))
    candidates = list(
        db.scalars(statement.order_by(BoardEvent.id).limit(MAX_SERIES_CANDIDATES + 1)).all()
    )
    if len(candidates) > MAX_SERIES_CANDIDATES:
        raise _conflict("event_candidate_limit", "Too many visible event series; archive events")
    expanded = expand_candidates(
        candidates,
        timings_by_event(db, (event.id for event in candidates)),
        event_cards(db, [event.id for event in candidates]),
        board.revision,
        params.window_start,
        params.window_end,
    )
    if expanded is None:
        raise _conflict("event_occurrence_limit", "Event occurrences exceed the window limit")
    items = [
        OccurrenceResponse(**asdict(item), event=event_response)
        for item, event_response in expanded.occurrences
    ]
    items.sort(key=lambda item: (item.date, item.start, item.event_id, item.id))
    total = len(items)
    page = items[params.offset : params.offset + params.limit]
    return OccurrenceListResponse(
        items=page,
        board_revision=board.revision,
        next_occurrence=summary(expanded.next_occurrence),
        pagination=PaginationMetadata(
            limit=params.limit,
            offset=params.offset,
            count=len(page),
            total=total,
            has_more=params.offset + len(page) < total,
        ),
    )


@router.get("/{board_id}/events", response_model=EventListResponse)
def list_board_events(
    board_id: UUID, actor: Reader, db: Database, params: Annotated[EventListRequest, Query()]
) -> EventListResponse:
    board = _board_with_access(db, actor, board_id, AccessLevel.READ)
    statement = select(BoardEvent).where(
        BoardEvent.board_id == board.id,
        BoardEvent.is_deleted.is_(False),
        BoardEvent.deleted_at.is_(None),
    )
    if params.archived == EventArchiveFilter.ACTIVE:
        statement = statement.where(
            BoardEvent.archived.is_(False), BoardEvent.in_calendar.is_(True)
        )
    elif params.archived == EventArchiveFilter.ARCHIVED:
        statement = statement.where(BoardEvent.archived.is_(True))
    result = execute_standard_list(db, statement, params, EVENT_LIST_SPEC)
    return EventListResponse(
        items=event_responses(db, list(result.items), board.revision),
        pagination=result.pagination,
        board_revision=board.revision,
    )


@router.post(
    "/{board_id}/events", response_model=EventMutationResponse, status_code=status.HTTP_201_CREATED
)
def create_board_event(
    board_id: UUID, payload: EventCreate, actor: Reader, db: Database, response: Response
) -> EventMutationResponse:
    board = _board_with_access(db, actor, board_id, AccessLevel.WRITE, lock=True)
    _check_board(board, payload.board_revision)
    check_event_capacity(db, board)
    event = BoardEvent(org_id=board.org_id, board_id=board.id, author_id=actor.id)
    set_event_definition(event, payload)
    db.add(event)
    db.flush()
    card_id = None
    if payload.in_kanban or payload.in_gantt:
        item = BoardCard(
            id=uuid7(), org_id=board.org_id, board_id=board.id, kind="event",
            event_id=event.id, in_kanban=payload.in_kanban, in_gantt=payload.in_gantt,
            in_calendar=False,
        )
        if payload.in_kanban:
            destination = (
                active_stage(db, board.id, payload.stage_id)
                if payload.stage_id is not None
                else first_active_stage(db, board.id)
            )
            place(db, item, destination.id, None)
        db.add(item)
        db.flush()
        card_id = item.id
    set_event_reminders(db, event, payload.reminders)
    board.revision += 1
    _commit(db)
    db.refresh(event)
    response.headers["Location"] = f"/api/boards/{board.id}/events/{event.id}"
    return _mutation(event, board, card_id)


@router.get("/{board_id}/events/{event_id}", response_model=EventResponse)
def read_board_event(board_id: UUID, event_id: UUID, actor: Reader, db: Database) -> EventResponse:
    board = _board_with_access(db, actor, board_id, AccessLevel.READ)
    return event_responses(db, [_event(db, board.id, event_id)], board.revision)[0]


@router.patch("/{board_id}/events/{event_id}", response_model=EventMutationResponse)
def update_board_event(
    board_id: UUID, event_id: UUID, payload: EventPatch, actor: Reader, db: Database
) -> EventMutationResponse:
    board = _board_with_access(db, actor, board_id, AccessLevel.WRITE, lock=True)
    _check_board(board, payload.board_revision)
    event = _event(db, board.id, event_id, lock=True)
    card = event_card_for(db, board.id, event.id, lock=True)
    changes = payload.model_fields_set - {"board_revision", "event_revision"}
    privileged = changes - {"in_kanban", "in_gantt", "stage_id"}
    if privileged and not _can_edit(db, board, event, actor):
        raise event_forbidden()
    _check_event(event, payload.event_revision)
    if event.archived:
        raise _conflict("event_archived", "Restore the event before editing it")
    previous_definition = event_definition(event).model_dump()
    values = dict(previous_definition)
    values.update(
        payload.model_dump(
            exclude_unset=True,
            exclude={
                "board_revision", "event_revision", "reminders", "in_calendar",
                "in_kanban", "in_gantt", "stage_id",
            },
        )
    )
    try:
        definition = EventDefinition.model_validate(values)
        definition.require_bounded_occurrences()
    except ValueError as error:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"code": "event_invalid", "message": "Event fields are invalid"},
        ) from error
    old_in_kanban = card.in_kanban if card is not None else False
    old_in_gantt = card.in_gantt if card is not None else False
    new_in_kanban = payload.in_kanban is True if "in_kanban" in changes else old_in_kanban
    new_in_gantt = payload.in_gantt is True if "in_gantt" in changes else old_in_gantt
    new_in_calendar = (
        payload.in_calendar is True if "in_calendar" in changes else event.in_calendar
    )
    if not (new_in_kanban or new_in_gantt or new_in_calendar):
        raise _conflict(
            "last_tab", "A card stays in at least one tab. Remove it or delete it instead."
        )
    if definition.recurrence != "none" and (
        new_in_kanban or new_in_gantt or old_in_kanban or old_in_gantt
        or not new_in_calendar
    ):
        message = (
            "Remove this event from Kanban and Gantt before making it repeat."
            if event.recurrence == "none" and (old_in_kanban or old_in_gantt)
            else "Repeating events stay in Calendar. Turn off Repeat to sync to Kanban or Gantt."
        )
        raise _conflict("recurring_event_sync_unsupported", message)
    if not new_in_kanban and payload.stage_id is not None:
        raise _stage_without_kanban()
    previous_timings = tuple(getattr(event, key) for key in TIMING_FIELDS)
    set_event_definition(event, definition)
    event.in_calendar = new_in_calendar
    timings_changed = tuple(getattr(event, key) for key in TIMING_FIELDS) != previous_timings
    if timings_changed or ("in_calendar" in changes and not new_in_calendar):
        clear_pending_reminder_work(db, event.id)
    if payload.reminders is not None:
        set_event_reminders(db, event, payload.reminders)
    event.revision += 1
    board.revision += 1

    event_written = bool(
        (changes & set(EVENT_FIELDS))
        | ({"links"} if "links" in changes else set())
        | ({"reminders"} if payload.reminders is not None else set())
    )
    card_changed = False
    card_created = False
    with db.no_autoflush:
        if new_in_kanban or new_in_gantt:
            was_archived = False
            if card is None:
                card = BoardCard(
                    id=uuid7(), org_id=board.org_id, board_id=board.id, kind="event",
                    event_id=event.id, in_kanban=new_in_kanban, in_gantt=new_in_gantt,
                    in_calendar=False,
                )
                if new_in_kanban:
                    destination = (
                        active_stage(db, board.id, payload.stage_id)
                        if payload.stage_id is not None
                        else first_active_stage(db, board.id)
                    )
                    place(db, card, destination.id, None)
                db.add(card)
                db.flush()
                card_created = True
                card_changed = True
            else:
                was_archived = card.archived_at is not None
                if was_archived:
                    card.archived_at = None
                    card_changed = True
                if card.in_kanban != new_in_kanban or card.in_gantt != new_in_gantt:
                    card.in_kanban = new_in_kanban
                    card.in_gantt = new_in_gantt
                    card_changed = True
            if new_in_kanban:
                if not card_created:
                    if payload.stage_id is not None:
                        target = active_stage(db, board.id, payload.stage_id)
                    elif old_in_kanban and not was_archived and card.stage_id is not None:
                        target = None
                    elif card.stage_id is not None:
                        target = active_stage(db, board.id, card.stage_id)
                    else:
                        target = first_active_stage(db, board.id)
                    if target is not None:
                        place(db, card, target.id, None)
                        card_changed = True
            else:
                if card.stage_id is not None or card.rank is not None:
                    card.stage_id, card.rank = None, None
                    card_changed = True
        elif card is not None:
            if card.in_kanban or card.in_gantt:
                card.in_kanban = False
                card.in_gantt = False
                card_changed = True
            if card.stage_id is not None or card.rank is not None:
                card.stage_id, card.rank = None, None
                card_changed = True
            if card.archived_at is None:
                card.archived_at = now()
                card_changed = True
        if card is not None and not card_created and (
            card_changed or (event_written and card.archived_at is None)
        ):
            card.revision += 1
    card_id = card.id if card is not None else None
    _commit(db)
    return _mutation(event, board, card_id)


def _lifecycle_event(
    db: Session, board_id: UUID, event_id: UUID, actor: User, payload: EventRevisionWrite
) -> tuple[Board, BoardEvent, BoardCard | None]:
    board = _board_with_access(db, actor, board_id, AccessLevel.WRITE, lock=True)
    _check_board(board, payload.board_revision)
    event = _event(db, board.id, event_id, lock=True)
    _changeable(db, board, event, actor)
    _check_event(event, payload.event_revision)
    card = event_card_for(db, board.id, event.id, lock=True)
    return board, event, card


@router.post("/{board_id}/events/{event_id}/archive", response_model=EventMutationResponse)
def archive_board_event(
    board_id: UUID, event_id: UUID, payload: EventRevisionWrite, actor: Reader, db: Database
) -> EventMutationResponse:
    board, event, card = _lifecycle_event(db, board_id, event_id, actor, payload)
    if event.archived:
        raise _conflict("event_archived", "The event is already archived")
    event.archived = True
    clear_pending_reminder_work(db, event.id)
    event.revision += 1
    board.revision += 1
    if card is not None and card.archived_at is None:
        card.archived_at = now()
        card.revision += 1
    _commit(db)
    return _mutation(event, board, card.id if card is not None else None)


@router.post("/{board_id}/events/{event_id}/restore", response_model=EventMutationResponse)
def restore_board_event(
    board_id: UUID,
    event_id: UUID,
    payload: EventRestoreWrite,
    actor: Reader,
    db: Database,
) -> EventMutationResponse:
    board, event, card = _lifecycle_event(db, board_id, event_id, actor, payload)
    if not event.archived:
        raise _conflict("event_not_archived", "Archive the event before restoring it")
    check_event_capacity(db, board)
    if card is not None and card.archived_at is not None and (
        card.in_kanban or card.in_gantt
    ):
        destination = None
        if card.in_kanban:
            if card.stage_id is None:
                raise _conflict("stage_unavailable", "The stage is archived or not on this Board")
            destination = active_stage(db, board.id, payload.stage_id or card.stage_id)
        elif payload.stage_id is not None:
            raise _stage_without_kanban()
        if destination is not None:
            place(db, card, destination.id, None)
        card.archived_at = None
        card.revision += 1
    elif payload.stage_id is not None and (card is None or not card.in_kanban):
        raise _stage_without_kanban()
    event.archived = False
    event.revision += 1
    board.revision += 1
    _commit(db)
    return _mutation(event, board, card.id if card is not None else None)
