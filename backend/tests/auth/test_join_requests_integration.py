"""PostgreSQL integration tests for cloud join requests and approvals (AC-9, AC-11, AC-12)."""

from __future__ import annotations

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
from sqlalchemy import delete, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies import auth as auth_dependencies
from app.common.dependencies.auth import CurrentIdentity, get_account_identity
from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.database import get_db
from app.core.integrations.supabase_auth import ProviderUser
from app.main import create_app
from app.systems.access.identity.models import (
    IdentityMfaObservation,
    IdentityRateLimitBucket,
    IdentitySession,
)
from app.systems.access.invite_links import joining
from app.systems.access.invite_links import links as invite_links
from app.systems.access.invite_links import requests as invite_requests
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
from tests.conftest import create_member, membership_of

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration


@dataclass
class RequestWorld:
    policy: PolicyWorld
    org_id: UUID
    owner_id: UUID
    admin_id: UUID
    member_id: UUID
    client: TestClient
    sessions: dict[UUID, UUID] = field(default_factory=dict)
    extra_user_ids: list[UUID] = field(default_factory=list)

    def headers(self, user_id: UUID, org_id: UUID | None = None) -> dict[str, str]:
        result = {
            "X-Test-Actor": str(user_id),
            "Authorization": f"Bearer test-actor-{user_id}",
            "Origin": get_settings().public_origin,
        }
        if org_id is not None:
            result["X-Org"] = str(org_id)
        return result

    def org_headers(self, user_id: UUID) -> dict[str, str]:
        return self.headers(user_id, self.org_id)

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
        role: str | None = None,
        status: str = "active",
        display_name: str = "Joiner",
        is_deleted: bool = False,
        performed_by_self: bool = False,
        expires_at: Any = None,
        sponsor_user_id: UUID | None = None,
    ) -> User:
        with Session(self.policy.owner, expire_on_commit=False) as db:
            provider_id = uuid7()
            if role is not None:
                org = db.get(WorkspaceProfile, self.org_id)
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
                    if performed_by_self:
                        membership.performed_by = user.id
            else:
                user = User(
                    id=uuid7(),
                    email=f"req-{uuid4().hex[:12]}@example.test",
                    username=f"req_{uuid4().hex[:12]}",
                    display_name=display_name,
                    status="active",
                    supabase_user_id=provider_id,
                )
                db.add(user)
                db.flush()
            session = IdentitySession(
                id=uuid7(),
                user_id=user.id,
                active_org_id=self.org_id if role is not None else None,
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

    def create_link(self, **body: Any) -> tuple[str, str]:
        payload: dict[str, Any] = {
            "note": "Sales team",
            "role": "member",
            "approval": True,
            "days": 7,
            "max_uses": 5,
            **body,
        }
        resp = self.client.post(
            "/api/auth/invite-links", json=payload, headers=self.org_headers(self.owner_id)
        )
        assert resp.status_code == 201, resp.text
        data = resp.json()
        return urlsplit(data["url"]).fragment, data["item"]["id"]


@pytest.fixture
def request_world(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> Iterator[RequestWorld]:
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
        member_user = db.get(User, world.target_id)
        assert owner_user is not None and member_user is not None
        owner_user.display_name = "Ana Reyes"
        member_user.display_name = "Ben Cruz"
        owner_m = membership_of(db, world.actor_id)
        owner_m.role, owner_m.status, owner_m.is_deleted, owner_m.deleted_at = (
            "admin", "active", False, None,
        )
        member_m = membership_of(db, world.target_id)
        member_m.role, member_m.status, member_m.is_deleted, member_m.deleted_at = (
            "member", "active", False, None,
        )
        for person in (owner_user, member_user):
            pid = person.supabase_user_id or uuid7()
            person.supabase_user_id = pid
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
    rw = RequestWorld(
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
        yield rw
    finally:
        client.close()
        forget_cached_state()
        all_users = [rw.owner_id, rw.member_id, *rw.extra_user_ids]
        with Session(world.owner) as db:
            db.execute(
                delete(InAppNotification).where(
                    (InAppNotification.org_id == org_id)
                    | InAppNotification.recipient_id.in_(all_users)
                )
            )
            db.execute(
                delete(OrganizationJoinRequest).where(OrganizationJoinRequest.org_id == org_id)
            )
            db.execute(
                delete(OrganizationInviteLink).where(OrganizationInviteLink.org_id == org_id)
            )
            db.execute(delete(GroupMember).where(GroupMember.org_id == org_id))
            db.execute(delete(GroupAccess).where(GroupAccess.org_id == org_id))
            db.execute(delete(Group).where(Group.org_id == org_id))
            db.execute(
                delete(SecurityEvent).where(
                    (SecurityEvent.org_id == org_id) | SecurityEvent.subject_id.in_(all_users)
                )
            )
            db.execute(delete(AuditLog).where(AuditLog.org_id == org_id))
            db.execute(delete(IdentityRateLimitBucket))
            db.execute(delete(AccountLicense).where(AccountLicense.user_id.in_(all_users)))
            db.execute(
                delete(IdentityMfaObservation).where(
                    IdentityMfaObservation.user_id.in_(rw.extra_user_ids)
                )
            )
            db.execute(
                delete(IdentitySession).where(
                    IdentitySession.id.in_([sessions[rw.owner_id], sessions[rw.member_id]])
                    | IdentitySession.user_id.in_(rw.extra_user_ids)
                )
            )
            db.execute(delete(PlatformOperator).where(PlatformOperator.user_id.in_(all_users)))
            db.execute(delete(Membership).where(Membership.user_id.in_(rw.extra_user_ids)))
            db.execute(delete(User).where(User.id.in_(rw.extra_user_ids)))
            org = db.get(WorkspaceProfile, org_id)
            if org is not None:
                org.owner_user_id = rw.owner_id
            db.add(PlatformOperator(user_id=rw.owner_id))
            db.commit()


def test_a1_approval_flow_notice_isolation_and_turned_off_link(
    request_world: RequestWorld,
) -> None:
    # Break: waiting request grants access early, skips admin notice, or breaks after link off.
    rw = request_world
    rw.set_owner_limits(seats=10, guests=5)
    code_a, link_a_id = rw.create_link(note="Sales team", approval=True, max_uses=5)
    code_b, _ = rw.create_link(note="Second link", approval=True, max_uses=5)
    joiner = rw.make_person(display_name="Dana Gomez")

    joined = rw.client.post("/api/auth/join", json={"code": code_a}, headers=rw.headers(joiner.id))
    assert joined.status_code == 200
    assert joined.json() == {"result": "waiting", "organization_id": None}

    # Joining again with another link returns waiting and creates no second row.
    again = rw.client.post("/api/auth/join", json={"code": code_b}, headers=rw.headers(joiner.id))
    assert again.status_code == 200
    assert again.json() == {"result": "waiting", "organization_id": None}

    with Session(rw.policy.owner) as db:
        assert db.scalar(
            select(Membership.id).where(
                Membership.org_id == rw.org_id, Membership.user_id == joiner.id
            )
        ) is None
        reqs = db.scalars(
            select(OrganizationJoinRequest).where(
                OrganizationJoinRequest.org_id == rw.org_id,
                OrganizationJoinRequest.user_id == joiner.id,
            )
        ).all()
        assert len(reqs) == 1
        req_id = reqs[0].id

    # Every organization route refuses the waiting person; they cannot approve themselves.
    assert rw.client.get("/api/workspace", headers=rw.org_headers(joiner.id)).status_code == 403
    assert rw.client.post(
        f"/api/auth/join-requests/{req_id}/approve", headers=rw.org_headers(joiner.id)
    ).status_code == 403

    # Administrators see the request and a join-request notice.
    listed = rw.client.get("/api/auth/join-requests", headers=rw.org_headers(rw.owner_id))
    assert listed.status_code == 200, listed.text
    assert listed.json()["items"] == [
        {
            "id": str(req_id),
            "name": "Dana Gomez",
            "email": joiner.email,
            "role": "member",
            "note": "Sales team",
            "reason": "approval",
            "created_at": listed.json()["items"][0]["created_at"],
        }
    ]
    notices = rw.client.get("/api/notifications", headers=rw.org_headers(rw.owner_id))
    assert notices.status_code == 200, notices.text
    assert any(
        item["kind"] == "join-request" and item["subject_id"] == str(req_id)
        for item in notices.json()["items"]
    )

    # Turning off the link does not stop approval of an already-waiting request.
    assert rw.client.post(
        f"/api/auth/invite-links/{link_a_id}/turn-off", headers=rw.org_headers(rw.owner_id)
    ).status_code == 204
    assert rw.client.post(
        f"/api/auth/join-requests/{req_id}/approve", headers=rw.org_headers(rw.owner_id)
    ).status_code == 204
    # Re-approving or declining returns 409 request_ended.
    ended = rw.client.post(
        f"/api/auth/join-requests/{req_id}/approve", headers=rw.org_headers(rw.owner_id)
    )
    assert ended.status_code == 409
    assert ended.json()["detail"] == {
        "code": "request_ended",
        "message": "This request is not waiting anymore.",
    }
    assert rw.client.get("/api/workspace", headers=rw.org_headers(joiner.id)).status_code == 200
    after_notices = rw.client.get("/api/notifications", headers=rw.org_headers(rw.owner_id))
    assert after_notices.status_code == 200, after_notices.text
    assert not any(
        item["kind"] == "join-request" and item["subject_id"] == str(req_id)
        for item in after_notices.json()["items"]
    )


def test_a3_two_concurrent_approvals_for_last_seat_admit_exactly_one(
    request_world: RequestWorld,
) -> None:
    # Break: concurrent approvals race past the edition seat limit.
    rw = request_world
    rw.set_owner_limits(seats=4, guests=2)  # 3 used, 1 free
    code, _ = rw.create_link(approval=True, max_uses=5)
    p1 = rw.make_person(display_name="Approve One")
    p2 = rw.make_person(display_name="Approve Two")
    assert rw.client.post(
        "/api/auth/join", json={"code": code}, headers=rw.headers(p1.id)
    ).status_code == 200
    assert rw.client.post(
        "/api/auth/join", json={"code": code}, headers=rw.headers(p2.id)
    ).status_code == 200
    items = rw.client.get(
        "/api/auth/join-requests", headers=rw.org_headers(rw.owner_id)
    ).json()["items"]
    assert len(items) == 2

    barrier = Barrier(2, timeout=10.0)

    def _approve(req_id: str, admin_id: UUID) -> tuple[int, dict[str, Any] | None]:
        barrier.wait()
        resp = rw.client.post(
            f"/api/auth/join-requests/{req_id}/approve", headers=rw.org_headers(admin_id)
        )
        return resp.status_code, (resp.json() if resp.content else None)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(
                lambda pair: _approve(pair[0]["id"], pair[1]),
                ((items[0], rw.owner_id), (items[1], rw.admin_id)),
            )
        )
    assert sorted(code for code, _ in results) == [204, 409]
    refusal = next(body for code, body in results if code == 409)
    assert refusal is not None and refusal["detail"]["code"] == "edition_limit"


def test_a4_l8_guest_paused_removed_and_left_require_approval_and_clear_groups(
    request_world: RequestWorld,
) -> None:
    # Break: L8 lets returning or guest people bypass approval, keeps old groups, or misses
    # worksheets_released_at.
    rw = request_world
    rw.set_owner_limits(seats=10, guests=5)
    code, _ = rw.create_link(role="member", approval=False, max_uses=10)
    guest = rw.make_person(
        role="guest",
        display_name="Guest User",
        sponsor_user_id=rw.owner_id,
        expires_at=utc_now() + timedelta(days=10),
    )
    paused = rw.make_person(role="member", status="disabled", display_name="Paused User")
    removed = rw.make_person(role="member", is_deleted=True, display_name="Removed User")
    left = rw.make_person(
        role="member", is_deleted=True, performed_by_self=True, display_name="Left User"
    )
    with Session(rw.policy.owner) as db:
        group = Group(org_id=rw.org_id, name=f"Old group {uuid7().hex[:6]}")
        db.add(group)
        db.flush()
        db.add(GroupMember(org_id=rw.org_id, group_id=group.id, user_id=removed.id))
        db.commit()
        old_group_id = group.id

    expected = {
        guest.email: "guest",
        paused.email: "paused",
        removed.email: "removed",
        left.email: "removed",
    }
    for person in (guest, paused, removed, left):
        preview = rw.client.post(
            "/api/auth/join/preview", json={"code": code}, headers=rw.headers(person.id)
        )
        assert preview.status_code == 200 and preview.json()["approval"] is True
        joined = rw.client.post(
            "/api/auth/join", json={"code": code}, headers=rw.headers(person.id)
        )
        assert joined.status_code == 200
        assert joined.json() == {"result": "waiting", "organization_id": None}

    items = rw.client.get(
        "/api/auth/join-requests", headers=rw.org_headers(rw.owner_id)
    ).json()["items"]
    assert {item["email"]: item["reason"] for item in items} == expected

    for item in items:
        assert rw.client.post(
            f"/api/auth/join-requests/{item['id']}/approve", headers=rw.org_headers(rw.owner_id)
        ).status_code == 204

    with Session(rw.policy.owner) as db:
        for person in (guest, paused, removed, left):
            m = db.scalar(
                select(Membership).where(
                    Membership.org_id == rw.org_id, Membership.user_id == person.id
                )
            )
            assert m is not None
            assert m.role == "member"
            assert m.status == "active"
            assert m.is_deleted is False
            assert m.expires_at is None
            assert m.sponsor_user_id is None
            assert m.invitation_accepted_at is not None
            if person.id in {removed.id, left.id}:
                assert m.worksheets_released_at is not None
        assert db.scalar(
            select(GroupMember).where(
                GroupMember.org_id == rw.org_id,
                GroupMember.group_id == old_group_id,
                GroupMember.user_id == removed.id,
            )
        ) is None


def test_a5_decline_and_withdraw_free_the_link_use_and_my_requests(
    request_world: RequestWorld,
) -> None:
    # Break: declined or withdrawn requests keep consuming a link use or stay listed forever.
    rw = request_world
    code, _ = rw.create_link(approval=True, max_uses=1)
    first = rw.make_person(display_name="First")
    second = rw.make_person(display_name="Second")
    third = rw.make_person(display_name="Third")

    assert rw.client.post(
        "/api/auth/join", json={"code": code}, headers=rw.headers(first.id)
    ).status_code == 200
    [req1] = rw.client.get(
        "/api/auth/join-requests", headers=rw.org_headers(rw.owner_id)
    ).json()["items"]
    assert rw.client.post(
        f"/api/auth/join-requests/{req1['id']}/decline", headers=rw.org_headers(rw.owner_id)
    ).status_code == 204
    # First person sees the declined request and can hide it.
    mine = rw.client.get("/api/auth/my-join-requests", headers=rw.headers(first.id)).json()["items"]
    assert [(row["id"], row["status"]) for row in mine] == [(req1["id"], "declined")]
    assert rw.client.delete(
        f"/api/auth/my-join-requests/{req1['id']}", headers=rw.headers(first.id)
    ).status_code == 204
    assert rw.client.get(
        "/api/auth/my-join-requests", headers=rw.headers(first.id)
    ).json()["items"] == []

    # Declined freed the use, so second can wait and then withdraw.
    assert rw.client.post(
        "/api/auth/join", json={"code": code}, headers=rw.headers(second.id)
    ).status_code == 200
    [req2] = rw.client.get(
        "/api/auth/my-join-requests", headers=rw.headers(second.id)
    ).json()["items"]
    assert rw.client.delete(
        f"/api/auth/my-join-requests/{req2['id']}", headers=rw.headers(second.id)
    ).status_code == 204

    # Withdrawn freed the use again, so third can request.
    assert rw.client.post(
        "/api/auth/join", json={"code": code}, headers=rw.headers(third.id)
    ).status_code == 200


@pytest.mark.parametrize("approval", [False, True])
def test_a_link_never_brings_the_groups_of_an_earlier_invitation(
    request_world: RequestWorld, approval: bool
) -> None:
    # Break: a cancelled invitation still admits the person through a link without approval, or
    # its groups become active with the approval (L8, L9).
    rw = request_world
    rw.set_owner_limits(seats=10, guests=5)
    code, _ = rw.create_link(role="member", approval=approval, max_uses=5)
    invited = rw.make_person(role="member", status="pending", display_name="Invited Before")
    with Session(rw.policy.owner) as db:
        group = Group(org_id=rw.org_id, name=f"Payroll {uuid7().hex[:6]}")
        db.add(group)
        db.flush()
        db.add(GroupMember(org_id=rw.org_id, group_id=group.id, user_id=invited.id))
        membership = db.scalars(
            select(Membership).where(
                Membership.org_id == rw.org_id, Membership.user_id == invited.id
            )
        ).one()
        membership.invitation_sent_at = None
        membership.invitation_accepted_at = None
        db.commit()

    joined = rw.client.post("/api/auth/join", json={"code": code}, headers=rw.headers(invited.id))
    assert joined.status_code == 200, joined.text
    assert joined.json() == {"result": "waiting", "organization_id": None}
    [item] = rw.client.get(
        "/api/auth/join-requests", headers=rw.org_headers(rw.owner_id)
    ).json()["items"]
    assert item["reason"] == "approval"
    assert rw.client.post(
        f"/api/auth/join-requests/{item['id']}/approve", headers=rw.org_headers(rw.owner_id)
    ).status_code == 204
    with Session(rw.policy.owner) as db:
        member = db.scalars(
            select(Membership).where(
                Membership.org_id == rw.org_id, Membership.user_id == invited.id
            )
        ).one()
        assert (member.status, member.role) == ("active", "member")
        assert (
            db.scalars(
                select(GroupMember.group_id).where(
                    GroupMember.org_id == rw.org_id, GroupMember.user_id == invited.id
                )
            ).all()
            == []
        )


def test_a_link_stops_when_its_maker_is_demoted_while_a_join_waits_for_the_locks(
    request_world: RequestWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: the join trusts the maker's role that it read before the locks (L3).
    rw = request_world
    rw.set_owner_limits(seats=10, guests=5)
    code, link_id = rw.create_link(approval=False, max_uses=5)
    person = rw.make_person(display_name="Late")
    with Session(rw.policy.owner) as db:
        link = db.get(OrganizationInviteLink, UUID(str(link_id)))
        assert link is not None
        link.maker_user_id = rw.admin_id
        db.commit()
    lock = joining.lock_projection

    def demote_then_lock(db: Session) -> None:
        with Session(rw.policy.owner) as other:
            maker = other.scalars(
                select(Membership).where(
                    Membership.org_id == rw.org_id, Membership.user_id == rw.admin_id
                )
            ).one()
            maker.role = "member"
            other.commit()
        lock(db)

    monkeypatch.setattr(joining, "lock_projection", demote_then_lock)
    joined = rw.client.post("/api/auth/join", json={"code": code}, headers=rw.headers(person.id))
    assert joined.status_code == 404, joined.text
    assert joined.json()["detail"]["code"] == "invite_link_invalid"


def test_one_person_can_ask_one_organization_five_times_in_a_day(
    request_world: RequestWorld,
) -> None:
    # Break: ask and withdraw in a loop fills the organization with requests and notices.
    rw = request_world
    code, _ = rw.create_link(approval=True, max_uses=1)
    asker = rw.make_person(display_name="Asker")
    for _ in range(5):
        asked = rw.client.post("/api/auth/join", json={"code": code}, headers=rw.headers(asker.id))
        assert asked.status_code == 200, asked.text
        [mine] = rw.client.get(
            "/api/auth/my-join-requests", headers=rw.headers(asker.id)
        ).json()["items"]
        assert rw.client.delete(
            f"/api/auth/my-join-requests/{mine['id']}", headers=rw.headers(asker.id)
        ).status_code == 204
    limited = rw.client.post("/api/auth/join", json={"code": code}, headers=rw.headers(asker.id))
    assert limited.status_code == 429
    assert limited.json()["detail"]["code"] == "join_limited"
    assert int(limited.headers["Retry-After"]) > 3600
    with Session(rw.policy.owner) as db:
        asked_rows = db.scalars(
            select(OrganizationJoinRequest.id).where(
                OrganizationJoinRequest.org_id == rw.org_id,
                OrganizationJoinRequest.user_id == asker.id,
            )
        ).all()
        assert len(asked_rows) == 5
    # Another person is not limited by it.
    other = rw.make_person(display_name="Other")
    assert rw.client.post(
        "/api/auth/join", json={"code": code}, headers=rw.headers(other.id)
    ).status_code == 200


def test_a_member_is_refused_before_a_request_is_read_and_a_dead_link_takes_no_lock(
    request_world: RequestWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: a member learns which requests exist, or a dead link holds up the organization.
    rw = request_world
    code, link_id = rw.create_link(approval=True)
    person = rw.make_person(display_name="Holder")

    def no_lock(_db: object) -> None:
        raise AssertionError("no organization lock is allowed here")

    for module in (joining, invite_requests, invite_links):
        monkeypatch.setattr(module, "lock_projection", no_lock)
    for path in (
        f"join-requests/{uuid7()}/approve",
        f"join-requests/{uuid7()}/decline",
        f"invite-links/{link_id}/turn-off",
    ):
        assert rw.client.post(
            f"/api/auth/{path}", headers=rw.org_headers(rw.member_id)
        ).status_code == 403, path
    with Session(rw.policy.owner) as db:
        link = db.get(OrganizationInviteLink, UUID(str(link_id)))
        assert link is not None
        link.turned_off_at = utc_now()
        db.commit()
    dead = rw.client.post("/api/auth/join", json={"code": code}, headers=rw.headers(person.id))
    assert dead.status_code == 404
    assert dead.json()["detail"]["code"] == "invite_link_invalid"
