"""PostgreSQL integration tests for cloud recovery codes (A-1 to A-4, A-7 to A-9)."""

from __future__ import annotations

import json
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import timedelta
from threading import Barrier
from typing import Any
from uuid import UUID

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.config import get_settings
from app.systems.access.device_recovery import codes as recovery_codes
from app.systems.access.device_recovery.models import IdentityRecoveryCode, IdentityRecoveryWait
from app.systems.access.identity.models import IdentityRateLimitBucket
from app.systems.access.identity.rate_limits import rate_limit_fingerprint
from app.systems.access.users.models import PlatformOperator
from app.systems.manage.audit.models import SecurityEvent
from tests.auth.session_policy_support import PolicyWorld

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration

_NOT_ACCEPTED = {
    "code": "recovery_not_accepted",
    "message": "The password or the code is not correct.",
}


@dataclass
class RecoveryWorld:
    policy: PolicyWorld
    factors: list[dict[str, str]] = field(default_factory=list)
    fail_delete: bool = False
    verify_slot: int = 0
    sign_outs: list[str] = field(default_factory=list)
    other_user_id: UUID | None = None
    other_code: str | None = None

    def provider_user(self) -> dict[str, Any]:
        return {
            "id": str(self.policy.provider_id),
            "email": self.policy.email,
            "email_confirmed_at": "2026-01-01T00:00:00Z",
            "factors": list(self.factors),
        }

    def enroll_and_verify(self, *, slot: int = 0) -> list[str]:
        self.verify_slot = slot
        fid = str(uuid7())
        self.factors.append({"id": fid, "factor_type": "totp", "status": "unverified"})
        response = self.policy.client.post(
            f"/api/auth/mfa/factors/{fid}/verification",
            headers=self.policy.headers("aal1", slot),
            json={"code": "123456"},
        )
        assert response.status_code == 200, response.text
        return response.json()["recovery_codes"]


@pytest.fixture
def recovery_world(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> Any:
    world = policy_world
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    original_access = world.access
    world.access = lambda *args, **kwargs: original_access(
        *args, exp=world.clock + timedelta(hours=1), **kwargs
    )
    for mod in ("codes", "devices", "waits", "notices"):
        monkeypatch.setattr(
            f"app.systems.access.device_recovery.{mod}.utc_now", lambda: world.clock
        )
    rw = RecoveryWorld(policy=world)
    world.bucket_ids.extend(
        [
            rate_limit_fingerprint("mfa-account", str(world.actor_id), None),
            rate_limit_fingerprint("mfa-source", "testclient", None),
        ]
    )

    def _hook(request: httpx.Request) -> httpx.Response | None:
        path = request.url.path
        if request.method == "POST" and path == "/auth/v1/token":
            body = json.loads(request.content or b"{}")
            if request.url.params.get("grant_type") == "password":
                if body.get("password") != world.password:
                    return httpx.Response(400, json={"error_code": "invalid_credentials"})
                return httpx.Response(
                    200,
                    json={
                        "access_token": world.access("aal1", 4),
                        "refresh_token": "temp-refresh",
                        "expires_in": 600,
                        "user": rw.provider_user(),
                    },
                )
        if request.method == "POST" and path == "/auth/v1/logout":
            rw.sign_outs.append(request.url.params.get("scope", ""))
            return httpx.Response(204)
        if request.method == "GET" and path in (
            "/auth/v1/user",
            f"/auth/v1/admin/users/{world.provider_id}",
        ):
            return httpx.Response(200, json=rw.provider_user())
        if request.method == "GET" and path == f"/auth/v1/admin/users/{world.provider_id}/factors":
            return httpx.Response(200, json=list(rw.factors))
        if request.method == "DELETE" and (
            f"/admin/users/{world.provider_id}/factors/" in path
            or path.startswith("/auth/v1/factors/")
        ):
            if rw.fail_delete:
                return httpx.Response(503, json={"msg": "unavailable"})
            fid = path.rsplit("/", 1)[-1]
            rw.factors[:] = [item for item in rw.factors if item["id"] != fid]
            return httpx.Response(200, json={"id": fid})
        if request.method == "POST" and path.endswith("/verify"):
            fid = path.split("/")[-2]
            for item in rw.factors:
                if item["id"] == fid:
                    item["status"] = "verified"
            return httpx.Response(
                200,
                json={
                    "access_token": world.access("aal2", rw.verify_slot),
                    "refresh_token": "owned-test-refresh",
                    "expires_in": 600,
                    "user": rw.provider_user(),
                },
            )
        return None

    world.hook = _hook
    with Session(world.owner) as db:
        db.execute(delete(PlatformOperator).where(PlatformOperator.user_id == world.actor_id))
        db.commit()
    try:
        yield rw
    finally:
        world.hook = None
        with Session(world.owner) as db:
            db.execute(
                delete(IdentityRecoveryCode).where(
                    IdentityRecoveryCode.user_id.in_([world.actor_id, world.target_id])
                )
            )
            db.execute(
                delete(IdentityRecoveryWait).where(
                    IdentityRecoveryWait.user_id.in_([world.actor_id, world.target_id])
                )
            )
            db.execute(delete(PlatformOperator).where(PlatformOperator.user_id == world.actor_id))
            db.add(PlatformOperator(user_id=world.actor_id))
            db.commit()


def test_first_device_issues_codes_single_use_and_new_device_replaces_old_codes(
    recovery_world: RecoveryWorld, caplog: pytest.LogCaptureFixture
) -> None:
    rw = recovery_world
    world = rw.policy
    caplog.set_level(logging.INFO)
    first_codes = rw.enroll_and_verify(slot=0)
    assert len(first_codes) == 10
    assert len(set(first_codes)) == 10
    for item in first_codes:
        assert re.fullmatch(
            r"[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}",
            item,
        )

    status = world.client.get("/api/auth/mfa", headers=world.headers("aal2", 0))
    assert status.status_code == 200
    assert status.json()["recovery_codes_left"] == 10
    assert status.json()["recovery"] is None

    # A second device does not issue replacement codes.
    assert rw.enroll_and_verify(slot=0) is None

    # A-8: no plaintext code in DB or events.
    with Session(world.owner) as db:
        hashes = list(
            db.scalars(
                select(IdentityRecoveryCode.code_hash).where(
                    IdentityRecoveryCode.user_id == world.actor_id
                )
            )
        )
        assert len(hashes) == 10
        events = list(
            db.scalars(
                select(SecurityEvent).where(
                    SecurityEvent.subject_id == world.actor_id,
                    SecurityEvent.source == "identity.device_recovery",
                )
            )
        )
        serialized_events = json.dumps([e.event_metadata for e in events])
    for item in first_codes:
        compact = item.replace("-", "")
        assert all(item not in digest and compact not in digest for digest in hashes)
        assert item not in serialized_events and compact not in serialized_events
        assert item not in caplog.text and compact not in caplog.text

    # Use one code from an AAL1 session (slot 1): devices gone, other sessions ended, slot 1 lives.
    chosen = first_codes[0].lower().replace("-", " ")
    used = world.client.post(
        "/api/auth/mfa/recovery-code",
        headers=world.headers("aal1", 1),
        json={"password": world.password, "code": chosen},
    )
    assert used.status_code == 200, used.text
    assert used.json() == {"removed": True}
    assert used.headers["cache-control"] == "no-store"
    assert rw.factors == []
    assert "local" in rw.sign_outs
    assert world.client.get("/api/auth/me", headers=world.headers("aal1", 1)).status_code == 200
    for other_slot in (0, 2, 3):
        assert (
            world.client.get("/api/auth/me", headers=world.headers("aal1", other_slot)).status_code
            == 401
        )

    # Same code again fails with recovery_not_accepted.
    replay = world.client.post(
        "/api/auth/mfa/recovery-code",
        headers=world.headers("aal1", 1),
        json={"password": world.password, "code": first_codes[0]},
    )
    assert replay.status_code == 400
    assert replay.json()["detail"] == _NOT_ACCEPTED

    # New device replaces all old codes; old unused codes stop working.
    second_codes = rw.enroll_and_verify(slot=1)
    assert len(second_codes) == 10
    assert set(second_codes).isdisjoint(set(first_codes))
    old_unused = world.client.post(
        "/api/auth/mfa/recovery-code",
        headers=world.headers("aal1", 1),
        json={"password": world.password, "code": first_codes[1]},
    )
    assert old_unused.status_code == 400
    assert old_unused.json()["detail"] == _NOT_ACCEPTED


def test_concurrent_code_use_and_provider_failure_preserve_code(
    recovery_world: RecoveryWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    rw = recovery_world
    world = rw.policy
    issued = rw.enroll_and_verify(slot=0)

    # Provider failure during removal returns 503 and keeps the code usable.
    rw.fail_delete = True
    failed = world.client.post(
        "/api/auth/mfa/recovery-code",
        headers=world.headers("aal1", 1),
        json={"password": world.password, "code": issued[0]},
    )
    assert failed.status_code == 503
    with Session(world.owner) as db:
        assert (
            db.scalar(
                select(func.count())
                .select_from(IdentityRecoveryCode)
                .where(
                    IdentityRecoveryCode.user_id == world.actor_id,
                    IdentityRecoveryCode.used_at.is_(None),
                )
            )
            == 10
        )
    rw.fail_delete = False

    # Two concurrent uses of the same code: exactly one succeeds.
    barrier = Barrier(2)
    real_verify = recovery_codes.verify_password_only

    def _synced_verify(*args: Any, **kwargs: Any) -> Any:
        result = real_verify(*args, **kwargs)
        barrier.wait(timeout=10)
        return result

    monkeypatch.setattr(recovery_codes, "verify_password_only", _synced_verify)
    caller_a = TestClient(world.client.app, base_url=get_settings().public_origin)
    caller_b = TestClient(world.client.app, base_url=get_settings().public_origin)
    try:
        def _use(client: TestClient) -> tuple[int, object]:
            res = client.post(
                "/api/auth/mfa/recovery-code",
                headers=world.headers("aal1", 1),
                json={"password": world.password, "code": issued[0]},
            )
            return res.status_code, res.json()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = sorted(pool.map(_use, (caller_a, caller_b)), key=lambda item: item[0])
        assert [status for status, _ in results] == [200, 400]
        assert results[1][1]["detail"] == _NOT_ACCEPTED
    finally:
        caller_a.close()
        caller_b.close()


def test_wrong_inputs_share_answer_spend_both_budgets_and_rate_limit(
    recovery_world: RecoveryWorld,
) -> None:
    rw = recovery_world
    world = rw.policy
    issued = rw.enroll_and_verify(slot=0)
    other_code = "23456-789AB"
    with Session(world.owner) as db:
        db.add(
            IdentityRecoveryCode(
                user_id=world.target_id,
                code_hash=recovery_codes.hash_code(world.target_id, other_code),
            )
        )
        db.add(
            IdentityRecoveryCode(
                user_id=world.actor_id,
                code_hash=recovery_codes.hash_code(world.actor_id, "34567-89ABC"),
                used_at=world.clock - timedelta(minutes=5),
            )
        )
        db.commit()

    # 1 wrong password, 1 wrong code, 1 used code, 1 other person's code, 1 malformed -> same 400.
    attempts = [
        ("wrong-password", issued[0]),
        (world.password, "99999-99999"),
        (world.password, "34567-89ABC"),
        (world.password, other_code),
        (world.password, "bad-format"),
    ]
    for password, code in attempts:
        res = world.client.post(
            "/api/auth/mfa/recovery-code",
            headers=world.headers("aal1", 1),
            json={"password": password, "code": code},
        )
        assert res.status_code == 400, res.text
        assert res.json()["detail"] == _NOT_ACCEPTED

    with Session(world.owner) as db:
        mfa_bucket = db.get(
            IdentityRateLimitBucket,
            rate_limit_fingerprint("mfa-account", str(world.actor_id), None),
        )
        login_bucket = db.get(
            IdentityRateLimitBucket,
            rate_limit_fingerprint("login-account", world.email, None),
        )
        assert mfa_bucket is not None and mfa_bucket.attempt_count == 5
        assert login_bucket is not None and login_bucket.attempt_count == 5

    blocked = world.client.post(
        "/api/auth/mfa/recovery-code",
        headers=world.headers("aal1", 1),
        json={"password": world.password, "code": issued[0]},
    )
    assert blocked.status_code == 429
    assert int(blocked.headers["Retry-After"]) >= 1


def test_regenerate_codes_requires_aal2_and_password_and_replaces_old_codes(
    recovery_world: RecoveryWorld,
) -> None:
    rw = recovery_world
    world = rw.policy
    first = rw.enroll_and_verify(slot=0)

    aal1_denied = world.client.post(
        "/api/auth/mfa/recovery-codes",
        headers=world.headers("aal1", 0),
        json={"password": world.password},
    )
    assert aal1_denied.status_code == 403
    assert aal1_denied.json()["detail"]["code"] == "mfa_required"

    wrong_pw = world.client.post(
        "/api/auth/mfa/recovery-codes",
        headers=world.headers("aal2", 0),
        json={"password": "wrong-password"},
    )
    assert wrong_pw.status_code == 403
    assert wrong_pw.json()["detail"] == {
        "code": "password_incorrect",
        "message": "The password is not correct.",
    }

    regenerated = world.client.post(
        "/api/auth/mfa/recovery-codes",
        headers=world.headers("aal2", 0),
        json={"password": world.password},
    )
    assert regenerated.status_code == 200, regenerated.text
    second = regenerated.json()["recovery_codes"]
    assert len(second) == 10 and set(second).isdisjoint(set(first))

    old = world.client.post(
        "/api/auth/mfa/recovery-code",
        headers=world.headers("aal1", 1),
        json={"password": world.password, "code": first[0]},
    )
    assert old.status_code == 400 and old.json()["detail"] == _NOT_ACCEPTED


def test_server_admin_can_use_recovery_code(recovery_world: RecoveryWorld) -> None:
    rw = recovery_world
    world = rw.policy
    with Session(world.owner) as db:
        db.add(PlatformOperator(user_id=world.actor_id))
        db.commit()
    issued = rw.enroll_and_verify(slot=0)
    used = world.client.post(
        "/api/auth/mfa/recovery-code",
        headers=world.headers("aal1", 1),
        json={"password": world.password, "code": issued[0]},
    )
    assert used.status_code == 200 and used.json() == {"removed": True}
    assert rw.factors == []


def test_on_premise_returns_404_and_null_fields(
    recovery_world: RecoveryWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    rw = recovery_world
    world = rw.policy
    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    assert rw.enroll_and_verify(slot=0) is None
    status = world.client.get("/api/auth/mfa", headers=world.headers("aal2", 0)).json()
    assert status["recovery_codes_left"] is None and status["recovery"] is None
    assert world.client.get("/api/auth/me", headers=world.headers("aal2", 0)).json()[
        "device_recovery_at"
    ] is None
    for path, body in (
        ("/api/auth/mfa/recovery-codes", {"password": world.password}),
        ("/api/auth/mfa/recovery-code", {"password": world.password, "code": "23456-789AB"}),
        ("/api/auth/mfa/lost-device", {"password": world.password}),
        ("/api/auth/mfa/lost-device/confirm", {"token_hash": "a" * 56}),
        ("/api/auth/mfa/lost-device/stop", None),
    ):
        res = world.client.post(path, headers=world.headers("aal2", 0), json=body)
        assert res.status_code == 404, f"{path}: {res.status_code}"


def test_unused_codes_are_deleted_when_last_device_removed_by_code_or_unenroll(
    recovery_world: RecoveryWorld,
) -> None:
    # Break: redeeming a recovery code or unenrolling the last verified factor leaves unused codes
    # in identity_recovery_codes (and an open wait on unenroll).
    from app.systems.access.device_recovery.models import IdentityRecoveryWait

    rw = recovery_world
    world = rw.policy
    codes = rw.enroll_and_verify(slot=0)

    # Path 1: redeem one recovery code -> all 10 rows deleted, recovery_codes_left == 0.
    used = world.client.post(
        "/api/auth/mfa/recovery-code",
        headers=world.headers("aal1", 1),
        json={"password": world.password, "code": codes[0]},
    )
    assert used.status_code == 200, used.text
    status_after_code = world.client.get("/api/auth/mfa", headers=world.headers("aal1", 1))
    assert status_after_code.status_code == 200
    assert status_after_code.json()["recovery_codes_left"] == 0
    with Session(world.owner) as db:
        left = list(
            db.scalars(
                select(IdentityRecoveryCode).where(IdentityRecoveryCode.user_id == world.actor_id)
            )
        )
        assert left == []

    # Path 2: enroll a fresh device, open a wait, unenroll last factor -> codes/wait cleared.
    rw.enroll_and_verify(slot=1)
    factor_id = rw.factors[0]["id"]
    with Session(world.owner) as db:
        db.add(
            IdentityRecoveryWait(
                user_id=world.actor_id,
                state="sent",
                requested_at=world.clock,
            )
        )
        db.commit()
    removed = world.client.delete(
        f"/api/auth/mfa/factors/{factor_id}",
        headers=world.headers("aal2", 1),
    )
    assert removed.status_code == 204, removed.text
    with Session(world.owner) as db:
        left = list(
            db.scalars(
                select(IdentityRecoveryCode).where(IdentityRecoveryCode.user_id == world.actor_id)
            )
        )
        assert left == []
        wait = db.scalars(
            select(IdentityRecoveryWait).where(IdentityRecoveryWait.user_id == world.actor_id)
        ).one()
        assert (wait.state, wait.end_reason) == ("stopped", "device_removed")
