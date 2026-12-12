"""SP-U4: status path checks across batch, import, rules, restore, links, and bearer."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies import auth as auth_dep
from app.common.dependencies.auth import get_current_user
from app.core.database import get_db
from app.core.integrations.supabase_auth import (
    ProviderAccessIdentity,
    ProviderFactor,
    ProviderUser,
)
from app.systems.access.identity.models import IdentitySession
from app.systems.access.policy.models import AccessLevel, Group, GroupMember
from app.systems.access.users.models import User, UserRole
from app.systems.manage.audit.context import set_audit_actor
from app.systems.manage.licensing import license_file
from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.models import InstallationLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.openview.automations.guards_router import router as guards_router
from app.systems.sandbox.automations.models import Automation, AutomationRun
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.execution import claim_due_events
from app.systems.sandbox.record_triggers.runner import execute_claim
from app.systems.sandbox.records.batch_router import router as batch_router
from app.systems.sandbox.records.import_router import router as import_router
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.router import create_record, update_record
from app.systems.sandbox.records.router import router as records_router
from app.systems.sandbox.records.schemas import RecordCreate, RecordUpdate
from app.systems.sandbox.relationships.router import router as relationships_router
from tests.licensing.support import development_public_key, install, license_text
from tests.live_session_support import with_live_session
from tests.organization_scope_support import scoped_override
from tests.rbac.support import add_department, add_module, add_user, make_group_access, organization
from tests.record_versions import record_version
from tests.sandbox_record_triggers.support import option_id

pytestmark = pytest.mark.integration


@dataclass
class _WritePathsWorld:
    db: Session
    dept: Department
    requests: Module
    notes_mod: Module
    status: Field
    approver: Field
    requested_by: Field
    link_field: Field
    opt_draft: str
    opt_submitted: str
    opt_approved: str
    admin: User
    manager: User
    user_a: User
    user_b: User

    def client(self, user: User) -> TestClient:
        app = FastAPI()
        for r in (
            guards_router,
            records_router,
            batch_router,
            import_router,
            relationships_router,
        ):
            app.include_router(r, prefix="/api")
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
def write_paths_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> Iterator[_WritePathsWorld]:
    monkeypatch.setattr(license_file, "DEVELOPMENT_PUBLIC_KEY", development_public_key())
    forget_cached_state()
    db = integration_owner_db
    for row in db.scalars(select(InstallationLicense)).all():
        db.delete(row)
    db.flush()
    install(db, license_text(Edition.OFFICE))

    org = organization(db)
    suffix = uuid7().hex[-8:]
    dept = add_department(db, f"Payroll WP {suffix}")
    requests = add_module(db, dept, f"Requests {suffix}")
    notes_mod = add_module(db, dept, f"Notes {suffix}")

    admin = add_user(db, f"wp-admin-{suffix}", role=UserRole.ADMIN)
    manager = add_user(db, f"wp-mgr-{suffix}", role=UserRole.MEMBER)
    user_a = add_user(db, f"wp-a-{suffix}", role=UserRole.MEMBER)
    user_b = add_user(db, f"wp-b-{suffix}", role=UserRole.MEMBER)

    make_group_access(db, [manager], dept, None, level=AccessLevel.MANAGE)
    make_group_access(db, [user_a, user_b], dept, requests, level=AccessLevel.WRITE)
    make_group_access(db, [user_a, user_b], dept, notes_mod, level=AccessLevel.WRITE)

    opt_draft = str(uuid7())
    opt_submitted = str(uuid7())
    opt_approved = str(uuid7())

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
    link_field = Field(
        org_id=org.id,
        module_id=notes_mod.id,
        name="Request",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=0,
        config={},
        relationship_target_module_id=requests.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
    )
    db.add_all([status, approver, requested_by, link_field])
    db.flush()

    path_guard = ModuleGuard(
        org_id=org.id,
        module_id=requests.id,
        added_by_department_id=dept.id,
        name="Approval path",
        kind="status_path",
        severity="refuse",
        match="all",
        conditions=[],
        required_field_id=None,
        status_field_id=status.id,
        moves=[
            {
                "from": None,
                "to": opt_draft,
                "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
            },
            {
                "from": opt_draft,
                "to": opt_submitted,
                "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
            },
            {
                "from": opt_submitted,
                "to": opt_approved,
                "who": {
                    "group_ids": [],
                    "user_field_ids": [str(approver.id)],
                    "except_user_field_ids": [str(requested_by.id)],
                },
            },
        ],
        message="Approval path",
        enabled=True,
        position=0,
    )
    db.add(path_guard)
    db.commit()
    try:
        yield _WritePathsWorld(
            db=db,
            dept=dept,
            requests=requests,
            notes_mod=notes_mod,
            status=status,
            approver=approver,
            requested_by=requested_by,
            link_field=link_field,
            opt_draft=opt_draft,
            opt_submitted=opt_submitted,
            opt_approved=opt_approved,
            admin=admin,
            manager=manager,
            user_a=user_a,
            user_b=user_b,
        )
    finally:
        for row in db.scalars(select(InstallationLicense)).all():
            db.delete(row)
        db.commit()
        forget_cached_state()


def test_batch_refuses_only_the_bad_move(write_paths_world: _WritePathsWorld) -> None:
    """AC-SP6: batch update refuses only the invalid move and saves the other two records."""

    w = write_paths_world
    sk, ak = str(w.status.id), str(w.approver.id)

    with w.client(w.user_b) as b_client:
        r1 = b_client.post(
            "/api/records",
            json={"module_id": str(w.requests.id), "data": {sk: w.opt_draft, ak: str(w.user_a.id)}},
        ).json()
        r2 = b_client.post(
            "/api/records",
            json={"module_id": str(w.requests.id), "data": {sk: w.opt_draft, ak: str(w.user_a.id)}},
        ).json()
        r3 = b_client.post(
            "/api/records",
            json={"module_id": str(w.requests.id), "data": {sk: w.opt_draft, ak: str(w.user_a.id)}},
        ).json()
        # Move r2 to Submitted so B attempting S -> A is refused, while r1/r3 D -> S pass
        r2 = b_client.patch(
            f"/api/records/{r2['id']}",
            json={"data": {**r2["data"], sk: w.opt_submitted}},
            headers={"If-Match": f'"{r2["updated_at"]}"'},
        ).json()

        batch = b_client.post(
            "/api/records/batch-update",
            json={
                "module_id": str(w.requests.id),
                "items": [
                    {
                        "record_id": r1["id"],
                        "revision": r1["updated_at"],
                        "field_id": sk,
                        "value": w.opt_submitted,
                    },
                    {
                        "record_id": r2["id"],
                        "revision": r2["updated_at"],
                        "field_id": sk,
                        "value": w.opt_approved,
                    },
                    {
                        "record_id": r3["id"],
                        "revision": r3["updated_at"],
                        "field_id": sk,
                        "value": w.opt_submitted,
                    },
                ],
            },
        )
        assert batch.status_code == 200
        results = batch.json()["results"]
        assert results[0]["status"] == "updated"
        assert results[1]["status"] == "invalid"
        assert results[1]["errors"][0]["code"] == "guard_refused"
        assert "From Submitted: Approved." in results[1]["errors"][0]["message"]
        assert results[2]["status"] == "updated"

        assert b_client.get(f"/api/records/{r1['id']}").json()["data"][sk] == w.opt_submitted
        assert b_client.get(f"/api/records/{r2['id']}").json()["data"][sk] == w.opt_submitted
        assert b_client.get(f"/api/records/{r3['id']}").json()["data"][sk] == w.opt_submitted


def test_import_preview_and_write_refuse_a_start_value(
    write_paths_world: _WritePathsWorld,
) -> None:
    """AC-SP7: import preview and write refuse Approved start row and import Draft rows."""

    w = write_paths_world
    with w.client(w.admin) as admin_client:
        preview = admin_client.post(
            "/api/records/import",
            json={
                "mode": "preview",
                "module_id": str(w.requests.id),
                "headers": ["Status"],
                "mapping": [{"column_index": 0, "field_id": str(w.status.id)}],
                "rows": [
                    {"row_number": 2, "cells": ["Draft"]},
                    {"row_number": 3, "cells": ["Approved"]},
                    {"row_number": 4, "cells": ["Draft"]},
                ],
                "defaults": {},
            },
        )
        assert preview.status_code == 200
        prows = preview.json()["rows"]
        assert prows[0]["status"] == "valid"
        assert prows[1]["status"] == "invalid"
        assert prows[1]["errors"][0]["code"] == "guard_refused"
        assert "From (empty): Draft." in prows[1]["errors"][0]["message"]
        assert prows[2]["status"] == "valid"

        imported = admin_client.post(
            "/api/records/import",
            json={
                "mode": "import",
                "module_id": str(w.requests.id),
                "headers": ["Status"],
                "mapping": [{"column_index": 0, "field_id": str(w.status.id)}],
                "rows": [
                    {"row_number": 2, "cells": ["Draft"]},
                    {"row_number": 3, "cells": ["Approved"]},
                    {"row_number": 4, "cells": ["Draft"]},
                ],
                "defaults": {},
                "schema_digest": preview.json()["schema_digest"],
            },
        )
        assert imported.status_code == 200
        body = imported.json()
        assert body["created_count"] == 2
        assert body["invalid_count"] == 1
        assert body["rows"][1]["errors"][0]["code"] == "guard_refused"
        assert "From (empty): Draft." in body["rows"][1]["errors"][0]["message"]


def test_rule_cannot_make_a_person_move(
    write_paths_world: _WritePathsWorld,
) -> None:
    """AC-SP8: a rule fails on a person-restricted move; an open move succeeds."""

    w = write_paths_world
    suffix = uuid7().hex[-8:]
    department = add_department(w.db, f"Rule moves {suffix}")
    module = add_module(w.db, department, f"Move requests {suffix}")
    actor = add_user(w.db, f"move-admin-{suffix}", role=UserRole.ADMIN)
    opt_open, opt_in_progress, opt_closed = str(uuid7()), str(uuid7()), str(uuid7())
    low, high = str(uuid7()), str(uuid7())
    status_field = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Status",
        type=FieldType.SELECT,
        required=False,
        position=0,
        config={
            "options": [
                {"id": opt_open, "label": "Open"},
                {"id": opt_in_progress, "label": "In progress"},
                {"id": opt_closed, "label": "Complete"},
            ]
        },
    )
    priority_field = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Priority",
        type=FieldType.SELECT,
        required=False,
        position=1,
        config={"options": [{"id": low, "label": "Low"}, {"id": high, "label": "High"}]},
    )
    req_num_field = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Request number",
        type=FieldType.TEXT,
        required=False,
        position=2,
        config={},
    )
    w.db.add_all([status_field, priority_field, req_num_field])
    w.db.flush()
    assert option_id(status_field, "In progress") == opt_in_progress
    assert option_id(priority_field, "High") == high

    assignee = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Assignee",
        type=FieldType.USER,
        required=False,
        position=10,
        config={},
    )
    w.db.add(assignee)
    w.db.flush()

    path_guard = ModuleGuard(
        org_id=module.org_id,
        module_id=module.id,
        added_by_department_id=module.department_id,
        name="P",
        kind="status_path",
        severity="refuse",
        match="all",
        conditions=[],
        required_field_id=None,
        status_field_id=status_field.id,
        moves=[
            {
                "from": None,
                "to": opt_open,
                "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
            },
            {
                "from": opt_open,
                "to": opt_in_progress,
                "who": {
                    "group_ids": [],
                    "user_field_ids": [str(assignee.id)],
                    "except_user_field_ids": [],
                },
            },
            {
                "from": opt_open,
                "to": opt_closed,
                "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
            },
        ],
        message="P",
        enabled=True,
        position=0,
    )
    rule_restricted = Automation(
        org_id=module.org_id,
        module_id=module.id,
        added_by_department_id=module.department_id,
        name="Rule restricted move",
        enabled=True,
        when_kind="field-changed",
        when_field_id=priority_field.id,
        match="all",
        conditions=[],
        actions=[
            {
                "kind": "set_field",
                "field_id": str(status_field.id),
                "value": {"literal": opt_in_progress},
            }
        ],
        position=0,
    )
    rule_open = Automation(
        org_id=module.org_id,
        module_id=module.id,
        added_by_department_id=module.department_id,
        name="Rule open move",
        enabled=True,
        when_kind="field-changed",
        when_field_id=priority_field.id,
        match="all",
        conditions=[],
        actions=[
            {
                "kind": "set_field",
                "field_id": str(status_field.id),
                "value": {"literal": opt_closed},
            }
        ],
        position=1,
    )
    w.db.add_all([path_guard, rule_restricted, rule_open])
    w.db.flush()

    set_audit_actor(w.db, actor.id)
    rec = create_record(
        RecordCreate(
            module_id=module.id,
            data={
                str(req_num_field.id): "REQ-SP8",
                str(priority_field.id): low,
                str(status_field.id): opt_open,
                str(assignee.id): str(actor.id),
            },
        ),
        actor,
        w.db,
    )
    w.db.commit()
    while True:
        claims = claim_due_events(w.db)
        w.db.commit()
        if not claims:
            break
        for c in claims:
            execute_claim(w.db, c)
            w.db.commit()

    set_audit_actor(w.db, actor.id)
    update_record(
        rec.id,
        RecordUpdate(data={**rec.data, str(priority_field.id): high}),
        actor,
        w.db,
        if_match=record_version(w.db, rec.id),
    )
    w.db.commit()

    claim = claim_due_events(w.db)[0]
    w.db.commit()
    assert execute_claim(w.db, claim)
    w.db.commit()

    run_restricted = w.db.scalar(
        select(AutomationRun).where(
            AutomationRun.event_id == claim.id, AutomationRun.automation_id == rule_restricted.id
        )
    )
    assert run_restricted is not None
    assert run_restricted.state == "failed"
    assert run_restricted.message == "Refused by guard P"

    run_open = w.db.scalar(
        select(AutomationRun).where(
            AutomationRun.event_id == claim.id, AutomationRun.automation_id == rule_open.id
        )
    )
    assert run_open is not None
    assert run_open.state == "succeeded"

    refreshed = w.db.get(Record, rec.id)
    assert refreshed is not None
    assert refreshed.data[str(status_field.id)] == opt_closed


def test_restore_and_link_are_not_moves(write_paths_world: _WritePathsWorld) -> None:
    """AC-SP9: restoring an Approved record and linking/unlinking it are not refused by P."""

    w = write_paths_world
    sk, ak = str(w.status.id), str(w.approver.id)

    with w.client(w.user_b) as b_client:
        req = b_client.post(
            "/api/records",
            json={"module_id": str(w.requests.id), "data": {sk: w.opt_draft, ak: str(w.user_a.id)}},
        ).json()
        req = b_client.patch(
            f"/api/records/{req['id']}",
            json={"data": {**req["data"], sk: w.opt_submitted}},
            headers={"If-Match": f'"{req["updated_at"]}"'},
        ).json()
        note = b_client.post(
            "/api/records",
            json={"module_id": str(w.notes_mod.id), "data": {}},
        ).json()

    with w.client(w.user_a) as a_client:
        req = a_client.patch(
            f"/api/records/{req['id']}",
            json={"data": {**req["data"], sk: w.opt_approved}},
            headers={"If-Match": f'"{req["updated_at"]}"'},
        ).json()

    with w.client(w.user_b) as b_client:
        link = b_client.post(
            "/api/relationships",
            json={
                "field_id": str(w.link_field.id),
                "source_record_id": note["id"],
                "target_record_id": req["id"],
            },
        )
        assert link.status_code == 201
        unlink = b_client.delete(f"/api/relationships/{link.json()['id']}")
        assert unlink.status_code == 204

        assert b_client.delete(f"/api/records/{req['id']}").status_code == 204
        restored = b_client.post(f"/api/records/{req['id']}/restore")
        assert restored.status_code == 200
        assert restored.json()["data"][sk] == w.opt_approved


def test_bearer_session_is_judged_as_its_user(
    write_paths_world: _WritePathsWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Bearer token resolution binds audit actor via _resolve_identity without auth overrides."""

    w = write_paths_world
    sk, ak = str(w.status.id), str(w.approver.id)

    with w.client(w.user_b) as b_client:
        req = b_client.post(
            "/api/records",
            json={"module_id": str(w.requests.id), "data": {sk: w.opt_draft, ak: str(w.user_a.id)}},
        ).json()
        req = b_client.patch(
            f"/api/records/{req['id']}",
            json={"data": {**req["data"], sk: w.opt_submitted}},
            headers={"If-Match": f'"{req["updated_at"]}"'},
        ).json()

    now = datetime.now(UTC)
    sub_a, sub_b = uuid7(), uuid7()
    sess_a, sess_b = uuid7(), uuid7()
    w.user_a.supabase_user_id = sub_a
    w.user_b.supabase_user_id = sub_b
    id_a = IdentitySession(
        id=uuid7(),
        user_id=w.user_a.id,
        provider_user_id=sub_a,
        provider_session_id=sess_a,
        refresh_token_digest=uuid7().hex + uuid7().hex,
        csrf_token_digest=uuid7().hex + uuid7().hex,
        created_at=now,
        refreshed_at=now,
        expires_at=now + timedelta(hours=1),
    )
    id_b = IdentitySession(
        id=uuid7(),
        user_id=w.user_b.id,
        provider_user_id=sub_b,
        provider_session_id=sess_b,
        refresh_token_digest=uuid7().hex + uuid7().hex,
        csrf_token_digest=uuid7().hex + uuid7().hex,
        created_at=now,
        refreshed_at=now,
        expires_at=now + timedelta(hours=1),
    )
    w.db.add_all([id_a, id_b])
    w.db.commit()

    tokens = {
        "token-a": (
            ProviderAccessIdentity(sub_a, sess_a, now, now + timedelta(minutes=10), "aal2"),
            w.user_a,
            id_a,
        ),
        "token-b": (
            ProviderAccessIdentity(sub_b, sess_b, now, now + timedelta(minutes=10), "aal2"),
            w.user_b,
            id_b,
        ),
    }

    fake_client = SimpleNamespace(
        verify_access_token=lambda raw: tokens[raw][0],
        get_admin_user=lambda pid: ProviderUser(
            id=pid,
            banned_until=None,
            email="user@example.com",
            factors=(ProviderFactor(uuid7(), "totp", "verified"),),
        ),
    )
    monkeypatch.setattr(auth_dep, "get_supabase_auth_client", lambda: fake_client)
    monkeypatch.setattr(
        auth_dep,
        "resolve_provider_session",
        lambda _db, claims, *_a, **_kw: next(
            (user, sess) for cid, user, sess in tokens.values() if cid.user_id == claims.user_id
        ),
    )

    app = FastAPI()
    app.include_router(records_router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: w.db
    bearer_client = TestClient(app)

    denied = bearer_client.patch(
        f"/api/records/{req['id']}",
        json={"data": {**req["data"], sk: w.opt_approved}},
        headers={
            "Authorization": "Bearer token-b",
            "X-Org": str(w.requests.org_id),
            "If-Match": f'"{req["updated_at"]}"',
        },
    )
    assert denied.status_code == 409

    allowed = bearer_client.patch(
        f"/api/records/{req['id']}",
        json={"data": {**req["data"], sk: w.opt_approved}},
        headers={
            "Authorization": "Bearer token-a",
            "X-Org": str(w.requests.org_id),
            "If-Match": f'"{req["updated_at"]}"',
        },
    )
    assert allowed.status_code == 200
    assert allowed.json()["data"][sk] == w.opt_approved


def test_import_preview_reads_group_membership_for_a_group_move(
    write_paths_world: _WritePathsWorld,
) -> None:
    """A start move limited to a group is judged by the importer's live groups."""

    w = write_paths_world
    suffix = uuid7().hex[-8:]
    group = Group(org_id=w.requests.org_id, name=f"Importers {suffix}", description="")
    w.db.add(group)
    w.db.flush()
    w.db.add(
        GroupMember(
            org_id=w.requests.org_id,
            group_id=group.id,
            user_id=w.admin.id,
        )
    )
    guard = w.db.scalar(
        select(ModuleGuard).where(
            ModuleGuard.module_id == w.requests.id,
            ModuleGuard.status_field_id == w.status.id,
            ModuleGuard.kind == "status_path",
            ModuleGuard.is_deleted.is_(False),
        )
    )
    assert guard is not None
    guard.moves = [
        {
            "from": None,
            "to": w.opt_draft,
            "who": {
                "group_ids": [str(group.id)],
                "user_field_ids": [],
                "except_user_field_ids": [],
            },
        }
    ]
    w.db.commit()

    with w.client(w.admin) as admin_client:
        preview = admin_client.post(
            "/api/records/import",
            json={
                "mode": "preview",
                "module_id": str(w.requests.id),
                "headers": ["Status"],
                "mapping": [{"column_index": 0, "field_id": str(w.status.id)}],
                "rows": [{"row_number": 2, "cells": ["Draft"]}],
                "defaults": {},
            },
        )
        assert preview.status_code == 200, preview.text
        assert preview.json()["rows"][0]["status"] == "valid"
