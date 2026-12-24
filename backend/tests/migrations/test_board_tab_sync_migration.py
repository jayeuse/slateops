"""The Board tab-sync revision backfills cards and refuses to drop N1 tab data.

Existing cards move to both Kanban and Gantt in place. Before any card uses a
new tab shape, downgrade restores the old constraints; once a card or event
holds N1 tab state, downgrade stops instead of deleting customer data.
"""

import os
import subprocess
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.pool import NullPool
from uuid6 import uuid7

from tests.conftest import alembic_heads, guarded_create_engine
from tests.database_pool import dispose_process_engines
from tests.operations.migration_support import guarded_migration_environment, run_alembic

pytestmark = pytest.mark.integration

REVISION = "b4d98e6f9fc5"
PREVIOUS = "7c1e5a90b2d4"

COLUMNS = text(
    """
    SELECT column_name, is_nullable, column_default
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = :table
    """
)
CONSTRAINTS = text(
    """
    SELECT conname, pg_get_constraintdef(oid)
      FROM pg_constraint
     WHERE conrelid = CAST(:table AS regclass)
    """
)
INDEXES = text(
    """
    SELECT indexname, indexdef
      FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = :table
    """
)


@pytest.fixture
def migration() -> Iterator[tuple[dict[str, str], Engine]]:
    """The test starts at the previous revision and hands the database back at the head."""
    environment = guarded_migration_environment()
    [head] = alembic_heads()
    dispose_process_engines()
    engine = guarded_create_engine(os.environ["MIGRATION_DATABASE_URL"], poolclass=NullPool)
    run_alembic(environment, "downgrade", PREVIOUS)
    try:
        yield environment, engine
    finally:
        run_alembic(environment, "upgrade", head)
        run_alembic(environment, "check")
        engine.dispose()


def _seed(engine: Engine) -> dict[str, Any]:
    ids = {name: uuid7() for name in ("org", "user", "board", "stage", "card", "event")}
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO public.organizations (id, slug, display_name, timezone, locale) "
                "VALUES (:org, :slug, 'Tab sync migration', 'UTC', 'en-US')"
            ),
            {**ids, "slug": f"tab-sync-{ids['org']}"},
        )
        connection.execute(
            text(
                "INSERT INTO public.users (id, email, username) "
                "VALUES (:user, :email, :username)"
            ),
            {**ids, "email": f"tab-sync-{ids['user']}@example.test",
             "username": f"tab_sync_{ids['user'].hex[:12]}"},
        )
        connection.execute(
            text(
                "INSERT INTO public.boards (id, org_id, scope, name) "
                "VALUES (:board, :org, 'project', 'Tab sync board')"
            ),
            ids,
        )
        connection.execute(
            text(
                "INSERT INTO public.board_stages (id, org_id, board_id, name, position) "
                "VALUES (:stage, :org, :board, 'To do', 0)"
            ),
            ids,
        )
        connection.execute(
            text(
                "INSERT INTO public.board_cards "
                "(id, org_id, board_id, stage_id, kind, title, rank) "
                "VALUES (:card, :org, :board, :stage, 'objective', 'Legacy card', 1024)"
            ),
            ids,
        )
        connection.execute(
            text(
                "INSERT INTO public.board_events "
                "(id, org_id, board_id, author_id, title, all_day, start_date, end_date, "
                "timezone_name) VALUES (:event, :org, :board, :user, 'Review', true, "
                "'2026-11-02', '2026-11-02', 'UTC')"
            ),
            ids,
        )
    return ids


def _cleanup(engine: Engine, ids: dict[str, Any]) -> None:
    with engine.begin() as connection:
        connection.execute(
            text("DELETE FROM public.board_cards WHERE board_id = :board"), ids
        )
        connection.execute(
            text("DELETE FROM public.board_events WHERE board_id = :board"), ids
        )
        connection.execute(
            text("DELETE FROM public.board_stages WHERE board_id = :board"), ids
        )
        connection.execute(text("DELETE FROM public.boards WHERE id = :board"), ids)
        connection.execute(text("DELETE FROM public.users WHERE id = :user"), ids)
        connection.execute(text("DELETE FROM public.organizations WHERE id = :org"), ids)


def _columns(engine: Engine, table: str) -> dict[str, tuple[str, str | None]]:
    with engine.connect() as connection:
        return {
            name: (nullable, default)
            for name, nullable, default in connection.execute(COLUMNS, {"table": table})
        }


def test_upgrade_backfills_old_cards_and_downgrade_restores_the_old_shape(
    migration: tuple[dict[str, str], Engine],
) -> None:
    environment, engine = migration
    ids = _seed(engine)
    try:
        run_alembic(environment, "upgrade", REVISION)

        with engine.connect() as connection:
            card = connection.execute(
                text(
                    "SELECT stage_id, rank, in_kanban, in_gantt, in_calendar "
                    "FROM public.board_cards WHERE id = :card"
                ),
                ids,
            ).one()
            assert card == (ids["stage"], 1024, True, True, False)
            event = connection.scalar(
                text("SELECT in_calendar FROM public.board_events WHERE id = :event"), ids
            )
            assert event is True
            constraints = {
                name: definition
                for name, definition in connection.execute(
                    CONSTRAINTS, {"table": "public.board_cards"}
                ).all()
            }
            event_constraints = {
                name: definition
                for name, definition in connection.execute(
                    CONSTRAINTS, {"table": "public.board_events"}
                ).all()
            }
            indexes = {
                name: definition
                for name, definition in connection.execute(
                    INDEXES, {"table": "board_cards"}
                ).all()
            }
        cards = _columns(engine, "board_cards")
        assert cards["stage_id"][0] == "YES" and cards["rank"][0] == "YES"
        assert cards["in_kanban"] == ("NO", "false")
        assert cards["in_gantt"] == ("NO", "false")
        assert cards["in_calendar"] == ("NO", "false")
        assert cards["event_id"][0] == "YES"
        assert _columns(engine, "board_events")["in_calendar"] == ("NO", "true")
        assert {
            "uq_board_events_board_key",
            "ck_board_events_recurring_in_calendar",
        } <= set(event_constraints)
        assert {
            "fk_board_cards_event_id_board_events",
            "ck_board_cards_kind",
            "ck_board_cards_kind_columns",
            "ck_board_cards_kanban_placement",
            "ck_board_cards_calendar_date",
            "ck_board_cards_active_tab",
        } <= set(constraints)
        assert "'event'" in constraints["ck_board_cards_kind"]
        assert "in_kanban IS TRUE" in constraints["ck_board_cards_kanban_placement"]
        assert all(
            term in constraints["ck_board_cards_calendar_date"]
            for term in ("in_calendar IS FALSE", "start_on IS NOT NULL", "due_on IS NOT NULL")
        )
        assert all(
            term in constraints["ck_board_cards_active_tab"]
            for term in ("archived_at IS NOT NULL", "in_kanban IS TRUE", "in_gantt IS TRUE",
                         "in_calendar IS TRUE")
        )
        assert "uq_board_cards_board_event_live" in indexes
        assert "ix_board_cards_event_id" in indexes
        assert "in_kanban IS TRUE" in indexes["uq_board_cards_stage_rank_active"]

        run_alembic(environment, "downgrade", PREVIOUS)

        old_cards = _columns(engine, "board_cards")
        assert "in_kanban" not in old_cards and "in_gantt" not in old_cards
        assert "in_calendar" not in old_cards and "event_id" not in old_cards
        assert old_cards["stage_id"][0] == "NO" and old_cards["rank"][0] == "NO"
        assert "in_calendar" not in _columns(engine, "board_events")
        with engine.connect() as connection:
            assert connection.execute(
                text(
                    "SELECT stage_id, rank, title FROM public.board_cards WHERE id = :card"
                ),
                ids,
            ).one() == (ids["stage"], 1024, "Legacy card")
            old_constraints = {
                name: definition
                for name, definition in connection.execute(
                    CONSTRAINTS, {"table": "public.board_cards"}
                ).all()
            }
            old_event_constraints = {
                name: definition
                for name, definition in connection.execute(
                    CONSTRAINTS, {"table": "public.board_events"}
                ).all()
            }
            old_indexes = {
                name: definition
                for name, definition in connection.execute(
                    INDEXES, {"table": "board_cards"}
                ).all()
            }
        assert "ck_board_cards_kanban_placement" not in old_constraints
        assert "ck_board_cards_active_tab" not in old_constraints
        assert "uq_board_cards_board_event_live" not in old_indexes
        assert "fk_board_cards_event_id_board_events" not in old_constraints
        assert "in_kanban" not in old_indexes["uq_board_cards_stage_rank_active"]
        assert "uq_board_events_board_key" not in old_event_constraints
        assert "ck_board_events_recurring_in_calendar" not in old_event_constraints
    finally:
        _cleanup(engine, ids)


@pytest.mark.parametrize(
    "case",
    [
        "event_card",
        "stage_and_rank_null",
        "card_in_calendar",
        "card_out_of_gantt",
        "event_out_of_calendar",
    ],
)
def test_downgrade_refuses_any_n1_tab_data(
    migration: tuple[dict[str, str], Engine], case: str
) -> None:
    environment, engine = migration
    ids = _seed(engine)
    try:
        run_alembic(environment, "upgrade", REVISION)
        with engine.begin() as connection:
            if case == "event_card":
                connection.execute(
                    text(
                        "INSERT INTO public.board_cards "
                        "(id, org_id, board_id, stage_id, kind, rank, event_id, "
                        "in_kanban, in_gantt, in_calendar) VALUES "
                        "(:extra, :org, :board, :stage, 'event', 2048, :event, "
                        "true, false, false)"
                    ),
                    {**ids, "extra": uuid7()},
                )
            elif case == "stage_and_rank_null":
                connection.execute(
                    text(
                        "INSERT INTO public.board_cards "
                        "(id, org_id, board_id, kind, title, in_kanban, in_gantt, "
                        "in_calendar) VALUES "
                        "(:extra, :org, :board, 'objective', 'Gantt only', false, true, false)"
                    ),
                    {**ids, "extra": uuid7()},
                )
            elif case == "card_in_calendar":
                connection.execute(
                    text(
                        "INSERT INTO public.board_cards "
                        "(id, org_id, board_id, stage_id, kind, title, rank, due_on, "
                        "in_kanban, in_gantt, in_calendar) VALUES "
                        "(:extra, :org, :board, :stage, 'objective', 'Dated', 2048, "
                        "'2026-11-10', true, false, true)"
                    ),
                    {**ids, "extra": uuid7()},
                )
            elif case == "card_out_of_gantt":
                connection.execute(
                    text("UPDATE public.board_cards SET in_gantt = false WHERE id = :card"),
                    ids,
                )
            else:
                connection.execute(
                    text(
                        "UPDATE public.board_events SET in_calendar = false WHERE id = :event"
                    ),
                    ids,
                )

        with pytest.raises(subprocess.CalledProcessError) as failure:
            run_alembic(environment, "downgrade", PREVIOUS)
        assert "Cannot downgrade" in failure.value.stderr
        with engine.connect() as connection:
            assert connection.scalar(text("SELECT version_num FROM alembic_version")) == REVISION
            assert connection.scalar(
                text("SELECT count(*) FROM public.board_cards WHERE board_id = :board"), ids
            ) == (2 if case in {"event_card", "stage_and_rank_null", "card_in_calendar"} else 1)
    finally:
        _cleanup(engine, ids)
