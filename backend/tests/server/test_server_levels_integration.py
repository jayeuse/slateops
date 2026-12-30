"""PostgreSQL integration tests for ``/api/server/license-levels`` routes."""

from contextlib import contextmanager
from datetime import timedelta
from uuid import UUID

import pytest
from sqlalchemy import delete, insert, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.systems.access.users.models import Membership, User, UserStatus
from app.systems.manage.audit.models import AuditLog, SecurityEvent
from app.systems.manage.licensing.models import AccountLicense, LicenseLevel
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.sandbox.lifecycle.exceptions import LifecycleInvalidCredentials
from app.systems.server import account_records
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


def test_list_update_and_preview_license_levels(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: a level update misses the revision check, the reset on omission, or the preview.
    headers = _cloud_headers(policy_world, monkeypatch)
    today = utc_now().date()
    user_ids: list[UUID] = []
    org_ids: list[UUID] = []
    level_ids: list[UUID] = []
    with Session(policy_world.owner) as db:
        owner_default = User(
            id=uuid7(),
            email=f"lvl-def-{uuid7().hex[:6]}@example.test",
            username=f"lvldef_{uuid7().hex[:6]}",
            status=UserStatus.ACTIVE.value,
        )
        owner_custom = User(
            id=uuid7(),
            email=f"lvl-own-{uuid7().hex[:6]}@example.test",
            username=f"lvlown_{uuid7().hex[:6]}",
            status=UserStatus.ACTIVE.value,
        )
        db.add_all([owner_default, owner_custom])
        db.flush()
        user_ids.extend([owner_default.id, owner_custom.id])

        org_default = create_organization(
            db, display_name="Default Office Org", owner_user_id=owner_default.id
        )
        org_custom = create_organization(
            db, display_name="Custom Office Org", owner_user_id=owner_custom.id
        )
        org_ids.extend([org_default.id, org_custom.id])
        create_member(db, org_default, "admin", user=owner_default)
        create_member(db, org_custom, "admin", user=owner_custom)
        for _ in range(2):
            extra_a, _ = create_member(db, org_default, "member")
            extra_b, _ = create_member(db, org_custom, "member")
            user_ids.extend([extra_a.id, extra_b.id])

        db.add_all(
            [
                AccountLicense(
                    user_id=owner_default.id,
                    level="office",
                    starts=today - timedelta(days=1),
                    ends=today + timedelta(days=30),
                    own_limits={},
                    revision=1,
                ),
                AccountLicense(
                    user_id=owner_custom.id,
                    level="office",
                    starts=today - timedelta(days=1),
                    ends=today + timedelta(days=30),
                    own_limits={"seats": 10},
                    revision=1,
                ),
            ]
        )
        db.commit()

    try:
        with _without_membership(policy_world):
            listed = policy_world.client.get("/api/server/license-levels", headers=headers)
            assert listed.status_code == 200, listed.text
            assert listed.headers["cache-control"] == "no-store"
            office = next(item for item in listed.json()["items"] if item["level"] == "office")
            assert office["revision"] == 0
            assert office["account_count"] >= 2
            seats_entry = next(entry for entry in office["limits"] if entry["limit"] == "seats")
            assert seats_entry == {
                "limit": "seats",
                "value": 25,
                "default_value": 25,
                "min_value": 1,
                "max_value": 1000,
                "can_be_unlimited": False,
            }
            departments_entry = next(
                entry for entry in office["limits"] if entry["limit"] == "departments"
            )
            assert departments_entry["can_be_unlimited"] is True
            # Level rows without invitation_emails keep the code default (10 Free, 100 Office/HQ).
            free = next(item for item in listed.json()["items"] if item["level"] == "free")
            hq = next(item for item in listed.json()["items"] if item["level"] == "headquarters")
            free_emails = next(
                entry for entry in free["limits"] if entry["limit"] == "invitation_emails"
            )
            office_emails = next(
                entry for entry in office["limits"] if entry["limit"] == "invitation_emails"
            )
            hq_emails = next(
                entry for entry in hq["limits"] if entry["limit"] == "invitation_emails"
            )
            assert free_emails == {
                "limit": "invitation_emails",
                "value": 10,
                "default_value": 10,
                "min_value": 0,
                "max_value": 1000,
                "can_be_unlimited": False,
            }
            assert office_emails["value"] == 100
            assert hq_emails["value"] == 100

            preview = policy_world.client.get(
                "/api/server/license-levels/office/preview?seats=2", headers=headers
            )
            assert preview.status_code == 200, preview.text
            assert preview.headers["cache-control"] == "no-store"
            assert preview.json()["organizations_above"] >= 1
            assert preview.json()["checked"] >= 2
            assert preview.json()["more"] is False
            # owner_custom has own_limits seats=10, so only org_default exceeds seats=2
            assert preview.json()["organizations_above"] == 1
            email_preview = policy_world.client.get(
                "/api/server/license-levels/office/preview?invitation_emails=0", headers=headers
            )
            assert email_preview.status_code == 200, email_preview.text
            assert email_preview.json()["organizations_above"] == 0

            updated = policy_world.client.put(
                "/api/server/license-levels/office",
                headers=headers,
                json={
                    "limits": {"seats": 30, "invitation_emails": 40},
                    "revision": 0,
                    "password": policy_world.password,
                },
            )
            assert updated.status_code == 200, updated.text
            assert updated.json()["revision"] == 1
            seats_after = next(
                entry for entry in updated.json()["limits"] if entry["limit"] == "seats"
            )
            assert seats_after["value"] == 30
            emails_after = next(
                entry for entry in updated.json()["limits"] if entry["limit"] == "invitation_emails"
            )
            assert emails_after["value"] == 40

            stale = policy_world.client.put(
                "/api/server/license-levels/office",
                headers=headers,
                json={
                    "limits": {"seats": 35},
                    "revision": 0,
                    "password": policy_world.password,
                },
            )
            assert stale.status_code == 409
            assert stale.json()["detail"]["code"] == "stale_revision"

            reset = policy_world.client.put(
                "/api/server/license-levels/office",
                headers=headers,
                json={
                    "limits": {},
                    "revision": 1,
                    "password": policy_world.password,
                },
            )
            assert reset.status_code == 200, reset.text
            assert reset.json()["revision"] == 2
            seats_reset = next(
                entry for entry in reset.json()["limits"] if entry["limit"] == "seats"
            )
            assert seats_reset["value"] == 25

        with Session(policy_world.owner) as db:
            level_row = db.scalar(select(LicenseLevel).where(LicenseLevel.level == "office"))
            assert level_row is not None
            level_ids.append(level_row.id)
            audits = list(
                db.scalars(
                    select(AuditLog).where(
                        AuditLog.entity_type == "license_levels",
                        AuditLog.entity_id == level_row.id,
                    )
                )
            )
            assert len(audits) == 2
            assert {row.performed_by for row in audits} == {policy_world.actor_id}
            events = list(
                db.scalars(
                    select(SecurityEvent).where(
                        SecurityEvent.subject_id == level_row.id,
                        SecurityEvent.event_type == "server.license_level_changed",
                    )
                )
            )
            assert len(events) == 2
    finally:
        forget_cached_state()
        with Session(policy_world.owner) as db:
            if level_ids:
                db.execute(delete(SecurityEvent).where(SecurityEvent.subject_id.in_(level_ids)))
                db.execute(delete(AuditLog).where(AuditLog.entity_id.in_(level_ids)))
                db.execute(delete(LicenseLevel).where(LicenseLevel.id.in_(level_ids)))
            if user_ids:
                db.execute(delete(AccountLicense).where(AccountLicense.user_id.in_(user_ids)))
            if org_ids:
                db.execute(delete(Membership).where(Membership.org_id.in_(org_ids)))
                db.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id.in_(org_ids)))
            if user_ids:
                db.execute(delete(User).where(User.id.in_(user_ids)))
            db.commit()
