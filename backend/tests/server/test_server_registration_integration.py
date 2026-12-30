"""PostgreSQL integration tests for ``/api/server/registration`` routes (A-9, A-10)."""

from contextlib import contextmanager
from datetime import timedelta
from uuid import UUID

import pytest
from sqlalchemy import delete, insert, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.systems.access.registration import codes
from app.systems.access.registration.models import RegistrationCode
from app.systems.access.users.models import Membership, PlatformOperator
from app.systems.manage.audit.models import AuditLog, SecurityEvent, SecurityEventOutcome
from app.systems.manage.workspace.models import PlatformSettings
from app.systems.sandbox.lifecycle.exceptions import LifecycleInvalidCredentials
from app.systems.server import account_records
from tests.auth.session_policy_support import PolicyWorld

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
    settings = get_settings()
    monkeypatch.setattr(settings, "deployment_mode", "cloud")
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.test")
    monkeypatch.setattr(settings, "smtp_port", 587)
    monkeypatch.setattr(settings, "smtp_admin_email", "noreply@example.test")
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


def test_a9_server_registration_settings_codes_days_and_authorization(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: server routes skip password/revision/terms/email checks, store plaintext codes,
    # omit 14 UTC days, or admit non-server-admin accounts.
    headers = _cloud_headers(policy_world, monkeypatch)
    created_code_ids: list[UUID] = []
    event_ids: list[UUID] = []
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
        prior_platform_audit_ids = set(
            db.scalars(
                select(AuditLog.id).where(
                    AuditLog.entity_type == "platform_settings",
                    AuditLog.entity_id == policy.id,
                )
            )
        )
        now = utc_now()
        events = [
            SecurityEvent(
                org_id=None,
                occurred_at=now,
                event_type="identity.registration",
                outcome=SecurityEventOutcome.ATTEMPT.value,
                source="identity.registration",
                operation_id=uuid7(),
            ),
            SecurityEvent(
                org_id=None,
                occurred_at=now,
                event_type="identity.registration",
                outcome=SecurityEventOutcome.SUCCESS.value,
                source="identity.registration",
                operation_id=uuid7(),
            ),
            SecurityEvent(
                org_id=None,
                occurred_at=now - timedelta(days=1),
                event_type="identity.registration",
                outcome=SecurityEventOutcome.DENIED.value,
                source="identity.registration",
                operation_id=uuid7(),
                reason="registration_code_invalid",
            ),
        ]
        db.add_all(events)
        db.flush()
        event_ids = [event.id for event in events]
        db.commit()

    try:
        with _without_membership(policy_world):
            initial = policy_world.client.get("/api/server/registration", headers=headers)
            assert initial.status_code == 200, initial.text
            assert initial.headers["cache-control"] == "no-store"
            body = initial.json()
            assert body["email_ready"] is True
            assert len(body["days"]) == 14
            assert body["days"][0]["started"] >= 1
            assert body["days"][0]["finished"] >= 1
            assert body["days"][1]["refused"] >= 1
            assert body["days"][0]["day"] > body["days"][-1]["day"]
            revision = body["revision"]

            # Wrong password fails with 403 password_invalid.
            wrong_pw = policy_world.client.put(
                "/api/server/registration",
                headers=headers,
                json={
                    "mode": "code",
                    "support_email": None,
                    "terms_url": None,
                    "terms_version": None,
                    "revision": revision,
                    "password": "wrong-password",
                },
            )
            assert wrong_pw.status_code == 403
            assert wrong_pw.json()["detail"]["code"] == "password_invalid"

            # Open mode requires terms.
            missing_terms = policy_world.client.put(
                "/api/server/registration",
                headers=headers,
                json={
                    "mode": "open",
                    "support_email": "help@example.test",
                    "terms_url": None,
                    "terms_version": None,
                    "revision": revision,
                    "password": policy_world.password,
                },
            )
            assert missing_terms.status_code == 409
            assert missing_terms.json()["detail"]["code"] == "terms_required"

            # Missing email setup blocks code and open modes with 409 email_not_configured.
            with monkeypatch.context() as no_mail:
                no_mail.setattr(get_settings(), "smtp_host", None)
                no_email_resp = policy_world.client.put(
                    "/api/server/registration",
                    headers=headers,
                    json={
                        "mode": "code",
                        "support_email": None,
                        "terms_url": None,
                        "terms_version": None,
                        "revision": revision,
                        "password": policy_world.password,
                    },
                )
            assert no_email_resp.status_code == 409
            assert no_email_resp.json()["detail"]["code"] == "email_not_configured"

            # Valid change succeeds and bumps revision.
            updated = policy_world.client.put(
                "/api/server/registration",
                headers=headers,
                json={
                    "mode": "open",
                    "support_email": "help@example.test",
                    "terms_url": "https://example.test/terms",
                    "terms_version": "2027-01",
                    "revision": revision,
                    "password": policy_world.password,
                },
            )
            assert updated.status_code == 200, updated.text
            assert updated.json()["mode"] == "open"
            assert updated.json()["revision"] == revision + 1

            # Stale revision refused.
            stale = policy_world.client.put(
                "/api/server/registration",
                headers=headers,
                json={
                    "mode": "closed",
                    "support_email": None,
                    "terms_url": None,
                    "terms_version": None,
                    "revision": revision,
                    "password": policy_world.password,
                },
            )
            assert stale.status_code == 409
            assert stale.json()["detail"]["code"] == "stale_revision"

            # Create a code, verify plaintext appears once and only hash is stored.
            ends_at = (utc_now() + timedelta(days=30)).isoformat()
            created = policy_world.client.post(
                "/api/server/registration/codes",
                headers=headers,
                json={"note": "Pilot group", "ends_at": ends_at, "max_uses": 5},
            )
            assert created.status_code == 201, created.text
            assert created.headers["cache-control"] == "no-store"
            plaintext = created.json()["code"]
            code_id = UUID(created.json()["item"]["id"])
            created_code_ids.append(code_id)
            assert created.json()["item"]["status"] == "active"

            with Session(policy_world.owner) as db:
                stored = db.get(RegistrationCode, code_id)
                assert stored is not None
                assert stored.code_hash != plaintext
                assert stored.code_hash == codes.hash_code(plaintext)
                audits = db.scalars(
                    select(AuditLog).where(
                        AuditLog.entity_type == "registration_codes",
                        AuditLog.entity_id == code_id,
                    )
                ).all()
                assert audits
                assert all(plaintext not in str(row.after) for row in audits)

            # End code twice (idempotent 204); unknown id returns 404.
            assert (
                policy_world.client.post(
                    f"/api/server/registration/codes/{code_id}/end", headers=headers
                ).status_code
                == 204
            )
            assert (
                policy_world.client.post(
                    f"/api/server/registration/codes/{code_id}/end", headers=headers
                ).status_code
                == 204
            )
            assert (
                policy_world.client.post(
                    f"/api/server/registration/codes/{uuid7()}/end", headers=headers
                ).status_code
                == 404
            )
            listed_after = policy_world.client.get("/api/server/registration", headers=headers)
            item_after = next(
                row for row in listed_after.json()["codes"] if row["id"] == str(code_id)
            )
            assert item_after["status"] == "ended"

        # Non-server-admin (ordinary org admin) receives 404 on every route.
        with Session(policy_world.owner) as db:
            db.execute(
                delete(PlatformOperator).where(PlatformOperator.user_id == policy_world.actor_id)
            )
            db.commit()
        try:
            assert (
                policy_world.client.get("/api/server/registration", headers=headers).status_code
                == 404
            )
            assert (
                policy_world.client.post(
                    "/api/server/registration/codes",
                    headers=headers,
                    json={"note": "No", "ends_at": ends_at, "max_uses": 1},
                ).status_code
                == 404
            )
        finally:
            with Session(policy_world.owner) as db:
                db.add(PlatformOperator(user_id=policy_world.actor_id))
                db.commit()

        # On premise: every server registration route returns 404.
        with monkeypatch.context() as on_prem:
            on_prem.setattr(get_settings(), "deployment_mode", "on_premise")
            assert (
                policy_world.client.get("/api/server/registration", headers=headers).status_code
                == 404
            )
    finally:
        with Session(policy_world.owner) as db:
            if event_ids:
                db.execute(delete(SecurityEvent).where(SecurityEvent.id.in_(event_ids)))
            db.execute(
                delete(SecurityEvent).where(
                    SecurityEvent.event_type.in_(
                        (
                            "server.registration_changed",
                            "server.registration_code_created",
                            "server.registration_code_ended",
                        )
                    )
                )
            )
            if created_code_ids:
                db.execute(
                    delete(AuditLog).where(
                        AuditLog.entity_type == "registration_codes",
                        AuditLog.entity_id.in_(created_code_ids),
                    )
                )
                db.execute(
                    delete(RegistrationCode).where(RegistrationCode.id.in_(created_code_ids))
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
                db.execute(
                    delete(AuditLog).where(
                        AuditLog.entity_type == "platform_settings",
                        AuditLog.entity_id == policy.id,
                        AuditLog.id.not_in(prior_platform_audit_ids)
                        if prior_platform_audit_ids
                        else True,
                    )
                )
            db.commit()
