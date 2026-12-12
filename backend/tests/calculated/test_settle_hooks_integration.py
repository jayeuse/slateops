"""U5a: every record write path settles formulas in its own transaction (PostgreSQL).

One test per hooked path proves the value row exists with the right value after the
write: create, edit, batch item, import row, and the automation runner's set-field.
Two more prove the seam's transaction boundary: a rolled-back write leaves no value
row, and delete or restore leaves the rows untouched (they are not hooked in S1).
References AC-3 (a Salary edit updates Take-home pay in the same save), D6 (stored
values recomputed in the same transaction) and D7 (a calculated value is always
live, never typed).

Run only on the runner-owned disposable stack. The focused command is:

    python3 scripts/run_tests.py backend section api --layer integration --match test_settle_hooks
"""

from __future__ import annotations

import importlib
from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.database import get_db
from app.main import app as application
from app.systems.access.users.models import User, UserRole
from app.systems.manage.audit.context import AUDIT_CONTEXT_KEY, AuditContext
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import _canonical_decimal
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.execution import claim_due_events
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent
from app.systems.sandbox.record_triggers.runner import execute_claim
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.router import create_record, update_record
from app.systems.sandbox.records.schemas import RecordCreate, RecordUpdate
from tests.live_session_support import with_live_session
from tests.rbac.support import add_department, add_module, add_user
from tests.record_versions import record_version

pytestmark = pytest.mark.integration

SETTLE_MODULE = "app.systems.sandbox.calculated.settle"


def _settle_api(name: str) -> Any:
    """Import the seam late so these tests collect before the implementation exists."""

    try:
        module = importlib.import_module(SETTLE_MODULE)
    except ModuleNotFoundError as error:
        pytest.fail(f"{SETTLE_MODULE} is missing: {error}", pytrace=False)
    value = getattr(module, name, None)
    if value is None:
        pytest.fail(f"{SETTLE_MODULE} must define {name}", pytrace=False)
    return value


def _stored(value: Decimal) -> str:
    """The JSON shape a record stores for a decimal (the exact storage helper)."""

    return _canonical_decimal(str(value), "value")


def _cause() -> Any:
    return SimpleNamespace(root_id=uuid7(), depth=0, budget=100)


def _value(db: Session, org_id: UUID, record_id: UUID, field_id: UUID) -> Any:
    row = db.get(CalculatedValue, (org_id, record_id, field_id))
    return None if row is None else row.value


@dataclass(frozen=True)
class _World:
    db: Session
    module: Module
    salary: Field
    tax: Field
    take_home: Field
    admin: User
    client: TestClient

    def take_home_value(self, record_id: UUID) -> Any:
        return _value(self.db, self.module.org_id, record_id, self.take_home.id)

    def create(self, salary: int = 15000, tax: int = 2250) -> dict[str, Any]:
        response = self.client.post(
            "/api/records",
            json={
                "module_id": str(self.module.id),
                "data": {str(self.salary.id): salary, str(self.tax.id): tax},
            },
        )
        assert response.status_code == 201, response.text
        return response.json()


@pytest.fixture
def world(integration_owner_db: Session) -> Iterator[_World]:
    db = integration_owner_db
    department = add_department(db)
    module = add_module(db, department)
    admin = add_user(db, "settle-admin", role=UserRole.ADMIN)
    salary = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Salary",
        type=FieldType.NUMBER,
        required=False,
        position=0,
        config={},
    )
    tax = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Tax",
        type=FieldType.NUMBER,
        required=False,
        position=1,
        config={},
    )
    db.add_all([salary, tax])
    db.flush()
    take_home = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Take-home pay",
        type=FieldType.CALCULATED,
        required=False,
        position=2,
        config={
            "expression": f"{{f:{salary.id}}} - {{f:{tax.id}}}",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    db.add(take_home)
    db.commit()

    app = FastAPI()
    # The registered production routes, without the process lifespan's workers.
    app.include_router(application.router)
    app.dependency_overrides[get_db] = lambda: db
    client = with_live_session(TestClient(app), db, admin)
    try:
        yield _World(
            db=db,
            module=module,
            salary=salary,
            tax=tax,
            take_home=take_home,
            admin=admin,
            client=client,
        )
    finally:
        client.close()


def test_create_writes_the_formula_value(world: _World) -> None:
    """AC-3/D6: a create writes Take-home pay in the same transaction."""

    row = world.create()

    assert world.take_home_value(UUID(row["id"])) == _stored(Decimal("12750"))


def test_edit_recomputes_in_the_same_save(world: _World) -> None:
    """AC-3: a Salary edit updates Take-home pay in the same save."""

    row = world.create()
    response = world.client.patch(
        f"/api/records/{row['id']}",
        json={"data": {**row["data"], str(world.salary.id): 20000}},
        headers={"If-Match": f'"{row["updated_at"]}"'},
    )

    assert response.status_code == 200, response.text
    assert world.take_home_value(UUID(row["id"])) == _stored(Decimal("17750"))


def test_write_responses_carry_the_recomputed_value(world: _World) -> None:
    """AC-3/spec 3.5: the create and edit bodies show the recomputed Take-home pay.

    The response's ``calculated`` must hold what the write's settle stored; the
    schema default ``{}`` would blank the cell after an in-place Salary edit.
    """

    row = world.create(salary=20000, tax=3000)
    assert row["calculated"] == {str(world.take_home.id): _stored(Decimal("17000"))}

    edited = world.client.patch(
        f"/api/records/{row['id']}",
        json={"data": {**row["data"], str(world.salary.id): 25000}},
        headers={"If-Match": f'"{row["updated_at"]}"'},
    )

    assert edited.status_code == 200, edited.text
    assert edited.json()["calculated"] == {str(world.take_home.id): _stored(Decimal("22000"))}


def test_batch_item_recomputes_inside_its_savepoint(world: _World) -> None:
    """Spec 4.2: the batch hook runs inside the item savepoint."""

    row = world.create()
    response = world.client.post(
        "/api/records/batch-update",
        json={
            "module_id": str(world.module.id),
            "items": [
                {
                    "record_id": row["id"],
                    "revision": row["updated_at"],
                    "field_id": str(world.salary.id),
                    "value": 18000,
                }
            ],
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["results"][0]["status"] == "updated"
    assert world.take_home_value(UUID(row["id"])) == _stored(Decimal("15750"))


def test_import_row_recomputes_per_row(world: _World) -> None:
    """Spec 4.2: the import hook runs per created row."""

    payload: dict[str, Any] = {
        "mode": "preview",
        "module_id": str(world.module.id),
        "headers": ["Salary", "Tax"],
        "mapping": [
            {"column_index": 0, "field_id": str(world.salary.id)},
            {"column_index": 1, "field_id": str(world.tax.id)},
        ],
        "rows": [{"row_number": 2, "cells": ["15000", "2250"]}],
        "defaults": {},
    }
    preview = world.client.post("/api/records/import", json=payload)
    assert preview.status_code == 200, preview.text
    digest = preview.json()["schema_digest"]

    imported = world.client.post(
        "/api/records/import",
        json={**payload, "mode": "import", "schema_digest": digest},
    )

    assert imported.status_code == 200, imported.text
    record_id = UUID(imported.json()["rows"][0]["record_id"])
    assert world.take_home_value(record_id) == _stored(Decimal("12750"))


def test_delete_and_restore_leave_values_untouched(world: _World) -> None:
    """Spec 4.2: delete and restore are not hooked in S1 (parents only, S2)."""

    row = world.create()
    record_id = UUID(row["id"])
    expected = _stored(Decimal("12750"))
    assert world.take_home_value(record_id) == expected

    assert world.client.delete(f"/api/records/{row['id']}").status_code == 204
    assert world.take_home_value(record_id) == expected

    restored = world.client.post(f"/api/records/{row['id']}/restore")
    assert restored.status_code == 200, restored.text
    assert world.take_home_value(record_id) == expected


def test_a_rolled_back_seam_leaves_no_value_row(world: _World) -> None:
    """D6: the seam writes through the caller's transaction, so a rollback removes the row."""

    settle_records = _settle_api("settle_records")
    RecordChange = _settle_api("RecordChange")
    record_id = uuid7()
    record = Record(
        id=record_id,
        org_id=world.module.org_id,
        module_id=world.module.id,
        data={str(world.salary.id): 15000, str(world.tax.id): 2250},
    )
    world.db.add(record)
    world.db.flush()

    settle_records(
        world.db,
        [RecordChange(record=record, previous_data=None)],
        cause=_cause(),
    )
    assert world.take_home_value(record_id) is not None

    world.db.rollback()

    assert world.take_home_value(record_id) is None


def _claim_field_change(db: Session) -> Any:
    for _pass in range(3):
        claims = claim_due_events(db)
        db.commit()
        for claim in claims:
            event = db.get(RecordTriggerEvent, claim.id)
            if event is not None and event.event_kind == "field-changed":
                return claim
            assert execute_claim(db, claim)
            db.commit()
    raise AssertionError("Expected a field-changed trigger event")


def test_automation_set_field_recomputes_after_the_run(integration_owner_db: Session) -> None:
    """Spec 4.2: the runner collects every changed record, then settles once for the event."""

    db = integration_owner_db
    department = add_department(db)
    module = add_module(db, department)
    admin = add_user(db, "settle-admin", role=UserRole.ADMIN)
    priority = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Priority",
        type=FieldType.TEXT,
        required=False,
        position=0,
        config={},
    )
    salary = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Salary",
        type=FieldType.NUMBER,
        required=False,
        position=1,
        config={},
    )
    tax = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Tax",
        type=FieldType.NUMBER,
        required=False,
        position=2,
        config={},
    )
    db.add_all([priority, salary, tax])
    db.flush()
    take_home = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Take-home pay",
        type=FieldType.CALCULATED,
        required=False,
        position=3,
        config={
            "expression": f"{{f:{salary.id}}} - {{f:{tax.id}}}",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    db.add(take_home)
    db.add(
        Automation(
            org_id=module.org_id,
            module_id=module.id,
            added_by_department_id=department.id,
            name="High priority sets salary",
            enabled=True,
            when_kind="field-changed",
            when_field_id=priority.id,
            match="all",
            conditions=[],
            actions=[
                {
                    "kind": "set_field",
                    "field_id": str(salary.id),
                    "value": {"literal": 5000},
                }
            ],
            position=0,
        )
    )
    db.commit()
    db.info[AUDIT_CONTEXT_KEY] = AuditContext(
        performed_by=admin.id,
        request_id=uuid7(),
        request_method="POST",
        request_path="/api/records",
    )

    record = create_record(
        RecordCreate(
            module_id=module.id,
            data={
                str(priority.id): "Low",
                str(salary.id): 1000,
                str(tax.id): 250,
            },
        ),
        admin,
        db,
    )
    db.commit()
    assert _value(db, module.org_id, record.id, take_home.id) == _stored(Decimal("750"))

    update_record(
        record.id,
        RecordUpdate(data={**record.data, str(priority.id): "High"}),
        admin,
        db,
        if_match=record_version(db, record.id),
    )
    db.commit()

    claim = _claim_field_change(db)
    assert execute_claim(db, claim)
    db.commit()

    changed = db.get(Record, record.id)
    assert changed is not None
    assert changed.data[str(salary.id)] == 5000
    assert _value(db, module.org_id, record.id, take_home.id) == _stored(Decimal("4750"))


def test_restore_settles_calculated_field_added_while_deleted(world: _World) -> None:
    """N1: restore_record must settle the restored record so a field added while deleted
    shows its computed value in both the database and the response."""

    row = world.create()
    record_id = UUID(row["id"])
    assert world.client.delete(f"/api/records/{row['id']}").status_code == 204

    bonus = Field(
        org_id=world.module.org_id,
        module_id=world.module.id,
        name="Bonus",
        type=FieldType.CALCULATED,
        required=False,
        position=3,
        config={
            "expression": f"{{f:{world.salary.id}}} * 2",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    world.db.add(bonus)
    world.db.commit()

    restored = world.client.post(f"/api/records/{row['id']}/restore")

    assert restored.status_code == 200, restored.text
    assert restored.json()["calculated"][str(bonus.id)] == _stored(Decimal("30000"))
    assert _value(world.db, world.module.org_id, record_id, bonus.id) == _stored(Decimal("30000"))


def test_backfill_field_recomputes_transitive_readers_in_postgres(world: _World) -> None:
    """B3a: backfill_field after a formula change recomputes transitive readers in PostgreSQL."""

    backfill_field = _settle_api("backfill_field")
    row = world.create(salary=1000, tax=200)
    record_id = UUID(row["id"])
    doubled = Field(
        org_id=world.module.org_id,
        module_id=world.module.id,
        name="Doubled take-home",
        type=FieldType.CALCULATED,
        required=False,
        position=3,
        config={
            "expression": f"{{f:{world.take_home.id}}} * 2",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    world.db.add(doubled)
    world.db.flush()
    backfill_field(world.db, doubled)
    world.db.commit()
    assert _value(world.db, world.module.org_id, record_id, doubled.id) == _stored(Decimal("1600"))

    world.take_home.config = {
        **world.take_home.config,
        "expression": f"{{f:{world.salary.id}}} - {{f:{world.tax.id}}} + 100",
    }
    world.db.flush()
    backfill_field(world.db, world.take_home)
    world.db.commit()

    assert _value(world.db, world.module.org_id, record_id, world.take_home.id) == _stored(
        Decimal("900")
    )
    assert _value(world.db, world.module.org_id, record_id, doubled.id) == _stored(Decimal("1800"))
