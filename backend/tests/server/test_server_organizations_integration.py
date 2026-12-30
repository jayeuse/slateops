"""PostgreSQL tests for ``/api/server/organizations`` (cloud-accounts.md O3 and O8)."""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import timedelta
from uuid import UUID

import pytest
from sqlalchemy import delete, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.systems.access.identity.models import IdentitySession
from app.systems.access.users.models import User, UserStatus
from app.systems.manage.audit.models import AuditLog, SecurityEvent
from app.systems.manage.licensing.models import AccountLicense
from app.systems.manage.workspace.models import WorkspaceProfile
from tests.auth.session_policy_support import PolicyWorld
from tests.conftest import create_member, create_organization
from tests.server.test_server_accounts_integration import (
    _cleanup,
    _cloud_headers,
    _without_membership,
)

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration

REASON = "Payment is three months late"


@dataclass
class ServerWorld:
    policy: PolicyWorld
    headers: dict[str, str]
    paid: UUID
    free: UUID
    owner_id: UUID
    tag: str

    def get(self, query: str = ""):
        return self.policy.client.get(
            f"/api/server/organizations?limit=100{query}", headers=self.headers
        )

    def post(self, path: str, **body: str):
        return self.policy.client.post(
            f"/api/server/{path}", headers=self.headers,
            json={"password": self.policy.password, **body},
        )


@pytest.fixture
def server(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch
) -> Iterator[ServerWorld]:
    """The server admin, an Office organization with a guest, and one without an owner."""
    headers = _cloud_headers(policy_world, monkeypatch)
    tag = uuid7().hex[-8:]
    today = utc_now().date()
    with Session(policy_world.owner) as db:
        owner = User(id=uuid7(), email=f"owner-{tag}@example.test", username=f"owner_{tag}",
                     display_name="Ana Reyes", status=UserStatus.ACTIVE.value)
        db.add(owner)
        db.flush()
        paid = create_organization(db, display_name=f"Reyes {tag}", owner_user_id=owner.id)
        create_member(db, paid, "admin", user=owner)
        guest, _ = create_member(db, paid, "guest", sponsor_user_id=owner.id,
                                 expires_at=utc_now() + timedelta(days=5))
        db.add(AccountLicense(user_id=owner.id, level="office", starts=today,
                              ends=today + timedelta(days=30), own_limits={}, revision=1))
        db.add(IdentitySession(
            user_id=owner.id, active_org_id=paid.id, provider_user_id=uuid7(),
            provider_session_id=uuid7(), refresh_token_digest=uuid7().hex * 2,
            csrf_token_digest=uuid7().hex * 2, refreshed_at=utc_now() - timedelta(hours=2),
            expires_at=utc_now() + timedelta(hours=4),
        ))
        free = create_organization(db, display_name=f"Alone {tag}")
        db.commit()
        world = ServerWorld(policy_world, headers, paid.id, free.id, owner.id, tag)
        people = [owner.id, guest.id]
    try:
        with _without_membership(policy_world):
            yield world
    finally:
        with Session(policy_world.owner) as db:
            db.execute(delete(SecurityEvent).where(
                SecurityEvent.source == "server.organizations"
            ))
            db.execute(delete(AuditLog).where(AuditLog.org_id.in_([world.paid, world.free])))
            db.commit()
        _cleanup(policy_world, user_ids=people, org_ids=[world.paid, world.free])


def test_the_list_shows_owner_level_people_and_activity(server: ServerWorld) -> None:
    listed = server.get(f"&search={server.tag}")
    assert listed.status_code == 200, listed.text
    assert listed.headers["cache-control"] == "no-store"
    rows = {row["id"]: row for row in listed.json()["items"]}
    assert set(rows) == {str(server.paid), str(server.free)}
    paid = rows[str(server.paid)]
    assert paid["owner"] == {
        "id": str(server.owner_id), "email": f"owner-{server.tag}@example.test",
        "display_name": "Ana Reyes",
    }
    assert (paid["level"], paid["people"], paid["guests"], paid["status"]) == (
        "office", 1, 1, "active"
    )
    assert paid["last_activity_at"] is not None
    free = rows[str(server.free)]
    assert (free["owner"], free["level"], free["people"], free["last_activity_at"]) == (
        None, "free", 0, None
    )

    def _ids(query: str) -> set[str]:
        return {row["id"] for row in server.get(query).json()["items"]}

    # The owner's email finds the organization too.
    assert _ids(f"&search=owner-{server.tag}") == {str(server.paid)}
    assert _ids(f"&search={server.tag}&level=office") == {str(server.paid)}
    assert _ids(f"&search={server.tag}&level=free") == {str(server.free)}
    assert _ids(f"&search={server.tag}&status=paused") == set()


def test_pause_and_resume_need_the_password_and_leave_their_trace(server: ServerWorld) -> None:
    address = f"organizations/{server.paid}"
    wrong = server.post(f"{address}/pause", reason=REASON, password="wrong password")
    assert wrong.status_code == 403
    assert wrong.json()["detail"]["code"] == "password_invalid"
    assert server.post(f"{address}/pause", reason="   ").status_code == 422
    assert server.post(f"{address}/resume").json()["detail"]["code"] == "organization_state"

    paused = server.post(f"{address}/pause", reason=REASON)
    assert paused.status_code == 200, paused.text
    assert paused.json()["status"] == "paused"
    again = server.post(f"{address}/pause", reason=REASON)
    assert (again.status_code, again.json()["detail"]["code"]) == (409, "organization_state")
    row = next(
        item for item in server.get("&status=paused").json()["items"]
        if item["id"] == str(server.paid)
    )
    assert row["pause_reason"] == REASON and row["paused_at"] is not None

    resumed = server.post(f"{address}/resume")
    assert resumed.status_code == 200, resumed.text
    assert resumed.json() == {"id": str(server.paid), "status": "active", "paused_at": None}
    assert server.post(f"organizations/{uuid7()}/pause", reason=REASON).status_code == 404

    with Session(server.policy.owner) as db:
        events = list(db.scalars(select(SecurityEvent).where(
            SecurityEvent.source == "server.organizations"
        ).order_by(SecurityEvent.occurred_at, SecurityEvent.id)))
        assert [(event.event_type, event.reason, event.org_id) for event in events] == [
            ("server.organization_paused", REASON, None),
            ("server.organization_resumed", None, None),
        ]
        # The organization's own audit list says that it was paused, never why.
        audits = list(db.scalars(select(AuditLog).where(AuditLog.entity_id == server.paid)))
        assert len(audits) == 2
        assert {entry.org_id for entry in audits} == {server.paid}
        assert all(REASON not in f"{entry.before} {entry.after}" for entry in audits)


def test_o3_the_owner_of_an_open_organization_can_always_sign_in(server: ServerWorld) -> None:
    account = f"accounts/{server.owner_id}"
    refused = server.post(f"{account}/disable", reason=REASON)
    assert (refused.status_code, refused.json()["detail"]["code"]) == (
        409, "account_owns_organization"
    )
    assert server.post(f"organizations/{server.paid}/pause", reason=REASON).status_code == 200
    assert server.post(f"{account}/disable", reason=REASON).status_code == 200

    waits = server.post(f"organizations/{server.paid}/resume")
    assert (waits.status_code, waits.json()["detail"]["code"]) == (409, "owner_disabled")
    with Session(server.policy.owner) as db:
        org = db.get(WorkspaceProfile, server.paid)
        assert org is not None and org.paused_at is not None
    assert server.post(f"{account}/enable").status_code == 200
    assert server.post(f"organizations/{server.paid}/resume").status_code == 200
