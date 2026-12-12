"""Save-time validation for automation actions and value specs (spec sections 4, 6)."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.common.expressions.grammar import (
    SHEET_FUNCTIONS,
    Node,
    PathRef,
    parse,
    references,
    stored_text,
)
from app.systems.access.policy.checks import can_read_module
from app.systems.access.policy.models import Group
from app.systems.access.policy.scope import (
    effective_levels,
    manageable_group_clause,
    module_reader_ids,
)
from app.systems.access.users.models import User
from app.systems.boards.kanban_models import BoardStage
from app.systems.boards.models import Board, BoardScope, BoardStatus
from app.systems.comms.conversations.models import CommsConversation
from app.systems.openview.automations import service as calc_service
from app.systems.sandbox.automations.schemas import (
    AutomationActionInput,
    BoardCardActionInput,
    CopyValueSpec,
    CreateRecordActionInput,
    ExpressionValueSpec,
    LiteralValueSpec,
    NotifyActionInput,
    PostActionInput,
    SetFieldActionInput,
)
from app.systems.sandbox.automations.templates import TemplateInvalidError, resolve_template
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import validate_field_value
from app.systems.sandbox.guards import service as guard_service
from app.systems.sandbox.modules.models import Module

CACHE = calc_service.CACHE
NUMERIC_TYPES = frozenset({FieldType.NUMBER, FieldType.DECIMAL, FieldType.INTEGER})


def automation_invalid(message: str, *, path: str, reason: str) -> HTTPException:
    return HTTPException(
        status_code=422,
        detail={
            "code": "automation_invalid",
            "message": message,
            "path": path,
            "reason": reason,
        },
        headers=CACHE,
    )


def available_field(
    fields_by_id: Mapping[str, Field], field_id: UUID | str, *, path: str
) -> Field:
    field = fields_by_id.get(str(field_id))
    if field is None or field.is_deleted or field.type == FieldType.RELATIONSHIP:
        raise automation_invalid(
            "Referenced field is unknown or closed",
            path=path,
            reason="field_unavailable",
        )
    if field.type == FieldType.CALCULATED and field.config.get("repair") is not None:
        raise automation_invalid(
            f"{{{field.name}}} needs repair before an automation can use it",
            path=path,
            reason="field_unavailable",
        )
    return field


def validate_same_record_expr(
    raw: str,
    adapter: calc_service._StoredOrNamed,
    *,
    path: str,
    functions: frozenset[str],
) -> Node:
    try:
        parsed = parse(raw, adapter, functions=functions)
    except Exception as error:  # ExpressionError
        is_unknown = getattr(error, "reason", None) == "unknown_column"
        reason = "field_unavailable" if is_unknown else "expression_invalid"
        msg = getattr(error, "message", str(error))
        raise automation_invalid(msg, path=path, reason=reason) from None
    node = parsed.node
    if isinstance(node, PathRef) or any(
        isinstance(key, str) and key.startswith("l:") for key in references(node)
    ):
        raise automation_invalid(
            "Link paths are not allowed in this expression",
            path=path,
            reason="expression_invalid",
        )
    return node


def validate_numeric_expr(
    fields: Sequence[Field],
    fields_by_id: dict[str, Field],
    node: Node,
    *,
    path: str,
) -> None:
    for key in references(node):
        if not key.startswith("f:"):
            raise automation_invalid(
                "Expression references an invalid operand",
                path=path,
                reason="field_unavailable",
            )
        available_field(fields_by_id, key[2:], path=path)
    try:
        calc_service._require_numeric_operands(fields, node)
    except Exception as error:
        raise automation_invalid(
            getattr(error, "message", str(error)), path=path, reason="expression_invalid"
        ) from None


def _validate_writable_target(
    target_fields_by_id: Mapping[str, Field], field_id: UUID, *, path: str
) -> Field:
    field = target_fields_by_id.get(str(field_id))
    if field is None or field.is_deleted:
        raise automation_invalid(
            "Target field is unknown or closed",
            path=path,
            reason="field_unavailable",
        )
    if field.type in {FieldType.CALCULATED, FieldType.RELATIONSHIP}:
        raise automation_invalid(
            f"{field.name} is not a writable field",
            path=path,
            reason="target_not_writable",
        )
    return field


def _validate_action_value(
    target_field: Field,
    value_spec: LiteralValueSpec | CopyValueSpec | ExpressionValueSpec,
    *,
    source_fields: Sequence[Field],
    source_fields_by_id: dict[str, Field],
    source_adapter: calc_service._StoredOrNamed,
    path: str,
) -> dict[str, Any]:
    target_type = effective_type(target_field)
    if isinstance(value_spec, LiteralValueSpec):
        raw_val = value_spec.literal
        if raw_val is None:
            if target_field.required:
                raise automation_invalid(
                    f"{target_field.name} is required",
                    path=path,
                    reason="expression_invalid",
                )
            return {"literal": None}
        try:
            normalized = validate_field_value(target_field, raw_val)
        except ValueError as error:
            raise automation_invalid(str(error), path=path, reason="expression_invalid") from None
        return {"literal": normalized}

    if isinstance(value_spec, CopyValueSpec):
        src = available_field(source_fields_by_id, value_spec.copy_field, path=path)
        if not guard_service._types_compatible(target_type, effective_type(src)):
            raise automation_invalid(
                f"Cannot copy {src.name} into {target_field.name}",
                path=path,
                reason="expression_invalid",
            )
        return {"copy": str(src.id)}

    if target_type not in NUMERIC_TYPES:
        raise automation_invalid(
            f"Expressions require a numeric target field, not {target_type.value}",
            path=path,
            reason="expression_invalid",
        )
    node = validate_same_record_expr(
        value_spec.expression,
        source_adapter,
        path=path,
        functions=frozenset(SHEET_FUNCTIONS),
    )
    validate_numeric_expr(source_fields, source_fields_by_id, node, path=path)
    return {"expression": stored_text(node)}


def _validate_template_text(
    text: str,
    adapter: calc_service._StoredOrNamed,
    *,
    fields_by_id: Mapping[str, Field],
    links_by_id: Mapping[str, Field],
    path: str,
) -> str:
    try:
        return resolve_template(
            text, adapter, fields_by_id=fields_by_id, links_by_id=links_by_id
        )
    except TemplateInvalidError as error:
        raise automation_invalid(error.message, path=path, reason="template_invalid") from None


def _manageable_group_ids_default(
    db: Session, org_id: UUID, actor: User, group_ids: Sequence[UUID]
) -> list[UUID]:
    if not group_ids:
        return []
    return list(
        db.scalars(
            select(Group.id).where(
                Group.org_id == org_id,
                Group.is_deleted.is_(False),
                Group.id.in_(sorted(set(group_ids))),
                manageable_group_clause(effective_levels(db, actor)),
            )
        ).all()
    )


def _active_department_board_default(
    db: Session, org_id: UUID, department_id: UUID
) -> Board | None:
    return db.scalar(
        select(Board).where(
            Board.org_id == org_id,
            Board.scope == BoardScope.DEPARTMENT.value,
            Board.department_id == department_id,
            Board.status == BoardStatus.ACTIVE.value,
            Board.is_deleted.is_(False),
        )
    )


def validate_action(
    db: Session,
    module: Module,
    actor: User,
    action: AutomationActionInput,
    *,
    index: int,
    when_kind: str,
    own_fields: Sequence[Field],
    own_fields_by_id: dict[str, Field],
    all_fields_by_id: Mapping[str, Field],
    links_by_id: Mapping[str, Field],
    adapter: calc_service._StoredOrNamed,
    org_modules: Mapping[UUID, Module],
    live_fields_fn: Callable[[Session, UUID], list[Field]],
    reader_ids_fn: Callable[[Session, UUID], frozenset[UUID]] = module_reader_ids,
    manageable_groups_fn: Callable[
        [Session, UUID, User, Sequence[UUID]], list[UUID]
    ] = _manageable_group_ids_default,
    active_board_fn: Callable[
        [Session, UUID, UUID], Board | None
    ] = _active_department_board_default,
    require_create_link: bool = True,
) -> dict[str, Any]:
    prefix = f"actions[{index}]"
    if isinstance(action, SetFieldActionInput):
        target = _validate_writable_target(
            own_fields_by_id, action.field_id, path=f"{prefix}.field_id"
        )
        stored_val = _validate_action_value(
            target,
            action.value,
            source_fields=own_fields,
            source_fields_by_id=own_fields_by_id,
            source_adapter=adapter,
            path=f"{prefix}.value",
        )
        return {"kind": "set_field", "field_id": str(target.id), "value": stored_val}

    if isinstance(action, CreateRecordActionInput):
        target_mod = org_modules.get(action.module_id)
        if target_mod is None or target_mod.is_deleted:
            raise automation_invalid(
                "Target module must be active in this organization",
                path=f"{prefix}.module_id",
                reason="outside_department",
            )
        if target_mod.department_id != module.department_id and not can_read_module(
            db, actor, target_mod.id
        ):
            # A foreign module the saver cannot read stays hidden; answer like an unknown one.
            raise automation_invalid(
                "Target module must be active in this organization",
                path=f"{prefix}.module_id",
                reason="outside_department",
            )
        if (
            when_kind in {"schedule", "date-reached"}
            and target_mod.department_id != module.department_id
        ):
            # A11: a time rule may create only in its own department.
            raise automation_invalid(
                "Scheduled workflows can only create records in this department",
                path=f"{prefix}.module_id",
                reason="outside_department",
            )
        target_fields = live_fields_fn(db, target_mod.id)
        target_by_id = {str(f.id): f for f in target_fields}
        stored_link_id: str | None = None
        if require_create_link or action.link_field_id is not None:
            link_field = target_by_id.get(str(action.link_field_id))
            if (
                link_field is None
                or link_field.is_deleted
                or link_field.type != FieldType.RELATIONSHIP
                or link_field.relationship_target_module_id != module.id
            ):
                raise automation_invalid(
                    "Link field must belong to the target module and point to this module",
                    path=f"{prefix}.link_field_id",
                    reason="link_not_to_this_module",
                )
            stored_link_id = str(link_field.id)
        seen: set[UUID] = set()
        stored_values: list[dict[str, Any]] = []
        for val_idx, entry in enumerate(action.values):
            v_path = f"{prefix}.values[{val_idx}].field_id"
            if entry.field_id in seen:
                raise automation_invalid(
                    "Each target field may be set at most once",
                    path=v_path,
                    reason="target_not_writable",
                )
            seen.add(entry.field_id)
            target_f = _validate_writable_target(target_by_id, entry.field_id, path=v_path)
            stored_val = _validate_action_value(
                target_f,
                entry.value,
                source_fields=own_fields,
                source_fields_by_id=own_fields_by_id,
                source_adapter=adapter,
                path=f"{prefix}.values[{val_idx}].value",
            )
            stored_values.append({"field_id": str(target_f.id), "value": stored_val})
        # Stored shape stays round-trippable; the response marks cross-department actions.
        return {
            "kind": "create_record",
            "module_id": str(target_mod.id),
            "link_field_id": stored_link_id,
            "values": stored_values,
        }

    if isinstance(action, NotifyActionInput):
        user_ids = list(dict.fromkeys(action.user_ids))
        if user_ids:
            readers = reader_ids_fn(db, module.id)
            if any(uid not in readers for uid in user_ids):
                raise automation_invalid(
                    "Notify users must be able to read this module",
                    path=f"{prefix}.user_ids",
                    reason="recipient_not_reader",
                )
        group_ids = list(dict.fromkeys(action.group_ids))
        if group_ids:
            allowed_groups = set(manageable_groups_fn(db, module.org_id, actor, group_ids))
            if any(gid not in allowed_groups for gid in group_ids):
                raise automation_invalid(
                    "Notify groups must fall inside departments you manage",
                    path=f"{prefix}.group_ids",
                    reason="group_not_manageable",
                )
        user_field_ids = list(dict.fromkeys(action.user_field_ids))
        for fid in user_field_ids:
            u_field = available_field(own_fields_by_id, fid, path=f"{prefix}.user_field_ids")
            if effective_type(u_field) is not FieldType.USER:
                raise automation_invalid(
                    f"{u_field.name} is not a User field",
                    path=f"{prefix}.user_field_ids",
                    reason="field_unavailable",
                )
        msg = _validate_template_text(
            action.message,
            adapter,
            fields_by_id=all_fields_by_id,
            links_by_id=links_by_id,
            path=f"{prefix}.message",
        )
        return {
            "kind": "notify",
            "user_ids": [str(u) for u in user_ids],
            "group_ids": [str(g) for g in group_ids],
            "user_field_ids": [str(f) for f in user_field_ids],
            "message": msg,
        }

    if isinstance(action, PostActionInput):
        conv = db.get(CommsConversation, action.conversation_id)
        if (
            conv is None
            or conv.org_id != module.org_id
            or conv.is_deleted
            or conv.deleted_at is not None
            or conv.archived_at is not None
            or conv.kind != "channel"
            or conv.scope != "department"
            or conv.department_id != module.department_id
        ):
            raise automation_invalid(
                "Channel must be an active channel of this department",
                path=f"{prefix}.conversation_id",
                reason="outside_department",
            )
        msg = _validate_template_text(
            action.message,
            adapter,
            fields_by_id=all_fields_by_id,
            links_by_id=links_by_id,
            path=f"{prefix}.message",
        )
        return {"kind": "post", "conversation_id": str(conv.id), "message": msg}

    assert isinstance(action, BoardCardActionInput)
    if action.stage_id is not None:
        stage = db.get(BoardStage, action.stage_id)
        if (
            stage is None
            or stage.org_id != module.org_id
            or stage.is_deleted
            or stage.archived_at is not None
        ):
            raise automation_invalid(
                "Board stage is unavailable",
                path=f"{prefix}.stage_id",
                reason="field_unavailable",
            )
        board = active_board_fn(db, module.org_id, module.department_id)
        if board is None or stage.board_id != board.id:
            raise automation_invalid(
                "Board stage must belong to this department's Board",
                path=f"{prefix}.stage_id",
                reason="outside_department",
            )
    title = _validate_template_text(
        action.title,
        adapter,
        fields_by_id=all_fields_by_id,
        links_by_id=links_by_id,
        path=f"{prefix}.title",
    )
    description: str | None = None
    if action.description is not None and action.description != "":
        description = _validate_template_text(
            action.description,
            adapter,
            fields_by_id=all_fields_by_id,
            links_by_id=links_by_id,
            path=f"{prefix}.description",
        )
    return {
        "kind": "board_card",
        "title": title,
        "description": description,
        "stage_id": str(action.stage_id) if action.stage_id is not None else None,
    }
