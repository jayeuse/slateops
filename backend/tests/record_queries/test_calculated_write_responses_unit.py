"""Write responses carry the stored calculated values (spec 3.5, AC-3).

Create, edit, restore and each batch item return a ``RecordResponse`` whose
``calculated`` must hold what the write's ``settle_records`` stored in the same
transaction, read with the read path's one-query helper.  The schema default
``{}`` would blank the frontend cell after an in-place Salary edit.

Route-level units on a mock session, the pattern of
``tests/catalog/test_record_request_reads.py``: the seam is stubbed at each
router binding and writes one value row, and the route must read it back.  The
real seam and its transaction are proven in PostgreSQL by
``tests/calculated/test_settle_hooks_integration.py``.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock, Mock
from uuid import UUID

import pytest
from fastapi import Response
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.access.users.models import Membership
from app.systems.sandbox.calculated import settle as settle_module
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records import batch_router
from app.systems.sandbox.records import router as records_router
from app.systems.sandbox.records.batch_router import batch_update_records
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.router import create_record, restore_record, update_record
from app.systems.sandbox.records.schemas import (
    RecordBatchItem,
    RecordBatchUpdate,
    RecordCreate,
    RecordUpdate,
)
from tests.catalog.field_record_support import make_field, make_module
from tests.rbac.support import make_user

# The canonical decimal string a value row holds (``fields.validation`` storage shape).
SETTLED_VALUE = "17750"


class _Rows(list[Any]):
    def all(self) -> list[Any]:
        return list(self)


def _persist(record: Record, *, deleted: bool = False) -> None:
    now = datetime.now(UTC)
    if record.id is None:
        record.id = uuid7()
        record.created_at = now
    record.updated_at = now
    record.is_deleted = deleted
    record.deleted_at = now if deleted else None
    record.performed_by = None


@dataclass
class World:
    """The module under a stubbed seam: what the seam wrote, the routes must return."""

    module: Module
    salary: Field
    take_home: Field
    actor: Any
    membership: Any
    written: list[tuple[UUID | None, UUID, str]] = field(default_factory=list)

    @property
    def salary_key(self) -> str:
        return str(self.salary.id)

    @property
    def expected(self) -> dict[str, str]:
        return {str(self.take_home.id): SETTLED_VALUE}


@pytest.fixture
def world(monkeypatch: pytest.MonkeyPatch) -> World:
    module = make_module()
    salary = make_field(module.id, FieldType.NUMBER)
    salary.name = "Salary"
    take_home = make_field(
        module.id,
        FieldType.CALCULATED,
        config={
            "expression": f"{{f:{salary.id}}} * 1",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    take_home.name = "Take-home pay"
    for item in (salary, take_home):
        item.org_id = uuid7()
    module.org_id = salary.org_id
    actor, membership = make_user("record_writer")
    built = World(
        module=module, salary=salary, take_home=take_home, actor=actor, membership=membership
    )

    def settle(_db: Session, changes: Any, *, cause: Any, loaded_fields: Any = ()) -> Any:
        """The seam's contract: one value row per changed record, in this transaction."""

        _ = cause
        for change in changes:
            built.written.append((change.record.id, take_home.id, SETTLED_VALUE))
        return SimpleNamespace(warnings=[])

    def module_fields(_db: Session, _module_id: UUID) -> list[Field]:
        return [salary, take_home]

    # The single routes reach the seam through the guard wrapper, which imports it at call
    # time; the batch route binds it by name.
    monkeypatch.setattr(settle_module, "settle_records", settle)
    monkeypatch.setattr(batch_router, "settle_records", settle)
    for binding in (records_router, batch_router):
        monkeypatch.setattr(binding, "_module_fields", module_fields)
    monkeypatch.setattr(
        batch_router, "require_fresh_module_access", lambda *_args, **_kwargs: actor
    )
    return built


def _database(world: World, record: Record | None) -> Mock:
    added: list[Any] = []
    db = Mock(spec=Session)
    db.info = {}  # a real Session.info is a dict; the lock helper keeps a marker in it
    db.dirty = set()
    # A real session persists the added rows at flush, assigning ids before the seam.
    db.add.side_effect = added.append
    db.flush.side_effect = lambda: [
        _persist(item) for item in added if isinstance(item, Record) and item.id is None
    ]
    db.get.side_effect = (
        lambda model, *_args, **_kwargs: world.module if model is Module else record
    )
    db.scalars.side_effect = lambda query: _Rows(
        # The actor's own membership row answers the bound-organization access check.
        [world.membership] if query.column_descriptions[0]["entity"] is Membership else []
    )
    db.execute.side_effect = lambda _query: list(world.written)
    db.refresh.side_effect = _persist
    db.begin_nested.return_value = MagicMock()  # the item savepoint context manager
    return db


def test_create_response_carries_the_value_the_seam_wrote(world: World) -> None:
    db = _database(world, None)

    response = create_record(
        RecordCreate(module_id=world.module.id, data={world.salary_key: 20000}), world.actor, db
    )

    assert response.calculated == world.expected


def test_update_response_carries_the_recomputed_value(world: World) -> None:
    record = Record(module_id=world.module.id, data={world.salary_key: 15000})
    _persist(record)
    db = _database(world, record)

    response = update_record(
        record.id,
        RecordUpdate(data={world.salary_key: 20000}),
        world.actor,
        db,
        if_match=record.updated_at.isoformat(),
    )

    assert response.calculated == world.expected


def test_restore_response_carries_the_stored_value(world: World) -> None:
    """S1 restore settles nothing; the response still carries the stored row (spec 3.5)."""

    record = Record(module_id=world.module.id, data={world.salary_key: 15000})
    _persist(record, deleted=True)
    world.written.append((record.id, world.take_home.id, SETTLED_VALUE))
    db = _database(world, record)

    response = restore_record(record.id, world.actor, db)

    assert response.calculated == world.expected


def test_batch_items_carry_the_value_their_savepoint_wrote(world: World) -> None:
    record = Record(module_id=world.module.id, data={world.salary_key: 15000})
    _persist(record)
    db = _database(world, record)

    response = batch_update_records(
        RecordBatchUpdate(
            module_id=world.module.id,
            items=[
                RecordBatchItem(
                    record_id=record.id,
                    revision=record.updated_at,
                    field_id=world.salary.id,
                    value=20000,
                )
            ],
        ),
        Response(),
        SimpleNamespace(user=world.actor, session_id=uuid7()),
        db,
    )

    updated = response.results[0]
    assert updated.status == "updated"
    assert updated.record.calculated == world.expected


def test_restore_response_settles_and_carries_recomputed_value(world: World) -> None:
    """N1: restore_record must call settle_records before building the response so a field
    added or edited while the record was deleted shows its value."""

    record = Record(module_id=world.module.id, data={world.salary_key: 15000})
    _persist(record, deleted=True)
    db = _database(world, record)

    response = restore_record(record.id, world.actor, db)

    assert response.calculated == world.expected
