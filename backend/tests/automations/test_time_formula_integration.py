"""T-U2: time formula integration tests against PostgreSQL (AC-T6 save part, AC-T8)."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.database import get_db
from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User, UserRole
from app.systems.manage.licensing import license_file
from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.models import InstallationLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.openview.automations.router import router as automations_router
from app.systems.sandbox.calculated import clock
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.query import query_records
from app.systems.sandbox.records.query_schemas import QueryDefinition, RecordQuery
from app.systems.sandbox.records.router import router as records_router
from tests.licensing.support import development_public_key, install, license_text
from tests.live_session_support import with_live_session
from tests.rbac.support import (
    add_department,
    add_module,
    add_user,
    make_group_access,
    organization,
)

pytestmark = pytest.mark.integration


@dataclass
class _TimeWorld:
    db: Session
    org: WorkspaceProfile
    dept: Department
    tasks: Module
    parent: Module
    due: Field
    start: Field
    event_at: Field
    link: Field
    manager: User

    def client(self) -> TestClient:
        app = FastAPI()
        app.include_router(automations_router, prefix="/api")
        app.include_router(records_router, prefix="/api")
        app.dependency_overrides[get_db] = lambda: self.db
        return with_live_session(TestClient(app), self.db, self.manager)


@pytest.fixture
def time_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> Iterator[_TimeWorld]:
    monkeypatch.setattr(license_file, "DEVELOPMENT_PUBLIC_KEY", development_public_key())
    forget_cached_state()
    db = integration_owner_db
    org = organization(db)
    org.timezone = "Asia/Manila"
    db.flush()
    install(db, license_text(Edition.OFFICE))

    suffix = uuid7().hex[-8:]
    dept = add_department(db, f"Ops {suffix}")
    tasks = add_module(db, dept, f"Tasks {suffix}")
    parent = add_module(db, dept, f"Parent {suffix}")
    db.flush()

    due = Field(
        org_id=org.id,
        module_id=tasks.id,
        name="Due date",
        type=FieldType.DATE,
        required=False,
        position=0,
        config={},
    )
    start = Field(
        org_id=org.id,
        module_id=tasks.id,
        name="Start",
        type=FieldType.DATE,
        required=False,
        position=1,
        config={},
    )
    event_at = Field(
        org_id=org.id,
        module_id=tasks.id,
        name="Event at",
        type=FieldType.DATETIME,
        required=False,
        position=2,
        config={},
    )
    link = Field(
        org_id=org.id,
        module_id=parent.id,
        name="Tasks",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=0,
        relationship_target_module_id=tasks.id,
        relationship_multiple_targets=True,
        relationship_multiple_sources=True,
        config={},
    )
    single_link = Field(
        org_id=org.id,
        module_id=parent.id,
        name="Task",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=1,
        relationship_target_module_id=tasks.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
        config={},
    )
    db.add_all([due, start, event_at, link, single_link])

    manager = add_user(db, "time-manager", role=UserRole.MEMBER)
    make_group_access(db, [manager], dept, None, level=AccessLevel.MANAGE)
    db.commit()

    try:
        yield _TimeWorld(
            db=db,
            org=org,
            dept=dept,
            tasks=tasks,
            parent=parent,
            due=due,
            start=start,
            event_at=event_at,
            link=link,
            manager=manager,
        )
    finally:
        for row in db.scalars(select(InstallationLicense)).all():
            db.delete(row)
        db.commit()
        forget_cached_state()


def _stored_value(db: Session, org_id: UUID, record_id: UUID, field_id: UUID) -> Any:
    row = db.get(CalculatedValue, (org_id, record_id, field_id))
    return None if row is None else row.value


def test_time_formulas_save_backfill_and_sort_ac_t6(
    time_world: _TimeWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-T6 (save part): DAYS({Due date}, TODAY()) uses org timezone on save, backfill, sort."""

    w = time_world
    monkeypatch.setattr(clock, "utc_now", lambda: datetime(2026, 3, 5, 3, 0, tzinfo=UTC))

    with w.client() as client:
        days_res = client.post(
            f"/api/modules/{w.tasks.id}/calculated-fields",
            json={"name": "Days past due", "expression": "DAYS({Due date}, TODAY())"},
        )
        assert days_res.status_code == 201, days_res.text
        days_field_id = UUID(days_res.json()["id"])

        event_res = client.post(
            f"/api/modules/{w.tasks.id}/calculated-fields",
            json={"name": "Since event", "expression": "DAYS({Event at}, TODAY())"},
        )
        assert event_res.status_code == 201, event_res.text
        event_field_id = UUID(event_res.json()["id"])

        rec_a = client.post(
            "/api/records",
            json={
                "module_id": str(w.tasks.id),
                "data": {
                    str(w.due.id): "2026-03-01",
                    # 2026-03-05T16:30:00Z is 2026-03-06 00:30+08:00 in Asia/Manila.
                    str(w.event_at.id): "2026-03-05T16:30:00Z",
                },
            },
        )
        assert rec_a.status_code == 201, rec_a.text
        rec_a_id = UUID(rec_a.json()["id"])

        rec_b = client.post(
            "/api/records",
            json={
                "module_id": str(w.tasks.id),
                "data": {str(w.due.id): "2026-03-04"},
            },
        )
        assert rec_b.status_code == 201, rec_b.text
        rec_b_id = UUID(rec_b.json()["id"])

    assert _stored_value(w.db, w.org.id, rec_a_id, days_field_id) == "4"
    assert _stored_value(w.db, w.org.id, rec_a_id, event_field_id) == "-1"
    assert _stored_value(w.db, w.org.id, rec_b_id, days_field_id) == "1"

    # The editor's live preview uses today's date too (first record: 4 days past due).
    with w.client() as client:
        check = client.post(
            f"/api/modules/{w.tasks.id}/calculated-field-checks",
            json={"expression": "DAYS({Due date}, TODAY())"},
        )
    assert check.status_code == 200, check.text
    assert check.json()["preview"]["value"] == "4"

    # Sorting a record list by Days past due uses the stored values.
    sorted_list = query_records(
        w.db,
        RecordQuery(
            module_id=w.tasks.id,
            definition=QueryDefinition(
                columns=[{"field_id": days_field_id, "expected_type": "decimal"}],
                sort=[{"field_id": days_field_id, "expected_type": "decimal", "direction": "desc"}],
            ),
        ),
        reader=w.manager,
    )
    assert [item.id for item in sorted_list.items] == [rec_a_id, rec_b_id]

    # At 2026-03-05T16:30Z (2026-03-06 00:30 in Manila), backfilling a TODAY() formula stores 5.
    monkeypatch.setattr(clock, "utc_now", lambda: datetime(2026, 3, 5, 16, 30, tzinfo=UTC))
    with w.client() as client:
        backfill_res = client.post(
            f"/api/modules/{w.tasks.id}/calculated-fields",
            json={"name": "Overdue days", "expression": "DAYS({Due date}, TODAY())"},
        )
        assert backfill_res.status_code == 201, backfill_res.text
        overdue_field_id = UUID(backfill_res.json()["id"])

    w.db.expire_all()
    assert _stored_value(w.db, w.org.id, rec_a_id, overdue_field_id) == "5"


def test_time_formula_save_refusals_and_desk_edition_ac_t8(time_world: _TimeWorld) -> None:
    """AC-T8: time_based_source, today_outside_days, and Desk office_only vs DAYS(a, b)."""

    w = time_world
    with w.client() as client:
        days_res = client.post(
            f"/api/modules/{w.tasks.id}/calculated-fields",
            json={"name": "Days past due", "expression": "DAYS({Due date}, TODAY())"},
        )
        assert days_res.status_code == 201, days_res.text

        fee_res = client.post(
            f"/api/modules/{w.tasks.id}/calculated-fields",
            json={"name": "Late fee", "expression": "{Days past due} * 10"},
        )
        assert fee_res.status_code == 201, fee_res.text

        duration_res = client.post(
            f"/api/modules/{w.tasks.id}/calculated-fields",
            json={"name": "Duration", "expression": "DAYS({Start}, {Due date})"},
        )
        assert duration_res.status_code == 201, duration_res.text

        # TODAY() + 1 is refused with today_outside_days
        bare_today = client.post(
            f"/api/modules/{w.tasks.id}/calculated-fields",
            json={"name": "Bad today", "expression": "TODAY() + 1"},
        )
        assert bare_today.status_code == 422
        assert bare_today.json()["detail"]["reason"] == "today_outside_days"

        # Rollups and lookups over direct or indirect time-based fields are refused
        for expr in (
            "SUM({Tasks → Days past due})",
            "SUM({Tasks → Late fee})",
            "{Task → Days past due}",
        ):
            refused = client.post(
                f"/api/modules/{w.parent.id}/calculated-fields",
                json={"name": "Bad rollup", "expression": expr},
            )
            assert refused.status_code == 422
            assert refused.json()["detail"]["reason"] == "time_based_source"

        # Rollup over DAYS({Start}, {Due date}) (non-time-based) is accepted
        ok_rollup = client.post(
            f"/api/modules/{w.parent.id}/calculated-fields",
            json={"name": "Total duration", "expression": "SUM({Tasks → Duration})"},
        )
        assert ok_rollup.status_code == 201, ok_rollup.text

    # Switch to Desk edition: TODAY() is refused with office_only, DAYS(Start, Due) is accepted
    for row in w.db.scalars(select(InstallationLicense)).all():
        w.db.delete(row)
    w.db.commit()
    forget_cached_state()
    install(w.db, license_text(Edition.DESK))
    w.db.commit()

    with w.client() as client:
        desk_today = client.post(
            f"/api/modules/{w.tasks.id}/calculated-fields",
            json={"name": "Desk today", "expression": "DAYS({Due date}, TODAY())"},
        )
        assert desk_today.status_code == 422
        assert desk_today.json()["detail"]["reason"] == "office_only"

        desk_pair = client.post(
            f"/api/modules/{w.tasks.id}/calculated-fields",
            json={"name": "Desk span", "expression": "DAYS({Start}, {Due date})"},
        )
        assert desk_pair.status_code == 201, desk_pair.text
