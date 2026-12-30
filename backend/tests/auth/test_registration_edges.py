"""Unit tests for edge paths in cloud registration, worker, and admin lookup."""

from __future__ import annotations

import threading
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.core.integrations import supabase_admin_accounts as admin_accounts
from app.core.integrations.supabase_auth import (
    ProviderTokens,
    ProviderUser,
    SupabaseAuthClient,
    SupabaseAuthUnavailable,
)
from app.systems.access.registration import completion, router, worker
from app.systems.access.registration.models import AccountRegistration, RegistrationCode
from app.systems.access.registration.schemas import (
    RegistrationCodeCreateRequest,
    ServerRegistrationUpdate,
)
from app.systems.access.registration.unfinished_accounts import AddressInUse, CompletionRunning
from app.systems.access.users import email_setup
from app.systems.access.users.coordination import InvitationError
from app.systems.access.users.models import User, UserStatus
from tests.auth.provider_jwt_support import provider_settings
from tests.config_support import settings_values


class _ConstraintError(Exception):
    def __init__(self, constraint_name: str) -> None:
        super().__init__(constraint_name)
        self.diag = SimpleNamespace(constraint_name=constraint_name)


def _cloud_settings() -> Settings:
    return Settings(**{**settings_values(), "DEPLOYMENT_MODE": "cloud"}, _env_file=None)


def _db_factory(sessions: list[Mock]) -> object:
    remaining = iter(sessions)

    def open_session() -> Mock:
        db = next(remaining)
        db.__enter__ = Mock(return_value=db)
        db.__exit__ = Mock(return_value=False)
        return db

    return open_session


def _reg_row(
    *,
    reg_id: UUID | None = None,
    email: str = "ada@example.test",
    name: str = "Ada Lovelace",
    op_id: UUID | None = None,
    provider_id: UUID | None = None,
    sent_at: datetime | None = None,
    code_id: UUID | None = None,
) -> AccountRegistration:
    now = datetime.now(UTC)
    return AccountRegistration(
        id=reg_id or uuid4(),
        email=email,
        name=name,
        provider_operation_id=op_id or uuid4(),
        supabase_user_id=provider_id,
        code_id=code_id,
        terms_version="2027-01",
        created_at=now - timedelta(minutes=5),
        next_attempt_at=now - timedelta(seconds=1),
        sent_at=sent_at,
        attempts=0,
    )


def _username_collision() -> IntegrityError:
    return IntegrityError("INSERT", {}, _ConstraintError("uq_users_username"))


def test_create_user_falls_back_to_random_suffix_when_candidates_taken() -> None:
    # Break: exhaustion of numbered username candidates fails or returns an existing name.
    reg = _reg_row(name="Ada Lovelace")
    db = Mock(spec=Session)
    db.scalar.return_value = uuid4()

    user = completion._create_user_with_free_username(
        db, reg=reg, provider_user_id=uuid4(), now=datetime.now(UTC)
    )

    assert user.username.startswith("ada-lovelace-")
    assert len(user.username) == len("ada-lovelace-") + 12
    assert len(user.username) <= 40
    db.add.assert_called_once_with(user)
    db.flush.assert_called_once()


def test_create_user_retries_on_username_integrity_error() -> None:
    # Break: a concurrent uq_users_username collision aborts registration instead of retrying.
    reg = _reg_row(name="Ada Lovelace")
    db = Mock(spec=Session)
    db.scalar.return_value = None
    db.begin_nested.return_value.__enter__ = Mock(return_value=None)
    db.begin_nested.return_value.__exit__ = Mock(return_value=False)
    db.flush.side_effect = [_username_collision(), None]

    user = completion._create_user_with_free_username(
        db, reg=reg, provider_user_id=uuid4(), now=datetime.now(UTC)
    )

    assert user.username == "ada-lovelace-2"
    assert db.flush.call_count == 2


def test_complete_registration_rereads_when_code_changes_before_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: changing code_id between read and lock aborts or increments the wrong code.
    now = datetime.now(UTC)
    reg_id, provider_id, op_id = uuid4(), uuid4(), uuid4()
    old_code_id, new_code_id = uuid7(), uuid7()
    reg = _reg_row(
        reg_id=reg_id, op_id=op_id, provider_id=provider_id, sent_at=now, code_id=new_code_id
    )
    code_row = RegistrationCode(id=new_code_id, used_count=0, max_uses=5)
    provider_user = ProviderUser(
        provider_id,
        None,
        reg.email,
        {"slateops_invitation_operation_id": str(op_id), "slateops_user_id": str(reg_id)},
    )
    client = Mock()
    client.update_password.return_value = provider_user
    monkeypatch.setattr(completion, "initialize_observation", Mock())
    monkeypatch.setattr(completion, "append_security_event", Mock())
    monkeypatch.setattr(completion, "utc_now", lambda: now)

    db = Mock(spec=Session)
    db.scalar.side_effect = [reg, None, old_code_id, None, reg, new_code_id, code_row, reg, None]
    user = User(id=reg_id, email=reg.email, username="ada-lovelace", status="active")
    monkeypatch.setattr(completion, "_create_user_with_free_username", lambda *_a, **_kw: user)
    tokens = ProviderTokens("tok", "ref", provider_id, 600)

    assert (
        completion.complete_registration(db, tokens, provider_user, "SecretPass123", client)
        is True
    )
    assert code_row.used_count == 1
    db.delete.assert_called_once_with(reg)
    db.commit.assert_called_once()


def test_complete_registration_refuses_disabled_account_and_wrong_marker(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: disabled account or mismatched provider marker finishes registration.
    now = datetime.now(UTC)
    reg_id, provider_id, op_id = uuid4(), uuid4(), uuid4()
    reg = _reg_row(reg_id=reg_id, op_id=op_id, provider_id=provider_id, sent_at=now)
    tokens = ProviderTokens("tok", "ref", provider_id, 600)
    monkeypatch.setattr(completion, "utc_now", lambda: now)

    pending = User(id=reg_id, email=reg.email, username="ada", status=UserStatus.PENDING.value)
    disabled = User(id=reg_id, email=reg.email, username="ada", status=UserStatus.DISABLED.value)
    good_marker = ProviderUser(
        provider_id,
        None,
        reg.email,
        {"slateops_invitation_operation_id": str(op_id), "slateops_user_id": str(reg_id)},
    )
    wrong_marker = ProviderUser(
        provider_id,
        None,
        reg.email,
        {"slateops_invitation_operation_id": str(op_id), "slateops_user_id": str(uuid4())},
    )

    # Disabled during completion (between pre-check and locked check).
    client = Mock()
    client.update_password.return_value = good_marker
    db_disabled = Mock(spec=Session)
    db_disabled.scalar.side_effect = [reg, pending, None, reg, disabled]
    with pytest.raises(InvitationError, match="Invitation token is invalid"):
        completion.complete_registration(db_disabled, tokens, good_marker, "SecretPass123", client)
    assert disabled.status == UserStatus.DISABLED.value
    db_disabled.commit.assert_not_called()

    # Wrong marker refused before calling update_password.
    client_unused = Mock()
    db_marker = Mock(spec=Session)
    db_marker.scalar.side_effect = [reg, None]
    with pytest.raises(InvitationError, match="Invitation token is invalid"):
        completion.complete_registration(
            db_marker, tokens, wrong_marker, "SecretPass123", client_unused
        )
    client_unused.update_password.assert_not_called()
    db_marker.commit.assert_not_called()


def test_worker_marks_active_address_done_without_sending(monkeypatch: pytest.MonkeyPatch) -> None:
    # Break: worker emails an address already owned by an active account.
    row = _reg_row()
    active = User(id=uuid4(), email=row.email, username="ada", status=UserStatus.ACTIVE.value)
    db = Mock(spec=Session)
    db.scalar.return_value = active
    stop_db = Mock(spec=Session)
    monkeypatch.setattr(worker, "_next_registration", Mock(side_effect=[row, None]))
    clear, create, send = Mock(), Mock(), Mock()
    monkeypatch.setattr(worker, "clear_unfinished_accounts", clear)
    monkeypatch.setattr(worker, "create_registration_user", create)
    monkeypatch.setattr(worker, "send_invitation_email", send)

    handled = worker.process_account_registrations(
        _db_factory([db, stop_db]), Mock(), lambda: False
    )

    assert handled == 1
    assert row.sent_at is not None
    db.commit.assert_called_once()
    clear.assert_not_called()
    create.assert_not_called()
    send.assert_not_called()


def test_worker_deletes_orphan_and_logs_cleanup_failure_without_stopping(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: failed orphan deletion stops the round or skips attention logging.
    row_a = _reg_row(email="a@example.test")
    row_b = _reg_row(email="b@example.test")
    created_a = ProviderUser(uuid4(), None, row_a.email, {})
    created_b = ProviderUser(uuid4(), None, row_b.email, {})
    db_a, db_b, db_end = Mock(spec=Session), Mock(spec=Session), Mock(spec=Session)
    db_a.scalar.return_value = None
    db_b.scalar.return_value = None
    events: list[dict[str, object]] = []
    monkeypatch.setattr(worker, "_next_registration", Mock(side_effect=[row_a, row_b, None]))
    monkeypatch.setattr(worker, "clear_unfinished_accounts", Mock())
    monkeypatch.setattr(
        worker, "create_registration_user", Mock(side_effect=[created_a, created_b])
    )
    monkeypatch.setattr(worker, "send_invitation_email", Mock())
    monkeypatch.setattr(worker, "_finish_sending", Mock(side_effect=[False, True]))
    monkeypatch.setattr(worker, "log_event", lambda name, **kw: events.append({"e": name, **kw}))
    provider = Mock()
    provider.admin_delete_user.side_effect = SupabaseAuthUnavailable("down", kind="http_503")

    handled = worker.process_account_registrations(
        _db_factory([db_a, db_b, db_end]), provider, lambda: False
    )

    assert handled == 1
    provider.admin_delete_user.assert_called_once_with(created_a.id)
    assert events == [
        {
            "e": "operational_attention",
            "reason_code": "registration_orphan_cleanup_failed",
            "upstream": "supabase-auth",
        }
    ]


def test_cleanup_expired_handles_provider_error_running_and_address_in_use(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: cleanup deletes rows on failure/running completion or aborts on AddressInUse.
    row_err = _reg_row(email="err@example.test")
    row_run = _reg_row(email="run@example.test")
    row_used = _reg_row(email="used@example.test")
    monkeypatch.setattr(
        worker, "_next_registration", Mock(side_effect=[row_err, row_run, row_used, None])
    )
    monkeypatch.setattr(
        worker,
        "clear_unfinished_accounts",
        Mock(
            side_effect=[
                SupabaseAuthUnavailable("down", kind="http_503"),
                CompletionRunning(),
                AddressInUse(),
            ]
        ),
    )
    events: list[dict[str, object]] = []
    monkeypatch.setattr(worker, "log_event", lambda name, **kw: events.append({"e": name, **kw}))
    read_err, read_run, read_used, del_used, read_end = (Mock(spec=Session) for _ in range(5))
    del_used.scalar.return_value = row_used

    removed = worker.cleanup_expired_registrations(
        _db_factory([read_err, read_run, read_used, del_used, read_end]), Mock(), lambda: False
    )

    assert removed == 1
    del_used.delete.assert_called_once_with(row_used)
    del_used.commit.assert_called_once()
    assert events == [
        {
            "e": "operational_attention",
            "reason_code": "registration_cleanup_failed",
            "upstream": "supabase-auth",
        }
    ]


def test_account_emails_worker_thread_starts_once_survives_error_and_checks_identity(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: duplicate start, round error kills thread, or round runs before identity check.
    entered_second, first_failed = threading.Event(), threading.Event()
    calls: list[str] = []
    events: list[dict[str, object]] = []

    def flaky_round() -> int:
        calls.append("round")
        if len(calls) == 1:
            first_failed.set()
            raise RuntimeError("round boom")
        entered_second.set()
        return 0

    instance = worker.AccountEmailsWorker(_cloud_settings())
    monkeypatch.setattr(instance, "run_once", flaky_round)
    monkeypatch.setattr(worker, "_POLL_SECONDS", 60)
    monkeypatch.setattr(worker.signals, "beat", lambda _k: None)
    monkeypatch.setattr(worker, "log_event", lambda name, **kw: events.append({"e": name, **kw}))
    try:
        instance.start()
        first_thread = instance._thread
        instance.start()
        assert instance._thread is first_thread and instance.running is True
        assert first_failed.wait(timeout=2)
        worker.wake_account_emails()
        assert entered_second.wait(timeout=2)
    finally:
        assert instance.stop() is True
    assert instance.running is False
    assert len(calls) >= 2
    assert events[0] == {
        "e": "operational_attention",
        "reason_code": "account_emails_poll_failed",
        "upstream": "supabase-auth",
    }

    order: list[str] = []
    check_instance = worker.AccountEmailsWorker(_cloud_settings())
    monkeypatch.setattr(worker, "environment_inputs", lambda _p: {})
    monkeypatch.setattr(
        worker, "assert_provider_instance", lambda *_a, **_kw: order.append("provider")
    )
    monkeypatch.setattr(worker, "instance_target_for_process", lambda *_a, **_kw: object())
    monkeypatch.setattr(
        check_instance, "_open_session", _db_factory([Mock(spec=Session), Mock(spec=Session)])
    )
    monkeypatch.setattr(
        worker, "assert_instance_target", lambda *_a, **_kw: order.append("target")
    )
    monkeypatch.setattr(worker, "get_supabase_auth_client", lambda: Mock())
    monkeypatch.setattr(worker, "run_round", lambda *_a: (order.append("round"), 0)[1])
    monkeypatch.setattr(worker, "only_sender", lambda _stop: nullcontext(lambda: True))
    check_instance.run_once()
    assert order == ["provider", "target", "round"]

    order.clear()
    monkeypatch.setattr(
        worker, "assert_instance_target", Mock(side_effect=RuntimeError("wrong db"))
    )
    with pytest.raises(RuntimeError, match="wrong db"):
        check_instance.run_once()
    assert "round" not in order


def test_public_registration_email_missing_db_error_and_schema_422(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: missing email returns wrong code, DB error leaks details, or bad inputs pass 422.
    settings = get_settings()
    monkeypatch.setattr(settings, "deployment_mode", "cloud")
    monkeypatch.setattr(router, "anonymous_rate_limits_enabled", lambda: False)
    monkeypatch.setattr(router, "require_allowed_source", Mock())
    monkeypatch.setattr(router, "wake_account_emails", Mock())
    app = FastAPI()
    app.include_router(router.router, prefix="/api")
    db = Mock(spec=Session)
    app.dependency_overrides[get_db] = lambda: db
    client = TestClient(app, base_url=settings.public_origin)
    headers = {"Origin": settings.public_origin}

    monkeypatch.setattr(email_setup, "email_configured", lambda: False)
    monkeypatch.setattr(
        "app.systems.access.registration.service.load_platform_policy",
        lambda _db: SimpleNamespace(
            registration_mode="open", registration_terms_url=None, registration_terms_version=None
        ),
    )
    monkeypatch.setattr(
        "app.systems.access.registration.service._record_denied", lambda *_a: None
    )
    missing = client.post(
        "/api/auth/registration",
        json={"email": "ada@example.test", "name": "Ada"},
        headers=headers,
    )
    assert missing.status_code == 503
    assert missing.json()["detail"]["code"] == "email_not_configured"
    assert missing.headers["cache-control"] == "no-store"

    monkeypatch.setattr(
        router,
        "request_registration",
        Mock(side_effect=OperationalError("SELECT secret", {}, RuntimeError("pg leak"))),
    )
    db_err = client.post(
        "/api/auth/registration",
        json={"email": "ada@example.test", "name": "Ada"},
        headers=headers,
    )
    assert db_err.status_code == 503
    assert db_err.json() == {
        "detail": {"code": "registration_unavailable", "message": "Registration is unavailable."}
    }
    assert "secret" not in db_err.text and "pg leak" not in db_err.text
    db.rollback.assert_called()

    for bad_body in (
        {"email": "not-an-email", "name": "Ada"},
        {"email": 123, "name": "Ada"},
        {"email": f"{'a' * 250}@x.test", "name": "Ada"},
        {"email": "ada@example.test", "name": 123},
        {"email": "ada@example.test", "name": "a" * 201},
        {"email": "ada@example.test", "name": "Ada", "code": 123},
        {"email": "ada@example.test", "name": "Ada", "code": "x" * 65},
        {"email": "ada@example.test", "name": "Ada", "terms_version": 123},
        {"email": "ada@example.test", "name": "Ada", "terms_version": "v" * 51},
    ):
        resp = client.post("/api/auth/registration", json=bad_body, headers=headers)
        assert resp.status_code == 422, bad_body

    with pytest.raises(ValidationError):
        ServerRegistrationUpdate(
            mode="code", terms_url="https://", terms_version="v1",
            revision=1, password="ValidPassword123",
        )
    with pytest.raises(ValidationError):
        ServerRegistrationUpdate(
            mode="code", support_email="bad", revision=1, password="ValidPassword123"
        )
    with pytest.raises(ValidationError):
        RegistrationCodeCreateRequest(
            note=123, ends_at=datetime(2027, 1, 10, tzinfo=UTC), max_uses=1
        )


@pytest.mark.parametrize(
    "payload",
    [
        {"users": "not-a-list"},
        {"users": ["not-a-dict"]},
        {"users": [{} for _ in range(201)]},
    ],
)
def test_admin_lookup_rejects_malformed_user_lists(payload: dict[str, object]) -> None:
    # Break: invalid provider user list payloads are accepted or raise raw TypeError/KeyError.
    transport = httpx.MockTransport(lambda _r: httpx.Response(200, json=payload))
    client = SupabaseAuthClient(provider_settings(), transport=transport)
    with pytest.raises(SupabaseAuthUnavailable, match="Invalid Supabase user list"):
        admin_accounts.find_first_administrator(client, "owner@example.test")
    with pytest.raises(SupabaseAuthUnavailable, match="Invalid Supabase user list"):
        admin_accounts.find_users_by_email(client, "owner@example.test")


def test_admin_lookup_raises_when_search_never_ends() -> None:
    # Break: full pages past the page limit silently report "not found".
    full_page = {
        "users": [
            {"id": str(uuid4()), "email": "other@example.test", "app_metadata": {}}
            for _ in range(200)
        ]
    }
    client = SupabaseAuthClient(
        provider_settings(),
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, json=full_page)),
    )
    with pytest.raises(SupabaseAuthUnavailable, match="Supabase user search is incomplete"):
        admin_accounts.find_first_administrator(client, "owner@example.test")
    with pytest.raises(SupabaseAuthUnavailable, match="Supabase user search is incomplete"):
        admin_accounts.find_users_by_email(client, "owner@example.test")
