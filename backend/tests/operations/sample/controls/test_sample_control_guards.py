"""Unit tests for the module-guard sample control plan, route coverage, and execution."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from uuid import NAMESPACE_URL, uuid4, uuid5

import httpx
import pytest

from app.systems.sandbox.guards.schemas import GuardCreateRequest, GuardLiteral, GuardUpdateRequest
from operations.sample.client import SampleClient
from operations.sample.controls import guards_status_paths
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


def test_guard_control_plans_status_path_and_skips_missing_select_field() -> None:
    harbor = build_dataset("small", 42, ANCHOR, organization=get_pack("harbor"))
    [harbor_action] = plan_guard_controls(harbor)
    assert "status_module_key" in harbor_action.values
    assert "status_field_key" in harbor_action.values
    assert harbor_action.values["admin_steps"] == [
        "preview_purge_status_path_record",
        "purge_status_path_record",
    ]
    assert harbor_action.expected_end_state["status_path_verified"] is True
    assert harbor_action.expected_end_state["status_path_deleted"] is True

    stripped_modules = tuple(
        replace(
            module,
            fields=tuple(field for field in module.fields if field.type != "Select"),
        )
        for module in harbor.organization.catalog.modules
    )
    no_select = replace(
        harbor,
        organization=replace(
            harbor.organization,
            catalog=replace(harbor.organization.catalog, modules=stripped_modules),
        ),
    )
    [no_select_action] = plan_guard_controls(no_select)
    assert "status_module_key" not in no_select_action.values
    assert no_select_action.expected_end_state["status_path_verified"] is False
    assert no_select_action.expected_end_state["status_path_deleted"] is False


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
    status_module_key = str(action.values["status_module_key"])
    status_field_key = str(action.values["status_field_key"])
    status_module_id = _uuid(f"module:{status_module_key}")
    status_field_id = _uuid(f"field:{status_field_key}")
    status_guard_id = _uuid(f"guard:{status_module_key}:status-path")
    temp_record_id = _uuid(f"record:{status_module_key}:status-path")
    created_at = "2026-10-01T00:00:00Z"
    updated_at = "2026-10-01T00:00:01Z"
    patched_at = "2026-10-01T00:00:02Z"
    record_created_at = "2026-10-01T00:00:03Z"
    record_patched_at = "2026-10-01T00:00:04Z"
    live_guards: dict[str, dict[str, object]] = {}
    live_records: dict[str, dict[str, object]] = {}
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

        if method == "POST" and path == f"/api/modules/{module_id}/guards" and (
            isinstance(body, dict) and body.get("kind") == "condition"
        ):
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
                "status_field_id": None,
                "moves": None,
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
        if method == "POST" and path == f"/api/modules/{status_module_id}/guards":
            payload = GuardCreateRequest.model_validate(body)
            assert payload.name == action.values["status_guard_name"]
            assert payload.kind == "status_path"
            assert payload.severity == "refuse"
            assert str(payload.status_field_id) == status_field_id
            assert payload.moves is not None
            assert len(payload.moves) == 2
            record = {
                "id": status_guard_id,
                "module_id": status_module_id,
                "name": payload.name,
                "kind": "status_path",
                "severity": "refuse",
                "match": "all",
                "conditions": [],
                "required_field_id": None,
                "status_field_id": status_field_id,
                "moves": [move.model_dump(by_alias=True, mode="json") for move in payload.moves],
                "message": payload.name,
                "enabled": True,
                "position": 0,
                "added_by_department_id": _uuid(f"department:{action.values['department_key']}"),
                "repair": None,
                "created_at": created_at,
                "updated_at": updated_at,
                "deleted_at": None,
                "is_deleted": False,
                "performed_by": _uuid(f"user:{action.actor_key}"),
            }
            live_guards[status_guard_id] = record
            return httpx.Response(
                201,
                headers={**headers, "Location": f"/api/guards/{status_guard_id}"},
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
        if method == "DELETE" and path.startswith("/api/guards/"):
            deleted_guard_id = path.rsplit("/", 1)[1]
            assert deleted_guard_id in live_guards
            live_guards.pop(deleted_guard_id)
            return httpx.Response(204, headers=headers)
        if method == "POST" and path == "/api/records":
            assert isinstance(body, dict) and body.get("module_id") == status_module_id
            data = dict(body["data"])
            rec_row: dict[str, object] = {
                "id": temp_record_id,
                "module_id": status_module_id,
                "data": data,
                "is_deleted": False,
                "created_at": record_created_at,
                "updated_at": record_created_at,
            }
            live_records[temp_record_id] = rec_row
            return httpx.Response(201, headers=headers, json=rec_row)
        if method == "PATCH" and path == f"/api/records/{temp_record_id}":
            rec_row = dict(live_records[temp_record_id])
            assert request.headers.get("if-match") == f'"{rec_row["updated_at"]}"'
            raw_old = rec_row["data"]
            assert isinstance(raw_old, dict)
            old_data = dict(raw_old)
            new_data = dict(body["data"])
            old_status = old_data.get(status_field_id)
            new_status = new_data.get(status_field_id)
            guard_row = live_guards[status_guard_id]
            moves = guard_row["moves"]
            assert isinstance(moves, list)
            allowed_pairs = {
                (move["from"], move["to"]) for move in moves if isinstance(move, dict)
            }
            if (old_status, new_status) not in allowed_pairs:
                return httpx.Response(
                    409,
                    headers=headers,
                    json={
                        "detail": {
                            "code": "guard_refused",
                            "message": "Refused by a guard",
                            "errors": [
                                {
                                    "code": "guard_refused",
                                    "guard_id": status_guard_id,
                                    "record_id": temp_record_id,
                                    "message": "Status move is not allowed",
                                }
                            ],
                            "warnings": [],
                            "truncated": False,
                        }
                    },
                )
            rec_row["data"] = new_data
            rec_row["updated_at"] = record_patched_at
            live_records[temp_record_id] = rec_row
            return httpx.Response(200, headers=headers, json=rec_row)
        if method == "DELETE" and path == f"/api/records/{temp_record_id}":
            live_records[temp_record_id]["is_deleted"] = True
            return httpx.Response(204, headers=headers)
        if method == "POST" and path == f"/api/records/{temp_record_id}/purge/preview":
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "token": "purge-token",
                    "confirmation_name": str(action.values["status_temporary_name"]),
                    "impact": {
                        "target_id": temp_record_id,
                        "operation": "purge",
                        "blockers": [],
                        "rows": [],
                    },
                },
            )
        if method == "POST" and path == f"/api/records/{temp_record_id}/purge":
            live_records.pop(temp_record_id)
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "impact": {"target_id": temp_record_id, "operation": "purge", "blockers": []},
                    "operation_id": _uuid("purge-op"),
                },
            )
        raise AssertionError(f"Unexpected request: {method} {path}")

    journal = tmp_path / "manager.jsonl"
    actor_id = _uuid(f"user:{action.actor_key}")
    admin_id = _uuid("user:admin")
    all_module_ids = {
        module.key: (
            status_module_id if module.key == status_module_key else _uuid(f"module:{module.key}")
        )
        for module in dataset.organization.catalog.modules
    }
    all_field_ids = {
        f"{mod_key}:{f_key}": _uuid(f"field:{mod_key}:{f_key}")
        for mod_key, mod_fields in dataset.field_ids.items()
        for f_key in mod_fields
    }
    all_user_ids = {
        person.key: _uuid(f"user:{person.key}")
        for person in dataset.organization.actors.people
    }
    all_user_ids.update({action.actor_key: actor_id, "admin": admin_id})
    with SampleClient(
        "https://api.example.test",
        "https://workspace.example.test",
        journal,
        transport=httpx.MockTransport(handler),
    ) as client:
        assert client.login(f"{action.actor_key}@example.test", "fixture-only").status_code == 200
        context = PhaseExecutionContext(
            clients={action.actor_key: client, "admin": client},
            user_ids=all_user_ids,
            group_ids={},
            department_ids={str(action.values["department_key"]): _uuid("dept")},
            module_ids=all_module_ids,
            field_ids=all_field_ids,
            mappings={
                "modules": all_module_ids,
                "fields": all_field_ids,
            },
            admin_password="fixture-only",
        )
        result = execute_control_action(action, dataset, context)

    assert calls == [
        ("POST", f"/api/modules/{module_id}/guards", None),
        ("GET", f"/api/modules/{module_id}/guards", None),
        ("PATCH", f"/api/guards/{guard_id}", updated_at),
        ("DELETE", f"/api/guards/{guard_id}", None),
        ("POST", f"/api/modules/{status_module_id}/guards", None),
        ("POST", "/api/records", None),
        ("PATCH", f"/api/records/{temp_record_id}", f'"{record_created_at}"'),
        ("PATCH", f"/api/records/{temp_record_id}", f'"{record_patched_at}"'),
        ("DELETE", f"/api/records/{temp_record_id}", None),
        ("POST", f"/api/records/{temp_record_id}/purge/preview", None),
        ("POST", f"/api/records/{temp_record_id}/purge", None),
        ("DELETE", f"/api/guards/{status_guard_id}", None),
    ]
    assert live_guards == {}
    assert live_records == {}
    assert result["outcome"] == "completed"
    assert result["guard_routes"] == len(GUARD_ROUTES)
    assert result["guard_deleted"] is True
    assert result["status_path_verified"] is True
    assert result["status_path_deleted"] is True

    covered = {(row["method"], row["path"]) for row in read_route_evidence(journal)["covered"]}
    status_path_record_routes = {
        ("POST", "/api/records"),
        ("PATCH", "/api/records/{record_id}"),
        ("DELETE", "/api/records/{record_id}"),
        ("POST", "/api/records/{record_id}/purge/preview"),
        ("POST", "/api/records/{record_id}/purge"),
    }
    assert covered - {("POST", "/api/auth/login")} == GUARD_ROUTES | status_path_record_routes

    observed = {"control_requests_verified": 0}
    issues: list[str] = []
    verify_request_evidence(
        dataset,
        {"operator_id": admin_id},
        action,
        result,
        all_user_ids,
        admin_id,
        set(),
        observed,
        issues,
    )
    assert issues == []
    assert observed["control_requests_verified"] == 10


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


def test_guard_control_skips_status_path_execution_when_select_fields_are_absent(
    tmp_path: Path,
) -> None:
    harbor = build_dataset("small", 42, ANCHOR, organization=get_pack("harbor"))
    stripped_modules = tuple(
        replace(
            module,
            fields=tuple(field for field in module.fields if field.type != "Select"),
        )
        for module in harbor.organization.catalog.modules
    )
    no_select = replace(
        harbor,
        organization=replace(
            harbor.organization,
            catalog=replace(harbor.organization.catalog, modules=stripped_modules),
        ),
    )
    [action] = plan_guard_controls(no_select)
    module_key = str(action.values["module_key"])
    field_key = str(action.values["field_key"])
    module_id = _uuid(f"module:{module_key}")
    field_id = _uuid(f"field:{field_key}")
    guard_id = _uuid(f"guard:{module_key}")
    updated_at = "2026-10-01T00:00:01Z"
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
        calls.append((request.method, request.url.path))
        headers = {"X-Request-ID": _uuid(f"req:{len(calls)}")}
        if request.method == "POST":
            return httpx.Response(
                201,
                headers=headers,
                json={
                    "id": guard_id,
                    "module_id": module_id,
                    "name": action.values["guard_name"],
                    "kind": "condition",
                    "severity": "refuse",
                    "message": action.values["message"],
                    "enabled": True,
                    "is_deleted": False,
                    "updated_at": updated_at,
                },
            )
        if request.method == "GET":
            return httpx.Response(200, headers=headers, json={"items": [{"id": guard_id}]})
        if request.method == "PATCH":
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "id": guard_id,
                    "module_id": module_id,
                    "severity": "warn",
                    "message": action.values["edited_message"],
                    "is_deleted": False,
                },
            )
        return httpx.Response(204, headers=headers)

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
        result = execute_guard_control(action, no_select, context)

    assert calls == [
        ("POST", f"/api/modules/{module_id}/guards"),
        ("GET", f"/api/modules/{module_id}/guards"),
        ("PATCH", f"/api/guards/{guard_id}"),
        ("DELETE", f"/api/guards/{guard_id}"),
    ]
    assert result["status_path_verified"] is False
    assert result["status_path_deleted"] is False


def test_status_path_control_removes_its_guard_when_a_later_step_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    guard_id = str(uuid4())
    module_id = str(uuid4())
    field_id = str(uuid4())
    deleted: list[tuple[str, str]] = []

    class _Client:
        def request(self, method: str, path: str) -> httpx.Response:
            deleted.append((method, path))
            return httpx.Response(204)

    guard = {
        "id": guard_id,
        "module_id": module_id,
        "kind": "status_path",
        "status_field_id": field_id,
        "enabled": True,
        "is_deleted": False,
    }
    monkeypatch.setattr(
        guards_status_paths,
        "_mapped_id",
        lambda context, group, key, *, step: module_id if group == "modules" else field_id,
    )
    monkeypatch.setattr(
        guards_status_paths, "_client", lambda context, actor_key, *, step: _Client()
    )
    action = SimpleNamespace(
        key="control",
        actor_key="manager",
        values={
            "status_module_key": "orders",
            "status_field_key": "orders:status",
            "status_start_option_id": str(uuid4()),
            "status_allowed_option_id": str(uuid4()),
            "status_disallowed_option_id": str(uuid4()),
            "status_guard_name": "Sample status path",
        },
    )

    with pytest.raises(SamplePhaseActionError, match="record source is unavailable"):
        guards_status_paths.exercise_status_path(
            action,
            SimpleNamespace(records=[], field_ids={}),
            SimpleNamespace(),
            [{}],
            [],
            lambda *args, **kwargs: httpx.Response(201, json=guard),
            on_substep=None,
        )

    assert deleted == [("DELETE", f"/api/guards/{guard_id}")]
