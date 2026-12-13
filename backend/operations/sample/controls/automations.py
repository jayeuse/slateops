"""Sample control exercising the manager-owned module automation routes (spec 6)."""

from __future__ import annotations

from collections.abc import Callable, Mapping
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
from operations.sample.verification.automation_routes import (
    AUTOMATION_ROUTES as AUTOMATION_ROUTES,
)

OPERATION = "automation_routes"
_MODULE_AUTOMATIONS_TEMPLATE = "/api/modules/{module_id}/automations"
_AUTOMATION_TEMPLATE = "/api/automations/{automation_id}"
_AUTOMATION_RUNS_TEMPLATE = "/api/automations/{automation_id}/runs"
_AUTOMATION_TRIALS_TEMPLATE = "/api/modules/{module_id}/automation-trials"
_AUTOMATION_TARGETS_TEMPLATE = "/api/modules/{module_id}/automation-targets"
_DEPARTMENT_AUTOMATIONS_TEMPLATE = "/api/departments/{department_id}/automations"
_DEPARTMENT_APPROVALS_TEMPLATE = "/api/departments/{department_id}/automation-approvals"
_DEPARTMENT_APPROVAL_TEMPLATE = (
    "/api/departments/{department_id}/automation-approvals/{automation_id}"
)
_DEPARTMENT_APPROVE_TEMPLATE = (
    "/api/departments/{department_id}/automation-approvals/{automation_id}/approve"
)


def _select_target(dataset: SampleDataset) -> tuple[ModuleSpec, FieldSpec, str, str] | None:
    from operations.sample.phases.plan import plan_phases

    first_records: dict[str, str] = {}
    for record in dataset.records:
        first_records.setdefault(record.module_key, record.logical_id)

    preferred = _select_calculated_field_target(dataset)
    if preferred is not None:
        module, (first, _second), actor_key = preferred
        record_key = first_records.get(module.key)
        if record_key is not None:
            return module, first, record_key, actor_key

    pack = dataset.organization
    excluded = frozenset(
        row.target_key for row in plan_phases(dataset) if row.kind in _DISRUPTED_PHASE_KINDS
    )
    candidates: list[tuple[ModuleSpec, FieldSpec, str]] = []
    for module in pack.catalog.modules:
        record_key = first_records.get(module.key)
        if record_key is None:
            continue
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
            return module, numeric, record_key, manager
        candidates.append((module, numeric, record_key))
    if not candidates:
        return None
    module, numeric, record_key = candidates[0]
    return module, numeric, record_key, "admin"


def _select_date_field(module: ModuleSpec) -> FieldSpec | None:
    return next((field for field in module.fields if field.type in {"Date", "Date/Time"}), None)


def _select_cross_pair(
    dataset: SampleDataset,
) -> tuple[ModuleSpec, ModuleSpec, str, str, str] | None:
    """A foreign create target and its source module, with both department managers."""

    from operations.sample.phases.plan import plan_phases

    pack = dataset.organization
    modules = {module.key: module for module in pack.catalog.modules}
    excluded = frozenset(
        row.target_key for row in plan_phases(dataset) if row.kind in _DISRUPTED_PHASE_KINDS
    )
    for relation in pack.catalog.relationships:
        if relation.key not in dataset.relationship_ids:
            continue
        target = modules.get(relation.source)
        source = modules.get(relation.target)
        if target is None or source is None or target.department == source.department:
            continue
        author = _manager_key(
            pack,
            source.department,
            source.key,
            department_scope=True,
            excluded=excluded,
        )
        approver = _manager_key(
            pack,
            target.department,
            target.key,
            department_scope=True,
            excluded=excluded,
        )
        if author and approver and author != approver:
            return source, target, relation.key, author, approver
    return None


def plan_automation_controls(dataset: SampleDataset) -> tuple[PhaseAction, ...]:
    """Plan one reversible module-automation lifecycle across all 9 rules routes."""

    if dataset.organization.phases is None:
        return ()
    selected = _select_target(dataset)
    if selected is None:
        return ()
    module, field, record_key, actor_key = selected
    date_field = _select_date_field(module)
    values: dict[str, PhaseJsonValue] = {
        "operation": OPERATION,
        "department_key": module.department,
        "module_key": module.key,
        "field_key": f"{module.key}:{field.key}",
        "record_key": record_key,
        "rule_name": "New record notice",
        "edited_name": "New record alert",
        "schedule_rule_name": "Monthly review notice",
    }
    if date_field is not None:
        values["date_field_key"] = f"{module.key}:{date_field.key}"
        values["date_rule_name"] = "Upcoming date notice"
    cross = _select_cross_pair(dataset)
    if cross is not None:
        rule_module, create_module, relationship_key, author, approver = cross
        values["cross_module_key"] = rule_module.key
        values["cross_target_module_key"] = create_module.key
        values["cross_link_key"] = relationship_key
        values["cross_department_key"] = create_module.department
        values["cross_actor_key"] = author
        values["cross_approver_key"] = approver
        values["cross_rule_name"] = "Cross-department notice"
        values["actor_keys"] = [author, approver]
    return (
        PhaseAction(
            key="control:openview:automation-routes",
            phase="reorganization",
            kind="openview_controls",
            actor_key=actor_key,
            target_key=module.key,
            values=values,
            expected_status=200,
            expected_detail=None,
            expected_end_state={
                "automation_routes": len(AUTOMATION_ROUTES),
                "automation_deleted": True,
                "date_automation_deleted": date_field is not None,
                "scheduled_automation_deleted": True,
                "cross_approval_deleted": cross is not None,
            },
        ),
    )


def _run_time_rule(
    call: Callable[..., Any],
    evidence: list[dict[str, object]],
    *,
    module_id: str,
    prefix: str,
    trial_body: Mapping[str, object],
    automation: Mapping[str, object],
    validate_trial: Callable[[Mapping[str, Any], str], None],
    validate_created: Callable[[Mapping[str, Any], str], None],
) -> None:
    trial_step = f"try_{prefix}_automation"
    trial_res = call(
        trial_step,
        "POST",
        f"/api/modules/{module_id}/automation-trials",
        _AUTOMATION_TRIALS_TEMPLATE,
        200,
        json_body=trial_body,
        expected_audit_rows=0,
    )
    parsed_trial = _read_json(trial_res, step=trial_step, request_id=_request_id(trial_res))
    validate_trial(parsed_trial, trial_step)

    create_step = f"create_{prefix}_automation"
    created_res = call(
        create_step,
        "POST",
        f"/api/modules/{module_id}/automations",
        _MODULE_AUTOMATIONS_TEMPLATE,
        201,
        json_body=automation,
        primary_entity_type="automations",
        primary_action="create",
        expected_audit_rows=1,
    )
    created = _read_json(created_res, step=create_step, request_id=_request_id(created_res))
    created_id = _id(created, "id", label="automation", step=create_step)
    if (
        created.get("module_id") != module_id
        or created.get("name") != automation["name"]
        or created.get("when_kind") != automation["when_kind"]
        or created.get("enabled") is not False
    ):
        raise SamplePhaseActionError(
            "Created time automation response did not match its plan", step=create_step
        )
    validate_created(created, create_step)
    evidence[-1]["primary_entity_id"] = created_id
    call(
        f"close_{prefix}_automation",
        "DELETE",
        f"/api/automations/{created_id}",
        _AUTOMATION_TEMPLATE,
        204,
        primary_entity_type="automations",
        primary_entity_id=created_id,
        primary_action="delete",
        expected_audit_rows=1,
    )


def execute_automation_control(
    action: PhaseAction,
    dataset: SampleDataset,
    context: PhaseExecutionContext,
    *,
    on_substep: PhaseSubstep | None = None,
) -> dict[str, object]:
    """Exercise targets, trials, create, list, dept list, read, update, runs, and close."""

    if action not in plan_automation_controls(dataset):
        raise SamplePhaseActionError("Unsupported automation route control", step=action.key)
    values: Mapping[str, Any] = action.values
    department_id = _id(
        context.department_ids, str(values["department_key"]), label="department", step=action.key
    )
    module_id = _mapped_id(context, "modules", str(values["module_key"]), step=action.key)
    field_id = _mapped_id(context, "fields", str(values["field_key"]), step=action.key)
    record_id = _mapped_id(context, "records", str(values["record_key"]), step=action.key)
    rule_name = str(values["rule_name"])
    edited_name = str(values["edited_name"])
    evidence: list[dict[str, object]] = []
    routes: set[tuple[str, str]] = set()

    def call(
        step: str,
        method: str,
        path: str,
        template: str,
        expected: int,
        *,
        actor_key: str | None = None,
        **options: Any,
    ) -> Any:
        routes.add((method, template))
        return _request(
            action,
            context,
            evidence,
            actor_key=actor_key or action.actor_key,
            method=method,
            path=path,
            step=step,
            expected=expected,
            on_substep=on_substep,
            **options,
        )

    targets_step = "list_automation_targets"
    targets_res = call(
        targets_step,
        "GET",
        f"/api/modules/{module_id}/automation-targets",
        _AUTOMATION_TARGETS_TEMPLATE,
        200,
    )
    targets = _read_json(targets_res, step=targets_step, request_id=_request_id(targets_res))
    if not isinstance(targets.get("modules"), list):
        raise SamplePhaseActionError("Automation targets response is invalid", step=targets_step)

    trial_step = "try_module_automation"
    draft_actions = [{"kind": "set_field", "field_id": field_id, "value": {"literal": 1}}]
    trial_res = call(
        trial_step,
        "POST",
        f"/api/modules/{module_id}/automation-trials",
        _AUTOMATION_TRIALS_TEMPLATE,
        200,
        json_body={
            "record_id": record_id,
            "automation": {
                "name": rule_name,
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": draft_actions,
            },
        },
        expected_audit_rows=0,
    )
    trial_body = _read_json(trial_res, step=trial_step, request_id=_request_id(trial_res))
    if trial_body.get("when") != "not_evaluated" or trial_body.get("conditions_met") is not True:
        raise SamplePhaseActionError("Automation trial response is invalid", step=trial_step)

    create_step = "create_automation"
    created_res = call(
        create_step,
        "POST",
        f"/api/modules/{module_id}/automations",
        _MODULE_AUTOMATIONS_TEMPLATE,
        201,
        json_body={
            "name": rule_name,
            "when_kind": "record-created",
            "match": "all",
            "conditions": [],
            "actions": draft_actions,
        },
        primary_entity_type="automations",
        primary_action="create",
        expected_audit_rows=1,
    )
    created = _read_json(created_res, step=create_step, request_id=_request_id(created_res))
    rule_id = _id(created, "id", label="automation", step=create_step)
    if (
        created.get("module_id") != module_id
        or created.get("name") != rule_name
        or created.get("enabled") is not False
    ):
        raise SamplePhaseActionError(
            "Created automation response did not match its plan", step=create_step
        )
    updated_at = _require_updated_at(created, step=create_step)
    evidence[-1]["primary_entity_id"] = rule_id

    list_step = "list_module_automations"
    listed_res = call(
        list_step,
        "GET",
        f"/api/modules/{module_id}/automations",
        _MODULE_AUTOMATIONS_TEMPLATE,
        200,
    )
    listed = _read_json(listed_res, step=list_step, request_id=_request_id(listed_res))
    items = listed.get("items")
    if not isinstance(items, list) or not any(
        isinstance(row, Mapping) and row.get("id") == rule_id for row in items
    ):
        raise SamplePhaseActionError(
            "Created automation was not returned in module automation list", step=list_step
        )

    dept_step = "list_department_automations"
    dept_res = call(
        dept_step,
        "GET",
        f"/api/departments/{department_id}/automations",
        _DEPARTMENT_AUTOMATIONS_TEMPLATE,
        200,
    )
    dept_listed = _read_json(dept_res, step=dept_step, request_id=_request_id(dept_res))
    dept_items = dept_listed.get("items")
    if not isinstance(dept_items, list) or not any(
        isinstance(row, Mapping) and row.get("id") == rule_id for row in dept_items
    ):
        raise SamplePhaseActionError(
            "Created automation was not returned in department automation list", step=dept_step
        )

    read_step = "read_automation"
    read_res = call(
        read_step,
        "GET",
        f"/api/automations/{rule_id}",
        _AUTOMATION_TEMPLATE,
        200,
    )
    read_body = _read_json(read_res, step=read_step, request_id=_request_id(read_res))
    if read_body.get("id") != rule_id or read_body.get("name") != rule_name:
        raise SamplePhaseActionError("Read automation did not match created rule", step=read_step)

    update_step = "update_automation"
    updated_res = call(
        update_step,
        "PATCH",
        f"/api/automations/{rule_id}",
        _AUTOMATION_TEMPLATE,
        200,
        headers={"If-Match": updated_at},
        json_body={"name": edited_name},
        primary_entity_type="automations",
        primary_entity_id=rule_id,
        primary_action="update",
        expected_audit_rows=1,
    )
    updated = _read_json(updated_res, step=update_step, request_id=_request_id(updated_res))
    if updated.get("id") != rule_id or updated.get("name") != edited_name:
        raise SamplePhaseActionError(
            "Updated automation response did not match its plan", step=update_step
        )

    runs_step = "list_automation_runs"
    runs_res = call(
        runs_step,
        "GET",
        f"/api/automations/{rule_id}/runs",
        _AUTOMATION_RUNS_TEMPLATE,
        200,
    )
    runs_body = _read_json(runs_res, step=runs_step, request_id=_request_id(runs_res))
    if not isinstance(runs_body.get("items"), list):
        raise SamplePhaseActionError("Automation runs response is invalid", step=runs_step)

    call(
        "close_automation",
        "DELETE",
        f"/api/automations/{rule_id}",
        _AUTOMATION_TEMPLATE,
        204,
        primary_entity_type="automations",
        primary_entity_id=rule_id,
        primary_action="delete",
        expected_audit_rows=1,
    )

    cross_module_key = values.get("cross_module_key")
    cross_approval_deleted = False
    if isinstance(cross_module_key, str) and cross_module_key:
        cross_module_id = _mapped_id(context, "modules", cross_module_key, step=action.key)
        cross_target_module_id = _mapped_id(
            context, "modules", str(values["cross_target_module_key"]), step=action.key
        )
        cross_link_field_id = _mapped_id(
            context, "relationships", str(values["cross_link_key"]), step=action.key
        )
        cross_department_id = _id(
            context.department_ids,
            str(values["cross_department_key"]),
            label="department",
            step=action.key,
        )
        cross_actor = str(values["cross_actor_key"])
        cross_approver = str(values["cross_approver_key"])
        cross_rule_name = str(values["cross_rule_name"])

        created_res = call(
            "create_cross_automation",
            "POST",
            f"/api/modules/{cross_module_id}/automations",
            _MODULE_AUTOMATIONS_TEMPLATE,
            201,
            actor_key=cross_actor,
            json_body={
                "name": cross_rule_name,
                "when_kind": "record-created",
                "match": "all",
                "conditions": [],
                "actions": [
                    {
                        "kind": "create_record",
                        "module_id": cross_target_module_id,
                        "link_field_id": cross_link_field_id,
                        "values": [],
                    }
                ],
            },
            primary_entity_type="automations",
            primary_action="create",
            expected_audit_rows=1,
        )
        cross_created = _read_json(
            created_res, step="create_cross_automation", request_id=_request_id(created_res)
        )
        cross_rule_id = _id(
            cross_created, "id", label="automation", step="create_cross_automation"
        )
        approvals_state = cross_created.get("approvals")
        if (
            cross_created.get("enabled") is not False
            or not isinstance(approvals_state, list)
            or not any(
                isinstance(row, Mapping)
                and row.get("department_id") == cross_department_id
                and row.get("state") == "waiting"
                for row in approvals_state
            )
        ):
            raise SamplePhaseActionError(
                "Cross-department automation did not start waiting for approval",
                step="create_cross_automation",
            )
        evidence[-1]["primary_entity_id"] = cross_rule_id

        approvals_step = "list_department_automation_approvals"
        approvals_res = call(
            approvals_step,
            "GET",
            f"/api/departments/{cross_department_id}/automation-approvals",
            _DEPARTMENT_APPROVALS_TEMPLATE,
            200,
            actor_key=cross_approver,
        )
        approvals_body = _read_json(
            approvals_res, step=approvals_step, request_id=_request_id(approvals_res)
        )
        items = approvals_body.get("items")
        item = next(
            (
                row
                for row in items
                if isinstance(row, Mapping) and row.get("automation_id") == cross_rule_id
            ),
            None,
        ) if isinstance(items, list) else None
        if (
            not isinstance(item, Mapping)
            or item.get("state") != "waiting"
            or not isinstance(item.get("fingerprint"), str)
        ):
            raise SamplePhaseActionError(
                "Target department approval list is missing the waiting automation",
                step=approvals_step,
            )

        approve_step = "approve_department_automation"
        approved_res = call(
            approve_step,
            "POST",
            f"/api/departments/{cross_department_id}/automation-approvals/"
            f"{cross_rule_id}/approve",
            _DEPARTMENT_APPROVE_TEMPLATE,
            200,
            actor_key=cross_approver,
            json_body={"fingerprint": item["fingerprint"]},
        )
        approved = _read_json(
            approved_res, step=approve_step, request_id=_request_id(approved_res)
        )
        if approved.get("state") != "approved" or approved.get("approved_at") is None:
            raise SamplePhaseActionError(
                "Approval did not record the approving manager", step=approve_step
            )

        call(
            "withdraw_department_automation",
            "DELETE",
            f"/api/departments/{cross_department_id}/automation-approvals/{cross_rule_id}",
            _DEPARTMENT_APPROVAL_TEMPLATE,
            204,
            actor_key=cross_approver,
        )
        call(
            "close_cross_automation",
            "DELETE",
            f"/api/automations/{cross_rule_id}",
            _AUTOMATION_TEMPLATE,
            204,
            actor_key=cross_actor,
            primary_entity_type="automations",
            primary_entity_id=cross_rule_id,
            primary_action="delete",
            expected_audit_rows=1,
        )
        cross_approval_deleted = True

    date_field_key = values.get("date_field_key")
    has_date = isinstance(date_field_key, str) and bool(date_field_key)
    if has_date:
        date_field_id = _mapped_id(context, "fields", str(date_field_key), step=action.key)
        date_automation: dict[str, object] = {
            "name": str(values["date_rule_name"]),
            "when_kind": "date-reached",
            "when_field_id": date_field_id,
            "when_offset_days": 0,
            "match": "all",
            "conditions": [],
            "actions": draft_actions,
        }

        def _check_date_trial(body: Mapping[str, Any], step: str) -> None:
            date_info = body.get("date")
            if (
                body.get("when") != "not_evaluated"
                or body.get("conditions_met") is not True
                or not isinstance(date_info, Mapping)
                or date_info.get("field_id") != date_field_id
                or body.get("next_runs") is not None
            ):
                raise SamplePhaseActionError(
                    "Date-reached automation trial response is invalid", step=step
                )

        def _check_date_created(body: Mapping[str, Any], step: str) -> None:
            if body.get("when_field_id") != date_field_id or body.get("when_offset_days") != 0:
                raise SamplePhaseActionError(
                    "Created date-reached automation response did not match its plan", step=step
                )

        _run_time_rule(
            call,
            evidence,
            module_id=module_id,
            prefix="date_reached",
            trial_body={"record_id": record_id, "automation": date_automation},
            automation=date_automation,
            validate_trial=_check_date_trial,
            validate_created=_check_date_created,
        )

    actor_id = _id(context.user_ids, action.actor_key, label="user", step=action.key)
    schedule_automation: dict[str, object] = {
        "name": str(values["schedule_rule_name"]),
        "when_kind": "schedule",
        "schedule": {"cadence": "monthly", "time": "08:00", "month_days": [15, "last"]},
        "match": "all",
        "conditions": [],
        "actions": [
            {"kind": "notify", "user_ids": [actor_id], "message": "Monthly automation check"}
        ],
    }

    def _check_schedule_trial(body: Mapping[str, Any], step: str) -> None:
        next_runs = body.get("next_runs")
        if (
            body.get("when") != "not_evaluated"
            or body.get("conditions_met") is not True
            or body.get("date") is not None
            or not isinstance(next_runs, list)
            or len(next_runs) != 3
            or any(not isinstance(item, str) or not item for item in next_runs)
        ):
            raise SamplePhaseActionError(
                "Scheduled automation trial response is invalid", step=step
            )

    def _check_schedule_created(body: Mapping[str, Any], step: str) -> None:
        if not isinstance(body.get("schedule"), Mapping):
            raise SamplePhaseActionError(
                "Created scheduled automation response did not match its plan", step=step
            )

    _run_time_rule(
        call,
        evidence,
        module_id=module_id,
        prefix="scheduled",
        trial_body={"automation": schedule_automation},
        automation=schedule_automation,
        validate_trial=_check_schedule_trial,
        validate_created=_check_schedule_created,
    )

    if routes != AUTOMATION_ROUTES:
        raise SamplePhaseActionError(
            "The automation control missed a declared route", step=action.key
        )
    return _result(
        action,
        context,
        evidence,
        [],
        extra={
            "automation_routes": len(routes),
            "automation_deleted": True,
            "date_automation_deleted": has_date,
            "scheduled_automation_deleted": True,
            "cross_approval_deleted": cross_approval_deleted,
        },
    )
