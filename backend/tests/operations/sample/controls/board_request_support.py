"""One actor's board requests: the reply, the phase context and the planned action."""

from __future__ import annotations

from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx

from operations.sample.client import SampleClient
from operations.sample.controls.boards import plan_board_controls
from operations.sample.phases.actions import PhaseExecutionContext

ACTOR_ID = "6e6a48f9-77c2-44cc-8c4d-2f87a73d47e8"


def board_response(
    status: int, body: object | None = None, *, headers: dict[str, str] | None = None
) -> httpx.Response:
    response_headers = dict(headers or {})
    if status in {200, 201, 204}:
        response_headers["X-Request-ID"] = str(uuid4())
    if status == 204:
        return httpx.Response(status, headers=response_headers)
    return httpx.Response(status, headers=response_headers, json=body)


def board_context(
    tmp_path: Path,
    actor_key: str,
    handler: Any,
    *,
    mappings: dict[str, dict[str, str]],
) -> PhaseExecutionContext:
    client = SampleClient(
        "http://sample.test",
        "http://localhost",
        tmp_path / "board-control-requests.jsonl",
        transport=httpx.MockTransport(handler),
    )
    assert client.login("sample@example.test", "fixture-only").status_code == 200
    return PhaseExecutionContext(
        clients={actor_key: client},
        user_ids={actor_key: ACTOR_ID},
        group_ids={},
        department_ids={},
        module_ids={},
        field_ids={},
        mappings=mappings,
        admin_password="fixture-only",
    )


def board_action(dataset, operation: str):
    return next(
        action for action in plan_board_controls(dataset) if action.values["operation"] == operation
    )
