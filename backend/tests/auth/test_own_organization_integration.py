"""A person makes one own organization, and meets a paused one (cloud-accounts.md O1, O2, O8)."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.database.session import AuditSession, get_engine
from app.systems.access.identity.models import IdentitySession
from app.systems.access.users.models import Membership, PlatformOperator, User
from app.systems.access.users.schemas import InvitationCreate
from app.systems.boards.models import Board
from app.systems.manage.audit.models import AuditLog
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.manage.workspace.organizations import active_organization_ids
from app.systems.manage.workspace.provisioning import create_own_organization
from app.systems.platform.events import router as events_router
from app.systems.sandbox.designs.models import SandboxDocument
from operations.create_organization import provision
from tests.auth.session_policy_support import PolicyWorld
from tests.conftest import create_member, create_organization
from tests.race_support import backend_pid, start, wait_until_blocked_by

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration


@pytest.fixture
def person(policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch):
    """The signed-in account in the cloud: an administrator who owns no organization."""
    world = policy_world
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    with Session(world.owner) as db:
        db.execute(delete(PlatformOperator).where(PlatformOperator.user_id == world.actor_id))
        db.commit()
    try:
        yield world
    finally:
        with Session(world.owner) as db:
            made = list(db.scalars(select(WorkspaceProfile.id).where(
                WorkspaceProfile.owner_user_id == world.actor_id
            )))
            for row in db.scalars(select(IdentitySession).where(
                IdentitySession.user_id == world.actor_id
            )):
                row.active_org_id = world.org_id
            db.flush()
            for org_id in made:
                for table in ("audit_logs", "boards", "sandbox_documents", "memberships"):
                    db.connection().execute(
                        text(f"DELETE FROM public.{table} WHERE org_id = :id"), {"id": org_id}
                    )
                db.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id == org_id))
            db.add(PlatformOperator(user_id=world.actor_id))
            db.commit()


@pytest.fixture
def second(person: PolicyWorld):
    """Another organization, where the person is a member."""
    with Session(person.owner) as db:
        org = create_organization(db, display_name="Second organization")
        create_member(db, org, user=db.get(User, person.actor_id), role="member")
        org_id = org.id
        db.commit()
    try:
        yield org_id
    finally:
        with Session(person.owner) as db:
            db.execute(delete(AuditLog).where(AuditLog.org_id == org_id))
            db.execute(delete(Membership).where(Membership.org_id == org_id))
            db.connection().execute(
                text("UPDATE identity_sessions SET active_org_id = :first "
                     "WHERE active_org_id = :second"),
                {"first": person.org_id, "second": org_id},
            )
            db.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id == org_id))
            db.commit()


def _pause(world: PolicyWorld, org_id: UUID, paused: bool = True) -> None:
    with Session(world.owner) as db:
        org = db.get(WorkspaceProfile, org_id)
        assert org is not None
        org.paused_at = utc_now() if paused else None
        org.pause_reason = "Unpaid" if paused else None
        db.commit()


def test_ac5_a_new_organization_belongs_to_its_maker_and_a_second_one_is_refused(
    person: PolicyWorld,
) -> None:
    before = person.client.get("/api/auth/me", headers=person.headers()).json()
    assert before["can_create_organization"] is True

    made = person.client.post(
        "/api/auth/organizations", headers=person.headers(),
        json={"name": "  Reyes & Sons Trading ", "timezone": "Asia/Manila"},
    )
    assert made.status_code == 201, made.text
    assert made.headers["cache-control"] == "private, no-store"
    current = made.json()["current_organization"]
    assert (current["name"], current["slug"], current["role"], current["owner"]) == (
        "Reyes & Sons Trading", "reyes-sons-trading", "admin", True
    )
    assert made.json()["can_create_organization"] is False

    # The next request without a choice opens it, with an empty Company Board of its own.
    assert person.client.get("/api/auth/me", headers=person.headers()).json()[
        "current_organization"]["org_id"] == current["org_id"]
    boards = person.client.get("/api/boards", headers=person.headers())
    assert boards.status_code == 200, boards.text
    org_id = UUID(current["org_id"])
    with Session(person.owner) as db:
        org = db.get(WorkspaceProfile, org_id)
        assert org is not None
        assert (org.timezone, org.owner_user_id) == ("Asia/Manila", person.actor_id)
        assert [row.name for row in db.scalars(select(Board).where(Board.org_id == org_id))] == [
            "Company Board"
        ]
        assert len(list(db.scalars(
            select(SandboxDocument).where(SandboxDocument.org_id == org_id)
        ))) == 1
        assert {row.performed_by for row in db.scalars(
            select(AuditLog).where(AuditLog.org_id == org_id)
        )} == {person.actor_id}
        username = db.get_one(User, person.actor_id).username

    # The maker is a joined member, so People and the live events know them by name.
    people = person.client.get("/api/users", headers=person.headers())
    assert people.status_code == 200, people.text
    assert [(row["id"], row["username"]) for row in people.json()["items"]] == [
        (str(person.actor_id), username)
    ]

    refused = person.client.post(
        "/api/auth/organizations", headers=person.headers(),
        json={"name": "Another", "timezone": "UTC"},
    )
    assert refused.status_code == 409
    assert refused.json()["detail"]["code"] == "organization_owned"


def test_ac5_two_tries_at_the_same_time_make_one_organization(person: PolicyWorld) -> None:
    def _try(_index: int) -> int:
        return person.client.post(
            "/api/auth/organizations", headers=person.headers(),
            json={"name": "Twice", "timezone": "UTC"},
        ).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(_try, range(2))) == [201, 409]
    with Session(person.owner) as db:
        assert len(list(db.scalars(select(WorkspaceProfile.id).where(
            WorkspaceProfile.owner_user_id == person.actor_id
        )))) == 1


def test_the_operator_command_waits_for_the_person_and_then_refuses(person: PolicyWorld) -> None:
    def command() -> object:
        with AuditSession(get_engine()) as db:
            actor = db.get(User, person.actor_id)
            assert actor is not None
            invitation = InvitationCreate(email=actor.email, username=actor.username)
            db.rollback()
            return provision(db, name="By command", slug="by-" + uuid4().hex,
                             invitation=invitation)

    with AuditSession(get_engine()) as db:
        db.get(User, person.actor_id, with_for_update=True)
        thread, results = start(command)
        wait_until_blocked_by(person.owner, backend_pid(db))
        create_own_organization(db, person.actor_id, name="By the person", timezone="UTC")
        db.commit()
    thread.join(20)
    assert [str(result) for result in results] == [
        "This account already has its own organization"
    ]
    with Session(person.owner) as db:
        assert [row.display_name for row in db.scalars(select(WorkspaceProfile).where(
            WorkspaceProfile.owner_user_id == person.actor_id
        ))] == ["By the person"]


def test_a_taken_short_name_gets_a_number(person: PolicyWorld) -> None:
    name = f"Taken {uuid4().hex[:8]}"
    base = name.lower().replace(" ", "-")
    ids: list[UUID] = []
    with Session(person.owner) as db:
        for slug in (base, f"{base}-2"):
            ids.append(create_organization(db, display_name=name, slug=slug).id)
        db.commit()
    try:
        made = person.client.post(
            "/api/auth/organizations", headers=person.headers(),
            json={"name": name, "timezone": "UTC"},
        )
        assert made.status_code == 201, made.text
        assert made.json()["current_organization"]["slug"] == f"{base}-3"
    finally:
        with Session(person.owner) as db:
            db.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id.in_(ids)))
            db.commit()


@pytest.mark.parametrize("body", [
    {"name": "   ", "timezone": "UTC"},
    {"name": "x" * 201, "timezone": "UTC"},
    {"name": "Acme", "timezone": "Nowhere/City"},
    {"name": "Acme", "timezone": "../UTC"},
    {"name": "Acme", "timezone": "America"},
    {"name": "Acme", "timezone": "UTC", "slug": "chosen"},
], ids=["blank", "long", "unknown-zone", "path-zone", "folder-zone", "extra"])
def test_a_wrong_name_or_time_zone_makes_nothing(
    person: PolicyWorld, body: dict[str, str]
) -> None:
    assert person.client.post(
        "/api/auth/organizations", headers=person.headers(), json=body
    ).status_code == 422
    assert person.client.get("/api/auth/me", headers=person.headers()).json()[
        "can_create_organization"] is True


@pytest.mark.parametrize("mode", ["cloud", "on_premise"])
def test_the_server_admin_and_an_on_premise_account_have_no_such_address(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    monkeypatch.setattr(get_settings(), "deployment_mode", mode)
    response = policy_world.client.post(
        "/api/auth/organizations", headers=policy_world.headers(),
        json={"name": "Acme", "timezone": "UTC"},
    )
    assert response.status_code == 404
    assert policy_world.client.get("/api/auth/me", headers=policy_world.headers()).json()[
        "can_create_organization"] is False


def test_ac16_a_paused_organization_stops_and_another_one_continues(
    person: PolicyWorld, second: UUID
) -> None:
    headers = person.headers()
    in_second = {**headers, "X-Org": str(second)}
    in_first = {**headers, "X-Org": str(person.org_id)}
    principal = events_router.EventPrincipal(person.access(), None, second)
    assert person.client.get("/api/boards", headers=in_second).status_code == 200
    assert events_router._reauthorize_in_database(principal) is not None
    assert person.client.post("/api/auth/session/organization", headers=headers,
                              json={"org_id": str(second)}).status_code == 200

    _pause(person, second)
    for response in (
        person.client.get("/api/boards", headers=in_second),
        person.client.get("/api/boards", headers=headers),
        person.client.get("/api/auth/me", headers=in_second),
        person.client.post("/api/auth/session/organization", headers=headers,
                           json={"org_id": str(second)}),
    ):
        assert response.status_code == 403
        assert response.json()["detail"]["code"] == "organization_paused"
    # The live stream and the background work stop too; nothing tells the reason.
    assert events_router._reauthorize_in_database(principal) is None
    working = active_organization_ids(get_engine())
    assert second not in working and person.org_id in working
    me = person.client.get("/api/auth/me", headers=headers)
    assert me.status_code == 200
    assert me.json()["default_organization_blocked"] == "organization_paused"
    assert me.json()["current_organization"] is None
    assert {row["org_id"]: row["paused"] for row in me.json()["memberships"]} == {
        str(person.org_id): False, str(second): True
    }
    assert "Unpaid" not in me.text
    assert person.client.get("/api/boards", headers=in_first).status_code == 200

    _pause(person, second, paused=False)
    assert person.client.get("/api/boards", headers=in_second).status_code == 200
    assert second in active_organization_ids(get_engine())


def test_an_invitation_to_a_paused_organization_waits(person: PolicyWorld, second: UUID) -> None:
    with Session(person.owner) as db:
        membership = db.scalar(select(Membership).where(
            Membership.org_id == second, Membership.user_id == person.actor_id
        ))
        assert membership is not None
        membership.status = "pending"
        membership.invitation_sent_at = utc_now() - timedelta(minutes=1)
        invitation_id = membership.id
        db.commit()

    def _waiting() -> list[str]:
        me = person.client.get("/api/auth/me", headers=person.headers())
        return [row["id"] for row in me.json()["pending_invitations"]]

    address = f"/api/auth/invitations/{invitation_id}/accept"
    assert _waiting() == [str(invitation_id)]
    _pause(person, second)
    assert _waiting() == []
    assert person.client.post(address, headers=person.headers()).status_code == 404
    _pause(person, second, paused=False)
    assert _waiting() == [str(invitation_id)]
    assert person.client.post(address, headers=person.headers()).status_code == 204
