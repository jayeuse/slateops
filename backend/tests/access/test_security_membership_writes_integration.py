"""PostgreSQL tests for cloud membership-only writes, owner floor and session scoping."""

import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database.organization_scope import scope_session
from app.systems.access.identity.models import IdentitySession
from app.systems.access.users.membership import current_membership
from app.systems.access.users.models import Membership, PlatformOperator, User
from app.systems.manage.workspace.models import WorkspaceProfile
from tests.access.user_security_support import SecurityWorld, open_security_world
from tests.auth.provider_jwt_support import signed_access
from tests.conftest import create_member, create_organization, membership_of

pytest_plugins = ("tests.fake_provider_support",)
pytestmark = pytest.mark.integration


def _user_snapshot(db: Session, user_id: UUID) -> dict[str, Any]:
    row = db.get(User, user_id, populate_existing=True)
    assert row is not None
    return {column.name: getattr(row, column.name) for column in User.__table__.columns}


def _bearer(
    world: SecurityWorld, provider_user_id: UUID, provider_session_id: UUID
) -> dict[str, str]:
    token = signed_access(
        world.key,
        user_id=str(provider_user_id),
        session_id=str(provider_session_id),
        issuer=get_settings().supabase_auth_issuer,
        audience=get_settings().supabase_auth_audience,
        extra={"aal": "aal2"},
    )
    return {"Authorization": f"Bearer {token}"}


def _add_session(
    db: Session, user_id: UUID, provider_user_id: UUID, org_id: UUID | None
) -> IdentitySession:
    session = IdentitySession(
        user_id=user_id,
        active_org_id=org_id,
        provider_user_id=provider_user_id,
        provider_session_id=uuid4(),
        refresh_token_digest=uuid4().hex * 2,
        csrf_token_digest=uuid4().hex * 2,
        expires_at=datetime.now(UTC) + timedelta(days=1),
    )
    db.add(session)
    db.flush()
    return session


def _admitted(world: SecurityWorld, org_id: UUID) -> bool:
    """Whether the target person can act in ``org_id`` now: every request asks this."""
    with Session(world.owner) as db:
        scope_session(db, org_id)
        return current_membership(db, db.get(User, world.target_id)) is not None


@pytest.fixture
def world(
    fake_provider_account: Any, monkeypatch: pytest.MonkeyPatch
) -> Iterator[SecurityWorld]:
    # The actor signs in first: ``orgs`` takes the installation account's right away later.
    for state in open_security_world(fake_provider_account, monkeypatch):
        monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
        yield state


@pytest.fixture
def orgs(world: SecurityWorld) -> Iterator[tuple[UUID, UUID, UUID]]:
    """Return ``(org_a, org_b, owner_id)`` with the actor as a non-owner admin of ``org_a``."""
    with Session(world.owner) as db:
        org_a = membership_of(db, world.actor_id).org_id
        for row in db.scalars(
            select(PlatformOperator).where(PlatformOperator.user_id == world.actor_id)
        ):
            db.delete(row)
        owner, _ = create_member(
            db, db.get(WorkspaceProfile, org_a), "admin",
            username=f"cloud-owner-{uuid4().hex[:12]}",
            email=f"cloud-owner-{uuid4().hex[:12]}@example.test",
            status="active",
            supabase_user_id=uuid4(),
        )
        org_b = create_organization(db).id
        db.get(WorkspaceProfile, org_a).owner_user_id = owner.id
        owner_id = owner.id
        db.commit()
    try:
        yield org_a, org_b, owner_id
    finally:
        with Session(world.owner) as db:
            workspace_a = db.get(WorkspaceProfile, org_a)
            if workspace_a is not None:
                workspace_a.owner_user_id = None
            for row in db.scalars(
                select(IdentitySession).where(IdentitySession.user_id == owner_id)
            ):
                db.delete(row)
            for row in db.scalars(select(Membership).where(Membership.org_id == org_b)):
                db.delete(row)
            for row in db.scalars(select(Membership).where(Membership.user_id == owner_id)):
                db.delete(row)
            db.flush()
            owner_row = db.get(User, owner_id)
            if owner_row is not None:
                db.delete(owner_row)
            workspace_b = db.get(WorkspaceProfile, org_b)
            if workspace_b is not None:
                db.delete(workspace_b)
            db.commit()


def test_cloud_temporary_password_and_account_details_return_404_and_change_nothing(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """PC-9: temporary password and PATCH account details answer 404 without mutations."""
    org_a, _org_b, owner_id = orgs
    with Session(world.owner) as db:
        db.get(WorkspaceProfile, org_a).owner_user_id = world.actor_id
        before_user = _user_snapshot(db, world.target_id)
        before_role = membership_of(db, world.target_id).role
        db.commit()

    unauth = world.client.post(f"/api/users/{world.target_id}/temporary-password", json={})
    assert unauth.status_code == 404 and unauth.json()["detail"] == "Not Found"
    owner_temp = world.client.post(
        f"/api/users/{world.target_id}/temporary-password", json={}, headers=world.headers("aal2")
    )
    assert owner_temp.status_code == 404 and owner_temp.json()["detail"] == "Not Found"

    for payload in (
        {"username": "new-name"},
        {"display_name": "New Name"},
        {"job_title": "New Title"},
        {"display_name": "New Name", "role": "admin"},
        {"username": "new-name", "status": "disabled"},
    ):
        response = world.client.patch(
            f"/api/users/{world.target_id}", json=payload, headers=world.headers("aal2")
        )
        assert response.status_code == 404, (payload, response.text)
        assert response.json()["detail"] == "Not Found"

    with Session(world.owner) as db:
        assert _user_snapshot(db, world.target_id) == before_user
        assert membership_of(db, world.target_id).role == before_role
        db.get(WorkspaceProfile, org_a).owner_user_id = owner_id
        db.commit()


def test_cloud_pause_remove_and_restore_keep_account_and_other_org_session(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """PC-9 / W-2: pause, remove, and restore touch only membership and cut org A access."""
    org_a, org_b, _owner_id = orgs
    with Session(world.owner) as db:
        db.get(WorkspaceProfile, org_a).owner_user_id = world.actor_id
        target = db.get(User, world.target_id)
        assert target is not None
        create_member(db, db.get(WorkspaceProfile, org_b), user=target)
        before_user = _user_snapshot(db, world.target_id)
        db.commit()

    world.calls.clear()
    paused = world.client.patch(
        f"/api/users/{world.target_id}", json={"status": "disabled"}, headers=world.headers("aal2")
    )
    assert paused.status_code == 200, paused.text
    assert paused.json()["status"] == "disabled"
    assert not _admitted(world, org_a)
    assert _admitted(world, org_b)

    removed = world.client.delete(
        f"/api/users/{world.target_id}", headers=world.headers("aal2")
    )
    assert removed.status_code == 204, removed.text
    assert not _admitted(world, org_a)
    assert _admitted(world, org_b)

    restored = world.client.post(
        f"/api/users/{world.target_id}/restore", headers=world.headers("aal2")
    )
    assert restored.status_code == 200, restored.text
    assert _admitted(world, org_a)
    assert not any(str(world.target_provider_id) in path for _, path in world.calls)
    with Session(world.owner) as db:
        assert _user_snapshot(db, world.target_id) == before_user
        assert all(row.revoked_at is None for row in world.sessions())


def test_cloud_non_owner_admin_cannot_act_on_owner_or_change_security_policy(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """PC-8: non-owner admin cannot mutate the owner, end owner sessions, or edit security rules."""
    org_a, _org_b, owner_id = orgs
    with Session(world.owner) as db:
        owner = db.get(User, owner_id)
        assert owner is not None and owner.supabase_user_id is not None
        owner_provider_id = owner.supabase_user_id
        owner_email = owner.email
        owner_session = _add_session(db, owner_id, owner_provider_id, org_a)
        owner_session_id = owner_session.id
        db.commit()

    def owner_hook(request: httpx.Request) -> httpx.Response | None:
        if request.url.path == f"/auth/v1/admin/users/{owner_provider_id}":
            return httpx.Response(
                200, json={"id": str(owner_provider_id), "email": owner_email, "factors": []}
            )
        return None

    world.hook = owner_hook
    headers = world.headers("aal2")

    for payload in ({"status": "disabled"}, {"role": "member"}):
        res = world.client.patch(f"/api/users/{owner_id}", json=payload, headers=headers)
        assert res.status_code == 409
    assert world.client.delete(f"/api/users/{owner_id}", headers=headers).status_code == 409

    for suffix, body in (("/recovery", {}), ("/mfa/reset", {})):
        res = world.client.post(f"/api/users/{owner_id}{suffix}", json=body, headers=headers)
        assert res.status_code == 409, (suffix, res.text)
        assert res.json()["detail"]["code"] == "security_target_owner"

    assert world.client.delete(
        f"/api/users/{owner_id}/sessions/{owner_session_id}", headers=headers
    ).status_code == 409
    assert world.client.delete(
        f"/api/users/{owner_id}/sessions", headers=headers
    ).status_code == 409

    revision = world.client.get("/api/workspace/security", headers=headers).json()["revision"]
    for body in (
        {"revision": revision, "mfa_require_member": True},
        {"revision": revision, "ip_allow_list": ["10.0.0.0/8"]},
    ):
        res = world.client.patch("/api/workspace/security", json=body, headers=headers)
        assert res.status_code == 403, (body, res.text)
        assert res.json()["detail"]["code"] == "owner_required"


def test_cloud_session_revocation_only_ends_bound_organization_sessions(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """W-4: single, per-person and bulk revocation only end active_org_id == org_a sessions."""
    org_a, org_b, owner_id = orgs
    with Session(world.owner) as db:
        target = db.get(User, world.target_id)
        owner = db.get(User, owner_id)
        assert target is not None and owner is not None and owner.supabase_user_id is not None
        create_member(db, db.get(WorkspaceProfile, org_b), user=target)
        s_a1 = _add_session(db, target.id, world.target_provider_id, org_a)
        s_a2 = _add_session(db, target.id, world.target_provider_id, org_a)
        s_b = _add_session(db, target.id, world.target_provider_id, org_b)
        s_none = _add_session(db, target.id, world.target_provider_id, None)
        s_owner = _add_session(db, owner_id, owner.supabase_user_id, org_a)
        ids = (s_a1.id, s_a2.id, s_b.id, s_none.id, s_owner.id)
        db.commit()

    headers = world.headers("aal2")
    assert world.client.delete(
        f"/api/users/{world.target_id}/sessions/{ids[2]}", headers=headers
    ).status_code == 204
    assert world.client.delete(
        f"/api/users/{world.target_id}/sessions/{ids[0]}", headers=headers
    ).status_code == 204
    bulk = world.client.delete("/api/auth/admin-sessions", headers=headers)
    assert bulk.status_code == 204
    assert bulk.headers["X-Skipped-Shared-Accounts"] == "0"

    with Session(world.owner) as db:
        assert db.get(IdentitySession, ids[0]).revoked_at is not None
        assert db.get(IdentitySession, ids[1]).revoked_at is not None
        assert db.get(IdentitySession, ids[2]).revoked_at is None
        assert db.get(IdentitySession, ids[3]).revoked_at is None
        assert db.get(IdentitySession, ids[4]).revoked_at is None


def test_cloud_invitations_return_matching_shapes_for_known_and_unknown_emails(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """W-5: known and unknown email invitations return matching fields and delivery."""
    _org_a, org_b, _owner_id = orgs
    unknown_email = f"unknown-{uuid4().hex[:12]}@example.test"
    unknown_provider_id = uuid4()
    with Session(world.owner) as db:
        known, _ = create_member(
            db, db.get(WorkspaceProfile, org_b), "member",
            username=f"known-{uuid4().hex[:12]}",
            email=f"known-{uuid4().hex[:12]}@example.test",
            display_name="Real Private Name",
            job_title="Real Private Title",
            status="active",
            supabase_user_id=uuid4(),
        )
        known_email = known.email
        known_id = known.id
        db.commit()

    def invite_hook(request: httpx.Request) -> httpx.Response | None:
        if request.method == "POST" and request.url.path == "/auth/v1/admin/users":
            body = json.loads(request.content)
            return httpx.Response(
                200,
                json={
                    "id": str(unknown_provider_id),
                    "email": body["email"],
                    "app_metadata": body.get("app_metadata", {}),
                },
            )
        if request.method == "POST" and request.url.path == "/auth/v1/invite":
            return httpx.Response(
                200, json={"id": str(unknown_provider_id), "email": unknown_email}
            )
        return None

    world.hook = invite_hook
    try:
        r_known = world.client.post(
            "/api/auth/invitations",
            json={"email": known_email, "username": "typed_known"},
            headers=world.headers("aal2"),
        )
        r_unknown = world.client.post(
            "/api/auth/invitations",
            json={"email": unknown_email, "username": "typed_unknown"},
            headers=world.headers("aal2"),
        )
        assert r_known.status_code == 201, r_known.text
        assert r_unknown.status_code == 201, r_unknown.text
        for body, expected_email in (
            (r_known.json(), known_email),
            (r_unknown.json(), unknown_email),
        ):
            assert body["delivery"] == "email"
            assert body["invitation_url"] is None
            user = body["user"]
            assert user["email"] == expected_email
            assert user["username"] == expected_email
            assert user["display_name"] is None
            assert user["job_title"] is None
            assert user["status"] == "pending"
    finally:
        with Session(world.owner) as db:
            for email in (known_email, unknown_email):
                row = db.scalar(select(User).where(User.email == email))
                if row is not None:
                    for mem in db.scalars(select(Membership).where(Membership.user_id == row.id)):
                        db.delete(mem)
                    db.flush()
                    if row.id == known_id or row.email == unknown_email:
                        db.delete(row)
            db.commit()


def test_cloud_last_admin_cannot_be_paused_with_stray_server_admin_membership(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """W-3: a stray server-admin membership does not satisfy the last-admin count in cloud."""
    org_a, _org_b, owner_id = orgs
    with Session(world.owner) as db:
        db.get(WorkspaceProfile, org_a).owner_user_id = None
        membership_of(db, owner_id).status = "disabled"
        stray, _ = create_member(
            db, db.get(WorkspaceProfile, org_a), "admin",
            username=f"stray-op-{uuid4().hex[:12]}",
            email=f"stray-op-{uuid4().hex[:12]}@example.test",
            status="active",
        )
        db.add(PlatformOperator(user_id=stray.id))
        db.commit()
        stray_id = stray.id
    try:
        headers = world.headers("aal2")
        res = world.client.patch(
            f"/api/users/{world.actor_id}", json={"status": "disabled"}, headers=headers
        )
        assert res.status_code == 409, res.text
        with Session(world.owner) as db:
            assert membership_of(db, world.actor_id).status == "active"
    finally:
        with Session(world.owner) as db:
            for row in db.scalars(
                select(PlatformOperator).where(PlatformOperator.user_id == stray_id)
            ):
                db.delete(row)
            for row in db.scalars(select(Membership).where(Membership.user_id == stray_id)):
                db.delete(row)
            db.flush()
            stray_row = db.get(User, stray_id)
            if stray_row is not None:
                db.delete(stray_row)
            db.commit()


def test_on_premise_control_disable_updates_account_status_and_revokes_sessions(
    world: SecurityWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """W-6: on premise, disabling a single-organization member still disables the account."""
    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    res = world.client.patch(
        f"/api/users/{world.target_id}", json={"status": "disabled"}, headers=world.headers("aal2")
    )
    assert res.status_code == 200, res.text
    with Session(world.owner) as db:
        target = db.get(User, world.target_id)
        assert target is not None and target.status == "disabled"
        assert target.tokens_valid_after is not None
        assert all(row.revoked_at is not None for row in world.sessions())
