"""Read-only action planner shared by the execution engine and Try (spec 4, 5)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.common.expressions.evaluate import evaluate
from app.common.expressions.grammar import ExpressionError, PathRef, parse_stored, references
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
    PlannedBoardCard,
    PlannedFieldChange,
    PlannedNotify,
    PlannedPost,
    PlannedRecordCreate,
    PlanRefusal,
)
from app.systems.sandbox.automations.templates import LinkedTemplateEntry, load_template_context
from app.systems.sandbox.calculated import settle, settle_effects
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import validate_field_value
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.display import FieldDisplayResolver, record_title
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.mutation_validation import (
    RecordValidationError,
    prepare_record_creation,
    validate_live_user_assignments,
)
from app.systems.sandbox.relationships.models import RelationshipEdge

__all__ = [
    "ActionPlan",
    "PlanFailure",
    "PlanRefusal",
    "PlannedAction",
    "PlannedBoardCard",
    "PlannedFieldChange",
    "PlannedNotify",
    "PlannedPost",
    "PlannedRecordCreate",
    "plan_actions",
]


class _PlanError(ValueError):
    """Internal failure while resolving a planned action."""


def _module_fields(db: Session, module_id: UUID) -> list[Field]:
    return list(
        db.scalars(
            select(Field).where(Field.module_id == module_id).order_by(Field.position, Field.id)
        ).all()
    )


def _active_link_conflict(db: Session, link_field_id: UUID, target_record_id: UUID) -> UUID | None:
    return db.scalar(
        select(RelationshipEdge.id).where(
            RelationshipEdge.field_id == link_field_id,
            RelationshipEdge.target_record_id == target_record_id,
            RelationshipEdge.is_deleted.is_(False),
        )
    )


def _coerce_numeric_for_target(target_field: Field, raw_value: Any) -> Any:
    if raw_value is None:
        return None
    target_type = effective_type(target_field)
    if target_type is FieldType.DECIMAL:
        if isinstance(raw_value, Decimal):
            return settle_effects.stored_decimal(raw_value)
        if isinstance(raw_value, (int, float)) and not isinstance(raw_value, bool):
            dec = settle_effects.operand_decimal(raw_value)
            return settle_effects.stored_decimal(dec) if dec is not None else raw_value
        return raw_value
    if target_type in {FieldType.NUMBER, FieldType.INTEGER}:
        dec = (
            raw_value
            if isinstance(raw_value, Decimal)
            else settle_effects.operand_decimal(raw_value)
            if isinstance(raw_value, str)
            else None
        )
        if dec is not None:
            return int(dec) if dec == dec.to_integral_value() else float(dec)
        return raw_value
    return raw_value


def _resolve_value_spec(
    spec: Mapping[str, Any],
    target_field: Field,
    *,
    fields_by_id: Mapping[UUID, Field],
    working_data: Mapping[str, Any],
    working_calc: Mapping[str, Any],
) -> tuple[Any, bool]:
    if "literal" in spec:
        return spec["literal"], False

    if "copy" in spec:
        try:
            src_id = UUID(str(spec["copy"]))
        except ValueError as error:
            raise _PlanError("Referenced source field is invalid") from error
        src = fields_by_id.get(src_id)
        if src is None or src.is_deleted or src.type == FieldType.RELATIONSHIP:
            raise _PlanError("Referenced source field is closed or unavailable")
        if src.type == FieldType.CALCULATED:
            if src.config.get("repair") is not None:
                return None, True
            raw = working_calc.get(str(src_id))
        else:
            raw = working_data.get(str(src_id))
        if raw is None:
            return None, True
        return _coerce_numeric_for_target(target_field, raw), False

    if "expression" in spec:
        raw_expr = spec["expression"]
        if not isinstance(raw_expr, str):
            raise _PlanError("Action expression is invalid")
        try:
            node = parse_stored(raw_expr).node
        except ExpressionError as error:
            raise _PlanError(error.message) from error
        for ref_key in references(node):
            if not ref_key.startswith("f:"):
                raise _PlanError("Expression references an invalid operand")
            try:
                ref_id = UUID(ref_key[2:])
            except ValueError as error:
                raise _PlanError("Expression references an invalid operand") from error
            ref_field = fields_by_id.get(ref_id)
            if (
                ref_field is None
                or ref_field.is_deleted
                or ref_field.type == FieldType.RELATIONSHIP
            ):
                raise _PlanError("Expression references a closed or unavailable field")

        def _operand(key: str) -> Decimal | None:
            fid = key.removeprefix("f:")
            try:
                ref_field = fields_by_id.get(UUID(fid))
            except ValueError:
                return None
            if ref_field is None or ref_field.is_deleted:
                return None
            if ref_field.type == FieldType.CALCULATED:
                if ref_field.config.get("repair") is not None:
                    return None
                return settle_effects.operand_decimal(working_calc.get(fid))
            return settle_effects.operand_decimal(working_data.get(fid))

        def _no_rollup(_path: PathRef, _fn: str) -> Decimal | None:
            return None

        amount = evaluate(node, _operand, _no_rollup)
        if amount is None:
            return None, True
        return _coerce_numeric_for_target(target_field, amount), False

    raise _PlanError("Unsupported action value specification")


def _refresh_working_formulas(
    fields: Sequence[Field],
    working_data: Mapping[str, Any],
    working_calc: dict[str, Any],
) -> None:
    if not any(
        not f.is_deleted
        and f.type == FieldType.CALCULATED
        and f.config.get("kind") == "formula"
        and f.config.get("repair") is None
        for f in fields
    ):
        return
    computed = settle.compute_formulas(fields, working_data, working_calc)
    for fid, amount in computed.items():
        working_calc[fid] = settle_effects.stored_decimal(amount)


def _plan_set_field(
    db: Session,
    index: int,
    action: Mapping[str, Any],
    *,
    record: Record,
    fields_by_id: Mapping[UUID, Field],
    source_fields: Sequence[Field],
    working_data: dict[str, Any],
    working_calc: dict[str, Any],
) -> PlannedAction:
    try:
        field_id = UUID(str(action["field_id"]))
    except (KeyError, ValueError) as error:
        raise _PlanError("Target field is invalid") from error
    target = fields_by_id.get(field_id)
    if target is None or target.is_deleted:
        raise _PlanError("Target field is closed or unavailable")
    if target.type in {FieldType.CALCULATED, FieldType.RELATIONSHIP}:
        raise _PlanError(f"{target.name} is not a writable field")
    value_spec = action.get("value")
    if not isinstance(value_spec, Mapping):
        raise _PlanError("Action value specification is invalid")
    coerced, skipped = _resolve_value_spec(
        value_spec,
        target,
        fields_by_id=fields_by_id,
        working_data=working_data,
        working_calc=working_calc,
    )
    key = str(field_id)
    if skipped:
        return PlannedAction(
            index=index,
            kind="set_field",
            outcome="skipped",
            detail={"field_id": key, "reason": "missing_value"},
        )
    try:
        normalized = validate_field_value(target, coerced)
    except ValueError as error:
        raise _PlanError(str(error)) from error
    if FieldType(target.type) is FieldType.USER and normalized is not None:
        try:
            validate_live_user_assignments(db, record.module_id, {key: normalized}, [target])
        except RecordValidationError as error:
            msg = "; ".join(issue.message for issue in error.issues) or str(error)
            raise _PlanError(msg) from error

    has_key = key in working_data
    prev = working_data.get(key)
    is_same = (
        has_key
        and isinstance(prev, bool) is isinstance(normalized, bool)
        and prev == normalized
    ) or (not has_key and normalized is None)
    if is_same:
        return PlannedAction(
            index=index,
            kind="set_field",
            outcome="unchanged",
            detail={"field_id": key, "value": normalized},
        )
    working_data[key] = normalized
    _refresh_working_formulas(source_fields, working_data, working_calc)
    return PlannedAction(
        index=index,
        kind="set_field",
        outcome="applied",
        detail={"field_id": key, "from": prev, "to": normalized},
        field_change=PlannedFieldChange(
            field_id=field_id,
            field_name=target.name,
            old_value=prev,
            new_value=normalized,
        ),
    )


def _plan_create_record(
    db: Session,
    index: int,
    action: Mapping[str, Any],
    *,
    rule: Automation,
    record: Record,
    source_module: Module | None,
    fields_by_id: Mapping[UUID, Field],
    owner_department_id: UUID,
    working_data: Mapping[str, Any],
    working_calc: Mapping[str, Any],
) -> tuple[PlannedAction | None, PlanRefusal | None]:
    try:
        target_module_id = UUID(str(action["module_id"]))
        link_field_id = UUID(str(action["link_field_id"]))
    except (KeyError, ValueError) as error:
        raise _PlanError("Target module or link field is invalid") from error

    target_module = db.get(Module, target_module_id)
    if (
        target_module is None
        or target_module.is_deleted
        or target_module.deleted_at is not None
    ):
        raise _PlanError("Target module is closed or unavailable")
    if target_module.department_id != owner_department_id:
        return None, PlanRefusal(
            index=index, code="outside_department", message="Outside the department"
        )

    target_fields = _module_fields(db, target_module_id)
    if not any(not f.is_deleted for f in target_fields):
        raise _PlanError("Target module has no active fields")
    target_by_id = {f.id: f for f in target_fields}
    link_field = target_by_id.get(link_field_id)
    if (
        link_field is None
        or link_field.is_deleted
        or link_field.type != FieldType.RELATIONSHIP
        or link_field.relationship_target_module_id != rule.module_id
    ):
        raise _PlanError("Link field is unavailable")

    if link_field.relationship_multiple_sources is False:
        if _active_link_conflict(db, link_field.id, record.id) is not None:
            rec_label = (
                record_title(db, record, source_module)
                if source_module is not None
                else f"Record {str(record.id)[:8]}"
            )
            raise _PlanError(f"{rec_label} already has a linked {target_module.module_name}")

    raw_data: dict[str, Any] = {}
    for entry in action.get("values") or ():
        if not isinstance(entry, Mapping):
            raise _PlanError("Create record value entry is invalid")
        try:
            entry_fid = UUID(str(entry["field_id"]))
        except (KeyError, ValueError) as error:
            raise _PlanError("Create record target field is invalid") from error
        tf = target_by_id.get(entry_fid)
        if tf is None or tf.is_deleted:
            raise _PlanError("Target field is closed or unavailable")
        if tf.type in {FieldType.CALCULATED, FieldType.RELATIONSHIP}:
            raise _PlanError(f"{tf.name} is not a writable field")
        spec = entry.get("value")
        if not isinstance(spec, Mapping):
            raise _PlanError("Action value specification is invalid")
        coerced, skipped = _resolve_value_spec(
            spec,
            tf,
            fields_by_id=fields_by_id,
            working_data=working_data,
            working_calc=working_calc,
        )
        if not skipped:
            raw_data[str(entry_fid)] = coerced

    try:
        require_records(db, target_module_id)
    except HTTPException as error:
        msg = (
            str(error.detail["message"])
            if isinstance(error.detail, Mapping) and "message" in error.detail
            else str(error.detail)
        )
        raise _PlanError(msg) from error

    try:
        normalized_data = prepare_record_creation(db, target_module_id, raw_data, target_fields)
    except RecordValidationError as error:
        msg = "; ".join(issue.message for issue in error.issues) or str(error)
        raise _PlanError(msg) from error

    return (
        PlannedAction(
            index=index,
            kind="create_record",
            outcome="applied",
            detail={
                "module_id": str(target_module_id),
                "link_field_id": str(link_field_id),
                "values": normalized_data,
            },
            record_create=PlannedRecordCreate(
                module_id=target_module_id,
                link_field_id=link_field_id,
                data=normalized_data,
                target_fields=tuple(target_fields),
                target_module_name=target_module.module_name,
            ),
        ),
        None,
    )


def plan_actions(
    db: Session,
    rule: Automation,
    record: Record,
    fields_by_id: Mapping[UUID, Field],
    *,
    owner_department_id: UUID,
    own_calculated: Mapping[str, Any] | None = None,
    source_module: Module | None = None,
) -> ActionPlan:
    """Compute a read-only plan of effects for every action in ``rule.actions``."""

    source_fields = list(fields_by_id.values())
    working_data = dict(record.data)
    if own_calculated is not None:
        working_calc = dict(own_calculated)
    else:
        calc_ids = [
            f.id
            for f in source_fields
            if not f.is_deleted
            and f.type == FieldType.CALCULATED
            and f.config.get("repair") is None
        ]
        working_calc = (
            dict(
                settle_effects.calculated_values(db, record.org_id, [record.id], calc_ids).get(
                    record.id, {}
                )
            )
            if calc_ids
            else {}
        )

    template_texts = [
        str(action[key])
        for action in (rule.actions or ())
        if isinstance(action, Mapping)
        for key in ("message", "title", "description")
        if isinstance(action.get(key), str)
    ]
    own_display: FieldDisplayResolver | None = None
    linked_templates: dict[UUID, LinkedTemplateEntry] = {}
    if template_texts:
        own_display, linked_templates = load_template_context(
            db, record, fields_by_id, template_texts
        )

    planned: list[PlannedAction] = []
    outside = OutsidePlanner(own_display, linked_templates)
    for index, action in enumerate(rule.actions or ()):
        kind = str(action.get("kind", ""))
        try:
            if kind == "set_field":
                planned.append(
                    _plan_set_field(
                        db, index, action, record=record, fields_by_id=fields_by_id,
                        source_fields=source_fields, working_data=working_data,
                        working_calc=working_calc,
                    )
                )
            elif kind == "create_record":
                item, refusal = _plan_create_record(
                    db, index, action, rule=rule, record=record, source_module=source_module,
                    fields_by_id=fields_by_id, owner_department_id=owner_department_id,
                    working_data=working_data, working_calc=working_calc,
                )
                if refusal is not None:
                    return ActionPlan(
                        tuple(planned), refusal=refusal, final_source_data=working_data
                    )
                assert item is not None
                planned.append(item)
            elif kind in OUTSIDE_KINDS:
                outcome, detail, p_notify, p_post, p_card, out_refusal = outside.plan_one(
                    db, kind, action, rule=rule, record=record,
                    owner_department_id=owner_department_id, fields_by_id=fields_by_id,
                    working_data=working_data, working_calc=working_calc,
                )
                if out_refusal is not None:
                    return ActionPlan(
                        tuple(planned),
                        refusal=PlanRefusal(index, out_refusal.code, out_refusal.message),
                        final_source_data=working_data,
                    )
                planned.append(
                    PlannedAction(
                        index, kind, outcome, detail,
                        notify=p_notify, post=p_post, board_card=p_card,
                    )
                )
            else:
                failure = PlanFailure(index=index, message=f"Unsupported action kind: {kind}")
                return ActionPlan(tuple(planned), failure=failure, final_source_data=working_data)
        except (_PlanError, OutsidePlanError) as error:
            failure = PlanFailure(index=index, message=str(error)[:500])
            return ActionPlan(tuple(planned), failure=failure, final_source_data=working_data)

    return ActionPlan(actions=tuple(planned), final_source_data=working_data)
