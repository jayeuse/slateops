"""Unit tests for the calculated-link sample control plan, route coverage, and execution."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import httpx
import pytest

from app.systems.openview.automations.schemas import LinkCreateRequest
from operations.sample.client import SampleClient
from operations.sample.controls.actions import execute_control_action, plan_controls
from operations.sample.controls.calculated_links import (
    CALCULATED_LINK_ROUTES,
    OPERATION,
    execute_calculated_link_control,
    plan_calculated_link_controls,
)
from operations.sample.controls.request_verification import verify_request_evidence
from operations.sample.packs.registry import get_pack, pack_keys
from operations.sample.phases.actions import PhaseExecutionContext, SamplePhaseActionError
from operations.sample.scenario import build_dataset
from operations.sample.verification.route_coverage import SEEDER_ROUTES, read_route_evidence

ANCHOR = datetime(2026, 9, 30, tzinfo=UTC).date()


def _uuid(label: str) -> str:
    return str(uuid5(NAMESPACE_URL, label))


def test_the_control_owns_every_calculated_link_and_record_calculated_route() -> None:
    covered = {
        route
        for route in SEEDER_ROUTES
        if route[1].endswith(("/links", "/calculated")) or route[1].startswith("/api/links/")
    }
    assert covered == CALCULATED_LINK_ROUTES


@pytest.mark.parametrize("pack_key", pack_keys())
def test_calculated_link_control_plans_a_same_department_pair_for_every_pack(
    pack_key: str,
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack(pack_key))
    actions = plan_calculated_link_controls(dataset)
    assert len(actions) == 1
    action = actions[0]
    modules = {module.key: module for module in dataset.organization.catalog.modules}
    source = modules[str(action.values["module_key"])]
    target = modules[str(action.values["target_module_key"])]
    assert action.values["operation"] == OPERATION
    assert action.actor_key != "admin"
    assert source.key != target.key
    assert source.department == target.department == action.values["department_key"]
    assert any(
        record.logical_id == action.values["record_key"] and record.module_key == source.key
        for record in dataset.records
    )
    assert action in plan_controls(dataset)


def test_calculated_link_control_guards_missing_phases_peers_records_and_manager(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack("harbor"))
    no_phases = replace(dataset, organization=replace(dataset.organization, phases=None))
    assert plan_calculated_link_controls(no_phases) == ()

    seen_departments: set[str] = set()
    single_per_department = tuple(
        module
        for module in dataset.organization.catalog.modules
        if module.department not in seen_departments and not seen_departments.add(module.department)
    )
    no_peers = replace(
        dataset,
        organization=replace(
            dataset.organization,
            catalog=replace(dataset.organization.catalog, modules=single_per_department),
        ),
    )
    assert plan_calculated_link_controls(no_peers) == ()

    no_records = replace(dataset, records=())
    assert plan_calculated_link_controls(no_records) == ()

    monkeypatch.setattr(
        "operations.sample.controls.calculated_links._manager_key",
        lambda *_args, **_kwargs: "",
    )
    [fallback] = plan_calculated_link_controls(dataset)
    assert fallback.actor_key == "admin"


@pytest.mark.parametrize("pack_key", pack_keys())
def test_calculated_link_control_calls_three_routes_in_order_and_deletes_link(
    tmp_path: Path, pack_key: str
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack(pack_key))
    [action] = plan_calculated_link_controls(dataset)
    module_key = str(action.values["module_key"])
    target_module_key = str(action.values["target_module_key"])
    record_key = str(action.values["record_key"])
    module_id = _uuid(f"module:{module_key}")
    target_module_id = _uuid(f"module:{target_module_key}")
    record_id = _uuid(f"record:{record_key}")
    field_id = _uuid(f"link:{module_key}:{target_module_key}")
    created_at = "2026-10-01T00:00:00Z"
    live_links: dict[str, dict[str, object]] = {}
    calls: list[tuple[str, str]] = []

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
        calls.append((method, path))
        body = json.loads(request.content) if request.content else None

        if method == "POST" and path == f"/api/modules/{module_id}/links":
            payload = LinkCreateRequest.model_validate(body)
            assert payload.name == action.values["link_name"]
            assert str(payload.target_module_id) == target_module_id
            assert payload.multiple_targets is True
            assert payload.multiple_sources is False
            record = {
                "id": field_id,
                "module_id": module_id,
                "name": payload.name,
                "type": "relationship",
                "required": False,
                "position": 5,
                "audit_redacted": False,
                "config": {},
                "relationship_target_module_id": target_module_id,
                "relationship_multiple_targets": payload.multiple_targets,
                "relationship_multiple_sources": payload.multiple_sources,
                "added_by_department_id": _uuid(f"department:{action.values['department_key']}"),
                "created_at": created_at,
                "updated_at": created_at,
                "deleted_at": None,
                "is_deleted": False,
                "performed_by": _uuid(f"user:{action.actor_key}"),
            }
            live_links[field_id] = record
            return httpx.Response(
                201,
                headers={**headers, "Location": f"/api/fields/{field_id}"},
                json=record,
            )
        if method == "GET" and path == f"/api/records/{record_id}/calculated":
            assert field_id in live_links
            return httpx.Response(
                200,
                headers=headers,
                json={"record_id": record_id, "fields": []},
            )
        if method == "DELETE" and path == f"/api/links/{field_id}":
            assert field_id in live_links
            live_links.pop(field_id)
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
            module_ids={module_key: module_id, target_module_key: target_module_id},
            field_ids={},
            mappings={
                "modules": {module_key: module_id, target_module_key: target_module_id},
                "records": {record_key: record_id},
            },
            admin_password="fixture-only",
        )
        result = execute_control_action(action, dataset, context)

    assert calls == [
        ("POST", f"/api/modules/{module_id}/links"),
        ("GET", f"/api/records/{record_id}/calculated"),
        ("DELETE", f"/api/links/{field_id}"),
    ]
    assert live_links == {}
    assert result["outcome"] == "completed"
    assert result["calculated_link_routes"] == len(CALCULATED_LINK_ROUTES)
    assert result["calculated_link_deleted"] is True

    covered = {(row["method"], row["path"]) for row in read_route_evidence(journal)["covered"]}
    assert covered - {("POST", "/api/auth/login")} == CALCULATED_LINK_ROUTES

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
    assert observed["control_requests_verified"] == 2


def test_calculated_link_control_refuses_mismatched_response_and_unplanned_action(
    tmp_path: Path,
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack("harbor"))
    [action] = plan_calculated_link_controls(dataset)
    module_key = str(action.values["module_key"])
    target_module_key = str(action.values["target_module_key"])
    record_key = str(action.values["record_key"])
    module_id = _uuid(f"module:{module_key}")
    target_module_id = _uuid(f"module:{target_module_key}")
    record_id = _uuid(f"record:{record_key}")

    def handler(_request: httpx.Request) -> httpx.Response:
        if _request.url.path == "/api/auth/login":
            return httpx.Response(
                200,
                json={"ok": True},
                headers=[
                    ("Set-Cookie", "slateops_csrf=fixture; Path=/"),
                    ("Set-Cookie", "slateops_access=fixture; Path=/; HttpOnly"),
                ],
            )
        return httpx.Response(
            201,
            headers={"X-Request-ID": _uuid("req")},
            json={
                "id": _uuid("link"),
                "module_id": module_id,
                "name": action.values["link_name"],
                "type": "text",
                "relationship_target_module_id": target_module_id,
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
            module_ids={module_key: module_id, target_module_key: target_module_id},
            field_ids={},
            mappings={
                "modules": {module_key: module_id, target_module_key: target_module_id},
                "records": {record_key: record_id},
            },
            admin_password="fixture-only",
        )
        with pytest.raises(SamplePhaseActionError, match="plan"):
            execute_calculated_link_control(action, dataset, context)
        with pytest.raises(SamplePhaseActionError, match="Unsupported"):
            execute_calculated_link_control(replace(action, key="control:other"), dataset, context)
