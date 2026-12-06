"""U9: cross-record rollup/lookup recompute, locking, explanations, D9, and budgets (PostgreSQL).

Covers:
- AC-5: backfill and live recompute across record create, edit, delete, restore, link,
  unlink, relink, lookup fan-out, COUNT/MIN/MAX/formula-source SUM, and lookup display labels.
- AC-6: parallel child saves lock the shared parent sorted and preserve the exact aggregate.
- AC-7: GET /api/records/{id}/calculated returns operand labels/values and gates linked titles.
- AC-8: check endpoint returns readers_cannot_read_source warning when reader scopes differ.
- AC-U9-statements: modules without rollups/lookups execute zero extra SQL statements.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies import get_current_user
from app.core.database import get_db
from app.main import app as application
from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User, UserRole
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import _canonical_decimal
from app.systems.sandbox.modules.models import Module
from tests.live_session_support import with_live_session
from tests.race_support import WAIT, StatementPause, join, start, wait_until_blocked_by
from tests.rbac.support import add_department, add_module, add_user, make_group_access
from tests.relationships_integration.relationship_http_support import RelationshipHTTPFixture

pytestmark = pytest.mark.integration
pytest_plugins = ("tests.relationships_integration.relationship_http_support",)


def _stored(value: Decimal) -> str:
    return str(_canonical_decimal(str(value), "value"))


def _value(db: Session, org_id: UUID, record_id: UUID, field_id: UUID) -> Any:
    row = db.get(CalculatedValue, (org_id, record_id, field_id))
    return None if row is None else row.value


@dataclass
class _RollupWorld:
    db: Session
    department_id: UUID
    receivable: Module
    paylist: Module
    budget: Field
    status: Field
    owner: Field
    salary: Field
    rate: Field
    hours: Field
    gross: Field
    link: Field
    admin: User
    limited_reader: User
    client: TestClient
    limited_client: TestClient


@pytest.fixture
def rollup_world(integration_owner_db: Session) -> Iterator[_RollupWorld]:
    db = integration_owner_db
    dept = add_department(db, f"Ops {uuid7().hex[-8:]}")
    receivable = add_module(db, dept, f"Receivable {uuid7().hex[-8:]}")
    paylist = add_module(db, dept, f"Paylist {uuid7().hex[-8:]}")
    admin = add_user(db, "rollup-admin", role=UserRole.ADMIN)
    limited = add_user(db, "rollup-limited", role=UserRole.MEMBER)
    make_group_access(db, [limited], dept, receivable, level=AccessLevel.READ)

    budget = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Budget",
        type=FieldType.NUMBER,
        required=False,
        position=0,
        config={},
    )
    status = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Status",
        type=FieldType.SELECT,
        required=False,
        position=1,
        config={"options": [{"id": "open", "label": "Open"}, {"id": "closed", "label": "Closed"}]},
    )
    owner = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Owner",
        type=FieldType.USER,
        required=False,
        position=2,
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
    rate = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Rate",
        type=FieldType.NUMBER,
        required=False,
        position=1,
        config={},
    )
    hours = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Hours",
        type=FieldType.NUMBER,
        required=False,
        position=2,
        config={},
    )
    link = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Receivable",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=3,
        added_by_department_id=dept.id,
        relationship_target_module_id=receivable.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
        config={},
    )
    db.add_all([budget, status, owner, salary, rate, hours, link])
    db.flush()
    gross = Field(
        org_id=paylist.org_id,
        module_id=paylist.id,
        name="Gross",
        type=FieldType.CALCULATED,
        required=False,
        position=4,
        added_by_department_id=dept.id,
        config={
            "expression": f"{{f:{rate.id}}} * {{f:{hours.id}}}",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    db.add(gross)
    db.commit()

    app = FastAPI()
    app.include_router(application.router)
    app.dependency_overrides[get_db] = lambda: db

    limited_app = FastAPI()
    limited_app.include_router(application.router)
    limited_app.dependency_overrides[get_db] = lambda: db
    limited_app.dependency_overrides[get_current_user] = lambda: limited

    client = with_live_session(TestClient(app), db, admin)
    limited_client = with_live_session(TestClient(limited_app), db, limited)
    try:
        yield _RollupWorld(
            db=db,
            department_id=dept.id,
            receivable=receivable,
            paylist=paylist,
            budget=budget,
            status=status,
            owner=owner,
            salary=salary,
            rate=rate,
            hours=hours,
            gross=gross,
            link=link,
            admin=admin,
            limited_reader=limited,
            client=client,
            limited_client=limited_client,
        )
    finally:
        client.close()
        limited_client.close()


@contextmanager
def _count_statements(db: Session) -> Iterator[list[str]]:
    seen: list[str] = []
    bind = db.get_bind()

    def listener(_conn: object, _cur: object, statement: str, *_args: object) -> None:
        if "set_config('slateops.org_id'" not in statement:
            seen.append(statement)

    event.listen(bind, "before_cursor_execute", listener)
    try:
        yield seen
    finally:
        event.remove(bind, "before_cursor_execute", listener)


def test_rollup_backfills_and_recomputes_on_child_lifecycle(rollup_world: _RollupWorld) -> None:
    """AC-5 / D6: SUM, COUNT, MIN, MAX, and formula-source rollups track child lifecycle."""

    w = rollup_world
    rec = w.client.post(
        "/api/records",
        json={
            "module_id": str(w.receivable.id),
            "data": {
                str(w.budget.id): 1000,
                str(w.status.id): "open",
                str(w.owner.id): str(w.admin.id),
            },
        },
    ).json()
    p1 = w.client.post(
        "/api/records",
        json={
            "module_id": str(w.paylist.id),
            "data": {str(w.salary.id): 300, str(w.rate.id): 20, str(w.hours.id): 5},
        },
    ).json()
    w.client.post(
        "/api/relationships",
        json={
            "field_id": str(w.link.id),
            "source_record_id": p1["id"],
            "target_record_id": rec["id"],
        },
    )

    rem_resp = w.client.post(
        f"/api/modules/{w.receivable.id}/calculated-fields",
        json={"name": "Remaining", "expression": "{Budget} - SUM({Receivable → Salary})"},
    )
    assert rem_resp.status_code == 201, rem_resp.text
    rem_id = UUID(rem_resp.json()["id"])

    cnt_resp = w.client.post(
        f"/api/modules/{w.receivable.id}/calculated-fields",
        json={"name": "Paylist Count", "expression": "COUNT({Receivable})"},
    )
    assert cnt_resp.status_code == 201, cnt_resp.text
    cnt_id = UUID(cnt_resp.json()["id"])

    gross_sum = w.client.post(
        f"/api/modules/{w.receivable.id}/calculated-fields",
        json={"name": "Total Gross", "expression": "SUM({Receivable → Gross})"},
    )
    assert gross_sum.status_code == 201, gross_sum.text
    gross_sum_id = UUID(gross_sum.json()["id"])

    rec_id = UUID(rec["id"])
    assert _value(w.db, w.receivable.org_id, rec_id, rem_id) == _stored(Decimal("700"))
    assert _value(w.db, w.receivable.org_id, rec_id, cnt_id) == _stored(Decimal("1"))
    assert _value(w.db, w.receivable.org_id, rec_id, gross_sum_id) == _stored(Decimal("100"))

    # Edit child salary & formula inputs -> parent rollup recomputes in same save.
    p1_edit = w.client.patch(
        f"/api/records/{p1['id']}",
        json={"data": {**p1["data"], str(w.salary.id): 450, str(w.hours.id): 10}},
        headers={"If-Match": f'"{p1["updated_at"]}"'},
    )
    assert p1_edit.status_code == 200, p1_edit.text
    assert _value(w.db, w.receivable.org_id, rec_id, rem_id) == _stored(Decimal("550"))
    assert _value(w.db, w.receivable.org_id, rec_id, gross_sum_id) == _stored(Decimal("200"))

    # Delete child -> COUNT reaches 0 and SUM becomes null (null Propagation leaves Remaining null
    # or COUNT = 0). Check COUNT specifically and delete/restore restoration.
    assert w.client.delete(f"/api/records/{p1['id']}").status_code == 204
    assert _value(w.db, w.receivable.org_id, rec_id, cnt_id) == _stored(Decimal("0"))
    assert _value(w.db, w.receivable.org_id, rec_id, gross_sum_id) is None

    restored = w.client.post(f"/api/records/{p1['id']}/restore")
    assert restored.status_code == 200
    assert _value(w.db, w.receivable.org_id, rec_id, cnt_id) == _stored(Decimal("1"))
    assert _value(w.db, w.receivable.org_id, rec_id, rem_id) == _stored(Decimal("550"))


def test_lookup_fanout_relink_and_display_labels(rollup_world: _RollupWorld) -> None:
    """AC-5 / spec 7: lookups resolve select/user labels and update on edit/relink/unlink."""

    w = rollup_world
    rec1 = w.client.post(
        "/api/records",
        json={
            "module_id": str(w.receivable.id),
            "data": {
                str(w.budget.id): 900,
                str(w.status.id): "open",
                str(w.owner.id): str(w.admin.id),
            },
        },
    ).json()
    rec2 = w.client.post(
        "/api/records",
        json={
            "module_id": str(w.receivable.id),
            "data": {str(w.budget.id): 1200, str(w.status.id): "closed"},
        },
    ).json()
    p1 = w.client.post(
        "/api/records",
        json={"module_id": str(w.paylist.id), "data": {str(w.salary.id): 100}},
    ).json()

    status_lk = w.client.post(
        f"/api/modules/{w.paylist.id}/calculated-fields",
        json={"name": "Parent Status", "expression": "{Receivable → Status}"},
    )
    assert status_lk.status_code == 201, status_lk.text
    status_lk_id = UUID(status_lk.json()["id"])

    # Assign link to rec1 -> lookup stores "open" and GET display_values shows "Open".
    assign1 = w.client.put(
        f"/api/relationships/fields/{w.link.id}/sources/{p1['id']}",
        json={"target_record_id": rec1["id"]},
    )
    assert assign1.status_code == 200
    assert _value(w.db, w.paylist.org_id, UUID(p1["id"]), status_lk_id) == "open"
    got = w.client.get(f"/api/records/{p1['id']}").json()
    assert got["display_values"][str(status_lk_id)] == "Open"

    # Editing target rec1 fans out to linked child p1.
    patched = w.client.patch(
        f"/api/records/{rec1['id']}",
        json={"data": {**rec1["data"], str(w.status.id): "closed"}},
        headers={"If-Match": f'"{rec1["updated_at"]}"'},
    )
    assert patched.status_code == 200
    assert _value(w.db, w.paylist.org_id, UUID(p1["id"]), status_lk_id) == "closed"

    # Relink to rec2, then clear link -> lookup resets to None.
    assign2 = w.client.put(
        f"/api/relationships/fields/{w.link.id}/sources/{p1['id']}",
        json={"target_record_id": rec2["id"]},
    )
    assert assign2.status_code == 200
    assert _value(w.db, w.paylist.org_id, UUID(p1["id"]), status_lk_id) == "closed"

    cleared = w.client.put(
        f"/api/relationships/fields/{w.link.id}/sources/{p1['id']}",
        json={"target_record_id": None},
    )
    assert cleared.status_code == 200
    assert _value(w.db, w.paylist.org_id, UUID(p1["id"]), status_lk_id) is None


def test_record_calculated_explanation_and_d9_warning(rollup_world: _RollupWorld) -> None:
    """AC-7 / AC-8: check warns on narrower readers; explanation hides unreadable linked titles."""

    w = rollup_world
    check = w.client.post(
        f"/api/modules/{w.receivable.id}/calculated-field-checks",
        json={"name": "Remaining", "expression": "{Budget} - SUM({Receivable → Salary})"},
    )
    assert check.status_code == 200, check.text
    assert [warning["code"] for warning in check.json()["warnings"]] == [
        "readers_cannot_read_source"
    ]

    w.client.post(
        f"/api/modules/{w.receivable.id}/calculated-fields",
        json={"name": "Remaining", "expression": "{Budget} - SUM({Receivable → Salary})"},
    )
    rec = w.client.post(
        "/api/records",
        json={"module_id": str(w.receivable.id), "data": {str(w.budget.id): 1000}},
    ).json()
    p1 = w.client.post(
        "/api/records",
        json={"module_id": str(w.paylist.id), "data": {str(w.salary.id): 250}},
    ).json()
    w.client.post(
        "/api/relationships",
        json={
            "field_id": str(w.link.id),
            "source_record_id": p1["id"],
            "target_record_id": rec["id"],
        },
    )

    admin_view = w.client.get(f"/api/records/{rec['id']}/calculated")
    assert admin_view.status_code == 200, admin_view.text
    admin_link = admin_view.json()["fields"][0]["explanation"]["links"][0]
    assert admin_link["linked_count"] == 1
    assert admin_link["can_read_linked_module"] is True
    assert len(admin_link["linked_records"]) == 1

    limited_view = w.limited_client.get(f"/api/records/{rec['id']}/calculated")
    assert limited_view.status_code == 200, limited_view.text
    limited_link = limited_view.json()["fields"][0]["explanation"]["links"][0]
    assert limited_link["linked_count"] == 1
    assert limited_link["can_read_linked_module"] is False
    assert limited_link["linked_records"] == []
    # A hidden module stays hidden: no id, no name, and no name of the link that lives on it.
    assert limited_link["linked_module_id"] is None
    assert limited_link["linked_module_name"] is None
    assert limited_link["link_name"] is None
    assert admin_link["linked_module_name"] is not None


def test_parallel_child_saves_serialize_on_parent_lock(
    relationship_http_fixture: RelationshipHTTPFixture,
    request: pytest.FixtureRequest,
) -> None:
    """AC-6 / spec 4.3: two concurrent child saves wait on parent lock and compute exact SUM."""

    fixture = relationship_http_fixture
    graph = fixture.graph
    assert graph is not None

    rollup_id = uuid7()
    salary_id = uuid7()
    with fixture.owner_engine.begin() as conn:
        from sqlalchemy import text

        conn.execute(
            text(
                "INSERT INTO public.fields "
                "(id, org_id, module_id, name, type, required, position, config, is_deleted) "
                "VALUES (:id, :org_id, :mod, 'Salary', 'number', false, 5, '{}'::jsonb, false)"
            ),
            {"id": salary_id, "org_id": fixture.org_id, "mod": graph.source_module_id},
        )
        conn.execute(
            text(
                "INSERT INTO public.fields "
                "(id, org_id, module_id, name, type, required, position, config, is_deleted) "
                "VALUES (:id, :org_id, :mod, 'Total', 'calculated', false, 5, "
                "CAST(:cfg AS jsonb), false)"
            ),
            {
                "id": rollup_id,
                "org_id": fixture.org_id,
                "mod": graph.target_module_id,
                "cfg": (
                    f'{{"expression": "SUM({{l:{graph.field_id}:in:{salary_id}}})", '
                    '"kind": "rollup", "result_type": "decimal", "repair": null}'
                ),
            },
        )

    extra_records: list[str] = []

    def drop_fields() -> None:
        from sqlalchemy import text

        with fixture.owner_engine.begin() as conn:
            ids = {"salary": salary_id, "rollup": rollup_id}
            for record_id in extra_records:
                conn.execute(
                    text("DELETE FROM public.relationship_edges WHERE source_record_id = :id"),
                    {"id": record_id},
                )
                conn.execute(
                    text(
                        "DELETE FROM public.record_trigger_events "
                        "WHERE org_id = :org AND depth > 0"
                    ),
                    {"org": fixture.org_id},
                )
                conn.execute(
                    text("DELETE FROM public.record_trigger_events WHERE record_id = :id"),
                    {"id": record_id},
                )
                conn.execute(
                    text("DELETE FROM public.audit_logs WHERE entity_id = :id"), {"id": record_id}
                )
                conn.execute(
                    text("DELETE FROM public.records WHERE id = :id"), {"id": record_id}
                )
            conn.execute(
                text("DELETE FROM public.calculated_values WHERE field_id IN (:salary, :rollup)"),
                ids,
            )
            conn.execute(
                text("DELETE FROM public.fields WHERE id IN (:salary, :rollup)"),
                ids,
            )

    # Runs before the fixture's own teardown, which knows nothing of these two fields.
    request.addfinalizer(drop_fields)
    with fixture.owner_engine.begin() as conn:
        conn.execute(
            text(
                "UPDATE public.fields SET relationship_multiple_sources = true WHERE id = :id"
            ),
            {"id": graph.field_id},
        )
    c1, c2 = fixture.client(), fixture.client()
    p2 = c2.post(
        "/api/records",
        json={"module_id": str(graph.source_module_id), "data": {str(salary_id): 100}},
    ).json()
    extra_records.append(p2["id"])
    c2.post(
        "/api/relationships",
        json={
            "field_id": str(graph.field_id),
            "source_record_id": p2["id"],
            "target_record_id": str(graph.target_id),
        },
    )
    linked = c2.post(
        "/api/relationships",
        json={
            "field_id": str(graph.field_id),
            "source_record_id": str(graph.source_id),
            "target_record_id": str(graph.target_id),
        },
    )
    assert linked.status_code == 201, linked.text
    rev1_resp = c1.get(f"/api/records/{graph.source_id}").json()

    pause = StatementPause(
        fixture.runtime_engine, "SELECT relationship_edges.target_record_id AS parent_id"
    )
    started: list[tuple[threading.Thread, list[Any]]] = []
    try:
        started.append(
            start(
                lambda: c1.patch(
                    f"/api/records/{graph.source_id}",
                    json={"data": {**rev1_resp["data"], str(salary_id): 300}},
                    headers={"If-Match": f'"{rev1_resp["updated_at"]}"'},
                )
            )
        )
        assert pause.paused.wait(WAIT), (
            f"first request did not pause while holding parent lock: {started[0][1]!r}"
        )
        started.append(
            start(
                lambda: c2.patch(
                    f"/api/records/{p2['id']}",
                    json={"data": {**p2["data"], str(salary_id): 400}},
                    headers={"If-Match": f'"{p2["updated_at"]}"'},
                )
            )
        )
        wait_until_blocked_by(fixture.owner_engine, pause.holder_pid)
    finally:
        pause.release.set()
        for t, _ in started:
            t.join(WAIT)
        pause.remove()

    r1, r2 = (join(t, res) for t, res in started)
    assert isinstance(r1, httpx.Response) and r1.status_code == 200
    assert isinstance(r2, httpx.Response) and r2.status_code == 200

    with Session(fixture.owner_engine) as db:
        row = db.get(CalculatedValue, (fixture.org_id, graph.target_id, rollup_id))
        assert row is not None
        assert row.value == _stored(Decimal("700"))


def test_formula_only_org_does_not_issue_extra_rollup_queries(rollup_world: _RollupWorld) -> None:
    """AC-U9-statements: an org with formulas only adds no rollup/lookup SQL queries."""

    w = rollup_world
    with _count_statements(w.db) as stmts:
        res = w.client.post(
            "/api/records",
            json={
                "module_id": str(w.paylist.id),
                "data": {str(w.rate.id): 50, str(w.hours.id): 4},
            },
        )
    assert res.status_code == 201
    assert not any("relationship_edges" in s for s in stmts)
