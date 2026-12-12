"""The T6 revision drops the trigger tables and renames the queue to record_events (D-T7).

The queue keeps its rows through the rename, with its RLS policy, grants, and
storage parameters; ``automation_runs.event_id`` follows it. The health signal
row moves to the ``automations`` key. The downgrade reverses the renames and
recreates the dropped tables empty.
"""

import os
from collections.abc import Iterator
from dataclasses import dataclass

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.pool import NullPool
from uuid6 import uuid7

from tests.conftest import alembic_heads, guarded_create_engine
from tests.database_pool import dispose_process_engines
from tests.operations.migration_support import guarded_migration_environment, run_alembic

pytestmark = pytest.mark.integration

PREVIOUS = "19c98a14fa93"
DROPPED = (
    "record_triggers",
    "record_trigger_conditions",
    "record_trigger_actions",
    "record_trigger_runs",
    "sandbox_test_runs",
)
QUEUE_TABLE = {
    "autovacuum_vacuum_scale_factor": "0.02",
    "autovacuum_analyze_scale_factor": "0.01",
    "autovacuum_vacuum_insert_scale_factor": "0.02",
}


@dataclass(frozen=True)
class _Migration:
    environment: dict[str, str]
    engine: Engine


@pytest.fixture
def migration() -> Iterator[_Migration]:
    """The test starts at the head and hands the database back at the head."""

    environment = guarded_migration_environment()
    [head] = alembic_heads()
    dispose_process_engines()
    engine = guarded_create_engine(os.environ["MIGRATION_DATABASE_URL"], poolclass=NullPool)
    try:
        yield _Migration(environment, engine)
    finally:
        run_alembic(environment, "upgrade", head)
        engine.dispose()


def _seed(connection, org_id, module_id, record_id, event_id, run_id) -> None:
    connection.execute(
        text(
            "INSERT INTO public.organizations (id, slug, display_name, timezone, locale) "
            "VALUES (:id, :slug, :name, 'UTC', 'en')"
        ),
        {"id": org_id, "slug": f"org-{org_id.hex[:8]}", "name": "Migration org"},
    )
    connection.execute(
        text(
            "INSERT INTO public.departments (id, org_id, department_name) "
            "VALUES (:id, :org_id, 'Queue')"
        ),
        {"id": uuid7(), "org_id": org_id},
    )
    department_id = connection.execute(
        text("SELECT id FROM public.departments WHERE org_id = :org_id"),
        {"org_id": org_id},
    ).scalar_one()
    connection.execute(
        text(
            "INSERT INTO public.modules (id, org_id, department_id, module_name) "
            "VALUES (:id, :org_id, :department_id, 'Requests')"
        ),
        {"id": module_id, "org_id": org_id, "department_id": department_id},
    )
    connection.execute(
        text(
            "INSERT INTO public.records (id, org_id, module_id, data) "
            "VALUES (:id, :org_id, :module_id, '{}'::jsonb)"
        ),
        {"id": record_id, "org_id": org_id, "module_id": module_id},
    )
    connection.execute(
        text(
            "INSERT INTO public.record_trigger_events (id, org_id, record_id, module_id, "
            "event_kind, changed_field_ids, values, previous_values, depth, action_budget, "
            "state, attempt_count, next_attempt_at) "
            "VALUES (:id, :org_id, :record_id, :module_id, 'record-created', '[]'::jsonb, "
            "'{\"title\": \"REQ-1\"}'::jsonb, '{}'::jsonb, 0, 100, 'succeeded', 1, now())"
        ),
        {"id": event_id, "org_id": org_id, "record_id": record_id, "module_id": module_id},
    )
    connection.execute(
        text(
            "INSERT INTO public.automations (id, org_id, module_id, name, when_kind, "
            "match, conditions, actions, position) VALUES (:id, :org_id, :module_id, "
            "'Set status', 'record-created', 'all', '[]'::jsonb, "
            "'[{\"kind\": \"set_field\"}]'::jsonb, 0)"
        ),
        {"id": uuid7(), "org_id": org_id, "module_id": module_id},
    )
    automation_id = connection.execute(
        text("SELECT id FROM public.automations WHERE org_id = :org_id"),
        {"org_id": org_id},
    ).scalar_one()
    connection.execute(
        text(
            "INSERT INTO public.automation_runs (id, org_id, event_id, automation_id, "
            "record_id, state, summary) VALUES (:id, :org_id, :event_id, :automation_id, "
            ":record_id, 'succeeded', '[]'::jsonb)"
        ),
        {
            "id": run_id,
            "org_id": org_id,
            "event_id": event_id,
            "automation_id": automation_id,
            "record_id": record_id,
        },
    )
    connection.execute(
        text(
            "INSERT INTO public.sandbox_bindings (id, org_id, kind, sandbox_id, module_id) "
            "VALUES (:id, :org_id, 'module', 'requests', :module_id)"
        ),
        {"id": uuid7(), "org_id": org_id, "module_id": module_id},
    )


def _event_row(connection, table: str, event_id):
    return connection.execute(
        text(
            f"SELECT event_kind, changed_field_ids, values, previous_values, automation_id, "
            f"depth, action_budget, state, attempt_count, root_event_id, schedule_key, "
            f"record_id, module_id FROM public.{table} WHERE id = :id"
        ),
        {"id": event_id},
    ).one()


def test_upgrade_renames_the_queue_and_keeps_its_rows_and_security(
    migration: _Migration,
) -> None:
    environment, engine = migration.environment, migration.engine
    [head] = alembic_heads()
    assert head != PREVIOUS

    run_alembic(environment, "downgrade", PREVIOUS)
    org_id, module_id, record_id, event_id, run_id = (uuid7() for _ in range(5))
    with engine.begin() as connection:
        _seed(connection, org_id, module_id, record_id, event_id, run_id)
        before = _event_row(connection, "record_trigger_events", event_id)

    try:
        run_alembic(environment, "upgrade", head)

        with engine.connect() as connection:
            missing = connection.execute(
                text(
                    "SELECT relname FROM pg_class WHERE relname = ANY(:tables)"
                ),
                {"tables": sorted((*DROPPED, "record_trigger_events"))},
            ).all()
            assert missing == []
            tables = connection.execute(
                text("SELECT to_regclass('public.record_events') IS NOT NULL")
            ).scalar_one()
            assert tables is True
            after = _event_row(connection, "record_events", event_id)
            assert tuple(after) == tuple(before)
            security = connection.execute(
                text(
                    "SELECT relrowsecurity, relforcerowsecurity FROM pg_class "
                    "WHERE relname = 'record_events'"
                )
            ).one()
            assert tuple(security) == (True, False)
            policies = connection.execute(
                text(
                    "SELECT policyname, roles::text FROM pg_policies "
                    "WHERE tablename = 'record_events'"
                )
            ).all()
            assert policies == [("organization_rows", "{slateops_app}")]
            grants = connection.execute(
                text(
                    "SELECT privilege_type FROM information_schema.role_table_grants "
                    "WHERE table_name = 'record_events' AND grantee = 'slateops_app' "
                    "ORDER BY 1"
                )
            ).all()
            assert [row[0] for row in grants] == ["DELETE", "INSERT", "SELECT", "UPDATE"]
            params = connection.execute(
                text("SELECT reloptions FROM pg_class WHERE relname = 'record_events'")
            ).scalar_one()
            assert dict(option.split("=", 1) for option in params) == QUEUE_TABLE
            run_join = connection.execute(
                text(
                    "SELECT r.state FROM public.automation_runs AS r "
                    "JOIN public.record_events AS e ON e.org_id = r.org_id "
                    "AND e.id = r.event_id WHERE r.id = :id"
                ),
                {"id": run_id},
            ).scalar_one()
            assert run_join == "succeeded"
            fk = connection.execute(
                text(
                    "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                    "WHERE conname = 'fk_automation_runs_event_id_record_events'"
                )
            ).scalar_one()
            assert "REFERENCES record_events(org_id, id)" in fk
            subject = connection.execute(
                text(
                    "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                    "WHERE conrelid = 'public.record_events'::regclass "
                    "AND conname = 'ck_record_events_subject'"
                )
            ).scalar_one()
            assert "'schedule'::text) AND (automation_id IS NULL)" in subject
            keys = connection.execute(
                text("SELECT key FROM public.system_health_signals ORDER BY key")
            ).all()
            assert [row[0] for row in keys] == [
                "automations", "comms_jobs", "email_accepted", "email_failed",
                "provider_signout", "report_scheduling",
            ]
            kind_check = connection.execute(
                text(
                    "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                    "WHERE conrelid = 'public.sandbox_bindings'::regclass "
                    "AND conname = 'ck_sandbox_bindings_kind'"
                )
            ).scalar_one()
            assert "'trigger'" not in kind_check
            columns = connection.execute(
                text(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_name = 'sandbox_bindings'"
                )
            ).all()
            assert "trigger_id" not in {row[0] for row in columns}
            binding = connection.execute(
                text(
                    "SELECT kind FROM public.sandbox_bindings WHERE org_id = :org_id"
                ),
                {"org_id": org_id},
            ).scalar_one()
            assert binding == "module"
        run_alembic(environment, "check")

        run_alembic(environment, "downgrade", PREVIOUS)
        with engine.connect() as connection:
            back = connection.execute(
                text(
                    "SELECT to_regclass('public.record_trigger_events') IS NOT NULL, "
                    "to_regclass('public.record_events') IS NULL"
                )
            ).one()
            assert tuple(back) == (True, True)
            restored = _event_row(connection, "record_trigger_events", event_id)
            assert tuple(restored) == tuple(before)
            columns = connection.execute(
                text(
                    "SELECT is_nullable FROM information_schema.columns "
                    "WHERE table_name = 'record_trigger_events' "
                    "AND column_name = 'scheduled_trigger_id'"
                )
            ).scalar_one()
            assert columns == "YES"
            recreated = connection.execute(
                text("SELECT relname FROM pg_class WHERE relname = ANY(:tables)"),
                {"tables": sorted(DROPPED)},
            ).all()
            assert sorted(row[0] for row in recreated) == sorted(DROPPED)
            keys = connection.execute(
                text(
                    "SELECT key FROM public.system_health_signals "
                    "WHERE key IN ('automations', 'record_triggers')"
                )
            ).all()
            assert [row[0] for row in keys] == ["record_triggers"]
    finally:
        with engine.begin() as connection:
            for table in ("automation_runs", "automations"):
                connection.execute(
                    text(f"DELETE FROM public.{table} WHERE org_id = :org_id"),
                    {"org_id": org_id},
                )
            queue = connection.execute(
                text(
                    "SELECT relname FROM pg_class WHERE relname IN "
                    "('record_trigger_events', 'record_events')"
                )
            ).all()
            for (table,) in queue:
                connection.execute(
                    text(f"DELETE FROM public.{table} WHERE org_id = :org_id"),
                    {"org_id": org_id},
                )
            for table in (
                "records",
                "sandbox_bindings",
                "modules",
                "departments",
            ):
                connection.execute(
                    text(f"DELETE FROM public.{table} WHERE org_id = :org_id"),
                    {"org_id": org_id},
                )
            connection.execute(
                text("DELETE FROM public.organizations WHERE id = :id"), {"id": org_id}
            )
