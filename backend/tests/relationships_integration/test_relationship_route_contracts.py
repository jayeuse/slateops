"""Registered relationship routes refuse anonymous callers without a database."""

from fastapi.testclient import TestClient

from tests.route_app_support import route_app


def test_registered_route_requires_bearer_credentials() -> None:
    with TestClient(route_app()) as client:
        response = client.get("/api/relationships")
    assert response.status_code == 401
