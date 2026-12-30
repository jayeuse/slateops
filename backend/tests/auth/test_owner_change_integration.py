"""Cloud ownership transfer offers and leaving an organization (cloud-accounts.md O3-O5, P5-P6)."""

from __future__ import annotations

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import timedelta
from threading import Barrier
from typing import Annotated, Any
from uuid import UUID

import httpx
import pytest
from fastapi import Depends, HTTPException, Request
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies import auth as auth_dependencies
from app.common.dependencies.auth import CurrentIdentity, get_account_identity
from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.database import get_db
from app.core.database.session import AuditSession, get_engine
from app.main import create_app
from app.systems.access.identity.models import IdentitySession
from app.systems.access.policy.models import AccessLevel, Group, GroupAccess, GroupMember
from app.systems.access.users import ownership
from app.systems.access.users.models import Membership, PlatformOperator, User, UserStatus
from app.systems.boards.models import Board
from app.systems.manage.audit.context import set_audit_actor
from app.systems.manage.audit.models import AuditLog, SecurityEvent
from app.systems.manage.licensing.models import AccountLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.manage.workspace.provisioning import create_own_organization
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.lifecycle.exceptions import (
    LifecycleInvalidCredentials,
    LifecyclePasswordRateLimited,
    LifecyclePasswordServiceUnavailable,
)
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record
from tests.auth.session_policy_support import PolicyWorld
from tests.conftest import create_member, create_organization, membership_of
from tests.operations.migration_support import migrated_database, run_alembic
from tests.race_support import backend_pid, join, start, wait_until_blocked_by

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration

_OFFER_PERSON_ERROR = {
    "code": "owner_offer_person",
    "message": (
        "This person cannot become the owner. They must be an active member and own no other "
        "organization."
    ),
}
_PERSON_LEFT_ERROR = {
    "code": "person_left",
    "message": "This person left the organization. Invite them again.",
}
_OWNER_CANNOT_LEAVE_ERROR = {
    "code": "owner_cannot_leave",
    "message": "Give the organization to another person first.",
}


@dataclass
class OwnerWorld:
    policy: PolicyWorld
    org_id: UUID
    owner_id: UUID
    member_id: UUID
    member_session_id: UUID
    other_id: UUID
    other_session_id: UUID
    client: TestClient
    sessions: dict[UUID, UUID] = field(default_factory=dict)
    extra_user_ids: list[UUID] = field(default_factory=list)
    extra_org_ids: list[UUID] = field(default_factory=list)
    provider_users: dict[UUID, dict[str, Any]] = field(default_factory=dict)

    def owner_headers(self) -> dict[str, str]:
        return {**self.policy.headers(), "X-Org": str(self.org_id)}

    def actor_headers(self, user_id: UUID, org_id: UUID | None = None) -> dict[str, str]:
        return {"X-Test-Actor": str(user_id), "X-Org": str(org_id or self.org_id)}

    def give_office(self, user_id: UUID, **own_limits: int) -> None:
        today = utc_now().date()
        with Session(self.policy.owner) as db:
            db.add(AccountLicense(
                user_id=user_id, level="office", starts=today - timedelta(days=1),
                ends=today + timedelta(days=30), own_limits=own_limits, revision=1,
            ))
            db.commit()
        forget_cached_state()

    def add_person(
        self,
        db: Session,
        *,
        org: WorkspaceProfile,
        role: str = "member",
        status: str = "active",
        display_name: str | None = None,
        invitation_sent_at: Any = None,
        invitation_accepted_at: Any = None,
        expires_at: Any = None,
        sponsor_user_id: UUID | None = None,
        with_session: bool = True,
    ) -> tuple[User, Membership, UUID | None]:
        provider_id = uuid7()
        user, membership = create_member(
            db,
            org,
            role,
            status=status,
            display_name=display_name,
            supabase_user_id=provider_id,
            invitation_sent_at=invitation_sent_at,
            invitation_accepted_at=invitation_accepted_at,
            expires_at=expires_at,
            sponsor_user_id=sponsor_user_id,
        )
        self.extra_user_ids.append(user.id)
        self.provider_users[provider_id] = {
            "id": str(provider_id),
            "email": user.email,
            "email_confirmed_at": "2026-01-01T00:00:00Z",
            "factors": [],
        }
        session_id: UUID | None = None
        if with_session:
            session = IdentitySession(
                id=uuid7(),
                user_id=user.id,
                active_org_id=org.id,
                provider_user_id=provider_id,
                provider_session_id=uuid7(),
                refresh_token_digest=uuid7().hex * 2,
                csrf_token_digest=uuid7().hex * 2,
                refreshed_at=utc_now(),
                expires_at=utc_now() + timedelta(hours=4),
            )
            db.add(session)
            db.flush()
            session_id = session.id
            self.sessions[user.id] = session_id
        return user, membership, session_id


@pytest.fixture
def owner_world(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> Iterator[OwnerWorld]:
    world = policy_world
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    forget_cached_state()
    org_id = world.org_id
    assert org_id is not None

    class _PasswordStub:
        def __init__(self, _db: Session) -> None:
            pass

        def verify_password(self, _email: str, password: str) -> UUID:
            if password != world.password:
                raise LifecycleInvalidCredentials("bad")
            return world.actor_id

    monkeypatch.setattr(ownership, "ProviderPasswordGrantClient", _PasswordStub)

    app = create_app()
    sessions: dict[UUID, UUID] = {}
    provider_users: dict[UUID, dict[str, Any]] = {}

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

    # The current organization is still resolved by the real `get_current_identity`.
    monkeypatch.setattr(auth_dependencies, "get_account_identity", _account_identity)
    app.dependency_overrides[get_account_identity] = _override_identity

    def _hook(request: httpx.Request) -> httpx.Response | None:
        prefix = "/auth/v1/admin/users/"
        if request.method == "GET" and request.url.path.startswith(prefix):
            raw_id = request.url.path.removeprefix(prefix)
            try:
                pid = UUID(raw_id)
            except ValueError:
                return None
            if pid in provider_users:
                return httpx.Response(200, json=provider_users[pid])
        return None

    world.hook = _hook

    with Session(world.owner) as db:
        db.execute(delete(PlatformOperator).where(PlatformOperator.user_id == world.actor_id))
        org = db.get(WorkspaceProfile, org_id)
        assert org is not None
        org.owner_user_id = world.actor_id
        owner = db.get(User, world.actor_id)
        assert owner is not None
        owner.display_name = "Ana Reyes"
        owner_membership = membership_of(db, world.actor_id)
        owner_membership.role = "admin"
        owner_membership.status = "active"
        owner_membership.is_deleted = False
        owner_membership.deleted_at = None
        owner_membership.owner_offer_expires_at = None
        member = db.get(User, world.target_id)
        assert member is not None
        member.display_name = "Ben Cruz"
        member_provider = member.supabase_user_id
        assert member_provider is not None
        provider_users[member_provider] = {
            "id": str(member_provider),
            "email": member.email,
            "email_confirmed_at": "2026-01-01T00:00:00Z",
            "factors": [],
        }
        member_session = IdentitySession(
            id=uuid7(),
            user_id=member.id,
            active_org_id=org_id,
            provider_user_id=member_provider,
            provider_session_id=uuid7(),
            refresh_token_digest=uuid7().hex * 2,
            csrf_token_digest=uuid7().hex * 2,
            refreshed_at=utc_now(),
            expires_at=utc_now() + timedelta(hours=4),
        )
        db.add(member_session)
        db.flush()
        sessions[member.id] = member_session.id
        other_provider = uuid7()
        other, _other_membership = create_member(
            db, org, "admin", display_name="Cara Lim", supabase_user_id=other_provider
        )
        provider_users[other_provider] = {
            "id": str(other_provider),
            "email": other.email,
            "email_confirmed_at": "2026-01-01T00:00:00Z",
            "factors": [],
        }
        other_session = IdentitySession(
            id=uuid7(),
            user_id=other.id,
            active_org_id=org_id,
            provider_user_id=other_provider,
            provider_session_id=uuid7(),
            refresh_token_digest=uuid7().hex * 2,
            csrf_token_digest=uuid7().hex * 2,
            refreshed_at=utc_now(),
            expires_at=utc_now() + timedelta(hours=4),
        )
        db.add(other_session)
        db.flush()
        other_id = other.id
        sessions[other_id] = other_session.id
        db.commit()

    client = TestClient(app, base_url=get_settings().public_origin, raise_server_exceptions=False)
    ow = OwnerWorld(
        policy=world,
        org_id=org_id,
        owner_id=world.actor_id,
        member_id=world.target_id,
        member_session_id=sessions[world.target_id],
        other_id=other_id,
        other_session_id=sessions[other_id],
        client=client,
        sessions=sessions,
        extra_user_ids=[other_id],
        provider_users=provider_users,
    )
    try:
        yield ow
    finally:
        client.close()
        world.hook = None
        forget_cached_state()
        all_users = [ow.owner_id, ow.member_id, *ow.extra_user_ids]
        with Session(world.owner) as db:
            all_orgs = [org_id, *ow.extra_org_ids]
            db.connection().execute(
                text("DELETE FROM public.record_events WHERE org_id = ANY(:ids)"), {"ids": all_orgs}
            )
            db.execute(delete(Record).where(Record.org_id.in_(all_orgs)))
            db.execute(delete(GroupMember).where(GroupMember.org_id.in_(all_orgs)))
            db.execute(delete(GroupAccess).where(GroupAccess.org_id.in_(all_orgs)))
            db.execute(delete(Group).where(Group.org_id.in_(all_orgs)))
            db.execute(delete(Field).where(Field.org_id.in_(all_orgs)))
            db.execute(delete(Module).where(Module.org_id.in_(all_orgs)))
            db.execute(delete(Department).where(Department.org_id.in_(all_orgs)))
            db.execute(delete(Board).where(Board.org_id.in_(all_orgs)))
            db.execute(
                delete(InAppNotification).where(
                    InAppNotification.org_id.in_(all_orgs)
                    | InAppNotification.recipient_id.in_(all_users)
                )
            )
            db.execute(
                delete(SecurityEvent).where(
                    SecurityEvent.org_id.in_(all_orgs) | SecurityEvent.subject_id.in_(all_users)
                )
            )
            db.execute(delete(AuditLog).where(AuditLog.org_id.in_(all_orgs)))
            db.execute(delete(AccountLicense).where(AccountLicense.user_id.in_(all_users)))
            db.execute(
                delete(IdentitySession).where(IdentitySession.user_id.in_(ow.extra_user_ids))
            )
            db.execute(delete(IdentitySession).where(IdentitySession.id == ow.member_session_id))
            for row in db.scalars(
                select(IdentitySession).where(IdentitySession.user_id == ow.owner_id)
            ):
                row.active_org_id = org_id
            if ow.extra_org_ids:
                db.connection().execute(
                    text("DELETE FROM public.sandbox_documents WHERE org_id = ANY(:ids)"),
                    {"ids": ow.extra_org_ids},
                )
                db.execute(delete(Membership).where(Membership.org_id.in_(ow.extra_org_ids)))
                db.execute(
                    delete(WorkspaceProfile).where(WorkspaceProfile.id.in_(ow.extra_org_ids))
                )
            db.execute(delete(PlatformOperator).where(PlatformOperator.user_id.in_(ow.extra_user_ids)))
            db.execute(delete(Membership).where(Membership.user_id.in_(ow.extra_user_ids)))
            db.execute(delete(User).where(User.id.in_(ow.extra_user_ids)))
            org = db.get(WorkspaceProfile, org_id)
            if org is not None:
                org.owner_user_id = ow.owner_id
            for row in db.scalars(select(Membership).where(Membership.org_id == org_id)):
                row.owner_offer_expires_at = None
                row.is_deleted = False
                row.deleted_at = None
                row.status = "active"
                row.expires_at = None
                row.sponsor_user_id = None
            owner_row = db.get(User, ow.owner_id)
            if owner_row is not None:
                owner_row.display_name = None
            member_row = db.get(User, ow.member_id)
            if member_row is not None:
                member_row.display_name = None
            db.execute(delete(PlatformOperator).where(PlatformOperator.user_id == ow.owner_id))
            db.add(PlatformOperator(user_id=ow.owner_id))
            db.commit()


def test_offer_and_accept_transfer_ownership_roles_views_and_notices(
    owner_world: OwnerWorld,
) -> None:
    ow = owner_world
    with Session(ow.policy.owner, expire_on_commit=False) as db:
        group = Group(org_id=ow.org_id, name="Team")
        db.add(group)
        db.flush()
        db.add(GroupMember(org_id=ow.org_id, group_id=group.id, user_id=ow.member_id))
        member_row = db.scalar(
            select(Membership).where(
                Membership.org_id == ow.org_id, Membership.user_id == ow.member_id
            )
        )
        assert member_row is not None
        member_row.expires_at = utc_now() + timedelta(days=30)
        db.commit()

    offered = ow.policy.client.post(
        "/api/auth/owner-offer",
        headers=ow.owner_headers(),
        json={"user_id": str(ow.member_id), "password": ow.policy.password},
    )
    assert offered.status_code == 201, offered.text
    assert offered.headers["cache-control"] == "no-store"
    body = offered.json()
    assert body["owner"] is True
    assert body["offer"]["person"] == {"id": str(ow.member_id), "name": "Ben Cruz"}
    assert body["offer"]["for_you"] is False
    assert body["offer"]["plan"] is None
    assert body["offer"]["expires_at"] is not None

    owner_view = ow.policy.client.get("/api/auth/owner-offer", headers=ow.owner_headers())
    assert owner_view.status_code == 200
    assert owner_view.headers["cache-control"] == "no-store"
    assert owner_view.json() == body

    candidate_view = ow.client.get("/api/auth/owner-offer", headers=ow.actor_headers(ow.member_id))
    assert candidate_view.status_code == 200, candidate_view.text
    assert candidate_view.headers["cache-control"] == "no-store"
    c_body = candidate_view.json()
    assert c_body["owner"] is False
    assert c_body["offer"]["person"] == {"id": str(ow.owner_id), "name": "Ana Reyes"}
    assert c_body["offer"]["for_you"] is True
    assert c_body["offer"]["plan"] == {
        "level": "free",
        "name": "Free",
        "above": [{"limit": "seats", "used": 3, "allowed": 2}],
    }

    third_view = ow.client.get("/api/auth/owner-offer", headers=ow.actor_headers(ow.other_id))
    assert third_view.status_code == 200
    assert third_view.json() == {"owner": False, "offer": None}

    accepted = ow.client.post(
        "/api/auth/owner-offer/accept", headers=ow.actor_headers(ow.member_id)
    )
    assert accepted.status_code == 204, accepted.text
    assert accepted.headers["cache-control"] == "no-store"

    assert ow.client.get(
        "/api/auth/owner-offer", headers=ow.actor_headers(ow.member_id)
    ).json() == {"owner": True, "offer": None}
    assert ow.policy.client.get("/api/auth/owner-offer", headers=ow.owner_headers()).json() == {
        "owner": False, "offer": None,
    }
    assert ow.client.get(
        "/api/auth/owner-offer", headers=ow.actor_headers(ow.other_id)
    ).json() == {"owner": False, "offer": None}

    with Session(ow.policy.owner, expire_on_commit=False) as db:
        org = db.get(WorkspaceProfile, ow.org_id)
        assert org is not None and org.owner_user_id == ow.member_id
        new_owner_m = db.scalar(
            select(Membership).where(
                Membership.org_id == ow.org_id, Membership.user_id == ow.member_id
            )
        )
        old_owner_m = db.scalar(
            select(Membership).where(
                Membership.org_id == ow.org_id, Membership.user_id == ow.owner_id
            )
        )
        assert new_owner_m is not None and old_owner_m is not None
        assert new_owner_m.role == "admin"
        assert new_owner_m.expires_at is None
        assert new_owner_m.owner_offer_expires_at is None
        assert new_owner_m.performed_by == ow.member_id
        assert old_owner_m.role == "admin"
        assert (
            db.scalar(
                select(func.count()).select_from(GroupMember).where(
                    GroupMember.org_id == ow.org_id, GroupMember.user_id == ow.member_id
                )
            )
            == 0
        )

    candidate_notices = ow.client.get(
        "/api/notifications", headers=ow.actor_headers(ow.member_id)
    )
    assert candidate_notices.status_code == 200, candidate_notices.text
    assert [
        (item["kind"], item["subject_type"], item["subject_id"], item["scheduled_for"])
        for item in candidate_notices.json()["items"]
        if item["kind"] == "owner-offer"
    ] == [("owner-offer", "user", str(ow.member_id), None)]

    earlier_notices = ow.policy.client.get("/api/notifications", headers=ow.owner_headers())
    assert earlier_notices.status_code == 200, earlier_notices.text
    assert [
        (item["kind"], item["subject_type"], item["subject_id"], item["scheduled_for"])
        for item in earlier_notices.json()["items"]
        if item["kind"] == "owner-changed"
    ] == [("owner-changed", "user", str(ow.member_id), None)]


def test_offer_refuses_ineligible_candidates_with_one_message(owner_world: OwnerWorld) -> None:
    ow = owner_world
    with Session(ow.policy.owner, expire_on_commit=False) as db:
        org = db.get(WorkspaceProfile, ow.org_id)
        assert org is not None
        guest, _, _ = ow.add_person(
            db, org=org, role="guest", sponsor_user_id=ow.owner_id,
            expires_at=utc_now() + timedelta(days=5), with_session=False,
        )
        paused, _, _ = ow.add_person(db, org=org, status="disabled", with_session=False)
        pending, _, _ = ow.add_person(
            db, org=org, status="pending", invitation_sent_at=utc_now(), with_session=False
        )
        ended, _, _ = ow.add_person(
            db, org=org, expires_at=utc_now() - timedelta(minutes=1), with_session=False
        )
        other_org = create_organization(db, display_name="Other Org")
        ow.extra_org_ids.append(other_org.id)
        outsider, _, _ = ow.add_person(db, org=other_org, with_session=False)
        existing_owner, _, _ = ow.add_person(db, org=org, with_session=False)
        owned = create_organization(
            db, display_name="Already Owned", owner_user_id=existing_owner.id
        )
        ow.extra_org_ids.append(owned.id)
        operator, _, _ = ow.add_person(db, org=org, with_session=False)
        db.add(PlatformOperator(user_id=operator.id))
        db.commit()
        cases = [
            ("guest", guest.id),
            ("paused", paused.id),
            ("pending", pending.id),
            ("ended", ended.id),
            ("owner", ow.owner_id),
            ("other-org", outsider.id),
            ("owns-org", existing_owner.id),
            ("server-admin", operator.id),
        ]

    for label, candidate_id in cases:
        response = ow.policy.client.post(
            "/api/auth/owner-offer",
            headers=ow.owner_headers(),
            json={"user_id": str(candidate_id), "password": ow.policy.password},
        )
        assert response.status_code == 409, f"{label}: {response.status_code} {response.text}"
        assert response.json()["detail"] == _OFFER_PERSON_ERROR

    with Session(ow.policy.owner, expire_on_commit=False) as db:
        assert (
            db.scalar(
                select(func.count()).select_from(Membership).where(
                    Membership.org_id == ow.org_id,
                    Membership.owner_offer_expires_at.is_not(None),
                )
            )
            == 0
        )
        assert (
            db.scalar(
                select(func.count()).select_from(InAppNotification).where(
                    InAppNotification.org_id == ow.org_id,
                    InAppNotification.kind == NotificationKind.OWNER_OFFER,
                )
            )
            == 0
        )


def test_offer_checks_owner_and_password_and_hides_bad_password_input(
    owner_world: OwnerWorld,
) -> None:
    ow = owner_world
    wrong_pw = ow.policy.client.post(
        "/api/auth/owner-offer",
        headers=ow.owner_headers(),
        json={"user_id": str(ow.member_id), "password": "wrong-password-value"},
    )
    assert wrong_pw.status_code == 403
    assert wrong_pw.json()["detail"] == {
        "code": "password_invalid", "message": "Password confirmation failed",
    }

    bad_type = ow.policy.client.post(
        "/api/auth/owner-offer",
        headers=ow.owner_headers(),
        json={"user_id": str(ow.member_id), "password": 123456},
    )
    assert bad_type.status_code == 422
    assert "123456" not in bad_type.text

    non_owner = ow.client.post(
        "/api/auth/owner-offer",
        headers=ow.actor_headers(ow.other_id),
        json={"user_id": str(ow.member_id), "password": ow.policy.password},
    )
    assert non_owner.status_code == 403
    assert non_owner.json()["detail"]["code"] == "owner_required"
    assert non_owner.headers["cache-control"] == "no-store"

    with Session(ow.policy.owner, expire_on_commit=False) as db:
        assert (
            db.scalar(
                select(func.count()).select_from(Membership).where(
                    Membership.org_id == ow.org_id,
                    Membership.owner_offer_expires_at.is_not(None),
                )
            )
            == 0
        )


@pytest.mark.parametrize(
    ("event", "status", "code"),
    [
        ("too-many-tries", 429, "password_rate_limited"),
        ("no-answer", 503, "password_unavailable"),
        ("another-account", 503, "password_identity_conflict"),
        ("organization-paused", 403, "organization_paused"),
        ("owner-changed", 403, "owner_required"),
    ],
)
def test_what_happens_during_the_password_check_stops_the_offer(
    owner_world: OwnerWorld, monkeypatch: pytest.MonkeyPatch, event: str, status: int, code: str
) -> None:
    ow = owner_world

    def change_organization(**values: Any) -> None:
        with Session(ow.policy.owner) as db:
            org = db.get(WorkspaceProfile, ow.org_id)
            assert org is not None
            for name, value in values.items():
                setattr(org, name, value)
            db.commit()

    class _PasswordCheck:
        def __init__(self, _db: Session) -> None:
            pass

        def verify_password(self, _email: str, _password: str) -> UUID:
            if event == "too-many-tries":
                raise LifecyclePasswordRateLimited("limited")
            if event == "no-answer":
                raise LifecyclePasswordServiceUnavailable("unavailable")
            if event == "organization-paused":
                change_organization(paused_at=utc_now(), pause_reason="Test")
            if event == "owner-changed":
                change_organization(owner_user_id=ow.other_id)
            return ow.member_id if event == "another-account" else ow.owner_id

    monkeypatch.setattr(ownership, "ProviderPasswordGrantClient", _PasswordCheck)
    try:
        response = ow.policy.client.post(
            "/api/auth/owner-offer",
            headers=ow.owner_headers(),
            json={"user_id": str(ow.member_id), "password": ow.policy.password},
        )
    finally:
        change_organization(
            paused_at=None, pause_reason=None, owner_user_id=ow.owner_id
        )
    assert (response.status_code, response.json()["detail"]["code"]) == (status, code)
    with Session(ow.policy.owner) as db:
        assert db.scalars(
            select(Membership.user_id).where(
                Membership.org_id == ow.org_id, Membership.owner_offer_expires_at.is_not(None)
            )
        ).all() == []


def test_offer_ends_on_expiry_membership_changes_cancel_decline_and_replace(
    owner_world: OwnerWorld,
) -> None:
    ow = owner_world
    ow.give_office(ow.owner_id)

    def make_offer(candidate_id: UUID) -> None:
        resp = ow.policy.client.post(
            "/api/auth/owner-offer",
            headers=ow.owner_headers(),
            json={"user_id": str(candidate_id), "password": ow.policy.password},
        )
        assert resp.status_code == 201, resp.text

    # 1) Expired after 7 days; a new offer replaces the expired row without a unique violation.
    make_offer(ow.member_id)
    with Session(ow.policy.owner, expire_on_commit=False) as db:
        row = db.scalar(
            select(Membership).where(
                Membership.org_id == ow.org_id, Membership.user_id == ow.member_id
            )
        )
        assert row is not None
        row.owner_offer_expires_at = utc_now() - timedelta(seconds=1)
        db.commit()
    assert ow.policy.client.get("/api/auth/owner-offer", headers=ow.owner_headers()).json() == {
        "owner": True, "offer": None,
    }
    assert (
        ow.policy.client.delete(
            "/api/auth/owner-offer", headers=ow.owner_headers()
        ).status_code
        == 404
    )
    assert ow.client.post(
        "/api/auth/owner-offer/accept", headers=ow.actor_headers(ow.member_id)
    ).status_code == 404

    # 2) Second offer replaces first; third person cannot delete.
    make_offer(ow.member_id)
    make_offer(ow.other_id)
    assert ow.client.post(
        "/api/auth/owner-offer/accept", headers=ow.actor_headers(ow.member_id)
    ).status_code == 404
    assert ow.client.delete(
        "/api/auth/owner-offer", headers=ow.actor_headers(ow.member_id)
    ).status_code == 404

    # 3) Owner cancels.
    assert (
        ow.policy.client.delete(
            "/api/auth/owner-offer", headers=ow.owner_headers()
        ).status_code
        == 204
    )
    assert ow.client.post(
        "/api/auth/owner-offer/accept", headers=ow.actor_headers(ow.other_id)
    ).status_code == 404

    # 4) Candidate declines.
    make_offer(ow.member_id)
    assert ow.client.delete(
        "/api/auth/owner-offer", headers=ow.actor_headers(ow.member_id)
    ).status_code == 204
    assert ow.client.post(
        "/api/auth/owner-offer/accept", headers=ow.actor_headers(ow.member_id)
    ).status_code == 404

    # 5) Paused candidate ends offer.
    make_offer(ow.member_id)
    assert ow.policy.client.patch(
        f"/api/users/{ow.member_id}", headers=ow.owner_headers(), json={"status": "disabled"}
    ).status_code == 200
    assert ow.policy.client.patch(
        f"/api/users/{ow.member_id}", headers=ow.owner_headers(), json={"status": "active"}
    ).status_code == 200
    assert ow.client.post(
        "/api/auth/owner-offer/accept", headers=ow.actor_headers(ow.member_id)
    ).status_code == 404

    # 6) Promoted candidate ends offer.
    make_offer(ow.member_id)
    assert ow.policy.client.patch(
        f"/api/users/{ow.member_id}", headers=ow.owner_headers(), json={"role": "admin"}
    ).status_code == 200
    assert ow.client.post(
        "/api/auth/owner-offer/accept", headers=ow.actor_headers(ow.member_id)
    ).status_code == 404

    # 7) Demoted candidate ends offer.
    make_offer(ow.member_id)
    assert ow.policy.client.patch(
        f"/api/users/{ow.member_id}", headers=ow.owner_headers(), json={"role": "member"}
    ).status_code == 200
    assert ow.client.post(
        "/api/auth/owner-offer/accept", headers=ow.actor_headers(ow.member_id)
    ).status_code == 404

    # 8) Removed candidate ends offer (stays ended even after restore).
    make_offer(ow.member_id)
    assert ow.policy.client.delete(
        f"/api/users/{ow.member_id}", headers=ow.owner_headers()
    ).status_code == 204
    assert ow.policy.client.post(
        f"/api/users/{ow.member_id}/restore", headers=ow.owner_headers()
    ).status_code == 200
    assert ow.client.post(
        "/api/auth/owner-offer/accept", headers=ow.actor_headers(ow.member_id)
    ).status_code == 404


def test_concurrent_accepts_change_owner_once(owner_world: OwnerWorld) -> None:
    ow = owner_world
    assert ow.policy.client.post(
        "/api/auth/owner-offer",
        headers=ow.owner_headers(),
        json={"user_id": str(ow.member_id), "password": ow.policy.password},
    ).status_code == 201
    barrier = Barrier(2)

    def _accept(_index: int) -> int:
        barrier.wait(timeout=10)
        return ow.client.post(
            "/api/auth/owner-offer/accept", headers=ow.actor_headers(ow.member_id)
        ).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(_accept, range(2))) == [204, 404]

    with Session(ow.policy.owner, expire_on_commit=False) as db:
        org = db.get(WorkspaceProfile, ow.org_id)
        assert org is not None and org.owner_user_id == ow.member_id
        assert (
            db.scalar(
                select(func.count()).select_from(InAppNotification).where(
                    InAppNotification.org_id == ow.org_id,
                    InAppNotification.kind == NotificationKind.OWNER_CHANGED,
                )
            )
            == 1
        )


def test_accept_and_own_organization_race_never_creates_two_owned_orgs(
    owner_world: OwnerWorld,
) -> None:
    ow = owner_world
    assert ow.policy.client.post(
        "/api/auth/owner-offer",
        headers=ow.owner_headers(),
        json={"user_id": str(ow.member_id), "password": ow.policy.password},
    ).status_code == 201

    def _accept() -> tuple[int, Any]:
        resp = ow.client.post(
            "/api/auth/owner-offer/accept", headers=ow.actor_headers(ow.member_id)
        )
        return resp.status_code, resp.json() if resp.content else None

    with AuditSession(get_engine()) as db:
        db.get(User, ow.member_id, with_for_update=True)
        thread, results = start(_accept)
        wait_until_blocked_by(ow.policy.owner, backend_pid(db))
        created = create_own_organization(
            db, ow.member_id, name="Race Owned", timezone="UTC"
        )
        ow.extra_org_ids.append(created.org_id)
        db.commit()
    thread.join(20)
    assert len(results) == 1
    status_code, body = results[0]
    assert status_code == 409
    assert body["detail"] == {
        "code": "organization_owned",
        "message": "This account already has its own organization.",
    }
    with Session(ow.policy.owner, expire_on_commit=False) as db:
        assert (
            db.scalar(
                select(func.count()).select_from(WorkspaceProfile).where(
                    WorkspaceProfile.owner_user_id == ow.member_id,
                    WorkspaceProfile.is_deleted.is_(False),
                )
            )
            == 1
        )
        org = db.get(WorkspaceProfile, ow.org_id)
        assert org is not None and org.owner_user_id == ow.owner_id


def test_owner_plan_takes_effect_at_once_for_read_only_leave_and_recovery(
    owner_world: OwnerWorld,
) -> None:
    ow = owner_world
    with Session(ow.policy.owner, expire_on_commit=False) as db:
        org = db.get(WorkspaceProfile, ow.org_id)
        assert org is not None
        # Replace third admin with member writer + extra member so leave recovery keeps a writer.
        other_m = db.scalar(
            select(Membership).where(
                Membership.org_id == ow.org_id, Membership.user_id == ow.other_id
            )
        )
        assert other_m is not None
        other_m.role = "member"
        extra_member, _, _ = ow.add_person(db, org=org, role="member")
        dept = Department(org_id=ow.org_id, department_name="Operations")
        db.add(dept)
        db.flush()
        module = Module(org_id=ow.org_id, department_id=dept.id, module_name="Tasks")
        group = Group(org_id=ow.org_id, name="Editors")
        db.add_all([module, group])
        db.flush()
        db.add(Field(
            org_id=ow.org_id, module_id=module.id, name="Title", type=FieldType.TEXT,
            position=0, required=False, config={},
        ))
        db.add(
            GroupAccess(
                org_id=ow.org_id, group_id=group.id, department_id=dept.id,
                module_id=module.id, level=AccessLevel.WRITE,
            )
        )
        db.add(GroupMember(org_id=ow.org_id, group_id=group.id, user_id=ow.other_id))
        module_id = module.id
        db.commit()
    ow.give_office(ow.owner_id)

    def member_write() -> tuple[int, Any]:
        """A record that a member with write access adds to the module."""
        response = ow.client.post(
            "/api/records", headers=ow.actor_headers(ow.other_id),
            json={"module_id": str(module_id), "data": {}},
        )
        detail = response.json().get("detail")
        return response.status_code, detail.get("code") if isinstance(detail, dict) else detail

    # Before transfer: Office allows 25 seats (4 used), so member can write.
    assert member_write() == (201, None)

    assert ow.policy.client.post(
        "/api/auth/owner-offer",
        headers=ow.owner_headers(),
        json={"user_id": str(ow.member_id), "password": ow.policy.password},
    ).status_code == 201
    assert ow.client.post(
        "/api/auth/owner-offer/accept", headers=ow.actor_headers(ow.member_id)
    ).status_code == 204

    # Immediately after transfer: candidate is Free (2 seats, 4 used) -> read-only at once.
    assert member_write() == (403, "license_read_only")

    # Earlier owner is still an administrator and can write.
    assert ow.policy.client.post(
        "/api/boards", headers=ow.owner_headers(), json={"name": "Admin Board"}
    ).status_code == 201

    # A member can still leave while read-only.
    assert ow.client.post(
        "/api/auth/leave-organization", headers=ow.actor_headers(extra_member.id)
    ).status_code == 204

    # Give the new owner an Office license with seats=3 (still 3 seats used -> writable again).
    ow.give_office(ow.member_id, seats=3)
    assert member_write() == (201, None)

    # Add a 4th seat (over 3 allowed) -> read-only; after leaving (back to 3), writable at once.
    with Session(ow.policy.owner, expire_on_commit=False) as db:
        org = db.get(WorkspaceProfile, ow.org_id)
        assert org is not None
        fourth, _, _ = ow.add_person(db, org=org, role="member")
        db.commit()
    forget_cached_state()
    assert member_write() == (403, "license_read_only")
    assert ow.client.post(
        "/api/auth/leave-organization", headers=ow.actor_headers(fourth.id)
    ).status_code == 204
    assert member_write() == (201, None)


def test_member_guest_and_admin_can_leave_while_owner_cannot_and_restore_rules_hold(
    owner_world: OwnerWorld,
) -> None:
    ow = owner_world
    with Session(ow.policy.owner, expire_on_commit=False) as db:
        org = db.get(WorkspaceProfile, ow.org_id)
        assert org is not None
        second_org = create_organization(db, display_name="Second Org")
        ow.extra_org_ids.append(second_org.id)
        create_member(db, second_org, "member", user=db.get(User, ow.member_id))
        guest, _, _ = ow.add_person(
            db, org=org, role="guest", sponsor_user_id=ow.owner_id,
            expires_at=utc_now() + timedelta(days=5),
        )
        removed_by_admin, _, _ = ow.add_person(db, org=org, role="member")
        db.commit()

    ow.give_office(ow.owner_id)

    # Owner cannot leave.
    owner_leave = ow.policy.client.post(
        "/api/auth/leave-organization", headers=ow.owner_headers()
    )
    assert owner_leave.status_code == 409
    assert owner_leave.json()["detail"] == _OWNER_CANNOT_LEAVE_ERROR

    # Member leaves: session loses org, account and other org keep working.
    assert ow.client.post(
        "/api/auth/leave-organization", headers=ow.actor_headers(ow.member_id)
    ).status_code == 204
    with Session(ow.policy.owner, expire_on_commit=False) as db:
        session = db.get(IdentitySession, ow.member_session_id)
        assert session is not None and session.active_org_id is None
        user = db.get(User, ow.member_id)
        assert user is not None and not user.is_deleted and user.status == UserStatus.ACTIVE.value
        left_row = db.scalar(
            select(Membership).where(
                Membership.org_id == ow.org_id, Membership.user_id == ow.member_id
            )
        )
        assert (
            left_row is not None
            and left_row.is_deleted
            and left_row.performed_by == ow.member_id
        )
    assert ow.client.get(
        "/api/boards", headers=ow.actor_headers(ow.member_id, ow.org_id)
    ).status_code == 403
    assert ow.client.get(
        "/api/boards", headers=ow.actor_headers(ow.member_id, second_org.id)
    ).status_code == 200

    # Guest and non-owner administrator can leave.
    assert ow.client.post(
        "/api/auth/leave-organization", headers=ow.actor_headers(guest.id)
    ).status_code == 204
    assert ow.client.post(
        "/api/auth/leave-organization", headers=ow.actor_headers(ow.other_id)
    ).status_code == 204

    # Restore refuses a person who left on their own.
    refused_restore = ow.policy.client.post(
        f"/api/users/{ow.member_id}/restore", headers=ow.owner_headers()
    )
    assert refused_restore.status_code == 409
    assert refused_restore.json()["detail"] == _PERSON_LEFT_ERROR

    # Admin removal can still be restored.
    assert ow.policy.client.delete(
        f"/api/users/{removed_by_admin.id}", headers=ow.owner_headers()
    ).status_code == 204
    restored = ow.policy.client.post(
        f"/api/users/{removed_by_admin.id}/restore", headers=ow.owner_headers()
    )
    assert restored.status_code == 200, restored.text
    assert restored.json()["is_deleted"] is False

    # A new invitation to the person who left still works.
    with Session(ow.policy.owner, expire_on_commit=False) as db:
        left_user = db.get(User, ow.member_id)
        assert left_user is not None
        email = left_user.email
        username = left_user.username
    reinvited = ow.policy.client.post(
        "/api/auth/invitations",
        headers=ow.owner_headers(),
        json={"email": email, "username": username, "role": "member"},
    )
    assert reinvited.status_code == 201, reinvited.text


def test_leaving_takes_the_sessions_in_the_order_of_the_server_rules(
    owner_world: OwnerWorld,
) -> None:
    # Break: leaving holds the later session while it waits for the earlier one.
    ow = owner_world
    with Session(ow.policy.owner, expire_on_commit=False) as db:
        org = db.get(WorkspaceProfile, ow.org_id)
        assert org is not None
        person, _, earlier_id = ow.add_person(db, org=org)
        later = IdentitySession(
            id=uuid7(), user_id=person.id, active_org_id=ow.org_id,
            provider_user_id=person.supabase_user_id, provider_session_id=uuid7(),
            refresh_token_digest=uuid7().hex * 2, csrf_token_digest=uuid7().hex * 2,
            refreshed_at=utc_now(), expires_at=utc_now() + timedelta(hours=4),
        )
        db.add(later)
        db.commit()
        person_id, later_id = person.id, later.id
    assert earlier_id is not None and earlier_id < later_id
    ow.sessions[person_id] = later_id

    with Session(ow.policy.owner) as rules:
        rules.scalars(
            select(IdentitySession.id).where(IdentitySession.id == earlier_id).with_for_update()
        ).one()
        thread, results = start(lambda: ow.client.post(
            "/api/auth/leave-organization", headers=ow.actor_headers(person_id)
        ))
        try:
            wait_until_blocked_by(ow.policy.owner, backend_pid(rules))
            assert rules.scalars(
                select(IdentitySession.id)
                .where(IdentitySession.id == later_id)
                .with_for_update(nowait=True)
            ).one() == later_id
        finally:
            rules.rollback()
            thread.join(10)
    assert join(thread, results).status_code == 204


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api/auth/owner-offer"),
        ("POST", "/api/auth/owner-offer"),
        ("DELETE", "/api/auth/owner-offer"),
        ("POST", "/api/auth/owner-offer/accept"),
        ("POST", "/api/auth/leave-organization"),
    ],
)
def test_on_premise_hides_every_owner_and_leave_route(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch, method: str, path: str
) -> None:
    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    response = policy_world.client.request(method, path, headers=policy_world.headers())
    assert response.status_code == 404


def test_owner_offer_migration_upgrade_constraints_and_downgrade() -> None:
    column = text(
        "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' "
        "AND table_name = 'memberships' AND column_name = 'owner_offer_expires_at'"
    )
    offer = text(
        "UPDATE public.memberships SET owner_offer_expires_at = now() + interval '7 days' "
        "WHERE user_id = :user_id"
    )
    notice = text(
        "INSERT INTO public.in_app_notifications (id, org_id, recipient_id, kind, subject_type, "
        "subject_id, created_at, updated_at, is_deleted) VALUES (:id, :org_id, :recipient_id, "
        ":kind, 'user', :subject_id, now(), now(), false)"
    )
    with migrated_database("c7e3a9d1f5b2") as (environment, engine):
        with Session(engine, expire_on_commit=False) as db:
            org = create_organization(db, display_name="Migration Org")
            first, _ = create_member(db, org, "admin")
            second, _ = create_member(db, org, "member")
            db.execute(notice, {
                "id": uuid7(), "org_id": org.id, "recipient_id": first.id,
                "kind": "access-changed", "subject_id": first.id,
            })
            db.commit()
        run_alembic(environment, "downgrade", "b2d5f8c3e1a7")
        with engine.connect() as connection:
            assert connection.scalar(column) == 0
            assert connection.scalar(
                text("SELECT count(*) FROM public.memberships WHERE org_id = :org_id"),
                {"org_id": org.id},
            ) == 2
        run_alembic(environment, "upgrade", "c7e3a9d1f5b2")
        with engine.connect() as connection:
            assert connection.scalar(column) == 1
            assert connection.scalar(
                text("SELECT count(owner_offer_expires_at) FROM public.memberships")
            ) == 0
            connection.execute(offer, {"user_id": first.id})
            with pytest.raises(IntegrityError) as second_offer, connection.begin_nested():
                connection.execute(offer, {"user_id": second.id})
            assert "uq_memberships_owner_offer" in str(second_offer.value)
            for kind, recipient_id in (("owner-offer", second.id), ("owner-changed", first.id)):
                connection.execute(notice, {
                    "id": uuid7(), "org_id": org.id, "recipient_id": recipient_id,
                    "kind": kind, "subject_id": second.id,
                })
            assert connection.scalar(
                text("SELECT count(*) FROM public.in_app_notifications WHERE org_id = :org_id"),
                {"org_id": org.id},
            ) == 3
            connection.rollback()
        with Session(engine) as db:
            db.execute(delete(InAppNotification).where(InAppNotification.org_id == org.id))
            db.execute(delete(Membership).where(Membership.org_id == org.id))
            db.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id == org.id))
            db.execute(delete(User).where(User.id.in_([first.id, second.id])))
            db.commit()
