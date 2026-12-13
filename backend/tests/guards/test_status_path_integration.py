"""SP-U3: status path route CRUD, validation, repair, and enforcement (PostgreSQL)."""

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

from app.common.dependencies.auth import get_current_user
from app.core.base_model import utc_now
from app.core.database import get_db
from app.systems.access.policy.models import AccessLevel, Group, GroupAccess, GroupMember
from app.systems.access.users.models import User, UserRole
from app.systems.manage.audit.context import set_audit_actor
from app.systems.manage.licensing import license_file
from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.models import InstallationLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.openview.automations.guards_router import router as guards_router
from app.systems.sandbox.calculated.repair import apply_repairs, clear_repairs, repair_impacts
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.router import router as records_router
from tests.licensing.support import development_public_key, install, license_text
from tests.live_session_support import with_live_session
from tests.organization_scope_support import scoped_override
from tests.rbac.support import add_department, add_module, add_user, make_group_access, organization

pytestmark = pytest.mark.integration


@dataclass
class _StatusWorld:
    db: Session
    dept: Department
    other_dept: Department
    requests: Module
    status: Field
    approver: Field
    requested_by: Field
    opt_draft: str
    opt_submitted: str
    opt_approved: str
    opt_rejected: str
    admin: User
    manager: User
    user_a: User
    user_b: User
    user_c: User
    leads_group: Group
    outside_group: Group

    def client(self, user: User) -> TestClient:
        app = FastAPI()
        app.include_router(guards_router, prefix="/api")
        app.include_router(records_router, prefix="/api")
        app.dependency_overrides[get_db] = lambda: self.db
        client = with_live_session(TestClient(app), self.db, user)

        # The shared test session keeps the last person, so bind this one per request,
        # as get_current_identity does on a real request's own session.
        def bound_user() -> User:
            set_audit_actor(self.db, user.id)
            return user

        app.dependency_overrides[get_current_user] = scoped_override(bound_user)
        return client


@pytest.fixture
def status_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> Iterator[_StatusWorld]:
    monkeypatch.setattr(license_file, "DEVELOPMENT_PUBLIC_KEY", development_public_key())
    forget_cached_state()
    db = integration_owner_db
    for row in db.scalars(select(InstallationLicense)).all():
        db.delete(row)
    db.flush()
    install(db, license_text(Edition.OFFICE))

    org = organization(db)
    suffix = uuid7().hex[-8:]
    dept = add_department(db, f"Payroll {suffix}")
    other_dept = add_department(db, f"Finance {suffix}")
    requests = add_module(db, dept, f"Requests {suffix}")

    admin = add_user(db, f"sp-admin-{suffix}", role=UserRole.ADMIN)
    manager = add_user(db, f"sp-mgr-{suffix}", role=UserRole.MEMBER)
    user_a = add_user(db, f"sp-a-{suffix}", role=UserRole.MEMBER)
    user_b = add_user(db, f"sp-b-{suffix}", role=UserRole.MEMBER)
    user_c = add_user(db, f"sp-c-{suffix}", role=UserRole.MEMBER)

    make_group_access(db, [manager], dept, None, level=AccessLevel.MANAGE)
    make_group_access(db, [user_a, user_b, user_c], dept, requests, level=AccessLevel.WRITE)

    leads = Group(org_id=org.id, name=f"Leads {suffix}", description="")
    outside = Group(org_id=org.id, name=f"Outside {suffix}", description="")
    db.add_all([leads, outside])
    db.flush()
    db.add_all(
        [
            GroupAccess(
                org_id=org.id,
                group_id=leads.id,
                department_id=dept.id,
                module_id=None,
                level=AccessLevel.READ.value,
            ),
            GroupMember(org_id=org.id, group_id=leads.id, user_id=user_a.id),
            GroupAccess(
                org_id=org.id,
                group_id=outside.id,
                department_id=other_dept.id,
                module_id=None,
                level=AccessLevel.READ.value,
            ),
        ]
    )

    opt_draft = str(uuid7())
    opt_submitted = str(uuid7())
    opt_approved = str(uuid7())
    opt_rejected = str(uuid7())

    status = Field(
        org_id=org.id,
        module_id=requests.id,
        name="Status",
        type=FieldType.SELECT,
        required=False,
        position=0,
        config={
            "options": [
                {"id": opt_draft, "label": "Draft"},
                {"id": opt_submitted, "label": "Submitted"},
                {"id": opt_approved, "label": "Approved"},
                {"id": opt_rejected, "label": "Rejected"},
            ]
        },
    )
    approver = Field(
        org_id=org.id,
        module_id=requests.id,
        name="Approver",
        type=FieldType.USER,
        required=False,
        position=1,
        config={},
    )
    requested_by = Field(
        org_id=org.id,
        module_id=requests.id,
        name="Requested by",
        type=FieldType.USER,
        required=False,
        position=2,
        config={},
    )
    db.add_all([status, approver, requested_by])
    db.commit()
    try:
        yield _StatusWorld(
            db=db,
            dept=dept,
            other_dept=other_dept,
            requests=requests,
            status=status,
            approver=approver,
            requested_by=requested_by,
            opt_draft=opt_draft,
            opt_submitted=opt_submitted,
            opt_approved=opt_approved,
            opt_rejected=opt_rejected,
            admin=admin,
            manager=manager,
            user_a=user_a,
            user_b=user_b,
            user_c=user_c,
            leads_group=leads,
            outside_group=outside,
        )
    finally:
        for row in db.scalars(select(InstallationLicense)).all():
            db.delete(row)
        db.commit()
        forget_cached_state()


def _ac23_moves(w: _StatusWorld) -> list[dict[str, Any]]:
    return [
        {
            "from": None,
            "to": w.opt_draft,
            "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
        },
        {
            "from": w.opt_draft,
            "to": w.opt_submitted,
            "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
        },
        {
            "from": w.opt_submitted,
            "to": w.opt_approved,
            "who": {
                "group_ids": [],
                "user_field_ids": [str(w.approver.id)],
                "except_user_field_ids": [str(w.requested_by.id)],
            },
        },
    ]


def _create_ac23_path(
    client: TestClient, w: _StatusWorld, *, name: str = "Approval path"
) -> dict[str, Any]:
    res = client.post(
        f"/api/modules/{w.requests.id}/guards",
        json={
            "name": name,
            "kind": "status_path",
            "severity": "refuse",
            "status_field_id": str(w.status.id),
            "moves": _ac23_moves(w),
        },
    )
    assert res.status_code == 201, res.text
    return dict(res.json())


def test_ac23_and_ac_sp1_to_sp5_status_path_rules(status_world: _StatusWorld) -> None:
    """AC-23 + AC-SP1..SP5: create, move, stored-user, except-fixed, clear, and no-bypass rules."""

    w = status_world
    sk, ak, rk = str(w.status.id), str(w.approver.id), str(w.requested_by.id)

    with w.client(w.manager) as mgr:
        guard = _create_ac23_path(mgr, w)
        assert guard["message"] == "Approval path"
        assert guard["status_field_id"] == str(w.status.id)

    # AC-SP1: create empty -> ok; Draft -> ok; Submitted -> 409
    with w.client(w.user_b) as b_client:
        empty_rec = b_client.post(
            "/api/records",
            json={"module_id": str(w.requests.id), "data": {}},
        )
        assert empty_rec.status_code == 201

        bad_start = b_client.post(
            "/api/records",
            json={"module_id": str(w.requests.id), "data": {sk: w.opt_submitted}},
        )
        assert bad_start.status_code == 409
        assert "From (empty): Draft." in bad_start.json()["detail"]["errors"][0]["message"]

        # AC-SP3: set Requested by from empty on create, then cannot change later
        rec = b_client.post(
            "/api/records",
            json={
                "module_id": str(w.requests.id),
                "data": {sk: w.opt_draft, ak: str(w.user_a.id)},
            },
        )
        assert rec.status_code == 201
        rec_body = rec.json()

        # Fill Requested by when previously empty -> allowed (SP-D7)
        fill_req = b_client.patch(
            f"/api/records/{rec_body['id']}",
            json={"data": {**rec_body["data"], rk: str(w.user_b.id)}},
            headers={"If-Match": f'"{rec_body["updated_at"]}"'},
        )
        assert fill_req.status_code == 200
        rec_body = fill_req.json()

        # AC-SP3: changing non-empty Requested by B -> C is refused
        edit_req = b_client.patch(
            f"/api/records/{rec_body['id']}",
            json={"data": {**rec_body["data"], rk: str(w.user_c.id)}},
            headers={"If-Match": f'"{rec_body["updated_at"]}"'},
        )
        assert edit_req.status_code == 409
        assert (
            "Requested by cannot change after it is set"
            in (edit_req.json()["detail"]["errors"][0]["message"])
        )

        # AC-23: B moves D -> S
        move_s = b_client.patch(
            f"/api/records/{rec_body['id']}",
            json={"data": {**rec_body["data"], sk: w.opt_submitted}},
            headers={"If-Match": f'"{rec_body["updated_at"]}"'},
        )
        assert move_s.status_code == 200
        rec_body = move_s.json()

        # AC-23: B cannot move S -> A
        b_approve = b_client.patch(
            f"/api/records/{rec_body['id']}",
            json={"data": {**rec_body["data"], sk: w.opt_approved}},
            headers={"If-Match": f'"{rec_body["updated_at"]}"'},
        )
        assert b_approve.status_code == 409
        assert "From Submitted: Approved." in b_approve.json()["detail"]["errors"][0]["message"]

        # AC-SP2: B sets Approver = B and Status = A in same save -> judged on stored Approver A
        self_promote = b_client.patch(
            f"/api/records/{rec_body['id']}",
            json={"data": {**rec_body["data"], ak: str(w.user_b.id), sk: w.opt_approved}},
            headers={"If-Match": f'"{rec_body["updated_at"]}"'},
        )
        assert self_promote.status_code == 409
        stored_now = b_client.get(f"/api/records/{rec_body['id']}").json()
        assert stored_now["data"][ak] == str(w.user_a.id)
        assert stored_now["data"][sk] == w.opt_submitted

    # AC-SP5: Admin X and Manager M have no bypass
    for actor in (w.admin, w.manager):
        with w.client(actor) as privileged:
            refused = privileged.patch(
                f"/api/records/{rec_body['id']}",
                json={"data": {**rec_body["data"], sk: w.opt_approved}},
                headers={"If-Match": f'"{rec_body["updated_at"]}"'},
            )
            assert refused.status_code == 409

    # AC-SP4: Clearing Status from Submitted is refused until Submitted -> (empty) is added
    with w.client(w.user_a) as a_client:
        clear_refused = a_client.patch(
            f"/api/records/{rec_body['id']}",
            json={"data": {**rec_body["data"], sk: None}},
            headers={"If-Match": f'"{rec_body["updated_at"]}"'},
        )
        assert clear_refused.status_code == 409

        # A moves S -> A (allowed)
        approved = a_client.patch(
            f"/api/records/{rec_body['id']}",
            json={"data": {**rec_body["data"], sk: w.opt_approved}},
            headers={"If-Match": f'"{rec_body["updated_at"]}"'},
        )
        assert approved.status_code == 200
        approved_body = approved.json()

        # AC-23: Anyone moving A -> D is refused ("From Approved: no moves.")
        back_to_draft = a_client.patch(
            f"/api/records/{approved_body['id']}",
            json={"data": {**approved_body["data"], sk: w.opt_draft}},
            headers={"If-Match": f'"{approved_body["updated_at"]}"'},
        )
        assert back_to_draft.status_code == 409
        assert (
            "From Approved: no moves." in (back_to_draft.json()["detail"]["errors"][0]["message"])
        )

    # AC-SP4 part 2: add Submitted -> (empty) and clear another record at Submitted
    with w.client(w.manager) as mgr:
        patched = mgr.patch(
            f"/api/guards/{guard['id']}",
            json={
                "moves": [
                    *_ac23_moves(w),
                    {
                        "from": w.opt_submitted,
                        "to": None,
                        "who": {
                            "group_ids": [],
                            "user_field_ids": [],
                            "except_user_field_ids": [],
                        },
                    },
                ]
            },
            headers={"If-Match": f'"{guard["updated_at"]}"'},
        )
        assert patched.status_code == 200

    with w.client(w.user_b) as b_client:
        r2 = b_client.post(
            "/api/records",
            json={"module_id": str(w.requests.id), "data": {sk: w.opt_draft}},
        ).json()
        r2 = b_client.patch(
            f"/api/records/{r2['id']}",
            json={"data": {**r2["data"], sk: w.opt_submitted}},
            headers={"If-Match": f'"{r2["updated_at"]}"'},
        ).json()
        cleared = b_client.patch(
            f"/api/records/{r2['id']}",
            json={"data": {**r2["data"], sk: None}},
            headers={"If-Match": f'"{r2["updated_at"]}"'},
        )
        assert cleared.status_code == 200
        assert cleared.json()["data"].get(sk) is None


def test_ac_sp10_save_validation_and_conflicts(status_world: _StatusWorld) -> None:
    """AC-SP10: start_person_field, status_path_exists, group, and default checks."""

    w = status_world
    with w.client(w.manager) as mgr:
        bad_start_person = mgr.post(
            f"/api/modules/{w.requests.id}/guards",
            json={
                "name": "Bad start",
                "kind": "status_path",
                "status_field_id": str(w.status.id),
                "moves": [
                    {
                        "from": None,
                        "to": w.opt_draft,
                        "who": {"user_field_ids": [str(w.approver.id)]},
                    }
                ],
            },
        )
        assert bad_start_person.status_code == 422
        assert bad_start_person.json()["detail"]["reason"] == "start_person_field"

        bad_group = mgr.post(
            f"/api/modules/{w.requests.id}/guards",
            json={
                "name": "Outside group",
                "kind": "status_path",
                "status_field_id": str(w.status.id),
                "moves": [
                    {
                        "from": None,
                        "to": w.opt_draft,
                        "who": {"group_ids": [str(w.outside_group.id)]},
                    }
                ],
            },
        )
        assert bad_group.status_code == 422
        assert bad_group.json()["detail"]["reason"] == "group_not_manageable"

        created = _create_ac23_path(mgr, w)
        duplicate = mgr.post(
            f"/api/modules/{w.requests.id}/guards",
            json={
                "name": "Second path",
                "kind": "status_path",
                "status_field_id": str(w.status.id),
                "moves": [{"from": None, "to": w.opt_draft, "who": {}}],
            },
        )
        assert duplicate.status_code == 409
        assert duplicate.json()["detail"]["code"] == "status_path_exists"

        kind_change = mgr.patch(
            f"/api/guards/{created['id']}",
            json={"kind": "condition"},
            headers={"If-Match": f'"{created["updated_at"]}"'},
        )
        assert kind_change.status_code == 422
        assert kind_change.json()["detail"]["reason"] == "kind_change_not_allowed"

    # defaultValue on a second select field without (empty) -> default move
    default_opt = str(uuid7())
    status_with_default = Field(
        org_id=w.requests.org_id,
        module_id=w.requests.id,
        name="Priority",
        type=FieldType.SELECT,
        required=False,
        position=3,
        config={
            "options": [
                {"id": default_opt, "label": "Normal"},
                {"id": str(uuid7()), "label": "Urgent"},
            ],
            "defaultValue": default_opt,
        },
    )
    w.db.add(status_with_default)
    w.db.commit()

    with w.client(w.manager) as mgr:
        missing_default_move = mgr.post(
            f"/api/modules/{w.requests.id}/guards",
            json={
                "name": "Default check",
                "kind": "status_path",
                "status_field_id": str(status_with_default.id),
                "moves": [{"from": default_opt, "to": None, "who": {}}],
            },
        )
        assert missing_default_move.status_code == 422
        assert missing_default_move.json()["detail"]["reason"] == "default_not_allowed"


def test_ac_sp11_close_and_reopen_approver_repair_and_enforcement(
    status_world: _StatusWorld,
) -> None:
    """AC-SP11 + SP-D9: closing Approver marks P Needs repair and refuses all Status moves."""

    w = status_world
    sk = str(w.status.id)
    with w.client(w.manager) as mgr:
        created = _create_ac23_path(mgr, w)
    guard_id = UUID(created["id"])

    with w.client(w.user_b) as b_client:
        rec = b_client.post(
            "/api/records",
            json={"module_id": str(w.requests.id), "data": {sk: w.opt_draft}},
        ).json()

    impacts = repair_impacts(w.db, {w.approver.id}, set(), set())
    assert any(item.kind == "guard" and item.id == guard_id for item in impacts)

    # The lifecycle close needs a published Sandbox document; these rows are seeded
    # directly, so this drives the repair step the close runs.
    w.approver.is_deleted = True
    w.approver.deleted_at = utc_now()
    apply_repairs(w.db, impacts, w.admin.id)
    w.db.commit()
    w.db.expire_all()
    repaired = w.db.get(ModuleGuard, guard_id)
    assert repaired is not None
    assert repaired.enabled is False
    assert repaired.repair is not None

    with w.client(w.user_b) as b_client:
        refused = b_client.patch(
            f"/api/records/{rec['id']}",
            json={"data": {**rec["data"], sk: w.opt_submitted}},
            headers={"If-Match": f'"{rec["updated_at"]}"'},
        )
        assert refused.status_code == 409
        assert (
            "needs repair; ask a department manager"
            in (refused.json()["detail"]["errors"][0]["message"])
        )

    w.approver.is_deleted = False
    w.approver.deleted_at = None
    w.db.flush()
    clear_repairs(w.db)
    w.db.commit()
    w.db.expire_all()
    restored = w.db.get(ModuleGuard, guard_id)
    assert restored is not None
    assert restored.repair is None
    assert restored.enabled is True

    with w.client(w.user_b) as b_client:
        moved = b_client.patch(
            f"/api/records/{rec['id']}",
            json={"data": {**rec["data"], sk: w.opt_submitted}},
            headers={"If-Match": f'"{rec["updated_at"]}"'},
        )
        assert moved.status_code == 200


def test_saving_a_repaired_status_path_enforces_it_again(status_world: _StatusWorld) -> None:
    """SP-D9: fixing a path by saving it must not leave it switched off."""

    w = status_world
    with w.client(w.manager) as mgr:
        created = _create_ac23_path(mgr, w)
    guard_id = UUID(created["id"])
    impacts = repair_impacts(w.db, {w.approver.id}, set(), set())
    w.approver.is_deleted = True
    w.approver.deleted_at = utc_now()
    apply_repairs(w.db, impacts, w.admin.id)
    w.db.commit()
    w.db.expire_all()
    broken = w.db.get(ModuleGuard, guard_id)
    assert broken is not None
    assert broken.repair is not None

    # The editor sends the stored "off" back with the corrected moves.
    with w.client(w.manager) as mgr:
        listed = mgr.get(f"/api/modules/{w.requests.id}/guards").json()
        rows = listed["items"] if isinstance(listed, dict) else listed
        current = next(row for row in rows if row["id"] == str(guard_id))
        fixed = mgr.patch(
            f"/api/guards/{guard_id}",
            json={"moves": _ac23_moves(w)[:2], "enabled": False},
            headers={"If-Match": f'"{current["updated_at"]}"'},
        )
    assert fixed.status_code == 200
    assert fixed.json()["repair"] is None
    assert fixed.json()["enabled"] is True


def test_ac_sp12_renamed_and_removed_option_labels(status_world: _StatusWorld) -> None:
    """AC-SP12: renamed options update refusal labels at once; removed options block saving."""

    w = status_world
    sk = str(w.status.id)
    with w.client(w.manager) as mgr:
        res = mgr.post(
            f"/api/modules/{w.requests.id}/guards",
            json={
                "name": "Approval path",
                "kind": "status_path",
                "status_field_id": str(w.status.id),
                "moves": [
                    *_ac23_moves(w),
                    {"from": w.opt_submitted, "to": w.opt_rejected, "who": {}},
                ],
            },
        )
        assert res.status_code == 201
        guard = res.json()

    # Rename Approved -> Signed Off and remove Rejected from Status config
    w.status.config = {
        "options": [
            {"id": w.opt_draft, "label": "Draft"},
            {"id": w.opt_submitted, "label": "Submitted"},
            {"id": w.opt_approved, "label": "Signed Off"},
        ]
    }
    w.db.commit()

    with w.client(w.user_b) as b_client:
        rec = b_client.post(
            "/api/records",
            json={"module_id": str(w.requests.id), "data": {sk: w.opt_draft}},
        ).json()
        refused = b_client.patch(
            f"/api/records/{rec['id']}",
            json={"data": {**rec["data"], sk: w.opt_approved}},
            headers={"If-Match": f'"{rec["updated_at"]}"'},
        )
        assert refused.status_code == 409
        assert (
            "Draft → Signed Off is not allowed."
            in (refused.json()["detail"]["errors"][0]["message"])
        )

    # Saving unchanged moves (with removed Rejected) fails with 422 move_invalid
    with w.client(w.manager) as mgr:
        bad_save = mgr.patch(
            f"/api/guards/{guard['id']}",
            json={"moves": guard["moves"]},
            headers={"If-Match": f'"{guard["updated_at"]}"'},
        )
        assert bad_save.status_code == 422
        assert bad_save.json()["detail"]["reason"] == "move_invalid"

        # Dropping the removed option move succeeds
        good_save = mgr.patch(
            f"/api/guards/{guard['id']}",
            json={"moves": _ac23_moves(w)},
            headers={"If-Match": f'"{guard["updated_at"]}"'},
        )
        assert good_save.status_code == 200


def test_guard_patch_refuses_severity_mixed_fields_and_a_duplicate_path(
    status_world: _StatusWorld,
) -> None:
    """PATCH keeps status fields on status paths only and one path per status field."""

    w = status_world
    priority_opt = w.opt_draft
    priority = Field(
        org_id=w.requests.org_id,
        module_id=w.requests.id,
        name="Priority",
        type=FieldType.SELECT,
        required=False,
        position=3,
        config={"options": [{"id": priority_opt, "label": "Normal"}]},
    )
    w.db.add(priority)
    w.db.commit()

    with w.client(w.manager) as mgr:
        first = _create_ac23_path(mgr, w)
        warn = mgr.patch(
            f"/api/guards/{first['id']}",
            json={"severity": "warn"},
            headers={"If-Match": f'"{first["updated_at"]}"'},
        )
        assert warn.status_code == 422, warn.text
        assert warn.json()["detail"]["message"] == "Status paths must have severity 'refuse'"

        second = mgr.post(
            f"/api/modules/{w.requests.id}/guards",
            json={
                "name": "Priority path",
                "kind": "status_path",
                "status_field_id": str(priority.id),
                "moves": [{"from": None, "to": priority_opt, "who": {}}],
            },
        )
        assert second.status_code == 201, second.text
        second_body = second.json()

        echoed = mgr.patch(
            f"/api/guards/{second_body['id']}",
            json={"status_field_id": str(priority.id)},
            headers={"If-Match": f'"{second_body["updated_at"]}"'},
        )
        assert echoed.status_code == 200, echoed.text
        assert echoed.json()["status_field_id"] == str(priority.id)

        duplicate = mgr.patch(
            f"/api/guards/{second_body['id']}",
            json={"status_field_id": str(w.status.id)},
            headers={"If-Match": f'"{echoed.json()["updated_at"]}"'},
        )
        assert duplicate.status_code == 409, duplicate.text
        assert duplicate.json()["detail"]["code"] == "status_path_exists"

        condition = mgr.post(
            f"/api/modules/{w.requests.id}/guards",
            json={
                "name": "Approver required",
                "kind": "condition",
                "severity": "refuse",
                "conditions": [
                    {
                        "left": f"{{f:{w.approver.id}}}",
                        "operator": "empty",
                        "right": None,
                    }
                ],
                "message": "Approver required",
            },
        )
        assert condition.status_code == 201, condition.text
        condition_body = condition.json()
        mixed = mgr.patch(
            f"/api/guards/{condition_body['id']}",
            json={"status_field_id": str(w.status.id)},
            headers={"If-Match": f'"{condition_body["updated_at"]}"'},
        )
        assert mixed.status_code == 422, mixed.text
        assert "only allowed for status_path" in mixed.json()["detail"]["message"]
