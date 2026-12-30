"""Who reaches ``/api/server`` (cloud-permissions R5, R6, R8; PC-4, PC-5).

The signed-in account of ``policy_world`` is the server admin. Each test takes away one
condition, and every route must give the answer of that case.
"""

import re
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from sqlalchemy import delete, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import CurrentIdentity
from app.core.config import get_settings
from app.core.integrations.supabase_auth import (
    ProviderFactor,
    ProviderUser,
    SupabaseAuthUnavailable,
)
from app.systems.access.users.models import PlatformOperator, User
from app.systems.server import access as server_access
from tests.auth.session_policy_support import PolicyWorld
from tests.conftest import create_member, create_organization
from tests.route_app_support import route_app

pytest_plugins = ("tests.auth.session_policy_support",)

HIDDEN = (404, "Not Found")


def server_routes(application: FastAPI) -> list[tuple[str, str]]:
    found = set()
    for included in application.routes:
        contexts = getattr(included, "effective_route_contexts", None)
        for context in contexts() if contexts is not None else ():
            route = context.original_route
            if isinstance(route, APIRoute) and context.path.startswith("/api/server/"):
                found.update((method, context.path) for method in route.methods - {"HEAD"})
    assert len(found) > 10
    return sorted(found)


def _answers(client: TestClient, headers: dict[str, str]) -> set[tuple[int, object]]:
    answers = set()
    for method, path in server_routes(client.app):
        response = client.request(
            method, re.sub(r"\{[^}/]+\}", str(uuid7()), path), headers=headers
        )
        detail = response.json()["detail"]
        answers.add((response.status_code, detail["code"] if isinstance(detail, dict) else detail))
    return answers


@pytest.fixture
def cloud(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")


def test_without_a_session_every_server_route_asks_for_one(cloud: None) -> None:
    assert _answers(TestClient(route_app()), {}) == {(401, "Invalid authentication credentials")}


def test_on_premise_no_server_route_exists() -> None:
    assert _answers(TestClient(route_app()), {}) == {HIDDEN}


@pytest.mark.integration
def test_the_server_admin_needs_two_step_sign_in(cloud: None, policy_world: PolicyWorld) -> None:
    assert _answers(policy_world.client, policy_world.headers("aal1")) == {(403, "mfa_required")}


@pytest.mark.integration
def test_the_server_admin_with_two_step_sign_in_is_admitted(
    cloud: None, policy_world: PolicyWorld,
) -> None:
    policy_world.factor_status = "verified"
    response = policy_world.client.get("/api/server/status", headers=policy_world.headers("aal2"))
    assert response.status_code == 200, response.text


@pytest.mark.integration
def test_the_web_app_learns_that_this_account_is_the_server_admin(
    cloud: None, policy_world: PolicyWorld,
) -> None:
    """The web app opens /server for ``operator`` with ``cloud``, before two-step sign-in too."""
    response = policy_world.client.get("/api/auth/me", headers=policy_world.headers("aal1"))
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["operator"], body["deployment_mode"]) == (True, "cloud")
    assert (body["current_organization"], body["memberships"]) == (None, [])


@pytest.mark.integration
@pytest.mark.parametrize("aal", ["aal1", "aal2"])
def test_every_other_person_gets_the_answer_of_an_unknown_address(
    cloud: None, policy_world: PolicyWorld, aal: str,
) -> None:
    """The person is an administrator, and another account runs the server."""
    with Session(policy_world.owner) as db:
        other, _ = create_member(db, create_organization(db), "admin")
        original = db.scalar(select(PlatformOperator).where(
            PlatformOperator.user_id == policy_world.actor_id
        ))
        original.user_id = other.id
        db.commit()
        try:
            assert _answers(policy_world.client, policy_world.headers(aal)) == {HIDDEN}
        finally:
            original.user_id = policy_world.actor_id
            db.commit()


@pytest.mark.integration
def test_two_server_admins_hide_every_server_route_and_the_log_says_why(
    cloud: None, policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch,
) -> None:
    logged: list[dict[str, object]] = []
    monkeypatch.setattr(
        "app.systems.server.access.log_event",
        lambda event, **values: logged.append({"event": event, **values}),
    )
    with Session(policy_world.owner) as db:
        second = User(
            username=f"second-{uuid7().hex}", email=f"second-{uuid7().hex}@example.test",
            status="active",
        )
        db.add(second)
        db.flush()
        db.add(PlatformOperator(user_id=second.id))
        db.commit()
        try:
            assert _answers(policy_world.client, policy_world.headers("aal2")) == {HIDDEN}
        finally:
            db.execute(delete(PlatformOperator).where(PlatformOperator.user_id == second.id))
            db.commit()
    assert {(entry["reason_code"], entry["count"]) for entry in logged} == {
        ("server_admin_count_not_one", 2)
    }


def test_the_public_ready_address_names_no_part_in_the_cloud(
    cloud: None, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.main.get_readiness_snapshot", lambda: {
        "status": "not_ready", "components": {"database": {"status": "unavailable"}},
    })
    response = TestClient(route_app()).get("/api/ready")
    assert (response.status_code, response.json()) == (503, {"status": "not_ready"})


@pytest.mark.parametrize(
    ("cached_factors", "live_factors", "provider_down", "expected_status", "expected_calls"),
    [
        pytest.param((), (), False, 403, 1, id="cached-no-totp-reads-again"),
        pytest.param(
            (),
            (ProviderFactor(uuid7(), "totp", "verified"),),
            False,
            200,
            1,
            id="cached-no-totp-but-device-added-since",
        ),
        pytest.param(
            (ProviderFactor(uuid7(), "totp", "verified"),),
            None,
            False,
            200,
            0,
            id="cached-verified-totp",
        ),
        pytest.param(
            None,
            (),
            False,
            403,
            1,
            id="live-no-totp",
        ),
        pytest.param(
            None,
            (ProviderFactor(uuid7(), "totp", "verified"),),
            False,
            200,
            1,
            id="live-verified-totp",
        ),
        pytest.param(
            None,
            None,
            True,
            503,
            1,
            id="provider-unavailable",
        ),
    ],
)
def test_get_server_identity_requires_verified_totp_factor(
    cloud: None,
    monkeypatch: pytest.MonkeyPatch,
    cached_factors: tuple[ProviderFactor, ...] | None,
    live_factors: tuple[ProviderFactor, ...] | None,
    provider_down: bool,
    expected_status: int,
    expected_calls: int,
) -> None:
    # Break: aal2 token is admitted without a verified TOTP factor or outage is not 503 (X2).
    user = User(
        id=uuid7(),
        email="server-admin@example.test",
        username="server_admin",
        status="active",
        supabase_user_id=uuid7(),
    )
    identity = CurrentIdentity(user, uuid7(), True, False, "aal2")
    db = Mock(spec=Session)
    db.scalars.return_value.all.return_value = [user.id]
    cached_user = (
        None
        if cached_factors is None
        else ProviderUser(user.supabase_user_id, None, user.email, factors=cached_factors)
    )
    client = Mock()
    if provider_down:
        client.get_admin_user.side_effect = SupabaseAuthUnavailable("down")
    else:
        client.get_admin_user.return_value = ProviderUser(
            user.supabase_user_id, None, user.email, factors=live_factors or ()
        )
    monkeypatch.setattr(server_access, "get_mfa_identity", lambda *_a: identity)
    monkeypatch.setattr(
        server_access, "recent_provider_user", lambda _pid: cached_user, raising=False
    )
    monkeypatch.setattr(
        server_access, "get_supabase_auth_client", lambda: client, raising=False
    )

    if expected_status == 200:
        assert server_access.get_server_identity(SimpleNamespace(), None, db) is identity
    else:
        with pytest.raises(HTTPException) as caught:
            server_access.get_server_identity(SimpleNamespace(), None, db)
        assert caught.value.status_code == expected_status
        if expected_status == 403:
            assert caught.value.detail["code"] == "mfa_required"
    assert client.get_admin_user.call_count == expected_calls
