"""Real-provider acceptance for session refresh after expiry and for refresh-token replay."""

import json
import os
import re
import subprocess
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from threading import Barrier, Event
from time import monotonic, time
from uuid import UUID

import httpx
import jwt
import pytest
from cryptography.fernet import Fernet, InvalidToken
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.config.settings import Settings
from app.core.integrations.supabase_auth import (
    InvalidProviderCredentials,
    InvalidProviderToken,
    SupabaseAuthUnavailable,
    get_supabase_auth_client,
)
from app.main import create_app
from app.systems.access.identity.models import IdentitySession
from app.systems.access.users.models import User

pytest_plugins = ("tests.auth.provider_account_support",)
pytestmark = pytest.mark.integration

_EXPECTED_REUSE_INTERVAL_SECONDS = 10
_REUSE_WAIT_MARGIN_SECONDS = 0.25
_REUSE_WAIT_DEADLINE_MARGIN_SECONDS = 2
_MAX_PROVIDER_JWT_WAIT_SECONDS = 60


def _cookie_has_flag(headers: list[str], name: str, flag: str) -> bool:
    for header in headers:
        cookie_name, separator, attributes = header.partition(";")
        if separator and cookie_name.startswith(f"{name}="):
            if flag.casefold() in {item.strip().casefold() for item in attributes.split(";")}:
                return True
    return False


def _cookie_was_set(headers: list[str], name: str) -> bool:
    return any(header.partition(";")[0].startswith(f"{name}=") for header in headers)


def _token_fingerprint(value: str | bytes) -> str:
    encoded = value.encode("utf-8") if isinstance(value, str) else value
    return sha256(encoded).hexdigest()


def _provider_jwt_expiry(access_token: str) -> int:
    """Read only exp for bounded waiting; authentication still verifies signatures."""
    try:
        claims = jwt.decode(
            access_token,
            options={"verify_signature": False, "verify_exp": False, "verify_aud": False},
        )
        expiry = claims.get("exp")
    except jwt.PyJWTError:
        pytest.fail("Provider access JWT did not expose a readable expiry claim", pytrace=False)
    if type(expiry) is not int:
        pytest.fail("Provider access JWT expiry claim was not an integer", pytrace=False)
    return expiry


def _wait_for_provider_expiry(expiry: float) -> None:
    remaining = expiry - time()
    if remaining <= 0:
        return
    if remaining > _MAX_PROVIDER_JWT_WAIT_SECONDS:
        pytest.fail(
            f"Disposable Supabase Auth JWT lifetime exceeds {_MAX_PROVIDER_JWT_WAIT_SECONDS} "
            "seconds; start the acceptance stack with JWT_EXPIRY=45",
            pytrace=False,
        )

    deadline = monotonic() + _MAX_PROVIDER_JWT_WAIT_SECONDS
    wake = Event()
    while True:
        remaining = expiry - time()
        if remaining < 0:
            return
        budget = deadline - monotonic()
        if budget <= 0:
            pytest.fail(
                "Provider access JWT did not expire within "
                f"{_MAX_PROVIDER_JWT_WAIT_SECONDS} seconds",
                pytrace=False,
            )
        wake.wait(min(remaining + 0.01, budget))


def _owned_session_state(owner: Engine, local_user_id: UUID, settings: Settings):
    with Session(owner) as db:
        sessions = db.scalars(
            select(IdentitySession).where(IdentitySession.user_id == local_user_id)
        ).all()
        if len(sessions) != 1:
            pytest.fail("Expected exactly one owned application identity session", pytrace=False)
        session = sessions[0]
        encrypted_refresh = session.provider_refresh_token_encrypted
        if not encrypted_refresh:
            pytest.fail("Owned identity session did not retain its encrypted provider credential")
        secret = settings.supabase_session_encryption_key.get_secret_value()
        try:
            provider_refresh = Fernet(secret.encode("ascii")).decrypt(
                encrypted_refresh.encode("ascii")
            )
        except InvalidToken:
            pytest.fail("Owned identity session provider credential could not be decrypted")
        return (
            session.id,
            session.provider_user_id,
            session.provider_session_id,
            session.refreshed_at,
            session.revoked_at,
            _token_fingerprint(provider_refresh),
        )


def _refresh_after_barrier(client: TestClient, barrier: Barrier, csrf: str):
    barrier.wait(timeout=15)
    return client.post("/api/auth/refresh", headers={"X-CSRF-Token": csrf})


def _auth_replay_settings() -> tuple[int, bool, int, bool]:
    """Read only the relevant non-secret settings from this runner-owned Auth container."""
    try:
        manifest_path = Path(os.environ["SLATEOPS_TEST_DATABASE_MANIFEST"])
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        auth_id = manifest["ownership"]["service_ids"]["auth"]
    except (OSError, KeyError, TypeError, ValueError):
        pytest.fail("Owned Supabase Auth runtime manifest is unavailable", pytrace=False)
    if not isinstance(auth_id, str) or re.fullmatch(r"[a-f0-9]{12,64}", auth_id) is None:
        pytest.fail("Owned Supabase Auth container identity is invalid", pytrace=False)

    try:
        inspected = subprocess.run(
            ["docker", "inspect", auth_id, "--format", "{{json .Config.Env}}"],
            check=False,
            capture_output=True,
            text=True,
            timeout=15,
        )
    except (OSError, subprocess.TimeoutExpired):
        pytest.fail("Owned Supabase Auth configuration could not be inspected", pytrace=False)
    if inspected.returncode != 0:
        pytest.fail("Owned Supabase Auth configuration could not be inspected", pytrace=False)
    try:
        entries = json.loads(inspected.stdout)
        variables = dict(entry.split("=", 1) for entry in entries if "=" in entry)
        reuse_interval = int(variables["GOTRUE_SECURITY_REFRESH_TOKEN_REUSE_INTERVAL"])
        rotation_enabled = variables["GOTRUE_SECURITY_REFRESH_TOKEN_ROTATION_ENABLED"].lower()
        algorithm_version = int(variables["GOTRUE_SECURITY_REFRESH_TOKEN_ALGORITHM_VERSION"])
        allow_reuse = variables["GOTRUE_SECURITY_REFRESH_TOKEN_ALLOW_REUSE"].lower()
    except (KeyError, TypeError, ValueError):
        pytest.fail(
            "Owned Supabase Auth must expose explicit refresh rotation settings", pytrace=False
        )
    if rotation_enabled not in {"true", "false"} or allow_reuse not in {"true", "false"}:
        pytest.fail("Owned Supabase Auth rotation setting is invalid", pytrace=False)
    return reuse_interval, rotation_enabled == "true", algorithm_version, allow_reuse == "true"


def _owned_session_and_provider_refresh(
    owner: Engine, local_user_id: UUID, settings
) -> tuple[UUID, UUID, UUID, str]:
    with Session(owner) as db:
        sessions = db.scalars(
            select(IdentitySession).where(IdentitySession.user_id == local_user_id)
        ).all()
        if len(sessions) != 1:
            pytest.fail("Expected exactly one fixture-owned identity session", pytrace=False)
        session = sessions[0]
        encrypted_refresh = session.provider_refresh_token_encrypted
        if not encrypted_refresh:
            pytest.fail("Fixture-owned identity session has no encrypted provider credential")
        encryption_key = settings.supabase_session_encryption_key.get_secret_value()
        try:
            refresh_token = Fernet(encryption_key.encode("ascii")).decrypt(
                encrypted_refresh.encode("ascii")
            )
        except InvalidToken:
            pytest.fail("Fixture-owned provider credential could not be decrypted", pytrace=False)
        if session.provider_user_id is None or session.provider_session_id is None:
            pytest.fail("Fixture-owned identity session has no provider binding", pytrace=False)
        return (
            session.id,
            session.provider_user_id,
            session.provider_session_id,
            refresh_token.decode("utf-8"),
        )


def _wait_past_reuse_interval(first_rotation_completed: float, interval: int) -> None:
    target = first_rotation_completed + interval + _REUSE_WAIT_MARGIN_SECONDS
    deadline = first_rotation_completed + interval + _REUSE_WAIT_DEADLINE_MARGIN_SECONDS
    wake = Event()
    while True:
        remaining = target - monotonic()
        if remaining <= 0:
            return
        budget = deadline - monotonic()
        if budget <= 0:
            pytest.fail(
                "Refresh replay grace period did not elapse within its bound", pytrace=False
            )
        wake.wait(min(remaining, budget))


def _admitted_jwt_expiry(auth, access_token: str) -> float:
    try:
        claims = auth.verify_access_token(access_token)
    except (InvalidProviderToken, SupabaseAuthUnavailable):
        pytest.fail(
            "Original provider JWT expired or failed cryptographic validation", pytrace=False
        )
    remaining = (claims.expires_at - datetime.now(UTC)).total_seconds()
    assert remaining > 0, "Original provider JWT must still be within its signed lifetime"
    assert remaining <= _MAX_PROVIDER_JWT_WAIT_SECONDS, (
        "Disposable Auth JWT lifetime exceeds the bounded replay acceptance window"
    )
    return claims.expires_at.timestamp()


def _provider_refresh_is_rejected(auth, refresh_token: str) -> bool:
    try:
        auth.refresh(refresh_token)
    except InvalidProviderCredentials:
        return True
    return False


def _concurrent_refresh_journey(account) -> Iterator[float]:
    """An expired access token refreshes concurrently, and a revoked session stays revoked.
    Pauses for the expiry of its access token."""
    email, password, provider_id, local_id, owner = account
    settings = get_settings()
    app = create_app()
    login_client = TestClient(app, base_url=settings.public_origin)
    clients: list[TestClient] = [login_client]
    login_client.headers["Origin"] = settings.public_origin
    try:
        with Session(owner) as db:
            user = db.get(User, local_id)
            assert user is not None, "Owned local profile was not created"
            assert user.supabase_user_id is None, "Fixture profile must begin unbound"
            user.supabase_user_id = provider_id
            db.commit()

        login = login_client.post("/api/auth/login", json={"email": email, "password": password})
        assert login.status_code == 200, "Real Supabase email login must succeed"
        login_headers = login.headers.get_list("set-cookie")
        assert _cookie_has_flag(login_headers, "slateops_access", "httponly"), (
            "Browser access cookie must remain HttpOnly"
        )
        assert _cookie_has_flag(login_headers, "slateops_refresh", "httponly"), (
            "Browser refresh cookie must remain HttpOnly"
        )
        assert _cookie_was_set(login_headers, "slateops_csrf"), (
            "Browser login must set the separate CSRF cookie"
        )
        assert not _cookie_has_flag(login_headers, "slateops_csrf", "httponly"), (
            "Browser JavaScript must be able to read the CSRF cookie"
        )

        original_access = login_client.cookies.get("slateops_access")
        original_csrf = login_client.cookies.get("slateops_csrf")
        assert original_access is not None, "Provider login must set an access cookie"
        assert original_csrf is not None, "Provider login must set a CSRF cookie"
        original_csrf_fingerprint = _token_fingerprint(original_csrf)
        original_access_fingerprint = _token_fingerprint(original_access)
        yield _provider_jwt_expiry(original_access)

        expired_me = login_client.get(
            "/api/auth/me",
            headers={"Cookie": f"slateops_access={original_access}"},
        )
        assert expired_me.status_code == 401, (
            "The provider-issued access JWT must be rejected after its exp claim"
        )

        before = _owned_session_state(owner, local_id, settings)
        (
            session_id,
            before_provider_id,
            before_provider_session_id,
            before_refreshed_at,
            revoked_at,
            before_refresh_fingerprint,
        ) = before
        assert session_id is not None and before_provider_id == provider_id, (
            "Owned local session must remain bound to the fixture's provider user"
        )
        assert before_provider_session_id is not None, (
            "Owned local session must retain the provider session identity"
        )
        assert revoked_at is None, "Owned local session must still be active before refresh"

        seed_cookies = httpx.Cookies(login_client.cookies)
        refresh_clients = [
            TestClient(app, base_url=settings.public_origin, cookies=httpx.Cookies(seed_cookies))
            for _ in range(2)
        ]
        clients.extend(refresh_clients)
        for client in refresh_clients:
            client.headers["Origin"] = settings.public_origin

        missing_csrf = refresh_clients[0].post("/api/auth/refresh")
        assert missing_csrf.status_code == 401, (
            "Refresh must reject a browser request without its CSRF header"
        )

        barrier = Barrier(2)
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [
                pool.submit(_refresh_after_barrier, client, barrier, original_csrf)
                for client in refresh_clients
            ]
            refreshed = [future.result(timeout=45) for future in futures]

        assert all(response.status_code == 200 for response in refreshed), (
            "Both simultaneous real-provider refresh requests must succeed"
        )
        for response in refreshed:
            response_headers = response.headers.get_list("set-cookie")
            assert _cookie_has_flag(response_headers, "slateops_access", "httponly"), (
                "Refreshed access cookie must remain HttpOnly"
            )
            assert _cookie_has_flag(response_headers, "slateops_refresh", "httponly"), (
                "Refreshed application session cookie must remain HttpOnly"
            )
            assert _cookie_was_set(response_headers, "slateops_csrf"), (
                "Refreshed browser session must retain its CSRF cookie"
            )

        refreshed_accesses = [client.cookies.get("slateops_access") for client in refresh_clients]
        assert all(token is not None for token in refreshed_accesses), (
            "Each successful refresh must set a provider access cookie"
        )
        refreshed_access_fingerprints = [
            _token_fingerprint(token) for token in refreshed_accesses if token is not None
        ]
        assert all(
            fingerprint != original_access_fingerprint
            for fingerprint in refreshed_access_fingerprints
        ), "Expired access must be replaced with a newly issued provider JWT"
        for client in refresh_clients:
            csrf_after = client.cookies.get("slateops_csrf")
            assert csrf_after is not None, "Refreshed browser session lost its CSRF cookie"
            assert _token_fingerprint(csrf_after) == original_csrf_fingerprint, (
                "Refresh must preserve the session-bound CSRF value"
            )
            profile = client.get("/api/auth/me")
            assert profile.status_code == 200, (
                "A refreshed provider JWT must admit its explicitly bound local profile"
            )
            assert profile.json().get("id") == str(local_id), (
                "Provider refresh must resolve to the same local user"
            )

        after = _owned_session_state(owner, local_id, settings)
        (
            after_session_id,
            after_provider_id,
            after_provider_session_id,
            after_refreshed_at,
            after_revoked_at,
            after_refresh_fingerprint,
        ) = after
        assert after_session_id == session_id, "Refresh must keep the application session identity"
        assert after_provider_id == before_provider_id == provider_id, (
            "Refresh must preserve the provider user binding"
        )
        assert after_provider_session_id == before_provider_session_id, (
            "Refresh must preserve the provider session identity"
        )
        assert after_refreshed_at > before_refreshed_at, (
            "Successful provider rotation must update the persisted refresh time"
        )
        assert after_refresh_fingerprint != before_refresh_fingerprint, (
            "The encrypted provider refresh credential must rotate after expiry"
        )
        assert after_revoked_at is None, "Successful refresh must leave the session active"

        sessions = refresh_clients[0].get("/api/auth/sessions")
        assert sessions.status_code == 200, "Refreshed session must remain manageable"
        current = [item for item in sessions.json() if item["current"]]
        assert len(current) == 1, "Refresh requests must resolve to one current app session"
        revoked = refresh_clients[0].delete(
            f"/api/auth/sessions/{current[0]['id']}",
            headers={"X-CSRF-Token": original_csrf},
        )
        assert revoked.status_code == 204, "The refreshed application session must be revocable"
        assert refresh_clients[1].get("/api/auth/me").status_code == 401, (
            "A provider JWT from a revoked application session must be denied"
        )

        with Session(owner) as db:
            persisted = db.get(IdentitySession, session_id)
            assert persisted is not None and persisted.revoked_at is not None, (
                "Application revocation must persist for the rotated provider session"
            )
    finally:
        for client in clients:
            client.close()


def _replay_journey(account) -> Iterator[float]:
    """An old provider refresh credential revokes the Auth session, and the local handle
    cannot restore it. Pauses for the expiry of its access token."""
    email, password, provider_id, local_id, owner = account
    settings = get_settings()
    interval, rotation_enabled, algorithm_version, allow_reuse = _auth_replay_settings()
    assert rotation_enabled, "The owned Auth stack must enable refresh-token rotation"
    assert algorithm_version == 2, "The owned Auth stack must issue counter-based refresh tokens"
    assert not allow_reuse, "The owned Auth stack must reject refresh-token replay"
    assert interval == _EXPECTED_REUSE_INTERVAL_SECONDS, (
        "The owned Auth stack must use the documented 10-second refresh reuse interval"
    )

    app = create_app()
    browser = TestClient(app, base_url=settings.public_origin)
    browser.headers["Origin"] = settings.public_origin
    try:
        with Session(owner) as db:
            user = db.get(User, local_id)
            assert user is not None, "Fixture-owned local profile was not created"
            assert user.supabase_user_id is None, "Fixture profile must begin unbound"
            user.supabase_user_id = provider_id
            db.commit()

        login = browser.post("/api/auth/login", json={"email": email, "password": password})
        assert login.status_code == 200, "Real Supabase email login must succeed"
        original_access = browser.cookies.get("slateops_access")
        original_csrf = browser.cookies.get("slateops_csrf")
        assert original_access is not None, "Provider login must set its browser access cookie"
        assert original_csrf is not None, "Provider login must set the browser CSRF cookie"

        app_session_id, session_provider_id, provider_session_id, original_refresh = (
            _owned_session_and_provider_refresh(owner, local_id, settings)
        )
        assert session_provider_id == provider_id, (
            "Fixture identity session must bind to the provisioned provider user"
        )
        original_refresh_fingerprint = _token_fingerprint(original_refresh)
        assert len(original_refresh) > 12, "The provider must issue a counter-based refresh token"

        auth = get_supabase_auth_client()
        try:
            first = auth.refresh(original_refresh)
        except (InvalidProviderCredentials, SupabaseAuthUnavailable):
            pytest.fail("Real Supabase Auth did not rotate the fixture refresh credential")
        first_claims = auth.verify_access_token(first.access_token)
        assert first.user_id == provider_id and first_claims.user_id == provider_id, (
            "First provider refresh must preserve the fixture user identity"
        )
        assert first_claims.session_id == provider_session_id, (
            "First provider refresh must preserve the provider session identity"
        )
        first_refresh_fingerprint = _token_fingerprint(first.refresh_token)
        assert first_refresh_fingerprint != original_refresh_fingerprint, (
            "First real provider refresh must rotate its refresh credential"
        )

        try:
            second = auth.refresh(first.refresh_token)
        except (InvalidProviderCredentials, SupabaseAuthUnavailable):
            pytest.fail("Second real Supabase Auth rotation did not advance the provider chain")
        second_rotation_completed = monotonic()
        second_claims = auth.verify_access_token(second.access_token)
        assert second.user_id == provider_id and second_claims.user_id == provider_id, (
            "Second provider refresh must preserve the fixture user identity"
        )
        assert second_claims.session_id == provider_session_id, (
            "Second provider refresh must preserve the provider session identity"
        )
        second_refresh_fingerprint = _token_fingerprint(second.refresh_token)
        assert second_refresh_fingerprint != first_refresh_fingerprint, (
            "Second real provider refresh must advance to a new credential"
        )
        assert second_refresh_fingerprint != original_refresh_fingerprint, (
            "The original credential must be an ancestor of the newest provider token"
        )

        assert browser.get("/api/auth/me").status_code == 200, (
            "Original JWT must remain admitted before the provider detects replay"
        )
        _wait_past_reuse_interval(second_rotation_completed, interval)

        replay_rejected = _provider_refresh_is_rejected(auth, original_refresh)
        assert replay_rejected, (
            "Supabase Auth must reject the grandparent refresh credential after its reuse window"
        )
        newest_rejected = _provider_refresh_is_rejected(auth, second.refresh_token)
        assert newest_rejected, "Replay detection must invalidate the newest provider descendant"

        original_expiry = _admitted_jwt_expiry(auth, original_access)
        assert browser.get("/api/auth/me").status_code == 401, (
            "FastAPI must deny an unexpired JWT after Supabase removes its live session"
        )
        with Session(owner) as db:
            local_session = db.get(IdentitySession, app_session_id)
            assert local_session is not None and local_session.revoked_at is None, (
                "Provider replay detection must not depend on an application-side revocation"
            )
            assert local_session.provider_user_id == provider_id, (
                "Application session must retain its original provider binding"
            )

        yield original_expiry
        refresh = browser.post("/api/auth/refresh", headers={"X-CSRF-Token": original_csrf})
        assert refresh.status_code == 401, (
            "The opaque application refresh handle must not restore a revoked provider session"
        )
        assert browser.get("/api/auth/me").status_code == 401, (
            "Rejected local refresh must not restore browser access"
        )
        with Session(owner) as db:
            persisted = db.get(IdentitySession, app_session_id)
            assert persisted is not None and persisted.revoked_at is not None, (
                "Provider exchange failure must revoke the application session"
            )
    finally:
        browser.close()


def test_one_expiry_window_proves_concurrent_refresh_and_replay_revocation(
    provider_account, second_provider_account
):
    """Each journey has its own account, session and clients; they share only the wait for
    the 45-second provider token. The replay journey logs in last, because it must still
    find its token unexpired after the 10-second reuse interval."""
    with (
        closing(_concurrent_refresh_journey(provider_account)) as concurrent_refresh,
        closing(_replay_journey(second_provider_account)) as replay,
    ):
        _wait_for_provider_expiry(max(next(concurrent_refresh), next(replay)))
        for journey in (concurrent_refresh, replay):
            assert next(journey, None) is None, "A journey must run to its end"
