"""Status-path guard control helpers for the sample guard control (spec S7)."""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from dataclasses import replace
from typing import Any

from operations.sample.actors import planned_access_level
from operations.sample.blueprint import SampleDataset, _option_id
from operations.sample.controls.openview_purge import (
    _PURGE_POLL_SECONDS,
    _PURGE_WAIT_SECONDS,
    _automation_pending,
)
from operations.sample.controls.openview_queries import automation_modules, control_name
from operations.sample.packs.phase_types import PhaseAction, PhaseJsonValue
from operations.sample.packs.types import FieldSpec, ModuleSpec
from operations.sample.phases.actions import (
    PhaseExecutionContext,
    PhaseSubstep,
    SamplePhaseActionError,
    _client,
    _id,
    _mapped_id,
    _read_json,
    _record_mapping,
    _request,
    _request_id,
)
from operations.sample.population.activity import build_record_payload

_MODULE_GUARDS_TEMPLATE = "/api/modules/{module_id}/guards"
_GUARD_TEMPLATE = "/api/guards/{guard_id}"


def select_status_path_target(
    dataset: SampleDataset, preferred: ModuleSpec, actor_key: str
) -> tuple[ModuleSpec, FieldSpec] | None:
    """Pick an automation-free module in the manager's department with a Select field and record."""

    automated = automation_modules(dataset)
    record_modules = {record.module_key for record in dataset.records}
    department_modules = [
        preferred,
        *(
            module
            for module in dataset.organization.catalog.modules
            if module.department == preferred.department and module.key != preferred.key
        ),
    ]
    for module in department_modules:
        if module.key in automated or module.key not in record_modules:
            continue
        if not any(field.key == "name" for field in module.fields):
            continue
        if (
            actor_key != "admin"
            and planned_access_level(dataset.organization, actor_key, module.department, module.key)
            < 2
        ):
            continue
        select_fields = [
            field for field in module.fields if field.type == "Select" and len(field.options) >= 2
        ]
        if not select_fields:
            continue
        chosen = next(
            (field for field in select_fields if field.key == "status"),
            select_fields[0],
        )
        try:
            control_name(dataset, module, {})
        except ValueError:
            # A finite catalog (a distributor's products) has no spare record name.
            continue
        return module, chosen
    return None


def status_path_plan_values(
    dataset: SampleDataset, status_mod: ModuleSpec, status_field: FieldSpec
) -> dict[str, PhaseJsonValue]:
    """Build deterministic plan values for creating and exercising a temporary status path."""

    start_label = (
        str(status_field.default_value)
        if status_field.has_default
        and isinstance(status_field.default_value, str)
        and status_field.default_value in status_field.options
        else status_field.options[0]
    )
    allowed_label = next(opt for opt in status_field.options if opt != start_label)
    disallowed_label = next(
        (opt for opt in status_field.options if opt not in {start_label, allowed_label}),
        start_label,
    )
    return {
        "status_module_key": status_mod.key,
        "status_field_key": f"{status_mod.key}:{status_field.key}",
        "status_guard_name": "Status path check",
        "status_temporary_name": control_name(dataset, status_mod, {}),
        "status_start_option_id": _option_id(
            dataset.seed, status_mod.key, status_field.key, start_label, dataset.organization
        ),
        "status_allowed_option_id": _option_id(
            dataset.seed, status_mod.key, status_field.key, allowed_label, dataset.organization
        ),
        "status_disallowed_option_id": _option_id(
            dataset.seed, status_mod.key, status_field.key, disallowed_label, dataset.organization
        ),
        "admin_steps": ["preview_purge_status_path_record", "purge_status_path_record"],
    }


def _purge_temporary_record(
    action: PhaseAction,
    context: PhaseExecutionContext,
    evidence: list[dict[str, object]],
    *,
    record_id: str,
    on_substep: PhaseSubstep | None,
) -> None:
    _request(
        action,
        context,
        evidence,
        actor_key=action.actor_key,
        method="DELETE",
        path=f"/api/records/{record_id}",
        step="delete_status_path_record",
        expected=204,
        on_substep=on_substep,
    )
    preview_step = "preview_purge_status_path_record"
    preview_res = _request(
        action,
        context,
        evidence,
        actor_key="admin",
        method="POST",
        path=f"/api/records/{record_id}/purge/preview",
        step=preview_step,
        expected=200,
        on_substep=on_substep,
    )
    preview = _read_json(preview_res, step=preview_step, request_id=_request_id(preview_res))
    impact = preview.get("impact")
    deadline = time.monotonic() + _PURGE_WAIT_SECONDS
    while _automation_pending(impact) and time.monotonic() < deadline:
        time.sleep(_PURGE_POLL_SECONDS)
        retry_res = _client(context, "admin", step=preview_step).request(
            "POST", f"/api/records/{record_id}/purge/preview"
        )
        if retry_res.status_code != 200:
            raise SamplePhaseActionError(
                f"Planned phase request returned HTTP {retry_res.status_code}",
                step=preview_step,
                status_code=retry_res.status_code,
                request_id=_request_id(retry_res),
            )
        preview = _read_json(retry_res, step=preview_step, request_id=_request_id(retry_res))
        impact = preview.get("impact")
    confirmation_name = preview.get("confirmation_name")
    if (
        not isinstance(preview.get("token"), str)
        or not isinstance(confirmation_name, str)
        or not confirmation_name
        or not isinstance(impact, Mapping)
        or impact.get("target_id") != record_id
        or impact.get("operation") != "purge"
        or impact.get("blockers") != []
    ):
        raise SamplePhaseActionError(
            "Temporary status-path record purge preview is blocked", step=preview_step
        )
    _request(
        action,
        context,
        evidence,
        actor_key="admin",
        method="POST",
        path=f"/api/records/{record_id}/purge",
        step="purge_status_path_record",
        expected=200,
        on_substep=on_substep,
        json_body={
            "token": preview["token"],
            "confirmation_name": confirmation_name,
            "password": context.admin_password,
        },
    )


def exercise_status_path(
    action: PhaseAction,
    dataset: SampleDataset,
    context: PhaseExecutionContext,
    evidence: list[dict[str, object]],
    mappings: list[dict[str, str]],
    call: Callable[..., Any],
    *,
    on_substep: PhaseSubstep | None,
) -> None:
    """Create a status path, prove allowed and refused moves, then purge and delete."""

    values: Mapping[str, Any] = action.values
    status_module_key = str(values["status_module_key"])
    status_field_key = str(values["status_field_key"])
    status_short_key = status_field_key.split(":", 1)[1]
    start_option_id = str(values["status_start_option_id"])
    allowed_option_id = str(values["status_allowed_option_id"])
    disallowed_option_id = str(values["status_disallowed_option_id"])
    status_module_id = _mapped_id(context, "modules", status_module_key, step=action.key)
    status_field_id = _mapped_id(context, "fields", status_field_key, step=action.key)

    empty_who: dict[str, list[str]] = {
        "group_ids": [],
        "user_field_ids": [],
        "except_user_field_ids": [],
    }
    create_step = "create_status_path_guard"
    created_res = call(
        create_step,
        "POST",
        f"/api/modules/{status_module_id}/guards",
        _MODULE_GUARDS_TEMPLATE,
        201,
        json_body={
            "name": str(values["status_guard_name"]),
            "kind": "status_path",
            "severity": "refuse",
            "status_field_id": status_field_id,
            "moves": [
                {"from": None, "to": start_option_id, "who": empty_who},
                {"from": start_option_id, "to": allowed_option_id, "who": empty_who},
            ],
            "enabled": True,
        },
        primary_entity_type="module_guards",
        primary_action="create",
        expected_audit_rows=1,
    )
    created_guard = _read_json(created_res, step=create_step, request_id=_request_id(created_res))
    status_guard_id = _id(created_guard, "id", label="guard", step=create_step)
    if (
        created_guard.get("module_id") != status_module_id
        or created_guard.get("kind") != "status_path"
        or created_guard.get("status_field_id") != status_field_id
        or created_guard.get("enabled") is not True
        or created_guard.get("is_deleted") is not False
    ):
        raise SamplePhaseActionError(
            "Created status-path guard response did not match its plan", step=create_step
        )
    evidence[-1]["primary_entity_id"] = status_guard_id

    try:
        template = next(
            (row for row in dataset.records if row.module_key == status_module_key), None
        )
        mod_doc_fields = dataset.field_ids.get(status_module_key, {})
        name_doc_id = mod_doc_fields.get("name")
        status_doc_id = mod_doc_fields.get(status_short_key)
        if template is None or name_doc_id is None or status_doc_id is None:
            raise SamplePhaseActionError(
                "Status-path control record source is unavailable", step="create_status_path_record"
            )
        data = dict(template.data)
        data[name_doc_id] = str(values["status_temporary_name"])
        data[status_doc_id] = start_option_id
        temporary = replace(template, logical_id="control:guard_status_path", data=data)
        field_ids = {
            doc_id: _mapped_id(
                context, "fields", f"{status_module_key}:{f_key}", step="create_status_path_record"
            )
            for f_key, doc_id in mod_doc_fields.items()
        }
        record_payload = build_record_payload(
            temporary,
            module_id=status_module_id,
            api_field_ids=field_ids,
            actor_ids=context.user_ids,
        )
        rec_step = "create_status_path_record"
        rec_res = _request(
            action,
            context,
            evidence,
            actor_key=action.actor_key,
            method="POST",
            path="/api/records",
            step=rec_step,
            expected=201,
            on_substep=on_substep,
            json_body=record_payload,
        )
        rec_body = _read_json(rec_res, step=rec_step, request_id=_request_id(rec_res))
        record_id = _id(rec_body, "id", label="record", step=rec_step)
        record_data = rec_body.get("data")
        record_updated_at = rec_body.get("updated_at")
        if (
            not isinstance(record_data, dict)
            or record_data.get(status_field_id) != start_option_id
            or not isinstance(record_updated_at, str)
        ):
            raise SamplePhaseActionError(
                "Temporary status-path record response mismatch", step=rec_step
            )
        _record_mapping(
            context,
            _client(context, action.actor_key, step=rec_step),
            "control_records",
            "control:guard_status_path",
            record_id,
            mappings,
        )

        allow_step = "allow_status_path_move"
        allow_res = _request(
            action,
            context,
            evidence,
            actor_key=action.actor_key,
            method="PATCH",
            path=f"/api/records/{record_id}",
            step=allow_step,
            expected=200,
            on_substep=on_substep,
            json_body={"data": {**record_data, status_field_id: allowed_option_id}},
            headers={"If-Match": f'"{record_updated_at}"'},
        )
        allowed_body = _read_json(allow_res, step=allow_step, request_id=_request_id(allow_res))
        moved_data = allowed_body.get("data")
        moved_at = allowed_body.get("updated_at")
        if (
            not isinstance(moved_data, dict)
            or moved_data.get(status_field_id) != allowed_option_id
            or not isinstance(moved_at, str)
        ):
            raise SamplePhaseActionError(
                "Allowed status move did not update the record", step=allow_step
            )

        refuse_step = "refuse_status_path_move"
        if on_substep is not None:
            on_substep(refuse_step)
        refused_res = _client(context, action.actor_key, step=refuse_step).request(
            "PATCH",
            f"/api/records/{record_id}",
            json_body={"data": {**moved_data, status_field_id: disallowed_option_id}},
            headers={"If-Match": f'"{moved_at}"'},
        )
        if refused_res.status_code != 409:
            raise SamplePhaseActionError(
                "Disallowed status move was not refused",
                step=refuse_step,
                status_code=refused_res.status_code,
                request_id=_request_id(refused_res),
            )
        refused_body = _read_json(
            refused_res, step=refuse_step, request_id=_request_id(refused_res)
        )
        detail = refused_body.get("detail")
        errors = detail.get("errors") if isinstance(detail, Mapping) else None
        if (
            not isinstance(detail, Mapping)
            or detail.get("code") != "guard_refused"
            or not isinstance(errors, list)
            or not any(
                isinstance(err, Mapping)
                and err.get("guard_id") == status_guard_id
                and err.get("record_id") == record_id
                for err in errors
            )
        ):
            raise SamplePhaseActionError(
                "Disallowed status move returned an unexpected refusal", step=refuse_step
            )

        _purge_temporary_record(
            action, context, evidence, record_id=record_id, on_substep=on_substep
        )
    except Exception:
        # A path left behind would refuse real status moves on the sample module.
        _client(context, action.actor_key, step="delete_status_path_guard").request(
            "DELETE", f"/api/guards/{status_guard_id}"
        )
        raise
    call(
        "delete_status_path_guard",
        "DELETE",
        f"/api/guards/{status_guard_id}",
        _GUARD_TEMPLATE,
        204,
        primary_entity_type="module_guards",
        primary_entity_id=status_guard_id,
        primary_action="delete",
        expected_audit_rows=1,
    )
