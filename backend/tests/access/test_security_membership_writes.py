"""Cloud membership-only writes, owner floor, org-scoped session revocation and invitations."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock
from uuid import UUID

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from uuid6 import uuid7

import app.systems.access.users.account_operations as account_operations
import app.systems.access.users.invitation_links as invitation_links
import app.systems.access.users.security as user_security
import app.systems.access.users.service as user_service
import app.systems.access.users.sessions_router as sessions_router
from app.common.dependencies.auth import (
    CurrentIdentity,
    get_current_identity,
    get_current_user,
    require_organization_owner,
)
from app.core.config import get_settings
from app.core.database import get_db
from app.core.integrations.supabase_auth import ProviderUser
from app.systems.access.identity.models import IdentitySession
from app.systems.access.users import coordination
from app.systems.access.users.models import Membership, User, UserRole, UserStatus
from app.systems.access.users.router import router as users_router
from app.systems.access.users.schemas import (
    InvitationCreate,
    UserUpdate,
    invitation_response,
)
from app.systems.manage.workspace import security_router
from app.systems.manage.workspace.models import WorkspaceProfile
from tests.users.user_support import local_user


@pytest.fixture(autouse=True)
def _stub_security_events(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(user_service, "_security_event", lambda **_kwargs: None)


def _cloud(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")


def _on_premise(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")


def _session_row(
    user_id: UUID, org_id: UUID | None, *, expires_at: datetime | None = None
) -> IdentitySession:
    return IdentitySession(
        id=uuid7(),
        user_id=user_id,
        active_org_id=org_id,
        expires_at=expires_at or (datetime.now(UTC) + timedelta(days=1)),
        revoked_at=None,
        refresh_token_digest=uuid7().hex * 2,
        csrf_token_digest=uuid7().hex * 2,
    )


def _membership_user(
    role: UserRole = UserRole.MEMBER,
    *,
    status: UserStatus = UserStatus.ACTIVE,
    deleted: bool = False,
    org_id: UUID | None = None,
) -> tuple[User, Membership]:
    user, membership = local_user(role, status=status, deleted=deleted)
    if org_id is not None:
        membership.org_id = org_id
    membership.created_at = user.created_at + timedelta(hours=1)
    membership.updated_at = user.updated_at + timedelta(hours=2)
    membership.performed_by = uuid7()
    return user, membership


def _stub_account_ops(monkeypatch: pytest.MonkeyPatch, org_id: UUID) -> Mock:
    revoke = Mock()
    monkeypatch.setattr(account_operations, "revoke_user_sessions", revoke)
    monkeypatch.setattr(account_operations, "revoke_stale", lambda _db: None)
    monkeypatch.setattr(account_operations, "notify_access_changes", lambda _db, _before: None)
    monkeypatch.setattr(account_operations, "snapshot_access", lambda _db, _users: None)
    monkeypatch.setattr(account_operations, "opening_count", lambda _db, _user_id: 0)
    monkeypatch.setattr(account_operations, "record_opened", lambda *_a, **_kw: None)
    monkeypatch.setattr(account_operations, "_record_security_event", lambda **_kw: None)
    monkeypatch.setattr(account_operations, "lock_projection", lambda _db: None)
    monkeypatch.setattr(account_operations, "protect_owners", lambda _db, _user: None)
    monkeypatch.setattr(account_operations, "shares_another_organization", lambda _db, _u: False)
    monkeypatch.setattr(account_operations, "require_person", lambda _db, _role: None)
    monkeypatch.setattr(
        account_operations, "apply_role_mfa_episode", lambda _db, _m, _role: None
    )
    monkeypatch.setattr(coordination, "bound_organization", lambda _db: org_id)
    monkeypatch.setattr("app.systems.access.users.membership.transaction_organization",
                        lambda _db: org_id)
    return revoke


@pytest.mark.parametrize(
    "payload",
    [
        {"username": "changed"},
        {"display_name": "Changed Name"},
        {"job_title": "Changed Title"},
        {"display_name": "Changed Name", "role": "admin"},
        {"username": "changed", "status": "disabled"},
        {"job_title": "Changed Title", "expires_at": None},
    ],
)
def test_cloud_patch_refuses_account_detail_fields_with_404(
    monkeypatch: pytest.MonkeyPatch, payload: dict[str, object]
) -> None:
    """In the cloud, account detail changes on PATCH /api/users/{id} answer 404."""
    _cloud(monkeypatch)
    org_id = uuid7()
    _stub_account_ops(monkeypatch, org_id)
    actor, actor_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    target, target_membership = _membership_user(UserRole.MEMBER, org_id=org_id)
    db = Mock(spec=Session)
    db.dirty = set()
    db.scalar.side_effect = [actor, target]
    db.scalars.return_value.all.side_effect = [[actor_membership], [target_membership]]

    original_username = target.username
    original_display_name = target.display_name
    original_role = target_membership.role

    with pytest.raises(HTTPException) as error:
        account_operations.update_user(target.id, UserUpdate(**payload), actor, db)

    assert (error.value.status_code, error.value.detail) == (404, "Not Found")
    assert target.username == original_username
    assert target.display_name == original_display_name
    assert target_membership.role == original_role
    db.commit.assert_not_called()


def test_cloud_role_change_updates_only_membership(monkeypatch: pytest.MonkeyPatch) -> None:
    """In the cloud, changing a role leaves users.performed_by untouched."""
    _cloud(monkeypatch)
    org_id = uuid7()
    revoke = _stub_account_ops(monkeypatch, org_id)
    actor, actor_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    target, target_membership = _membership_user(UserRole.MEMBER, org_id=org_id)
    original_performed_by = uuid7()
    target.performed_by = original_performed_by
    db = Mock(spec=Session)
    db.dirty = set()
    db.scalar.side_effect = [actor, target, 1]
    db.scalars.return_value = MagicMock()
    db.scalars.return_value.__iter__.return_value = iter(())
    db.scalars.return_value.all.side_effect = [[actor_membership], [], [target_membership]]

    account_operations.update_user(target.id, UserUpdate(role=UserRole.ADMIN), actor, db)

    assert target_membership.role == UserRole.ADMIN.value
    assert target_membership.performed_by == actor.id
    assert target.performed_by == original_performed_by
    revoke.assert_not_called()
    db.commit.assert_called_once()


def test_cloud_role_change_on_paused_membership_uses_membership_status(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """In the cloud, last-admin projection reads membership.status rather than users.status."""
    _cloud(monkeypatch)
    org_id = uuid7()
    _stub_account_ops(monkeypatch, org_id)
    actor, actor_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    target, target_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    target_membership.status = UserStatus.DISABLED.value
    captured: list[str] = []

    def capture_projection(_db: Session, _u: User, _m: Membership, **kwargs: object) -> None:
        captured.append(str(kwargs["destination_status"]))

    monkeypatch.setattr(account_operations, "ensure_projected_admin_remains", capture_projection)
    db = Mock(spec=Session)
    db.dirty = set()
    db.scalar.side_effect = [actor, target]
    db.scalars.return_value.all.side_effect = [[actor_membership], [target_membership]]

    account_operations.update_user(target.id, UserUpdate(role=UserRole.MEMBER), actor, db)

    assert captured == [UserStatus.DISABLED.value]
    assert target_membership.role == UserRole.MEMBER.value
    assert target.performed_by is None


@pytest.mark.parametrize(
    ("initial_status", "payload", "expected_status", "expected_role"),
    [
        (UserStatus.ACTIVE, {"status": "disabled"}, "disabled", "member"),
        (UserStatus.DISABLED, {"status": "active"}, "active", "member"),
        (UserStatus.ACTIVE, {"status": "disabled", "role": "admin"}, "disabled", "admin"),
    ],
)
def test_cloud_status_changes_touch_only_membership(
    monkeypatch: pytest.MonkeyPatch,
    initial_status: UserStatus,
    payload: dict[str, object],
    expected_status: str,
    expected_role: str,
) -> None:
    """In the cloud, pausing or activating a person leaves the account and its sessions intact."""
    _cloud(monkeypatch)
    org_id = uuid7()
    revoke = _stub_account_ops(monkeypatch, org_id)
    actor, actor_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    target, target_membership = _membership_user(UserRole.MEMBER, org_id=org_id)
    target_membership.status = initial_status.value
    original_performed_by = uuid7()
    target.performed_by = original_performed_by
    db = Mock(spec=Session)
    db.dirty = set()
    db.scalar.side_effect = [actor, target]
    db.scalars.return_value = MagicMock()
    db.scalars.return_value.__iter__.return_value = iter(())
    db.scalars.return_value.all.side_effect = (
        [[actor_membership], [], [target_membership]]
        if payload.get("role") == "admin"
        else [[actor_membership], [target_membership]]
    )

    response = account_operations.update_user(target.id, UserUpdate(**payload), actor, db)

    assert response.status.value == expected_status
    assert target_membership.status == expected_status
    assert target_membership.role == expected_role
    assert target_membership.performed_by == actor.id
    assert target.status == UserStatus.ACTIVE.value
    assert target.tokens_valid_after is None
    assert target.performed_by == original_performed_by
    revoke.assert_not_called()
    db.commit.assert_called_once()


def test_cloud_remove_touches_only_membership(monkeypatch: pytest.MonkeyPatch) -> None:
    """In the cloud, removing a single-organization member leaves users and sessions intact."""
    _cloud(monkeypatch)
    org_id = uuid7()
    revoke = _stub_account_ops(monkeypatch, org_id)
    actor, actor_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    target, target_membership = _membership_user(UserRole.MEMBER, org_id=org_id)
    original_performed_by = uuid7()
    target.performed_by = original_performed_by
    db = Mock(spec=Session)
    db.dirty = set()
    db.scalar.side_effect = [actor, target]
    db.scalars.side_effect = [
        Mock(all=lambda: [actor_membership]),
        Mock(all=lambda: [target_membership]),
        [],
    ]

    response = account_operations.delete_user(target.id, actor, db)

    assert response.status_code == 204
    assert target_membership.is_deleted is True
    assert target_membership.deleted_at is not None
    assert target_membership.performed_by == actor.id
    assert target.is_deleted is False
    assert target.status == UserStatus.ACTIVE.value
    assert target.tokens_valid_after is None
    assert target.performed_by == original_performed_by
    revoke.assert_not_called()
    db.commit.assert_called_once()


def test_cloud_restore_refuses_deleted_account_and_restores_removed_membership(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """In the cloud, restore rejects deleted accounts and restores only the membership."""
    _cloud(monkeypatch)
    org_id = uuid7()
    _stub_account_ops(monkeypatch, org_id)
    monkeypatch.setattr(account_operations, "refused_as_member", lambda _db, _id: False)
    actor, actor_membership = _membership_user(UserRole.ADMIN, org_id=org_id)

    deleted_user, deleted_membership = _membership_user(
        UserRole.MEMBER, deleted=True, org_id=org_id
    )
    db_deleted = Mock(spec=Session)
    db_deleted.dirty = set()
    db_deleted.scalar.side_effect = [actor, deleted_user, deleted_membership]
    db_deleted.scalars.return_value.all.return_value = [actor_membership]

    with pytest.raises(HTTPException) as error:
        account_operations.restore_user(deleted_user.id, actor, db_deleted)
    assert error.value.status_code == 409
    assert error.value.detail == "This person cannot be invited right now"
    assert deleted_user.is_deleted is True
    db_deleted.commit.assert_not_called()

    active_user, removed_membership = _membership_user(UserRole.MEMBER, org_id=org_id)
    removed_membership.is_deleted = True
    removed_membership.deleted_at = datetime.now(UTC)
    removed_membership.status = UserStatus.DISABLED.value
    original_performed_by = uuid7()
    active_user.performed_by = original_performed_by
    db_active = Mock(spec=Session)
    db_active.dirty = set()
    db_active.scalar.side_effect = [actor, active_user, removed_membership]
    db_active.scalars.return_value.all.return_value = [actor_membership]

    result = account_operations.restore_user(active_user.id, actor, db_active)

    assert result.is_deleted is False
    assert removed_membership.is_deleted is False
    assert removed_membership.deleted_at is None
    assert removed_membership.status == UserStatus.ACTIVE.value
    assert removed_membership.performed_by == actor.id
    assert active_user.performed_by == original_performed_by
    db_active.commit.assert_called_once()


def test_cloud_temporary_password_route_answers_404_before_auth_or_target_checks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """In the cloud, POST /api/users/{id}/temporary-password hides behind 404 for everyone."""
    _cloud(monkeypatch)
    app = FastAPI()
    app.include_router(users_router, prefix="/api")
    called = Mock(side_effect=AssertionError("route logic must not run"))
    monkeypatch.setattr("app.systems.access.users.router.set_temporary_password", called)

    with TestClient(app) as client:
        response = client.post(f"/api/users/{uuid7()}/temporary-password", json={})

    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}
    called.assert_not_called()


def test_on_premise_temporary_password_route_is_not_hidden(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """On premise, POST /api/users/{id}/temporary-password reaches its authentication check."""
    _on_premise(monkeypatch)
    app = FastAPI()
    app.include_router(users_router, prefix="/api")

    with TestClient(app) as client:
        response = client.post(f"/api/users/{uuid7()}/temporary-password", json={})

    assert response.status_code == 401


def test_cloud_security_checkpoint_protects_owner_from_other_administrators(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """In the cloud, another administrator cannot run recovery or MFA reset on the owner."""
    _cloud(monkeypatch)
    org_id = uuid7()
    admin, admin_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    owner, owner_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    admin.supabase_user_id = uuid7()
    owner.supabase_user_id = uuid7()
    session_id = uuid7()
    provider_session_id = uuid7()
    now = datetime.now(UTC)
    claims = SimpleNamespace(
        user_id=admin.supabase_user_id,
        session_id=provider_session_id,
        expires_at=now + timedelta(hours=1),
        issued_at=now - timedelta(minutes=1),
        assurance_level="aal2",
    )
    actor = user_security.Actor(admin.id, session_id, claims)  # type: ignore[arg-type]
    identity_session = IdentitySession(
        id=session_id,
        user_id=admin.id,
        provider_user_id=admin.supabase_user_id,
        provider_session_id=provider_session_id,
        revoked_at=None,
        expires_at=now + timedelta(hours=1),
        created_at=now - timedelta(minutes=5),
        refreshed_at=now - timedelta(minutes=1),
        refresh_token_digest=uuid7().hex * 2,
        csrf_token_digest=uuid7().hex * 2,
    )
    db = Mock(spec=Session)
    db.dirty = set()
    db.scalars.return_value = [admin, owner]
    db.get.return_value = identity_session
    monkeypatch.setattr(user_security, "require_visible_target", lambda _db, _id: None)
    monkeypatch.setattr(user_security, "lock_administrator_changes", lambda *_a, **_kw: None)
    monkeypatch.setattr(user_security, "require_fresh_exact_admin", lambda _db, _id: admin)
    monkeypatch.setattr(user_security, "load_platform_policy", lambda _db: Mock())
    monkeypatch.setattr(
        user_security, "effective_session_expiry", lambda _s, _p: now + timedelta(hours=1)
    )
    monkeypatch.setattr(user_security, "current_membership", lambda _db, _u: owner_membership)
    monkeypatch.setattr(user_security, "shares_another_organization", lambda _db, _u: False)
    monkeypatch.setattr(
        user_security, "organization_owner_id", lambda _db: owner.id, raising=False
    )

    with pytest.raises(HTTPException) as error:
        user_security.checkpoint(db, actor, owner.id, mutation=True, self_continuation=True)

    assert error.value.status_code == 409
    assert error.value.detail["code"] == "security_target_owner"  # type: ignore[index]


def test_cloud_workspace_security_owner_floor_refuses_non_owner_admin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """In the cloud, a non-owner administrator cannot change the two-step rule or address list."""
    _cloud(monkeypatch)
    org_id = uuid7()
    owner_id = uuid7()
    admin, admin_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    org = WorkspaceProfile(id=org_id, owner_user_id=owner_id)
    db = Mock(spec=Session)
    db.get.return_value = org
    monkeypatch.setattr(
        "app.common.dependencies.auth.bound_organization", lambda _db: org_id
    )
    monkeypatch.setattr(
        "app.common.dependencies.auth.is_platform_operator", lambda _db, _id: False
    )

    with pytest.raises(HTTPException) as direct_error:
        require_organization_owner(db, admin.id)
    assert direct_error.value.status_code == 403
    assert direct_error.value.detail["code"] == "owner_required"  # type: ignore[index]

    app = FastAPI()
    app.include_router(security_router.router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: admin
    app.dependency_overrides[get_current_identity] = lambda: CurrentIdentity(
        admin, uuid7(), False, False, "aal2"
    )
    monkeypatch.setattr(security_router, "require_fresh_exact_admin", lambda _db, _id: admin)

    with TestClient(app) as client:
        for body in (
            {"revision": 1, "mfa_require_member": True},
            {"revision": 1, "ip_allow_list": ["10.0.0.0/8"]},
        ):
            response = client.patch("/api/workspace/security", json=body)
            assert response.status_code == 403
            assert response.json()["detail"]["code"] == "owner_required"
    assert admin_membership.role == UserRole.ADMIN.value


def test_cloud_revoke_organization_sessions_limits_to_bound_org_and_protects_owner(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """In the cloud, admin session revocation only touches sessions active in the bound org."""
    _cloud(monkeypatch)
    org_a = uuid7()
    org_b = uuid7()
    admin, _ = _membership_user(UserRole.ADMIN, org_id=org_a)
    owner, _ = _membership_user(UserRole.ADMIN, org_id=org_a)
    member, _ = _membership_user(UserRole.MEMBER, org_id=org_a)
    session_a = _session_row(member.id, org_a)
    session_b = _session_row(member.id, org_b)
    session_none = _session_row(member.id, None)
    actor_session = _session_row(admin.id, org_a)
    identity = CurrentIdentity(admin, actor_session.id, False, False)

    monkeypatch.setattr(sessions_router, "_require_admin", lambda _i, _db: admin.id)
    monkeypatch.setattr(sessions_router, "bound_organization", lambda _db: org_a)
    monkeypatch.setattr(
        sessions_router, "organization_owner_id", lambda _db: owner.id, raising=False
    )
    monkeypatch.setattr(sessions_router, "_record_revocation", Mock())
    monkeypatch.setattr(coordination, "bound_organization", lambda _db: org_a)

    # Non-owner targeting the owner is refused with 409.
    db_owner = Mock(spec=Session)
    db_owner.scalar.side_effect = [owner, uuid7(), owner.id]
    with pytest.raises(HTTPException) as owner_err:
        sessions_router.revoke_user_session(owner.id, uuid7(), identity, db_owner)
    assert owner_err.value.status_code == 409

    # Single session belonging to org B is left intact.
    db_other = Mock(spec=Session)
    db_other.scalar.side_effect = [member, uuid7(), owner.id]
    db_other.get.return_value = session_b
    response = sessions_router.revoke_user_session(member.id, session_b.id, identity, db_other)
    assert response.status_code == 204
    assert session_b.revoked_at is None
    assert session_none.revoked_at is None

    # Direct helper: shared accepted member keeps session with ended_org_ids=[org_a],
    # active_org_id cleared when it was org_a; solo member is revoked.
    db_shared = Mock(spec=Session)
    db_shared.get.return_value = session_a
    db_shared.scalars.return_value = [member.id]
    session_a.ended_org_ids = []
    assert coordination.revoke_organization_session(db_shared, session_a.id, member.id, org_a)
    assert session_a.revoked_at is None
    assert session_a.active_org_id is None
    assert session_a.ended_org_ids == [org_a]
    assert not coordination.revoke_organization_session(db_shared, session_a.id, member.id, org_a)

    solo_session = _session_row(member.id, org_a)
    solo_session.ended_org_ids = []
    db_solo = Mock(spec=Session)
    db_solo.get.return_value = solo_session
    db_solo.scalars.return_value = []
    assert coordination.revoke_organization_session(db_solo, solo_session.id, member.id, org_a)
    assert solo_session.revoked_at is not None

    # Bulk route covers active sessions of org members (even active_org_id=org_b/None),
    # skips owner, keeps shared sessions alive with ended_org_ids=[org_a], and skips zero.
    db_bulk = Mock(spec=Session)
    owner_session = _session_row(owner.id, org_a)
    shared_b_session = _session_row(member.id, org_b)
    shared_none_session = _session_row(member.id, None)
    shared_b_session.ended_org_ids = []
    shared_none_session.ended_org_ids = []
    db_bulk.scalars.side_effect = [
        Mock(all=lambda: [owner_session, shared_b_session, shared_none_session]),
        [member.id],
    ]
    bulk = sessions_router.revoke_admin_session_collection(identity, db_bulk)
    assert bulk.status_code == 204
    assert bulk.headers["X-Skipped-Shared-Accounts"] == "0"
    assert owner_session.revoked_at is None
    assert shared_b_session.revoked_at is None
    assert shared_b_session.active_org_id == org_b
    assert shared_b_session.ended_org_ids == [org_a]
    assert shared_none_session.revoked_at is None
    assert shared_none_session.active_org_id is None
    assert shared_none_session.ended_org_ids == [org_a]


def test_cloud_invitation_response_matches_for_known_and_unknown_email(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """In the cloud, known and unknown email invitations return only email and membership fields."""
    _cloud(monkeypatch)
    org_id = uuid7()
    known, known_membership = _membership_user(UserRole.MEMBER, status=UserStatus.ACTIVE,
                                               org_id=org_id)
    known.display_name = "Real Name"
    known.job_title = "Real Title"
    known_membership.status = UserStatus.PENDING.value
    known_membership.invitation_sent_at = datetime.now(UTC)

    unknown, unknown_membership = _membership_user(UserRole.MEMBER, status=UserStatus.PENDING,
                                                   org_id=org_id)
    unknown.display_name = "Typed Name"
    unknown.job_title = "Typed Title"
    unknown_membership.status = UserStatus.PENDING.value
    unknown_membership.invitation_sent_at = known_membership.invitation_sent_at

    known_reply = invitation_response(known, known_membership).model_dump()
    unknown_reply = invitation_response(unknown, unknown_membership).model_dump()

    for reply, user, membership in (
        (known_reply, known, known_membership),
        (unknown_reply, unknown, unknown_membership),
    ):
        assert reply["delivery"] == "email"
        assert reply["invitation_url"] is None
        assert reply["user"]["email"] == user.email
        assert reply["user"]["username"] == user.email
        assert reply["user"]["display_name"] is None
        assert reply["user"]["job_title"] is None
        assert reply["user"]["status"] == "pending"
        assert reply["user"]["created_at"] == membership.created_at
        assert reply["user"]["updated_at"] == membership.updated_at
        assert reply["user"]["performed_by"] == membership.performed_by

    link_reply = invitation_response(unknown, unknown_membership, link="https://example.test/link")
    assert link_reply.delivery == "link"
    assert link_reply.invitation_url == "https://example.test/link"


def test_cloud_reconcile_and_link_return_projected_user(monkeypatch: pytest.MonkeyPatch) -> None:
    """In the cloud, reconcile and new link return only the email and membership fields."""
    _cloud(monkeypatch)
    org_id = uuid7()
    admin, admin_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    pending, membership = _membership_user(
        UserRole.MEMBER, status=UserStatus.PENDING, org_id=org_id
    )
    pending.display_name = "Secret Name"
    pending.job_title = "Secret Title"
    pending.supabase_user_id = uuid7()
    membership.provider_invitation_operation_id = uuid7()

    provider = Mock()
    provider_user = ProviderUser(pending.supabase_user_id, None, pending.email)
    monkeypatch.setattr(user_service, "require_fresh_exact_admin", lambda _db, _id: admin)
    monkeypatch.setattr(user_service, "bound_organization", lambda _db: org_id)
    monkeypatch.setattr(user_service, "append_security_event", Mock())
    monkeypatch.setattr(
        user_service.invitation_provider, "prepare_invitation_user",
        lambda *_a, **_kw: provider_user,
    )
    monkeypatch.setattr(
        user_service.invitation_provider, "send_invitation_email", lambda *_a: provider_user
    )
    monkeypatch.setattr(user_service, "get_user", lambda _db, _id: pending)

    db = Mock(spec=Session)
    db.dirty = set()
    db.scalar.return_value = pending
    db.scalars.return_value.one_or_none.return_value = membership
    db.scalars.return_value.one.return_value = membership
    db.scalars.return_value.all.return_value = [admin_membership]

    reconciled = user_service.reconcile_invitation(
        db, pending.id, actor_id=admin.id, client=provider
    )
    assert reconciled.username == pending.email
    assert reconciled.display_name is None
    assert reconciled.job_title is None
    assert reconciled.created_at == membership.created_at
    assert reconciled.updated_at == membership.updated_at
    assert reconciled.performed_by == membership.performed_by

    monkeypatch.setattr(invitation_links, "require_fresh_exact_admin", lambda _db, _id: admin)
    monkeypatch.setattr(invitation_links, "bound_organization", lambda _db: org_id)
    monkeypatch.setattr(invitation_links, "append_security_event", Mock())
    monkeypatch.setattr(
        invitation_links,
        "generate_invitation_link",
        lambda *_a: SimpleNamespace(user=provider_user, hashed_token="h" * 56),
    )
    monkeypatch.setattr(invitation_links, "get_user", lambda _db, _id: pending)
    linked, url = invitation_links.new_invitation_link(
        db, pending.id, actor_id=admin.id, client=provider
    )
    assert url.endswith("#token_hash=" + "h" * 56 + "&type=invite")
    assert linked.username == pending.email
    assert linked.display_name is None
    assert linked.job_title is None
    assert linked.created_at == membership.created_at


def test_cloud_invite_user_returns_projected_user(monkeypatch: pytest.MonkeyPatch) -> None:
    """In the cloud, invite_user returns the projected user for an existing account."""
    _cloud(monkeypatch)
    org_id = uuid7()
    admin, _ = _membership_user(UserRole.ADMIN, org_id=org_id)
    existing, existing_membership = _membership_user(
        UserRole.MEMBER, status=UserStatus.ACTIVE, org_id=org_id
    )
    existing.display_name = "Private Name"
    existing.job_title = "Private Title"
    existing.supabase_user_id = uuid7()
    existing_membership.is_deleted = True

    monkeypatch.setattr(user_service, "require_fresh_exact_admin", lambda _db, _id: admin)
    monkeypatch.setattr(user_service, "bound_organization", lambda _db: org_id)
    monkeypatch.setattr(user_service, "require_person", lambda _db, _role: None)
    monkeypatch.setattr(user_service, "refused_as_member", lambda _db, _id: False)
    monkeypatch.setattr(user_service, "initialize_observation", lambda _db, _id: None)
    monkeypatch.setattr(user_service, "get_user", lambda _db, _id: existing)

    db = Mock(spec=Session)
    db.dirty = set()
    db.scalar.side_effect = [existing, existing_membership, None]
    db.scalars.return_value = MagicMock()
    db.scalars.return_value.one.return_value = existing_membership

    result = user_service.invite_user(
        db,
        InvitationCreate(email=existing.email, username="typed_handle"),
        actor_id=admin.id,
        client=Mock(),
    )
    assert result.username == existing.email
    assert result.display_name is None
    assert result.job_title is None
    assert result.status == UserStatus.PENDING.value


def test_cloud_last_admin_cannot_be_paused_or_removed(monkeypatch: pytest.MonkeyPatch) -> None:
    """In the cloud, the last active administrator cannot be paused or removed."""
    _cloud(monkeypatch)
    org_id = uuid7()
    _stub_account_ops(monkeypatch, org_id)
    actor, actor_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    target, target_membership = _membership_user(UserRole.ADMIN, org_id=org_id)

    db_pause = Mock(spec=Session)
    db_pause.dirty = set()
    db_pause.scalar.side_effect = [actor, target, 1]
    db_pause.scalars.return_value.all.side_effect = [[actor_membership], [target_membership]]
    with pytest.raises(HTTPException) as pause_error:
        account_operations.update_user(
            target.id, UserUpdate(status=UserStatus.DISABLED), actor, db_pause
        )
    assert pause_error.value.status_code == 409
    assert target_membership.status == UserStatus.ACTIVE.value

    db_remove = Mock(spec=Session)
    db_remove.dirty = set()
    db_remove.scalar.side_effect = [actor, target, 1]
    db_remove.scalars.return_value.all.side_effect = [[actor_membership], [target_membership]]
    with pytest.raises(HTTPException) as remove_error:
        account_operations.delete_user(target.id, actor, db_remove)
    assert remove_error.value.status_code == 409
    assert target_membership.is_deleted is False


def test_on_premise_controls_preserve_existing_behavior(monkeypatch: pytest.MonkeyPatch) -> None:
    """On premise, account writes and invitation delivery keep their existing behavior."""
    _on_premise(monkeypatch)
    org_id = uuid7()
    revoke = _stub_account_ops(monkeypatch, org_id)
    actor, actor_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    target, target_membership = _membership_user(UserRole.MEMBER, org_id=org_id)
    db = Mock(spec=Session)
    db.dirty = set()
    db.scalar.side_effect = [actor, target]
    db.scalars.return_value.all.side_effect = [[actor_membership], [target_membership]]

    account_operations.update_user(target.id, UserUpdate(display_name="Updated"), actor, db)
    assert target.display_name == "Updated"
    assert target.performed_by == actor.id

    db_del = Mock(spec=Session)
    db_del.dirty = set()
    db_del.scalar.side_effect = [actor, target]
    db_del.scalars.return_value.all.side_effect = [[actor_membership], [target_membership]]
    account_operations.delete_user(target.id, actor, db_del)
    assert target.is_deleted is True
    revoke.assert_called_once_with(db_del, target.id, except_session_id=None)

    known, known_membership = _membership_user(UserRole.MEMBER, status=UserStatus.ACTIVE,
                                               org_id=org_id)
    known.display_name = "Known Name"
    known_membership.status = UserStatus.PENDING.value
    reply = invitation_response(known, known_membership)
    assert reply.delivery == "in_app"
    assert reply.user.display_name == "Known Name"
    assert reply.user.username == known.username


def test_cloud_ended_session_is_refused_in_resolve_membership_default_and_stream(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break (Y1): a session with org A in ended_org_ids can still enter A."""
    from contextlib import contextmanager

    from app.common.dependencies import auth as auth_deps
    from app.systems.platform.events import router as events_router

    _cloud(monkeypatch)
    org_a = uuid7()
    user, membership = _membership_user(UserRole.MEMBER, org_id=org_a)
    user.supabase_user_id = uuid7()
    ended_session = _session_row(user.id, None)
    ended_session.ended_org_ids = [org_a]
    fresh_session = _session_row(user.id, org_a)
    fresh_session.ended_org_ids = []
    org = WorkspaceProfile(id=org_a, is_deleted=False, ip_allow_list=[])
    identity = CurrentIdentity(user, ended_session.id, False, False, "aal2")
    db = Mock(spec=Session)
    db.dirty = set()
    db.get.side_effect = lambda model, key, **_kw: (
        org if model is WorkspaceProfile else ended_session
    )
    db.scalar.return_value = membership
    monkeypatch.setattr(auth_deps, "recent_provider_user", lambda _id: object())
    monkeypatch.setattr(auth_deps, "requires_mfa", lambda *_a: False)
    monkeypatch.setattr(auth_deps, "require_allowed_source", lambda *_a, **_kw: None)
    monkeypatch.setattr(auth_deps, "scope_session", lambda *_a: None)
    monkeypatch.setattr(auth_deps, "refuse_read_only_write", lambda *_a: None)
    monkeypatch.setattr(auth_deps, "remember_membership", lambda *_a: None)

    with pytest.raises(HTTPException) as error:
        auth_deps.resolve_membership(Mock(), db, identity, org_a)
    assert error.value.status_code == 403
    assert error.value.detail == {
        "code": "organization_sign_in_required",
        "message": "Sign in again to open this organization.",
    }

    # Implicit default blocked does not strand the account.
    ended_session.active_org_id = org_a
    account_org = auth_deps.get_account_organization(Mock(), identity, db, None)
    assert account_org.membership is None
    assert account_org.default_organization_blocked == "organization_sign_in_required"

    # A fresh session without org A in ended_org_ids is admitted.
    db.get.side_effect = lambda model, key, **_kw: (
        org if model is WorkspaceProfile else fresh_session
    )
    fresh_identity = CurrentIdentity(user, fresh_session.id, False, False, "aal2")
    assert auth_deps.resolve_membership(Mock(), db, fresh_identity, org_a) is membership

    # SSE reauthorization refuses an ended session with the same 403 error.
    client = Mock()
    client.verify_access_token.return_value = SimpleNamespace(
        user_id=user.supabase_user_id, session_id=uuid7(), assurance_level="aal2"
    )
    monkeypatch.setattr(events_router, "get_supabase_auth_client", lambda: client)
    monkeypatch.setattr(
        events_router, "resolve_provider_session", lambda *_a: (user, ended_session)
    )
    monkeypatch.setattr(events_router, "current_membership", lambda *_a: membership)
    monkeypatch.setattr(events_router, "scope_session", lambda *_a: None)
    monkeypatch.setattr(events_router, "get_engine", lambda: object())

    @contextmanager
    def _audit_session(_engine: object):
        yield db

    monkeypatch.setattr(events_router, "AuditSession", _audit_session)
    with pytest.raises(HTTPException) as stream_error:
        events_router._reauthorize_in_database(events_router.EventPrincipal("tok", org_id=org_a))
    assert stream_error.value.status_code == 403
    assert stream_error.value.detail == {
        "code": "organization_sign_in_required",
        "message": "Sign in again to open this organization.",
    }


def test_cloud_pause_and_remove_clear_active_org_and_store_former_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break (Y1b/Y6): pausing or removing keeps active_org_id or skips former_email/former_name."""
    _cloud(monkeypatch)
    org_a, org_b = uuid7(), uuid7()
    _stub_account_ops(monkeypatch, org_a)
    actor, actor_membership = _membership_user(UserRole.ADMIN, org_id=org_a)
    target, target_membership = _membership_user(UserRole.MEMBER, org_id=org_a)
    target.email = "alice@a.example.test"
    target.display_name = "Alice A"
    target_membership.invitation_accepted_at = datetime.now(UTC)
    s_a = _session_row(target.id, org_a)
    s_b = _session_row(target.id, org_b)

    db_pause = Mock(spec=Session)
    db_pause.dirty = set()
    db_pause.scalar.side_effect = [actor, target]
    db_pause.scalars.side_effect = [
        Mock(all=lambda: [actor_membership]),
        Mock(all=lambda: [target_membership]),
        [s_a],
    ]
    account_operations.update_user(
        target.id, UserUpdate(status=UserStatus.DISABLED), actor, db_pause
    )
    assert s_a.active_org_id is None
    assert s_b.active_org_id == org_b

    s_a.active_org_id = org_a
    db_remove = Mock(spec=Session)
    db_remove.dirty = set()
    db_remove.scalar.side_effect = [actor, target]
    db_remove.scalars.side_effect = [
        Mock(all=lambda: [actor_membership]),
        Mock(all=lambda: [target_membership]),
        [s_a],
    ]
    account_operations.delete_user(target.id, actor, db_remove)
    assert s_a.active_org_id is None
    assert s_b.active_org_id == org_b
    assert target_membership.former_email == "alice@a.example.test"
    assert target_membership.former_name == "Alice A"

    monkeypatch.setattr(account_operations, "refused_as_member", lambda _db, _id: False)
    db_restore = Mock(spec=Session)
    db_restore.dirty = set()
    db_restore.scalar.side_effect = [actor, target, target_membership]
    db_restore.scalars.return_value.all.return_value = [actor_membership]
    account_operations.restore_user(target.id, actor, db_restore)
    assert target_membership.former_email is None
    assert target_membership.former_name is None


def test_cloud_remove_unaccepted_invitation_clears_former_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break (Y6): removing an unaccepted invitation copies display_name into former_name."""
    _cloud(monkeypatch)
    org_a = uuid7()
    _stub_account_ops(monkeypatch, org_a)
    actor, actor_membership = _membership_user(UserRole.ADMIN, org_id=org_a)
    target, target_membership = _membership_user(
        UserRole.MEMBER, status=UserStatus.PENDING, org_id=org_a
    )
    target.display_name = "Private Name"
    target_membership.invitation_accepted_at = None
    db_remove = Mock(spec=Session)
    db_remove.dirty = set()
    db_remove.scalar.side_effect = [actor, target]
    db_remove.scalars.side_effect = [
        Mock(all=lambda: [actor_membership]),
        Mock(all=lambda: [target_membership]),
        [],
    ]
    account_operations.delete_user(target.id, actor, db_remove)
    assert target_membership.former_email == target.email
    assert target_membership.former_name is None


@pytest.mark.parametrize("mode", ["on_premise", "cloud"])
def test_owner_cannot_receive_expires_at_value_in_either_mode(
    monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    """Break (Y2): update_user lets an owner's membership receive an end date."""
    monkeypatch.setattr(get_settings(), "deployment_mode", mode)
    org_id = uuid7()
    _stub_account_ops(monkeypatch, org_id)
    actor, actor_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    owner, owner_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    calls: list[UUID] = []

    def refuse_owner(_db: Session, user: User) -> None:
        calls.append(user.id)
        raise HTTPException(
            status_code=409,
            detail="The organization owner cannot be removed, disabled, or demoted",
        )

    monkeypatch.setattr(account_operations, "protect_owners", refuse_owner)
    db = Mock(spec=Session)
    db.dirty = set()
    db.scalar.side_effect = [actor, owner]
    db.scalars.return_value.all.side_effect = [[actor_membership], [owner_membership]]
    with pytest.raises(HTTPException) as error:
        account_operations.update_user(
            owner.id, UserUpdate(expires_at=datetime.now(UTC) + timedelta(days=5)), actor, db
        )
    assert error.value.status_code == 409
    assert calls == [owner.id]
    db.commit.assert_not_called()

    # Explicitly clearing expires_at (None) does not trigger the owner refusal.
    db_clear = Mock(spec=Session)
    db_clear.dirty = set()
    db_clear.scalar.side_effect = [actor, owner, 2, 2]
    db_clear.scalars.return_value.all.side_effect = [[actor_membership], [owner_membership]]
    account_operations.update_user(owner.id, UserUpdate(expires_at=None), actor, db_clear)
    assert calls == [owner.id]


def test_cloud_read_security_makes_no_provider_call_and_returns_null_factors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break (Y3): cloud GET /api/users/{id}/security reads provider or observation facts."""
    _cloud(monkeypatch)
    org_id = uuid7()
    admin, _ = _membership_user(UserRole.ADMIN, org_id=org_id)
    target, membership = _membership_user(UserRole.MEMBER, org_id=org_id)
    membership.invitation_accepted_at = datetime.now(UTC)
    identity = CurrentIdentity(admin, uuid7(), False, False, "aal2")
    monkeypatch.setattr(user_security, "require_fresh_exact_admin", lambda *_a: admin)
    monkeypatch.setattr(coordination, "bound_organization", lambda _db: org_id)
    monkeypatch.setattr(user_security.email_setup, "email_configured", lambda: True)
    monkeypatch.setattr(
        user_security,
        "get_supabase_auth_client",
        lambda: (_ for _ in ()).throw(AssertionError("provider must not be called")),
    )
    monkeypatch.setattr(
        user_security,
        "record_provider_observation",
        lambda *_a: (_ for _ in ()).throw(AssertionError("observation must not be written")),
    )

    db_active = Mock(spec=Session)
    db_active.scalar.return_value = membership
    result = user_security.read_security(db_active, identity, Mock(), target.id)
    assert result.verified_factor_count is None
    assert result.target_eligible is True
    assert result.smtp_configured is True

    membership.status = UserStatus.DISABLED.value
    db_paused = Mock(spec=Session)
    db_paused.scalar.return_value = membership
    paused = user_security.read_security(db_paused, identity, Mock(), target.id)
    assert paused.verified_factor_count is None
    assert paused.target_eligible is False

    db_missing = Mock(spec=Session)
    db_missing.scalar.return_value = None
    with pytest.raises(HTTPException) as missing:
        user_security.read_security(db_missing, identity, Mock(), target.id)
    assert missing.value.status_code == 404
    assert missing.value.detail == {
        "code": "security_target_missing",
        "message": "This person is unavailable.",
    }


@pytest.mark.parametrize(
    ("mode", "expected_code", "expected_message"),
    [
        (
            "cloud",
            "security_target_unavailable",
            "This person restores the account without an administrator.",
        ),
        (
            "on_premise",
            "security_target_shared",
            "This person also belongs to another organization.",
        ),
    ],
)
def test_security_checkpoint_refusal_for_shared_person(
    monkeypatch: pytest.MonkeyPatch, mode: str, expected_code: str, expected_message: str
) -> None:
    """Break (Y4): cloud recovery/MFA refusal exposes that the person belongs to another org."""
    monkeypatch.setattr(get_settings(), "deployment_mode", mode)
    org_id = uuid7()
    admin, _ = _membership_user(UserRole.ADMIN, org_id=org_id)
    target, target_membership = _membership_user(UserRole.MEMBER, org_id=org_id)
    target.supabase_user_id = uuid7()
    now = datetime.now(UTC)
    actor = user_security.Actor(admin.id, uuid7(), Mock())
    db = Mock(spec=Session)
    db.dirty = set()
    db.scalars.return_value = [admin, target]
    db.get.return_value = _session_row(admin.id, org_id)
    monkeypatch.setattr(user_security, "require_visible_target", lambda *_a: None)
    monkeypatch.setattr(user_security, "lock_administrator_changes", lambda *_a, **_kw: None)
    monkeypatch.setattr(user_security, "require_fresh_exact_admin", lambda *_a: admin)
    monkeypatch.setattr(user_security, "load_platform_policy", lambda _db: Mock())
    monkeypatch.setattr(
        user_security, "effective_session_expiry", lambda _s, _p: now + timedelta(hours=1)
    )
    monkeypatch.setattr(user_security, "current_membership", lambda *_a: target_membership)
    monkeypatch.setattr(user_security, "organization_owner_id", lambda _db: None)
    monkeypatch.setattr(user_security, "shares_another_organization", lambda *_a: True)
    monkeypatch.setattr(user_security, "is_platform_operator", lambda *_a: False)

    with pytest.raises(HTTPException) as error:
        user_security.checkpoint(db, actor, target.id, mutation=True, self_continuation=True)
    assert error.value.status_code == 409
    assert error.value.detail == {"code": expected_code, "message": expected_message}


def test_cloud_shares_another_organization_requires_accepted_live_membership(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break (Y5): cloud counts pending, paused, expired, or removed memberships as shared."""
    from sqlalchemy.dialects import postgresql

    org_id = uuid7()
    target, _ = _membership_user(UserRole.MEMBER, org_id=org_id)
    monkeypatch.setattr(coordination, "bound_organization", lambda _db: org_id)
    db = Mock(spec=Session)
    db.scalar.return_value = None

    _cloud(monkeypatch)
    coordination.shares_another_organization(db, target)
    cloud_sql = str(
        db.scalar.call_args.args[0].compile(
            dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}
        )
    )
    assert "memberships.invitation_accepted_at IS NOT NULL" in cloud_sql
    assert "memberships.status = 'active'" in cloud_sql
    assert "memberships.is_deleted IS false" in cloud_sql
    assert "memberships.expires_at IS NULL OR memberships.expires_at >" in cloud_sql
    assert "organizations.is_deleted IS false" in cloud_sql

    _on_premise(monkeypatch)
    coordination.shares_another_organization(db, target)
    on_prem_sql = str(
        db.scalar.call_args.args[0].compile(
            dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}
        )
    )
    assert "invitation_accepted_at" not in on_prem_sql


def test_cloud_get_user_access_and_patch_check_membership_removal_not_account(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break (Y8): cloud /access or PATCH rejects a live membership when User.is_deleted is True."""
    import app.systems.access.users.router as router_mod

    _cloud(monkeypatch)
    org_id = uuid7()
    _stub_account_ops(monkeypatch, org_id)
    actor, actor_membership = _membership_user(UserRole.ADMIN, org_id=org_id)
    target, target_membership = _membership_user(UserRole.MEMBER, deleted=True, org_id=org_id)
    target_membership.is_deleted = False
    target_membership.deleted_at = None

    db_patch = Mock(spec=Session)
    db_patch.dirty = set()
    db_patch.scalar.side_effect = [actor, target]
    db_patch.scalars.side_effect = [
        Mock(all=lambda: [actor_membership]),
        Mock(all=lambda: [target_membership]),
        [],
    ]
    response = account_operations.update_user(
        target.id, UserUpdate(status=UserStatus.DISABLED), actor, db_patch
    )
    assert response.status is UserStatus.DISABLED

    db_access = Mock(spec=Session)
    monkeypatch.setattr(router_mod, "load_user", lambda *_a: target)
    monkeypatch.setattr(router_mod, "organization_member", lambda *_a: target_membership)
    monkeypatch.setattr(
        router_mod, "explain_access", lambda *_a: (SimpleNamespace(unrestricted=False), [])
    )
    access_response = router_mod.get_user_access(target.id, actor, db_access)
    assert access_response.user_id == target.id

    _on_premise(monkeypatch)
    with pytest.raises(HTTPException) as on_prem_error:
        router_mod.get_user_access(target.id, actor, db_access)
    assert on_prem_error.value.status_code == 404
