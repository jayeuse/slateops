"""Retired Sandbox trigger and test routes stay unmounted (D-T10, TR-8).

``GET /api/sandbox/trigger-runs``, ``/api/sandbox/tests``,
``/api/sandbox/triggers`` and ``/api/sandbox/record-triggers`` answer the
exported 404. Their absence from the OpenAPI document is owned by the
committed ``contracts/openapi.json`` (``tests/contracts/test_openapi_snapshot.py``);
these tests prove that no route prefix serves them.
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.main import create_app
from tests.contracts.export_openapi import snapshot_environment

RETIRED_PREFIXES = (
    "/api/sandbox/trigger-runs",
    "/api/sandbox/tests",
    "/api/sandbox/triggers",
    "/api/sandbox/record-triggers",
)


@pytest.fixture(name="application")
def application_fixture(monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    for name, value in snapshot_environment().items():
        monkeypatch.setenv(name, value)
    return create_app()


def test_retired_trigger_routes_have_no_registered_path(application: FastAPI) -> None:
    routes = [
        getattr(route, "path", "")
        for route in application.routes
        if getattr(route, "path", "").startswith("/api/sandbox/")
    ]

    assert [
        path
        for path in routes
        for prefix in RETIRED_PREFIXES
        if path == prefix or path.startswith(prefix + "/")
    ] == []


@pytest.mark.parametrize("prefix", RETIRED_PREFIXES)
def test_retired_trigger_route_is_not_served(application: FastAPI, prefix: str) -> None:
    response = TestClient(application).get(prefix)

    assert response.status_code == 404
