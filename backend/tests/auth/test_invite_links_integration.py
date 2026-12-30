"""PostgreSQL integration tests for cloud invite links (AC-9 to AC-12, A-2 to A-9)."""

from __future__ import annotations

import logging
import os
import subprocess
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import timedelta
from threading import Barrier
from typing import Annotated, Any
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import pytest
from fastapi import Depends, HTTPException, Request
from fastapi.testclient import TestClient
from sqlalchemy import delete, select, text
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies import auth as auth_dependencies
from app.common.dependencies.auth import CurrentIdentity, get_account_identity
from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.database import get_db
from app.core.database.organization_scope import apply_connection_scope
from app.core.integrations.supabase_auth import ProviderUser
from app.main import create_app
from app.systems.access.identity.models import (
    IdentityMfaObservation,
    IdentityRateLimitBucket,
    IdentitySession,
)
from app.systems.access.invite_links import router as invite_links_router
from app.systems.access.invite_links.models import (
    OrganizationInviteLink,
    OrganizationJoinRequest,
)
from app.systems.access.policy.models import Group, GroupAccess, GroupMember
from app.systems.access.users.models import Membership, PlatformOperator, User
from app.systems.manage.audit.context import set_audit_actor
from app.systems.manage.audit.models import AuditLog, SecurityEvent
from app.systems.manage.licensing.models import AccountLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.platform.scheduling.models import InAppNotification
from tests.auth.session_policy_support import PolicyWorld
from tests.conftest import create_member, create_organization, guarded_create_engine, membership_of
from tests.operations.migration_support import migrated_database, run_alembic

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration

_INVALID_BODY = {
    "detail": {
        "code": "invite_link_invalid",
        "message": "This link does not work. Ask for a new one.",
    }
}
_FULL_BODY = {
    "detail": {"code": "organization_full", "message": "This organization is full."}
}


def _without_request_id(response: Any) -> dict[str, Any]:
    body = response.json()
    assert UUID(body.pop("request_id"))
    return body


@dataclass
class InviteWorld:
    policy: PolicyWorld
    org_id: UUID
    owner_id: UUID
    admin_id: UUID
    member_id: UUID
    client: TestClient
    sessions: dict[UUID, UUID] = field(default_factory=dict)
    extra_user_ids: list[UUID] = field(default_factory=list)
    extra_org_ids: list[UUID] = field(default_factory=list)

    def headers(self, user_id: UUID, org_id: UUID | None = None) -> dict[str, str]:
        result = {
            "X-Test-Actor": str(user_id),
            "Authorization": f"Bearer test-actor-{user_id}",
            "Origin": get_settings().public_origin,
        }
        if org_id is not None:
            result["X-Org"] = str(org_id)
        return result

    def org_headers(self, user_id: UUID, org_id: UUID | None = None) -> dict[str, str]:
        return self.headers(user_id, org_id or self.org_id)

    def signed_out_headers(self) -> dict[str, str]:
        return {"Origin": get_settings().public_origin}

    def set_owner_limits(self, **limits: int) -> None:
        today = utc_now().date()
        with Session(self.policy.owner) as db:
            db.execute(delete(AccountLicense).where(AccountLicense.user_id == self.owner_id))
            db.add(
                AccountLicense(
                    user_id=self.owner_id,
                    level="office",
                    starts=today - timedelta(days=1),
                    ends=today + timedelta(days=30),
                    own_limits=limits,
                    revision=1,
                )
            )
            db.commit()
        forget_cached_state()

    def make_person(
        self,
        *,
        org_id: UUID | None = None,
        role: str | None = None,
        status: str = "active",
        display_name: str = "New Person",
        operator: bool = False,
        is_deleted: bool = False,
        expires_at: Any = None,
        sponsor_user_id: UUID | None = None,
    ) -> User:
        with Session(self.policy.owner, expire_on_commit=False) as db:
            provider_id = uuid7()
            if role is not None and org_id is not None:
                org = db.get(WorkspaceProfile, org_id)
                assert org is not None
                user, membership = create_member(
                    db,
                    org,
                    role,
                    status=status,
                    display_name=display_name,
                    supabase_user_id=provider_id,
                    expires_at=expires_at,
                    sponsor_user_id=sponsor_user_id,
                )
                user.status = "active"  # only the membership is paused or ended
                if is_deleted:
                    membership.is_deleted = True
                    membership.deleted_at = utc_now()
            else:
                user = User(
                    id=uuid7(),
                    email=f"person-{uuid4().hex[:12]}@example.test",
                    username=f"person_{uuid4().hex[:12]}",
                    display_name=display_name,
                    status="active",
                    supabase_user_id=provider_id,
                )
                db.add(user)
                db.flush()
            if operator:
                db.add(PlatformOperator(user_id=user.id))
            session = IdentitySession(
                id=uuid7(),
                user_id=user.id,
                active_org_id=org_id if role is not None else None,
                provider_user_id=provider_id,
                provider_session_id=uuid7(),
                refresh_token_digest=uuid7().hex * 2,
                csrf_token_digest=uuid7().hex * 2,
                refreshed_at=utc_now(),
                expires_at=utc_now() + timedelta(hours=4),
            )
            db.add(session)
            db.commit()
            self.extra_user_ids.append(user.id)
            self.sessions[user.id] = session.id
            return user

    def make_other_org(self, name: str = "Other Org") -> tuple[WorkspaceProfile, User]:
        with Session(self.policy.owner, expire_on_commit=False) as db:
            other = create_organization(db, display_name=name)
            self.extra_org_ids.append(other.id)
            db.commit()
        admin = self.make_person(org_id=other.id, role="admin", display_name="Other Admin")
        with Session(self.policy.owner) as db:
            row = db.get(WorkspaceProfile, other.id)
            assert row is not None
            row.owner_user_id = admin.id
            db.commit()
        return other, admin

    def create_link(
        self,
        *,
        actor_id: UUID | None = None,
        org_id: UUID | None = None,
        **body: Any,
    ) -> tuple[str, dict[str, Any]]:
        payload: dict[str, Any] = {
            "note": "Team link",
            "role": "member",
            "approval": True,
            "days": 7,
            "max_uses": 5,
            **body,
        }
        response = self.client.post(
            "/api/auth/invite-links",
            json=payload,
            headers=self.org_headers(actor_id or self.owner_id, org_id),
        )
        assert response.status_code == 201, response.text
        data = response.json()
        code = urlsplit(data["url"]).fragment
        assert len(code) >= 32
        return code, data


@pytest.fixture
def invite_world(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> Iterator[InviteWorld]:
    world = policy_world
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    monkeypatch.setattr(invite_links_router, "anonymous_rate_limits_enabled", lambda: False)
    # The people of these tests exist only in the application database.
    monkeypatch.setattr(
        auth_dependencies,
        "recent_provider_user",
        lambda provider_id: ProviderUser(id=provider_id, banned_until=None),
    )
    forget_cached_state()
    org_id = world.org_id
    assert org_id is not None

    sessions: dict[UUID, UUID] = {}
    app = create_app()

    def _override_identity(
        request: Request, db: Annotated[Session, Depends(get_db)]
    ) -> CurrentIdentity:
        raw = request.headers.get("X-Test-Actor")
        if raw is None:
            raise HTTPException(401, detail="Invalid authentication credentials")
        user_id = UUID(raw)
        user = db.get(User, user_id, populate_existing=True)
        session_id = sessions.get(user_id)
        if user is None or session_id is None:
            raise HTTPException(401, detail="Invalid authentication credentials")
        set_audit_actor(db, user.id)
        return CurrentIdentity(user, session_id, False, False, "aal1")

    def _account_identity(request: Request, bearer: Any, db: Session) -> CurrentIdentity:
        if "X-Test-Actor" in request.headers:
            return _override_identity(request, db)
        return get_account_identity(request, bearer, db)

    monkeypatch.setattr(auth_dependencies, "get_account_identity", _account_identity)
    app.dependency_overrides[get_account_identity] = _override_identity

    with Session(world.owner) as db:
        db.execute(delete(PlatformOperator).where(PlatformOperator.user_id == world.actor_id))
        org = db.get(WorkspaceProfile, org_id)
        assert org is not None
        org.owner_user_id = world.actor_id
        org.display_name = "Harbor Works"
        org.paused_at = None
        org.pause_reason = None
        owner_user = db.get(User, world.actor_id)
        assert owner_user is not None
        owner_user.display_name = "Ana Reyes"
        owner_m = membership_of(db, world.actor_id)
        owner_m.role, owner_m.status, owner_m.is_deleted, owner_m.deleted_at = (
            "admin", "active", False, None,
        )
        member_user = db.get(User, world.target_id)
        assert member_user is not None
        member_user.display_name = "Ben Cruz"
        member_m = membership_of(db, world.target_id)
        member_m.role, member_m.status, member_m.is_deleted, member_m.deleted_at = (
            "member", "active", False, None,
        )
        owner_provider = owner_user.supabase_user_id or uuid7()
        owner_user.supabase_user_id = owner_provider
        member_provider = member_user.supabase_user_id or uuid7()
        member_user.supabase_user_id = member_provider
        for person, pid in ((owner_user, owner_provider), (member_user, member_provider)):
            sess = IdentitySession(
                id=uuid7(),
                user_id=person.id,
                active_org_id=org_id,
                provider_user_id=pid,
                provider_session_id=uuid7(),
                refresh_token_digest=uuid7().hex * 2,
                csrf_token_digest=uuid7().hex * 2,
                refreshed_at=utc_now(),
                expires_at=utc_now() + timedelta(hours=4),
            )
            db.add(sess)
            sessions[person.id] = sess.id
        admin_provider = uuid7()
        admin, _ = create_member(
            db, org, "admin", display_name="Cara Lim", supabase_user_id=admin_provider
        )
        admin_sess = IdentitySession(
            id=uuid7(),
            user_id=admin.id,
            active_org_id=org_id,
            provider_user_id=admin_provider,
            provider_session_id=uuid7(),
            refresh_token_digest=uuid7().hex * 2,
            csrf_token_digest=uuid7().hex * 2,
            refreshed_at=utc_now(),
            expires_at=utc_now() + timedelta(hours=4),
        )
        db.add(admin_sess)
        sessions[admin.id] = admin_sess.id
        admin_id = admin.id
        db.commit()

    client = TestClient(app, base_url=get_settings().public_origin, raise_server_exceptions=False)
    iw = InviteWorld(
        policy=world,
        org_id=org_id,
        owner_id=world.actor_id,
        admin_id=admin_id,
        member_id=world.target_id,
        client=client,
        sessions=sessions,
        extra_user_ids=[admin_id],
    )
    try:
        yield iw
    finally:
        client.close()
        forget_cached_state()
        all_users = [iw.owner_id, iw.member_id, *iw.extra_user_ids]
        all_orgs = [org_id, *iw.extra_org_ids]
        with Session(world.owner) as db:
            db.execute(
                delete(InAppNotification).where(
                    InAppNotification.org_id.in_(all_orgs)
                    | InAppNotification.recipient_id.in_(all_users)
                )
            )
            db.execute(
                delete(OrganizationJoinRequest).where(OrganizationJoinRequest.org_id.in_(all_orgs))
            )
            db.execute(
                delete(OrganizationInviteLink).where(OrganizationInviteLink.org_id.in_(all_orgs))
            )
            db.execute(delete(GroupMember).where(GroupMember.org_id.in_(all_orgs)))
            db.execute(delete(GroupAccess).where(GroupAccess.org_id.in_(all_orgs)))
            db.execute(delete(Group).where(Group.org_id.in_(all_orgs)))
            db.execute(
                delete(SecurityEvent).where(
                    SecurityEvent.org_id.in_(all_orgs) | SecurityEvent.subject_id.in_(all_users)
                )
            )
            db.execute(delete(AuditLog).where(AuditLog.org_id.in_(all_orgs)))
            db.execute(delete(IdentityRateLimitBucket))
            db.execute(delete(AccountLicense).where(AccountLicense.user_id.in_(all_users)))
            db.execute(
                delete(IdentityMfaObservation).where(
                    IdentityMfaObservation.user_id.in_(iw.extra_user_ids)
                )
            )
            db.execute(
                delete(IdentitySession).where(
                    IdentitySession.id.in_(
                        [sessions[iw.owner_id], sessions[iw.member_id]]
                    )
                    | IdentitySession.user_id.in_(iw.extra_user_ids)
                )
            )
            db.execute(delete(PlatformOperator).where(PlatformOperator.user_id.in_(all_users)))
            db.execute(delete(Membership).where(Membership.user_id.in_(iw.extra_user_ids)))
            if iw.extra_org_ids:
                db.execute(delete(Membership).where(Membership.org_id.in_(iw.extra_org_ids)))
                db.execute(
                    delete(WorkspaceProfile).where(WorkspaceProfile.id.in_(iw.extra_org_ids))
                )
            db.execute(delete(User).where(User.id.in_(iw.extra_user_ids)))
            org = db.get(WorkspaceProfile, org_id)
            if org is not None:
                org.owner_user_id = iw.owner_id
                org.paused_at = None
                org.pause_reason = None
            db.add(PlatformOperator(user_id=iw.owner_id))
            db.commit()


def test_a2_invalid_ended_full_off_demoted_and_paused_links_give_same_404_without_name(
    invite_world: InviteWorld,
) -> None:
    # Break: preview or join exposes the organization name or distinguishes dead-link causes.
    iw = invite_world
    iw.set_owner_limits(seats=10, guests=5)
    joiner = iw.make_person(display_name="Dana Gomez")
    ended_code, _ = iw.create_link(note="Ended")
    full_code, _ = iw.create_link(note="Full", max_uses=1, approval=False)
    off_code, off_data = iw.create_link(note="Off")
    demoted_code, _ = iw.create_link(actor_id=iw.admin_id, note="Maker demoted")
    paused_org, paused_admin = iw.make_other_org(name="Secret Harbor")
    paused_code, _ = iw.create_link(actor_id=paused_admin.id, org_id=paused_org.id)

    # Turn off one link (and verify repeat turn-off stays 204).
    link_id = off_data["item"]["id"]
    assert iw.client.post(
        f"/api/auth/invite-links/{link_id}/turn-off", headers=iw.org_headers(iw.owner_id)
    ).status_code == 204
    assert iw.client.post(
        f"/api/auth/invite-links/{link_id}/turn-off", headers=iw.org_headers(iw.owner_id)
    ).status_code == 204

    # Consume the single use of full_code.
    first_joiner = iw.make_person(display_name="First Joiner")
    assert iw.client.post(
        "/api/auth/join", json={"code": full_code}, headers=iw.headers(first_joiner.id)
    ).status_code == 200

    with Session(iw.policy.owner) as db:
        ended_row = db.scalar(
            select(OrganizationInviteLink).where(
                OrganizationInviteLink.org_id == iw.org_id,
                OrganizationInviteLink.note == "Ended",
            )
        )
        assert ended_row is not None
        ended_row.ends_at = utc_now() - timedelta(seconds=1)
        admin_m = db.scalar(
            select(Membership).where(
                Membership.org_id == iw.org_id, Membership.user_id == iw.admin_id
            )
        )
        assert admin_m is not None
        admin_m.role = "member"
        paused_row = db.get(WorkspaceProfile, paused_org.id)
        assert paused_row is not None
        paused_row.paused_at = utc_now()
        paused_row.pause_reason = "Billing check"
        db.commit()

    # The demoted maker's link reports status "off" in the admin list.
    listed = iw.client.get("/api/auth/invite-links", headers=iw.org_headers(iw.owner_id))
    assert listed.status_code == 200, listed.text
    statuses = {item["note"]: item["status"] for item in listed.json()["items"]}
    assert statuses == {
        "Ended": "ended",
        "Full": "full",
        "Off": "off",
        "Maker demoted": "off",
    }

    for bad_code in (
        "wrong-short",
        "Z" * 43,
        ended_code,
        full_code,
        off_code,
        demoted_code,
        paused_code,
    ):
        for headers in (iw.signed_out_headers(), iw.headers(joiner.id)):
            preview = iw.client.post(
                "/api/auth/join/preview", json={"code": bad_code}, headers=headers
            )
            assert preview.status_code == 404
            assert _without_request_id(preview) == _INVALID_BODY
            assert "Harbor Works" not in preview.text
            assert "Secret Harbor" not in preview.text
        joined = iw.client.post(
            "/api/auth/join", json={"code": bad_code}, headers=iw.headers(joiner.id)
        )
        assert joined.status_code == 404
        assert _without_request_id(joined) == _INVALID_BODY
        assert "Harbor Works" not in joined.text
        assert "Secret Harbor" not in joined.text


def test_a3_and_a5_last_seat_and_last_use_serialize_under_concurrency(
    invite_world: InviteWorld,
) -> None:
    # Break: concurrent joins without approval exceed the seat limit or the link max_uses.
    iw = invite_world
    iw.set_owner_limits(seats=4, guests=2)  # owner + admin + member = 3 used, 1 free
    seat_code, _ = iw.create_link(approval=False, max_uses=5, note="Seat race")
    p1 = iw.make_person(display_name="Race One")
    p2 = iw.make_person(display_name="Race Two")
    barrier = Barrier(2, timeout=10.0)

    def _join(code: str, user_id: UUID) -> tuple[int, dict[str, Any]]:
        barrier.wait()
        resp = iw.client.post("/api/auth/join", json={"code": code}, headers=iw.headers(user_id))
        return resp.status_code, resp.json() if resp.is_success else _without_request_id(resp)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda uid: _join(seat_code, uid), (p1.id, p2.id)))
    assert sorted(code for code, _ in results) == [200, 409]
    conflict_body = next(body for code, body in results if code == 409)
    assert conflict_body == _FULL_BODY

    # Increase seats so only max_uses=1 blocks the second joiner.
    iw.set_owner_limits(seats=10, guests=5)
    use_code, _ = iw.create_link(approval=False, max_uses=1, note="Use race")
    u1 = iw.make_person(display_name="Use One")
    u2 = iw.make_person(display_name="Use Two")
    barrier = Barrier(2, timeout=10.0)
    with ThreadPoolExecutor(max_workers=2) as pool:
        use_results = list(pool.map(lambda uid: _join(use_code, uid), (u1.id, u2.id)))
    assert sorted(code for code, _ in use_results) == [200, 404]
    assert next(body for code, body in use_results if code == 404) == _INVALID_BODY

    # The People list shows the name of a person who joined.
    people = iw.client.get("/api/users", headers=iw.org_headers(iw.owner_id))
    assert people.status_code == 200, people.text
    winner_id = u1.id if use_results[0][0] == 200 else u2.id
    winner_row = next(row for row in people.json()["items"] if row["id"] == str(winner_id))
    assert winner_row["display_name"] in {"Use One", "Use Two"}


def test_a7_guest_links_cap_and_max_working_links(invite_world: InviteWorld) -> None:
    # Break: guest link skips sponsor/end-date/guest-limit rules or cap allows >50 working links.
    iw = invite_world
    iw.set_owner_limits(seats=10, guests=1)
    guest_end = (utc_now() + timedelta(days=14)).replace(microsecond=0)
    guest_code, guest_data = iw.create_link(
        actor_id=iw.admin_id,
        role="guest",
        approval=False,
        guest_access_ends_at=guest_end.isoformat(),
    )
    assert guest_data["item"]["guest_access_ends_at"] is not None

    g1 = iw.make_person(display_name="Guest One")
    g2 = iw.make_person(display_name="Guest Two")
    r1 = iw.client.post("/api/auth/join", json={"code": guest_code}, headers=iw.headers(g1.id))
    assert r1.status_code == 200 and r1.json()["result"] == "joined"
    with Session(iw.policy.owner) as db:
        gm = db.scalar(
            select(Membership).where(Membership.org_id == iw.org_id, Membership.user_id == g1.id)
        )
        assert gm is not None
        assert gm.role == "guest"
        assert gm.sponsor_user_id == iw.admin_id
        assert gm.expires_at is not None
        assert gm.invitation_accepted_at is not None

    r2 = iw.client.post("/api/auth/join", json={"code": guest_code}, headers=iw.headers(g2.id))
    assert r2.status_code == 409
    assert _without_request_id(r2) == _FULL_BODY

    # 50 working links limit.
    for index in range(49):
        iw.create_link(note=f"Link {index}")
    over = iw.client.post(
        "/api/auth/invite-links",
        json={"role": "member", "note": "Link 51"},
        headers=iw.org_headers(iw.owner_id),
    )
    assert over.status_code == 409
    assert over.json()["detail"] == {
        "code": "invite_links_full",
        "message": "Turn off a link first. An organization has at most 50 links that work.",
    }


def test_a6_a8_a9_permissions_secrecy_rate_limit_on_premise_and_join_headers(
    invite_world: InviteWorld,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Break: non-admins reach links, clear code leaks, rate limit fails, or on-premise exposes S5.
    iw = invite_world
    caplog.set_level(logging.INFO)
    code, created = iw.create_link(note="Secret check", approval=False)
    other_org, other_admin = iw.make_other_org()
    server_admin = iw.make_person(display_name="Server Admin", operator=True)
    guest = iw.make_person(
        org_id=iw.org_id,
        role="guest",
        sponsor_user_id=iw.owner_id,
        expires_at=utc_now() + timedelta(days=5),
    )
    for actor in (iw.member_id, guest.id):
        assert iw.client.get(
            "/api/auth/invite-links", headers=iw.org_headers(actor)
        ).status_code == 403
        assert iw.client.post(
            "/api/auth/invite-links",
            json={"role": "member"},
            headers=iw.org_headers(actor),
        ).status_code == 403
        assert iw.client.get(
            "/api/auth/join-requests", headers=iw.org_headers(actor)
        ).status_code == 403

    # Cross-org admin cannot turn off another org's link.
    link_id = created["item"]["id"]
    assert iw.client.post(
        f"/api/auth/invite-links/{link_id}/turn-off",
        headers=iw.org_headers(other_admin.id, other_org.id),
    ).status_code == 404
    # Server admin gets 404 on join and cannot call org routes.
    assert iw.client.post(
        "/api/auth/join", json={"code": code}, headers=iw.headers(server_admin.id)
    ).status_code == 404
    assert iw.client.get(
        "/api/auth/invite-links", headers=iw.org_headers(server_admin.id)
    ).status_code == 403

    # Clear code never appears in DB, events, audit logs, lists or logs.
    assert code not in str(iw.client.get(
        "/api/auth/invite-links", headers=iw.org_headers(iw.owner_id)
    ).json())
    assert code not in caplog.text
    with Session(iw.policy.owner) as db:
        [row] = db.scalars(
            select(OrganizationInviteLink).where(OrganizationInviteLink.id == UUID(link_id))
        ).all()
        assert row.code_hash != code and code not in row.code_hash
        for event in db.scalars(select(SecurityEvent).where(SecurityEvent.org_id == iw.org_id)):
            assert code not in str(event.event_metadata)
        for audit in db.scalars(select(AuditLog).where(AuditLog.org_id == iw.org_id)):
            assert code not in str(audit.after) and row.code_hash not in str(audit.after)

    # /join response headers.
    join_page = iw.client.get("/join")
    assert join_page.headers.get("Cache-Control") == "no-store"
    assert join_page.headers.get("Referrer-Policy") == "no-referrer"

    # Rate limit: 300 tries allowed, the next one returns 429 with Retry-After.
    monkeypatch.setattr(invite_links_router, "anonymous_rate_limits_enabled", lambda: True)
    for _ in range(300):
        resp = iw.client.post(
            "/api/auth/join/preview",
            json={"code": "x" * 43},
            headers=iw.signed_out_headers(),
        )
        assert resp.status_code == 404
    limited = iw.client.post(
        "/api/auth/join/preview",
        json={"code": "x" * 43},
        headers=iw.signed_out_headers(),
    )
    assert limited.status_code == 429
    assert limited.json()["detail"] == {
        "code": "join_limited",
        "message": "Too many tries. Wait, then try again.",
    }
    assert int(limited.headers["Retry-After"]) >= 1
    # Signed-in people of the same office have their own limit, so they can still join.
    assert iw.client.post(
        "/api/auth/join/preview", json={"code": code}, headers=iw.headers(iw.member_id)
    ).status_code == 200

    # On-premise hides every new route.
    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    for method, path, body in (
        ("GET", "/api/auth/invite-links", None),
        ("POST", "/api/auth/invite-links", {"role": "member"}),
        ("POST", f"/api/auth/invite-links/{link_id}/turn-off", None),
        ("GET", "/api/auth/join-requests", None),
        ("POST", f"/api/auth/join-requests/{uuid7()}/approve", None),
        ("POST", f"/api/auth/join-requests/{uuid7()}/decline", None),
        ("POST", "/api/auth/join/preview", {"code": code}),
        ("POST", "/api/auth/join", {"code": code}),
        ("GET", "/api/auth/my-join-requests", None),
        ("DELETE", f"/api/auth/my-join-requests/{uuid7()}", None),
    ):
        resp = iw.client.request(method, path, json=body, headers=iw.org_headers(iw.owner_id))
        assert resp.status_code == 404, (method, path, resp.status_code)


def test_a9_migration_grants_rls_definer_functions_and_downgrade() -> None:
    # Break: grants are too wide, RLS leaks cross-org rows, or downgrade fails without join-request.
    org_a, org_b, admin_id, user_id = uuid7(), uuid7(), uuid7(), uuid7()
    link_id, request_id, notice_id = uuid7(), uuid7(), uuid7()
    digest = "b" * 64
    with migrated_database() as (environment, engine):
        with engine.begin() as conn:
            for table in ("organization_invite_links", "organization_join_requests"):
                actual = {
                    priv: bool(
                        conn.scalar(
                            text("SELECT has_table_privilege('slateops_runtime', :t, :p)"),
                            {"t": f"public.{table}", "p": priv},
                        )
                    )
                    for priv in ("SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE")
                }
                assert actual == {
                    "SELECT": True,
                    "INSERT": True,
                    "UPDATE": True,
                    "DELETE": False,
                    "TRUNCATE": False,
                }
            for sig in (
                "public.organization_invite_link_org(text)",
                "public.my_join_request_orgs(uuid)",
            ):
                for role, allowed in (
                    ("anon", False),
                    ("authenticated", False),
                    ("service_role", False),
                    ("slateops_runtime", True),
                ):
                    assert bool(
                        conn.scalar(
                            text("SELECT has_function_privilege(:role, :sig, 'EXECUTE')"),
                            {"role": role, "sig": sig},
                        )
                    ) is allowed

            conn.execute(
                text(
                    "INSERT INTO public.organizations (id, slug, display_name, timezone, locale) "
                    "VALUES (:a, :sa, 'Mig A', 'UTC', 'en-US'), (:b, :sb, 'Mig B', 'UTC', 'en-US')"
                ),
                {
                    "a": org_a, "sa": f"il-a-{org_a.hex[:8]}",
                    "b": org_b, "sb": f"il-b-{org_b.hex[:8]}",
                },
            )
            conn.execute(
                text(
                    "INSERT INTO public.users (id, email, username, status) VALUES "
                    "(:adm, :ae, :au, 'active'), (:usr, :ue, :uu, 'active')"
                ),
                {
                    "adm": admin_id,
                    "ae": f"ila-{admin_id.hex[:8]}@example.test",
                    "au": f"ila_{admin_id.hex[:8]}",
                    "usr": user_id,
                    "ue": f"ilu-{user_id.hex[:8]}@example.test",
                    "uu": f"ilu_{user_id.hex[:8]}",
                },
            )
            conn.execute(
                text(
                    "INSERT INTO public.organization_invite_links "
                    "(id, org_id, code_hash, role, approval, ends_at, max_uses, maker_user_id) "
                    "VALUES (:lid, :org, :h, 'member', true, now() + interval '7 days', 5, :adm)"
                ),
                {"lid": link_id, "org": org_a, "h": digest, "adm": admin_id},
            )
            conn.execute(
                text(
                    "INSERT INTO public.organization_join_requests "
                    "(id, org_id, link_id, user_id, role, reason, status) "
                    "VALUES (:rid, :org, :lid, :usr, 'member', 'approval', 'waiting')"
                ),
                {"rid": request_id, "org": org_a, "lid": link_id, "usr": user_id},
            )
            conn.execute(
                text(
                    "INSERT INTO public.in_app_notifications "
                    "(id, org_id, recipient_id, kind, subject_type, subject_id) "
                    "VALUES (:nid, :org, :adm, 'join-request', 'join_request', :rid)"
                ),
                {"nid": notice_id, "org": org_a, "adm": admin_id, "rid": request_id},
            )

        # Runtime role sees 0 rows unbound or in wrong org, and sees the org through the definer.
        runtime = guarded_create_engine(os.environ["TEST_DATABASE_URL"])
        try:
            with runtime.connect() as conn:
                assert conn.scalar(
                    text("SELECT count(*) FROM public.organization_invite_links WHERE id = :id"),
                    {"id": link_id},
                ) == 0
                assert conn.scalar(
                    text("SELECT public.organization_invite_link_org(:h)"), {"h": digest}
                ) == org_a
                assert list(conn.execute(
                    text("SELECT org_id, id FROM public.my_join_request_orgs(:u)"), {"u": user_id}
                ).tuples()) == [(org_a, request_id)]
                apply_connection_scope(conn, org_b)
                assert conn.scalar(
                    text("SELECT count(*) FROM public.organization_join_requests WHERE id = :id"),
                    {"id": request_id},
                ) == 0
                conn.rollback()
                apply_connection_scope(conn, org_a)
                assert conn.scalar(
                    text("SELECT count(*) FROM public.organization_join_requests WHERE id = :id"),
                    {"id": request_id},
                ) == 1
        finally:
            runtime.dispose()

        with pytest.raises(subprocess.CalledProcessError):
            run_alembic(environment, "downgrade", "d1f4b8e2c6a9")
        try:
            with engine.begin() as conn:
                conn.execute(
                    text("DELETE FROM public.in_app_notifications WHERE id = :id"),
                    {"id": notice_id},
                )
            run_alembic(environment, "downgrade", "d1f4b8e2c6a9")
            with engine.connect() as conn:
                assert conn.scalar(
                    text("SELECT to_regclass('public.organization_invite_links')")
                ) is None
                assert conn.scalar(
                    text("SELECT to_regclass('public.organization_join_requests')")
                ) is None
        finally:
            with engine.begin() as conn:
                conn.execute(
                    text("DELETE FROM public.in_app_notifications WHERE id = :id"),
                    {"id": notice_id},
                )
                if conn.scalar(
                    text("SELECT to_regclass('public.organization_join_requests')")
                ) is not None:
                    conn.execute(
                        text("DELETE FROM public.organization_join_requests WHERE id = :id"),
                        {"id": request_id},
                    )
                if conn.scalar(
                    text("SELECT to_regclass('public.organization_invite_links')")
                ) is not None:
                    conn.execute(
                        text("DELETE FROM public.organization_invite_links WHERE id = :id"),
                        {"id": link_id},
                    )
                conn.execute(
                    text("DELETE FROM public.users WHERE id IN (:a, :u)"),
                    {"a": admin_id, "u": user_id},
                )
                conn.execute(
                    text("DELETE FROM public.organizations WHERE id IN (:a, :b)"),
                    {"a": org_a, "b": org_b},
                )
