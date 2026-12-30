"""Unit tests for cloud invitation creation, email delivery, and daily limit edges."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import CurrentIdentity, get_current_identity
from app.core.database import get_db
from app.core.integrations.supabase_auth import (
    InvalidProviderCredentials,
    ProviderUser,
    SupabaseAuthUnavailable,
)
from app.systems.access.auth import router as auth_routes
from app.systems.access.auth.aggregate_router import router as access_router
from app.systems.access.identity.models import IdentityRateLimitBucket
from app.systems.access.users import invitation_delivery as delivery
from app.systems.access.users import invitation_limits, invitations_router
from app.systems.access.users import router as users_routes
from app.systems.access.users.coordination import InvitationConflict
from app.systems.access.users.models import Membership, User, UserStatus
from app.systems.access.users.schemas import InvitationCreate
from app.systems.manage.licensing.editions import Level
from app.systems.manage.workspace.models import WorkspaceProfile
from tests.conftest import create_member
from tests.organization_scope_support import scoped_override


class _ConstraintError(Exception):
    def __init__(self, constraint_name: str) -> None:
        super().__init__(constraint_name)
        self.diag = SimpleNamespace(constraint_name=constraint_name)


def _username_collision() -> IntegrityError:
    return IntegrityError("INSERT", {}, _ConstraintError("uq_users_username"))


def _payload() -> InvitationCreate:
    return InvitationCreate(email="guest@example.test", username="alice")


def _claim(now: datetime) -> delivery._DeliveryClaim:
    return delivery._DeliveryClaim(
        membership_id=uuid7(),
        user_id=uuid4(),
        operation_id=uuid7(),
        email="guest@example.test",
        lease_until=now + timedelta(minutes=5),
        send=True,
    )


def _db_factory(sessions: list[Mock]) -> object:
    remaining = iter(sessions)

    def open_session() -> Mock:
        db = next(remaining)
        db.__enter__ = Mock(return_value=db)
        db.__exit__ = Mock(return_value=False)
        return db

    return open_session


def test_create_cloud_user_picks_next_username_and_random_fallback() -> None:
    # Break: taken usernames fail instead of picking a free suffix or random fallback.
    db_next = Mock(spec=Session)
    db_next.scalar.side_effect = [uuid4(), None]
    assert delivery._available_username(db_next, "alice") == "alice-2"

    db_full = Mock(spec=Session)
    db_full.scalar.return_value = uuid4()
    fallback = delivery._available_username(db_full, "alice")
    assert fallback.startswith("alice-")
    assert len(fallback) == len("alice-") + 8


def test_create_cloud_user_retries_collision_and_raises_after_all_tries() -> None:
    # Break: a concurrent uq_users_username error is not retried or silently succeeds.
    db_retry = Mock(spec=Session)
    db_retry.scalar.return_value = None
    db_retry.begin_nested.return_value.__enter__ = Mock(return_value=None)
    db_retry.begin_nested.return_value.__exit__ = Mock(return_value=False)
    db_retry.flush.side_effect = [_username_collision(), None]
    user = delivery.create_cloud_user(db_retry, _payload())
    assert user.username == "alice-3"

    db_exhausted = Mock(spec=Session)
    db_exhausted.scalar.return_value = None
    db_exhausted.begin_nested.return_value.__enter__ = Mock(return_value=None)
    db_exhausted.begin_nested.return_value.__exit__ = Mock(return_value=False)
    db_exhausted.flush.side_effect = [_username_collision()] * 5
    with pytest.raises(IntegrityError):
        delivery.create_cloud_user(db_exhausted, _payload())
    assert db_exhausted.flush.call_count == 5


def test_invite_user_refuses_with_present_message_after_username_collisions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: exhausted username collisions return an unhandled error or different message.
    from app.systems.access.users import service

    monkeypatch.setattr(service, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud"))
    monkeypatch.setattr(service, "require_fresh_exact_admin", Mock())
    monkeypatch.setattr(service, "bound_organization", lambda _db: uuid7())
    monkeypatch.setattr(service, "session_organization", lambda _db: uuid7())
    monkeypatch.setattr(service, "validate_identity_profile", Mock())
    monkeypatch.setattr(service, "require_person", Mock())
    monkeypatch.setattr(service, "_lock_active_groups", lambda _db, _ids: [])
    monkeypatch.setattr(service, "consume_invitation_email", Mock())
    monkeypatch.setattr(service, "_record_invitation_failure", Mock())
    monkeypatch.setattr(delivery, "lookup_existing_for_invite", lambda *_a, **_kw: (None, None))
    monkeypatch.setattr(delivery, "create_cloud_user", Mock(side_effect=_username_collision()))
    db = Mock(spec=Session)

    with pytest.raises(InvitationConflict, match="Email or username is already in use"):
        service.invite_user(db, _payload(), actor_id=uuid4())
    db.rollback.assert_called_once()


def test_deliver_one_deletes_orphan_when_org_paused_and_logs_delete_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: paused org still stores provider user id, or delete failure hides attention event.
    now = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
    org_id = uuid7()
    claimed = _claim(now)
    provider_user = ProviderUser(uuid4(), None, claimed.email, {})
    profile = User(
        id=claimed.user_id,
        email=claimed.email,
        username="alice",
        status=UserStatus.PENDING.value,
    )
    membership = Membership(
        id=claimed.membership_id,
        org_id=org_id,
        user_id=claimed.user_id,
        status=UserStatus.PENDING.value,
        provider_invitation_operation_id=claimed.operation_id,
        invitation_sent_at=now,
        invitation_email_due_at=claimed.lease_until,
    )
    provider = Mock()
    provider.admin_create_invitation_user.return_value = provider_user
    provider.admin_delete_user.side_effect = SupabaseAuthUnavailable("down", kind="http_503")
    monkeypatch.setattr(delivery, "end_waiting_registration", Mock())
    monkeypatch.setattr(delivery, "clear_unfinished_accounts", Mock())
    monkeypatch.setattr(
        delivery.invitation_provider, "send_invitation_email", lambda *_a: provider_user
    )
    monkeypatch.setattr(delivery, "_lock_pair", lambda *_a: (profile, membership))
    monkeypatch.setattr(delivery, "organization_is_open", lambda *_a: False)
    events: list[dict[str, object]] = []
    monkeypatch.setattr(delivery, "log_event", lambda name, **kw: events.append({"e": name, **kw}))

    db_end_reg, db_store = Mock(spec=Session), Mock(spec=Session)
    db_end_reg.scalar.return_value = membership
    result = delivery._deliver_one(_db_factory([db_end_reg, db_store]), provider, org_id, claimed)

    assert result == 0
    assert profile.supabase_user_id is None
    db_store.rollback.assert_called_once()
    db_store.commit.assert_not_called()
    provider.admin_delete_user.assert_called_once_with(provider_user.id)
    assert events == [
        {
            "e": "operational_attention",
            "reason_code": "invitation_orphan_cleanup_failed",
            "upstream": "supabase-auth",
        }
    ]


@pytest.mark.parametrize("end", ["withdrawn", "removed"])
def test_deliver_one_keeps_a_later_registration_when_the_invitation_ended(
    monkeypatch: pytest.MonkeyPatch, end: str
) -> None:
    # Break: an invitation that ended still ends the registration that the person made later.
    claimed = _claim(datetime(2026, 12, 30, 12, 0, tzinfo=UTC))
    cleared, provider = Mock(), Mock()
    monkeypatch.setattr(delivery, "end_waiting_registration", Mock())
    monkeypatch.setattr(delivery, "clear_unfinished_accounts", cleared)
    db = Mock(spec=Session)
    db.scalar.return_value = Membership(
        id=claimed.membership_id,
        user_id=claimed.user_id,
        status=UserStatus.PENDING.value,
        is_deleted=end == "removed",
        provider_invitation_operation_id=claimed.operation_id,
        invitation_email_due_at=claimed.lease_until if end == "removed" else None,
    )

    assert delivery._deliver_one(_db_factory([db]), provider, uuid7(), claimed) == 1

    db.rollback.assert_called_once()
    cleared.assert_not_called()
    db.commit.assert_not_called()
    assert provider.mock_calls == []


def test_deliver_one_handles_invalid_credentials_on_orphan_delete(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: InvalidProviderCredentials during orphan delete escapes the worker.
    provider = Mock()
    provider.admin_delete_user.side_effect = InvalidProviderCredentials("bad key")
    events: list[dict[str, object]] = []
    monkeypatch.setattr(delivery, "log_event", lambda name, **kw: events.append({"e": name, **kw}))

    delivery._delete_orphan(provider, uuid4())

    assert events == [
        {
            "e": "operational_attention",
            "reason_code": "invitation_orphan_cleanup_failed",
            "upstream": "supabase-auth",
        }
    ]


def test_defer_or_stop_clears_due_at_after_one_hour_of_failures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: delivery keeps retrying past the one-hour window or stops too early.
    now = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
    org_id = uuid7()
    claimed = _claim(now)
    monkeypatch.setattr(delivery, "utc_now", lambda: now)

    recent = Membership(
        id=claimed.membership_id,
        org_id=org_id,
        user_id=claimed.user_id,
        provider_invitation_operation_id=claimed.operation_id,
        invitation_sent_at=now - timedelta(minutes=59),
        invitation_email_due_at=claimed.lease_until,
    )
    db_recent = Mock(spec=Session)
    db_recent.scalar.return_value = recent
    delivery._defer_or_stop(_db_factory([db_recent]), org_id, claimed)
    assert recent.invitation_email_due_at == now + delivery.RETRY_DELAY

    expired = Membership(
        id=claimed.membership_id,
        org_id=org_id,
        user_id=claimed.user_id,
        provider_invitation_operation_id=claimed.operation_id,
        invitation_sent_at=now - timedelta(hours=1),
        invitation_email_due_at=claimed.lease_until,
    )
    db_expired = Mock(spec=Session)
    db_expired.scalar.return_value = expired
    delivery._defer_or_stop(_db_factory([db_expired]), org_id, claimed)
    assert expired.invitation_email_due_at is None
    db_expired.commit.assert_called_once()


@pytest.mark.parametrize(
    ("module", "service", "path", "body"),
    [
        (
            users_routes,
            "invite_user",
            "/api/users",
            {"email": "a@example.test", "username": "alice"},
        ),
        (auth_routes, "resend_invitation", "/api/auth/invitations/{id}/resend", {}),
        (invitations_router, "reconcile_invitation", "/api/auth/invitations/{id}/reconcile", None),
    ],
)
def test_invitation_limit_error_returns_429_across_all_three_callers(
    monkeypatch: pytest.MonkeyPatch, module: object, service: str, path: str, body: object
) -> None:
    # Break: an invitation entry point maps InvitationEmailLimit to the wrong status or words.
    msg = "This organization can send 10 invitation emails a day."
    admin, membership = create_member(
        None,
        WorkspaceProfile(id=uuid7()),
        "admin",
        id=uuid7(),
        email="admin@example.test",
        username="admin",
        status=UserStatus.ACTIVE.value,
    )
    error = invitation_limits.InvitationEmailLimit(msg, retry_after=90)
    monkeypatch.setattr(module, service, Mock(side_effect=error))
    app = FastAPI()
    app.include_router(access_router, prefix="/api")
    db = Mock(spec=Session)
    db.scalars.return_value.all.return_value = [membership]
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_identity] = scoped_override(
        lambda: CurrentIdentity(admin, uuid7(), True, False)
    )

    resp = TestClient(app).post(path.format(id=uuid7()), json=body)

    assert resp.status_code == 429
    assert resp.headers["retry-after"] == "90"
    assert resp.json() == {"detail": {"code": "invitation_email_limit", "message": msg}}


def test_invitation_limit_defaults_free_to_ten_when_no_level_limit_is_stored(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: missing invitation_emails limit disables the Free daily cap instead of using 10.
    now = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
    monkeypatch.setattr(
        invitation_limits,
        "current_state",
        lambda _db: SimpleNamespace(terms=SimpleNamespace(limits={})),
    )
    free_terms = SimpleNamespace(limits={invitation_limits.Limit.INVITATION_EMAILS: None})
    monkeypatch.setitem(invitation_limits.CLOUD_TERMS, Level.FREE, free_terms)
    bucket = IdentityRateLimitBucket(
        fingerprint="fp", attempt_count=10, window_started_at=now, blocked_until=None
    )
    monkeypatch.setattr(invitation_limits, "lock_bucket", lambda _db, _fp: bucket)
    db = Mock(spec=Session)

    with pytest.raises(invitation_limits.InvitationEmailLimit, match="10 invitation emails a day"):
        invitation_limits.consume_invitation_email(db, uuid7(), now_value=now)
