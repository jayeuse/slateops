"""PostgreSQL integration tests for 24-hour device recovery waits (A-5 to A-9)."""

from __future__ import annotations

import json
import logging
import subprocess
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.config import get_settings
from app.systems.access.device_recovery.models import IdentityRecoveryCode, IdentityRecoveryWait
from app.systems.access.identity.models import IdentitySession
from app.systems.access.identity.rate_limits import (
    login_fingerprint,
    rate_limit_fingerprint,
)
from app.systems.access.users import email_setup
from app.systems.access.users.models import PlatformOperator
from app.systems.manage.audit.models import SecurityEvent
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from tests.auth.session_policy_support import PolicyWorld
from tests.operations.migration_support import migrated_database, run_alembic

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration

_LINK_INVALID = {
    "code": "device_link_invalid",
    "message": "This link does not work. Ask for a new one.",
}
_VALID_TOKEN = "a" * 56
_OTHER_TOKEN = "b" * 56


@dataclass
class WaitWorld:
    policy: PolicyWorld
    factors: list[dict[str, str]] = field(default_factory=list)
    otp_calls: list[dict[str, Any]] = field(default_factory=list)
    recover_calls: list[dict[str, Any]] = field(default_factory=list)
    password_updates: list[str] = field(default_factory=list)
    sign_outs: list[str] = field(default_factory=list)
    fail_delete: bool = False
    fail_otp: bool = False
    fail_recover: bool = False
    verify_slot: int = 0
    other_provider_id: UUID = field(default_factory=uuid7)
    used_tokens: set[str] = field(default_factory=set)

    def provider_user(self) -> dict[str, Any]:
        return {
            "id": str(self.policy.provider_id),
            "email": self.policy.email,
            "email_confirmed_at": "2026-01-01T00:00:00Z",
            "factors": list(self.factors),
        }

    def enroll_device(self) -> list[str]:
        fid = str(uuid7())
        self.factors.append({"id": fid, "factor_type": "totp", "status": "unverified"})
        res = self.policy.client.post(
            f"/api/auth/mfa/factors/{fid}/verification",
            headers=self.policy.headers("aal1", 0),
            json={"code": "123456"},
        )
        assert res.status_code == 200, res.text
        return res.json()["recovery_codes"]

    def clear_login_slot(self, slot: int) -> None:
        with Session(self.policy.owner) as db:
            db.execute(
                delete(IdentitySession).where(
                    IdentitySession.provider_session_id == self.policy.provider_sessions[slot]
                )
            )
            db.commit()

    def extend_sessions(self) -> None:
        with Session(self.policy.owner) as db:
            for row in db.scalars(
                select(IdentitySession).where(
                    IdentitySession.user_id == self.policy.actor_id,
                    IdentitySession.revoked_at.is_(None),
                )
            ):
                row.refreshed_at = self.policy.clock
                row.expires_at = self.policy.clock + timedelta(hours=2)
            db.commit()


@pytest.fixture
def wait_world(policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch) -> Any:
    world = policy_world
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    monkeypatch.setattr(email_setup, "email_configured", lambda: True)
    original_access = world.access
    world.access = lambda *args, **kwargs: original_access(
        *args, exp=world.clock + timedelta(hours=1), **kwargs
    )
    for mod in ("codes", "devices", "waits", "notices"):
        monkeypatch.setattr(
            f"app.systems.access.device_recovery.{mod}.utc_now", lambda: world.clock
        )
    monkeypatch.setattr(
        "app.systems.access.identity.provider_actions.utc_now", lambda: world.clock
    )
    ww = WaitWorld(policy=world)
    world.bucket_ids.extend(
        [
            rate_limit_fingerprint("device-recovery-request", str(world.actor_id), None),
            rate_limit_fingerprint("device-recovery-confirm-source", "testclient", None),
            rate_limit_fingerprint("mfa-account", str(world.actor_id), None),
            rate_limit_fingerprint("mfa-source", "testclient", None),
        ]
    )

    def _hook(request: httpx.Request) -> httpx.Response | None:
        path = request.url.path
        if request.method == "POST" and path == "/auth/v1/otp":
            body = json.loads(request.content or b"{}")
            ww.otp_calls.append(body)
            if ww.fail_otp:
                return httpx.Response(503, json={"msg": "mail down"})
            return httpx.Response(200, json={})
        if request.method == "POST" and path == "/auth/v1/recover":
            body = json.loads(request.content or b"{}")
            ww.recover_calls.append(body)
            if ww.fail_recover:
                return httpx.Response(429, json={"error_code": "over_email_send_rate_limit"})
            return httpx.Response(200, json={})
        if request.method == "PUT" and path == "/auth/v1/user":
            body = json.loads(request.content or b"{}")
            new_pw = body.get("password")
            if isinstance(new_pw, str):
                ww.password_updates.append(new_pw)
                world.password = new_pw
            return httpx.Response(200, json=ww.provider_user())
        if request.method == "POST" and path == "/auth/v1/verify":
            body = json.loads(request.content or b"{}")
            if body.get("type") not in ("magiclink", "recovery"):
                return httpx.Response(400, json={"error_code": "otp_expired"})
            token = body.get("token_hash", "")
            if token in ww.used_tokens or token not in (_VALID_TOKEN, _OTHER_TOKEN):
                return httpx.Response(400, json={"error_code": "otp_expired"})
            ww.used_tokens.add(token)
            if token == _OTHER_TOKEN:
                return httpx.Response(
                    200,
                    json={
                        "access_token": "other-temp-access",
                        "refresh_token": "other-temp-refresh",
                        "expires_in": 600,
                        "user": {"id": str(ww.other_provider_id), "email": "other@example.test"},
                    },
                )
            return httpx.Response(
                200,
                json={
                    "access_token": "magic-temp-access",
                    "refresh_token": "magic-temp-refresh",
                    "expires_in": 600,
                    "user": ww.provider_user(),
                },
            )
        if request.method == "GET" and path == "/auth/v1/user":
            if request.headers.get("authorization") == "Bearer other-temp-access":
                return httpx.Response(
                    200,
                    json={
                        "id": str(ww.other_provider_id),
                        "email": "other@example.test",
                        "email_confirmed_at": "2026-01-01T00:00:00Z",
                        "factors": [],
                    },
                )
            return httpx.Response(200, json=ww.provider_user())
        if request.method == "GET" and path == f"/auth/v1/admin/users/{world.provider_id}":
            return httpx.Response(200, json=ww.provider_user())
        if request.method == "GET" and path == f"/auth/v1/admin/users/{world.provider_id}/factors":
            return httpx.Response(200, json=list(ww.factors))
        if request.method == "DELETE" and f"/admin/users/{world.provider_id}/factors/" in path:
            if ww.fail_delete:
                return httpx.Response(503, json={"msg": "down"})
            fid = path.rsplit("/", 1)[-1]
            ww.factors[:] = [item for item in ww.factors if item["id"] != fid]
            return httpx.Response(200, json={"id": fid})
        if request.method == "POST" and path == "/auth/v1/logout":
            ww.sign_outs.append(request.url.params.get("scope", ""))
            return httpx.Response(204)
        if request.method == "POST" and path == "/auth/v1/token":
            body = json.loads(request.content or b"{}")
            if request.url.params.get("grant_type") == "password":
                if body.get("password") != world.password:
                    return httpx.Response(400, json={"error_code": "invalid_credentials"})
                return httpx.Response(
                    200,
                    json={
                        "access_token": world.access("aal1", world.login_slot),
                        "refresh_token": "owned-test-refresh",
                        "expires_in": 600,
                        "user": ww.provider_user(),
                    },
                )
        if request.method == "POST" and path.endswith("/verify"):
            fid = path.split("/")[-2]
            for item in ww.factors:
                if item["id"] == fid:
                    item["status"] = "verified"
            return httpx.Response(
                200,
                json={
                    "access_token": world.access("aal2", ww.verify_slot),
                    "refresh_token": "owned-test-refresh",
                    "expires_in": 600,
                    "user": ww.provider_user(),
                },
            )
        return None

    world.hook = _hook
    with Session(world.owner) as db:
        db.execute(delete(PlatformOperator).where(PlatformOperator.user_id == world.actor_id))
        db.commit()
    try:
        yield ww
    finally:
        world.hook = None
        with Session(world.owner) as db:
            db.execute(
                delete(IdentityRecoveryCode).where(IdentityRecoveryCode.user_id == world.actor_id)
            )
            db.execute(
                delete(IdentityRecoveryWait).where(IdentityRecoveryWait.user_id == world.actor_id)
            )
            db.execute(delete(PlatformOperator).where(PlatformOperator.user_id == world.actor_id))
            db.add(PlatformOperator(user_id=world.actor_id))
            db.commit()


def test_wait_lifecycle_23h59m_gate_24h_removal_and_provider_retry(
    wait_world: WaitWorld, caplog: pytest.LogCaptureFixture
) -> None:
    ww = wait_world
    world = ww.policy
    caplog.set_level(logging.INFO)
    ww.enroll_device()

    started = world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 1),
        json={"password": world.password},
    )
    assert started.status_code == 202, started.text
    assert started.json() == {"state": "sent"}
    assert ww.otp_calls == [{"email": world.email, "create_user": False}]

    # A-6: second request within 10 minutes returns 429 and sends no second email.
    repeat = world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 1),
        json={"password": world.password},
    )
    assert repeat.status_code == 429
    assert int(repeat.headers["Retry-After"]) >= 1
    assert len(ww.otp_calls) == 1

    # Unconfirmed wait creates no notice and does not set device_recovery_at.
    with Session(world.owner) as db:
        assert (
            db.scalar(
                select(func.count())
                .select_from(InAppNotification)
                .where(
                    InAppNotification.recipient_id == world.actor_id,
                    InAppNotification.kind == NotificationKind.DEVICE_RECOVERY,
                )
            )
            == 0
        )

    # Confirm link of another person -> 400, no change, no notice.
    other = world.client.post(
        "/api/auth/mfa/lost-device/confirm",
        json={"token_hash": _OTHER_TOKEN},
    )
    assert other.status_code == 400 and other.json()["detail"] == _LINK_INVALID
    assert "local" in ww.sign_outs

    # Valid confirmation starts 24-hour wait, signs out temp provider session, adds notice.
    confirmed = world.client.post(
        "/api/auth/mfa/lost-device/confirm",
        json={"token_hash": _VALID_TOKEN},
    )
    assert confirmed.status_code == 200, confirmed.text
    expected_ready = world.clock + timedelta(hours=24)
    assert confirmed.json()["ready_at"] == expected_ready.isoformat().replace("+00:00", "Z")
    assert _VALID_TOKEN not in caplog.text

    # Reusing the link fails.
    replayed = world.client.post(
        "/api/auth/mfa/lost-device/confirm",
        json={"token_hash": _VALID_TOKEN},
    )
    assert replayed.status_code == 400 and replayed.json()["detail"] == _LINK_INVALID

    # Running wait shows in /me and route 5 returns 200 with no new email.
    assert world.client.get("/api/auth/me", headers=world.headers("aal2", 0)).json()[
        "device_recovery_at"
    ] == expected_ready.isoformat().replace("+00:00", "Z")
    running = world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 1),
        json={"password": world.password},
    )
    assert running.status_code == 200
    assert running.json()["state"] == "waiting"
    assert len(ww.otp_calls) == 1

    # At 23h59m password sign-in still meets the two-step gate.
    world.clock += timedelta(hours=23, minutes=59)
    world.login_slot = 4
    early = world.client.post(
        "/api/auth/token", json={"email": world.email, "password": world.password}
    )
    assert early.status_code == 200
    early_headers = {"Authorization": f"Bearer {early.json()['access_token']}"}
    assert world.client.get("/api/auth/me", headers=early_headers).status_code == 403
    assert len(ww.factors) == 1

    # At 24h, if the sign-in service fails to delete factors, sign-in keeps the gate.
    world.clock += timedelta(minutes=1)
    ww.clear_login_slot(4)
    ww.fail_delete = True
    world.login_slot = 4
    retried = world.client.post(
        "/api/auth/token", json={"email": world.email, "password": world.password}
    )
    assert retried.status_code == 200
    retried_headers = {"Authorization": f"Bearer {retried.json()['access_token']}"}
    assert world.client.get("/api/auth/me", headers=retried_headers).status_code == 403
    assert len(ww.factors) == 1

    # Next password login removes device, ends other sessions, deletes codes, marks done.
    ww.fail_delete = False
    world.policy(mfa_require_admin=True, mfa_grace_days=0)
    world.login_slot = 5
    final = world.client.post(
        "/api/auth/token", json={"email": world.email, "password": world.password}
    )
    assert final.status_code == 200
    final_headers = {"Authorization": f"Bearer {final.json()['access_token']}"}
    assert ww.factors == []
    # Organization requires two-step, so /me reports mfa_required and codes were cleared.
    with Session(world.owner) as db:
        assert (
            db.scalar(
                select(func.count())
                .select_from(IdentityRecoveryCode)
                .where(IdentityRecoveryCode.user_id == world.actor_id)
            )
            == 0
        )
    me_after = world.client.get("/api/auth/me", headers=final_headers)
    assert me_after.status_code == 200
    assert me_after.json()["default_organization_blocked"] == "mfa_required"
    assert me_after.json()["device_recovery_at"] is None
    new_fid = str(uuid7())
    ww.verify_slot = 5
    ww.factors.append({"id": new_fid, "factor_type": "totp", "status": "unverified"})
    re_verified = world.client.post(
        f"/api/auth/mfa/factors/{new_fid}/verification",
        headers=final_headers,
        json={"code": "123456"},
    )
    assert re_verified.status_code == 200
    assert len(re_verified.json()["recovery_codes"]) == 10
    with Session(world.owner) as db:
        wait = db.scalar(
            select(IdentityRecoveryWait).where(IdentityRecoveryWait.user_id == world.actor_id)
        )
        assert wait is not None and wait.state == "done" and wait.end_reason == "completed"
        assert (
            db.scalar(
                select(func.count())
                .select_from(IdentityRecoveryCode)
                .where(IdentityRecoveryCode.user_id == world.actor_id)
            )
            == 10
        )
        event_types = set(
            db.scalars(
                select(SecurityEvent.event_type).where(
                    SecurityEvent.subject_id == world.actor_id,
                    SecurityEvent.source == "identity.device_recovery",
                )
            )
        )
        assert {
            "identity.device_recovery.requested",
            "identity.device_recovery.confirmed",
            "identity.device_recovery.completed",
        } <= event_types


def test_stop_route_device_code_and_lapse_end_open_wait(wait_world: WaitWorld) -> None:
    ww = wait_world
    world = ww.policy
    ww.enroll_device()

    # Stop route returns 204 when nothing runs.
    assert world.client.post(
        "/api/auth/mfa/lost-device/stop", headers=world.headers("aal2", 0)
    ).status_code == 204

    # 1) Stop button stops a running wait.
    assert world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 1),
        json={"password": world.password},
    ).status_code == 202
    assert world.client.post(
        "/api/auth/mfa/lost-device/confirm", json={"token_hash": _VALID_TOKEN}
    ).status_code == 200
    assert world.client.post(
        "/api/auth/mfa/lost-device/stop", headers=world.headers("aal2", 0)
    ).status_code == 204
    with Session(world.owner) as db:
        wait = db.scalar(
            select(IdentityRecoveryWait).where(IdentityRecoveryWait.user_id == world.actor_id)
        )
        assert wait is not None and wait.state == "stopped" and wait.end_reason == "person_stopped"

    # 2) Verifying a code of the device stops an open wait.
    world.clock += timedelta(minutes=11)
    ww.extend_sessions()
    ww.used_tokens.clear()
    assert world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 1),
        json={"password": world.password},
    ).status_code == 202
    assert world.client.post(
        "/api/auth/mfa/lost-device/confirm", json={"token_hash": _VALID_TOKEN}
    ).status_code == 200
    fid = ww.factors[0]["id"]
    assert world.client.post(
        f"/api/auth/mfa/factors/{fid}/verification",
        headers=world.headers("aal2", 0),
        json={"code": "123456"},
    ).status_code == 200
    with Session(world.owner) as db:
        latest = db.scalar(
            select(IdentityRecoveryWait)
            .where(IdentityRecoveryWait.user_id == world.actor_id)
            .order_by(IdentityRecoveryWait.requested_at.desc())
        )
        assert latest is not None and latest.state == "stopped"
        assert latest.end_reason == "device_used"

    # 3) Wait lapses 7 days after ready_at and password login keeps the device.
    world.clock += timedelta(minutes=11)
    ww.extend_sessions()
    ww.used_tokens.clear()
    assert world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 1),
        json={"password": world.password},
    ).status_code == 202
    assert world.client.post(
        "/api/auth/mfa/lost-device/confirm", json={"token_hash": _VALID_TOKEN}
    ).status_code == 200
    world.clock += timedelta(hours=24) + timedelta(days=7)
    world.login_slot = 4
    login = world.client.post(
        "/api/auth/token", json={"email": world.email, "password": world.password}
    )
    assert login.status_code == 200
    assert len(ww.factors) == 1
    with Session(world.owner) as db:
        lapsed = db.scalar(
            select(IdentityRecoveryWait)
            .where(IdentityRecoveryWait.user_id == world.actor_id)
            .order_by(IdentityRecoveryWait.requested_at.desc())
        )
        assert lapsed is not None and lapsed.state == "lapsed"
        assert lapsed.end_reason == "ready_expired"


def test_changed_sign_in_email_ends_a_ready_wait_before_it_removes_the_device(
    wait_world: WaitWorld,
) -> None:
    # Break: a wait that the old address confirmed removes the device of the new address.
    ww = wait_world
    world = ww.policy
    ww.enroll_device()
    assert world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 1),
        json={"password": world.password},
    ).status_code == 202
    assert world.client.post(
        "/api/auth/mfa/lost-device/confirm", json={"token_hash": _VALID_TOKEN}
    ).status_code == 200
    world.clock += timedelta(hours=25)
    world.email = f"changed-{uuid7().hex}@example.test"
    world.bucket_ids.extend(
        [
            login_fingerprint(world.email, None),
            rate_limit_fingerprint("login-account", world.email, None),
        ]
    )
    world.login_slot = 4
    login = world.client.post(
        "/api/auth/token", json={"email": world.email, "password": world.password}
    )
    assert login.status_code == 200, login.text
    assert len(ww.factors) == 1
    with Session(world.owner) as db:
        wait = db.scalars(
            select(IdentityRecoveryWait).where(IdentityRecoveryWait.user_id == world.actor_id)
        ).one()
        assert (wait.state, wait.end_reason) == ("stopped", "email_changed")


def test_server_admin_cannot_start_lost_device_wait(wait_world: WaitWorld) -> None:
    ww = wait_world
    world = ww.policy
    with Session(world.owner) as db:
        db.add(PlatformOperator(user_id=world.actor_id))
        db.commit()
    res = world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 0),
        json={"password": world.password},
    )
    assert res.status_code == 409
    assert res.json()["detail"] == {
        "code": "recovery_command_only",
        "message": "This account is recovered on the server.",
    }
    assert ww.otp_calls == []


def test_password_recovery_blocks_email_device_recovery_and_stops_open_wait(
    wait_world: WaitWorld,
) -> None:
    # Break: a mailbox-only attacker resets the password via email recovery, revoking the victim's
    # sessions, and then starts or completes lost-device recovery using the mailbox-reset password.
    ww = wait_world
    world = ww.policy
    ww.enroll_device()

    # Start and confirm a wait first; password recovery must stop it.
    assert world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 1),
        json={"password": world.password},
    ).status_code == 202
    assert world.client.post(
        "/api/auth/mfa/lost-device/confirm", json={"token_hash": _VALID_TOKEN}
    ).status_code == 200

    # Request and complete email password recovery.
    world.clock += timedelta(minutes=1)
    ww.used_tokens.clear()
    req = world.client.post("/api/auth/recovery/request", json={"email": world.email})
    assert req.status_code == 204, req.text
    done = world.client.post(
        "/api/auth/recovery/complete",
        json={"token_hash": _VALID_TOKEN, "password": "New-Strong-Password!99"},
    )
    assert done.status_code == 204, done.text

    with Session(world.owner) as db:
        wait = db.scalars(
            select(IdentityRecoveryWait).where(IdentityRecoveryWait.user_id == world.actor_id)
        ).one()
        assert (wait.state, wait.end_reason) == ("stopped", "password_recovered")

    # Sign in with the newly recovered password (AAL1) and try lost-device email recovery.
    world.login_slot = 4
    login = world.client.post(
        "/api/auth/token", json={"email": world.email, "password": "New-Strong-Password!99"}
    )
    assert login.status_code == 200, login.text
    blocked = world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 4),
        json={"password": "New-Strong-Password!99"},
    )
    assert blocked.status_code == 409, blocked.text
    assert blocked.json()["detail"]["code"] == "password_recently_recovered"

    # Proving the TOTP device clears the block so lost-device recovery can work later.
    fid = ww.factors[0]["id"]
    ww.verify_slot = 4
    verified = world.client.post(
        f"/api/auth/mfa/factors/{fid}/verification",
        headers=world.headers("aal1", 4),
        json={"code": "123456"},
    )
    assert verified.status_code == 200, verified.text
    world.clock += timedelta(minutes=15)
    allowed = world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal2", 4),
        json={"password": "New-Strong-Password!99"},
    )
    assert allowed.status_code == 202, allowed.text


def test_cross_type_token_replay_between_password_recovery_and_device_confirmation_is_rejected(
    wait_world: WaitWorld,
) -> None:
    # Break: GoTrue backs magiclink and recovery with one token; a device-confirmation token
    # submitted to /recovery/complete or a recovery token submitted to /lost-device/confirm works.
    ww = wait_world
    world = ww.policy
    ww.enroll_device()

    # Case A: device confirmation requested (no password recovery requested); replay to recovery.
    assert world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 1),
        json={"password": world.password},
    ).status_code == 202
    replayed_to_pw = world.client.post(
        "/api/auth/recovery/complete",
        json={"token_hash": _VALID_TOKEN, "password": "Attacker-Password!99"},
    )
    assert replayed_to_pw.status_code == 400, replayed_to_pw.text
    assert ww.password_updates == []

    # Case A2: a rejected /recovery/request (e.g. GoTrue 429) must not authorize replaying M.
    world.clock += timedelta(seconds=5)
    ww.used_tokens.clear()
    ww.fail_recover = True
    assert world.client.post(
        "/api/auth/recovery/request", json={"email": world.email}
    ).status_code == 503
    ww.fail_recover = False
    replayed_after_429 = world.client.post(
        "/api/auth/recovery/complete",
        json={"token_hash": _VALID_TOKEN, "password": "Attacker-Password!99"},
    )
    assert replayed_after_429.status_code == 400, replayed_after_429.text
    assert ww.password_updates == []

    # Case B: password recovery requested AFTER device confirmation; replay to device confirm.
    world.clock += timedelta(seconds=10)
    ww.used_tokens.clear()
    assert world.client.post(
        "/api/auth/recovery/request", json={"email": world.email}
    ).status_code == 204
    replayed_to_device = world.client.post(
        "/api/auth/mfa/lost-device/confirm", json={"token_hash": _VALID_TOKEN}
    )
    assert replayed_to_device.status_code == 400, replayed_to_device.text
    assert replayed_to_device.json()["detail"]["code"] == "device_link_invalid"


def test_failed_device_email_cleans_up_wait_and_cooldown_for_immediate_retry(
    wait_world: WaitWorld,
) -> None:
    # Break: releasing locks before SMTP leaves a stale sent wait/cooldown when mail send fails.
    ww = wait_world
    world = ww.policy
    ww.enroll_device()
    ww.fail_otp = True
    failed = world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 1),
        json={"password": world.password},
    )
    assert failed.status_code == 503, failed.text
    with Session(world.owner) as db:
        waits = list(
            db.scalars(
                select(IdentityRecoveryWait).where(IdentityRecoveryWait.user_id == world.actor_id)
            )
        )
        assert waits == []
    ww.fail_otp = False
    retried = world.client.post(
        "/api/auth/mfa/lost-device",
        headers=world.headers("aal1", 1),
        json={"password": world.password},
    )
    assert retried.status_code == 202, retried.text


def test_migration_upgrade_and_downgrade_with_rows_and_notice_guard() -> None:
    # Check unique open wait, notice constraint guard and downgrade/reupgrade with rows.
    with migrated_database() as (environment, engine):
        user_id, org_id = uuid7(), uuid7()
        try:
            with Session(engine) as db:
                db.execute(
                    text(
                        "INSERT INTO public.organizations "
                        "(id, slug, display_name, timezone, locale) "
                        "VALUES (:id, :slug, 'Mig Org', 'UTC', 'en-US')"
                    ),
                    {"id": org_id, "slug": f"mig-{org_id.hex[:12]}"},
                )
                db.execute(
                    text(
                        "INSERT INTO public.users (id, email, username, status) "
                        "VALUES (:id, :email, :username, 'active')"
                    ),
                    {
                        "id": user_id,
                        "email": f"mig-{user_id}@example.test",
                        "username": user_id.hex,
                    },
                )
                db.add(IdentityRecoveryCode(id=uuid7(), user_id=user_id, code_hash="c" * 64))
                db.add(IdentityRecoveryWait(id=uuid7(), user_id=user_id, state="sent"))
                db.add(
                    InAppNotification(
                        org_id=org_id,
                        recipient_id=user_id,
                        kind=NotificationKind.DEVICE_RECOVERY,
                        subject_type="user",
                        subject_id=user_id,
                    )
                )
                db.commit()
                with db.begin_nested():
                    db.add(IdentityRecoveryWait(id=uuid7(), user_id=user_id, state="sent"))
                    with pytest.raises(IntegrityError):
                        db.flush()
            with pytest.raises(subprocess.CalledProcessError) as refused:
                run_alembic(environment, "downgrade", "e2b6c9a4d7f1")
            assert "ck_in_app_notifications_reference" in refused.value.stderr
            with Session(engine) as db:
                db.execute(
                    delete(InAppNotification).where(InAppNotification.org_id == org_id)
                )
                db.commit()
            run_alembic(environment, "downgrade", "e2b6c9a4d7f1")
            run_alembic(environment, "upgrade", "a8c4e2f19b30")
        finally:
            with Session(engine) as db:
                db.execute(
                    delete(InAppNotification).where(InAppNotification.org_id == org_id)
                )
                db.execute(
                    delete(IdentityRecoveryCode).where(IdentityRecoveryCode.user_id == user_id)
                )
                db.execute(
                    delete(IdentityRecoveryWait).where(IdentityRecoveryWait.user_id == user_id)
                )
                db.execute(text("DELETE FROM public.users WHERE id = :id"), {"id": user_id})
                db.execute(text("DELETE FROM public.organizations WHERE id = :id"), {"id": org_id})
                db.commit()
