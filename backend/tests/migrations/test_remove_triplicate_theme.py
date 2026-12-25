"""The remove-triplicate-theme revision moves organizations to Slate and narrows the check.

The migration role updates ``organizations.theme`` from ``triplicate`` to ``slate``
without touching other looks, then replaces ``ck_workspace_profiles_theme``.
Downgrade restores the old check constraint only; it does not restore the old choice.
"""

import os
from collections.abc import Iterator

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.pool import NullPool
from uuid6 import uuid7

from tests.conftest import alembic_heads, guarded_create_engine
from tests.database_pool import dispose_process_engines
from tests.operations.migration_support import guarded_migration_environment, run_alembic

pytestmark = pytest.mark.integration

REVISION = "c62577ef0fa5"
PREVIOUS = "b4d98e6f9fc5"

CONSTRAINT = text(
    """
    SELECT pg_get_constraintdef(oid)
      FROM pg_constraint
     WHERE conrelid = 'public.organizations'::regclass
       AND conname = 'ck_workspace_profiles_theme'
    """
)


@pytest.fixture
def migration() -> Iterator[tuple[dict[str, str], Engine]]:
    """Start at the previous revision and hand the database back at head."""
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


def _seed_org(engine: Engine, theme: str) -> object:
    org_id = uuid7()
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO public.organizations "
                "(id, slug, display_name, timezone, locale, theme) "
                "VALUES (:id, :slug, :name, 'UTC', 'en-US', :theme)"
            ),
            {
                "id": org_id,
                "slug": f"rm-triplicate-{org_id}",
                "name": f"Theme {theme}",
                "theme": theme,
            },
        )
    return org_id


def test_upgrade_moves_triplicate_to_slate_and_keeps_stockroom(
    migration: tuple[dict[str, str], Engine],
) -> None:
    environment, engine = migration
    triplicate_org = _seed_org(engine, "triplicate")
    stockroom_org = _seed_org(engine, "stockroom")
    try:
        run_alembic(environment, "upgrade", REVISION)

        with engine.connect() as connection:
            rows = dict(
                connection.execute(
                    text(
                        "SELECT id, theme FROM public.organizations "
                        "WHERE id IN (:a, :b)"
                    ),
                    {"a": triplicate_org, "b": stockroom_org},
                ).all()
            )
            definition = connection.scalar(CONSTRAINT)
        assert rows == {triplicate_org: "slate", stockroom_org: "stockroom"}
        assert definition is not None
        assert "triplicate" not in definition
        for allowed in ("slate", "whiteboard", "stockroom"):
            assert f"'{allowed}'" in definition

        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(
                text("UPDATE public.organizations SET theme = 'triplicate' WHERE id = :id"),
                {"id": stockroom_org},
            )

        run_alembic(environment, "downgrade", PREVIOUS)

        with engine.connect() as connection:
            downgraded_rows = dict(
                connection.execute(
                    text(
                        "SELECT id, theme FROM public.organizations "
                        "WHERE id IN (:a, :b)"
                    ),
                    {"a": triplicate_org, "b": stockroom_org},
                ).all()
            )
            old_definition = connection.scalar(CONSTRAINT)
        # Downgrade restores the old check only and does not revert the saved look.
        assert downgraded_rows == {triplicate_org: "slate", stockroom_org: "stockroom"}
        assert old_definition is not None and "'triplicate'" in old_definition
    finally:
        with engine.begin() as connection:
            connection.execute(
                text("DELETE FROM public.organizations WHERE id IN (:a, :b)"),
                {"a": triplicate_org, "b": stockroom_org},
            )
