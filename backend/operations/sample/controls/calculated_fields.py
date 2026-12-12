"""Sample control exercising the manager-owned calculated-field routes (D4)."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from typing import Any

from operations.sample.blueprint import SampleDataset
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
from operations.sample.verification.calculated_field_routes import (
    CALCULATED_FIELD_ROUTES as CALCULATED_FIELD_ROUTES,
)

OPERATION = "calculated_field_routes"
_CHECK_TEMPLATE = "/api/modules/{module_id}/calculated-field-checks"
_CREATE_TEMPLATE = "/api/modules/{module_id}/calculated-fields"
_FIELD_TEMPLATE = "/api/calculated-fields/{field_id}"
_NUMERIC_TYPES = frozenset({"Number", "Integer"})
_DISRUPTED_PHASE_KINDS = frozenset(
    {"disable_user", "demote_user", "end_session", "remove_group_member"}
)
_CREATE_NAMES = ("Combined metric", "Computed sum", "Derived total", "Adjusted figure")
_EDITED_NAMES = ("Adjusted metric", "Updated sum", "Revised total", "Reviewed figure")


def _pick_name(existing: set[str], candidates: tuple[str, ...], fallback_prefix: str) -> str:
    for candidate in candidates:
        if candidate.casefold() not in existing:
            return candidate
    index = 1
    while f"{fallback_prefix} {index}".casefold() in existing:
        index += 1
    return f"{fallback_prefix} {index}"


def _select_target(
    dataset: SampleDataset,
) -> tuple[ModuleSpec, tuple[FieldSpec, FieldSpec], str] | None:
    from operations.sample.phases.plan import plan_phases

    pack = dataset.organization
    excluded = frozenset(
        row.target_key for row in plan_phases(dataset) if row.kind in _DISRUPTED_PHASE_KINDS
    )
    candidates: list[tuple[ModuleSpec, tuple[FieldSpec, FieldSpec]]] = []
    for module in pack.catalog.modules:
        numeric = [field for field in module.fields if field.type in _NUMERIC_TYPES]
        if len(numeric) < 2:
            continue
        pair = (numeric[0], numeric[1])
        manager = _manager_key(
            pack,
            module.department,
            module.key,
            department_scope=True,
            excluded=excluded,
        )
        if manager:
            return module, pair, manager
        candidates.append((module, pair))
    if not candidates:
        return None
    module, pair = candidates[0]
    return module, pair, "admin"


def plan_calculated_field_controls(dataset: SampleDataset) -> tuple[PhaseAction, ...]:
    """Plan one reversible calculated-field lifecycle on a module with two numeric fields."""

    if dataset.organization.phases is None:
        return ()
    selected = _select_target(dataset)
    if selected is None:
        return ()
    module, (first, second), actor_key = selected
    existing = {field.name.casefold() for field in module.fields}
    field_name = _pick_name(existing, _CREATE_NAMES, "Computed metric")
    existing.add(field_name.casefold())
    edited_name = _pick_name(existing, _EDITED_NAMES, "Adjusted metric")
    values: dict[str, PhaseJsonValue] = {
        "operation": OPERATION,
        "department_key": module.department,
        "module_key": module.key,
        "field_name": field_name,
        "edited_name": edited_name,
        "expression": f"{{{first.name}}} + {{{second.name}}}",
        "edited_expression": f"{{{first.name}}} + {{{second.name}}} + 1",
    }
    return (
        PhaseAction(
            key="control:openview:calculated-field-routes",
            phase="reorganization",
            kind="openview_controls",
            actor_key=actor_key,
            target_key=module.key,
            values=values,
            expected_status=200,
            expected_detail=None,
            expected_end_state={
                "calculated_field_routes": len(CALCULATED_FIELD_ROUTES),
                "calculated_field_deleted": True,
            },
        ),
    )


def _require_updated_at(body: Mapping[str, Any], *, step: str) -> str:
    value = body.get("updated_at")
    if not isinstance(value, str) or not value:
        raise SamplePhaseActionError("Calculated field response has no updated_at", step=step)
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        parsed = None
    if parsed is None or parsed.tzinfo is None:
        raise SamplePhaseActionError(
            "Calculated field response has invalid updated_at", step=step
        )
    return value


def execute_calculated_field_control(
    action: PhaseAction,
    dataset: SampleDataset,
    context: PhaseExecutionContext,
    *,
    on_substep: PhaseSubstep | None = None,
) -> dict[str, object]:
    """Check, create, update with If-Match, and delete one temporary calculated field."""

    if action not in plan_calculated_field_controls(dataset):
        raise SamplePhaseActionError("Unsupported calculated-field route control", step=action.key)
    values: Mapping[str, Any] = action.values
    module_id = _mapped_id(context, "modules", str(values["module_key"]), step=action.key)
    field_name = str(values["field_name"])
    edited_name = str(values["edited_name"])
    expression = str(values["expression"])
    edited_expression = str(values["edited_expression"])
    evidence: list[dict[str, object]] = []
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

    check_step = "check_calculated_field"
    checked_response = call(
        check_step,
        "POST",
        f"/api/modules/{module_id}/calculated-field-checks",
        _CHECK_TEMPLATE,
        200,
        json_body={"name": field_name, "expression": expression},
        expected_audit_rows=0,
    )
    checked = _read_json(
        checked_response, step=check_step, request_id=_request_id(checked_response)
    )
    if (
        checked.get("kind") != "formula"
        or checked.get("result_type") != "decimal"
        or not isinstance(checked.get("expression"), str)
        or not checked["expression"]
    ):
        raise SamplePhaseActionError(
            "Calculated field check response differed from expected formula", step=check_step
        )

    create_step = "create_calculated_field"
    created_response = call(
        create_step,
        "POST",
        f"/api/modules/{module_id}/calculated-fields",
        _CREATE_TEMPLATE,
        201,
        json_body={"name": field_name, "expression": expression},
        primary_entity_type="fields",
        primary_action="create",
        expected_audit_rows=1,
    )
    created = _read_json(
        created_response, step=create_step, request_id=_request_id(created_response)
    )
    field_id = _id(created, "id", label="field", step=create_step)
    if (
        created.get("module_id") != module_id
        or created.get("name") != field_name
        or created.get("type") != "calculated"
        or created.get("is_deleted") is not False
    ):
        raise SamplePhaseActionError(
            "Created calculated field response did not match its plan", step=create_step
        )
    updated_at = _require_updated_at(created, step=create_step)
    evidence[-1]["primary_entity_id"] = field_id

    update_step = "update_calculated_field"
    updated_response = call(
        update_step,
        "PATCH",
        f"/api/calculated-fields/{field_id}",
        _FIELD_TEMPLATE,
        200,
        headers={"If-Match": updated_at},
        json_body={"name": edited_name, "expression": edited_expression},
        primary_entity_type="fields",
        primary_entity_id=field_id,
        primary_action="update",
        expected_audit_rows=1,
    )
    updated = _read_json(
        updated_response, step=update_step, request_id=_request_id(updated_response)
    )
    if (
        updated.get("id") != field_id
        or updated.get("module_id") != module_id
        or updated.get("name") != edited_name
        or updated.get("type") != "calculated"
        or updated.get("is_deleted") is not False
    ):
        raise SamplePhaseActionError(
            "Updated calculated field response did not match its plan", step=update_step
        )

    call(
        "delete_calculated_field",
        "DELETE",
        f"/api/calculated-fields/{field_id}",
        _FIELD_TEMPLATE,
        204,
        primary_entity_type="fields",
        primary_entity_id=field_id,
        primary_action="update",
        expected_audit_rows=1,
    )
    if routes != CALCULATED_FIELD_ROUTES:
        raise SamplePhaseActionError(
            "The calculated-field control missed a declared route", step=action.key
        )
    return _result(
        action,
        context,
        evidence,
        [],
        extra={"calculated_field_routes": len(routes), "calculated_field_deleted": True},
    )
