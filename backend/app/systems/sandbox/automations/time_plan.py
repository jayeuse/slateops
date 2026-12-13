"""Read-only action planner for recordless scheduled automations (spec 6.3)."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.manage.licensing.limits import require_records
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.automations.plan_outside import (
    OUTSIDE_KINDS,
    OutsidePlanError,
    OutsidePlanner,
)
from app.systems.sandbox.automations.plan_types import (
    ActionPlan,
    PlanFailure,
    PlannedAction,
    PlannedRecordCreate,
    PlanRefusal,
)
from app.systems.sandbox.automations.templates import TemplateInvalidError, parse_template
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.mutation_validation import (
    RecordValidationError,
    prepare_record_creation,
)


class _ScheduledPlanError(ValueError):
    """Internal failure while resolving a scheduled action."""


def _ensure_plain_templates(action: Mapping[str, Any]) -> None:
    for key in ("message", "title", "description"):
        raw = action.get(key)
        if not isinstance(raw, str) or raw == "":
            continue
        try:
            parts = parse_template(raw)
        except TemplateInvalidError as error:
            raise _ScheduledPlanError(error.message) from error
        if any(part.is_token for part in parts):
            raise _ScheduledPlanError("Templates on a schedule cannot reference fields")


def _plan_scheduled_create_record(
    db: Session,
    index: int,
    action: Mapping[str, Any],
    *,
    rule: Automation,
    owner_department_id: UUID,
) -> tuple[PlannedAction | None, PlanRefusal | None]:
    try:
        target_module_id = UUID(str(action["module_id"]))
    except (KeyError, ValueError) as error:
        raise _ScheduledPlanError("Target module is invalid") from error
    if action.get("link_field_id") is not None:
        raise _ScheduledPlanError("Create record on a schedule cannot link to a source record")

    target_module = db.get(Module, target_module_id)
    if (
        target_module is None
        or target_module.is_deleted
        or target_module.deleted_at is not None
    ):
        raise _ScheduledPlanError("Target module is closed or unavailable")
    if target_module.org_id != rule.org_id or target_module.department_id != owner_department_id:
        return None, PlanRefusal(
            index=index, code="outside_department", message="Outside the department"
        )

    target_fields = list(
        db.scalars(
            select(Field)
            .where(Field.module_id == target_module_id)
            .order_by(Field.position, Field.id)
        ).all()
    )
    if not any(not f.is_deleted for f in target_fields):
        raise _ScheduledPlanError("Target module has no active fields")
    target_by_id = {f.id: f for f in target_fields}

    raw_data: dict[str, Any] = {}
    for entry in action.get("values") or ():
        if not isinstance(entry, Mapping):
            raise _ScheduledPlanError("Create record value entry is invalid")
        try:
            entry_fid = UUID(str(entry["field_id"]))
        except (KeyError, ValueError) as error:
            raise _ScheduledPlanError("Create record target field is invalid") from error
        tf = target_by_id.get(entry_fid)
        if tf is None or tf.is_deleted:
            raise _ScheduledPlanError("Target field is closed or unavailable")
        if tf.type in {FieldType.CALCULATED, FieldType.RELATIONSHIP}:
            raise _ScheduledPlanError(f"{tf.name} is not a writable field")
        spec = entry.get("value")
        if not isinstance(spec, Mapping) or "literal" not in spec:
            raise _ScheduledPlanError("Create record on a schedule supports fixed values only")
        raw_data[str(entry_fid)] = spec["literal"]

    try:
        require_records(db, target_module_id)
    except HTTPException as error:
        msg = (
            str(error.detail["message"])
            if isinstance(error.detail, Mapping) and "message" in error.detail
            else str(error.detail)
        )
        raise _ScheduledPlanError(msg) from error

    try:
        normalized_data = prepare_record_creation(db, target_module_id, raw_data, target_fields)
    except RecordValidationError as error:
        msg = "; ".join(issue.message for issue in error.issues) or str(error)
        raise _ScheduledPlanError(msg) from error

    return (
        PlannedAction(
            index=index,
            kind="create_record",
            outcome="applied",
            detail={
                "module_id": str(target_module_id),
                "link_field_id": None,
                "values": normalized_data,
            },
            record_create=PlannedRecordCreate(
                module_id=target_module_id,
                link_field_id=None,
                data=normalized_data,
                target_fields=tuple(target_fields),
                target_module_name=target_module.module_name,
            ),
        ),
        None,
    )


def plan_scheduled_actions(
    db: Session,
    rule: Automation,
    *,
    owner_department_id: UUID,
) -> ActionPlan:
    """Compute a read-only plan of effects for a recordless scheduled automation."""

    planned: list[PlannedAction] = []
    outside = OutsidePlanner(None, {})
    for index, action in enumerate(rule.actions or ()):
        kind = str(action.get("kind", ""))
        try:
            if kind == "create_record":
                item, refusal = _plan_scheduled_create_record(
                    db,
                    index,
                    action,
                    rule=rule,
                    owner_department_id=owner_department_id,
                )
                if refusal is not None:
                    return ActionPlan(tuple(planned), refusal=refusal)
                assert item is not None
                planned.append(item)
            elif kind in OUTSIDE_KINDS:
                _ensure_plain_templates(action)
                outcome, detail, p_notify, p_post, p_card, out_refusal = outside.plan_one(
                    db,
                    kind,
                    action,
                    rule=rule,
                    record=None,
                    owner_department_id=owner_department_id,
                    fields_by_id={},
                    working_data={},
                    working_calc={},
                )
                if out_refusal is not None:
                    return ActionPlan(
                        tuple(planned),
                        refusal=PlanRefusal(index, out_refusal.code, out_refusal.message),
                    )
                planned.append(
                    PlannedAction(
                        index,
                        kind,
                        outcome,
                        detail,
                        notify=p_notify,
                        post=p_post,
                        board_card=p_card,
                    )
                )
            elif kind == "set_field":
                failure = PlanFailure(
                    index=index, message="Set field is not available on a schedule"
                )
                return ActionPlan(tuple(planned), failure=failure)
            else:
                failure = PlanFailure(index=index, message=f"Unsupported action kind: {kind}")
                return ActionPlan(tuple(planned), failure=failure)
        except (_ScheduledPlanError, OutsidePlanError) as error:
            failure = PlanFailure(index=index, message=str(error)[:500])
            return ActionPlan(tuple(planned), failure=failure)

    return ActionPlan(actions=tuple(planned))
