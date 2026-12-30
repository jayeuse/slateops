"""PostgreSQL integration tests for cloud registration edge behaviors."""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.systems.access.registration import service, worker
from app.systems.access.registration.models import AccountRegistration, RegistrationCode
from app.systems.access.users.models import Membership, User, UserStatus
from tests.auth.test_registration_integration import (
    PASSWORD,
    TERMS_VERSION,
    FakeGoTrue,
    RegEnv,
    reg_env,
)
from tests.conftest import create_organization
from tests.race_support import WAIT

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration
_FIXTURE = reg_env


def _unique_ip() -> str:
    raw = uuid4().bytes
    return f"198.18.{raw[0]}.{raw[1]}"


def _new_email(env: RegEnv, label: str = "edge") -> str:
    email = f"{label}-{uuid4().hex[:12]}@example.test"
    env.emails.append(email)
    return email


def test_pending_invitee_registration_activates_same_account_and_keeps_invite_waiting(
    reg_env: RegEnv,
) -> None:
    # Break: registering an invited address creates a duplicate user or accepts the invitation.
    reg_env.set_policy(mode="open")
    email = _new_email(reg_env, "invited")
    with Session(reg_env.owner) as db:
        org = create_organization(db, display_name="Waiting Org")
        reg_env.extra_org_ids.append(org.id)
        pending = User(
            id=uuid4(),
            email=email,
            username=f"inv_{uuid4().hex[:10]}",
            display_name="Old Name",
            status=UserStatus.PENDING.value,
        )
        db.add(pending)
        db.flush()
        reg_env.extra_user_ids.append(pending.id)
        membership = Membership(
            org_id=org.id,
            user_id=pending.id,
            role="member",
            status=UserStatus.PENDING.value,
            provider_invitation_operation_id=uuid7(),
            invitation_sent_at=utc_now(),
        )
        db.add(membership)
        db.commit()
        pending_id, membership_id = pending.id, membership.id

    reg_resp = reg_env.client_from(_unique_ip()).post(
        "/api/auth/registration",
        json={"email": email, "name": "Typed Full Name", "terms_version": TERMS_VERSION},
    )
    assert reg_resp.status_code == 202
    worker.process_account_registrations(reg_env.db_factory, reg_env.provider_client, lambda: False)

    done = reg_env.client.post(
        "/api/auth/invitations/complete",
        json={"token_hash": reg_env.provider.latest_token(email), "password": PASSWORD},
    )
    assert done.status_code == 204

    with Session(reg_env.owner) as db:
        account = db.get(User, pending_id)
        assert account is not None
        assert account.status == UserStatus.ACTIVE.value
        assert account.display_name == "Typed Full Name"
        assert account.terms_version == TERMS_VERSION
        assert account.terms_accepted_at is not None
        assert account.supabase_user_id is not None
        invite = db.get(Membership, membership_id)
        assert invite is not None and invite.status == UserStatus.PENDING.value
        assert (
            db.scalar(select(AccountRegistration).where(AccountRegistration.email == email)) is None
        )


def test_two_people_with_same_name_receive_numbered_username(reg_env: RegEnv) -> None:
    # Break: second registrant collides with the first username instead of receiving -2.
    reg_env.set_policy(mode="open")
    email_one = _new_email(reg_env, "dup-one")
    email_two = _new_email(reg_env, "dup-two")
    for email in (email_one, email_two):
        resp = reg_env.client_from(_unique_ip()).post(
            "/api/auth/registration",
            json={"email": email, "name": "Grace Hopper", "terms_version": TERMS_VERSION},
        )
        assert resp.status_code == 202
    worker.process_account_registrations(reg_env.db_factory, reg_env.provider_client, lambda: False)
    for email in (email_one, email_two):
        done = reg_env.client.post(
            "/api/auth/invitations/complete",
            json={"token_hash": reg_env.provider.latest_token(email), "password": PASSWORD},
        )
        assert done.status_code == 204

    with Session(reg_env.owner) as db:
        first = db.scalar(select(User).where(User.email == email_one))
        second = db.scalar(select(User).where(User.email == email_two))
        assert first is not None and first.username == "grace-hopper"
        assert second is not None and second.username == "grace-hopper-2"


def test_code_used_count_increments_once_and_reused_link_is_refused(
    reg_env: RegEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: completing a coded registration misses used_count or a replay counts twice.
    reg_env.set_policy(mode="code")
    code, code_id = reg_env.make_code(max_uses=5, used_count=0)
    email = _new_email(reg_env, "coded")
    reusable = FakeGoTrue(reusable_tokens=True)
    reusable_client = reusable.client()
    monkeypatch.setattr(
        "app.systems.access.auth.router.get_supabase_auth_client", lambda: reusable_client
    )

    resp = reg_env.client_from(_unique_ip()).post(
        "/api/auth/registration",
        json={"email": email, "name": "Code User", "code": code, "terms_version": TERMS_VERSION},
    )
    assert resp.status_code == 202
    worker.process_account_registrations(reg_env.db_factory, reusable_client, lambda: False)
    token = reusable.latest_token(email)

    first = reg_env.client.post(
        "/api/auth/invitations/complete", json={"token_hash": token, "password": PASSWORD}
    )
    assert first.status_code == 204
    second = reg_env.client.post(
        "/api/auth/invitations/complete", json={"token_hash": token, "password": PASSWORD}
    )
    assert second.status_code == 400

    with Session(reg_env.owner) as db:
        code_row = db.get(RegistrationCode, code_id)
        assert code_row is not None and code_row.used_count == 1


def test_concurrent_requests_for_same_new_address_keep_one_row_and_both_return_202(
    reg_env: RegEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: concurrent inserts for one email fail with 500 or store two rows.
    # Rate limits are disabled so both callers reach the uq_account_registrations_email path.
    reg_env.set_policy(mode="open")
    email = _new_email(reg_env, "race-same")
    monkeypatch.setattr(
        "app.systems.access.registration.router.anonymous_rate_limits_enabled", lambda: False
    )
    barrier = threading.Barrier(2)
    seen = threading.local()
    real_append = service.append_security_event

    def sync_first_insert(db: Session, payload, *, org_id=None):
        if not getattr(seen, "synced", False):
            seen.synced = True
            barrier.wait(timeout=WAIT)
        return real_append(db, payload, org_id=org_id)

    monkeypatch.setattr(service, "append_security_event", sync_first_insert)

    def submit(_index: int) -> int:
        return (
            reg_env.client_from(_unique_ip())
            .post(
                "/api/auth/registration",
                json={"email": email, "name": "Same Address", "terms_version": TERMS_VERSION},
            )
            .status_code
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses = list(pool.map(submit, range(2)))

    assert statuses == [202, 202]
    with Session(reg_env.owner) as db:
        count = db.scalar(
            select(func.count(AccountRegistration.id)).where(AccountRegistration.email == email)
        )
        assert count == 1


def test_two_processes_never_remove_the_sign_in_account_of_a_newer_link(
    reg_env: RegEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: two API processes send at once, and the older round deletes the account that the
    # newer link of the same address needs.
    reg_env.set_policy(mode="open")
    email = _new_email(reg_env, "two-processes")
    assert (
        reg_env.client.post(
            "/api/auth/registration",
            json={"email": email, "name": "Two Tabs", "terms_version": TERMS_VERSION},
        ).status_code
        == 202
    )
    monkeypatch.setattr(worker, "get_engine", lambda: reg_env.runtime)
    monkeypatch.setattr(worker, "get_supabase_auth_client", lambda: reg_env.provider_client)
    monkeypatch.setattr(worker, "assert_provider_instance", lambda *_a, **_kw: None)
    monkeypatch.setattr(worker, "instance_target_for_process", lambda *_a, **_kw: None)
    monkeypatch.setattr(worker, "_POLL_SECONDS", 1)
    first_inside, release = threading.Event(), threading.Event()
    real_clear = worker.clear_unfinished_accounts

    def hold_first_round(*args: Any, **kwargs: Any) -> None:
        if not first_inside.is_set():
            first_inside.set()
            assert release.wait(WAIT)
        real_clear(*args, **kwargs)

    monkeypatch.setattr(worker, "clear_unfinished_accounts", hold_first_round)
    first, second = (worker.AccountEmailsWorker(get_settings()) for _ in range(2))

    with ThreadPoolExecutor(max_workers=1) as pool:
        older_round = pool.submit(first.run_once)
        try:
            assert first_inside.wait(WAIT)
            newest = uuid7()
            with Session(reg_env.owner) as db:
                row = db.scalar(
                    select(AccountRegistration).where(AccountRegistration.email == email)
                )
                assert row is not None
                row.provider_operation_id = newest
                row.next_attempt_at = utc_now()
                db.commit()
            second.run_once()
        finally:
            release.set()
        older_round.result(timeout=WAIT)
    second.run_once()

    [account] = [user for user in reg_env.provider.users.values() if user.email == email]
    assert account.app_metadata["slateops_invitation_operation_id"] == str(newest)
    assert account.invite_tokens
    with Session(reg_env.owner) as db:
        row = db.scalar(select(AccountRegistration).where(AccountRegistration.email == email))
        assert row is not None and row.sent_at is not None
        assert row.supabase_user_id == account.id


def test_a_round_ends_when_its_sender_lock_is_lost(
    reg_env: RegEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: a round goes on beside the round of another process after its connection ended.
    monkeypatch.setattr(worker, "get_engine", lambda: reg_env.runtime)
    stop = threading.Event()
    with worker.only_sender(stop) as held:
        assert held()
        with reg_env.runtime.connect() as other:
            assert other.scalar(
                text(
                    "SELECT pg_terminate_backend(pid) FROM pg_locks "
                    "WHERE locktype = 'advisory' AND granted AND pid <> pg_backend_pid()"
                )
            )
        assert not held()
        with worker.only_sender(stop) as next_held:
            assert next_held()
        assert not held()
