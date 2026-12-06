"""Unit tests for the module-guard sample control plan, route coverage, and execution."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import httpx
import pytest

from app.systems.sandbox.guards.schemas import GuardCreateRequest, GuardLiteral, GuardUpdateRequest
from operations.sample.client import SampleClient
from operations.sample.controls.actions import execute_control_action, plan_controls
from operations.sample.controls.calculated_fields import plan_calculated_field_controls
from operations.sample.controls.guards import (
    GUARD_ROUTES,
    OPERATION,
    execute_guard_control,
    plan_guard_controls,
)
from operations.sample.controls.request_verification import verify_request_evidence
from operations.sample.packs.registry import get_pack, pack_keys
from operations.sample.phases.actions import PhaseExecutionContext, SamplePhaseActionError
from operations.sample.scenario import build_dataset
from operations.sample.verification.route_coverage import SEEDER_ROUTES, read_route_evidence

ANCHOR = datetime(2026, 9, 30, tzinfo=UTC).date()


def _uuid(label: str) -> str:
    return str(uuid5(NAMESPACE_URL, label))


def test_the_control_owns_every_guard_route_of_the_coverage_list() -> None:
    covered = {route for route in SEEDER_ROUTES if "/guards" in route[1]}
    assert covered == GUARD_ROUTES


@pytest.mark.parametrize("pack_key", pack_keys())
def test_guard_control_plans_a_numeric_module_for_every_pack(pack_key: str) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack(pack_key))
    actions = plan_guard_controls(dataset)
    assert len(actions) == 1
    action = actions[0]
    [calc_action] = plan_calculated_field_controls(dataset)
    assert action.values["operation"] == OPERATION
    assert action.values["module_key"] == calc_action.values["module_key"]
    assert action.actor_key == calc_action.actor_key != "admin"
    module = next(
        item
        for item in dataset.organization.catalog.modules
        if item.key == action.values["module_key"]
    )
    field_key = str(action.values["field_key"]).split(":", 1)[1]
    field = next(item for item in module.fields if item.key == field_key)
    assert field.type in {"Number", "Integer"}
    assert action in plan_controls(dataset)


def test_guard_control_guards_missing_phases_missing_numbers_and_missing_manager(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack("harbor"))
    no_phases = replace(dataset, organization=replace(dataset.organization, phases=None))
    assert plan_guard_controls(no_phases) == ()

    stripped_modules = tuple(
        replace(
            module,
            fields=tuple(
                field for field in module.fields if field.type not in {"Number", "Integer"}
            ),
        )
        for module in dataset.organization.catalog.modules
    )
    no_numbers = replace(
        dataset,
        organization=replace(
            dataset.organization,
            catalog=replace(dataset.organization.catalog, modules=stripped_modules),
        ),
    )
    assert plan_guard_controls(no_numbers) == ()

    monkeypatch.setattr(
        "operations.sample.controls.calculated_fields._manager_key",
        lambda *_args, **_kwargs: "",
    )
    monkeypatch.setattr(
        "operations.sample.controls.guards._manager_key",
        lambda *_args, **_kwargs: "",
    )
    [fallback] = plan_guard_controls(dataset)
    assert fallback.actor_key == "admin"

    single_numeric_modules = tuple(
        replace(
            module,
            fields=(
                *([next(f for f in module.fields if f.type in {"Number", "Integer"})]
                  if any(f.type in {"Number", "Integer"} for f in module.fields)
                  else []),
                *(f for f in module.fields if f.type not in {"Number", "Integer"}),
            ),
        )
        for module in dataset.organization.catalog.modules
    )
    single_numeric = replace(
        dataset,
        organization=replace(
            dataset.organization,
            catalog=replace(dataset.organization.catalog, modules=single_numeric_modules),
        ),
    )
    assert plan_calculated_field_controls(single_numeric) == ()
    [single_fallback] = plan_guard_controls(single_numeric)
    assert single_fallback.actor_key == "admin"


@pytest.mark.parametrize("pack_key", pack_keys())
def test_guard_control_calls_four_routes_in_order_and_deletes_guard(
    tmp_path: Path, pack_key: str
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack(pack_key))
    [action] = plan_guard_controls(dataset)
    module_key = str(action.values["module_key"])
    field_key = str(action.values["field_key"])
    module_id = _uuid(f"module:{module_key}")
    field_id = _uuid(f"field:{field_key}")
    guard_id = _uuid(f"guard:{module_key}")
    created_at = "2026-10-01T00:00:00Z"
    updated_at = "2026-10-01T00:00:01Z"
    patched_at = "2026-10-01T00:00:02Z"
    live_guards: dict[str, dict[str, object]] = {}
    calls: list[tuple[str, str, str | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/auth/login":
            return httpx.Response(
                200,
                json={"ok": True},
                headers=[
                    ("Set-Cookie", "slateops_csrf=fixture; Path=/"),
                    ("Set-Cookie", "slateops_access=fixture; Path=/; HttpOnly"),
                ],
            )
        headers = {"X-Request-ID": _uuid(f"req:{len(calls)}")}
        path, method = request.url.path, request.method
        calls.append((method, path, request.headers.get("if-match")))
        body = json.loads(request.content) if request.content else None

        if method == "POST" and path == f"/api/modules/{module_id}/guards":
            payload = GuardCreateRequest.model_validate(body)
            assert payload.name == action.values["guard_name"]
            assert payload.kind == "condition"
            assert payload.severity == "refuse"
            assert payload.match == "all"
            assert payload.message == action.values["message"]
            assert payload.enabled is True
            assert len(payload.conditions) == 1
            assert payload.conditions[0].left == f"{{f:{field_id}}}"
            assert payload.conditions[0].operator == "<"
            assert payload.conditions[0].right == GuardLiteral(literal=0)
            record: dict[str, object] = {
                "id": guard_id,
                "module_id": module_id,
                "name": payload.name,
                "kind": payload.kind,
                "severity": payload.severity,
                "match": payload.match,
                "conditions": [
                    {
                        "left": f"{{f:{field_id}}}",
                        "operator": "<",
                        "right": {"literal": 0.0},
                    }
                ],
                "required_field_id": None,
                "message": payload.message,
                "enabled": payload.enabled,
                "position": 0,
                "added_by_department_id": _uuid(f"department:{action.values['department_key']}"),
                "repair": None,
                "created_at": created_at,
                "updated_at": updated_at,
                "deleted_at": None,
                "is_deleted": False,
                "performed_by": _uuid(f"user:{action.actor_key}"),
            }
            live_guards[guard_id] = record
            return httpx.Response(
                201,
                headers={**headers, "Location": f"/api/guards/{guard_id}"},
                json=record,
            )
        if method == "GET" and path == f"/api/modules/{module_id}/guards":
            assert guard_id in live_guards
            items = list(live_guards.values())
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "items": items,
                    "pagination": {
                        "limit": 25,
                        "offset": 0,
                        "count": len(items),
                        "total": len(items),
                        "has_more": False,
                    },
                },
            )
        if method == "PATCH" and path == f"/api/guards/{guard_id}":
            payload = GuardUpdateRequest.model_validate(body)
            assert request.headers.get("if-match") == updated_at
            assert payload.severity == "warn"
            assert payload.message == action.values["edited_message"]
            record = dict(live_guards[guard_id])
            record["severity"] = payload.severity
            record["message"] = payload.message
            record["updated_at"] = patched_at
            live_guards[guard_id] = record
            return httpx.Response(200, headers=headers, json=record)
        if method == "DELETE" and path == f"/api/guards/{guard_id}":
            assert guard_id in live_guards
            live_guards.pop(guard_id)
            return httpx.Response(204, headers=headers)
        raise AssertionError(f"Unexpected request: {method} {path}")

    journal = tmp_path / "manager.jsonl"
    actor_id = _uuid(f"user:{action.actor_key}")
    admin_id = _uuid("user:admin")
    with SampleClient(
        "https://api.example.test",
        "https://workspace.example.test",
        journal,
        transport=httpx.MockTransport(handler),
    ) as client:
        assert client.login(f"{action.actor_key}@example.test", "fixture-only").status_code == 200
        context = PhaseExecutionContext(
            clients={action.actor_key: client},
            user_ids={action.actor_key: actor_id, "admin": admin_id},
            group_ids={},
            department_ids={str(action.values["department_key"]): _uuid("dept")},
            module_ids={module_key: module_id},
            field_ids={field_key: field_id},
            mappings={
                "modules": {module_key: module_id},
                "fields": {field_key: field_id},
            },
            admin_password="fixture-only",
        )
        result = execute_control_action(action, dataset, context)

    assert calls == [
        ("POST", f"/api/modules/{module_id}/guards", None),
        ("GET", f"/api/modules/{module_id}/guards", None),
        ("PATCH", f"/api/guards/{guard_id}", updated_at),
        ("DELETE", f"/api/guards/{guard_id}", None),
    ]
    assert live_guards == {}
    assert result["outcome"] == "completed"
    assert result["guard_routes"] == len(GUARD_ROUTES)
    assert result["guard_deleted"] is True

    covered = {(row["method"], row["path"]) for row in read_route_evidence(journal)["covered"]}
    assert covered - {("POST", "/api/auth/login")} == GUARD_ROUTES

    observed = {"control_requests_verified": 0}
    issues: list[str] = []
    verify_request_evidence(
        dataset,
        {"operator_id": admin_id},
        action,
        result,
        {action.actor_key: actor_id},
        admin_id,
        set(),
        observed,
        issues,
    )
    assert issues == []
    assert observed["control_requests_verified"] == 3


def test_guard_control_refuses_missing_updated_at_missing_list_item_and_unplanned_action(
    tmp_path: Path,
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack("harbor"))
    [action] = plan_guard_controls(dataset)
    module_key = str(action.values["module_key"])
    field_key = str(action.values["field_key"])
    module_id = _uuid(f"module:{module_key}")
    field_id = _uuid(f"field:{field_key}")
    guard_id = _uuid("guard")
    return_updated_at = False

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/auth/login":
            return httpx.Response(
                200,
                json={"ok": True},
                headers=[
                    ("Set-Cookie", "slateops_csrf=fixture; Path=/"),
                    ("Set-Cookie", "slateops_access=fixture; Path=/; HttpOnly"),
                ],
            )
        headers = {"X-Request-ID": _uuid("req")}
        if request.method == "POST":
            payload: dict[str, object] = {
                "id": guard_id,
                "module_id": module_id,
                "name": action.values["guard_name"],
                "kind": "condition",
                "severity": "refuse",
                "message": action.values["message"],
                "enabled": True,
                "is_deleted": False,
            }
            if return_updated_at:
                payload["updated_at"] = "2026-10-01T00:00:01Z"
            return httpx.Response(201, headers=headers, json=payload)
        return httpx.Response(
            200,
            headers=headers,
            json={
                "items": [],
                "pagination": {"limit": 25, "offset": 0, "count": 0, "total": 0, "has_more": False},
            },
        )

    with SampleClient(
        "https://api.example.test",
        "https://workspace.example.test",
        tmp_path / "manager.jsonl",
        transport=httpx.MockTransport(handler),
    ) as client:
        assert client.login("mgr@example.test", "fixture-only").status_code == 200
        context = PhaseExecutionContext(
            clients={action.actor_key: client},
            user_ids={action.actor_key: _uuid("mgr")},
            group_ids={},
            department_ids={},
            module_ids={module_key: module_id},
            field_ids={field_key: field_id},
            mappings={"modules": {module_key: module_id}, "fields": {field_key: field_id}},
            admin_password="fixture-only",
        )
        with pytest.raises(SamplePhaseActionError, match="updated_at"):
            execute_guard_control(action, dataset, context)
        return_updated_at = True
        with pytest.raises(SamplePhaseActionError, match="list"):
            execute_guard_control(action, dataset, context)
        with pytest.raises(SamplePhaseActionError, match="Unsupported"):
            execute_guard_control(replace(action, key="control:other"), dataset, context)
