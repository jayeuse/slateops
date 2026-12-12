"""Unit tests for the module-automation sample control plan, route coverage, and execution."""

from __future__ import annotations

import json
from contextlib import ExitStack
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import httpx
import pytest

from app.systems.sandbox.automations.schemas import (
    AutomationCreateRequest,
    AutomationTrialRequest,
    AutomationUpdateRequest,
)
from operations.sample.client import SampleClient
from operations.sample.controls.actions import execute_control_action, plan_controls
from operations.sample.controls.automations import (
    AUTOMATION_ROUTES,
    OPERATION,
    execute_automation_control,
    plan_automation_controls,
)
from operations.sample.controls.calculated_fields import plan_calculated_field_controls
from operations.sample.controls.request_verification import verify_request_evidence
from operations.sample.packs.registry import get_pack, pack_keys
from operations.sample.phases.actions import PhaseExecutionContext, SamplePhaseActionError
from operations.sample.scenario import build_dataset
from operations.sample.verification.route_coverage import SEEDER_ROUTES, read_route_evidence

ANCHOR = datetime(2026, 9, 30, tzinfo=UTC).date()


def _uuid(label: str) -> str:
    return str(uuid5(NAMESPACE_URL, label))


def test_the_control_owns_every_automation_route_of_the_coverage_list() -> None:
    covered = {
        route
        for route in SEEDER_ROUTES
        if "/automations" in route[1] or "/automation-" in route[1]
    }
    assert covered == AUTOMATION_ROUTES


@pytest.mark.parametrize("pack_key", pack_keys())
def test_automation_control_plans_a_numeric_module_and_record_for_every_pack(
    pack_key: str,
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack(pack_key))
    actions = plan_automation_controls(dataset)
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
    assert any(
        record.module_key == module.key and record.logical_id == action.values["record_key"]
        for record in dataset.records
    )
    assert action in plan_controls(dataset)


def test_automation_control_plans_date_and_schedule_and_skips_missing_date_field() -> None:
    harbor = build_dataset("small", 42, ANCHOR, organization=get_pack("harbor"))
    [harbor_action] = plan_automation_controls(harbor)
    assert "date_field_key" in harbor_action.values
    assert harbor_action.values["date_rule_name"] == "Upcoming date notice"
    assert harbor_action.values["schedule_rule_name"] == "Monthly review notice"
    assert harbor_action.expected_end_state["date_automation_deleted"] is True
    assert harbor_action.expected_end_state["scheduled_automation_deleted"] is True

    stripped_modules = tuple(
        replace(
            module,
            fields=tuple(
                field
                for field in module.fields
                if module.key != harbor_action.values["module_key"]
                or field.type not in {"Date", "Date/Time"}
            ),
        )
        for module in harbor.organization.catalog.modules
    )
    no_dates = replace(
        harbor,
        organization=replace(
            harbor.organization,
            catalog=replace(harbor.organization.catalog, modules=stripped_modules),
        ),
    )
    [no_date_action] = plan_automation_controls(no_dates)
    assert "date_field_key" not in no_date_action.values
    assert no_date_action.values["schedule_rule_name"] == "Monthly review notice"
    assert no_date_action.expected_end_state["date_automation_deleted"] is False
    assert no_date_action.expected_end_state["scheduled_automation_deleted"] is True

    manufacturer = build_dataset("small", 42, ANCHOR, organization=get_pack("manufacturer"))
    [mfg_action] = plan_automation_controls(manufacturer)
    assert "date_field_key" not in mfg_action.values
    assert mfg_action.expected_end_state["date_automation_deleted"] is False
    assert mfg_action.expected_end_state["scheduled_automation_deleted"] is True


def test_automation_control_guards_missing_phases_numbers_records_and_manager(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack("harbor"))
    no_phases = replace(dataset, organization=replace(dataset.organization, phases=None))
    assert plan_automation_controls(no_phases) == ()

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
    assert plan_automation_controls(no_numbers) == ()

    no_records = replace(dataset, records=())
    assert plan_automation_controls(no_records) == ()

    monkeypatch.setattr(
        "operations.sample.controls.calculated_fields._manager_key",
        lambda *_args, **_kwargs: "",
    )
    monkeypatch.setattr(
        "operations.sample.controls.automations._manager_key",
        lambda *_args, **_kwargs: "",
    )
    [fallback] = plan_automation_controls(dataset)
    assert fallback.actor_key == "admin"


@pytest.mark.parametrize("pack_key", pack_keys())
def test_automation_control_calls_all_nine_routes_and_deletes_rule(
    tmp_path: Path, pack_key: str
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack(pack_key))
    [action] = plan_automation_controls(dataset)
    department_key = str(action.values["department_key"])
    module_key = str(action.values["module_key"])
    field_key = str(action.values["field_key"])
    record_key = str(action.values["record_key"])
    department_id = _uuid(f"department:{department_key}")
    module_id = _uuid(f"module:{module_key}")
    field_id = _uuid(f"field:{field_key}")
    record_id = _uuid(f"record:{record_key}")
    rule_id = _uuid(f"automation:{module_key}")
    cross_module_key = str(action.values["cross_module_key"])
    cross_target_module_key = str(action.values["cross_target_module_key"])
    cross_link_key = str(action.values["cross_link_key"])
    cross_department_key = str(action.values["cross_department_key"])
    cross_actor_key = str(action.values["cross_actor_key"])
    cross_approver_key = str(action.values["cross_approver_key"])
    cross_module_id = _uuid(f"module:{cross_module_key}")
    cross_target_module_id = _uuid(f"module:{cross_target_module_key}")
    cross_link_field_id = _uuid(f"relationship:{cross_link_key}")
    cross_department_id = _uuid(f"department:{cross_department_key}")
    cross_rule_id = _uuid(f"automation:cross:{cross_module_key}")
    cross_fingerprint = "a" * 64
    created_at = "2026-10-01T00:00:00Z"
    updated_at = "2026-10-01T00:00:01Z"
    patched_at = "2026-10-01T00:00:02Z"
    live_rules: dict[str, dict[str, object]] = {}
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

        if method == "GET" and path == f"/api/modules/{module_id}/automation-targets":
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "modules": [
                        {
                            "id": module_id,
                            "name": "Target Module",
                            "fields": [
                                {
                                    "id": field_id,
                                    "name": "Amount",
                                    "type": "number",
                                    "required": False,
                                    "options": None,
                                }
                            ],
                            "links_to_this": [],
                        }
                    ],
                    "channels": [],
                    "board": None,
                    "groups": [],
                    "people": [],
                },
            )
        if method == "POST" and path == f"/api/modules/{module_id}/automation-trials":
            trial_req = AutomationTrialRequest.model_validate(body)
            when_kind = trial_req.automation.when_kind
            if when_kind == "record-created":
                assert str(trial_req.record_id) == record_id
                return httpx.Response(
                    200,
                    headers=headers,
                    json={
                        "when": "not_evaluated",
                        "conditions_met": True,
                        "conditions": [],
                        "actions": [
                            {
                                "index": 0,
                                "kind": "set_field",
                                "field_id": field_id,
                                "from": None,
                                "to": 1,
                                "outcome": "applied",
                            }
                        ],
                        "refusals": [],
                        "guards_note": "Guards run when the rule runs.",
                    },
                )
            if when_kind == "date-reached":
                date_field_key = str(action.values["date_field_key"])
                date_field_id = _uuid(f"field:{date_field_key}")
                assert str(trial_req.record_id) == record_id
                assert str(trial_req.automation.when_field_id) == date_field_id
                assert trial_req.automation.when_offset_days == 0
                return httpx.Response(
                    200,
                    headers=headers,
                    json={
                        "when": "not_evaluated",
                        "conditions_met": True,
                        "conditions": [],
                        "actions": [
                            {
                                "index": 0,
                                "kind": "set_field",
                                "field_id": field_id,
                                "from": None,
                                "to": 1,
                                "outcome": "applied",
                            }
                        ],
                        "refusals": [],
                        "date": {
                            "field_id": date_field_id,
                            "value": "2026-09-30",
                            "target": "2026-09-30",
                            "status": "due",
                        },
                        "next_runs": None,
                        "guards_note": "Guards run when the rule runs.",
                    },
                )
            assert when_kind == "schedule"
            assert trial_req.record_id is None
            assert trial_req.automation.schedule is not None
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "when": "not_evaluated",
                    "conditions_met": True,
                    "conditions": [],
                    "actions": [
                        {
                            "index": 0,
                            "kind": "notify",
                            "recipient_count": 1,
                            "recipients": [
                                {"id": _uuid(f"user:{action.actor_key}"), "name": "Manager"}
                            ],
                            "message": "Monthly automation check",
                            "outcome": "applied",
                        }
                    ],
                    "refusals": [],
                    "date": None,
                    "next_runs": [
                        "2026-10-15T00:00:00Z",
                        "2026-10-31T00:00:00Z",
                        "2026-11-15T00:00:00Z",
                    ],
                    "guards_note": "Guards run when the rule runs.",
                },
            )
        if method == "POST" and path == f"/api/modules/{cross_module_id}/automations":
            cross_payload = AutomationCreateRequest.model_validate(body)
            assert cross_payload.name == action.values["cross_rule_name"]
            rule_record: dict[str, object] = {
                "id": cross_rule_id,
                "module_id": cross_module_id,
                "module_name": "Source Module",
                "name": cross_payload.name,
                "enabled": False,
                "enabled_by": None,
                "when_kind": cross_payload.when_kind,
                "when_field_id": None,
                "when_condition": None,
                "when_offset_days": None,
                "schedule": None,
                "match": cross_payload.match,
                "conditions": [],
                "actions": [item.model_dump(mode="json") for item in cross_payload.actions],
                "repair": None,
                "position": 0,
                "approvals": [
                    {
                        "department_id": cross_department_id,
                        "department_name": "Finance",
                        "state": "waiting",
                    }
                ],
                "last_run": None,
                "created_at": created_at,
                "updated_at": updated_at,
                "performed_by": _uuid(f"user:{cross_actor_key}"),
            }
            live_rules[cross_rule_id] = rule_record
            return httpx.Response(
                201,
                headers={**headers, "Location": f"/api/automations/{cross_rule_id}"},
                json=rule_record,
            )
        if (
            method == "GET"
            and path == f"/api/departments/{cross_department_id}/automation-approvals"
        ):
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "items": [
                        {
                            "automation_id": cross_rule_id,
                            "automation_name": action.values["cross_rule_name"],
                            "source_department_id": _uuid(
                                f"department:{cross_module_key.split(':')[0]}"
                            ),
                            "source_department_name": "Source",
                            "source_module_name": "Source Module",
                            "state": "waiting",
                            "fingerprint": cross_fingerprint,
                            "actions": [],
                            "approved_by_name": None,
                            "approved_at": None,
                        }
                    ]
                },
            )
        if (
            method == "POST"
            and path
            == f"/api/departments/{cross_department_id}/automation-approvals/"
            f"{cross_rule_id}/approve"
        ):
            assert body == {"fingerprint": cross_fingerprint}
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "automation_id": cross_rule_id,
                    "state": "approved",
                    "approved_by_name": cross_approver_key,
                    "approved_at": "2026-10-01T00:00:03Z",
                },
            )
        if (
            method == "DELETE"
            and path
            == f"/api/departments/{cross_department_id}/automation-approvals/{cross_rule_id}"
        ):
            return httpx.Response(204, headers=headers)
        if method == "POST" and path == f"/api/modules/{module_id}/automations":
            payload = AutomationCreateRequest.model_validate(body)
            created_rule_id = _uuid(f"automation:{module_key}:{payload.when_kind}")
            if payload.when_kind == "record-created":
                created_rule_id = rule_id
                assert payload.name == action.values["rule_name"]
            elif payload.when_kind == "date-reached":
                assert payload.name == action.values["date_rule_name"]
            else:
                assert payload.when_kind == "schedule"
                assert payload.name == action.values["schedule_rule_name"]
            rule_record: dict[str, object] = {
                "id": created_rule_id,
                "module_id": module_id,
                "module_name": "Target Module",
                "name": payload.name,
                "enabled": False,
                "enabled_by": None,
                "when_kind": payload.when_kind,
                "when_field_id": str(payload.when_field_id) if payload.when_field_id else None,
                "when_condition": None,
                "when_offset_days": payload.when_offset_days,
                "schedule": payload.schedule.model_dump(mode="json") if payload.schedule else None,
                "match": payload.match,
                "conditions": [],
                "actions": [item.model_dump(mode="json") for item in payload.actions],
                "repair": None,
                "position": len(live_rules),
                "last_run": None,
                "created_at": created_at,
                "updated_at": updated_at,
                "performed_by": _uuid(f"user:{action.actor_key}"),
            }
            live_rules[created_rule_id] = rule_record
            return httpx.Response(
                201,
                headers={**headers, "Location": f"/api/automations/{created_rule_id}"},
                json=rule_record,
            )
        if method == "GET" and path in {
            f"/api/modules/{module_id}/automations",
            f"/api/departments/{department_id}/automations",
        }:
            items = list(live_rules.values())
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
        if method == "GET" and path == f"/api/automations/{rule_id}":
            return httpx.Response(200, headers=headers, json=live_rules[rule_id])
        if method == "PATCH" and path == f"/api/automations/{rule_id}":
            patch_req = AutomationUpdateRequest.model_validate(body)
            assert request.headers.get("if-match") == updated_at
            assert patch_req.name == action.values["edited_name"]
            updated_row = dict(live_rules[rule_id])
            updated_row["name"] = patch_req.name
            updated_row["updated_at"] = patched_at
            live_rules[rule_id] = updated_row
            return httpx.Response(200, headers=headers, json=updated_row)
        if method == "GET" and path == f"/api/automations/{rule_id}/runs":
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "items": [],
                    "pagination": {
                        "limit": 25,
                        "offset": 0,
                        "count": 0,
                        "total": 0,
                        "has_more": False,
                    },
                },
            )
        if method == "DELETE" and path.startswith("/api/automations/"):
            deleted_id = path.rsplit("/", 1)[1]
            assert deleted_id in live_rules
            live_rules.pop(deleted_id)
            return httpx.Response(204, headers=headers)
        raise AssertionError(f"Unexpected request: {method} {path}")

    journal = tmp_path / "manager.jsonl"
    admin_id = _uuid("user:admin")
    actor_keys = list(
        dict.fromkeys((action.actor_key, cross_actor_key, cross_approver_key))
    )
    user_ids = {key: _uuid(f"user:{key}") for key in actor_keys}
    user_ids["admin"] = admin_id
    date_field_key = action.values.get("date_field_key")
    field_mapping = {field_key: field_id}
    if isinstance(date_field_key, str):
        field_mapping[date_field_key] = _uuid(f"field:{date_field_key}")
    departments = {department_key: department_id, cross_department_key: cross_department_id}
    modules = {
        module_key: module_id,
        cross_module_key: cross_module_id,
        cross_target_module_key: cross_target_module_id,
    }
    mappings = {
        "departments": departments,
        "modules": modules,
        "fields": field_mapping,
        "records": {record_key: record_id},
        "relationships": {cross_link_key: cross_link_field_id},
    }
    with ExitStack() as stack:
        clients = {
            key: stack.enter_context(
                SampleClient(
                    "https://api.example.test",
                    "https://workspace.example.test",
                    journal,
                    transport=httpx.MockTransport(handler),
                )
            )
            for key in actor_keys
        }
        for key, client in clients.items():
            assert client.login(f"{key}@example.test", "fixture-only").status_code == 200
        context = PhaseExecutionContext(
            clients=clients,
            user_ids=user_ids,
            group_ids={},
            department_ids=departments,
            module_ids=modules,
            field_ids=field_mapping,
            mappings=mappings,
            admin_password="fixture-only",
        )
        result = execute_control_action(action, dataset, context)

    date_rule_id = _uuid(f"automation:{module_key}:date-reached")
    schedule_rule_id = _uuid(f"automation:{module_key}:schedule")
    expected_calls: list[tuple[str, str, str | None]] = [
        ("GET", f"/api/modules/{module_id}/automation-targets", None),
        ("POST", f"/api/modules/{module_id}/automation-trials", None),
        ("POST", f"/api/modules/{module_id}/automations", None),
        ("GET", f"/api/modules/{module_id}/automations", None),
        ("GET", f"/api/departments/{department_id}/automations", None),
        ("GET", f"/api/automations/{rule_id}", None),
        ("PATCH", f"/api/automations/{rule_id}", updated_at),
        ("GET", f"/api/automations/{rule_id}/runs", None),
        ("DELETE", f"/api/automations/{rule_id}", None),
        ("POST", f"/api/modules/{cross_module_id}/automations", None),
        ("GET", f"/api/departments/{cross_department_id}/automation-approvals", None),
        (
            "POST",
            f"/api/departments/{cross_department_id}/automation-approvals/"
            f"{cross_rule_id}/approve",
            None,
        ),
        (
            "DELETE",
            f"/api/departments/{cross_department_id}/automation-approvals/{cross_rule_id}",
            None,
        ),
        ("DELETE", f"/api/automations/{cross_rule_id}", None),
    ]
    if isinstance(date_field_key, str):
        expected_calls.extend(
            [
                ("POST", f"/api/modules/{module_id}/automation-trials", None),
                ("POST", f"/api/modules/{module_id}/automations", None),
                ("DELETE", f"/api/automations/{date_rule_id}", None),
            ]
        )
    expected_calls.extend(
        [
            ("POST", f"/api/modules/{module_id}/automation-trials", None),
            ("POST", f"/api/modules/{module_id}/automations", None),
            ("DELETE", f"/api/automations/{schedule_rule_id}", None),
        ]
    )
    assert calls == expected_calls
    assert live_rules == {}
    assert result["outcome"] == "completed"
    assert result["automation_routes"] == len(AUTOMATION_ROUTES)
    assert result["automation_deleted"] is True
    assert result["date_automation_deleted"] is isinstance(date_field_key, str)
    assert result["scheduled_automation_deleted"] is True
    assert result["cross_approval_deleted"] is True

    covered = {(row["method"], row["path"]) for row in read_route_evidence(journal)["covered"]}
    assert covered - {("POST", "/api/auth/login")} == AUTOMATION_ROUTES

    observed = {"control_requests_verified": 0}
    issues: list[str] = []
    verify_request_evidence(
        dataset,
        {"operator_id": admin_id},
        action,
        result,
        user_ids,
        admin_id,
        set(),
        observed,
        issues,
    )
    assert issues == []
    assert observed["control_requests_verified"] == (
        14 if isinstance(date_field_key, str) else 11
    )


def test_automation_control_refuses_missing_updated_at_missing_list_item_and_unplanned_action(
    tmp_path: Path,
) -> None:
    dataset = build_dataset("small", 42, ANCHOR, organization=get_pack("harbor"))
    [action] = plan_automation_controls(dataset)
    department_key = str(action.values["department_key"])
    module_key = str(action.values["module_key"])
    field_key = str(action.values["field_key"])
    record_key = str(action.values["record_key"])
    department_id = _uuid(f"department:{department_key}")
    module_id = _uuid(f"module:{module_key}")
    field_id = _uuid(f"field:{field_key}")
    record_id = _uuid(f"record:{record_key}")
    rule_id = _uuid("automation")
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
        if request.method == "GET" and request.url.path.endswith("/automation-targets"):
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "modules": [{"id": module_id, "name": "M", "fields": [], "links_to_this": []}],
                    "channels": [],
                    "board": None,
                    "groups": [],
                    "people": [],
                },
            )
        if request.method == "POST" and request.url.path.endswith("/automation-trials"):
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "when": "not_evaluated",
                    "conditions_met": True,
                    "conditions": [],
                    "actions": [],
                    "refusals": [],
                    "guards_note": "Guards run when the rule runs.",
                },
            )
        if request.method == "POST" and request.url.path.endswith("/automations"):
            payload: dict[str, object] = {
                "id": rule_id,
                "module_id": module_id,
                "name": action.values["rule_name"],
                "enabled": False,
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
            department_ids={department_key: department_id},
            module_ids={module_key: module_id},
            field_ids={field_key: field_id},
            mappings={
                "departments": {department_key: department_id},
                "modules": {module_key: module_id},
                "fields": {field_key: field_id},
                "records": {record_key: record_id},
            },
            admin_password="fixture-only",
        )
        with pytest.raises(SamplePhaseActionError, match="updated_at"):
            execute_automation_control(action, dataset, context)
        return_updated_at = True
        with pytest.raises(SamplePhaseActionError, match="list"):
            execute_automation_control(action, dataset, context)
        with pytest.raises(SamplePhaseActionError, match="Unsupported"):
            execute_automation_control(replace(action, key="control:other"), dataset, context)
