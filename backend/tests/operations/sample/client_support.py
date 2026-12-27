"""Signed-in sample clients for tests, and the one fake reply of the sign-in route."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from operations.sample.client import SampleClient


def login_reply() -> httpx.Response:
    """A sign-in that worked: the two cookies that the sample client needs."""
    return httpx.Response(
        200,
        headers=[
            ("Set-Cookie", "slateops_csrf=fixture-csrf; Path=/; SameSite=Lax"),
            ("Set-Cookie", "slateops_access=fixture; Path=/; HttpOnly; SameSite=Lax"),
        ],
        json={"authenticated": True, "setup_required": False},
    )


def login_response(request: httpx.Request) -> httpx.Response | None:
    """The sign-in reply, or nothing when `request` is for another route."""
    return login_reply() if request.url.path == "/api/auth/login" else None


def signed_in_client(
    tmp_path: Path, handler: Callable[[httpx.Request], httpx.Response]
) -> SampleClient:
    """A signed-in sample client whose requests go to the fake `handler`."""
    client = SampleClient(
        "http://sample.test",
        "http://localhost",
        tmp_path / "requests.jsonl",
        transport=httpx.MockTransport(handler),
    )
    assert client.login("sample@example.test", "fixture-only").status_code == 200
    return client


def app_client(api: TestClient, journal: Path) -> SampleClient:
    """A signed-in sample client whose requests go to the test app `api`."""
    def forward(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/auth/login":
            return login_reply()
        headers = {key: value for key, value in request.headers.items() if key != "host"}
        response = api.request(request.method, str(request.url), content=request.content,
                               headers=headers)  # fmt: skip
        return httpx.Response(
            response.status_code, headers=response.headers, content=response.content
        )

    client = SampleClient("http://testserver", "http://localhost:3000", journal,
                          transport=httpx.MockTransport(forward))  # fmt: skip
    assert client.login("fixture@example.test", "fixture-only").status_code == 200
    return client
