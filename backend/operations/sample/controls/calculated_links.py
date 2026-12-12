"""Sample control exercising the manager-owned department link and record-calculated routes."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from operations.sample.blueprint import SampleDataset
from operations.sample.controls.calculated_fields import (
    _DISRUPTED_PHASE_KINDS,
    _pick_name,
)
from operations.sample.controls.calculated_fields import (
    _select_target as _select_calculated_field_target,
)
from operations.sample.packs.phase_types import PhaseAction, PhaseJsonValue
from operations.sample.packs.types import ModuleSpec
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
from operations.sample.verification.calculated_link_routes import (
    CALCULATED_LINK_ROUTES as CALCULATED_LINK_ROUTES,
)

OPERATION = "calculated_link_routes"
_CREATE_TEMPLATE = "/api/modules/{module_id}/links"
_CALCULATED_TEMPLATE = "/api/records/{record_id}/calculated"
_DELETE_TEMPLATE = "/api/links/{field_id}"
_LINK_NAMES = ("Related item", "Linked record", "Department link", "Reference item")


def _select_target(
    dataset: SampleDataset,
) -> tuple[ModuleSpec, ModuleSpec, str, str] | None:
    from operations.sample.phases.plan import plan_phases

    pack = dataset.organization
    first_records: dict[str, str] = {}
    for record in dataset.records:
        first_records.setdefault(record.module_key, record.logical_id)
    excluded = frozenset(
        row.target_key for row in plan_phases(dataset) if row.kind in _DISRUPTED_PHASE_KINDS
    )
    preferred = _select_calculated_field_target(dataset)
    ordered_modules = list(pack.catalog.modules)
    if preferred is not None:
        preferred_module = preferred[0]
        ordered_modules = [
            preferred_module,
            *(module for module in ordered_modules if module.key != preferred_module.key),
        ]
    candidates: list[tuple[ModuleSpec, ModuleSpec, str]] = []
    for module in ordered_modules:
        record_key = first_records.get(module.key)
        if record_key is None:
            continue
        target = next(
            (
                other
                for other in pack.catalog.modules
                if other.department == module.department and other.key != module.key
            ),
            None,
        )
        if target is None:
            continue
        manager = _manager_key(
            pack,
            module.department,
            module.key,
            department_scope=True,
            excluded=excluded,
        )
        if manager:
            return module, target, record_key, manager
        candidates.append((module, target, record_key))
    if not candidates:
        return None
    module, target, record_key = candidates[0]
    return module, target, record_key, "admin"


def plan_calculated_link_controls(dataset: SampleDataset) -> tuple[PhaseAction, ...]:
    """Plan one reversible department link lifecycle and record calculated read."""

    if dataset.organization.phases is None:
        return ()
    selected = _select_target(dataset)
    if selected is None:
        return ()
    module, target_module, record_key, actor_key = selected
    existing = {field.name.casefold() for field in module.fields} | {
        rel.name.casefold()
        for rel in dataset.organization.catalog.relationships
        if rel.source == module.key
    }
    link_name = _pick_name(existing, _LINK_NAMES, "Department link")
    values: dict[str, PhaseJsonValue] = {
        "operation": OPERATION,
        "department_key": module.department,
        "module_key": module.key,
        "target_module_key": target_module.key,
        "record_key": record_key,
        "link_name": link_name,
        "multiple_targets": True,
        "multiple_sources": False,
    }
    return (
        PhaseAction(
            key="control:openview:calculated-link-routes",
            phase="reorganization",
            kind="openview_controls",
            actor_key=actor_key,
            target_key=module.key,
            values=values,
            expected_status=200,
            expected_detail=None,
            expected_end_state={
                "calculated_link_routes": len(CALCULATED_LINK_ROUTES),
                "calculated_link_deleted": True,
            },
        ),
    )


def execute_calculated_link_control(
    action: PhaseAction,
    dataset: SampleDataset,
    context: PhaseExecutionContext,
    *,
    on_substep: PhaseSubstep | None = None,
) -> dict[str, object]:
    """Create a temporary department link, read record calculated fields, and delete the link."""

    if action not in plan_calculated_link_controls(dataset):
        raise SamplePhaseActionError("Unsupported calculated-link route control", step=action.key)
    values: Mapping[str, Any] = action.values
    module_id = _mapped_id(context, "modules", str(values["module_key"]), step=action.key)
    target_module_id = _mapped_id(
        context, "modules", str(values["target_module_key"]), step=action.key
    )
    record_id = _mapped_id(context, "records", str(values["record_key"]), step=action.key)
    link_name = str(values["link_name"])
    multiple_targets = bool(values["multiple_targets"])
    multiple_sources = bool(values["multiple_sources"])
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

    create_step = "create_calculated_link"
    created_response = call(
        create_step,
        "POST",
        f"/api/modules/{module_id}/links",
        _CREATE_TEMPLATE,
        201,
        json_body={
            "name": link_name,
            "target_module_id": target_module_id,
            "multiple_targets": multiple_targets,
            "multiple_sources": multiple_sources,
        },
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
        or created.get("name") != link_name
        or created.get("type") != "relationship"
        or created.get("relationship_target_module_id") != target_module_id
        or created.get("is_deleted") is not False
    ):
        raise SamplePhaseActionError(
            "Created department link response did not match its plan", step=create_step
        )
    evidence[-1]["primary_entity_id"] = field_id

    read_step = "read_record_calculated"
    calculated_response = call(
        read_step,
        "GET",
        f"/api/records/{record_id}/calculated",
        _CALCULATED_TEMPLATE,
        200,
    )
    calculated = _read_json(
        calculated_response, step=read_step, request_id=_request_id(calculated_response)
    )
    if calculated.get("record_id") != record_id or not isinstance(calculated.get("fields"), list):
        raise SamplePhaseActionError(
            "Record calculated response did not match its record", step=read_step
        )

    call(
        "delete_calculated_link",
        "DELETE",
        f"/api/links/{field_id}",
        _DELETE_TEMPLATE,
        204,
        primary_entity_type="fields",
        primary_entity_id=field_id,
        primary_action="update",
        expected_audit_rows=1,
    )
    if routes != CALCULATED_LINK_ROUTES:
        raise SamplePhaseActionError(
            "The calculated-link control missed a declared route", step=action.key
        )
    return _result(
        action,
        context,
        evidence,
        [],
        extra={"calculated_link_routes": len(routes), "calculated_link_deleted": True},
    )
