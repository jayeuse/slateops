"""Unit tests for cloud registration codes, schemas, limits, worker, completion and email."""

import re
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID, uuid4

import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.config import Settings
from app.core.integrations.supabase_auth import ProviderTokens, ProviderUser
from app.systems.access.identity import provider_actions, rate_limits
from app.systems.access.identity.models import IdentityRateLimitBucket
from app.systems.access.identity.schemas import LoginRequest
from app.systems.access.registration import codes, completion, unfinished_accounts, worker
from app.systems.access.registration.models import RegistrationCode
from app.systems.access.registration.schemas import (
    RegistrationCodeCreateRequest,
    RegistrationCreateRequest,
    ServerRegistrationUpdate,
)
from app.systems.access.users.models import Membership, User, UserStatus
from tests.config_support import settings_values

INVITE_TEMPLATE = (
    Path(__file__).resolve().parents[3] / "infra" / "supabase" / "templates" / "invite.html"
)


def _settings(mode: str = "cloud") -> Settings:
    return Settings(**{**settings_values(), "DEPLOYMENT_MODE": mode}, _env_file=None)


def test_registration_code_generation_normalization_hashing_and_status(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: ambiguous characters enter generated codes, hashes ignore separators/case or key,
    # or status precedence hides ended/expired/used_up states.
    settings = SimpleNamespace(security_event_server_key=SecretStr("key-one"))
    monkeypatch.setattr(codes, "get_settings", lambda: settings)

    generated = codes.generate_code()
    assert re.fullmatch(
        r"[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}(?:-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}){2}",
        generated,
    )
    for forbidden in "0O1IL":
        assert forbidden not in generated

    lowered_spaced = generated.lower().replace("-", " ")
    compact = generated.replace("-", "")
    assert codes.normalize_code(lowered_spaced) == compact
    first_hash = codes.hash_code(generated)
    assert codes.hash_code(lowered_spaced) == first_hash
    settings.security_event_server_key = SecretStr("key-two")
    assert codes.hash_code(generated) != first_hash

    with pytest.raises(ValueError, match="Invalid registration code"):
        codes.normalize_code("0O1I-LLLL-2222")

    now = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
    active = RegistrationCode(code_hash=first_hash, ends_at=now + timedelta(days=1), max_uses=2)
    assert codes.code_status(active, uses=1, now=now) == "active"
    assert codes.code_status(active, uses=2, now=now) == "used_up"
    expired = RegistrationCode(code_hash=first_hash, ends_at=now, max_uses=2)
    assert codes.code_status(expired, uses=0, now=now) == "expired"
    ended = RegistrationCode(
        code_hash=first_hash, ends_at=now + timedelta(days=1), max_uses=2, ended_at=now
    )
    assert codes.code_status(ended, uses=0, now=now) == "ended"


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("Ana Reyes", "ana-reyes"),
        ("José   de la Cruz!", "jose-de-la-cruz"),
        ("!!! ---", "person"),
        ("Al", "person"),
        ("A" * 60, "a" * 40),
        ("  Bob_123  ", "bob-123"),
    ],
)
def test_username_from_name_matches_cloud_registration_rule(name: str, expected: str) -> None:
    # Break: non-ASCII, punctuation, empty result or over-long names produce a username that
    # the sign-in form refuses.
    username = completion.username_from_name(name)
    assert username == expected
    assert LoginRequest(email=username, password="x" * 12).email == expected


def test_registration_schemas_enforce_input_bounds_and_terms_rules() -> None:
    # Break: blank names, http terms URLs or half-set terms pairs pass validation.
    req = RegistrationCreateRequest(email="  Alice@Example.TEST ", name="  Alice  ")
    assert req.email == "alice@example.test"
    assert req.name == "Alice"
    with pytest.raises(ValidationError):
        RegistrationCreateRequest(email="alice@example.test", name="   ")
    with pytest.raises(ValidationError):
        ServerRegistrationUpdate(
            mode="code",
            terms_url="http://example.com/terms",
            terms_version="2027-01",
            revision=1,
            password="ValidPassword123",
        )
    with pytest.raises(ValidationError):
        ServerRegistrationUpdate(
            mode="code",
            terms_url="https://example.com/terms",
            terms_version=None,
            revision=1,
            password="ValidPassword123",
        )
    with pytest.raises(ValidationError):
        RegistrationCodeCreateRequest(
            note="a" * 101,
            ends_at=datetime(2027, 1, 10, tzinfo=UTC),
            max_uses=1,
        )


def test_consume_budgets_returns_retry_after_without_consuming_sibling_buckets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: a hit on one registration limit still burns slots in the other buckets.
    now = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
    buckets: dict[str, IdentityRateLimitBucket] = {
        "short": IdentityRateLimitBucket(
            fingerprint="short",
            attempt_count=1,
            window_started_at=now - timedelta(seconds=30),
            blocked_until=now + timedelta(seconds=570),
        ),
        "daily": IdentityRateLimitBucket(
            fingerprint="daily",
            attempt_count=1,
            window_started_at=now - timedelta(minutes=5),
            blocked_until=None,
        ),
    }
    monkeypatch.setattr(rate_limits, "cleanup_expired_buckets", lambda **_kw: 0)
    monkeypatch.setattr(
        rate_limits,
        "rate_limit_fingerprint",
        lambda ns, *_args: "short" if "short" in ns else "daily",
    )
    monkeypatch.setattr(rate_limits, "lock_bucket", lambda _db, fp: buckets[fp])

    db = Mock(spec=Session)
    retry = rate_limits.registration_request_retry_after(db, "alice@example.test", now_value=now)
    assert retry == 570
    assert buckets["daily"].attempt_count == 1
    assert (
        rate_limits.registration_request_retry_after(
            db, "alice@example.test", now_value=now, enforce=False
        )
        is None
    )


def test_complete_invitation_selects_only_matching_pending_membership(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: multiple pending memberships cause completion to fail or activate the wrong org.
    now = datetime.now(UTC)
    provider_id, user_id = uuid4(), uuid4()
    op_a, op_b = uuid7(), uuid7()
    user = User(
        id=user_id,
        email="multi@example.test",
        username="multi.user",
        status=UserStatus.PENDING.value,
        supabase_user_id=provider_id,
    )
    membership_a = Membership(
        id=uuid7(),
        org_id=uuid7(),
        user_id=user_id,
        role="member",
        status=UserStatus.PENDING.value,
        invitation_sent_at=now,
        provider_invitation_operation_id=op_a,
    )
    membership_b = Membership(
        id=uuid7(),
        org_id=uuid7(),
        user_id=user_id,
        role="member",
        status=UserStatus.PENDING.value,
        invitation_sent_at=now,
        provider_invitation_operation_id=op_b,
    )
    db = Mock(spec=Session)
    db.scalar.side_effect = [user]
    db.scalars.return_value = Mock(all=lambda: [membership_a, membership_b])

    verified = ProviderUser(
        provider_id,
        None,
        user.email,
        app_metadata={
            "slateops_user_id": str(user_id),
            "slateops_invitation_operation_id": str(op_b),
        },
    )
    client = Mock()
    client.verify_email_action.return_value = ProviderTokens("tok", "ref", provider_id, 600)
    client.get_user.return_value = verified
    client.update_password.return_value = verified
    accept = Mock()
    monkeypatch.setattr(provider_actions, "accept_verified_invitation", accept)
    monkeypatch.setattr(provider_actions, "organization_is_open", lambda _db, _org: True)

    provider_actions.complete_invitation(db, "a" * 56, "ValidPassword123", client)

    accept.assert_called_once_with(
        db,
        user_id,
        verified_email=user.email,
        verified_identity=user_id,
        invitation_operation_id=op_b,
    )


def test_complete_invitation_routes_unmatched_token_to_registration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: a valid registration token is rejected because no pending membership exists.
    provider_id, op_id = uuid4(), uuid4()
    verified = ProviderUser(
        provider_id,
        None,
        "new@example.test",
        app_metadata={
            "slateops_user_id": str(uuid4()),
            "slateops_invitation_operation_id": str(op_id),
        },
    )
    tokens = ProviderTokens("tok", "ref", provider_id, 600)
    db = Mock(spec=Session)
    db.scalar.side_effect = [None]
    client = Mock()
    client.verify_email_action.return_value = tokens
    client.get_user.return_value = verified
    complete_reg = Mock(return_value=True)
    monkeypatch.setattr(provider_actions, "complete_registration", complete_reg)

    provider_actions.complete_invitation(db, "b" * 56, "ValidPassword123", client)

    complete_reg.assert_called_once_with(db, tokens, verified, "ValidPassword123", client)
    client.sign_out.assert_called_once_with("tok", scope="global")


def test_account_emails_worker_is_idle_on_premise_and_isolates_phase_failures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: worker runs on premise, runs registrations before invitations, or lets one phase
    # failure stop the other.
    on_prem = worker.AccountEmailsWorker(_settings("on_premise"))
    on_prem.start()
    assert on_prem._thread is None
    assert on_prem.run_once() == 0

    order: list[str] = []
    import sys
    from types import ModuleType

    fake_mod = ModuleType("app.systems.access.users.invitation_delivery")

    def fake_send_invitations(_db_factory, _provider, _stopping) -> int:
        order.append("invitations")
        raise RuntimeError("invitation boom")

    fake_mod.send_due_invitation_emails = fake_send_invitations
    monkeypatch.setitem(sys.modules, "app.systems.access.users.invitation_delivery", fake_mod)
    monkeypatch.setattr(
        worker,
        "process_account_registrations",
        lambda *_a: (order.append("registrations"), 1)[1],
    )
    monkeypatch.setattr(
        worker,
        "cleanup_expired_registrations",
        lambda *_a: (order.append("cleanup"), 2)[1],
    )

    assert worker.run_round(Mock(), Mock(), lambda: False) == 3
    assert order == ["invitations", "registrations", "cleanup"]

    # Wake reaches a started cloud worker immediately without waiting 15 seconds.
    entered = threading.Event()
    cloud = worker.AccountEmailsWorker(_settings("cloud"))
    monkeypatch.setattr(cloud, "run_once", lambda: (entered.set(), 0)[1])
    monkeypatch.setattr(worker.signals, "beat", lambda _k: None)
    monkeypatch.setattr(worker, "_POLL_SECONDS", 60)
    try:
        cloud.start()
        assert entered.wait(timeout=2)
        entered.clear()
        worker.wake_account_emails()
        assert entered.wait(timeout=2)
    finally:
        assert cloud.stop() is True


def _provider_account(*, operation_id: UUID, confirmed_at: datetime | None) -> ProviderUser:
    return ProviderUser(
        uuid4(),
        None,
        "person@example.test",
        app_metadata={"slateops_invitation_operation_id": str(operation_id)},
        email_confirmed_at=confirmed_at,
    )


def _clear(
    monkeypatch: pytest.MonkeyPatch,
    account: ProviderUser,
    holder: User | None,
    operation_id: UUID | None = None,
) -> tuple[Mock, Mock]:
    provider, db = Mock(), Mock()
    db.scalar.return_value = holder
    factory = Mock()
    factory.return_value.__enter__ = Mock(return_value=db)
    factory.return_value.__exit__ = Mock(return_value=False)
    monkeypatch.setattr(unfinished_accounts, "find_users_by_email", lambda _p, _e: [account])
    try:
        unfinished_accounts.clear_unfinished_accounts(
            factory, provider, "person@example.test", operation_id=operation_id
        )
    finally:
        assert db.commit.called == (holder is not None and holder.status == "pending")
    return provider, db


def test_unfinished_sign_in_accounts_are_removed_and_finished_ones_stay(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: an address stays blocked by an account that nobody finished, or a finished
    # account loses its sign-in.
    operation_id = uuid4()
    long_ago = datetime.now(UTC) - timedelta(minutes=6)
    waiting = User(id=uuid4(), email="person@example.test", username="person", status="pending")
    waiting.supabase_user_id = uuid4()

    for confirmed_at in (None, long_ago):
        account = _provider_account(operation_id=operation_id, confirmed_at=confirmed_at)
        provider, _ = _clear(monkeypatch, account, None)
        provider.admin_delete_user.assert_called_once_with(account.id)

    account = _provider_account(operation_id=operation_id, confirmed_at=None)
    provider, _ = _clear(monkeypatch, account, waiting)
    assert waiting.supabase_user_id is None
    provider.admin_delete_user.assert_called_once_with(account.id)

    provider, _ = _clear(monkeypatch, account, None, operation_id=uuid4())
    provider.admin_delete_user.assert_not_called()

    active = User(id=uuid4(), email="person@example.test", username="person", status="active")
    active.supabase_user_id = account.id
    with pytest.raises(unfinished_accounts.AddressInUse):
        _clear(monkeypatch, account, active)
    assert active.supabase_user_id == account.id


def test_a_running_completion_keeps_its_sign_in_account(monkeypatch: pytest.MonkeyPatch) -> None:
    # Break: the worker deletes the account of a person who sets the password right now.
    account = _provider_account(
        operation_id=uuid4(), confirmed_at=datetime.now(UTC) - timedelta(seconds=20)
    )
    provider = Mock()
    monkeypatch.setattr(unfinished_accounts, "find_users_by_email", lambda _p, _e: [account])
    with pytest.raises(unfinished_accounts.CompletionRunning):
        unfinished_accounts.clear_unfinished_accounts(Mock(), provider, "person@example.test")
    provider.admin_delete_user.assert_not_called()


def test_invite_template_branches_safely_on_empty_or_registration_data() -> None:
    # Break: invite.html drops the .Data guard, registration copy, or invitation link shape.
    text = INVITE_TEMPLATE.read_text(encoding="utf-8")
    assert "{{- with .Data }}" in text
    assert 'eq (index . "slateops_purpose") "registration"' in text
    assert "Finish your Slate Operations account." in text
    assert "You have been invited to Slate Operations." in text
    assert (
        text.count('{{ .SiteURL }}/auth/setup#token_hash={{ .TokenHash }}&amp;type=invite') == 2
    )


def test_registration_lock_retries_exhausted_returns_retry_after_five(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: exhausted lock retries return 429 without Retry-After: 5.
    from app.systems.access.registration import service

    monkeypatch.setattr(
        service.rate_limits, "registration_source_retry_after", lambda *_a, **_kw: None
    )
    monkeypatch.setattr(
        service.rate_limits, "registration_request_retry_after", lambda *_a, **_kw: None
    )
    monkeypatch.setattr(service.email_setup, "email_configured", lambda: True)
    monkeypatch.setattr(
        service,
        "load_platform_policy",
        lambda _db: SimpleNamespace(
            registration_mode="open",
            registration_terms_url=None,
            registration_terms_version=None,
        ),
    )
    db = Mock(spec=Session)
    existing = SimpleNamespace(code_id=uuid4())
    db.scalar.side_effect = [None, existing] * 3

    with pytest.raises(service.RegistrationRefusal) as exc_info:
        service.request_registration(
            db,
            RegistrationCreateRequest(email="alice@example.test", name="Alice"),
            source="198.18.0.1",
            enforce_rate_limit=True,
        )

    assert exc_info.value.status_code == 429
    assert exc_info.value.code == "registration_limited"
    assert exc_info.value.retry_after == 5
