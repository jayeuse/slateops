"""PostgreSQL tests for cloud membership-only writes, owner floor and session scoping."""

import json
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database.organization_scope import scope_session
from app.systems.access.identity.models import IdentitySession
from app.systems.access.policy.checks import require_live_session
from app.systems.access.users.membership import current_membership
from app.systems.access.users.models import Membership, PlatformOperator, User
from app.systems.access.users.organization_sessions import end_single_organization_session
from app.systems.manage.workspace.models import WorkspaceProfile
from tests.access.cloud_plan_support import give_office, remove_licenses
from tests.access.user_security_support import SecurityWorld, open_security_world
from tests.conftest import create_member, create_organization, membership_of

pytest_plugins = ("tests.fake_provider_support",)
pytestmark = pytest.mark.integration


def _user_snapshot(db: Session, user_id: UUID) -> dict[str, Any]:
    row = db.get(User, user_id, populate_existing=True)
    assert row is not None
    return {column.name: getattr(row, column.name) for column in User.__table__.columns}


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
def world(fake_provider_account: Any, monkeypatch: pytest.MonkeyPatch) -> Iterator[SecurityWorld]:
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
            db,
            db.get(WorkspaceProfile, org_a),
            "admin",
            username=f"cloud-owner-{uuid4().hex[:12]}",
            email=f"cloud-owner-{uuid4().hex[:12]}@example.test",
            status="active",
            supabase_user_id=uuid4(),
        )
        org_b = create_organization(db).id
        db.get(WorkspaceProfile, org_a).owner_user_id = owner.id
        owner_id = owner.id
        # Some tests make the actor the owner: the plan of the owner decides (P2).
        give_office(db, owner_id, world.actor_id)
        db.commit()
    try:
        yield org_a, org_b, owner_id
    finally:
        with Session(world.owner) as db:
            remove_licenses(db, owner_id, world.actor_id)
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

    removed = world.client.delete(f"/api/users/{world.target_id}", headers=world.headers("aal2"))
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
        membership_of(db, owner_id).invitation_accepted_at = datetime.now(UTC)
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

    assert (
        world.client.delete(
            f"/api/users/{owner_id}/sessions/{owner_session_id}", headers=headers
        ).status_code
        == 409
    )
    assert (
        world.client.delete(f"/api/users/{owner_id}/sessions", headers=headers).status_code == 409
    )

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
    """Y1 (shared): ending sessions keeps other accepted orgs and marks ended_org_ids."""
    org_a, org_b, owner_id = orgs
    now = datetime.now(UTC)
    with Session(world.owner) as db:
        target = db.get(User, world.target_id)
        owner = db.get(User, owner_id)
        assert target is not None and owner is not None and owner.supabase_user_id is not None
        create_member(db, db.get(WorkspaceProfile, org_b), user=target, invitation_accepted_at=now)
        s_a1 = _add_session(db, target.id, world.target_provider_id, org_a)
        s_a2 = _add_session(db, target.id, world.target_provider_id, org_a)
        s_b = _add_session(db, target.id, world.target_provider_id, org_b)
        s_none = _add_session(db, target.id, world.target_provider_id, None)
        s_owner = _add_session(db, owner_id, owner.supabase_user_id, org_a)
        ids = (s_a1.id, s_a2.id, s_b.id, s_none.id, s_owner.id)
        db.commit()

    headers = world.headers("aal2")
    assert (
        world.client.delete(
            f"/api/users/{world.target_id}/sessions/{ids[2]}", headers=headers
        ).status_code
        == 204
    )
    assert (
        world.client.delete(
            f"/api/users/{world.target_id}/sessions/{ids[0]}", headers=headers
        ).status_code
        == 204
    )
    bulk = world.client.delete("/api/auth/admin-sessions", headers=headers)
    assert bulk.status_code == 204
    assert bulk.headers["X-Skipped-Shared-Accounts"] == "0"

    with Session(world.owner) as db:
        s0, s1, s2, s3, s4 = (db.get(IdentitySession, sid) for sid in ids)
        assert s0.revoked_at is None and s0.active_org_id is None and org_a in s0.ended_org_ids
        assert s1.revoked_at is None and s1.active_org_id is None and org_a in s1.ended_org_ids
        assert s2.revoked_at is None and s2.active_org_id == org_b and org_a in s2.ended_org_ids
        assert s3.revoked_at is None and s3.active_org_id is None and org_a in s3.ended_org_ids
        assert s4.revoked_at is None and s4.active_org_id == org_a and org_a not in s4.ended_org_ids

    assert (
        world.client.get(f"/api/users/{world.target_id}/sessions", headers=headers).json()["items"]
        == []
    )
    assert (
        str(world.target_id)
        not in world.client.get("/api/auth/admin-sessions", headers=headers).text
    )


def test_cloud_invitations_return_matching_shapes_for_known_and_unknown_emails(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """W-5: known and unknown email invitations return matching fields and delivery."""
    _org_a, org_b, _owner_id = orgs
    unknown_email = f"unknown-{uuid4().hex[:12]}@example.test"
    unknown_provider_id = uuid4()
    with Session(world.owner) as db:
        known, _ = create_member(
            db,
            db.get(WorkspaceProfile, org_b),
            "member",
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
            db,
            db.get(WorkspaceProfile, org_a),
            "admin",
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


def test_cloud_ending_sessions_revokes_solo_member_and_unaccepted_other_org(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """Y1 (solo): a person without another accepted live membership has sessions revoked."""
    org_a, org_b, _owner_id = orgs
    with Session(world.owner) as db:
        target = db.get(User, world.target_id)
        assert target is not None
        create_member(db, db.get(WorkspaceProfile, org_b), user=target, invitation_accepted_at=None)
        s_a = _add_session(db, target.id, world.target_provider_id, org_a)
        s_none = _add_session(db, target.id, world.target_provider_id, None)
        ids = (s_a.id, s_none.id)
        db.commit()

    ended = world.client.delete(
        f"/api/users/{world.target_id}/sessions", headers=world.headers("aal2")
    )
    assert ended.status_code == 204
    with Session(world.owner) as db:
        assert db.get(IdentitySession, ids[0]).revoked_at is not None
        assert db.get(IdentitySession, ids[1]).revoked_at is not None


def test_cloud_ended_session_cannot_enter_org_a_but_another_sign_in_can(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """Y1 (re-entry): only the ended sign-in is refused at A; the person's other one enters A."""
    org_a, org_b, _owner_id = orgs
    with Session(world.owner) as db:
        actor = db.get(User, world.actor_id)
        assert actor is not None
        create_member(
            db,
            db.get(WorkspaceProfile, org_b),
            user=actor,
            invitation_accepted_at=datetime.now(UTC),
        )
        other = _add_session(db, world.actor_id, world.provider_id, org_a)
        other.ended_org_ids = [org_a]
        other_id = other.id
        db.commit()

    headers = world.headers("aal2")
    in_org_a = {**headers, "X-Org": str(org_a)}
    try:
        allowed = world.client.get("/api/users", headers=in_org_a)
        assert allowed.status_code == 200, allowed.text

        with Session(world.owner) as db:
            session = db.get(IdentitySession, world.session_id)
            assert session is not None
            session.ended_org_ids, session.active_org_id = [org_a], org_a
            db.commit()
        refused = world.client.get("/api/users", headers=in_org_a)
        assert refused.status_code == 403
        assert refused.json()["detail"] == {
            "code": "organization_sign_in_required",
            "message": "Sign in again to open this organization.",
        }
        selected = world.client.post(
            "/api/auth/session/organization", json={"org_id": str(org_a)}, headers=headers
        )
        assert selected.status_code == 403
        assert selected.json()["detail"]["code"] == "organization_sign_in_required"
        me = world.client.get("/api/auth/me", headers=headers)
        assert me.status_code == 200
        assert me.json()["default_organization_blocked"] == "organization_sign_in_required"
        stream = world.client.get(f"/api/events?org={org_a}", headers=headers)
        assert stream.status_code == 403
        assert stream.json()["detail"]["code"] == "organization_sign_in_required"
    finally:
        with Session(world.owner) as db:
            row = db.get(IdentitySession, other_id)
            if row is not None:
                db.delete(row)
                db.commit()


def test_cloud_pause_and_remove_clear_active_org_and_exclude_from_sessions(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """Y1b: pausing or removing clears active_org_id for A and hides the member from sessions."""
    org_a, org_b, _owner_id = orgs
    with Session(world.owner) as db:
        target = db.get(User, world.target_id)
        assert target is not None
        create_member(
            db,
            db.get(WorkspaceProfile, org_b),
            user=target,
            invitation_accepted_at=datetime.now(UTC),
        )
        s_a = _add_session(db, target.id, world.target_provider_id, org_a)
        s_b = _add_session(db, target.id, world.target_provider_id, org_b)
        sa_id, sb_id = s_a.id, s_b.id
        db.commit()

    headers = world.headers("aal2")
    paused = world.client.patch(
        f"/api/users/{world.target_id}", json={"status": "disabled"}, headers=headers
    )
    assert paused.status_code == 200
    with Session(world.owner) as db:
        assert db.get(IdentitySession, sa_id).active_org_id is None
        assert db.get(IdentitySession, sb_id).active_org_id == org_b
    assert (
        world.client.get(f"/api/users/{world.target_id}/sessions", headers=headers).status_code
        == 404
    )
    assert (
        world.client.delete(
            f"/api/users/{world.target_id}/sessions/{sa_id}", headers=headers
        ).status_code
        == 404
    )
    assert (
        world.client.delete(f"/api/users/{world.target_id}/sessions", headers=headers).status_code
        == 404
    )
    assert (
        str(world.target_id)
        not in world.client.get("/api/auth/admin-sessions", headers=headers).text
    )

    assert (
        world.client.patch(
            f"/api/users/{world.target_id}", json={"status": "active"}, headers=headers
        ).status_code
        == 200
    )
    with Session(world.owner) as db:
        db.get(IdentitySession, sa_id).active_org_id = org_a
        db.commit()
    assert world.client.delete(f"/api/users/{world.target_id}", headers=headers).status_code == 204
    with Session(world.owner) as db:
        assert db.get(IdentitySession, sa_id).active_org_id is None
        assert db.get(IdentitySession, sb_id).active_org_id == org_b


@pytest.mark.parametrize("mode", ["on_premise", "cloud"])
def test_owner_membership_never_receives_expiry(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID], monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    """Y2: setting expires_at on an owner's membership returns the owner refusal in both modes."""
    monkeypatch.setattr(get_settings(), "deployment_mode", mode)
    _org_a, _org_b, owner_id = orgs
    expires_at = (datetime.now(UTC) + timedelta(days=7)).isoformat()
    res = world.client.patch(
        f"/api/users/{owner_id}", json={"expires_at": expires_at}, headers=world.headers("aal2")
    )
    assert res.status_code == 409, res.text
    with Session(world.owner) as db:
        assert membership_of(db, owner_id).expires_at is None


def test_cloud_user_security_read_makes_no_provider_call_and_uses_membership(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """Y3: cloud security read returns null factors without provider calls or observations."""
    _org_a, _org_b, _owner_id = orgs
    with Session(world.owner) as db:
        target_m = membership_of(db, world.target_id)
        target_m.invitation_accepted_at = datetime.now(UTC)
        db.commit()
    world.calls.clear()
    headers = world.headers("aal2")
    active = world.client.get(f"/api/users/{world.target_id}/security", headers=headers)
    assert active.status_code == 200, active.text
    assert active.json()["verified_factor_count"] is None
    assert active.json()["target_eligible"] is True
    assert not any(str(world.target_provider_id) in path for _, path in world.calls)

    with Session(world.owner) as db:
        membership_of(db, world.target_id).status = "disabled"
        db.commit()
    paused = world.client.get(f"/api/users/{world.target_id}/security", headers=headers)
    assert paused.status_code == 200 and paused.json()["target_eligible"] is False
    assert paused.json()["verified_factor_count"] is None

    with Session(world.owner) as db:
        membership_of(db, world.target_id).invitation_accepted_at = None
        db.commit()
    pending = world.client.get(f"/api/users/{world.target_id}/security", headers=headers)
    assert pending.status_code == 404


def test_cloud_shared_person_refusal_and_accepted_live_membership_check(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """Y4/Y5: cloud refuses shared targets with security_target_unavailable only when accepted."""
    _org_a, org_b, _owner_id = orgs
    with Session(world.owner) as db:
        target = db.get(User, world.target_id)
        assert target is not None
        membership_of(db, world.target_id).invitation_accepted_at = datetime.now(UTC)
        _, other_m = create_member(
            db, db.get(WorkspaceProfile, org_b), user=target, invitation_accepted_at=None
        )
        other_m_id = other_m.id
        db.commit()

    headers = world.headers("aal2")
    unaccepted = world.client.post(
        f"/api/users/{world.target_id}/recovery", json={}, headers=headers
    )
    assert unaccepted.status_code == 200, unaccepted.text

    with Session(world.owner) as db:
        db.get(Membership, other_m_id).invitation_accepted_at = datetime.now(UTC)
        db.commit()
    for suffix in ("/recovery", "/mfa/reset"):
        refused = world.client.post(
            f"/api/users/{world.target_id}{suffix}", json={}, headers=headers
        )
        assert refused.status_code == 409, (suffix, refused.text)
        assert refused.json()["detail"] == {
            "code": "security_target_unavailable",
            "message": "This person restores the account without an administrator.",
        }


def test_cloud_patch_checks_membership_removal_not_account(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """Y8: PATCH /api/users/{id} in cloud reads removal from the membership row."""
    _org_a, _org_b, _owner_id = orgs
    with Session(world.owner) as db:
        target = db.get(User, world.target_id)
        assert target is not None
        target.is_deleted = True
        target.deleted_at = datetime.now(UTC)
        db.commit()

    headers = world.headers("aal2")
    paused = world.client.patch(
        f"/api/users/{world.target_id}", json={"status": "disabled"}, headers=headers
    )
    assert paused.status_code == 200, paused.text
    assert paused.json()["status"] == "disabled"

    with Session(world.owner) as db:
        target_m = membership_of(db, world.target_id)
        target_m.is_deleted = True
        target_m.deleted_at = datetime.now(UTC)
        db.commit()
    removed = world.client.patch(
        f"/api/users/{world.target_id}", json={"status": "active"}, headers=headers
    )
    assert removed.status_code == 404


def test_cloud_a_membership_of_the_installation_account_manages_none_of_its_sign_ins(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """R2: a leftover membership of the server admin is no target for an organization."""
    org_a, _org_b, _owner_id = orgs
    with Session(world.owner) as db:
        operator, _ = create_member(
            db,
            db.get(WorkspaceProfile, org_a),
            supabase_user_id=uuid4(),
            invitation_accepted_at=datetime.now(UTC),
        )
        db.add(PlatformOperator(user_id=operator.id))
        session = _add_session(db, operator.id, operator.supabase_user_id, org_a)
        operator_id, session_id = operator.id, session.id
        db.commit()
    headers = world.headers("aal2")
    try:
        for path in (f"/api/users/{operator_id}/sessions", f"/api/users/{operator_id}/security"):
            assert world.client.get(path, headers=headers).status_code == 404, path
        assert (
            world.client.delete(f"/api/users/{operator_id}/sessions", headers=headers).status_code
            == 404
        )
        assert world.client.delete("/api/auth/admin-sessions", headers=headers).status_code == 204
        people = world.client.get("/api/users?limit=100", headers=headers)
        assert people.status_code == 200 and str(operator_id) not in people.text
        with Session(world.owner) as db:
            session = db.get(IdentitySession, session_id)
            assert session.revoked_at is None and session.ended_org_ids == []
    finally:
        with Session(world.owner) as db:
            for row in db.scalars(
                select(PlatformOperator).where(PlatformOperator.user_id == operator_id)
            ):
                db.delete(row)
            for row in db.scalars(
                select(IdentitySession).where(IdentitySession.user_id == operator_id)
            ):
                db.delete(row)
            for row in db.scalars(select(Membership).where(Membership.user_id == operator_id)):
                db.delete(row)
            db.flush()
            db.delete(db.get(User, operator_id))
            db.commit()


@pytest.mark.parametrize("state", ["ended", "not_accepted"])
def test_cloud_sign_ins_of_a_person_who_cannot_act_here_stay(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID], state: str
) -> None:
    """Y1b: after the last day, or before the acceptance, the organization ends no sign-in."""
    with Session(world.owner) as db:
        membership = membership_of(db, world.target_id)
        if state == "ended":
            membership.expires_at = datetime.now(UTC) - timedelta(minutes=1)
        else:
            membership.invitation_sent_at = datetime.now(UTC)
            membership.invitation_accepted_at = None
        db.commit()
    headers = world.headers("aal2")
    assert (
        world.client.delete(f"/api/users/{world.target_id}/sessions", headers=headers).status_code
        == 404
    )
    assert world.client.delete("/api/auth/admin-sessions", headers=headers).status_code == 204
    assert all(row.revoked_at is None for row in world.sessions())
    assert world.sessions()


def test_cloud_an_action_in_progress_stops_after_the_organization_ends_the_sign_in(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """Y1: the check that an action repeats before it saves also reads the ended organizations."""
    org_a, org_b, _owner_id = orgs
    with Session(world.owner) as db:
        db.get(IdentitySession, world.session_id).ended_org_ids = [org_a]
        db.commit()
    with Session(world.owner) as db:
        scope_session(db, org_a)
        with pytest.raises(HTTPException) as refused:
            require_live_session(db, actor_id=world.actor_id, session_id=world.session_id)
        assert refused.value.detail["code"] == "organization_sign_in_required"
    with Session(world.owner) as db:
        scope_session(db, org_b)
        require_live_session(db, actor_id=world.actor_id, session_id=world.session_id)


def test_cloud_ending_a_sign_in_waits_for_a_removal_in_the_other_organization(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """Y1: two organizations at once leave no sign-in of a person without a membership."""
    org_a, org_b, _owner_id = orgs
    with Session(world.owner) as db:
        create_member(
            db,
            db.get(WorkspaceProfile, org_b),
            user=db.get(User, world.target_id),
            invitation_accepted_at=datetime.now(UTC),
        )
        session_id = _add_session(db, world.target_id, world.target_provider_id, org_a).id
        db.commit()

    def end_in_org_a() -> bool:
        with Session(world.owner) as db:
            ended = end_single_organization_session(db, session_id, world.target_id, org_a)
            db.commit()
            return ended

    with ThreadPoolExecutor(max_workers=1) as pool, Session(world.owner) as removal:
        removal.scalar(select(User).where(User.id == world.target_id).with_for_update())
        for row in removal.scalars(
            select(Membership).where(
                Membership.user_id == world.target_id, Membership.org_id == org_b
            )
        ):
            row.is_deleted, row.deleted_at = True, datetime.now(UTC)
        removal.flush()
        ending = pool.submit(end_in_org_a)
        with pytest.raises(TimeoutError):
            ending.result(timeout=0.5)
        removal.commit()
        assert ending.result(timeout=10) is True
    with Session(world.owner) as db:
        assert db.get(IdentitySession, session_id).revoked_at is not None


def test_cloud_restore_reads_the_membership_and_not_the_account(
    world: SecurityWorld, orgs: tuple[UUID, UUID, UUID]
) -> None:
    """Y8: a present member is "not deleted", whatever the state of the account is."""
    with Session(world.owner) as db:
        account = db.get(User, world.target_id)
        account.is_deleted, account.deleted_at = True, datetime.now(UTC)
        db.commit()
    try:
        answer = world.client.post(
            f"/api/users/{world.target_id}/restore", headers=world.headers("aal2")
        )
        assert answer.status_code == 409
        assert answer.json()["detail"] == "User is not deleted"
    finally:
        with Session(world.owner) as db:
            account = db.get(User, world.target_id)
            account.is_deleted, account.deleted_at = False, None
            db.commit()
