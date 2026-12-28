"""Comms route sets couple real API registration, sample coverage and frontend calls."""

from __future__ import annotations

import json
from functools import cache

import pytest

from app.main import create_app
from operations.sample.verification.route_coverage import SEEDER_ROUTES
from tests.operations.sample.controls.comms_support import (
    CONTENT_ROUTES,
    MESSAGE_ROUTES,
    SETTINGS_ROUTES,
    STRUCTURE_ROUTES,
)
from tests.operations.sample.verification.test_frontend_route_coverage import _shape
from tests.repository import REPOSITORY_ROOT

SEARCH_ROUTES = frozenset({("GET", "/api/comms/search")})


@cache
def _api_routes() -> frozenset[tuple[str, str]]:
    return frozenset(
        (method.upper(), _shape(path))
        for path, methods in create_app().openapi()["paths"].items()
        for method in methods
        if method in {"get", "post", "put", "patch", "delete"}
    )


@cache
def _seeder_routes() -> frozenset[tuple[str, str]]:
    return frozenset((method, _shape(path)) for method, path in SEEDER_ROUTES)


@cache
def _manifest_routes() -> frozenset[tuple[str, str]]:
    manifest = json.loads(
        (REPOSITORY_ROOT / "frontend/api-route-manifest.json").read_text(encoding="utf-8")
    )
    return frozenset((row["method"], _shape(row["path"])) for row in manifest)


@pytest.mark.parametrize(
    ("routes", "count"),
    [
        pytest.param(STRUCTURE_ROUTES, 19, id="structure"),
        pytest.param(CONTENT_ROUTES, 16, id="content"),
        pytest.param(SETTINGS_ROUTES, 27, id="settings"),
        pytest.param(MESSAGE_ROUTES, 8, id="messages"),
        pytest.param(SEARCH_ROUTES, 1, id="search"),
    ],
)
def test_comms_routes_couple_api_sample_and_frontend_registration(
    routes: frozenset[tuple[str, str]], count: int
) -> None:
    expected = {(method, _shape(path)) for method, path in routes}
    assert len(expected) == count
    assert expected <= _api_routes()
    assert expected <= _seeder_routes()
    assert expected <= _manifest_routes()
