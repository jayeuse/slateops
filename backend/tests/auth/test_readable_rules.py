"""Everyone on a cloud server can read the password and session rules (cloud-permissions R16)."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.common.dependencies.auth import get_account_identity
from app.core.config import get_settings
from app.core.database import get_db
from tests.route_app_support import route_app

LOAD = "app.systems.access.auth.rules_router.load_platform_policy"
POLICY = {
    "password_min_length": 14,
    "password_require_mixed_case": True,
    "password_require_number": False,
    "session_timeout_minutes": 30,
    "session_absolute_lifetime_minutes": None,
    "session_concurrent_limit": 5,
}


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    monkeypatch.setattr(LOAD, lambda _db: SimpleNamespace(**POLICY))
    application = route_app()
    application.dependency_overrides[get_db] = lambda: MagicMock()
    return TestClient(application)


def test_a_person_without_an_account_reads_the_password_rules(client: TestClient) -> None:
    response = client.get("/api/auth/password-rules")
    assert (response.status_code, response.json()) == (
        200, {"min_length": 14, "max_length": 128, "mixed_case": True, "number": False},
    )
    assert response.headers["cache-control"] == "no-store"


def test_only_a_signed_in_person_reads_the_session_rules(client: TestClient) -> None:
    assert client.get("/api/auth/session-rules").status_code == 401
    client.app.dependency_overrides[get_account_identity] = lambda: SimpleNamespace()
    response = client.get("/api/auth/session-rules")
    assert (response.status_code, response.json()) == (
        200, {"quiet_minutes": 30, "longest_minutes": None, "most_sessions": 5},
    )


def test_the_shown_minimum_is_the_one_that_the_server_checks(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(LOAD, lambda _db: SimpleNamespace(**POLICY | {"password_min_length": 8}))
    assert client.get("/api/auth/password-rules").json()["min_length"] == 12


@pytest.mark.parametrize("path", ["/api/auth/password-rules", "/api/auth/session-rules"])
def test_on_premise_these_addresses_do_not_exist(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, path: str,
) -> None:
    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    client.app.dependency_overrides[get_account_identity] = lambda: SimpleNamespace()
    assert client.get(path).status_code == 404


def test_a_failed_read_says_nothing_about_the_database(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fail(_db: object) -> None:
        raise OperationalError("SELECT secret", {}, Exception("host"))

    monkeypatch.setattr(LOAD, fail)
    response = client.get("/api/auth/password-rules")
    assert (response.status_code, response.json()["detail"]) == (503, "The rules are unavailable")
