"""Create and exercise published sample automations through automation APIs."""

from __future__ import annotations

import time
from collections.abc import Mapping, Sequence
from typing import Any
from uuid import UUID

from operations.sample.blueprint import SampleDataset, SampleRecord
from operations.sample.client import SampleClient
from operations.sample.packs.automation_kit import ResolvedPackAutomation
from operations.sample.population.run import (
    SamplePopulationError,
    _api,
    _api_id,
    _record_if_match,
)
from operations.sample.verification.core import SampleVerificationError, list_all_rows

# The automation worker applies a rule shortly after its record write; several
# timeouts in a row mean the worker is not running, so the run stops.
_RULE_WAIT_SECONDS, _RULE_POLL_SECONDS = 15.0, 0.2


def resolved_automations(dataset: SampleDataset) -> dict[str, ResolvedPackAutomation]:
    """Resolve every kept pack rule against the generated document ids."""
    pack = dataset.organization
    return {
        item.key: item
        for item in pack.generators.build_automations(pack, dataset.seed, dataset.field_ids)
    }


def automation_conditions(
    resolved: ResolvedPackAutomation,
) -> tuple[str, list[tuple[str, str, Any]]]:
    """The match operator and (field id, operator, literal) conditions."""
    match = resolved.payload.get("match", "all")
    conditions = []
    for condition in resolved.payload.get("conditions", []):
        left = condition.get("left", "")
        right = condition.get("right", {})
        literal = right.get("literal") if isinstance(right, Mapping) else None
        conditions.append(
            (left.removeprefix("{f:").removesuffix("}"), condition.get("operator"), literal)
        )
    return (match if match in {"all", "any"} else "all", conditions)


def automation_action(resolved: ResolvedPackAutomation) -> tuple[str, Any]:
    """The action field id and literal value of a set-field automation."""
    actions = resolved.payload.get("actions", [])
    if len(actions) != 1 or actions[0].get("kind") != "set_field":
        raise SamplePopulationError("Sample automation action is not a literal Set-field action")
    value = actions[0].get("value", {})
    if not isinstance(value, Mapping) or "literal" not in value:
        raise SamplePopulationError("Sample automation action is not a literal Set-field action")
    return actions[0].get("field_id", ""), value.get("literal")


def validate_automation_candidates(dataset: SampleDataset) -> None:
    """Ensure generated records exercise enabled record-created automations."""
    resolved = resolved_automations(dataset)
    for key in dataset.organization.blueprint.record_created_automation_keys:
        if not _candidate_records(dataset, resolved[key]):
            raise SamplePopulationError(f"No authored record exercises automation {key}")
    for key in dataset.organization.blueprint.patch_automation_keys:
        dataset.organization.blueprint.automation_mutation(dataset, key)


def create_sample_automations(
    admin: SampleClient,
    dataset: SampleDataset,
    modules: Mapping[str, Mapping[str, Any]],
    field_ids: Mapping[str, str],
) -> dict[str, str]:
    """Create every kept rule off through the create-automation API, then switch it on."""
    pack = dataset.organization
    nested: dict[str, dict[str, str]] = {}
    for module_key, fields in dataset.field_ids.items():
        nested[module_key] = {}
        for field_key in fields:
            live_id = field_ids.get(f"{module_key}:{field_key}")
            if not live_id:
                raise SamplePopulationError("Published automation field mapping is incomplete")
            nested[module_key][field_key] = live_id
    created: dict[str, str] = {}
    for item in pack.generators.build_automations(pack, dataset.seed, nested):
        module_id = _api_id(modules.get(item.module_key, {}), "automation module ID")
        response = admin.request(
            "POST", f"/api/modules/{module_id}/automations", json_body=item.payload
        )
        if response.status_code != 201:
            raise SamplePopulationError(
                f"POST /api/modules/{module_id}/automations returned HTTP "
                f"{response.status_code}"
            )
        try:
            body = response.json()
        except ValueError:
            raise SamplePopulationError("Automation creation returned invalid JSON") from None
        if not isinstance(body, dict) or body.get("enabled") is not False:
            raise SamplePopulationError("Sample automation was not created switched off")
        automation_id = _api_id(body, "automation ID")
        admin.record_mapping("automations", item.key, automation_id)
        enabled = admin.request(
            "PATCH",
            f"/api/automations/{automation_id}",
            json_body={"enabled": True},
            headers=_record_if_match(body),
        )
        if enabled.status_code != 200:
            raise SamplePopulationError(
                f"PATCH /api/automations/{automation_id} returned HTTP {enabled.status_code}"
            )
        try:
            enabled_body = enabled.json()
        except ValueError:
            raise SamplePopulationError("Automation update returned invalid JSON") from None
        if not isinstance(enabled_body, dict) or enabled_body.get("enabled") is not True:
            raise SamplePopulationError(f"Sample automation {item.key} did not switch on")
        created[item.key] = automation_id
    if set(created) != set(pack.generators.automation_keys):
        raise SamplePopulationError("Sample automation creation did not cover every kept rule")
    return created


def exercise_automations(
    admin: SampleClient,
    dataset: SampleDataset,
    records: Mapping[str, Mapping[str, Any]],
    modules: Mapping[str, Mapping[str, Any]],
    field_ids: Mapping[str, str],
    actor_ids: Mapping[str, str],
    clients: Mapping[str, SampleClient],
    automation_ids: Mapping[str, str],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Prove the kept rules fire through record APIs and read back their runs."""
    resolved = resolved_automations(dataset)
    evidence: list[dict[str, Any]] = []
    mutations: list[dict[str, Any]] = []
    for key in dataset.organization.blueprint.record_created_automation_keys:
        created_item = resolved[key]
        action_field, expected_value = automation_action(created_item)
        candidates = _candidate_records(dataset, created_item)
        live_field = _live_field_id(dataset, created_item, action_field, field_ids)
        evidence.append(
            _wait_automation(
                admin,
                key,
                created_item,
                automation_ids[key],
                target_logical_ids=[record.logical_id for record in candidates],
                target_field_id=live_field,
                expected_value=expected_value,
                records=records,
                timeout=180,
            )
        )

    for key in dataset.organization.blueprint.patch_automation_keys:
        resolved_item = resolved[key]
        action_field, action_value = automation_action(resolved_item)
        logical_id, changed_field_key, changed_value = (
            dataset.organization.blueprint.automation_mutation(dataset, key)
        )
        sample = next(
            (record for record in dataset.records if record.logical_id == logical_id), None
        )
        if sample is None:
            raise SamplePopulationError(f"No record is available for automation {key}")
        module_id = str(modules[sample.module_key].get("id"))
        record_id = _api_id(records[logical_id], "record ID")
        actor = clients[sample.creator_key]
        current = _api(admin, "GET", f"/api/records/{record_id}")
        data = current.get("data")
        if current.get("module_id") != module_id or not isinstance(data, dict):
            raise SamplePopulationError(f"Record readback failed before automation {key}")
        changed_field_id = _live_field_id(
            dataset,
            resolved_item,
            dataset.field_ids[sample.module_key][changed_field_key],
            field_ids,
            module_key=sample.module_key,
        )
        if data.get(changed_field_id) == changed_value:
            raise SamplePopulationError(f"Automation {key} input would not change the record")
        action_field_id = _live_field_id(dataset, resolved_item, action_field, field_ids)
        action_reset = None
        if data.get(action_field_id) == action_value:
            if action_value is not True:
                raise SamplePopulationError(f"Automation {key} action would not change the record")
            data[action_field_id] = False
            action_reset = {"field_id": action_field_id, "value": False}
        data[changed_field_id] = changed_value
        path = f"/api/records/{record_id}"
        response = actor.request(
            "PATCH", path, json_body={"data": data}, headers=_record_if_match(current)
        )
        if response.status_code != 200:
            raise SamplePopulationError(f"PATCH {path} returned HTTP {response.status_code}")
        updated = _response_object(response, "Record update")
        mutations.append(
            {
                "automation_key": key,
                "record_logical_id": logical_id,
                "record_id": record_id,
                "actor_id": actor_ids.get(sample.creator_key),
                "request_id": _request_id(response),
                "request_method": "PATCH",
                "request_path": path,
                "changed_field_id": changed_field_id,
                "changed_value": changed_value,
                "action_reset": action_reset,
            }
        )
        evidence.append(
            _wait_automation(
                admin,
                key,
                resolved_item,
                automation_ids[key],
                target_logical_ids=[logical_id],
                target_field_id=action_field_id,
                expected_value=action_value,
                records={**records, logical_id: {**updated, "module_key": sample.module_key}},
                timeout=180,
            )
        )
    return evidence, mutations


def _request_id(response: Any) -> str:
    request_id = response.headers.get("X-Request-ID")
    try:
        return str(UUID(request_id))
    except (TypeError, ValueError):
        raise SamplePopulationError("Automation mutation request context is incomplete") from None


def _wait_automation(
    admin: SampleClient,
    key: str,
    item: ResolvedPackAutomation,
    automation_id: str,
    *,
    target_logical_ids: Sequence[str],
    target_field_id: str,
    expected_value: Any,
    records: Mapping[str, Mapping[str, Any]],
    timeout: float,
) -> dict[str, Any]:
    name = item.payload.get("name")
    if not isinstance(name, str) or not target_field_id:
        raise SamplePopulationError("Automation readback mapping is incomplete")
    deadline = time.monotonic() + timeout
    run_ids: list[str] = []
    applied = 0
    while time.monotonic() < deadline:
        if all(
            _record_value(admin, records.get(logical_id), target_field_id) == expected_value
            for logical_id in target_logical_ids
        ):
            runs = _automation_runs(admin, automation_id)
            succeeded = [row for row in runs if row.get("state") == "succeeded"]
            applied = sum(_applied_actions(row) for row in succeeded)
            if applied > 0:
                run_ids = [_api_id(row, "automation run ID") for row in succeeded]
                break
        time.sleep(min(1.0, max(0.0, deadline - time.monotonic())))
    if not run_ids:
        raise SamplePopulationError(f"Automation {key} did not produce its expected API result")
    logical_id = target_logical_ids[0] if len(target_logical_ids) == 1 else None
    return {
        "automation_key": key,
        "name": name,
        "enabled": True,
        "run_ids": run_ids,
        "successful_runs": len(run_ids),
        "actions_applied": applied,
        "target_logical_id": logical_id,
        "target_logical_ids": list(target_logical_ids),
        "target_field_id": target_field_id,
        "expected_value": expected_value,
    }


def _record_value(
    admin: SampleClient, record: Mapping[str, Any] | None, field_id: str
) -> Any:
    if record is None:
        return None
    try:
        current = _api(admin, "GET", f"/api/records/{_api_id(record, 'record ID')}")
    except SamplePopulationError:
        return None
    data = current.get("data")
    return data.get(field_id) if isinstance(data, Mapping) else None


def _automation_runs(admin: SampleClient, automation_id: str) -> list[Mapping[str, Any]]:
    try:
        return list_all_rows(admin, f"/api/automations/{automation_id}/runs", page_size=50)
    except SampleVerificationError as error:
        raise SamplePopulationError(
            f"Automation runs for {automation_id} could not be read: {error}"
        ) from None


def _applied_actions(run: Mapping[str, Any]) -> int:
    summary = run.get("summary")
    if not isinstance(summary, list):
        return 0
    return sum(
        1 for item in summary if isinstance(item, Mapping) and item.get("outcome") == "applied"
    )


def _candidate_records(
    dataset: SampleDataset, item: ResolvedPackAutomation
) -> list[SampleRecord]:
    match, conditions = automation_conditions(item)
    defaults = _module_defaults(dataset, item.module_key)
    return [
        record
        for record in dataset.records
        if record.module_key == item.module_key
        and _matches_conditions(record, conditions, defaults, operator=match)
    ]


def _matches_conditions(
    record: SampleRecord,
    conditions: Sequence[tuple[str, Any, Any]],
    defaults: Mapping[str, Any],
    *,
    operator: str,
) -> bool:
    values = {**defaults, **record.data}
    results = [
        _compare_values(values.get(field_id), expected, op)
        for field_id, op, expected in conditions
    ]
    if operator == "any":
        return any(results) if results else False
    return all(results)


def _compare_values(actual: Any, expected: Any, operator: object) -> bool:
    try:
        if operator == "=":
            return bool(actual == expected)
        if operator == "!=":
            return bool(actual != expected)
        if operator == ">":
            return bool(actual > expected)
        if operator == ">=":
            return bool(actual >= expected)
        if operator == "<":
            return bool(actual < expected)
        if operator == "<=":
            return bool(actual <= expected)
    except TypeError:
        return False
    return False


def _module_defaults(dataset: SampleDataset, module_key: str) -> dict[str, Any]:
    design = dataset.document.get("design")
    modules = design.get("modules") if isinstance(design, Mapping) else None
    module = (
        next(
            (
                item
                for item in modules
                if isinstance(item, Mapping) and item.get("id") == dataset.module_ids[module_key]
            ),
            None,
        )
        if isinstance(modules, list)
        else None
    )
    fields = module.get("fields") if isinstance(module, Mapping) else None
    module_fields = fields if isinstance(fields, list) else []
    return {
        str(field["id"]): field["config"]["defaultValue"]
        for field in module_fields
        if isinstance(field, Mapping)
        and isinstance(field.get("id"), str)
        and isinstance(field.get("config"), Mapping)
        and "defaultValue" in field["config"]
    }


def _select_option_id(dataset: SampleDataset, module_key: str, field_key: str, label: str) -> str:
    document_id = dataset.field_ids[module_key][field_key]
    design = dataset.document.get("design")
    modules = design.get("modules") if isinstance(design, Mapping) else None
    if not isinstance(modules, list):
        raise SamplePopulationError("Published select field module is missing")
    module = next(
        (
            item
            for item in modules
            if isinstance(item, Mapping) and item.get("id") == dataset.module_ids[module_key]
        ),
        None,
    )
    if not isinstance(module, Mapping):
        raise SamplePopulationError("Published select field module is missing")
    fields = module.get("fields")
    if not isinstance(fields, list):
        raise SamplePopulationError("Published select field metadata is missing")
    field = next(
        (item for item in fields if isinstance(item, Mapping) and item.get("id") == document_id),
        None,
    )
    if not isinstance(field, Mapping):
        raise SamplePopulationError("Published select field metadata is missing")
    config = field.get("config")
    options = config.get("options") if isinstance(config, Mapping) else None
    option = (
        next(
            (item for item in options if isinstance(item, Mapping) and item.get("label") == label),
            None,
        )
        if isinstance(options, list)
        else None
    )
    option_id = option.get("id") if isinstance(option, Mapping) else None
    if not isinstance(option_id, str):
        raise SamplePopulationError("A required automation status option is missing")
    return option_id


def _live_field_id(
    dataset: SampleDataset,
    item: ResolvedPackAutomation,
    document_field_id: str,
    field_ids: Mapping[str, str],
    *,
    module_key: str | None = None,
) -> str:
    module_key = module_key or item.module_key
    field_key = next(
        (
            key
            for key, value in dataset.field_ids.get(module_key, {}).items()
            if value == document_field_id
        ),
        None,
    )
    api_id = field_ids.get(f"{module_key}:{field_key}") if field_key else None
    if not api_id:
        raise SamplePopulationError("Published automation field mapping is incomplete")
    return api_id


def _response_object(response: Any, label: str) -> dict[str, Any]:
    try:
        payload = response.json()
    except ValueError:
        raise SamplePopulationError(f"{label} returned invalid JSON") from None
    if not isinstance(payload, dict):
        raise SamplePopulationError(f"{label} returned an invalid object")
    return payload
