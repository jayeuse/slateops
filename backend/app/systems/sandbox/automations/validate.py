"""Save-time validation for module automation definitions (spec sections 2, 4, 6)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.common.expressions.grammar import (
    FIELD_FUNCTIONS,
    ExpressionError,
    PathRef,
    Ref,
    parse,
    references,
    stored_text,
)
from app.systems.access.policy.scope import module_reader_ids as module_reader_ids
from app.systems.access.users.models import User
from app.systems.openview.automations import service as calc_service
from app.systems.sandbox.automations import validate_actions, validate_time
from app.systems.sandbox.automations.schemas import (
    MAX_ACTIONS,
    MAX_CONDITIONS,
    AutomationConditionInput,
    AutomationCreateRequest,
    AutomationFieldConditionInput,
    ConditionLiteral,
    WhoFieldConditionInput,
    WhoGroupConditionInput,
)
from app.systems.sandbox.automations.validate_actions import (
    NUMERIC_TYPES,
    automation_invalid,
    available_field,
    validate_numeric_expr,
    validate_same_record_expr,
)
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards import service as guard_service
from app.systems.sandbox.modules.models import Module

_manageable_group_ids = validate_actions._manageable_group_ids_default
_active_department_board = validate_actions._active_department_board_default
_CONDITION_ADAPTER: TypeAdapter[AutomationConditionInput] = TypeAdapter(AutomationConditionInput)


def _live_module_fields(db: Session, module_id: UUID) -> list[Field]:
    return calc_service.active_fields(db, module_id)


def _all_live_org_modules(db: Session, org_id: UUID) -> dict[UUID, Module]:
    return {
        item.id: item
        for item in db.scalars(
            select(Module).where(Module.org_id == org_id, Module.is_deleted.is_(False))
        ).all()
        if not item.is_deleted
    }


def _all_live_org_links(db: Session, org_id: UUID) -> list[Field]:
    return [
        item
        for item in db.scalars(
            select(Field).where(
                Field.org_id == org_id,
                Field.type == FieldType.RELATIONSHIP,
                Field.is_deleted.is_(False),
            )
        ).all()
        if not item.is_deleted and item.type == FieldType.RELATIONSHIP
    ]


def _all_live_non_rel_fields(
    db: Session, org_id: UUID, module_ids: Sequence[UUID]
) -> list[Field]:
    if not module_ids:
        return []
    return [
        item
        for item in db.scalars(
            select(Field).where(
                Field.org_id == org_id,
                Field.module_id.in_(sorted(set(module_ids))),
                Field.type != FieldType.RELATIONSHIP,
                Field.is_deleted.is_(False),
            )
        ).all()
        if not item.is_deleted and item.type != FieldType.RELATIONSHIP
    ]


def _validate_who_condition(
    db: Session,
    org_id: UUID,
    actor: User,
    cond: WhoGroupConditionInput | WhoFieldConditionInput,
    *,
    path: str,
    own_fields_by_id: dict[str, Field],
    allow_who: bool,
) -> dict[str, Any]:
    if not allow_who:
        raise automation_invalid(
            "Who conditions are not allowed in When",
            path=path,
            reason="who_not_allowed_in_when",
        )
    if isinstance(cond, WhoGroupConditionInput):
        allowed = set(_manageable_group_ids(db, org_id, actor, [cond.group_id]))
        if cond.group_id not in allowed:
            raise automation_invalid(
                "Group must fall inside departments you manage",
                path=f"{path}.group_id",
                reason="group_not_manageable",
            )
        return {"who": cond.who, "group_id": str(cond.group_id)}
    field = available_field(own_fields_by_id, cond.field_id, path=f"{path}.field_id")
    if field.type != FieldType.USER:
        raise automation_invalid(
            f"{field.name} is not a stored User field",
            path=f"{path}.field_id",
            reason="field_unavailable",
        )
    return {"who": cond.who, "field_id": str(field.id)}


def _validate_condition(
    db: Session,
    org_id: UUID,
    module_id: UUID,
    actor: User,
    raw_cond: AutomationConditionInput | dict[str, Any],
    *,
    path: str,
    own_fields: Sequence[Field],
    own_fields_by_id: dict[str, Field],
    all_fields_by_id: Mapping[str, Field],
    links_by_id: Mapping[str, Field],
    adapter: calc_service._StoredOrNamed,
    allow_paths: bool = True,
    allow_who: bool = True,
) -> dict[str, Any]:
    cond = (
        raw_cond
        if isinstance(
            raw_cond,
            (AutomationFieldConditionInput, WhoGroupConditionInput, WhoFieldConditionInput),
        )
        else _CONDITION_ADAPTER.validate_python(raw_cond)
    )
    if isinstance(cond, (WhoGroupConditionInput, WhoFieldConditionInput)):
        return _validate_who_condition(
            db,
            org_id,
            actor,
            cond,
            path=path,
            own_fields_by_id=own_fields_by_id,
            allow_who=allow_who,
        )
    try:
        parsed_left = parse(cond.left, adapter, functions=FIELD_FUNCTIONS)
    except ExpressionError as error:
        reason = "field_unavailable" if error.reason == "unknown_column" else "expression_invalid"
        raise automation_invalid(error.message, path=f"{path}.left", reason=reason) from None

    left_node = parsed_left.node
    if isinstance(left_node, PathRef):
        if not allow_paths:
            raise automation_invalid(
                "Link paths are not allowed in When conditions",
                path=f"{path}.left",
                reason="expression_invalid",
            )
        link = links_by_id.get(left_node.link)
        if (
            left_node.direction != "out"
            or left_node.field is None
            or link is None
            or link.is_deleted
            or link.module_id != module_id
            or link.relationship_multiple_targets
        ):
            raise automation_invalid(
                "Condition link path must use an active single-valued outgoing link",
                path=f"{path}.left",
                reason="field_unavailable",
            )
        left_field: Field | None = available_field(
            all_fields_by_id, left_node.field, path=f"{path}.left"
        )
        assert left_field is not None
        left_type = effective_type(left_field)
    elif isinstance(left_node, Ref):
        if not left_node.key.startswith("f:"):
            raise automation_invalid(
                "Invalid field reference", path=f"{path}.left", reason="field_unavailable"
            )
        left_field = available_field(own_fields_by_id, left_node.key[2:], path=f"{path}.left")
        left_type = effective_type(left_field)
    else:
        if any(isinstance(k, str) and k.startswith("l:") for k in references(left_node)) or not any(
            k.startswith("f:") for k in references(left_node)
        ):
            raise automation_invalid(
                "Left side of a condition must reference a field",
                path=f"{path}.left",
                reason="expression_invalid",
            )
        validate_numeric_expr(own_fields, own_fields_by_id, left_node, path=f"{path}.left")
        left_field = None
        left_type = FieldType.DECIMAL

    if cond.operator in {"empty", "not_empty"}:
        if cond.right is not None:
            raise automation_invalid(
                f"{cond.operator} takes no right-hand value",
                path=f"{path}.right",
                reason="expression_invalid",
            )
        return {"left": stored_text(left_node), "operator": cond.operator, "right": None}

    if cond.right is None:
        raise automation_invalid(
            f"Operator {cond.operator} requires a right-hand value",
            path=f"{path}.right",
            reason="expression_invalid",
        )
    if cond.operator in {"<", "<=", ">", ">="} and left_type in guard_service._ORDER_INCOMPATIBLE:
        raise automation_invalid(
            f"Operator {cond.operator} is not valid for {left_type.value}",
            path=f"{path}.operator",
            reason="expression_invalid",
        )

    stored_right: Any
    if isinstance(cond.right, ConditionLiteral) or (
        isinstance(cond.right, dict) and "literal" in cond.right
    ):
        try:
            lit_val = (
                cond.right.literal
                if isinstance(cond.right, ConditionLiteral)
                else ConditionLiteral.model_validate(cond.right).literal
            )
        except ValidationError:
            raise automation_invalid(
                'The right-hand value must be {"literal": <value>}',
                path=f"{path}.right",
                reason="expression_invalid",
            ) from None
        try:
            normalized_lit = guard_service._validate_literal(db, left_type, left_field, lit_val)
        except HTTPException as error:
            msg = error.detail["message"] if isinstance(error.detail, dict) else str(error.detail)
            raise automation_invalid(
                msg, path=f"{path}.right", reason="expression_invalid"
            ) from None
        stored_right = {"literal": normalized_lit}
    elif isinstance(cond.right, str):
        right_node = validate_same_record_expr(
            cond.right, adapter, path=f"{path}.right", functions=FIELD_FUNCTIONS
        )
        if isinstance(right_node, Ref):
            if not right_node.key.startswith("f:"):
                raise automation_invalid(
                    "Invalid right-hand field reference",
                    path=f"{path}.right",
                    reason="field_unavailable",
                )
            right_field = available_field(
                own_fields_by_id, right_node.key[2:], path=f"{path}.right"
            )
            right_type = effective_type(right_field)
            if not guard_service._types_compatible(left_type, right_type):
                raise automation_invalid(
                    "Condition operands must have compatible types",
                    path=f"{path}.right",
                    reason="expression_invalid",
                )
        else:
            if left_type not in NUMERIC_TYPES:
                raise automation_invalid(
                    "Numeric expression requires a numeric left operand",
                    path=f"{path}.right",
                    reason="expression_invalid",
                )
            validate_numeric_expr(own_fields, own_fields_by_id, right_node, path=f"{path}.right")
        stored_right = stored_text(right_node)
    else:
        raise automation_invalid(
            "Invalid right-hand condition operand",
            path=f"{path}.right",
            reason="expression_invalid",
        )

    return {"left": stored_text(left_node), "operator": cond.operator, "right": stored_right}


def validate_automation_definition(
    *,
    db: Session,
    module: Module,
    actor: User,
    payload: AutomationCreateRequest,
) -> dict[str, Any]:
    """Validate When, Conditions, Actions, templates, and department reach (spec 2, 4, 6)."""

    if len(payload.conditions) > MAX_CONDITIONS:
        raise automation_invalid(
            f"An automation can have at most {MAX_CONDITIONS} conditions",
            path="conditions",
            reason="limit_reached",
        )
    if not 1 <= len(payload.actions) <= MAX_ACTIONS:
        raise automation_invalid(
            f"An automation must have between 1 and {MAX_ACTIONS} actions",
            path="actions",
            reason="limit_reached",
        )

    own_fields = _live_module_fields(db, module.id)
    own_fields_by_id = {str(f.id): f for f in own_fields}
    org_modules = _all_live_org_modules(db, module.org_id)
    org_modules.setdefault(module.id, module)
    links = [
        link
        for link in _all_live_org_links(db, module.org_id)
        if (link.module_id == module.id or link.relationship_target_module_id == module.id)
        and link.module_id in org_modules
        and link.relationship_target_module_id in org_modules
        # A rule reads only its own department's values through a link (D13).
        and org_modules[link.module_id].department_id == module.department_id
        and org_modules[link.relationship_target_module_id].department_id == module.department_id
    ]
    linked_mod_ids = {module.id}
    for link in links:
        linked_mod_ids.add(link.module_id)
        if link.relationship_target_module_id is not None:
            linked_mod_ids.add(link.relationship_target_module_id)
    linked_fields = _all_live_non_rel_fields(db, module.org_id, sorted(linked_mod_ids))
    all_fields_by_id = {**{str(f.id): f for f in linked_fields}, **own_fields_by_id}
    links_by_id = {str(link.id): link for link in links}
    adapter = calc_service._StoredOrNamed(
        module.id,
        own_fields,
        links=links,
        linked_fields=linked_fields,
        modules=org_modules,
    )

    when_field_id = payload.when_field_id
    normalized_when_condition: dict[str, Any] | None = None
    if isinstance(payload.when_condition, (WhoGroupConditionInput, WhoFieldConditionInput)):
        raise automation_invalid(
            "Who conditions are not allowed in When",
            path="when_condition",
            reason="who_not_allowed_in_when",
        )
    if payload.when_kind == "record-created":
        if when_field_id is not None:
            raise automation_invalid(
                "record-created automations do not take when_field_id",
                path="when_field_id",
                reason="field_unavailable",
            )
        if payload.when_condition is not None:
            raise automation_invalid(
                "record-created automations do not take when_condition",
                path="when_condition",
                reason="expression_invalid",
            )
    elif payload.when_kind == "field-changed":
        if when_field_id is not None:
            available_field(own_fields_by_id, when_field_id, path="when_field_id")
        if payload.when_condition is not None:
            raise automation_invalid(
                "field-changed automations do not take when_condition",
                path="when_condition",
                reason="expression_invalid",
            )
    elif payload.when_kind == "threshold-crossed":
        if when_field_id is None:
            raise automation_invalid(
                "threshold-crossed automations require when_field_id",
                path="when_field_id",
                reason="field_unavailable",
            )
        available_field(own_fields_by_id, when_field_id, path="when_field_id")
        if payload.when_condition is None:
            raise automation_invalid(
                "threshold-crossed automations require when_condition",
                path="when_condition",
                reason="expression_invalid",
            )
        normalized_when_condition = _validate_condition(
            db,
            module.org_id,
            module.id,
            actor,
            payload.when_condition,
            path="when_condition",
            own_fields=own_fields,
            own_fields_by_id=own_fields_by_id,
            all_fields_by_id=all_fields_by_id,
            links_by_id=links_by_id,
            adapter=adapter,
            allow_paths=False,
            allow_who=False,
        )
        if normalized_when_condition["left"] != f"{{f:{when_field_id}}}":
            raise automation_invalid(
                "threshold-crossed when_condition must inspect when_field_id",
                path="when_condition.left",
                reason="expression_invalid",
            )

    when_offset_days, normalized_schedule = validate_time.validate_time_rule(
        payload=payload, own_fields=own_fields, own_fields_by_id=own_fields_by_id
    )

    normalized_conditions = [
        _validate_condition(
            db,
            module.org_id,
            module.id,
            actor,
            cond,
            path=f"conditions[{idx}]",
            own_fields=own_fields,
            own_fields_by_id=own_fields_by_id,
            all_fields_by_id=all_fields_by_id,
            links_by_id=links_by_id,
            adapter=adapter,
            allow_paths=True,
            allow_who=True,
        )
        for idx, cond in enumerate(payload.conditions)
    ]

    normalized_actions = [
        validate_actions.validate_action(
            db,
            module,
            actor,
            action,
            index=idx,
            when_kind=payload.when_kind,
            own_fields=own_fields,
            own_fields_by_id=own_fields_by_id,
            all_fields_by_id=all_fields_by_id,
            links_by_id=links_by_id,
            adapter=adapter,
            org_modules=org_modules,
            live_fields_fn=_live_module_fields,
            reader_ids_fn=module_reader_ids,
            manageable_groups_fn=_manageable_group_ids,
            active_board_fn=_active_department_board,
            require_create_link=payload.when_kind != "schedule",
        )
        for idx, action in enumerate(payload.actions)
    ]

    return {
        "when_kind": payload.when_kind,
        "when_field_id": when_field_id,
        "when_condition": normalized_when_condition,
        "when_offset_days": when_offset_days,
        "schedule": normalized_schedule,
        "conditions": normalized_conditions,
        "actions": normalized_actions,
    }
