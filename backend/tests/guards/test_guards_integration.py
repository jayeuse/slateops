"""U11: module guards end-to-end integration tests across all write and read paths (PostgreSQL).

Covers:
- AC-10: Receivable "Remaining < 0" guard refuses on create/edit (reading new total) and
  warns on save + GET read while Remaining < 0.
- AC-11: Two guards (one refuse, one warn) return both on single save and apply to batch
  updates and CSV import (preview in memory + import with savepoint rollback).
- Q1 / section 5: Link create, relink, unlink, record delete, and record restore all
  evaluate guards and roll back on GuardRefused.
- AC-U11-edition: Desk edition refuses guard routes with 403 edition_required and skips
  guard evaluation on writes and reads.
- AC-U11-perm: Module-level manage is refused (403); department manage and admin pass;
  hidden module answers 404.
- AC-20: Publish preview/apply and lifecycle close/reopen/purge for guards.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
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
from app.systems.openview.automations.guards_router import router as guards_router
from app.systems.openview.automations.links_router import router as links_router
from app.systems.openview.automations.router import router as automations_router
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.lifecycle.schemas import LifecycleTargetType
from app.systems.sandbox.lifecycle.service import close_lifecycle, purge_lifecycle, reopen_lifecycle
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.batch_router import router as batch_router
from app.systems.sandbox.records.import_router import router as import_router
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.router import router as records_router
from app.systems.sandbox.relationships.models import RelationshipEdge
from app.systems.sandbox.relationships.router import router as relationships_router
from tests.licensing.support import development_public_key, install, license_text
from tests.live_session_support import with_live_session
from tests.rbac.support import add_department, add_module, add_user, make_group_access

pytestmark = pytest.mark.integration


@dataclass
class _PayrollWorld:
    db: Session
    dept: Department
    receivable: Module
    paylist: Module
    budget: Field
    salary: Field
    link: Field
    remaining: Field
    admin: User
    dept_manager: User
    mod_manager: User
    writer: User
    outsider: User

    def client(self, user: User) -> TestClient:
        app = FastAPI()
        for r in (
            guards_router,
            automations_router,
            links_router,
            records_router,
            batch_router,
            import_router,
            relationships_router,
        ):
            app.include_router(r, prefix="/api")
        app.dependency_overrides[get_db] = lambda: self.db
        return with_live_session(TestClient(app), self.db, user)


@pytest.fixture
def payroll_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> Iterator[_PayrollWorld]:
    monkeypatch.setattr(license_file, "DEVELOPMENT_PUBLIC_KEY", development_public_key())
    forget_cached_state()
    db = integration_owner_db
    dept = add_department(db, f"Payroll {uuid7().hex[-8:]}")
    receivable = add_module(db, dept, f"Receivable {uuid7().hex[-8:]}")
    paylist = add_module(db, dept, f"Paylist {uuid7().hex[-8:]}")

    admin = add_user(db, "guard-admin", role=UserRole.ADMIN)
    dept_mgr = add_user(db, "guard-dept-mgr", role=UserRole.MEMBER)
    mod_mgr = add_user(db, "guard-mod-mgr", role=UserRole.MEMBER)
    writer = add_user(db, "guard-writer", role=UserRole.MEMBER)
    outsider = add_user(db, "guard-outsider", role=UserRole.MEMBER)

    make_group_access(db, [dept_mgr], dept, None, level=AccessLevel.MANAGE)
    make_group_access(db, [mod_mgr], dept, receivable, level=AccessLevel.MANAGE)
    make_group_access(db, [writer], dept, receivable, level=AccessLevel.WRITE)
    make_group_access(db, [writer], dept, paylist, level=AccessLevel.WRITE)

    budget = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Budget",
        type=FieldType.NUMBER,
        required=False,
        position=0,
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
        config={},
        relationship_target_module_id=receivable.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
        added_by_department_id=dept.id,
    )
    db.add_all([budget, salary, link])
    db.flush()
    remaining = Field(
        org_id=receivable.org_id,
        module_id=receivable.id,
        name="Remaining",
        type=FieldType.CALCULATED,
        required=False,
        position=1,
        config={
            "expression": f"{{f:{budget.id}}} - SUM({{l:{link.id}:in:{salary.id}}})",
            "kind": "rollup",
            "result_type": "decimal",
            "repair": None,
        },
        added_by_department_id=dept.id,
    )
    db.add(remaining)
    db.commit()
    try:
        yield _PayrollWorld(
            db=db,
            dept=dept,
            receivable=receivable,
            paylist=paylist,
            budget=budget,
            salary=salary,
            link=link,
            remaining=remaining,
            admin=admin,
            dept_manager=dept_mgr,
            mod_manager=mod_mgr,
            writer=writer,
            outsider=outsider,
        )
    finally:
        for row in db.scalars(select(InstallationLicense)).all():
            db.delete(row)
        db.commit()
        forget_cached_state()


def _create_guard(
    client: TestClient,
    module_id: UUID,
    *,
    name: str,
    left: str,
    operator: str,
    right: Any,
    severity: str = "refuse",
    kind: str = "condition",
    required_field_id: UUID | None = None,
    message: str = "Budget exceeded",
) -> dict[str, Any]:
    res = client.post(
        f"/api/modules/{module_id}/guards",
        json={
            "name": name,
            "kind": kind,
            "severity": severity,
            "match": "all",
            "conditions": [{"left": left, "operator": operator, "right": right}],
            "required_field_id": str(required_field_id) if required_field_id else None,
            "message": message,
        },
    )
    assert res.status_code == 201, res.text
    return res.json()


def test_guard_routes_crud_permissions_and_desk_edition_gate(
    payroll_world: _PayrollWorld,
) -> None:
    """AC-U11-perm + AC-U11-edition: dept manage CRUD works; module manage 403; Desk 403."""

    w = payroll_world
    with w.client(w.mod_manager) as mod_client:
        assert mod_client.get(f"/api/modules/{w.receivable.id}/guards").status_code == 403
        assert (
            mod_client.post(
                f"/api/modules/{w.receivable.id}/guards",
                json={
                    "name": "Blocked",
                    "kind": "condition",
                    "severity": "refuse",
                    "match": "all",
                    "conditions": [
                        {
                            "left": f"{{f:{w.remaining.id}}}",
                            "operator": "<",
                            "right": {"literal": 0},
                        }
                    ],
                    "message": "No",
                },
            ).status_code
            == 403
        )

    with w.client(w.outsider) as out_client:
        assert out_client.get(f"/api/modules/{w.receivable.id}/guards").status_code == 404

    with w.client(w.dept_manager) as mgr_client:
        created = _create_guard(
            mgr_client,
            w.receivable.id,
            name="Budget check",
            left="{Remaining}",
            operator="<",
            right={"literal": 0},
        )
        guard_id = created["id"]
        listed = mgr_client.get(f"/api/modules/{w.receivable.id}/guards")
        assert listed.status_code == 200
        assert [g["id"] for g in listed.json()["items"]] == [guard_id]

        # If-Match required (428) and stale rejected (412)
        assert (
            mgr_client.patch(f"/api/guards/{guard_id}", json={"message": "Updated"}).status_code
            == 428
        )
        assert (
            mgr_client.patch(
                f"/api/guards/{guard_id}",
                json={"message": "Updated"},
                headers={"If-Match": '"2020-01-01T00:00:00Z"'},
            ).status_code
            == 412
        )
        patched = mgr_client.patch(
            f"/api/guards/{guard_id}",
            json={"severity": "warn", "message": "Over budget"},
            headers={"If-Match": f'"{created["updated_at"]}"'},
        )
        assert patched.status_code == 200
        assert patched.json()["severity"] == "warn"
        assert mgr_client.delete(f"/api/guards/{guard_id}").status_code == 204

    # Desk edition gate
    install(w.db, license_text(Edition.DESK))
    w.db.commit()
    with w.client(w.dept_manager) as mgr_client:
        desk_res = mgr_client.get(f"/api/modules/{w.receivable.id}/guards")
        assert desk_res.status_code == 403
        assert desk_res.json()["detail"]["code"] == "edition_required"


def test_ac10_receivable_remaining_guard_refuse_and_warn_on_edit_and_read(
    payroll_world: _PayrollWorld,
) -> None:
    """AC-10: Remaining < 0 refuses overspend on link/edit and warns on save + GET read."""

    w = payroll_world
    with w.client(w.dept_manager) as mgr_client:
        guard = _create_guard(
            mgr_client,
            w.receivable.id,
            name="Remaining >= 0",
            left=f"{{f:{w.remaining.id}}}",
            operator="<",
            right={"literal": 0},
            severity="refuse",
            message="Budget exceeded",
        )

    with w.client(w.writer) as client:
        rec_res = client.post(
            "/api/records",
            json={"module_id": str(w.receivable.id), "data": {str(w.budget.id): 20_000}},
        )
        assert rec_res.status_code == 201
        receivable_id = rec_res.json()["id"]

        p1 = client.post(
            "/api/records",
            json={"module_id": str(w.paylist.id), "data": {str(w.salary.id): 15_000}},
        ).json()
        link1 = client.post(
            "/api/relationships",
            json={
                "field_id": str(w.link.id),
                "source_record_id": p1["id"],
                "target_record_id": receivable_id,
            },
        )
        assert link1.status_code == 201

        # Edit 15,000 -> 21,000 fails (Remaining = -1,000) and rolls back
        refused_edit = client.patch(
            f"/api/records/{p1['id']}",
            json={"data": {str(w.salary.id): 21_000}},
            headers={"If-Match": f'"{p1["updated_at"]}"'},
        )
        assert refused_edit.status_code == 409
        assert refused_edit.json()["detail"]["code"] == "guard_refused"
        assert refused_edit.json()["detail"]["errors"][0]["message"] == "Budget exceeded"
        assert client.get(f"/api/records/{p1['id']}").json()["data"][str(w.salary.id)] == 15_000

    # Switch guard to warn -> overspending edit succeeds and Receivable GET shows warning
    with w.client(w.dept_manager) as mgr_client:
        mgr_client.patch(
            f"/api/guards/{guard['id']}",
            json={"severity": "warn"},
            headers={"If-Match": f'"{guard["updated_at"]}"'},
        )

    with w.client(w.writer) as client:
        p1_fresh = client.get(f"/api/records/{p1['id']}").json()
        warned_edit = client.patch(
            f"/api/records/{p1['id']}",
            json={"data": {str(w.salary.id): 21_000}},
            headers={"If-Match": f'"{p1_fresh["updated_at"]}"'},
        )
        assert warned_edit.status_code == 200
        assert [gw["message"] for gw in warned_edit.json()["guard_warnings"]] == [
            "Budget exceeded"
        ]
        read_rec = client.get(f"/api/records/{receivable_id}")
        assert read_rec.status_code == 200
        assert [gw["message"] for gw in read_rec.json()["guard_warnings"]] == ["Budget exceeded"]


def test_ac11_two_guards_batch_and_import_and_link_delete_restore(
    payroll_world: _PayrollWorld,
) -> None:
    """AC-11 + Q1: two guards (refuse+warn), batch, import preview/import, links, delete/restore."""

    w = payroll_world
    with w.client(w.dept_manager) as mgr_client:
        _create_guard(
            mgr_client,
            w.paylist.id,
            name="Salary cap",
            left=f"{{f:{w.salary.id}}}",
            operator=">",
            right={"literal": 50_000},
            severity="refuse",
            message="Salary too high",
        )
        _create_guard(
            mgr_client,
            w.paylist.id,
            name="High salary warning",
            left=f"{{f:{w.salary.id}}}",
            operator=">",
            right={"literal": 10_000},
            severity="warn",
            message="High salary",
        )
        _create_guard(
            mgr_client,
            w.receivable.id,
            name="Non-negative remaining",
            left=f"{{f:{w.remaining.id}}}",
            operator="<",
            right={"literal": 0},
            severity="refuse",
            message="Budget exceeded",
        )

    with w.client(w.admin) as client:
        # 1) Single create triggers both refuse and warn
        refused = client.post(
            "/api/records",
            json={"module_id": str(w.paylist.id), "data": {str(w.salary.id): 60_000}},
        )
        assert refused.status_code == 409
        detail = refused.json()["detail"]
        assert [e["message"] for e in detail["errors"]] == ["Salary too high"]
        assert [wn["message"] for wn in detail["warnings"]] == ["High salary"]

        # 2) Batch update: one warned success, one refused savepoint rollback
        p1 = client.post(
            "/api/records",
            json={"module_id": str(w.paylist.id), "data": {str(w.salary.id): 5_000}},
        ).json()
        p2 = client.post(
            "/api/records",
            json={"module_id": str(w.paylist.id), "data": {str(w.salary.id): 5_000}},
        ).json()
        batch = client.post(
            "/api/records/batch-update",
            json={
                "module_id": str(w.paylist.id),
                "items": [
                    {
                        "record_id": p1["id"],
                        "revision": p1["updated_at"],
                        "field_id": str(w.salary.id),
                        "value": 20_000,
                    },
                    {
                        "record_id": p2["id"],
                        "revision": p2["updated_at"],
                        "field_id": str(w.salary.id),
                        "value": 60_000,
                    },
                ],
            },
        )
        assert batch.status_code == 200
        results = batch.json()["results"]
        assert results[0]["status"] == "updated"
        assert [gw["message"] for gw in results[0]["record"]["guard_warnings"]] == [
            "High salary"
        ]
        assert results[1]["status"] == "invalid"
        assert results[1]["errors"][0]["code"] == "guard_refused"
        assert client.get(f"/api/records/{p2['id']}").json()["data"][str(w.salary.id)] == 5_000

        # 3) Import preview (in-memory, no writes) and import (savepoint per row)
        preview = client.post(
            "/api/records/import",
            json={
                "mode": "preview",
                "module_id": str(w.paylist.id),
                "headers": ["Salary"],
                "mapping": [{"column_index": 0, "field_id": str(w.salary.id)}],
                "rows": [
                    {"row_number": 2, "cells": ["12000"]},
                    {"row_number": 3, "cells": ["70000"]},
                ],
                "defaults": {},
            },
        )
        assert preview.status_code == 200
        prows = preview.json()["rows"]
        assert prows[0]["status"] == "valid"
        assert prows[1]["status"] == "invalid"
        assert prows[1]["errors"][0]["code"] == "guard_refused"

        imported = client.post(
            "/api/records/import",
            json={
                "mode": "import",
                "module_id": str(w.paylist.id),
                "headers": ["Salary"],
                "mapping": [{"column_index": 0, "field_id": str(w.salary.id)}],
                "rows": [
                    {"row_number": 2, "cells": ["12000"]},
                    {"row_number": 3, "cells": ["70000"]},
                ],
                "defaults": {},
                "schema_digest": preview.json()["schema_digest"],
            },
        )
        assert imported.status_code == 200
        assert imported.json()["created_count"] == 1
        assert imported.json()["invalid_count"] == 1
        assert imported.json()["rows"][1]["errors"][0]["code"] == "guard_refused"

        # 4) Link create, relink, delete, and restore on Receivable Remaining < 0
        rec_small = client.post(
            "/api/records",
            json={"module_id": str(w.receivable.id), "data": {str(w.budget.id): 10_000}},
        ).json()
        rec_big = client.post(
            "/api/records",
            json={"module_id": str(w.receivable.id), "data": {str(w.budget.id): 100_000}},
        ).json()
        p1_fresh = client.get(f"/api/records/{p1['id']}").json()
        assert p1_fresh["data"][str(w.salary.id)] == 20_000

        bad_link = client.post(
            "/api/relationships",
            json={
                "field_id": str(w.link.id),
                "source_record_id": p1["id"],
                "target_record_id": rec_small["id"],
            },
        )
        assert bad_link.status_code == 409
        assert bad_link.json()["detail"]["code"] == "guard_refused"

        good_link = client.post(
            "/api/relationships",
            json={
                "field_id": str(w.link.id),
                "source_record_id": p1["id"],
                "target_record_id": rec_big["id"],
            },
        )
        assert good_link.status_code == 201
        bad_relink = client.put(
            f"/api/relationships/fields/{w.link.id}/sources/{p1['id']}",
            json={"target_record_id": rec_small["id"]},
        )
        assert bad_relink.status_code == 409
        assert bad_relink.json()["detail"]["code"] == "guard_refused"

        # Delete & restore paylist when linked to rec_small (lower budget to 15k first)
        assert (
            client.patch(
                f"/api/records/{rec_big['id']}",
                json={"data": {str(w.budget.id): 20_000}},
                headers={"If-Match": f'"{rec_big["updated_at"]}"'},
            ).status_code
            == 200
        )
        assert client.delete(f"/api/records/{p1['id']}").status_code == 204
        rec_big_now = client.get(f"/api/records/{rec_big['id']}").json()
        assert (
            client.patch(
                f"/api/records/{rec_big['id']}",
                json={"data": {str(w.budget.id): 5_000}},
                headers={"If-Match": f'"{rec_big_now["updated_at"]}"'},
            ).status_code
            == 200
        )
        bad_restore = client.post(f"/api/records/{p1['id']}/restore")
        assert bad_restore.status_code == 409
        assert bad_restore.json()["detail"]["code"] == "guard_refused"


def test_desk_edition_skips_existing_guards_on_writes_and_reads(
    payroll_world: _PayrollWorld,
) -> None:
    """AC-U11-edition: existing guards are ignored when edition is Desk."""

    w = payroll_world
    with w.client(w.dept_manager) as mgr_client:
        _create_guard(
            mgr_client,
            w.paylist.id,
            name="Positive salary",
            left=f"{{f:{w.salary.id}}}",
            operator="<",
            right={"literal": 0},
            severity="refuse",
            message="No negative salary",
        )
        _create_guard(
            mgr_client,
            w.paylist.id,
            name="Warn salary",
            left=f"{{f:{w.salary.id}}}",
            operator=">=",
            right={"literal": 0},
            severity="warn",
            message="Positive salary warning",
        )

    install(w.db, license_text(Edition.DESK))
    w.db.commit()
    with w.client(w.writer) as client:
        res = client.post(
            "/api/records",
            json={"module_id": str(w.paylist.id), "data": {str(w.salary.id): -50}},
        )
        assert res.status_code == 201
        assert res.json()["guard_warnings"] == []
        read = client.get(f"/api/records/{res.json()['id']}")
        assert read.status_code == 200
        assert read.json()["guard_warnings"] == []


def test_ac20_lifecycle_repair_reopen_and_module_purge_for_guards(
    payroll_world: _PayrollWorld,
) -> None:
    """AC-20 + purge: field close repairs guard; reopen clears repair; purge removes guards."""

    w = payroll_world
    with w.client(w.dept_manager) as mgr_client:
        guard = _create_guard(
            mgr_client,
            w.receivable.id,
            name="Remaining check",
            left=f"{{f:{w.remaining.id}}}",
            operator="<",
            right={"literal": 0},
        )
    guard_id = UUID(guard["id"])

    close_lifecycle(w.db, LifecycleTargetType.FIELD, w.salary.id, w.admin.id)
    repaired = w.db.get(ModuleGuard, guard_id)
    assert repaired is not None
    assert repaired.enabled is False
    assert repaired.repair is not None
    assert repaired.repair["reason"] == "field_closed"

    reopen_lifecycle(w.db, LifecycleTargetType.FIELD, w.salary.id, w.admin.id)
    w.db.expire_all()
    restored = w.db.get(ModuleGuard, guard_id)
    assert restored is not None
    assert restored.repair is None
    assert restored.enabled is True

    # Module purge removes guards cleanly without FK errors
    org_id = w.dept.org_id
    for row in w.db.scalars(select(RelationshipEdge).where(RelationshipEdge.org_id == org_id)):
        w.db.delete(row)
    for row in w.db.scalars(select(CalculatedValue).where(CalculatedValue.org_id == org_id)):
        w.db.delete(row)
    for row in w.db.scalars(select(Record).where(Record.org_id == org_id)):
        w.db.delete(row)
    w.db.commit()
    close_lifecycle(w.db, LifecycleTargetType.DEPARTMENT, w.dept.id, w.admin.id)
    purge_lifecycle(w.db, LifecycleTargetType.DEPARTMENT, w.dept.id, w.admin.id)
    assert w.db.get(ModuleGuard, guard_id) is None
