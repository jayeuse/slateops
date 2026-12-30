"""PostgreSQL integration tests for ``/api/server/accounts`` routes."""

from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from threading import Barrier
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, event, insert, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import CurrentIdentity
from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.database.session import AuditSession, get_engine
from app.systems.access.device_recovery.models import IdentityRecoveryWait
from app.systems.access.identity.models import IdentityMfaObservation, IdentitySession
from app.systems.access.users.models import Membership, PlatformOperator, User, UserStatus
from app.systems.manage.audit.models import AuditLog, SecurityEvent
from app.systems.manage.licensing.models import AccountLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.sandbox.lifecycle.exceptions import LifecycleInvalidCredentials
from app.systems.server import account_records
from app.systems.server.license_schemas import AccountLicenseUpdate
from tests.auth.session_policy_support import PolicyWorld
from tests.conftest import create_member, create_organization

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration


@contextmanager
def _without_membership(world: PolicyWorld):
    with Session(world.owner) as db:
        saved = (
            db.execute(select(Membership.__table__).where(Membership.user_id == world.actor_id))
            .mappings()
            .one()
        )
        db.execute(delete(Membership).where(Membership.id == saved["id"]))
        db.commit()
    try:
        yield
    finally:
        with Session(world.owner) as db:
            db.execute(insert(Membership.__table__).values(**saved))
            db.commit()


def _cloud_headers(world: PolicyWorld, monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    world.factor_status = "verified"

    class _PasswordStub:
        def __init__(self, _db: Session) -> None:
            pass

        def verify_password(self, _email: str, password: str) -> UUID:
            if password != world.password:
                raise LifecycleInvalidCredentials("bad")
            return world.actor_id

    monkeypatch.setattr(account_records, "ProviderPasswordGrantClient", _PasswordStub)
    return world.headers("aal2")


def _cleanup(
    world: PolicyWorld,
    *,
    user_ids: list[UUID],
    org_ids: list[UUID],
    license_ids: Sequence[UUID] = (),
) -> None:
    forget_cached_state()
    with Session(world.owner) as db:
        if user_ids:
            db.execute(delete(SecurityEvent).where(SecurityEvent.subject_id.in_(user_ids)))
            db.execute(
                delete(AuditLog).where(
                    AuditLog.entity_id.in_([*user_ids, *license_ids]),
                )
            )
            db.execute(delete(AccountLicense).where(AccountLicense.user_id.in_(user_ids)))
            db.execute(delete(IdentitySession).where(IdentitySession.user_id.in_(user_ids)))
            db.execute(
                delete(IdentityMfaObservation).where(IdentityMfaObservation.user_id.in_(user_ids))
            )
        if org_ids:
            db.execute(delete(AuditLog).where(AuditLog.org_id.in_(org_ids)))
            db.execute(delete(Membership).where(Membership.org_id.in_(org_ids)))
            db.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id.in_(org_ids)))
        if user_ids:
            db.execute(delete(Membership).where(Membership.user_id.in_(user_ids)))
            db.execute(delete(User).where(User.id.in_(user_ids)))
        db.commit()


def test_list_accounts_filters_sorts_excludes_admin_and_uses_fixed_queries(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: list leaks server admin or deleted accounts, mis-filters effective level, or N+1s.
    headers = _cloud_headers(policy_world, monkeypatch)
    today = utc_now().date()
    user_ids: list[UUID] = []
    org_ids: list[UUID] = []
    with Session(policy_world.owner) as db:
        free_user = User(
            id=uuid7(),
            email=f"alpha-{uuid7().hex[:6]}@example.test",
            username=f"alpha_{uuid7().hex[:6]}",
            display_name="Alpha Owner",
            status=UserStatus.ACTIVE.value,
        )
        office_user = User(
            id=uuid7(),
            email=f"bravo-{uuid7().hex[:6]}@example.test",
            username=f"bravo_{uuid7().hex[:6]}",
            display_name="Bravo Office",
            status=UserStatus.ACTIVE.value,
        )
        ended_user = User(
            id=uuid7(),
            email=f"charlie-{uuid7().hex[:6]}@example.test",
            username=f"charlie_{uuid7().hex[:6]}",
            display_name="Charlie Ended",
            status=UserStatus.DISABLED.value,
        )
        deleted_user = User(
            id=uuid7(),
            email=f"deleted-{uuid7().hex[:6]}@example.test",
            username=f"deleted_{uuid7().hex[:6]}",
            status=UserStatus.ACTIVE.value,
            is_deleted=True,
            deleted_at=utc_now(),
        )
        db.add_all([free_user, office_user, ended_user, deleted_user])
        db.flush()
        user_ids.extend([free_user.id, office_user.id, ended_user.id, deleted_user.id])

        org = create_organization(db, display_name="Alpha Org", owner_user_id=free_user.id)
        org_ids.append(org.id)
        create_member(db, org, "admin", user=free_user)
        guest, _ = create_member(
            db,
            org,
            "guest",
            sponsor_user_id=free_user.id,
            expires_at=datetime.now(UTC) + timedelta(days=30),
        )
        user_ids.append(guest.id)

        db.add(
            AccountLicense(
                user_id=office_user.id,
                level="office",
                starts=today - timedelta(days=10),
                ends=today + timedelta(days=30),
                own_limits={"seats": 40},
                revision=1,
            )
        )
        db.add(
            AccountLicense(
                user_id=ended_user.id,
                level="headquarters",
                starts=today - timedelta(days=100),
                ends=today - timedelta(days=45),
                own_limits={},
                revision=1,
            )
        )
        db.add(
            IdentityMfaObservation(
                user_id=office_user.id,
                last_sign_in_at=datetime(2026, 5, 1, tzinfo=UTC),
            )
        )
        db.commit()

    try:
        with _without_membership(policy_world):
            all_resp = policy_world.client.get("/api/server/accounts?limit=100", headers=headers)
            assert all_resp.status_code == 200, all_resp.text
            assert all_resp.headers["cache-control"] == "no-store"
            by_id = {row["id"]: row for row in all_resp.json()["items"]}
            assert str(policy_world.actor_id) not in by_id
            assert str(user_ids[3]) not in by_id
            assert by_id[str(user_ids[0])]["level"] == "free"
            assert by_id[str(user_ids[0])]["own_organization"] == {
                "id": str(org_ids[0]),
                "name": "Alpha Org",
                "people": 1,
            }
            assert by_id[str(user_ids[1])]["level"] == "office"
            assert by_id[str(user_ids[1])]["license"]["own_limits"] == {"seats": 40}
            assert by_id[str(user_ids[2])]["level"] == "free"
            assert by_id[str(user_ids[2])]["license"]["phase"] == "ended"

            office_only = policy_world.client.get(
                "/api/server/accounts?level=office", headers=headers
            )
            assert office_only.status_code == 200
            assert str(user_ids[1]) in {row["id"] for row in office_only.json()["items"]}
            assert str(user_ids[2]) not in {row["id"] for row in office_only.json()["items"]}

            disabled_only = policy_world.client.get(
                "/api/server/accounts?status=disabled", headers=headers
            )
            assert disabled_only.status_code == 200
            assert {row["id"] for row in disabled_only.json()["items"]} == {str(user_ids[2])}

            searched = policy_world.client.get(
                "/api/server/accounts?search=Bravo%20Office", headers=headers
            )
            assert searched.status_code == 200
            assert [row["id"] for row in searched.json()["items"]] == [str(user_ids[1])]

            counts: list[int] = []
            for limit in (1, 100):
                seen = 0

                def _count(_conn, _cursor, _stmt, _params, _context, _many) -> None:
                    nonlocal seen
                    seen += 1

                engine = get_engine()
                event.listen(engine, "before_cursor_execute", _count)
                try:
                    resp = policy_world.client.get(
                        f"/api/server/accounts?limit={limit}&sort_by=last_sign_in_at&sort_order=desc",
                        headers=headers,
                    )
                    assert resp.status_code == 200
                finally:
                    event.remove(engine, "before_cursor_execute", _count)
                counts.append(seen)
            assert counts[1] <= counts[0] + 1
    finally:
        _cleanup(policy_world, user_ids=user_ids, org_ids=org_ids)


def test_license_create_update_delete_and_audit_trail(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: license mutations skip revision checks, soft delete, or audit/security events (P7).
    headers = _cloud_headers(policy_world, monkeypatch)
    today = utc_now().date()
    user_ids: list[UUID] = []
    license_ids: list[UUID] = []
    with Session(policy_world.owner) as db:
        target = User(
            id=uuid7(),
            email=f"lic-{uuid7().hex[:6]}@example.test",
            username=f"lic_{uuid7().hex[:6]}",
            status=UserStatus.ACTIVE.value,
        )
        db.add(target)
        db.commit()
        user_ids.append(target.id)

    try:
        with _without_membership(policy_world):
            created = policy_world.client.put(
                f"/api/server/accounts/{user_ids[0]}/license",
                headers=headers,
                json={
                    "level": "office",
                    "starts": str(today),
                    "ends": str(today + timedelta(days=30)),
                    "own_limits": {"seats": 40},
                    "revision": None,
                    "password": policy_world.password,
                },
            )
            assert created.status_code == 200, created.text
            assert created.json()["revision"] == 1
            assert created.json()["phase"] == "active"

            stale = policy_world.client.put(
                f"/api/server/accounts/{user_ids[0]}/license",
                headers=headers,
                json={
                    "level": "headquarters",
                    "starts": str(today),
                    "ends": str(today + timedelta(days=60)),
                    "own_limits": {},
                    "revision": None,
                    "password": policy_world.password,
                },
            )
            assert stale.status_code == 409
            assert stale.json()["detail"]["code"] == "stale_revision"

            updated = policy_world.client.put(
                f"/api/server/accounts/{user_ids[0]}/license",
                headers=headers,
                json={
                    "level": "headquarters",
                    "starts": str(today),
                    "ends": str(today + timedelta(days=60)),
                    "own_limits": {},
                    "revision": 1,
                    "password": policy_world.password,
                },
            )
            assert updated.status_code == 200, updated.text
            assert updated.json()["revision"] == 2
            assert updated.json()["level"] == "headquarters"

            ended = policy_world.client.request(
                "DELETE",
                f"/api/server/accounts/{user_ids[0]}/license",
                headers=headers,
                json={"revision": 2, "password": policy_world.password},
            )
            assert ended.status_code == 204
            assert ended.headers["cache-control"] == "no-store"

        with Session(policy_world.owner) as db:
            rows = list(
                db.scalars(select(AccountLicense).where(AccountLicense.user_id == user_ids[0]))
            )
            assert len(rows) == 1
            license_ids.append(rows[0].id)
            assert rows[0].is_deleted is True
            assert rows[0].revision == 3

            audits = list(
                db.scalars(
                    select(AuditLog).where(
                        AuditLog.entity_type == "account_licenses",
                        AuditLog.entity_id == rows[0].id,
                    )
                )
            )
            assert len(audits) == 3
            assert {entry.performed_by for entry in audits} == {policy_world.actor_id}
            assert {entry.org_id for entry in audits} == {None}

            events = list(
                db.scalars(
                    select(SecurityEvent).where(
                        SecurityEvent.subject_id == user_ids[0],
                        SecurityEvent.event_type.in_(
                            ("server.account_license_changed", "server.account_license_ended")
                        ),
                    )
                )
            )
            assert len(events) == 3
            assert {event.actor_id for event in events} == {policy_world.actor_id}
    finally:
        _cleanup(policy_world, user_ids=user_ids, org_ids=[], license_ids=license_ids)


def test_concurrent_license_create_allows_only_one_live_row(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: two concurrent creates produce two live account_licenses rows or unhandled 500.
    _cloud_headers(policy_world, monkeypatch)
    today = utc_now().date()
    user_ids: list[UUID] = []
    license_ids: list[UUID] = []
    with Session(policy_world.owner) as db:
        target = User(
            id=uuid7(),
            email=f"race-{uuid7().hex[:6]}@example.test",
            username=f"race_{uuid7().hex[:6]}",
            status=UserStatus.ACTIVE.value,
        )
        db.add(target)
        db.commit()
        user_ids.append(target.id)

    payload = AccountLicenseUpdate(
        level="office",
        starts=today,
        ends=today + timedelta(days=30),
        own_limits={},
        revision=None,
        password=policy_world.password,
    )
    barrier = Barrier(2, timeout=15)

    def _run() -> int:
        with AuditSession(get_engine()) as db:
            barrier.wait()
            try:
                actor = db.get(User, policy_world.actor_id)
                assert actor is not None
                identity = CurrentIdentity(
                    actor, policy_world.session_ids[0], False, False, "aal2"
                )
                account_records.set_account_license(db, identity, user_ids[0], payload)
                return 200
            except HTTPException as error:
                return error.status_code

    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = sorted(pool.map(lambda _i: _run(), range(2)))
        assert statuses == [200, 409]
        with Session(policy_world.owner) as db:
            rows = list(
                db.scalars(
                    select(AccountLicense).where(
                        AccountLicense.user_id == user_ids[0],
                        AccountLicense.is_deleted.is_(False),
                    )
                )
            )
            assert len(rows) == 1
            license_ids.append(rows[0].id)
    finally:
        _cleanup(policy_world, user_ids=user_ids, org_ids=[], license_ids=license_ids)


def test_disable_enable_and_end_sessions_and_owner_and_admin_refusals(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: disable skips owner guard, session revocation, or provider sign-out queue (O3, R15).
    headers = _cloud_headers(policy_world, monkeypatch)
    user_ids: list[UUID] = []
    org_ids: list[UUID] = []
    now = utc_now()
    with Session(policy_world.owner) as db:
        owner = User(
            id=uuid7(),
            email=f"own-{uuid7().hex[:6]}@example.test",
            username=f"own_{uuid7().hex[:6]}",
            status=UserStatus.ACTIVE.value,
        )
        member = User(
            id=uuid7(),
            email=f"mem-{uuid7().hex[:6]}@example.test",
            username=f"mem_{uuid7().hex[:6]}",
            status=UserStatus.ACTIVE.value,
        )
        db.add_all([owner, member])
        db.flush()
        user_ids.extend([owner.id, member.id])
        org = create_organization(db, display_name="Owned Org", owner_user_id=owner.id)
        org_ids.append(org.id)
        create_member(db, org, "admin", user=owner)
        session_row = IdentitySession(
            user_id=member.id,
            provider_user_id=uuid7(),
            provider_session_id=uuid7(),
            provider_refresh_token_encrypted="encrypted-refresh",
            refresh_token_digest=uuid7().hex * 2,
            csrf_token_digest=uuid7().hex * 2,
            expires_at=now + timedelta(hours=4),
        )
        db.add(session_row)
        wait = IdentityRecoveryWait(user_id=member.id, state="sent")
        db.add(wait)
        db.commit()
        session_id, wait_id = session_row.id, wait.id

    try:
        with _without_membership(policy_world):
            self_refused = policy_world.client.post(
                f"/api/server/accounts/{policy_world.actor_id}/disable",
                headers=headers,
                json={"password": policy_world.password, "reason": "Self test"},
            )
            assert self_refused.status_code == 404

            owner_refused = policy_world.client.post(
                f"/api/server/accounts/{user_ids[0]}/disable",
                headers=headers,
                json={"password": policy_world.password, "reason": "Policy"},
            )
            assert owner_refused.status_code == 409
            assert owner_refused.json()["detail"]["code"] == "account_owns_organization"

            disabled = policy_world.client.post(
                f"/api/server/accounts/{user_ids[1]}/disable",
                headers=headers,
                json={"password": policy_world.password, "reason": "Security review"},
            )
            assert disabled.status_code == 200, disabled.text
            assert disabled.json() == {
                "id": str(user_ids[1]),
                "status": "disabled",
                "revoked_sessions": 1,
            }

            with Session(policy_world.owner) as db:
                reloaded_session = db.get(IdentitySession, session_id)
                assert reloaded_session is not None
                assert reloaded_session.revoked_at is not None
                assert reloaded_session.provider_signout_pending_at is not None
                reloaded_member = db.get(User, user_ids[1])
                assert reloaded_member is not None and reloaded_member.status == "disabled"
                stopped = db.get(IdentityRecoveryWait, wait_id)
                assert stopped is not None
                assert (stopped.state, stopped.end_reason) == ("stopped", "account_disabled")

            enabled = policy_world.client.post(
                f"/api/server/accounts/{user_ids[1]}/enable",
                headers=headers,
                json={"password": policy_world.password},
            )
            assert enabled.status_code == 200, enabled.text
            assert enabled.json() == {
                "id": str(user_ids[1]),
                "status": "active",
                "revoked_sessions": 0,
            }

            with Session(policy_world.owner) as db:
                second = IdentitySession(
                    user_id=user_ids[1],
                    provider_user_id=uuid7(),
                    provider_session_id=uuid7(),
                    provider_refresh_token_encrypted="encrypted-refresh-2",
                    refresh_token_digest=uuid7().hex * 2,
                    csrf_token_digest=uuid7().hex * 2,
                    expires_at=now + timedelta(hours=4),
                )
                db.add(second)
                db.commit()

            ended = policy_world.client.post(
                f"/api/server/accounts/{user_ids[1]}/end-sessions",
                headers=headers,
                json={"password": policy_world.password},
            )
            assert ended.status_code == 200, ended.text
            assert ended.json() == {"id": str(user_ids[1]), "revoked_sessions": 1}
            with Session(policy_world.owner) as db:
                assert (
                    db.scalar(
                        select(PlatformOperator.id).where(
                            PlatformOperator.user_id == policy_world.actor_id
                        )
                    )
                    is not None
                )
    finally:
        _cleanup(policy_world, user_ids=user_ids, org_ids=org_ids)


def test_disabling_an_account_ends_the_ownership_offers_it_has(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: an offer outlives a disabled account and works again after enable.
    headers = _cloud_headers(policy_world, monkeypatch)
    expires_at = utc_now() + timedelta(days=5)
    user_ids: list[UUID] = []
    org_ids: list[UUID] = []
    with Session(policy_world.owner) as db:
        first = create_organization(db, display_name="Offered Org")
        second = create_organization(db, display_name="Other Offered Org")
        candidate, offered = create_member(db, first, "member")
        create_member(db, second, "member", user=candidate)
        other, other_offer = create_member(db, second, "member")
        offered.owner_offer_expires_at = expires_at
        other_offer.owner_offer_expires_at = expires_at
        user_ids.extend([candidate.id, other.id])
        org_ids.extend([first.id, second.id])
        db.commit()
        candidate_id, offered_id, other_offer_id = candidate.id, offered.id, other_offer.id

    try:
        with _without_membership(policy_world):
            for action, body in (
                ("disable", {"password": policy_world.password, "reason": "Security review"}),
                ("enable", {"password": policy_world.password}),
            ):
                answer = policy_world.client.post(
                    f"/api/server/accounts/{candidate_id}/{action}", headers=headers, json=body
                )
                assert answer.status_code == 200, answer.text
                with Session(policy_world.owner) as db:
                    ended = db.get(Membership, offered_id)
                    kept = db.get(Membership, other_offer_id)
                    assert ended is not None and ended.owner_offer_expires_at is None
                    assert kept is not None and kept.owner_offer_expires_at == expires_at
    finally:
        _cleanup(policy_world, user_ids=user_ids, org_ids=org_ids)


def test_an_account_with_an_open_invitation_cannot_be_disabled(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: disable and then enable makes an account active that never accepted.
    headers = _cloud_headers(policy_world, monkeypatch)
    with Session(policy_world.owner) as db:
        invited = User(
            id=uuid7(),
            email=f"pend-{uuid7().hex[:6]}@example.test",
            username=f"pend_{uuid7().hex[:6]}",
            status=UserStatus.PENDING.value,
        )
        db.add(invited)
        db.commit()
        invited_id = invited.id
    try:
        with _without_membership(policy_world):
            refused = policy_world.client.post(
                f"/api/server/accounts/{invited_id}/disable",
                headers=headers,
                json={"password": policy_world.password, "reason": "Policy"},
            )
        assert refused.status_code == 409
        assert refused.json()["detail"]["code"] == "account_pending"
        with Session(policy_world.owner) as db:
            kept = db.get(User, invited_id)
            assert kept is not None and kept.status == "pending"
    finally:
        _cleanup(policy_world, user_ids=[invited_id], org_ids=[])


def test_a_session_that_ends_during_the_password_check_changes_nothing(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: a change is saved for a session that was ended while the provider answered.
    headers = _cloud_headers(policy_world, monkeypatch)

    def _set_revoked(moment: datetime | None) -> None:
        with Session(policy_world.owner) as db:
            row = db.get(IdentitySession, policy_world.session_ids[0])
            assert row is not None
            row.revoked_at = moment
            db.commit()

    class _SlowPassword:
        def __init__(self, _db: Session) -> None:
            pass

        def verify_password(self, _email: str, _password: str) -> UUID:
            _set_revoked(utc_now())
            return policy_world.actor_id

    monkeypatch.setattr(account_records, "ProviderPasswordGrantClient", _SlowPassword)
    today = utc_now().date()
    with Session(policy_world.owner) as db:
        target = User(
            id=uuid7(),
            email=f"late-{uuid7().hex[:6]}@example.test",
            username=f"late_{uuid7().hex[:6]}",
            status=UserStatus.ACTIVE.value,
        )
        db.add(target)
        db.commit()
        target_id = target.id
    try:
        with _without_membership(policy_world):
            refused = policy_world.client.put(
                f"/api/server/accounts/{target_id}/license",
                headers=headers,
                json={
                    "level": "office", "starts": str(today), "ends": str(today),
                    "own_limits": {}, "revision": None, "password": policy_world.password,
                },
            )
        assert refused.status_code == 401
        with Session(policy_world.owner) as db:
            assert db.scalar(
                select(AccountLicense.id).where(AccountLicense.user_id == target_id)
            ) is None
    finally:
        _set_revoked(None)
        _cleanup(policy_world, user_ids=[target_id], org_ids=[])
