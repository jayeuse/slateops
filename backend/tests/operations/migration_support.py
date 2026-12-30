"""Guarded Alembic helpers for disposable PostgreSQL migration regressions.

``run_alembic`` runs Alembic in this test process instead of a child ``python -m alembic``.
A child paid for a new interpreter and a fresh import of the application models on every
call. ``migrations/env.py`` still runs in full for every command, so its runner-ownership
guard, owner-role checks, migration scope, and advisory lock keep their meaning. A failure
raises ``subprocess.CalledProcessError``, as the child process did.
"""

import logging
import os
import subprocess
import sys
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from functools import partial
from pathlib import Path
from typing import NamedTuple

from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, event, text
from sqlalchemy.pool import NullPool

from tests.conftest import _guard_integration_database, alembic_heads, guarded_create_engine
from tests.database_pool import dispose_process_engines

_SCRIPT_LOCATION = str(Path(__file__).resolve().parents[2] / "migrations")
# alembic.ini's console format for the ``alembic`` logger.
_LOG_FORMAT = "%(levelname)-5.5s [%(name)s] %(message)s"
_REVISION_COMMANDS = {"upgrade": command.upgrade, "downgrade": command.downgrade}


# The current models map these columns from later revisions on: `User` from 4f8324236e1e,
# `Membership` from 37bba4c7658e. A test that runs application code below those revisions
# adds them first and drops them before an upgrade adds them.
_LATER_COLUMNS = (
    ("users", "password_change_required_at"),
    ("users", "terms_accepted_at"),
    ("memberships", "worksheets_released_at"),
    ("memberships", "owner_offer_expires_at"),
    ("memberships", "invitation_email_due_at"),
)
# `BoardCard` maps its event and tab columns from b4d98e6f9fc5 on.
_LATER_CARD_COLUMNS = (
    ("event_id", "uuid"),
    ("in_kanban", "boolean NOT NULL DEFAULT false"),
    ("in_gantt", "boolean NOT NULL DEFAULT false"),
    ("in_calendar", "boolean NOT NULL DEFAULT false"),
)
# `Field` maps `added_by_department_id` and record reads join `calculated_values`, both from
# c28d2ddb1bd8. The stub table stays empty, so reads see no calculated values.
_LATER_FIELD_COLUMN = ("fields", "added_by_department_id", "uuid")
_LATER_ORGANIZATION_COLUMNS = (
    ("users", "terms_version", "varchar(50)"),
    ("memberships", "former_email", "varchar(320)"),
    ("memberships", "former_name", "varchar(200)"),
    ("identity_sessions", "ended_org_ids", "uuid[] NOT NULL DEFAULT '{}'"),
)
_LATER_CALCULATED_TABLE = """
CREATE TABLE IF NOT EXISTS public.calculated_values (
    org_id uuid NOT NULL, record_id uuid NOT NULL, field_id uuid NOT NULL, value jsonb,
    computed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, record_id, field_id)
)
"""
_LATER_GUARDS_TABLE = """
CREATE TABLE IF NOT EXISTS public.module_guards (
    id uuid PRIMARY KEY, org_id uuid NOT NULL, module_id uuid NOT NULL,
    added_by_department_id uuid, name varchar(120) NOT NULL, kind varchar(20) NOT NULL,
    severity varchar(10) NOT NULL, match varchar(3) NOT NULL DEFAULT 'all',
    conditions jsonb NOT NULL, required_field_id uuid, message varchar(200) NOT NULL,
    enabled boolean NOT NULL DEFAULT true, repair jsonb, position integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz, is_deleted boolean NOT NULL DEFAULT false, performed_by uuid
)
"""
_LATER_AUTOMATIONS_TABLE = """
CREATE TABLE IF NOT EXISTS public.automations (
    id uuid PRIMARY KEY, org_id uuid NOT NULL, module_id uuid NOT NULL,
    added_by_department_id uuid, name varchar(120) NOT NULL,
    enabled boolean NOT NULL DEFAULT false, enabled_by uuid,
    when_kind varchar(24) NOT NULL, when_field_id uuid, when_condition jsonb,
    match varchar(3) NOT NULL DEFAULT 'all', conditions jsonb NOT NULL DEFAULT '[]'::jsonb,
    actions jsonb NOT NULL, repair jsonb, position integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz, is_deleted boolean NOT NULL DEFAULT false, performed_by uuid
)
"""
_LATER_AUTOMATION_RUNS_TABLE = """
CREATE TABLE IF NOT EXISTS public.automation_runs (
    id uuid PRIMARY KEY, org_id uuid NOT NULL, event_id uuid NOT NULL,
    automation_id uuid NOT NULL, record_id uuid NOT NULL, state varchar(16) NOT NULL,
    message varchar(500), summary jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
)
"""
_LATER_AUTOMATION_POSTS_TABLE = """
CREATE TABLE IF NOT EXISTS public.automation_posts (
    id uuid PRIMARY KEY, org_id uuid NOT NULL, run_id uuid NOT NULL,
    action_index integer NOT NULL, conversation_id uuid NOT NULL, author_id uuid NOT NULL,
    client_key uuid NOT NULL, body text NOT NULL,
    state varchar(16) NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(), message_id uuid,
    failure varchar(500), created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
)
"""


_LATER_LICENSE_TABLE = """
CREATE TABLE IF NOT EXISTS public.installation_licenses (
    id uuid PRIMARY KEY, singleton_key boolean NOT NULL DEFAULT true,
    license_text text NOT NULL, imported_at timestamptz NOT NULL, seen_through date NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz, is_deleted boolean NOT NULL DEFAULT false, performed_by uuid
)
"""


def add_later_user_column(owner: Engine) -> None:
    """Let the current `User` and `Membership` models load rows at an older revision.

    The current app also reads the installation's license row (edition gates), so an empty
    `installation_licenses` table stands in for the later revision that creates it.
    """
    with owner.begin() as connection:
        for table, column in _LATER_COLUMNS:
            connection.execute(
                text(f"ALTER TABLE public.{table} ADD COLUMN {column} timestamptz")
            )
        connection.execute(text(_LATER_LICENSE_TABLE))
        for table, column, kind in (_LATER_FIELD_COLUMN, *_LATER_ORGANIZATION_COLUMNS):
            connection.execute(text(f"ALTER TABLE public.{table} ADD COLUMN {column} {kind}"))
        for column, kind in _LATER_CARD_COLUMNS:
            connection.execute(text(f"ALTER TABLE public.board_cards ADD COLUMN {column} {kind}"))
        connection.execute(text(_LATER_CALCULATED_TABLE))
        connection.execute(text(_LATER_GUARDS_TABLE))
        connection.execute(text(_LATER_AUTOMATIONS_TABLE))
        connection.execute(text(_LATER_AUTOMATION_RUNS_TABLE))
        connection.execute(text(_LATER_AUTOMATION_POSTS_TABLE))


def drop_later_user_column(owner: Engine) -> None:
    """Undo `add_later_user_column` before the upgrade that adds the columns."""
    with owner.begin() as connection:
        connection.execute(text("DROP TABLE IF EXISTS public.installation_licenses"))
        connection.execute(text("DROP TABLE IF EXISTS public.automation_posts"))
        connection.execute(text("DROP TABLE IF EXISTS public.automation_runs"))
        connection.execute(text("DROP TABLE IF EXISTS public.automations"))
        connection.execute(text("DROP TABLE IF EXISTS public.module_guards"))
        connection.execute(text("DROP TABLE IF EXISTS public.calculated_values"))
        for table, column, _kind in (_LATER_FIELD_COLUMN, *_LATER_ORGANIZATION_COLUMNS):
            connection.execute(
                text(f"ALTER TABLE public.{table} DROP COLUMN IF EXISTS {column}")
            )
        for column, _kind in _LATER_CARD_COLUMNS:
            connection.execute(
                text(f"ALTER TABLE public.board_cards DROP COLUMN IF EXISTS {column}")
            )
        for table, column in _LATER_COLUMNS:
            connection.execute(
                text(f"ALTER TABLE public.{table} DROP COLUMN IF EXISTS {column}")
            )


def guarded_migration_environment() -> dict[str, str]:
    runtime_url = os.getenv("TEST_DATABASE_URL", "")
    owner_url = os.getenv("MIGRATION_DATABASE_URL", "")
    _guard_integration_database(runtime_url)
    _guard_integration_database(owner_url)
    return {**os.environ, "SLATEOPS_ENV_SOURCE": "process"}


@contextmanager
def _process_environment(environment: dict[str, str]) -> Iterator[None]:
    """Give env.py exactly the environment a child process would have received."""
    saved = dict(os.environ)
    os.environ.clear()
    os.environ.update(environment)
    try:
        yield
    finally:
        os.environ.clear()
        os.environ.update(saved)


@contextmanager
def _alembic_console() -> Iterator[None]:
    """Keep the child's ``Running upgrade ...`` lines on stderr.

    The config has no ini file, so env.py skips ``logging.fileConfig``; in this process that
    call would disable every logger that other tests already created.
    """
    logger = logging.getLogger("alembic")
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(logging.Formatter(_LOG_FORMAT))
    level = logger.level
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    try:
        yield
    finally:
        logger.removeHandler(handler)
        logger.setLevel(level)


def run_alembic(environment: dict[str, str], operation: str, revision: str | None = None) -> None:
    """Run ``alembic upgrade|downgrade <revision>`` or ``alembic check``."""
    config = Config()
    config.set_main_option("script_location", _SCRIPT_LOCATION)
    call: Callable[[], object]
    if operation == "check" and revision is None:
        arguments = [operation]
        call = partial(command.check, config)
    elif operation in _REVISION_COMMANDS and revision is not None:
        arguments = [operation, revision]
        call = partial(_REVISION_COMMANDS[operation], config, revision)
    else:
        raise ValueError(f"Unsupported Alembic call: {operation} {revision}")
    try:
        with _process_environment(environment), _alembic_console():
            call()
    except Exception as error:
        raise subprocess.CalledProcessError(
            1, [sys.executable, "-m", "alembic", *arguments], stderr=str(error)
        ) from error


class MigratedDatabase(NamedTuple):
    environment: dict[str, str]
    engine: Engine


@contextmanager
def migrated_database(start: str | None = None) -> Iterator[MigratedDatabase]:
    """The database at revision `start`, or at the head without one.

    It goes back to the head afterwards, where Alembic must find no difference from the models.
    """
    environment = guarded_migration_environment()
    [head] = alembic_heads()
    dispose_process_engines()
    engine = guarded_create_engine(os.environ["MIGRATION_DATABASE_URL"], poolclass=NullPool)
    try:
        if start is not None:
            run_alembic(environment, "downgrade", start)
        yield MigratedDatabase(environment, engine)
    finally:
        run_alembic(environment, "upgrade", head)
        run_alembic(environment, "check")
        engine.dispose()


@contextmanager
def migration_statements() -> Iterator[list[str]]:
    """Each statement that any engine runs, as Alembic opens its own."""
    seen: list[str] = []

    def record(_conn, _cursor, statement, _parameters, _context, _executemany) -> None:
        seen.append(statement.strip())

    event.listen(Engine, "before_cursor_execute", record)
    try:
        yield seen
    finally:
        event.remove(Engine, "before_cursor_execute", record)
