"""U2: the provenance check, the cascade, and row security on calculated_values (PostgreSQL).

These run only against the runner-owned disposable stack at the current Alembic head.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError
from uuid6 import uuid7

from app.core.database.organization_scope import apply_connection_scope
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record
from tests.conftest import guarded_create_engine

pytestmark = pytest.mark.integration


def _calculated_values_table() -> Any:
    from app.systems.sandbox.calculated.models import CalculatedValue

    return CalculatedValue.__table__


@dataclass(frozen=True)
class _World:
    owner: Engine
    runtime: Engine
    first: UUID
    second: UUID
    first_department: UUID
    first_module: UUID
    first_other_module: UUID
    second_module: UUID
    first_record: UUID
    second_record: UUID
    first_field: UUID
    second_field: UUID


@pytest.fixture
def world() -> Iterator[_World]:
    owner = guarded_create_engine(os.environ["MIGRATION_DATABASE_URL"])
    runtime = guarded_create_engine(os.environ["TEST_DATABASE_URL"])
    first, second = uuid7(), uuid7()
    first_department, second_department = uuid7(), uuid7()
    first_module, first_other_module, second_module = uuid7(), uuid7(), uuid7()
    first_record, second_record = uuid7(), uuid7()
    first_field, second_field = uuid7(), uuid7()
    with owner.begin() as connection:
        for org_id, department_id, department_name in (
            (first, first_department, "Provenance A"),
            (second, second_department, "Provenance B"),
        ):
            connection.execute(WorkspaceProfile.__table__.insert().values(
                id=org_id, slug=f"calculated-{org_id}", display_name="Calculated",
                timezone="UTC", locale="en-US",
            ))
            connection.execute(Department.__table__.insert().values(
                id=department_id, org_id=org_id, department_name=department_name,
            ))
        for module_id, org_id, department_id in (
            (first_module, first, first_department),
            (first_other_module, first, first_department),
            (second_module, second, second_department),
        ):
            connection.execute(Module.__table__.insert().values(
                id=module_id, org_id=org_id, department_id=department_id,
                module_name=f"Module {module_id.hex}",
            ))
        for field_id, org_id, module_id in (
            (first_field, first, first_module),
            (second_field, second, second_module),
        ):
            connection.execute(Field.__table__.insert().values(
                id=field_id, org_id=org_id, module_id=module_id, name="Amount",
                type="number", position=0,
            ))
        for record_id, org_id, module_id in (
            (first_record, first, first_module),
            (second_record, second, second_module),
        ):
            connection.execute(Record.__table__.insert().values(
                id=record_id, org_id=org_id, module_id=module_id, data={},
            ))
        table = _calculated_values_table()
        for org_id, record_id, field_id, value in (
            (first, first_record, first_field, {"n": 1}),
            (second, second_record, second_field, {"n": 2}),
        ):
            connection.execute(table.insert().values(
                org_id=org_id, record_id=record_id, field_id=field_id, value=value,
            ))
    try:
        yield _World(
            owner=owner,
            runtime=runtime,
            first=first,
            second=second,
            first_department=first_department,
            first_module=first_module,
            first_other_module=first_other_module,
            second_module=second_module,
            first_record=first_record,
            second_record=second_record,
            first_field=first_field,
            second_field=second_field,
        )
    finally:
        with owner.begin() as connection:
            for table_name in ("calculated_values", "records", "fields", "modules", "departments"):
                connection.execute(
                    text(f"DELETE FROM public.{table_name} WHERE org_id IN (:first, :second)"),
                    {"first": first, "second": second},
                )
            connection.execute(
                text("DELETE FROM public.organizations WHERE id IN (:first, :second)"),
                {"first": first, "second": second},
            )
        owner.dispose()
        runtime.dispose()


def test_provenance_is_refused_on_a_plain_field(world: _World) -> None:
    with pytest.raises(IntegrityError, match="violates check constraint"):
        with world.owner.begin() as connection:
            connection.execute(Field.__table__.insert().values(
                id=uuid7(), org_id=world.first, module_id=world.first_module,
                name="Plain provenance", type="text", position=1,
                added_by_department_id=world.first_department,
            ))


def test_provenance_is_allowed_on_calculated_and_relationship_fields(world: _World) -> None:
    with world.owner.begin() as connection:
        connection.execute(Field.__table__.insert().values(
            id=uuid7(), org_id=world.first, module_id=world.first_module,
            name="Calculated provenance", type="calculated", position=2,
            added_by_department_id=world.first_department,
        ))
        connection.execute(Field.__table__.insert().values(
            id=uuid7(), org_id=world.first, module_id=world.first_module,
            name="Link provenance", type="relationship", position=3,
            relationship_target_module_id=world.first_other_module,
            relationship_multiple_targets=False, relationship_multiple_sources=False,
            required=False, config={},
            added_by_department_id=world.first_department,
        ))
        stored = connection.scalar(
            text(
                "SELECT count(*) FROM public.fields WHERE org_id = :org_id "
                "AND added_by_department_id IS NOT NULL"
            ),
            {"org_id": world.first},
        )
    assert stored == 2


def test_deleting_a_record_cascades_its_calculated_values(world: _World) -> None:
    with world.owner.begin() as connection:
        before = connection.scalar(
            text("SELECT count(*) FROM public.calculated_values WHERE record_id = :record_id"),
            {"record_id": world.first_record},
        )
        assert before == 1
        connection.execute(
            text("DELETE FROM public.records WHERE id = :record_id"),
            {"record_id": world.first_record},
        )
        after = connection.scalar(
            text("SELECT count(*) FROM public.calculated_values WHERE record_id = :record_id"),
            {"record_id": world.first_record},
        )
    assert after == 0


def test_calculated_values_hides_another_organization(world: _World) -> None:
    with world.owner.connect() as connection:
        assert connection.scalar(text(
            "SELECT relrowsecurity FROM pg_class "
            "WHERE oid = 'public.calculated_values'::regclass"
        ))
        connection.rollback()
    with world.runtime.connect() as connection:
        apply_connection_scope(connection, world.first)
        visible = set(connection.scalars(
            text(
                "SELECT field_id FROM public.calculated_values "
                "WHERE org_id IN (:first, :second)"
            ),
            {"first": world.first, "second": world.second},
        ))
        connection.rollback()
    assert visible == {world.first_field}


def test_computed_at_defaults_on_the_server(world: _World) -> None:
    with world.owner.connect() as connection:
        computed_at = connection.scalar(
            text(
                "SELECT computed_at FROM public.calculated_values "
                "WHERE org_id = :org_id AND record_id = :record_id"
            ),
            {"org_id": world.first, "record_id": world.first_record},
        )
        connection.rollback()
    assert computed_at is not None
