"""PostgreSQL integration tests for public cloud registration (A-1 to A-8, A-10 to A-12)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from types import ModuleType
from uuid import UUID, uuid4

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
from jwt.algorithms import ECAlgorithm
from sqlalchemy import delete, func, select, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.database.session import AuditSession
from app.core.integrations.supabase_auth import SupabaseAuthClient, SupabaseAuthUnavailable
from app.main import create_app
from app.systems.access.identity import provider_actions, rate_limits
from app.systems.access.identity.models import (
    IdentityMfaObservation,
    IdentityRateLimitBucket,
    IdentitySession,
)
from app.systems.access.registration import codes, worker
from app.systems.access.registration.completion import end_waiting_registration
from app.systems.access.registration.models import AccountRegistration, RegistrationCode
from app.systems.access.users.models import Membership, User, UserStatus
from app.systems.manage.audit.models import AuditLog, SecurityEvent
from app.systems.manage.workspace.models import PlatformSettings, WorkspaceProfile
from app.systems.platform.scheduling.models import InAppNotification
from tests.auth.provider_jwt_support import signed_access
from tests.auth.session_policy_support import PolicyWorld
from tests.conftest import create_member, create_organization, guarded_create_engine
from tests.operations.migration_support import migrated_database, run_alembic
from tests.race_support import WAIT

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration

TERMS_URL = "https://example.test/terms"
TERMS_VERSION = "2027-01"
PASSWORD = "LongEnoughPassword123"


@dataclass
class FakeProviderUser:
    id: UUID
    email: str
    app_metadata: dict[str, object] = field(default_factory=dict)
    user_metadata: dict[str, object] = field(default_factory=dict)
    email_confirmed_at: str | None = None
    password: str | None = None
    invite_tokens: set[str] = field(default_factory=set)

    def as_json(self) -> dict[str, object]:
        return {
            "id": str(self.id),
            "email": self.email,
            "app_metadata": self.app_metadata,
            "user_metadata": self.user_metadata,
            "email_confirmed_at": self.email_confirmed_at,
            "factors": [],
        }


class FakeGoTrue:
    """In-memory HTTP transport matching the Supabase Auth endpoints we call."""

    def __init__(
        self,
        *,
        reusable_tokens: bool = False,
        signing_key: ec.EllipticCurvePrivateKey | None = None,
    ) -> None:
        self._lock = threading.Lock()
        self._signing_key = signing_key
        self.users: dict[UUID, FakeProviderUser] = {}
        self.tokens: dict[str, UUID] = {}
        self.sessions: dict[str, UUID] = {}
        self.sent_emails: list[tuple[str, dict[str, object]]] = []
        self.reusable_tokens = reusable_tokens

    def _jwks(self) -> dict[str, object]:
        assert self._signing_key is not None
        jwk = json.loads(ECAlgorithm.to_jwk(self._signing_key.public_key()))
        jwk.update({"kid": "fake-reg-kid", "alg": "ES256", "use": "sig"})
        return {"keys": [jwk]}

    def _jwt(self, user_id: UUID, session_id: UUID) -> str:
        if self._signing_key is None:
            return f"login-{uuid4().hex}"
        settings = get_settings()
        return signed_access(
            self._signing_key,
            user_id=str(user_id),
            session_id=str(session_id),
            issuer=settings.supabase_auth_issuer,
            audience=settings.supabase_auth_audience,
            kid="fake-reg-kid",
            extra={"aal": "aal1"},
        )

    def latest_token(self, email: str) -> str:
        normalized = email.strip().lower()
        with self._lock:
            for user in self.users.values():
                if user.email == normalized and user.invite_tokens:
                    return sorted(user.invite_tokens)[-1]
        raise AssertionError(f"no invite token for {email}")

    def client(self) -> SupabaseAuthClient:
        return SupabaseAuthClient(get_settings(), transport=httpx.MockTransport(self._handle))

    def _handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/auth/v1/").strip("/")
        method = request.method
        body = json.loads(request.content.decode()) if request.content else {}

        with self._lock:
            if method == "GET" and path == ".well-known/jwks.json":
                return httpx.Response(200, json=self._jwks())

            if method == "POST" and path == "admin/users":
                email = str(body["email"]).strip().lower()
                if any(user.email == email for user in self.users.values()):
                    return httpx.Response(422, json={"error_code": "email_exists"})
                user = FakeProviderUser(
                    id=uuid4(),
                    email=email,
                    app_metadata=dict(body.get("app_metadata") or {}),
                    user_metadata=dict(body.get("user_metadata") or {}),
                )
                self.users[user.id] = user
                return httpx.Response(200, json=user.as_json())

            if method == "GET" and path == "admin/users":
                needle = str(request.url.params.get("filter", "")).strip().lower()
                matches = [
                    user.as_json()
                    for user in self.users.values()
                    if not needle or needle in user.email
                ]
                return httpx.Response(200, json={"users": matches})

            if path.startswith("admin/users/"):
                user_id = UUID(path.removeprefix("admin/users/"))
                user = self.users.get(user_id)
                if user is None:
                    return httpx.Response(404, json={"error_code": "user_not_found"})
                if method == "GET":
                    return httpx.Response(200, json=user.as_json())
                if method == "DELETE":
                    for token in list(user.invite_tokens):
                        self.tokens.pop(token, None)
                    self.users.pop(user_id, None)
                    return httpx.Response(200, json={})

            if method == "POST" and path == "invite":
                email = str(body["email"]).strip().lower()
                user = next((row for row in self.users.values() if row.email == email), None)
                if user is None or user.email_confirmed_at is not None:
                    return httpx.Response(422, json={"error_code": "email_exists"})
                token = f"{uuid4().hex}{uuid4().hex[:24]}"
                user.invite_tokens.add(token)
                self.tokens[token] = user.id
                self.sent_emails.append((email, dict(user.user_metadata)))
                return httpx.Response(200, json=user.as_json())

            if method == "POST" and path == "verify":
                token = str(body.get("token_hash", ""))
                user_id = self.tokens.get(token)
                if user_id is None or user_id not in self.users:
                    return httpx.Response(400, json={"error_code": "otp_expired"})
                if not self.reusable_tokens:
                    self.tokens.pop(token, None)
                    self.users[user_id].invite_tokens.discard(token)
                access = f"access-{uuid4().hex}"
                self.sessions[access] = user_id
                user = self.users[user_id]
                user.email_confirmed_at = user.email_confirmed_at or datetime.now(UTC).isoformat()
                return httpx.Response(
                    200,
                    json={
                        "access_token": access,
                        "refresh_token": f"refresh-{uuid4().hex}",
                        "expires_in": 600,
                        "user": user.as_json(),
                    },
                )

            if method == "GET" and path == "user":
                token = request.headers.get("authorization", "").removeprefix("Bearer ")
                user_id = self.sessions.get(token)
                user = self.users.get(user_id) if user_id is not None else None
                if user is None:
                    return httpx.Response(401, json={"error_code": "bad_jwt"})
                return httpx.Response(200, json=user.as_json())

            if method == "PUT" and path == "user":
                token = request.headers.get("authorization", "").removeprefix("Bearer ")
                user_id = self.sessions.get(token)
                user = self.users.get(user_id) if user_id is not None else None
                if user is None:
                    return httpx.Response(401, json={"error_code": "bad_jwt"})
                user.password = str(body["password"])
                return httpx.Response(200, json=user.as_json())

            if method == "POST" and path == "logout":
                token = request.headers.get("authorization", "").removeprefix("Bearer ")
                self.sessions.pop(token, None)
                return httpx.Response(204)

            if method == "POST" and path == "token":
                email = str(body.get("email", "")).strip().lower()
                pw = str(body.get("password", ""))
                user = next(
                    (
                        row
                        for row in self.users.values()
                        if row.email == email and row.password == pw
                    ),
                    None,
                )
                if user is None:
                    return httpx.Response(400, json={"error_code": "invalid_credentials"})
                access = self._jwt(user.id, uuid4())
                self.sessions[access] = user.id
                return httpx.Response(
                    200,
                    json={
                        "access_token": access,
                        "refresh_token": f"rlogin-{uuid4().hex}",
                        "expires_in": 600,
                        "user": user.as_json(),
                    },
                )

        return httpx.Response(404, json={"error_code": "not_found"})


@dataclass
class RegEnv:
    owner: Engine
    runtime: Engine
    client: TestClient
    provider: FakeGoTrue
    provider_client: SupabaseAuthClient
    admin_id: UUID
    admin_email: str
    org_id: UUID
    emails: list[str] = field(default_factory=list)
    code_ids: list[UUID] = field(default_factory=list)
    extra_user_ids: list[UUID] = field(default_factory=list)
    extra_org_ids: list[UUID] = field(default_factory=list)
    sources: list[str] = field(default_factory=list)

    def db_factory(self) -> AuditSession:
        return AuditSession(bind=self.runtime)

    def make_code(
        self,
        *,
        max_uses: int = 10,
        ends_at: datetime | None = None,
        used_count: int = 0,
        ended_at: datetime | None = None,
    ) -> tuple[str, UUID]:
        plaintext = codes.generate_code()
        with Session(self.owner) as db:
            row = RegistrationCode(
                code_hash=codes.hash_code(plaintext),
                note="Integration test",
                ends_at=ends_at or utc_now() + timedelta(days=7),
                max_uses=max_uses,
                used_count=used_count,
                ended_at=ended_at,
            )
            db.add(row)
            db.commit()
            self.code_ids.append(row.id)
            return plaintext, row.id

    def set_policy(
        self,
        *,
        mode: str = "code",
        terms_url: str | None = TERMS_URL,
        terms_version: str | None = TERMS_VERSION,
        support_email: str | None = "help@example.test",
    ) -> None:
        with Session(self.owner) as db:
            policy = db.scalar(
                select(PlatformSettings).where(PlatformSettings.singleton_key.is_(True))
            )
            assert policy is not None
            policy.registration_mode = mode
            policy.registration_terms_url = terms_url
            policy.registration_terms_version = terms_version
            policy.registration_support_email = support_email
            db.commit()

    def client_from(self, ip: str) -> TestClient:
        settings = get_settings()
        self.sources.append(ip)
        client = TestClient(
            create_app(),
            base_url=settings.public_origin,
            client=(ip, 50000),
            raise_server_exceptions=False,
        )
        client.headers["Origin"] = settings.public_origin
        return client


def _unique_ip() -> str:
    raw = uuid4().bytes
    return f"198.18.{raw[0]}.{raw[1]}"


@pytest.fixture
def reg_env(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> Iterator[RegEnv]:
    settings = get_settings()
    monkeypatch.setattr(settings, "deployment_mode", "cloud")
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.test")
    monkeypatch.setattr(settings, "smtp_port", 587)
    monkeypatch.setattr(settings, "smtp_admin_email", "noreply@example.test")
    monkeypatch.setattr(provider_actions, "anonymous_rate_limits_enabled", lambda: True)
    monkeypatch.setattr(
        "app.systems.access.registration.router.anonymous_rate_limits_enabled", lambda: True
    )
    monkeypatch.setattr("app.systems.access.registration.router.wake_account_emails", lambda: None)
    fake = FakeGoTrue(signing_key=policy_world.key)
    fake_client = fake.client()
    monkeypatch.setattr(
        "app.systems.access.auth.router.get_supabase_auth_client", lambda: fake_client
    )
    monkeypatch.setattr(
        "app.common.dependencies.auth.get_supabase_auth_client", lambda: fake_client
    )

    runtime = guarded_create_engine(os.environ["TEST_DATABASE_URL"], pool_size=4)
    with Session(policy_world.owner) as db:
        policy = db.scalar(select(PlatformSettings).where(PlatformSettings.singleton_key.is_(True)))
        assert policy is not None
        saved = (
            policy.registration_mode,
            policy.registration_support_email,
            policy.registration_terms_url,
            policy.registration_terms_version,
            policy.revision,
        )

    ip = _unique_ip()
    client = TestClient(
        create_app(),
        base_url=settings.public_origin,
        client=(ip, 50000),
        raise_server_exceptions=False,
    )
    client.headers["Origin"] = settings.public_origin
    env = RegEnv(
        owner=policy_world.owner,
        runtime=runtime,
        client=client,
        provider=fake,
        provider_client=fake_client,
        admin_id=policy_world.actor_id,
        admin_email=policy_world.email,
        org_id=policy_world.org_id,
        sources=[ip],
    )
    try:
        yield env
    finally:
        client.close()
        with Session(policy_world.owner) as db:
            db.execute(
                delete(SecurityEvent).where(SecurityEvent.event_type == "identity.registration")
            )
            if env.emails:
                db.execute(
                    delete(AccountRegistration).where(AccountRegistration.email.in_(env.emails))
                )
            if env.code_ids:
                db.execute(
                    delete(AccountRegistration).where(AccountRegistration.code_id.in_(env.code_ids))
                )
                db.execute(
                    delete(AuditLog).where(
                        AuditLog.entity_type == "registration_codes",
                        AuditLog.entity_id.in_(env.code_ids),
                    )
                )
                db.execute(delete(RegistrationCode).where(RegistrationCode.id.in_(env.code_ids)))
            created_users = [
                uid
                for uid in db.scalars(
                    select(User.id).where(
                        User.email.in_(env.emails) | User.id.in_(env.extra_user_ids)
                    )
                )
                if uid != env.admin_id
            ]
            if created_users:
                db.execute(
                    delete(SecurityEvent).where(
                        SecurityEvent.subject_id.in_(created_users)
                        | SecurityEvent.actor_id.in_(created_users)
                    )
                )
                db.execute(
                    delete(InAppNotification).where(
                        InAppNotification.subject_id.in_(created_users)
                        | InAppNotification.recipient_id.in_(created_users)
                    )
                )
                db.execute(delete(IdentitySession).where(IdentitySession.user_id.in_(created_users)))
                db.execute(
                    delete(IdentityMfaObservation).where(
                        IdentityMfaObservation.user_id.in_(created_users)
                    )
                )
                db.execute(delete(Membership).where(Membership.user_id.in_(created_users)))
                db.execute(
                    delete(AuditLog).where(
                        AuditLog.entity_type == "users", AuditLog.entity_id.in_(created_users)
                    )
                )
            if env.extra_org_ids:
                db.execute(delete(AuditLog).where(AuditLog.org_id.in_(env.extra_org_ids)))
                db.execute(delete(Membership).where(Membership.org_id.in_(env.extra_org_ids)))
                db.execute(
                    delete(WorkspaceProfile).where(WorkspaceProfile.id.in_(env.extra_org_ids))
                )
            if created_users:
                db.execute(delete(User).where(User.id.in_(created_users)))
            fps = [
                rate_limits.rate_limit_fingerprint(namespace, key, None)
                for namespace, key in (
                    *[
                        (rate_limits.REGISTRATION_SOURCE_POLICY.namespace, source)
                        for source in env.sources
                    ],
                    *[
                        (policy.namespace, email)
                        for policy in (
                            rate_limits.REGISTRATION_EMAIL_SHORT_POLICY,
                            rate_limits.REGISTRATION_EMAIL_DAILY_POLICY,
                        )
                        for email in env.emails
                    ],
                    (rate_limits.REGISTRATION_SERVER_POLICY.namespace, "all"),
                    *[
                        ("invitation-completion-source", source)
                        for source in env.sources
                    ],
                )
            ]
            db.execute(
                delete(IdentityRateLimitBucket).where(IdentityRateLimitBucket.fingerprint.in_(fps))
            )
            policy = db.scalar(
                select(PlatformSettings).where(PlatformSettings.singleton_key.is_(True))
            )
            if policy is not None:
                (
                    policy.registration_mode,
                    policy.registration_support_email,
                    policy.registration_terms_url,
                    policy.registration_terms_version,
                    policy.revision,
                ) = saved
            db.commit()
        runtime.dispose()


def _new_email(env: RegEnv, label: str = "reg") -> str:
    email = f"{label}-{uuid4().hex[:12]}@example.test"
    env.emails.append(email)
    return email


def test_a1_closed_mode_returns_closed_and_stores_no_row(reg_env: RegEnv) -> None:
    # Break: closed registration admits a request or leaks settings cacheability.
    reg_env.set_policy(mode="closed", terms_url=None, terms_version=None, support_email=None)
    settings_resp = reg_env.client.get("/api/auth/registration")
    assert settings_resp.status_code == 200
    assert settings_resp.headers["cache-control"] == "no-store"
    assert settings_resp.json() == {"mode": "closed", "terms": None, "support_email": None}

    email = _new_email(reg_env, "closed")
    resp = reg_env.client.post(
        "/api/auth/registration", json={"email": email, "name": "Closed Person"}
    )
    assert resp.status_code == 403
    assert resp.json()["detail"] == {
        "code": "registration_closed",
        "message": "Registration is closed.",
    }
    with Session(reg_env.owner) as db:
        row = db.scalar(select(AccountRegistration).where(AccountRegistration.email == email))
        assert row is None


def test_a2_invalid_codes_share_one_response_without_storing_rows(reg_env: RegEnv) -> None:
    # Break: wrong, ended, expired, used_up and missing codes answer differently or save rows.
    reg_env.set_policy(mode="code")
    ended_code, _ = reg_env.make_code(ended_at=utc_now())
    expired_code, _ = reg_env.make_code(ends_at=utc_now() - timedelta(minutes=1))
    used_code, _ = reg_env.make_code(max_uses=1, used_count=1)
    variants = [None, "2222-3333-4444", ended_code, expired_code, used_code]
    responses = []
    for index, code in enumerate(variants):
        email = _new_email(reg_env, f"badcode-{index}")
        resp = reg_env.client.post(
            "/api/auth/registration",
            json={
                "email": email,
                "name": "Code Tester",
                "code": code,
                "terms_version": TERMS_VERSION,
            },
        )
        responses.append((resp.status_code, resp.json()["detail"]))
    assert responses == [
        (403, {"code": "registration_code_invalid", "message": "This code does not work."})
    ] * len(variants)
    with Session(reg_env.owner) as db:
        assert (
            db.scalar(
                select(func.count(AccountRegistration.id)).where(
                    AccountRegistration.email.in_(reg_env.emails)
                )
            )
            == 0
        )


def test_a3_all_address_kinds_share_response_and_code_use_while_worker_filters(
    reg_env: RegEnv,
) -> None:
    # Break: POST distinguishes known/disabled/admin/pending/new addresses or worker emails all.
    reg_env.set_policy(mode="code")
    code, code_id = reg_env.make_code(max_uses=10)
    with Session(reg_env.owner) as db:
        org = db.get(WorkspaceProfile, reg_env.org_id)
        active_user, _ = create_member(db, org, status=UserStatus.ACTIVE.value)
        disabled_user, _ = create_member(db, org, status=UserStatus.DISABLED.value)
        pending_user, _ = create_member(db, org, status=UserStatus.PENDING.value)
        reg_env.extra_user_ids.extend([active_user.id, disabled_user.id, pending_user.id])
        addresses = {
            "active": active_user.email,
            "disabled": disabled_user.email,
            "admin": reg_env.admin_email,
            "pending": pending_user.email,
            "new": _new_email(reg_env, "fresh"),
        }
        reg_env.emails.extend(
            [active_user.email, disabled_user.email, reg_env.admin_email, pending_user.email]
        )
        db.commit()

    observed = {}
    for kind, email in addresses.items():
        resp = reg_env.client.post(
            "/api/auth/registration",
            json={
                "email": email,
                "name": f"Person {kind}",
                "code": code,
                "terms_version": TERMS_VERSION,
            },
        )
        observed[kind] = (resp.status_code, resp.json(), resp.headers["cache-control"])
    assert all(
        status == 202 and body == {"status": "accepted"} and cache == "no-store"
        for status, body, cache in observed.values()
    )

    with Session(reg_env.owner) as db:
        waiting = db.scalar(
            select(func.count(AccountRegistration.id)).where(AccountRegistration.code_id == code_id)
        )
        assert waiting == 5

    worker.process_account_registrations(reg_env.db_factory, reg_env.provider_client, lambda: False)
    emailed = {email for email, _meta in reg_env.provider.sent_emails}
    assert emailed == {addresses["new"], addresses["pending"]}
    for email, meta in reg_env.provider.sent_emails:
        assert meta == {"slateops_purpose": "registration"}, email
    with Session(reg_env.owner) as db:
        rows = db.scalars(
            select(AccountRegistration).where(AccountRegistration.email.in_(addresses.values()))
        ).all()
        assert len(rows) == 5
        assert all(row.sent_at is not None for row in rows)


def test_a4_and_a5_pre_completion_expiry_cleanup_and_replacement(reg_env: RegEnv) -> None:
    # Break: waiting registration creates a User early, skips 24h cleanup, deletes a finished
    # account, or lets an earlier replaced link still complete.
    reg_env.set_policy(mode="code")
    code, code_id = reg_env.make_code(max_uses=1)
    email = _new_email(reg_env, "replace")
    assert (
        reg_env.client.post(
            "/api/auth/registration",
            json={
                "email": email,
                "name": "First Name",
                "code": code,
                "terms_version": TERMS_VERSION,
            },
        ).status_code
        == 202
    )
    worker.process_account_registrations(reg_env.db_factory, reg_env.provider_client, lambda: False)
    with Session(reg_env.owner) as db:
        assert db.scalar(select(User).where(User.email == email)) is None
        first_row = db.scalar(select(AccountRegistration).where(AccountRegistration.email == email))
        assert first_row is not None
        first_op = first_row.provider_operation_id
        first_token = reg_env.provider.latest_token(email)

    # Advance past the 10-minute email window, then replace the waiting row; max_uses=1
    # still allows it because the replaced row gives its code use back.
    short_fp = rate_limits.rate_limit_fingerprint(
        rate_limits.REGISTRATION_EMAIL_SHORT_POLICY.namespace, email, None
    )
    with Session(reg_env.owner) as db:
        db.execute(
            delete(IdentityRateLimitBucket).where(IdentityRateLimitBucket.fingerprint == short_fp)
        )
        db.commit()
    second_resp = reg_env.client_from(_unique_ip()).post(
        "/api/auth/registration",
        json={"email": email, "name": "Second Name", "code": code, "terms_version": TERMS_VERSION},
    )
    assert second_resp.status_code == 202
    worker.process_account_registrations(reg_env.db_factory, reg_env.provider_client, lambda: False)
    with Session(reg_env.owner) as db:
        second_row = db.scalar(
            select(AccountRegistration).where(AccountRegistration.email == email)
        )
        assert second_row is not None and second_row.provider_operation_id != first_op
    assert (
        reg_env.client.post(
            "/api/auth/invitations/complete",
            json={"token_hash": first_token, "password": PASSWORD},
        ).status_code
        == 400
    )

    # Age the waiting row past 24 hours and verify cleanup removes it and its provider user.
    with Session(reg_env.owner) as db:
        row = db.scalar(select(AccountRegistration).where(AccountRegistration.email == email))
        assert row is not None
        provider_id = row.supabase_user_id
        row.created_at = row.sent_at = utc_now() - timedelta(hours=25)
        db.commit()
    assert (
        worker.cleanup_expired_registrations(
            reg_env.db_factory, reg_env.provider_client, lambda: False
        )
        == 1
    )
    with Session(reg_env.owner) as db:
        assert (
            db.scalar(select(AccountRegistration).where(AccountRegistration.email == email))
            is None
        )
        code_row = db.scalar(select(RegistrationCode).where(RegistrationCode.id == code_id))
        assert code_row is not None and code_row.used_count == 0
    assert provider_id not in reg_env.provider.users


def _register(env: RegEnv, email: str, name: str = "Some Person") -> None:
    response = env.client_from(_unique_ip()).post(
        "/api/auth/registration",
        json={"email": email, "name": name, "terms_version": TERMS_VERSION},
    )
    assert response.status_code == 202, response.text


def _waiting_row(env: RegEnv, email: str) -> AccountRegistration | None:
    with Session(env.owner) as db:
        return db.scalar(select(AccountRegistration).where(AccountRegistration.email == email))


def _age(env: RegEnv, email: str, **values: datetime) -> None:
    with Session(env.owner) as db:
        row = db.scalar(select(AccountRegistration).where(AccountRegistration.email == email))
        assert row is not None
        for field_name, value in values.items():
            setattr(row, field_name, value)
        db.commit()


def test_a_completion_that_stopped_halfway_does_not_block_the_address(reg_env: RegEnv) -> None:
    # Break: a used link without a finished account keeps its address blocked for ever.
    reg_env.set_policy(mode="open")
    email = _new_email(reg_env, "halfway")
    _register(reg_env, email)
    worker.process_account_registrations(reg_env.db_factory, reg_env.provider_client, lambda: False)
    # The person used the link, but the password step never finished.
    reg_env.provider_client.verify_email_action(reg_env.provider.latest_token(email), "invite")
    half = next(user for user in reg_env.provider.users.values() if user.email == email)
    assert half.email_confirmed_at is not None

    with Session(reg_env.owner) as db:
        db.execute(delete(AccountRegistration).where(AccountRegistration.email == email))
        db.commit()
    with Session(reg_env.owner) as db:
        db.add(AccountRegistration(email=email, name="Again"))
        db.commit()
    sent_before = len(reg_env.provider.sent_emails)
    # Moments after the confirmation the worker waits, because the password step can run.
    worker.process_account_registrations(reg_env.db_factory, reg_env.provider_client, lambda: False)
    assert half.id in reg_env.provider.users
    assert len(reg_env.provider.sent_emails) == sent_before
    row = _waiting_row(reg_env, email)
    assert row is not None and row.sent_at is None and row.attempts == 1

    half.email_confirmed_at = (datetime.now(UTC) - timedelta(minutes=6)).isoformat()
    _age(
        reg_env,
        email,
        created_at=utc_now() - timedelta(minutes=6),
        next_attempt_at=utc_now() - timedelta(minutes=1),
    )
    worker.process_account_registrations(reg_env.db_factory, reg_env.provider_client, lambda: False)
    assert half.id not in reg_env.provider.users
    assert len(reg_env.provider.sent_emails) == sent_before + 1
    done = reg_env.client.post(
        "/api/auth/invitations/complete",
        json={"token_hash": reg_env.provider.latest_token(email), "password": PASSWORD},
    )
    assert done.status_code == 204


def test_a_failed_email_is_tried_again_later_and_leaves_no_trace(
    reg_env: RegEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: a short failure of the email service ends the registration, or an account whose
    # email never went out stays in the sign-in service after 24 hours.
    reg_env.set_policy(mode="open")
    email = _new_email(reg_env, "outage")
    _register(reg_env, email)

    def refuse(_provider: SupabaseAuthClient, _email: str) -> None:
        raise SupabaseAuthUnavailable("down", kind="http_503")

    def round_() -> AccountRegistration:
        worker.process_account_registrations(
            reg_env.db_factory, reg_env.provider_client, lambda: False
        )
        row = _waiting_row(reg_env, email)
        assert row is not None
        return row

    with monkeypatch.context() as outage:
        outage.setattr(worker, "send_invitation_email", refuse)
        assert round_().attempts == 1
        assert round_().attempts == 1  # the second try waits one minute
        _age(
            reg_env,
            email,
            created_at=utc_now() - timedelta(minutes=2),
            next_attempt_at=utc_now() - timedelta(minutes=1),
        )
        assert round_().attempts == 2
        left = [user.id for user in reg_env.provider.users.values() if user.email == email]
        assert len(left) == 1
        _age(reg_env, email, created_at=utc_now() - timedelta(hours=25))
        worker.cleanup_expired_registrations(
            reg_env.db_factory, reg_env.provider_client, lambda: False
        )
    assert _waiting_row(reg_env, email) is None
    assert left[0] not in reg_env.provider.users


def test_a_link_lives_24_hours_after_its_email(reg_env: RegEnv) -> None:
    # Break: the cleanup counts from the request, and ends a link that went out later.
    reg_env.set_policy(mode="open")
    email = _new_email(reg_env, "late")
    _register(reg_env, email)
    worker.process_account_registrations(reg_env.db_factory, reg_env.provider_client, lambda: False)
    _age(
        reg_env, email,
        created_at=utc_now() - timedelta(hours=25), sent_at=utc_now() - timedelta(hours=23),
    )
    worker.cleanup_expired_registrations(reg_env.db_factory, reg_env.provider_client, lambda: False)
    token = reg_env.provider.latest_token(email)
    done = reg_env.client.post(
        "/api/auth/invitations/complete", json={"token_hash": token, "password": PASSWORD}
    )
    assert done.status_code == 204


def test_registration_worker_lease_prevents_double_claim_and_old_row_waits_for_backoff(
    reg_env: RegEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: two workers claim one due registration, stale finish writes or leaves an orphan,
    # or an old row burns all attempts without waiting for its backoff from now.
    reg_env.set_policy(mode="open")
    email = _new_email(reg_env, "lease")
    _register(reg_env, email)
    seeded = _waiting_row(reg_env, email)
    assert seeded is not None
    reg_id, op_id = seeded.id, seeded.provider_operation_id
    _age(reg_env, email, next_attempt_at=utc_now() - timedelta(seconds=1))

    order_by = (AccountRegistration.next_attempt_at, AccountRegistration.id)
    with reg_env.db_factory() as s1, reg_env.db_factory() as s2:
        row1 = worker._next_registration(
            s1, set(), *worker._due_for_sending(utc_now()), AccountRegistration.id == reg_id,
            order_by=order_by,
        )
        assert row1 is not None and row1.id == reg_id
        row2 = worker._next_registration(
            s2, set(), *worker._due_for_sending(utc_now()), AccountRegistration.id == reg_id,
            order_by=order_by,
        )
        assert row2 is None
        s2.rollback()
        lease_until = utc_now() + worker.LEASE_DURATION
        row1.attempts += 1
        row1.next_attempt_at = lease_until
        s1.commit()
        row2_after = worker._next_registration(
            s2, set(), *worker._due_for_sending(utc_now()), AccountRegistration.id == reg_id,
            order_by=order_by,
        )
        assert row2_after is None
        s2.rollback()

    other_lease = lease_until + timedelta(minutes=5)
    _age(reg_env, email, next_attempt_at=other_lease)
    assert worker._finish_sending(reg_env.db_factory, reg_id, op_id, lease_until, uuid4()) is False
    current = _waiting_row(reg_env, email)
    assert current is not None and current.sent_at is None and current.supabase_user_id is None
    assert current.next_attempt_at == other_lease

    sent_now = utc_now()
    _age(reg_env, email, sent_at=sent_now)
    assert worker._finish_sending(reg_env.db_factory, reg_id, op_id, other_lease, uuid4()) is False

    # A stale lease during sending deletes the provider user created by that try.
    with Session(reg_env.owner) as db:
        row = db.get(AccountRegistration, reg_id)
        assert row is not None
        row.sent_at = None
        row.attempts = 0
        row.next_attempt_at = utc_now() - timedelta(seconds=1)
        db.commit()
    real_send = worker.send_invitation_email

    def steal_lease(provider: SupabaseAuthClient, address: str) -> None:
        if address == email:
            _age(reg_env, email, next_attempt_at=utc_now() + timedelta(minutes=10))
        real_send(provider, address)

    with monkeypatch.context() as race:
        race.setattr(worker, "send_invitation_email", steal_lease)
        worker.process_account_registrations(
            reg_env.db_factory, reg_env.provider_client, lambda: False
        )
    assert [u for u in reg_env.provider.users.values() if u.email == email] == []
    after_race = _waiting_row(reg_env, email)
    assert after_race is not None and after_race.sent_at is None
    assert after_race.supabase_user_id is None

    # An old row waits for its backoff from now instead of burning all tries at once.
    old_email = _new_email(reg_env, "old-backoff")
    _register(reg_env, old_email)
    _age(
        reg_env,
        old_email,
        created_at=utc_now() - timedelta(hours=2),
        next_attempt_at=utc_now() - timedelta(seconds=1),
    )

    def refuse(_provider: SupabaseAuthClient, _email: str) -> None:
        raise SupabaseAuthUnavailable("down", kind="http_503")

    with monkeypatch.context() as outage:
        outage.setattr(worker, "send_invitation_email", refuse)
        worker.process_account_registrations(
            reg_env.db_factory, reg_env.provider_client, lambda: False
        )
        worker.process_account_registrations(
            reg_env.db_factory, reg_env.provider_client, lambda: False
        )
        first = _waiting_row(reg_env, old_email)
        assert first is not None and first.attempts == 1
        assert first.next_attempt_at > utc_now() + timedelta(seconds=30)
        _age(reg_env, old_email, next_attempt_at=utc_now() - timedelta(seconds=1))
        worker.process_account_registrations(
            reg_env.db_factory, reg_env.provider_client, lambda: False
        )
        second = _waiting_row(reg_env, old_email)
        assert second is not None and second.attempts == 2
        assert second.next_attempt_at > utc_now() + timedelta(minutes=3)


def test_a6_completion_activates_account_once_even_when_mode_closed_and_raced(
    reg_env: RegEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: completion fails after closing registration, leaves memberships/sessions, misses
    # terms/username rules, or creates duplicate accounts under concurrent completion.
    reg_env.set_policy(mode="open")
    email = _new_email(reg_env, "finish")
    reusable = FakeGoTrue(reusable_tokens=True)
    reusable_client = reusable.client()
    monkeypatch.setattr(
        "app.systems.access.auth.router.get_supabase_auth_client", lambda: reusable_client
    )

    assert (
        reg_env.client.post(
            "/api/auth/registration",
            json={"email": email, "name": "Ada Lovelace", "terms_version": TERMS_VERSION},
        ).status_code
        == 202
    )
    worker.process_account_registrations(reg_env.db_factory, reusable_client, lambda: False)
    token = reusable.latest_token(email)

    # Close registration after the link was sent; completion still succeeds.
    reg_env.set_policy(mode="closed", terms_url=None, terms_version=None)
    barrier = threading.Barrier(2)
    real_update = reusable_client.update_password

    def synchronized_update(access_token: str, password: str):
        result = real_update(access_token, password)
        barrier.wait(timeout=WAIT)
        return result

    monkeypatch.setattr(reusable_client, "update_password", synchronized_update)

    def complete_once(_index: int) -> int:
        return reg_env.client_from(_unique_ip()).post(
            "/api/auth/invitations/complete",
            json={"token_hash": token, "password": PASSWORD},
        ).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses = sorted(pool.map(complete_once, range(2)))
    assert statuses == [204, 400]

    with Session(reg_env.owner) as db:
        user = db.scalar(select(User).where(User.email == email))
        assert user is not None
        assert user.id.version == 4
        assert user.status == UserStatus.ACTIVE.value
        assert user.display_name == "Ada Lovelace"
        assert user.username == "ada-lovelace"
        assert user.terms_version == TERMS_VERSION
        assert user.terms_accepted_at is not None
        assert db.scalar(select(Membership).where(Membership.user_id == user.id)) is None
        assert db.scalar(select(IdentitySession).where(IdentitySession.user_id == user.id)) is None
        assert (
            db.scalar(
                select(SecurityEvent).where(
                    SecurityEvent.event_type == "identity.registration",
                    SecurityEvent.outcome == "success",
                    SecurityEvent.subject_id == user.id,
                )
            )
            is not None
        )


def test_a7_rate_limits_apply_with_retry_after_including_known_address(reg_env: RegEnv) -> None:
    # Break: limits omit Retry-After or skip known accounts.
    reg_env.set_policy(mode="open")
    email = reg_env.admin_email
    reg_env.emails.append(email)
    first = reg_env.client.post(
        "/api/auth/registration",
        json={"email": email, "name": "Admin Retry", "terms_version": TERMS_VERSION},
    )
    assert first.status_code == 202
    second = reg_env.client.post(
        "/api/auth/registration",
        json={"email": email, "name": "Admin Retry", "terms_version": TERMS_VERSION},
    )
    assert second.status_code == 429
    assert int(second.headers["retry-after"]) >= 1
    assert second.json()["detail"]["code"] == "registration_limited"

    # Source limit (20/hour) counts failed tries too.
    reg_env.set_policy(mode="code")
    source_client = reg_env.client_from(_unique_ip())
    for _ in range(20):
        resp = source_client.post(
            "/api/auth/registration",
            json={
                "email": _new_email(reg_env, "src"),
                "name": "Spam",
                "code": "2222-3333-4444",
                "terms_version": TERMS_VERSION,
            },
        )
        assert resp.status_code == 403
    limited = source_client.post(
        "/api/auth/registration",
        json={
            "email": _new_email(reg_env, "src"),
            "name": "Spam",
            "code": "2222-3333-4444",
            "terms_version": TERMS_VERSION,
        },
    )
    assert limited.status_code == 429
    assert int(limited.headers["retry-after"]) >= 1
    # A refusal by the source limit writes no event, so one address cannot fill the log.
    with Session(reg_env.owner) as db:
        address = reg_env.sources[-1]
        assert (
            db.scalar(
                select(func.count(SecurityEvent.id)).where(
                    SecurityEvent.event_type == "identity.registration",
                    SecurityEvent.event_metadata["ip_address"].astext == address,
                )
            )
            == 20
        )


def test_a8_two_pending_invitations_activate_only_matching_membership(reg_env: RegEnv) -> None:
    # Break: completing one invite link activates or blocks the second pending organization.
    op_a, op_b = uuid7(), uuid7()
    email = _new_email(reg_env, "two-orgs")
    with Session(reg_env.owner) as db:
        org_a = create_organization(db, display_name="Org A")
        org_b = create_organization(db, display_name="Org B")
        reg_env.extra_org_ids.extend([org_a.id, org_b.id])
        user = User(
            id=uuid4(),
            email=email,
            username=f"two_{uuid4().hex[:10]}",
            status=UserStatus.PENDING.value,
        )
        db.add(user)
        db.flush()
        reg_env.extra_user_ids.append(user.id)
        membership_a = Membership(
            org_id=org_a.id,
            user_id=user.id,
            role="member",
            status=UserStatus.PENDING.value,
            provider_invitation_operation_id=op_a,
            invitation_sent_at=utc_now(),
        )
        membership_b = Membership(
            org_id=org_b.id,
            user_id=user.id,
            role="member",
            status=UserStatus.PENDING.value,
            provider_invitation_operation_id=op_b,
            invitation_sent_at=utc_now(),
        )
        db.add_all([membership_a, membership_b])
        db.commit()
        user_id, membership_a_id, membership_b_id = user.id, membership_a.id, membership_b.id

    provider_user = reg_env.provider_client.admin_create_invitation_user(email, user_id, op_a)
    reg_env.provider_client.admin_send_invitation(email)
    with Session(reg_env.owner) as db:
        db.get(User, user_id).supabase_user_id = provider_user.id
        db.commit()

    token = reg_env.provider.latest_token(email)
    assert (
        reg_env.client.post(
            "/api/auth/invitations/complete",
            json={"token_hash": token, "password": PASSWORD},
        ).status_code
        == 204
    )
    with Session(reg_env.owner) as db:
        assert db.get(Membership, membership_a_id).status == UserStatus.ACTIVE.value
        assert db.get(Membership, membership_b_id).status == UserStatus.PENDING.value

    # The used link does not accept the second invitation; the person accepts it in the app
    # (test_c3 of test_cloud_invitation_answers_integration.py).
    again = reg_env.client.post(
        "/api/auth/invitations/complete", json={"token_hash": token, "password": PASSWORD}
    )
    assert again.status_code == 400
    with Session(reg_env.owner) as db:
        assert db.get(Membership, membership_b_id).status == UserStatus.PENDING.value


def test_a10_on_premise_hides_public_registration_routes(
    reg_env: RegEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: public registration routes remain reachable outside cloud mode.
    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    assert reg_env.client.get("/api/auth/registration").status_code == 404
    assert (
        reg_env.client.post(
            "/api/auth/registration", json={"email": _new_email(reg_env), "name": "Nope"}
        ).status_code
        == 404
    )


def test_a12_worker_round_ends_waiting_registration_before_sending_invitation(
    reg_env: RegEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: an address with both a waiting registration and invitation email receives two links.
    reg_env.set_policy(mode="open")
    email = _new_email(reg_env, "both")
    assert (
        reg_env.client.post(
            "/api/auth/registration",
            json={"email": email, "name": "Both Paths", "terms_version": TERMS_VERSION},
        ).status_code
        == 202
    )
    inv_op = uuid7()
    fake_mod = ModuleType("app.systems.access.users.invitation_delivery")

    def fake_send_invitations(db_factory, provider, _stopping) -> int:
        with db_factory() as db:
            end_waiting_registration(db, email)
            db.commit()
        provider.admin_create_invitation_user(email, uuid4(), inv_op)
        provider.admin_send_invitation(email)
        return 1

    fake_mod.send_due_invitation_emails = fake_send_invitations
    monkeypatch.setitem(sys.modules, "app.systems.access.users.invitation_delivery", fake_mod)

    worker.run_round(reg_env.db_factory, reg_env.provider_client, lambda: False)
    assert len([addr for addr, _meta in reg_env.provider.sent_emails if addr == email]) == 1
    assert reg_env.provider.sent_emails[0][1] == {}
    with Session(reg_env.owner) as db:
        row = db.scalar(select(AccountRegistration).where(AccountRegistration.email == email))
        assert row is None


def test_a11_migration_roundtrip_and_refuses_downgrade_with_two_pending_invitations() -> None:
    # Break: migration grants are too wide, or downgrade drops multi-pending rows silently.
    org_a_id, org_b_id, user_id, reg_id, code_id = uuid7(), uuid7(), uuid4(), uuid4(), uuid7()
    with migrated_database() as (environment, engine):
        with engine.begin() as conn:
            for table, allowed, refused in (
                ("registration_codes", ("SELECT", "INSERT", "UPDATE"), ("DELETE", "TRUNCATE")),
                (
                    "account_registrations",
                    ("SELECT", "INSERT", "UPDATE", "DELETE"),
                    ("TRUNCATE",),
                ),
            ):
                actual = {
                    priv: bool(
                        conn.scalar(
                            text(
                                "SELECT has_table_privilege('slateops_runtime', :table, :priv)"
                            ),
                            {"table": f"public.{table}", "priv": priv},
                        )
                    )
                    for priv in allowed + refused
                }
                assert actual == {**dict.fromkeys(allowed, True), **dict.fromkeys(refused, False)}

            conn.execute(
                text(
                    "INSERT INTO public.organizations (id, slug, display_name, timezone, locale) "
                    "VALUES (:a, :sa, 'Mig A', 'UTC', 'en-US'), (:b, :sb, 'Mig B', 'UTC', 'en-US')"
                ),
                {
                    "a": org_a_id,
                    "sa": f"mig-a-{org_a_id.hex[:8]}",
                    "b": org_b_id,
                    "sb": f"mig-b-{org_b_id.hex[:8]}",
                },
            )
            conn.execute(
                text(
                    "INSERT INTO public.users (id, email, username, status) "
                    "VALUES (:u, :email, :username, 'pending')"
                ),
                {
                    "u": user_id,
                    "email": f"mig-{user_id.hex[:10]}@example.test",
                    "username": f"mig_{user_id.hex[:10]}",
                },
            )
            conn.execute(
                text(
                    "INSERT INTO public.memberships (id, org_id, user_id, role, status) "
                    "VALUES (:m1, :a, :u, 'member', 'pending'), (:m2, :b, :u, 'member', 'pending')"
                ),
                {"m1": uuid7(), "m2": uuid7(), "a": org_a_id, "b": org_b_id, "u": user_id},
            )
            conn.execute(
                text(
                    "INSERT INTO public.registration_codes (id, code_hash, ends_at, max_uses) "
                    "VALUES (:c, :h, now() + interval '7 days', 5)"
                ),
                {"c": code_id, "h": "a" * 64},
            )
            conn.execute(
                text(
                    "INSERT INTO public.account_registrations "
                    "(id, email, name, provider_operation_id, code_id, created_at) "
                    "VALUES (:r, :email, 'Mig User', :op, :c, now())"
                ),
                {
                    "r": reg_id,
                    "email": f"migreg-{reg_id.hex[:10]}@example.test",
                    "op": uuid4(),
                    "c": code_id,
                },
            )

        with pytest.raises(subprocess.CalledProcessError) as refused:
            run_alembic(environment, "downgrade", "c7e3a9d1f5b2")
        assert "more than one pending invitation" in (refused.value.stderr or "")

        try:
            with engine.begin() as conn:
                conn.execute(
                    text("DELETE FROM public.memberships WHERE org_id = :b AND user_id = :u"),
                    {"b": org_b_id, "u": user_id},
                )
            run_alembic(environment, "downgrade", "c7e3a9d1f5b2")
            with engine.connect() as conn:
                assert (
                    conn.scalar(text("SELECT to_regclass('public.account_registrations')")) is None
                )
                assert conn.scalar(text("SELECT to_regclass('public.registration_codes')")) is None
                assert (
                    conn.scalar(text("SELECT to_regclass('public.uq_memberships_user_pending')"))
                    is not None
                )
        finally:
            with engine.begin() as conn:
                conn.execute(
                    text("DELETE FROM public.memberships WHERE user_id = :u"), {"u": user_id}
                )
                conn.execute(text("DELETE FROM public.users WHERE id = :u"), {"u": user_id})
                conn.execute(
                    text("DELETE FROM public.organizations WHERE id IN (:a, :b)"),
                    {"a": org_a_id, "b": org_b_id},
                )
