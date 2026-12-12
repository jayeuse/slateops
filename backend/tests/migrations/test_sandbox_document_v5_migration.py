"""The version 5 revision strips triggers and scenarios and keeps everything else (D-T2)."""

import importlib
import json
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

PREVIOUS = "968132767293"
REVISION = importlib.import_module(
    "migrations.versions.19c98a14fa93_sandbox_document_version_5_drops_"
)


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


_V4_DOCUMENT = {
    "kind": "slateops-sandbox",
    "schemaVersion": 4,
    "design": {
        "departments": [{"id": "operations", "name": "Operations", "closed": False}],
        "modules": [
            {
                "id": "requests",
                "departmentId": "operations",
                "name": "Requests",
                "closed": False,
                "fields": [
                    {
                        "id": "priority",
                        "name": "Priority",
                        "type": "Text",
                        "required": False,
                        "closed": False,
                        "config": {"kind": "text", "defaultValue": ""},
                    }
                ],
            }
        ],
        "relationships": [],
        "layout": {"operations": {"x": 0, "y": 0, "width": 200, "height": 200}},
    },
    "triggers": [
        {
            "id": "triage",
            "name": "Triage",
            "enabled": True,
            "priority": 0,
            "trigger": {"kind": "record-created", "moduleId": "requests"},
            "conditionGroup": {"operator": "all", "conditions": []},
            "actions": [
                {
                    "id": "notice",
                    "kind": "notification",
                    "message": "Triage the request",
                }
            ],
        }
    ],
    "scenarios": [
        {
            "id": "example",
            "name": "Example",
            "records": [
                {"id": "record-1", "moduleId": "requests", "values": {"priority": "High"}}
            ],
            "links": [],
        }
    ],
}


def _seed(connection, org_id, document_id, version_id) -> None:
    connection.execute(
        text(
            "INSERT INTO public.organizations (id, slug, display_name, timezone, locale) "
            "VALUES (:id, :slug, :name, 'UTC', 'en')"
        ),
        {"id": org_id, "slug": f"org-{org_id.hex[:8]}", "name": "Migration org"},
    )
    payload = json.dumps(_V4_DOCUMENT, sort_keys=True, separators=(",", ":"))
    connection.execute(
        text(
            "INSERT INTO public.sandbox_documents "
            "(id, org_id, singleton_key, schema_version, revision, document, content_hash, "
            "byte_count) VALUES (:id, :org_id, true, 4, 1, CAST(:document AS jsonb), "
            ":hash, :bytes)"
        ),
        {
            "id": document_id,
            "org_id": org_id,
            "document": payload,
            "hash": "0" * 64,
            "bytes": len(payload.encode()),
        },
    )
    connection.execute(
        text(
            "INSERT INTO public.sandbox_versions (id, org_id, document_id, sequence, kind, "
            "label, source_document_revision, snapshot, content_hash, byte_count) "
            "VALUES (:id, :org_id, :document_id, 1, 'checkpoint', 'Seed', 1, "
            "CAST(:snapshot AS jsonb), :hash, :bytes)"
        ),
        {
            "id": version_id,
            "org_id": org_id,
            "document_id": document_id,
            "snapshot": payload,
            "hash": "0" * 64,
            "bytes": len(payload.encode()),
        },
    )


def _read(connection, document_id, version_id) -> tuple[dict, int, dict]:
    row = connection.execute(
        text(
            "SELECT document, schema_version FROM public.sandbox_documents WHERE id = :id"
        ),
        {"id": document_id},
    ).one()
    snapshot = connection.execute(
        text("SELECT snapshot FROM public.sandbox_versions WHERE id = :id"),
        {"id": version_id},
    ).scalar_one()
    return row[0], row[1], snapshot


def test_upgrade_strips_only_triggers_and_scenarios_and_stamps_version_5(
    migration: _Migration,
) -> None:
    environment, engine = migration.environment, migration.engine
    [head] = alembic_heads()
    assert head != PREVIOUS

    run_alembic(environment, "downgrade", PREVIOUS)
    org_id, document_id, version_id = uuid7(), uuid7(), uuid7()
    with engine.begin() as connection:
        _seed(connection, org_id, document_id, version_id)
        before_document, before_column, before_snapshot = _read(
            connection, document_id, version_id
        )
    assert before_column == 4

    try:
        run_alembic(environment, "upgrade", head)

        with engine.connect() as connection:
            document, column, snapshot = _read(connection, document_id, version_id)
            checks = dict(
                connection.execute(
                    text(
                        "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
                        "WHERE conrelid IN ('public.sandbox_documents'::regclass, "
                        "'public.sandbox_versions'::regclass) AND conname LIKE "
                        "'%schema_version%'"
                    )
                ).all()
            )
        assert column == 5
        expected_document = {
            key: value for key, value in before_document.items() if key not in {"triggers", "scenarios"}
        } | {"schemaVersion": 5}
        expected_snapshot = {
            key: value for key, value in before_snapshot.items() if key not in {"triggers", "scenarios"}
        } | {"schemaVersion": 5}
        assert document == expected_document
        assert snapshot == expected_snapshot
        assert checks == {
            "ck_sandbox_documents_schema_version": "CHECK ((schema_version = 5))",
            "ck_sandbox_versions_schema_version": (
                "CHECK (((snapshot ->> 'schemaVersion'::text) = '5'::text))"
            ),
        }
        run_alembic(environment, "check")

        run_alembic(environment, "downgrade", PREVIOUS)
        with engine.connect() as connection:
            document, column, snapshot = _read(connection, document_id, version_id)
        assert column == 4
        assert document == {
            key: value for key, value in before_document.items() if key not in {"triggers", "scenarios"}
        } | {"schemaVersion": 4}
        assert snapshot == {
            key: value for key, value in before_snapshot.items() if key not in {"triggers", "scenarios"}
        } | {"schemaVersion": 4}
    finally:
        with engine.begin() as connection:
            connection.execute(
                text("DELETE FROM public.sandbox_versions WHERE id = :id"), {"id": version_id}
            )
            connection.execute(
                text("DELETE FROM public.sandbox_documents WHERE id = :id"), {"id": document_id}
            )
            connection.execute(
                text("DELETE FROM public.organizations WHERE id = :id"), {"id": org_id}
            )
