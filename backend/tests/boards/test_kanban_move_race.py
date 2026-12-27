"""Concurrent Kanban moves over HTTP: ranks stay distinct and ordered, stale moves are 409.

Every Kanban write locks the Board row first. The first move is held at its card UPDATE
while it holds that lock; the second starts only then, and the first is released once
PostgreSQL shows the second blocked behind it (pg_locks + pg_blocking_pids).
"""

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import date
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.systems.boards.items.card_models import BoardCard, BoardStage
from app.systems.boards.items.event_models import BoardEvent
from app.systems.boards.models import Board, BoardScope
from tests.race_support import WAIT, StatementPause, join, start, wait_until_blocked_by
from tests.relationships_integration.relationship_http_support import RelationshipHTTPFixture

pytestmark = pytest.mark.integration
pytest_plugins = ("tests.relationships_integration.relationship_http_support",)


@dataclass(frozen=True)
class _World:
    fixture: RelationshipHTTPFixture
    board_id: UUID
    todo_id: UUID
    doing_id: UUID
    first_id: UUID
    second_id: UUID


@pytest.fixture
def world(relationship_http_fixture: RelationshipHTTPFixture) -> Iterator[_World]:
    """A committed project Board with two cards in To do and an empty Doing stage."""

    fixture = relationship_http_fixture
    with Session(fixture.owner_engine) as database:
        board = Board(
            org_id=fixture.org_id,
            scope=BoardScope.PROJECT.value,
            name=f"Kanban race {fixture.actor_id.hex[:12]}",
        )
        database.add(board)
        database.flush()
        todo = BoardStage(org_id=board.org_id, board_id=board.id, name="To do", position=0)
        doing = BoardStage(org_id=board.org_id, board_id=board.id, name="Doing", position=1)
        database.add_all((todo, doing))
        database.flush()
        cards = [
            BoardCard(
                org_id=board.org_id,
                board_id=board.id,
                stage_id=todo.id,
                kind="objective",
                title=title,
                rank=rank,
                in_kanban=True,
            )
            for title, rank in (("First", 1024), ("Second", 2048))
        ]
        database.add_all(cards)
        database.commit()
        ids = (board.id, todo.id, doing.id, cards[0].id, cards[1].id)
    try:
        yield _World(fixture, *ids)
    finally:
        with fixture.owner_engine.begin() as connection:
            for table in ("board_cards", "board_stages", "boards"):
                column = "id" if table == "boards" else "board_id"
                connection.execute(
                    text(f"DELETE FROM public.{table} WHERE {column} = :id"), {"id": ids[0]}
                )


@dataclass(frozen=True)
class _EventWorld:
    fixture: RelationshipHTTPFixture
    board_id: UUID
    stage_id: UUID
    event_id: UUID
    card_id: UUID


@pytest.fixture
def event_world(relationship_http_fixture: RelationshipHTTPFixture) -> Iterator[_EventWorld]:
    fixture = relationship_http_fixture
    with Session(fixture.owner_engine) as database:
        board = Board(
            org_id=fixture.org_id,
            scope=BoardScope.PROJECT.value,
            name=f"Event race {fixture.actor_id.hex[:12]}",
        )
        database.add(board)
        database.flush()
        stage = BoardStage(
            org_id=board.org_id, board_id=board.id, name="To do", position=0
        )
        database.add(stage)
        database.flush()
        event = BoardEvent(
            org_id=board.org_id,
            board_id=board.id,
            author_id=fixture.actor_id,
            title="Review",
            all_day=True,
            start_date=date(2026, 9, 14),
            end_date=date(2026, 9, 14),
            timezone_name="UTC",
        )
        database.add(event)
        database.flush()
        card = BoardCard(
            org_id=board.org_id,
            board_id=board.id,
            stage_id=stage.id,
            kind="event",
            event_id=event.id,
            in_kanban=True,
            in_gantt=False,
            rank=1024,
        )
        database.add(card)
        database.commit()
        ids = (board.id, stage.id, event.id, card.id)
    try:
        yield _EventWorld(fixture, *ids)
    finally:
        with fixture.owner_engine.begin() as connection:
            for table, column in (
                ("board_cards", "board_id"),
                ("board_events", "board_id"),
                ("board_stages", "board_id"),
                ("boards", "id"),
            ):
                connection.execute(
                    text(f"DELETE FROM public.{table} WHERE {column} = :id"), {"id": ids[0]}
                )


def _race(
    world: _World | _EventWorld,
    first: Callable[[Any], httpx.Response],
    second: Callable[[Any], httpx.Response],
    statement: str = "UPDATE BOARD_CARDS",
) -> tuple[httpx.Response, httpx.Response]:
    first_client, second_client = world.fixture.client(), world.fixture.client()
    pause = StatementPause(world.fixture.runtime_engine, statement)
    try:
        first_run = start(lambda: first(first_client))
        assert pause.paused.wait(WAIT), "the first move never reached its card update"
        second_run = start(lambda: second(second_client))
        wait_until_blocked_by(world.fixture.owner_engine, pause.holder_pid)
        pause.release.set()
        first_response, second_response = join(*first_run), join(*second_run)
    finally:
        pause.release.set()
        pause.remove()
    assert isinstance(first_response, httpx.Response), f"first failed: {first_response!r}"
    assert isinstance(second_response, httpx.Response), f"second failed: {second_response!r}"
    return first_response, second_response


def _move(world: _World, card_id: UUID) -> Callable[[Any], httpx.Response]:
    return lambda client: client.patch(
        f"/api/boards/{world.board_id}/cards/{card_id}",
        json={"revision": 1, "stage_id": str(world.doing_id), "position": 0},
    )


def _doing(world: _World) -> list[tuple[str, int]]:
    with world.fixture.owner_engine.connect() as connection:
        return [
            (row.title, row.rank)
            for row in connection.execute(
                text(
                    "SELECT title, rank FROM public.board_cards WHERE stage_id = :id "
                    "AND archived_at IS NULL ORDER BY rank"
                ),
                {"id": world.doing_id},
            )
        ]


def test_two_cards_moved_to_the_same_place_at_once_get_distinct_ordered_ranks(
    world: _World,
) -> None:
    first, second = _race(world, _move(world, world.first_id), _move(world, world.second_id))

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    # The second move saw the first one's card and went in front of it.
    assert _doing(world) == [("Second", 512), ("First", 1024)]


def test_a_second_move_of_the_same_card_with_the_old_revision_is_refused(
    world: _World,
) -> None:
    first, second = _race(
        world,
        _move(world, world.first_id),
        lambda client: client.patch(
            f"/api/boards/{world.board_id}/cards/{world.first_id}",
            json={"revision": 1, "stage_id": str(world.todo_id), "position": 1},
        ),
    )

    assert first.status_code == 200, first.text
    assert second.status_code == 409, second.text
    assert second.json()["detail"]["code"] == "stale_card_revision"
    assert _doing(world) == [("First", 1024)]


def test_two_writers_removing_calendar_and_kanban_at_once_leave_one_tab(
    event_world: _EventWorld,
) -> None:
    first, second = _race(
        event_world,
        lambda client: client.patch(
            f"/api/boards/{event_world.board_id}/events/{event_world.event_id}",
            json={
                "board_revision": 1,
                "event_revision": 1,
                "in_calendar": False,
            },
        ),
        lambda client: client.patch(
            f"/api/boards/{event_world.board_id}/cards/{event_world.card_id}",
            json={"revision": 1, "in_kanban": False},
        ),
        "UPDATE BOARD_EVENTS",
    )
    assert first.status_code == 200, first.text
    assert second.status_code == 409, second.text
    assert second.json()["detail"]["code"] == "last_tab"


def test_two_writers_syncing_one_event_to_kanban_create_one_card(
    event_world: _EventWorld,
) -> None:
    with Session(event_world.fixture.owner_engine) as database:
        board = database.get(Board, event_world.board_id)
        assert board is not None
        event = BoardEvent(
            org_id=board.org_id,
            board_id=event_world.board_id,
            author_id=event_world.fixture.actor_id,
            title="Unsynced",
            all_day=True,
            start_date=date(2026, 9, 15),
            end_date=date(2026, 9, 15),
            timezone_name="UTC",
        )
        database.add(event)
        database.flush()
        event_id = event.id
        database.commit()
    payload = {"board_revision": 1, "event_revision": 1, "in_kanban": True}
    first, second = _race(
        event_world,
        lambda client: client.patch(
            f"/api/boards/{event_world.board_id}/events/{event_id}", json=payload
        ),
        lambda client: client.patch(
            f"/api/boards/{event_world.board_id}/events/{event_id}", json=payload
        ),
        "INSERT INTO BOARD_CARDS",
    )
    assert first.status_code == 200, first.text
    assert second.status_code == 409, second.text
    with event_world.fixture.owner_engine.connect() as connection:
        count = connection.scalar(
            text(
                "SELECT count(*) FROM public.board_cards "
                "WHERE event_id = :event AND is_deleted IS FALSE"
            ),
            {"event": event_id},
        )
    assert count == 1
