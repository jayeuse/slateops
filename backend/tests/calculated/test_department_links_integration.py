"""U9: manager-created department links and Sandbox publish coexistence (PostgreSQL).

Covers AC-9 / Plan AC-4 & AC-5:
- POST /api/modules/{module_id}/links requires department manage (403 for module manage,
  write, guest; 404 for outsider / other org), enforces same-department targets (409),
  and rejects self-links (422).
- DELETE /api/links/{field_id} removes unused manager-created links, while refusing
  Sandbox-bound links (409 not_manager_link) and links used by rollups/lookups (409
  field_in_use with dependents).
- Republishing Sandbox structure keeps manager-added links and calculated fields open.
"""

from __future__ import annotations

from dataclasses import dataclass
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
from app.systems.openview.automations.links_router import router as links_router
from app.systems.openview.automations.router import router as calculated_router
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.designs.schemas import DesignField
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from tests.conftest import create_organization
from tests.live_session_support import with_live_session
from tests.rbac.support import (
    add_department,
    add_module,
    add_user,
    make_group_access,
    organization,
)
from tests.sandbox_publications.support import (
    bound_department,
    bound_field,
    bound_module,
    publish_revision,
    publish_structure,
    publishable_document,
)

pytestmark = pytest.mark.integration


@dataclass
class LinkWorld:
    db: Session
    department: Department
    other_department: Department
    paylist: Module
    receivable: Module
    other_module: Module
    salary: Field
    budget: Field
    manager: User
    module_manager: User
    writer: User
    guest: User
    admin: User
    outsider: User

    def client(self, key: str) -> TestClient:
        application = FastAPI()
        application.include_router(links_router, prefix="/api")
        application.include_router(calculated_router, prefix="/api")
        application.dependency_overrides[get_db] = lambda: self.db
        return with_live_session(TestClient(application), self.db, getattr(self, key))


@pytest.fixture
def link_world(integration_owner_db: Session) -> LinkWorld:
    db = integration_owner_db
    org = organization(db)
    dept = add_department(db, f"Finance {uuid7().hex[-8:]}")
    other_dept = add_department(db, f"HR {uuid7().hex[-8:]}")
    paylist = add_module(db, dept, f"Paylist {uuid7().hex[-8:]}")
    receivable = add_module(db, dept, f"Receivable {uuid7().hex[-8:]}")
    other_mod = add_module(db, other_dept, f"Staff {uuid7().hex[-8:]}")
    salary = Field(
        org_id=org.id,
        module_id=paylist.id,
        name="Salary",
        type=FieldType.DECIMAL,
        required=False,
        position=0,
        config={},
    )
    budget = Field(
        org_id=org.id,
        module_id=receivable.id,
        name="Budget",
        type=FieldType.DECIMAL,
        required=False,
        position=0,
        config={},
    )
    db.add_all([salary, budget])
    manager = add_user(db, "link-manager")
    make_group_access(db, [manager], dept, level=AccessLevel.MANAGE)
    # Readable, so the refusal under test is the department rule, not a hidden module.
    make_group_access(db, [manager], other_dept, other_mod, level=AccessLevel.READ)
    module_manager = add_user(db, "link-module-manager")
    make_group_access(db, [module_manager], dept, paylist, level=AccessLevel.MANAGE)
    make_group_access(db, [module_manager], dept, receivable, level=AccessLevel.READ)
    writer = add_user(db, "link-writer")
    make_group_access(db, [writer], dept, paylist, level=AccessLevel.WRITE)
    make_group_access(db, [writer], dept, receivable, level=AccessLevel.READ)
    guest = add_user(db, "link-guest", role=UserRole.GUEST)
    make_group_access(db, [guest], dept, paylist, level=AccessLevel.READ)
    make_group_access(db, [guest], dept, receivable, level=AccessLevel.READ)
    admin = add_user(db, "link-admin", role=UserRole.ADMIN)
    outsider = add_user(db, "link-outsider")
    db.flush()
    return LinkWorld(
        db=db,
        department=dept,
        other_department=other_dept,
        paylist=paylist,
        receivable=receivable,
        other_module=other_mod,
        salary=salary,
        budget=budget,
        manager=manager,
        module_manager=module_manager,
        writer=writer,
        guest=guest,
        admin=admin,
        outsider=outsider,
    )


def test_manager_creates_in_department_link_with_provenance(link_world: LinkWorld) -> None:
    """AC-9 / D4: department manage creates an in-department link with department provenance."""

    with link_world.client("manager") as client:
        resp = client.post(
            f"/api/modules/{link_world.paylist.id}/links",
            json={
                "name": "Receivable",
                "target_module_id": str(link_world.receivable.id),
                "multiple_targets": False,
                "multiple_sources": True,
            },
        )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["type"] == "relationship"
    assert body["added_by_department_id"] == str(link_world.department.id)
    assert body["relationship_target_module_id"] == str(link_world.receivable.id)
    assert body["position"] == 1

    link_world.db.expire_all()
    stored = link_world.db.get(Field, UUID(body["id"]))
    assert stored is not None
    assert stored.added_by_department_id == link_world.department.id


@pytest.mark.parametrize(
    ("actor", "expected"),
    [
        ("manager", 201),
        ("admin", 201),
        ("module_manager", 403),
        ("writer", 403),
        ("guest", 403),
        ("outsider", 404),
    ],
)
def test_create_link_requires_department_manage_on_real_access_rows(
    link_world: LinkWorld, actor: str, expected: int
) -> None:
    """AC-9 / D2: only department manage and admins pass; module manage/write/guest return 403."""

    with link_world.client(actor) as client:
        resp = client.post(
            f"/api/modules/{link_world.paylist.id}/links",
            json={
                "name": f"Receivable {actor}",
                "target_module_id": str(link_world.receivable.id),
                "multiple_targets": False,
                "multiple_sources": True,
            },
        )
    assert resp.status_code == expected, resp.text


def test_create_link_refuses_cross_department_self_link_and_other_org(
    link_world: LinkWorld,
) -> None:
    """AC-9: cross-department link -> 409; self-link -> 422; other-org module -> 404."""

    with link_world.client("manager") as client:
        cross = client.post(
            f"/api/modules/{link_world.paylist.id}/links",
            json={
                "name": "Staff Link",
                "target_module_id": str(link_world.other_module.id),
                "multiple_targets": False,
                "multiple_sources": True,
            },
        )
        assert cross.status_code == 409
        assert cross.json()["detail"]["code"] == "link_outside_department"

        self_link = client.post(
            f"/api/modules/{link_world.paylist.id}/links",
            json={
                "name": "Self Link",
                "target_module_id": str(link_world.paylist.id),
                "multiple_targets": False,
                "multiple_sources": True,
            },
        )
        assert self_link.status_code == 422
        assert self_link.json()["detail"]["code"] == "self_link"

        same_name = client.post(
            f"/api/modules/{link_world.paylist.id}/links",
            json={
                "name": "Salary",
                "target_module_id": str(link_world.receivable.id),
                "multiple_targets": False,
                "multiple_sources": True,
            },
        )
        assert same_name.status_code == 409
        assert same_name.json()["detail"]["code"] == "field_name_conflict"

        other_org = create_organization(link_world.db)
        other_dept = Department(org_id=other_org.id, department_name=f"Ext {uuid7().hex[-6:]}")
        link_world.db.add(other_dept)
        link_world.db.flush()
        other_mod = Module(
            org_id=other_org.id,
            department_id=other_dept.id,
            module_name=f"ExtMod {uuid7().hex[-6:]}",
        )
        link_world.db.add(other_mod)
        link_world.db.flush()
        hidden = client.post(
            f"/api/modules/{link_world.paylist.id}/links",
            json={
                "name": "Other Org",
                "target_module_id": str(other_mod.id),
                "multiple_targets": False,
                "multiple_sources": True,
            },
        )
        assert hidden.status_code == 404


def test_delete_manager_link_and_refuse_bound_or_in_use_link(link_world: LinkWorld) -> None:
    """AC-9: deleting manager link enforces not_manager_link, field_in_use, then closes cleanly."""

    db = link_world.db
    sandbox_link = Field(
        org_id=link_world.paylist.org_id,
        module_id=link_world.paylist.id,
        name="Sandbox Link",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=1,
        added_by_department_id=None,
        relationship_target_module_id=link_world.receivable.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
        config={},
    )
    mgr_link = Field(
        org_id=link_world.paylist.org_id,
        module_id=link_world.paylist.id,
        name="Receivable Link",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=2,
        added_by_department_id=link_world.department.id,
        relationship_target_module_id=link_world.receivable.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
        config={},
    )
    db.add_all([sandbox_link, mgr_link])
    db.flush()

    with link_world.client("manager") as client:
        bound_resp = client.delete(f"/api/links/{sandbox_link.id}")
        assert bound_resp.status_code == 409
        assert bound_resp.json()["detail"]["code"] == "not_manager_link"

        rollup_resp = client.post(
            f"/api/modules/{link_world.receivable.id}/calculated-fields",
            json={
                "name": "Total Pay",
                # An incoming link is named by its source module; two links come from it.
                "expression": (
                    f"SUM({{{link_world.paylist.module_name} via Receivable Link → Salary}})"
                ),
            },
        )
        assert rollup_resp.status_code == 201, rollup_resp.text
        rollup_id = rollup_resp.json()["id"]

        in_use_resp = client.delete(f"/api/links/{mgr_link.id}")
        assert in_use_resp.status_code == 409
        assert in_use_resp.json()["detail"]["code"] == "field_in_use"
        assert [d["id"] for d in in_use_resp.json()["detail"]["dependents"]] == [rollup_id]

        del_rollup = client.delete(f"/api/calculated-fields/{rollup_id}")
        assert del_rollup.status_code == 204
        del_link = client.delete(f"/api/links/{mgr_link.id}")
        assert del_link.status_code == 204

    db.expire_all()
    closed = db.get(Field, mgr_link.id)
    assert closed is not None and closed.is_deleted is True


def test_sandbox_publish_keeps_manager_link_and_rollup_open(
    integration_owner_db: Session,
) -> None:
    """AC-9 / D4: republishing Sandbox structure leaves manager links and rollups untouched."""

    db = integration_owner_db
    document = publishable_document()
    sample_mod_id = "sample-requests"
    salary_design_id = "sample-field-requests-salary"
    mod = next(m for m in document.design.modules if m.id == sample_mod_id)
    mod.fields.append(
        DesignField.model_validate(
            {
                "id": salary_design_id,
                "name": "Salary",
                "type": "Number",
                "required": False,
                "closed": False,
                "config": {"kind": "number", "defaultValue": None},
            }
        )
    )
    publisher, _ = publish_structure(db, document)
    source_mod = bound_module(db, sample_mod_id)
    target_mod = bound_module(db, "sample-equipment")
    dept = bound_department(db, "sample-operations")
    salary = bound_field(db, "field", f"{sample_mod_id}:{salary_design_id}")

    pos = db.scalars(
        select(Field.position).where(Field.module_id == source_mod.id, Field.is_deleted.is_(False))
    ).all()
    mgr_link = Field(
        org_id=source_mod.org_id,
        module_id=source_mod.id,
        name="Budget Ref",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=(max(pos) + 1) if pos else 0,
        added_by_department_id=dept.id,
        relationship_target_module_id=target_mod.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
        config={},
    )
    db.add(mgr_link)
    db.flush()

    rollup_pos = len(
        db.scalars(
            select(Field.id).where(Field.module_id == target_mod.id, Field.is_deleted.is_(False))
        ).all()
    )
    rollup = Field(
        org_id=target_mod.org_id,
        module_id=target_mod.id,
        name="Total Salary",
        type=FieldType.CALCULATED,
        required=False,
        position=rollup_pos,
        added_by_department_id=dept.id,
        config={
            "expression": f"SUM({{l:{mgr_link.id}:in:{salary.id}}})",
            "kind": "rollup",
            "result_type": "decimal",
            "repair": None,
        },
    )
    db.add(rollup)
    db.flush()

    publish_revision(db, publisher, document, "again")
    db.expire_all()
    assert db.get(Field, mgr_link.id) is not None and not db.get(Field, mgr_link.id).is_deleted
    assert db.get(Field, rollup.id) is not None and not db.get(Field, rollup.id).is_deleted
