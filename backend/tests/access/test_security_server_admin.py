"""In the cloud, the server admin has no way into an organization (cloud-permissions R2, R4).

The signed-in account of ``policy_world`` is the installation account and also holds an
active administrator membership, so only the deployment mode decides what it reaches.
"""

import re

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies import get_current_user
from app.core.base_model import utc_now
from app.core.config import get_settings
from app.core.database.session import get_db
from app.systems.access.users.models import Membership, PlatformOperator, User
from app.systems.manage.workspace.models import WorkspaceProfile
from tests.auth.session_policy_support import PolicyWorld
from tests.conftest import create_member, create_organization
from tests.organization_scope_support import scoped_override
from tests.route_app_support import route_app

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration

# Routes that name no organization: a person's own account, the sign-in page, the event
# stream, an accepted invitation, a registration and a new organization (each has its own
# tests), and the internal ingest.
# A new route belongs to an organization until someone adds it here.
WITHOUT_ORGANIZATION = {
    ("POST", "/api/auth/login"),
    ("POST", "/api/auth/refresh"),
    ("POST", "/api/auth/token"),
    ("POST", "/api/auth/token/refresh"),
    ("POST", "/api/auth/logout"),
    ("GET", "/api/auth/session"),
    ("POST", "/api/auth/password/change"),
    ("POST", "/api/auth/recovery/request"),
    ("POST", "/api/auth/recovery/complete"),
    ("POST", "/api/auth/invitations/complete"),
    ("POST", "/api/auth/invitations/{invitation_id}/accept"),
    ("POST", "/api/auth/organizations"),
    ("GET", "/api/auth/registration"),
    ("POST", "/api/auth/registration"),
    ("POST", "/api/auth/join/preview"),
    ("POST", "/api/auth/join"),
    ("GET", "/api/auth/my-join-requests"),
    ("DELETE", "/api/auth/my-join-requests/{request_id}"),
    ("GET", "/api/auth/email-templates/{name}"),
    ("GET", "/api/users/{user_id}/preferences"),
    ("PATCH", "/api/users/{user_id}/preferences"),
    ("POST", "/api/auth/me/email"),
    ("GET", "/api/auth/me/plan"),
    ("POST", "/api/auth/email/complete"),
    ("GET", "/api/auth/sessions"),
    ("GET", "/api/auth/sign-in-events"),
    ("DELETE", "/api/auth/sessions/{session_id}"),
    ("POST", "/api/auth/sessions/revoke-others"),
    ("GET", "/api/auth/mfa"),
    ("POST", "/api/auth/mfa/factors"),
    ("POST", "/api/auth/mfa/factors/{factor_id}/verification"),
    ("DELETE", "/api/auth/mfa/factors/{factor_id}"),
    ("POST", "/api/auth/mfa/recovery-codes"),
    ("POST", "/api/auth/mfa/recovery-code"),
    ("POST", "/api/auth/mfa/lost-device"),
    ("POST", "/api/auth/mfa/lost-device/confirm"),
    ("POST", "/api/auth/mfa/lost-device/stop"),
    ("GET", "/api/workspace/appearance"),
    ("GET", "/api/auth/password-rules"),
    ("GET", "/api/auth/session-rules"),
    ("GET", "/api/events"),
    ("POST", "/api/internal/security-events"),
}
# Server routes of an installation at a customer. The cloud has ``/api/server`` instead, so
# these give everyone the answer of an unknown address (R8).
HIDDEN_IN_THE_CLOUD = {
    ("GET", "/api/backups/status"),
    ("PATCH", "/api/backups/status"),
    ("GET", "/api/backups"),
    ("POST", "/api/backups"),
    ("POST", "/api/backups/exports"),
    ("GET", "/api/backups/exports/{export_id}"),
    ("POST", "/api/backups/exports/{export_id}/download-admission"),
    ("GET", "/api/backups/exports/{export_id}/content"),
    ("GET", "/api/version"),
    ("GET", "/api/system/usage"),
    ("GET", "/api/system/diagnostics/installation"),
    ("PUT", "/api/license"),
    ("POST", "/api/users/{user_id}/temporary-password"),
}
REFUSED = {
    "code": "organization_required",
    "message": "An active organization membership is required",
}


def _routes(application: FastAPI) -> set[tuple[str, str]]:
    found = set()
    for included in application.routes:
        contexts = getattr(included, "effective_route_contexts", None)
        for context in contexts() if contexts is not None else ():
            route = context.original_route
            if isinstance(route, APIRoute):
                found.update((method, context.path) for method in route.methods - {"HEAD"})
    # The server admin's own routes have their own tests (tests/server/test_server_access.py).
    return {route for route in found if not route[1].startswith("/api/server/")}


def _answers(world: PolicyWorld, routes: set[tuple[str, str]]) -> dict[tuple[str, str], object]:
    """Call each route for the world's organization; the body matters to two routes only."""
    bodies = {
        ("POST", "/api/files"): {
            "purpose": "workspace_logo", "filename": "logo.png", "expected_size": 1,
        },
        ("POST", "/api/auth/session/organization"): {"org_id": str(world.org_id)},
    }
    answers: dict[tuple[str, str], object] = {}
    for method, path in sorted(routes):
        response = world.client.request(
            method, re.sub(r"\{[^}/]+\}", str(uuid7()), path), json=bodies.get((method, path)),
            headers={**world.headers(), "X-Org": str(world.org_id)},
        )
        answer: object = (response.status_code, response.text)
        if response.status_code == 403 and response.json()["detail"] == REFUSED:
            answer = "refused"
        elif response.status_code == 404 and response.json()["detail"] == "Not Found":
            answer = "hidden"
        answers[method, path] = answer
    return answers


def test_every_organization_route_refuses_the_server_admin_in_the_cloud(
    policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch,
) -> None:
    routes = _routes(policy_world.client.app)
    assert WITHOUT_ORGANIZATION <= routes
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    answers = _answers(policy_world, routes - WITHOUT_ORGANIZATION)
    assert len(answers) > 400
    assert {route: answer for route, answer in answers.items() if answer != "refused"} == {
        route: "hidden" for route in HIDDEN_IN_THE_CLOUD
    }


def test_on_premise_the_installation_account_still_opens_its_organization(
    policy_world: PolicyWorld,
) -> None:
    reads = {route for route in _routes(policy_world.client.app) if route[0] == "GET"}
    answers = _answers(policy_world, reads - WITHOUT_ORGANIZATION)
    assert [route for route, answer in answers.items() if answer == "refused"] == []


@pytest.fixture
def customer(integration_db: Session) -> tuple[TestClient, Session, WorkspaceProfile, User]:
    """An organization with a signed-in administrator, and the installation account outside it."""
    db = integration_db
    organization = create_organization(db)
    administrator, _ = create_member(db, organization, "admin")
    installation_account, _ = create_member(
        db, create_organization(db), "admin", supabase_user_id=uuid7()
    )
    db.add(PlatformOperator(user_id=installation_account.id))
    db.commit()
    application = route_app()
    application.dependency_overrides[get_db] = lambda: db
    application.dependency_overrides[get_current_user] = scoped_override(
        lambda: administrator, org_id=organization.id
    )
    return TestClient(application), db, organization, installation_account


def _memberships(db: Session, organization: WorkspaceProfile, user: User) -> list[Membership]:
    return list(db.scalars(select(Membership).where(
        Membership.org_id == organization.id, Membership.user_id == user.id,
    ).execution_options(populate_existing=True)))


@pytest.mark.parametrize("mode", ["cloud", "on_premise"])
def test_the_cloud_shows_only_the_email_of_an_invited_installation_account(
    customer: tuple[TestClient, Session, WorkspaceProfile, User],
    monkeypatch: pytest.MonkeyPatch, mode: str,
) -> None:
    client, db, organization, account = customer
    monkeypatch.setattr(get_settings(), "deployment_mode", mode)
    response = client.post("/api/auth/invitations", json={
        "email": account.email, "username": "proposed_label",
    })
    # The cloud gives the answer of any other address, and the account cannot accept it
    # (tests/auth/test_cloud_invitation_answers_integration.py, C1 and C3).
    assert response.status_code == 201, response.text
    shown = response.json()["user"]["username"]
    assert shown == (account.email if mode == "cloud" else account.username)
    [row] = _memberships(db, organization, account)
    assert row.status == "pending"


@pytest.mark.parametrize("mode,status", [("cloud", 404), ("on_premise", 200)])
def test_only_on_premise_can_an_organization_restore_the_installation_account(
    customer: tuple[TestClient, Session, WorkspaceProfile, User],
    monkeypatch: pytest.MonkeyPatch, mode: str, status: int,
) -> None:
    client, db, organization, account = customer
    _, removed = create_member(db, organization, user=account)
    removed.is_deleted, removed.deleted_at = True, utc_now()
    db.commit()
    monkeypatch.setattr(get_settings(), "deployment_mode", mode)
    response = client.post(f"/api/users/{account.id}/restore")
    assert response.status_code == status, response.text
    if mode == "cloud":
        assert response.json()["detail"] == "User not found"
    [row] = _memberships(db, organization, account)
    assert row.is_deleted is (mode == "cloud")


@pytest.mark.parametrize("mode,status", [("cloud", 404), ("on_premise", 200)])
def test_only_on_premise_can_an_organization_activate_the_installation_account_again(
    customer: tuple[TestClient, Session, WorkspaceProfile, User],
    monkeypatch: pytest.MonkeyPatch, mode: str, status: int,
) -> None:
    client, db, organization, account = customer
    create_member(db, organization, user=account, status="disabled")
    db.commit()
    monkeypatch.setattr(get_settings(), "deployment_mode", mode)
    response = client.patch(f"/api/users/{account.id}", json={"status": "active"})
    assert response.status_code == status, response.text
    [row] = _memberships(db, organization, account)
    assert row.status == ("disabled" if mode == "cloud" else "active")
