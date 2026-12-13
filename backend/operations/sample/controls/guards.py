"""Sample control exercising the manager-owned module guard routes (spec 3.4)."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from operations.sample.blueprint import SampleDataset
from operations.sample.controls.calculated_fields import (
    _DISRUPTED_PHASE_KINDS,
    _NUMERIC_TYPES,
    _require_updated_at,
)
from operations.sample.controls.calculated_fields import (
    _select_target as _select_calculated_field_target,
)
from operations.sample.controls.guards_status_paths import (
    exercise_status_path,
    select_status_path_target,
    status_path_plan_values,
)
from operations.sample.packs.phase_types import PhaseAction, PhaseJsonValue
from operations.sample.packs.types import FieldSpec, ModuleSpec
from operations.sample.phases.actions import (
    PhaseExecutionContext,
    PhaseSubstep,
    SamplePhaseActionError,
    _id,
    _mapped_id,
    _read_json,
    _request,
    _request_id,
    _result,
)
from operations.sample.phases.planning import _manager_key
from operations.sample.verification.guard_routes import GUARD_ROUTES as GUARD_ROUTES

OPERATION = "guard_routes"
_MODULE_GUARDS_TEMPLATE = "/api/modules/{module_id}/guards"
_GUARD_TEMPLATE = "/api/guards/{guard_id}"


def _select_target(dataset: SampleDataset) -> tuple[ModuleSpec, FieldSpec, str] | None:
    from operations.sample.phases.plan import plan_phases

    preferred = _select_calculated_field_target(dataset)
    if preferred is not None:
        module, (first, _second), actor_key = preferred
        return module, first, actor_key

    pack = dataset.organization
    excluded = frozenset(
        row.target_key for row in plan_phases(dataset) if row.kind in _DISRUPTED_PHASE_KINDS
    )
    candidates: list[tuple[ModuleSpec, FieldSpec]] = []
    for module in pack.catalog.modules:
        numeric = next((field for field in module.fields if field.type in _NUMERIC_TYPES), None)
        if numeric is None:
            continue
        manager = _manager_key(
            pack,
            module.department,
            module.key,
            department_scope=True,
            excluded=excluded,
        )
        if manager:
            return module, numeric, manager
        candidates.append((module, numeric))
    if not candidates:
        return None
    module, numeric = candidates[0]
    return module, numeric, "admin"


def plan_guard_controls(dataset: SampleDataset) -> tuple[PhaseAction, ...]:
    """Plan one reversible module-guard lifecycle on a module with a numeric field."""

    if dataset.organization.phases is None:
        return ()
    selected = _select_target(dataset)
    if selected is None:
        return ()
    module, field, actor_key = selected
    status_target = select_status_path_target(dataset, module, actor_key)
    values: dict[str, PhaseJsonValue] = {
        "operation": OPERATION,
        "department_key": module.department,
        "module_key": module.key,
        "field_key": f"{module.key}:{field.key}",
        "guard_name": "Non-negative check",
        "message": "Value cannot be negative",
        "edited_message": "Value should not be negative",
    }
    if status_target is not None:
        values.update(status_path_plan_values(dataset, *status_target))
    return (
        PhaseAction(
            key="control:openview:guard-routes",
            phase="reorganization",
            kind="openview_controls",
            actor_key=actor_key,
            target_key=module.key,
            values=values,
            expected_status=200,
            expected_detail=None,
            expected_end_state={
                "guard_routes": len(GUARD_ROUTES),
                "guard_deleted": True,
                "status_path_verified": status_target is not None,
                "status_path_deleted": status_target is not None,
            },
        ),
    )


def execute_guard_control(
    action: PhaseAction,
    dataset: SampleDataset,
    context: PhaseExecutionContext,
    *,
    on_substep: PhaseSubstep | None = None,
) -> dict[str, object]:
    """Create, list, update with If-Match, and delete one temporary module guard."""

    if action not in plan_guard_controls(dataset):
        raise SamplePhaseActionError("Unsupported guard route control", step=action.key)
    values: Mapping[str, Any] = action.values
    module_id = _mapped_id(context, "modules", str(values["module_key"]), step=action.key)
    field_id = _mapped_id(context, "fields", str(values["field_key"]), step=action.key)
    guard_name = str(values["guard_name"])
    message = str(values["message"])
    edited_message = str(values["edited_message"])
    evidence: list[dict[str, object]] = []
    mappings: list[dict[str, str]] = []
    routes: set[tuple[str, str]] = set()

    def call(
        step: str, method: str, path: str, template: str, expected: int, **options: Any
    ) -> Any:
        routes.add((method, template))
        return _request(
            action,
            context,
            evidence,
            actor_key=action.actor_key,
            method=method,
            path=path,
            step=step,
            expected=expected,
            on_substep=on_substep,
            **options,
        )

    create_step = "create_guard"
    created_response = call(
        create_step,
        "POST",
        f"/api/modules/{module_id}/guards",
        _MODULE_GUARDS_TEMPLATE,
        201,
        json_body={
            "name": guard_name,
            "kind": "condition",
            "severity": "refuse",
            "match": "all",
            "conditions": [
                {
                    "left": f"{{f:{field_id}}}",
                    "operator": "<",
                    "right": {"literal": 0},
                }
            ],
            "message": message,
            "enabled": True,
        },
        primary_entity_type="module_guards",
        primary_action="create",
        expected_audit_rows=1,
    )
    created = _read_json(
        created_response, step=create_step, request_id=_request_id(created_response)
    )
    guard_id = _id(created, "id", label="guard", step=create_step)
    if (
        created.get("module_id") != module_id
        or created.get("name") != guard_name
        or created.get("kind") != "condition"
        or created.get("severity") != "refuse"
        or created.get("message") != message
        or created.get("enabled") is not True
        or created.get("is_deleted") is not False
    ):
        raise SamplePhaseActionError(
            "Created guard response did not match its plan", step=create_step
        )
    updated_at = _require_updated_at(created, step=create_step)
    evidence[-1]["primary_entity_id"] = guard_id

    list_step = "list_module_guards"
    listed_response = call(
        list_step,
        "GET",
        f"/api/modules/{module_id}/guards",
        _MODULE_GUARDS_TEMPLATE,
        200,
    )
    listed = _read_json(listed_response, step=list_step, request_id=_request_id(listed_response))
    items = listed.get("items")
    if not isinstance(items, list) or not any(
        isinstance(row, Mapping) and row.get("id") == guard_id for row in items
    ):
        raise SamplePhaseActionError(
            "Created guard was not returned in module guard list", step=list_step
        )

    update_step = "update_guard"
    updated_response = call(
        update_step,
        "PATCH",
        f"/api/guards/{guard_id}",
        _GUARD_TEMPLATE,
        200,
        headers={"If-Match": updated_at},
        json_body={"severity": "warn", "message": edited_message},
        primary_entity_type="module_guards",
        primary_entity_id=guard_id,
        primary_action="update",
        expected_audit_rows=1,
    )
    updated = _read_json(
        updated_response, step=update_step, request_id=_request_id(updated_response)
    )
    if (
        updated.get("id") != guard_id
        or updated.get("module_id") != module_id
        or updated.get("severity") != "warn"
        or updated.get("message") != edited_message
        or updated.get("is_deleted") is not False
    ):
        raise SamplePhaseActionError(
            "Updated guard response did not match its plan", step=update_step
        )

    call(
        "delete_guard",
        "DELETE",
        f"/api/guards/{guard_id}",
        _GUARD_TEMPLATE,
        204,
        primary_entity_type="module_guards",
        primary_entity_id=guard_id,
        primary_action="delete",
        expected_audit_rows=1,
    )
    has_status_path = isinstance(values.get("status_module_key"), str) and bool(
        values.get("status_module_key")
    )
    if has_status_path:
        exercise_status_path(
            action, dataset, context, evidence, mappings, call, on_substep=on_substep
        )
    if routes != GUARD_ROUTES:
        raise SamplePhaseActionError(
            "The guard control missed a declared route", step=action.key
        )
    return _result(
        action,
        context,
        evidence,
        mappings,
        extra={
            "guard_routes": len(routes),
            "guard_deleted": True,
            "status_path_verified": has_status_path,
            "status_path_deleted": has_status_path,
        },
    )
