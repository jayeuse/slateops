"""Unit tests for cloud recovery codes, device recovery waits, templates and redaction."""

import importlib.util
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.config import get_settings
from app.core.database import get_db
from app.core.integrations.supabase_auth import (
    InvalidProviderCredentials,
    ProviderFactor,
    ProviderTokens,
    ProviderUser,
    SupabaseAuthClient,
    SupabaseAuthUnavailable,
)
from app.core.static_site import CLOUD_ONLY_PAGES
from app.request_middleware import install_request_middleware
from app.systems.access.device_recovery import codes, devices, router, waits
from app.systems.access.device_recovery.models import IdentityRecoveryCode, IdentityRecoveryWait
from app.systems.access.device_recovery.schemas import (
    LostDeviceConfirmRequest,
    PasswordOnlyRequest,
    UseRecoveryCodeRequest,
)
from app.systems.access.identity.contracts import IdentityRateLimited, InvalidCredentials
from app.systems.access.identity.mfa import MFARequired
from app.systems.access.users import email_setup
from app.systems.access.users.models import User, UserStatus
from app.systems.manage.workspace.models import PlatformSettings
from app.systems.platform.scheduling.models import InAppNotification

NOW = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
REPO_ROOT = Path(__file__).resolve().parents[3]


def _user(user_id=None, provider_id=None, email="ana@example.test") -> User:
    return User(
        id=user_id or uuid7(),
        supabase_user_id=provider_id or uuid7(),
        email=email,
        username="ana",
        status=UserStatus.ACTIVE.value,
        is_deleted=False,
    )


def _policy() -> PlatformSettings:
    return PlatformSettings(
        session_timeout_minutes=60,
        session_absolute_lifetime_minutes=None,
        session_concurrent_limit=None,
        login_failed_attempt_threshold=5,
        login_window_minutes=15,
        login_cooldown_minutes=15,
    )


def test_recovery_code_generation_normalization_and_user_bound_hash(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: wrong format, accepted ambiguous chars, or hash not bound to user and key.
    settings = SimpleNamespace(security_event_server_key=SecretStr("key-one"))
    monkeypatch.setattr(codes, "get_settings", lambda: settings)

    generated = codes.generate_codes()
    assert len(generated) == 10
    assert len(set(generated)) == 10
    for item in generated:
        assert re.fullmatch(
            r"[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}",
            item,
        )

    first, second = uuid7(), uuid7()
    sample = generated[0]
    lower_spaced = f"  {sample.lower().replace('-', '   ')}  "
    digest = codes.hash_code(first, sample)
    assert re.fullmatch(r"[0-9a-f]{64}", digest)
    assert codes.hash_code(first, lower_spaced) == digest
    assert codes.hash_code(second, sample) != digest
    assert sample.replace("-", "") not in digest

    settings.security_event_server_key = SecretStr("key-two")
    assert codes.hash_code(first, sample) != digest

    for bad in (
        "", "   ", "23456-789A", "23456-789AB-C",
        "00000-00000", "OOOOO-OOOOO", "11111-11111", "IIIII-IIIII", "LLLLL-LLLLL",
    ):
        with pytest.raises(ValueError, match="Invalid recovery code"):
            codes.normalize_code(bad)


def test_find_unused_code_returns_none_for_bad_format() -> None:
    db = Mock(spec=Session)
    assert codes.find_unused_code(db, uuid7(), "00000-00000") is None
    db.scalar.assert_not_called()


def test_replace_and_delete_codes_remove_old_rows_and_record_no_plaintext(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        codes, "get_settings", lambda: SimpleNamespace(security_event_server_key=SecretStr("k"))
    )
    events: list[dict[str, object]] = []
    monkeypatch.setattr(
        codes,
        "record_recovery_event",
        lambda _db, event_type, **kwargs: events.append({"type": event_type, **kwargs}),
    )
    user_id = uuid7()
    old_row = IdentityRecoveryCode(user_id=user_id, code_hash="a" * 64, created_at=NOW)
    added: list[IdentityRecoveryCode] = []
    deleted: list[IdentityRecoveryCode] = []
    db = Mock(spec=Session)
    db.scalars.return_value.all.return_value = [old_row]
    db.add.side_effect = added.append
    db.delete.side_effect = deleted.append

    plaintext = codes.replace_codes(db, user_id, now=NOW)
    assert len(plaintext) == 10
    assert deleted == [old_row]
    assert len(added) == 10
    for item in plaintext:
        assert all(
            item not in row.code_hash and item.replace("-", "") not in row.code_hash
            for row in added
        )
    assert events[0]["type"] == "identity.recovery_codes.created"
    assert events[0]["metadata"] == {"count": 10}
    db.commit.assert_not_called()


def test_wait_advance_boundaries() -> None:
    # Break: wait becomes ready early, or does not lapse after 1 hour / 7 days.
    uid = uuid7()
    sent = IdentityRecoveryWait(user_id=uid, state="sent", requested_at=NOW)
    assert waits._advance_wait(sent, now=NOW + timedelta(minutes=59)) is False
    assert sent.state == "sent"
    assert waits._advance_wait(sent, now=NOW + timedelta(hours=1)) is True
    assert (sent.state, sent.end_reason) == ("lapsed", "confirmation_expired")

    confirmed = IdentityRecoveryWait(
        user_id=uid,
        state="waiting",
        requested_at=NOW,
        confirmed_at=NOW,
        ready_at=NOW + timedelta(hours=24),
    )
    assert waits._advance_wait(confirmed, now=NOW + timedelta(hours=23, minutes=59)) is False
    assert confirmed.state == "waiting"
    assert waits._advance_wait(confirmed, now=NOW + timedelta(hours=24)) is True
    assert confirmed.state == "ready"
    assert (
        waits._advance_wait(
            confirmed, now=NOW + timedelta(hours=24) + timedelta(days=6, hours=23)
        )
        is False
    )
    assert confirmed.state == "ready"
    assert waits._advance_wait(confirmed, now=NOW + timedelta(hours=24) + timedelta(days=7)) is True
    assert (confirmed.state, confirmed.end_reason) == ("lapsed", "ready_expired")


def test_running_recovery_ready_at_respects_mode_and_states(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = Mock(spec=Session)
    uid = uuid7()
    ready_at = NOW + timedelta(hours=24)
    monkeypatch.setattr(
        waits, "get_settings", lambda: SimpleNamespace(deployment_mode="on_premise")
    )
    assert waits.running_recovery_ready_at(db, uid, now=NOW) is None
    db.scalar.assert_not_called()

    monkeypatch.setattr(waits, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud"))
    db.scalar.return_value = IdentityRecoveryWait(user_id=uid, state="sent", requested_at=NOW)
    assert waits.running_recovery_ready_at(db, uid, now=NOW) is None

    db.scalar.return_value = IdentityRecoveryWait(
        user_id=uid, state="waiting", requested_at=NOW, confirmed_at=NOW, ready_at=ready_at
    )
    assert waits.running_recovery_ready_at(db, uid, now=NOW) == ready_at
    assert waits.running_recovery_ready_at(db, uid, now=ready_at + timedelta(days=7)) is None


def test_remove_all_devices_handles_empty_overflow_remaining_and_provider_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = _user()
    db = Mock(spec=Session)
    forgotten: list[object] = []
    recorded: list[object] = []
    monkeypatch.setattr(devices, "forget_provider_user", forgotten.append)
    monkeypatch.setattr(devices, "record_observation", lambda *_a: recorded.append(_a))

    no_provider = _user()
    no_provider.supabase_user_id = None
    with pytest.raises(devices.DeviceRemovalError) as missing:
        devices.remove_all_devices(db, no_provider, Mock())
    assert missing.value.attempted is False

    client = Mock(spec=SupabaseAuthClient)
    client.admin_list_factors.return_value = [uuid7() for _ in range(33)]
    with pytest.raises(devices.DeviceRemovalError) as overflow:
        devices.remove_all_devices(db, user, client)
    assert overflow.value.attempted is False

    client.admin_list_factors.return_value = []
    assert devices.remove_all_devices(db, user, client, allow_empty=False) == 0
    assert recorded == []
    assert devices.remove_all_devices(db, user, client, allow_empty=True) == 0
    assert len(recorded) == 1

    f1, f2 = uuid7(), uuid7()
    client.admin_list_factors.side_effect = [[f1, f2], [f2]]
    with pytest.raises(devices.DeviceRemovalError) as leftover:
        devices.remove_all_devices(db, user, client)
    assert leftover.value.attempted is True
    assert user.supabase_user_id in forgotten

    client.admin_list_factors.side_effect = [[f1], []]
    client.admin_delete_factor.side_effect = SupabaseAuthUnavailable("down")
    with pytest.raises(devices.DeviceRemovalError) as failed_delete:
        devices.remove_all_devices(db, user, client)
    assert failed_delete.value.attempted is True

    client.admin_list_factors.side_effect = SupabaseAuthUnavailable("down")
    client.admin_delete_factor.side_effect = None
    with pytest.raises(devices.DeviceRemovalError) as failed_list:
        devices.remove_all_devices(db, user, client)
    assert failed_list.value.attempted is False


def test_verify_password_only_checks_binding_and_always_signs_out() -> None:
    user = _user()
    client = Mock(spec=SupabaseAuthClient)
    provider_id, email = user.supabase_user_id, user.email
    assert provider_id is not None

    client.password_grant.side_effect = InvalidProviderCredentials("bad")
    assert devices.verify_password_only(client, provider_id, email, "pw") is None

    client.password_grant.side_effect = None
    client.password_grant.return_value = ProviderTokens("tmp-a", "tmp-r", uuid7(), 600)
    assert devices.verify_password_only(client, provider_id, email, "pw") is None
    client.sign_out.assert_called_once_with("tmp-a", scope="local")

    client.sign_out.reset_mock()
    client.password_grant.return_value = ProviderTokens(
        "tmp-a", "tmp-r", user.supabase_user_id, 600
    )
    client.get_user.side_effect = InvalidProviderCredentials("gone")
    assert devices.verify_password_only(client, provider_id, email, "pw") is None
    client.sign_out.assert_called_once_with("tmp-a", scope="local")

    client.sign_out.reset_mock()
    client.get_user.side_effect = None
    client.get_user.return_value = ProviderUser(user.supabase_user_id, None, "other@example.test")
    assert devices.verify_password_only(client, provider_id, email, "pw") is None
    client.sign_out.assert_called_once_with("tmp-a", scope="local")


def test_regenerate_and_use_recovery_code_refusals(monkeypatch: pytest.MonkeyPatch) -> None:
    user = _user()
    db = Mock(spec=Session)
    client = Mock(spec=SupabaseAuthClient)
    monkeypatch.setattr(codes, "utc_now", lambda: NOW)
    monkeypatch.setattr(codes, "load_platform_policy", lambda _db: _policy())
    monkeypatch.setattr(codes, "check_login_budget", lambda *_a, **_k: ("fp", None))
    monkeypatch.setattr(codes, "check_dual_budgets", lambda *_a, **_k: None)
    monkeypatch.setattr(codes, "record_login_failure", Mock())
    monkeypatch.setattr(codes, "record_dual_failure", Mock())
    monkeypatch.setattr(codes, "record_unknown_observation_after_rollback", Mock())
    monkeypatch.setattr(codes, "clear_login_budget", Mock())
    monkeypatch.setattr(codes, "clear_mfa_account_budget", Mock())

    with pytest.raises(MFARequired):
        codes.regenerate_recovery_codes(db, user.id, uuid7(), "aal1", "pw", client, source=None)

    db.get.return_value = None
    with pytest.raises(InvalidCredentials):
        codes.regenerate_recovery_codes(db, user.id, uuid7(), "aal2", "pw", client, source=None)
    with pytest.raises(InvalidCredentials):
        codes.use_recovery_code(db, user.id, uuid7(), "pw", "23456-789AB", client, source=None)

    db.get.return_value = user
    monkeypatch.setattr(codes, "verify_password_only", lambda *_a: None)
    with pytest.raises(devices.PasswordIncorrect):
        codes.regenerate_recovery_codes(db, user.id, uuid7(), "aal2", "pw", client, source=None)
    with pytest.raises(devices.RecoveryNotAccepted):
        codes.use_recovery_code(db, user.id, uuid7(), "pw", "23456-789AB", client, source=None)

    no_factor = ProviderUser(user.supabase_user_id, None, user.email, factors=())
    monkeypatch.setattr(codes, "verify_password_only", lambda *_a: no_factor)
    monkeypatch.setattr(codes, "lock_active_user_and_session", lambda *_a, **_k: (user, Mock()))
    with pytest.raises(devices.NoVerifiedDevice):
        codes.regenerate_recovery_codes(db, user.id, uuid7(), "aal2", "pw", client, source=None)
    with pytest.raises(devices.RecoveryNotAccepted):
        codes.use_recovery_code(db, user.id, uuid7(), "pw", "23456-789AB", client, source=None)

    with_factor = ProviderUser(
        user.supabase_user_id,
        None,
        user.email,
        factors=(ProviderFactor(uuid7(), "totp", "verified"),),
    )
    monkeypatch.setattr(codes, "verify_password_only", lambda *_a: with_factor)
    changed_user = _user(
        user_id=user.id, provider_id=user.supabase_user_id, email="new@example.test"
    )
    monkeypatch.setattr(
        codes, "lock_active_user_and_session", lambda *_a, **_k: (changed_user, Mock())
    )
    with pytest.raises(InvalidCredentials):
        codes.regenerate_recovery_codes(db, user.id, uuid7(), "aal2", "pw", client, source=None)
    with pytest.raises(InvalidCredentials):
        codes.use_recovery_code(db, user.id, uuid7(), "pw", "23456-789AB", client, source=None)

    monkeypatch.setattr(codes, "lock_active_user_and_session", lambda *_a, **_k: (user, Mock()))
    monkeypatch.setattr(
        codes,
        "find_unused_code",
        lambda *_a, **_k: IdentityRecoveryCode(user_id=user.id, code_hash="b" * 64, created_at=NOW),
    )
    monkeypatch.setattr(
        codes,
        "remove_all_devices",
        Mock(side_effect=devices.DeviceRemovalError("down", attempted=True)),
    )
    with pytest.raises(devices.DeviceRemovalError):
        codes.use_recovery_code(db, user.id, uuid7(), "pw", "23456-789AB", client, source=None)
    codes.record_unknown_observation_after_rollback.assert_called_once()

    monkeypatch.setattr(codes, "remove_all_devices", Mock(return_value=0))
    with pytest.raises(devices.RecoveryNotAccepted):
        codes.use_recovery_code(db, user.id, uuid7(), "pw", "23456-789AB", client, source=None)


def test_request_and_confirm_wait_failure_and_signal_branches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = _user()
    db = Mock(spec=Session)
    client = Mock(spec=SupabaseAuthClient)
    recorded_signals: list[str] = []
    monkeypatch.setattr(waits, "utc_now", lambda: NOW)
    monkeypatch.setattr(waits, "load_platform_policy", lambda _db: _policy())
    monkeypatch.setattr(waits, "check_dual_budgets", lambda *_a, **_k: None)
    monkeypatch.setattr(waits, "record_dual_failure", Mock())
    monkeypatch.setattr(waits.signals, "record_signal", recorded_signals.append)
    monkeypatch.setattr(waits, "refused_as_member", lambda *_a: True)

    with pytest.raises(devices.RecoveryCommandOnly):
        waits.request_wait(db, user.id, uuid7(), "pw", client, source=None)

    monkeypatch.setattr(waits, "refused_as_member", lambda *_a: False)
    monkeypatch.setattr(waits.email_setup, "email_configured", lambda: False)
    with pytest.raises(email_setup.EmailNotConfigured):
        waits.request_wait(db, user.id, uuid7(), "pw", client, source=None)

    monkeypatch.setattr(waits.email_setup, "email_configured", lambda: True)
    db.get.side_effect = lambda model, *_a, **_k: user if model is User else None
    monkeypatch.setattr(waits.rate_limits, "lock_bucket", lambda *_a, **_k: None)
    with_factor = ProviderUser(
        user.supabase_user_id,
        None,
        user.email,
        factors=(ProviderFactor(uuid7(), "totp", "verified"),),
    )
    monkeypatch.setattr(waits, "verify_password_only", lambda *_a: with_factor)
    monkeypatch.setattr(waits, "lock_active_user_and_session", lambda *_a, **_k: (user, Mock()))
    db.scalar.return_value = None
    monkeypatch.setattr(waits.rate_limits, "consume_budgets", lambda *_a, **_k: None)
    client.request_device_confirmation.side_effect = SupabaseAuthUnavailable("err", kind="http_429")
    with pytest.raises(SupabaseAuthUnavailable):
        waits.request_wait(db, user.id, uuid7(), "pw", client, source=None)
    assert recorded_signals == []

    client.request_device_confirmation.side_effect = SupabaseAuthUnavailable("err", kind="http_502")
    with pytest.raises(SupabaseAuthUnavailable):
        waits.request_wait(db, user.id, uuid7(), "pw", client, source=None)
    assert recorded_signals == ["email_failed"]

    # Confirm rate limited stops before calling the provider.
    monkeypatch.setattr(waits.rate_limits, "consume_budgets", lambda *_a, **_k: 120)
    with pytest.raises(IdentityRateLimited) as limited:
        waits.confirm_wait(db, "a" * 56, client, source="198.51.100.1", enforce_rate_limit=True)
    assert limited.value.retry_after == 120
    client.verify_email_action.assert_not_called()

    # Provider refuses magiclink -> DeviceLinkInvalid without touching DB wait rows.
    monkeypatch.setattr(waits.rate_limits, "consume_budgets", lambda *_a, **_k: None)
    client.verify_email_action.side_effect = InvalidProviderCredentials("bad")
    with pytest.raises(devices.DeviceLinkInvalid):
        waits.confirm_wait(db, "a" * 56, client, source="198.51.100.1", enforce_rate_limit=True)

    # Complete ready wait skips server admin and swallows DeviceRemovalError.
    monkeypatch.setattr(waits, "refused_as_member", lambda *_a: True)
    assert waits.complete_ready_wait(db, user, with_factor, client, now=NOW) is with_factor
    monkeypatch.setattr(waits, "refused_as_member", lambda *_a: False)
    db.scalar.return_value = IdentityRecoveryWait(
        user_id=user.id,
        state="ready",
        requested_at=NOW - timedelta(hours=25),
        confirmed_at=NOW - timedelta(hours=25),
        ready_at=NOW - timedelta(hours=1),
    )
    monkeypatch.setattr(
        waits,
        "remove_all_devices",
        Mock(side_effect=devices.DeviceRemovalError("down", attempted=True)),
    )
    assert waits.complete_ready_wait(db, user, with_factor, client, now=NOW) is with_factor


def test_supabase_auth_device_confirmation_and_magiclink() -> None:
    calls: list[tuple[str, str, bytes]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.method, request.url.path, request.content))
        if request.url.path == "/auth/v1/otp":
            assert request.read() == b'{"email":"ana@example.test","create_user":false}'
            return httpx.Response(200, json={})
        if request.url.path == "/auth/v1/verify":
            return httpx.Response(
                200,
                json={
                    "access_token": "tok",
                    "refresh_token": "ref",
                    "expires_in": 600,
                    "user": {"id": str(uuid7())},
                },
            )
        return httpx.Response(503)

    settings = SimpleNamespace(
        supabase_url="https://auth.example.test",
        supabase_auth_issuer="https://auth.example.test/auth/v1",
        supabase_auth_audience="authenticated",
        supabase_publishable_key=SecretStr("pub"),
        supabase_secret_key=SecretStr("sec"),
        supabase_timeout_seconds=5,
    )
    client = SupabaseAuthClient(settings, transport=httpx.MockTransport(handler))
    client.request_device_confirmation("ana@example.test")
    tokens = client.verify_email_action("a" * 56, "magiclink")
    assert tokens.access_token == "tok"
    with pytest.raises(ValueError, match="Unsupported email action"):
        client.verify_email_action("a" * 56, "signup")

    failing = SupabaseAuthClient(
        settings, transport=httpx.MockTransport(lambda _r: httpx.Response(502))
    )
    with pytest.raises(SupabaseAuthUnavailable) as err:
        failing.request_device_confirmation("ana@example.test")
    assert err.value.kind == "http_502"


def test_schemas_and_redacted_route_never_echo_secrets() -> None:
    for payload in ({"password": 123}, {"extra": 1}):
        with pytest.raises(ValidationError):
            PasswordOnlyRequest.model_validate(payload)
    for payload in ({"password": "pw", "code": 123}, {"password": "pw", "code": ""}):
        with pytest.raises(ValidationError):
            UseRecoveryCodeRequest.model_validate(payload)
    for payload in ({"token_hash": "short"}, {"token_hash": "Z" * 56}, {"token_hash": 123}):
        with pytest.raises(ValidationError):
            LostDeviceConfirmRequest.model_validate(payload)

    app = FastAPI()
    app.include_router(router.router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: Mock(spec=Session)
    settings = get_settings()
    old_mode = settings.deployment_mode
    settings.deployment_mode = "cloud"
    try:
        with TestClient(app) as client:
            response = client.post(
                "/api/auth/mfa/lost-device/confirm",
                json={"token_hash": "secret-token-value"},
            )
            assert response.status_code == 422
            assert response.headers["cache-control"] == "no-store"
            assert "secret-token-value" not in response.text
    finally:
        settings.deployment_mode = old_mode


def test_device_route_error_mapping() -> None:
    cases = [
        (IdentityRateLimited("slow", retry_after=45), 429, "too_many_attempts"),
        (MFARequired("mfa"), 403, "mfa_required"),
        (devices.PasswordIncorrect("pw"), 403, "password_incorrect"),
        (devices.RecoveryNotAccepted("no"), 400, "recovery_not_accepted"),
        (devices.NoVerifiedDevice("no"), 409, "no_device"),
        (devices.RecoveryCommandOnly("ssh"), 409, "recovery_command_only"),
        (devices.DeviceLinkInvalid("bad"), 400, "device_link_invalid"),
        (email_setup.EmailNotConfigured("no smtp"), 503, email_setup.CODE),
        (InvalidCredentials("no"), 401, "invalid_credentials"),
        (SupabaseAuthUnavailable("down"), 503, "recovery_unavailable"),
    ]
    for error, status_code, code in cases:
        mapped = router._map_error(error)
        assert mapped.status_code == status_code
        assert mapped.detail["code"] == code
        assert mapped.headers["Cache-Control"] == "no-store"
        if status_code == 429:
            assert mapped.headers["Retry-After"] == "45"


def test_device_template_middleware_static_site_compose_and_migration() -> None:
    assert "/auth/device" in CLOUD_ONLY_PAGES
    template = (REPO_ROOT / "infra" / "supabase" / "templates" / "device.html").read_text()
    assert "{{ .SiteURL }}/auth/device#token_hash={{ .TokenHash }}&amp;type=magiclink" in template
    assert "24 hours" in template
    assert "If this was not you, change your password now." in template

    compose = (REPO_ROOT / "infra" / "supabase" / "compose.yaml").read_text()
    assert (
        'GOTRUE_MAILER_SUBJECTS_MAGIC_LINK: Confirm that you lost your sign-in device' in compose
    )
    assert "GOTRUE_MAILER_TEMPLATES_MAGIC_LINK:" in compose
    assert "/device.html" in compose
    assert "GOTRUE_MAILER_URLPATHS_MAGIC_LINK: /auth/v1/verify" in compose

    app = FastAPI()
    install_request_middleware(app, get_settings(), relaxed_development=True)

    @app.get("/auth/device")
    def device_page() -> str:
        return "ok"

    with TestClient(app) as client:
        page = client.get("/auth/device")
        assert page.headers["cache-control"] == "no-store"
        assert page.headers["referrer-policy"] == "no-referrer"

    versions = REPO_ROOT / "backend" / "migrations" / "versions"
    [migration_path] = sorted(versions.glob("*_device_recovery_and_notice_kinds.py"))
    spec = importlib.util.spec_from_file_location("migration_device_recovery", migration_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.down_revision == "e2b6c9a4d7f1"
    constraints = {
        constraint.name: str(constraint.sqltext)
        for constraint in InAppNotification.__table__.constraints
        if constraint.name == "ck_in_app_notifications_reference"
    }
    assert constraints["ck_in_app_notifications_reference"] == module._NEW_REFERENCE_CHECK
