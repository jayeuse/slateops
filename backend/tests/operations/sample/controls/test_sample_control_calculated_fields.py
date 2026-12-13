"""Unit tests for the calculated-field sample control plan, route coverage, and execution."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import httpx
import pytest

from app.systems.openview.automations.schemas import (
    CalculatedFieldCheckRequest,
    CalculatedFieldCreateRequest,
    CalculatedFieldUpdateRequest,
)
from operations.sample.client import SampleClient
from operations.sample.controls.actions import execute_control_action, plan_controls
from operations.sample.controls.calculated_fields import (
    CALCULATED_FIELD_ROUTES,
    OPERATION,
    execute_calculated_field_control,
    plan_calculated_field_controls,
)
from operations.sample.controls.request_verification import verify_request_evidence
from operations.sample.packs.registry import get_pack, pack_keys
from operations.sample.phases.actions import PhaseExecutionContext, SamplePhaseActionError
from operations.sample.scenario import build_dataset
from operations.sample.verification.route_coverage import SEEDER_ROUTES, read_route_evidence

ANCHOR = datetime(2026, 9, 30, tzinfo=UTC).date()


def _uuid(label: str) -> str:
    return str(uuid5(NAMESPACE_URL, label))


def test_the_control_owns_every_calculated_field_route_of_the_coverage_list() -> None:
    covered = {route for route in SEEDER_ROUTES if "calculated-field" in route[1]}
    assert covered == CALCULATED_FIELD_ROUTES


@pytest.mark.parametrize("pack_key", pack_keys())
def test_calculated_field_control_plans_a_numeric_module_for_every_pack(pack_key: str) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack(pack_key))
    actions = plan_calculated_field_controls(dataset)
    assert len(actions) == 1
    action = actions[0]
    assert action.values["operation"] == OPERATION
    assert action.actor_key != "admin"
    assert action in plan_controls(dataset)


def test_calculated_field_control_guards_missing_phases_missing_numbers_and_missing_manager(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack("harbor"))
    no_phases = replace(dataset, organization=replace(dataset.organization, phases=None))
    assert plan_calculated_field_controls(no_phases) == ()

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
    assert plan_calculated_field_controls(no_numbers) == ()

    monkeypatch.setattr(
        "operations.sample.controls.calculated_fields._manager_key",
        lambda *_args, **_kwargs: "",
    )
    [fallback] = plan_calculated_field_controls(dataset)
    assert fallback.actor_key == "admin"


@pytest.mark.parametrize("pack_key", pack_keys())
def test_calculated_field_control_calls_four_routes_in_order_and_deletes_field(
    tmp_path: Path, pack_key: str
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack(pack_key))
    [action] = plan_calculated_field_controls(dataset)
    module_key = str(action.values["module_key"])
    module_id = _uuid(f"module:{module_key}")
    field_id = _uuid(f"calculated:{module_key}")
    created_at = "2026-10-01T00:00:00Z"
    updated_at = "2026-10-01T00:00:01Z"
    patched_at = "2026-10-01T00:00:02Z"
    live_fields: dict[str, dict[str, object]] = {}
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

        if method == "POST" and path == f"/api/modules/{module_id}/calculated-field-checks":
            payload = CalculatedFieldCheckRequest.model_validate(body)
            assert payload.name == action.values["field_name"]
            assert payload.expression == action.values["expression"]
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "expression": "{f:1} + {f:2}",
                    "kind": "formula",
                    "result_type": "decimal",
                    "preview": None,
                    "warnings": [],
                },
            )
        if method == "POST" and path == f"/api/modules/{module_id}/calculated-fields":
            payload = CalculatedFieldCreateRequest.model_validate(body)
            assert payload.name == action.values["field_name"]
            assert payload.expression == action.values["expression"]
            record = {
                "id": field_id,
                "module_id": module_id,
                "name": payload.name,
                "type": "calculated",
                "required": False,
                "position": 5,
                "audit_redacted": False,
                "config": {
                    "expression": "{f:1} + {f:2}",
                    "kind": "formula",
                    "result_type": "decimal",
                    "repair": None,
                },
                "relationship_target_module_id": None,
                "relationship_multiple_targets": None,
                "relationship_multiple_sources": None,
                "added_by_department_id": _uuid(f"department:{action.values['department_key']}"),
                "created_at": created_at,
                "updated_at": updated_at,
                "deleted_at": None,
                "is_deleted": False,
                "performed_by": _uuid(f"user:{action.actor_key}"),
            }
            live_fields[field_id] = record
            return httpx.Response(
                201,
                headers={**headers, "Location": f"/api/fields/{field_id}"},
                json=record,
            )
        if method == "PATCH" and path == f"/api/calculated-fields/{field_id}":
            payload = CalculatedFieldUpdateRequest.model_validate(body)
            assert request.headers.get("if-match") == updated_at
            assert payload.name == action.values["edited_name"]
            assert payload.expression == action.values["edited_expression"]
            record = dict(live_fields[field_id])
            record["name"] = payload.name
            record["updated_at"] = patched_at
            live_fields[field_id] = record
            return httpx.Response(200, headers=headers, json=record)
        if method == "DELETE" and path == f"/api/calculated-fields/{field_id}":
            assert field_id in live_fields
            live_fields.pop(field_id)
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
            field_ids={},
            mappings={"modules": {module_key: module_id}},
            admin_password="fixture-only",
        )
        result = execute_control_action(action, dataset, context)

    assert calls == [
        ("POST", f"/api/modules/{module_id}/calculated-field-checks", None),
        ("POST", f"/api/modules/{module_id}/calculated-fields", None),
        ("PATCH", f"/api/calculated-fields/{field_id}", updated_at),
        ("DELETE", f"/api/calculated-fields/{field_id}", None),
    ]
    assert live_fields == {}
    assert result["outcome"] == "completed"
    assert result["calculated_field_routes"] == len(CALCULATED_FIELD_ROUTES)
    assert result["calculated_field_deleted"] is True

    covered = {(row["method"], row["path"]) for row in read_route_evidence(journal)["covered"]}
    assert covered - {("POST", "/api/auth/login")} == CALCULATED_FIELD_ROUTES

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
    assert observed["control_requests_verified"] == 4


def test_calculated_field_control_refuses_missing_updated_at_and_unplanned_action(
    tmp_path: Path,
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack("harbor"))
    [action] = plan_calculated_field_controls(dataset)
    module_key = str(action.values["module_key"])
    module_id = _uuid(f"module:{module_key}")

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
        if request.url.path.endswith("/calculated-field-checks"):
            return httpx.Response(
                200,
                headers=headers,
                json={"expression": "{f:1}", "kind": "formula", "result_type": "decimal"},
            )
        return httpx.Response(
            201,
            headers=headers,
            json={
                "id": _uuid("field"),
                "module_id": module_id,
                "name": action.values["field_name"],
                "type": "calculated",
                "is_deleted": False,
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
            field_ids={},
            mappings={"modules": {module_key: module_id}},
            admin_password="fixture-only",
        )
        with pytest.raises(SamplePhaseActionError, match="updated_at"):
            execute_calculated_field_control(action, dataset, context)
        with pytest.raises(SamplePhaseActionError, match="Unsupported"):
            execute_calculated_field_control(replace(action, key="control:other"), dataset, context)
