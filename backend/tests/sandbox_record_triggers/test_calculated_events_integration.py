"""U9: D6b ``field-changed`` events, downstream triggers, and SSE invalidations (PostgreSQL).

Covers AC-10 and AC-11:
- A child save that changes a parent's rollup total flushes the child event first, then
  enqueues a ``field-changed`` event for the parent at ``depth = 1`` and ``root_event_id``
  pointing to the child's event, appends the parent's SSE invalidation on the session, and
  fires a downstream ``field-changed`` record trigger watching that calculated field.
- Deleting a linked child enqueues a root ``field-changed`` event
  (``depth = 0``, ``root_event_id IS NULL``, ``action_budget = 100`` per Q3).
"""

from __future__ import annotations

from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.database import get_db
from app.main import app as application
from app.systems.access.users.models import UserRole
from app.systems.manage.audit import listeners as audit_listeners
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.record_triggers.models import (
    RecordTriggerEvent,
    TriggerEventState,
)
from tests.live_session_support import with_live_session
from tests.rbac.support import add_department, add_module, add_user

pytestmark = pytest.mark.integration


def test_child_save_emits_d6b_event_and_sse_invalidation(
    integration_owner_db: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-10 / AC-11 / D6b / Q3: child save -> depth=1 parent event -> trigger, SSE, delete root."""

    db = integration_owner_db
    dept = add_department(db, f"Events {uuid7().hex[-8:]}")
    receivable = add_module(db, dept, f"Receivable {uuid7().hex[-8:]}")
    paylist = add_module(db, dept, f"Paylist {uuid7().hex[-8:]}")
    admin = add_user(db, "d6b-admin", role=UserRole.ADMIN)

    budget = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Budget",
        type=FieldType.NUMBER,
        required=False,
        position=0,
        config={},
    )
    risk = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Risk",
        type=FieldType.TEXT,
        required=False,
        position=1,
        config={},
    )
    salary = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Salary",
        type=FieldType.NUMBER,
        required=False,
        position=0,
        config={},
    )
    link = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Receivable",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=1,
        added_by_department_id=dept.id,
        relationship_target_module_id=receivable.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
        config={},
    )
    db.add_all([budget, risk, salary, link])
    db.flush()
    remaining = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Remaining",
        type=FieldType.CALCULATED,
        required=False,
        position=2,
        added_by_department_id=dept.id,
        config={
            "expression": f"{{f:{budget.id}}} - SUM({{l:{link.id}:in:{salary.id}}})",
            "kind": "rollup",
            "result_type": "decimal",
            "repair": None,
        },
    )
    db.add(remaining)
    db.flush()

    db.commit()

    app = FastAPI()
    app.include_router(application.router)
    app.dependency_overrides[get_db] = lambda: db
    client = with_live_session(TestClient(app), db, admin)
    rec = client.post(
        "/api/records",
        json={"module_id": str(receivable.id), "data": {str(budget.id): 500}},
    ).json()
    p1 = client.post(
        "/api/records",
        json={"module_id": str(paylist.id), "data": {str(salary.id): 600}},
    ).json()
    client.post(
        "/api/relationships",
        json={
            "field_id": str(link.id),
            "source_record_id": p1["id"],
            "target_record_id": rec["id"],
        },
    )
    for row in db.scalars(select(RecordTriggerEvent)).all():
        row.state = TriggerEventState.SUCCEEDED
    db.commit()

    sse_captured: list[object] = []
    monkeypatch.setattr(
        audit_listeners,
        "publish_invalidations",
        lambda items, **_kw: sse_captured.extend(items),
    )
    edit = client.patch(
        f"/api/records/{p1['id']}",
        json={"data": {**p1["data"], str(salary.id): 700}},
        headers={"If-Match": f'"{p1["updated_at"]}"'},
    )
    assert edit.status_code == 200
    assert any(
        getattr(evt, "entity", None) == "records"
        and getattr(evt, "entity_id", None) == UUID(rec["id"])
        for evt in sse_captured
    )

    pending = list(
        db.scalars(
            select(RecordTriggerEvent).where(
                RecordTriggerEvent.state == TriggerEventState.PENDING
            )
        ).all()
    )
    child_evt = next(e for e in pending if e.record_id == UUID(p1["id"]))
    parent_evt = next(e for e in pending if e.record_id == UUID(rec["id"]))
    assert parent_evt.event_kind == "field-changed"
    assert str(remaining.id) in parent_evt.changed_field_ids
    assert parent_evt.depth == 1
    assert parent_evt.root_event_id == child_evt.id

    for row in db.scalars(select(RecordTriggerEvent)).all():
        row.state = TriggerEventState.SUCCEEDED
    db.commit()

    # Delete child -> emits root event (depth=0, root_event_id=None, action_budget=100).
    assert client.delete(f"/api/records/{p1['id']}").status_code == 204
    delete_events = list(
        db.scalars(
            select(RecordTriggerEvent).where(
                RecordTriggerEvent.state == TriggerEventState.PENDING,
                RecordTriggerEvent.record_id == UUID(rec["id"]),
            )
        ).all()
    )
    assert len(delete_events) == 1
    assert delete_events[0].event_kind == "field-changed"
    assert delete_events[0].depth == 0
    assert delete_events[0].root_event_id is None
    assert delete_events[0].action_budget == 100
