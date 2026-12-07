"""Validation and helper queries for module guards (spec 1.5, 3.4)."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import date, datetime
from decimal import Decimal
from math import isfinite
from typing import TYPE_CHECKING, Any
from uuid import UUID

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.common.expressions.grammar import (
    FIELD_FUNCTIONS,
    ExpressionError,
    Node,
    PathRef,
    Ref,
    parse,
    parse_stored,
    references,
    stored_text,
)
from app.core.base_model import utc_now
from app.systems.manage.licensing.editions import Feature
from app.systems.openview.automations import service as calc_service
from app.systems.sandbox.calculated import rollups
from app.systems.sandbox.designs.date_values import parse_datetime
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import _canonical_decimal, validate_field_value
from app.systems.sandbox.guards.evaluate import (
    _active_module_guards,
    evaluate_guards_for_record,
    has_org_guards,
    warnings_to_dicts,
)
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.guards.schemas import GuardConditionInput, GuardLiteral, StatusMove
from app.systems.sandbox.guards.status_paths import validate_status_path_definition

if TYPE_CHECKING:
    from app.systems.access.users.models import User

CACHE = calc_service.CACHE
GUARD_LIMIT = 50
POSITION_STAGE = 10_000_000
_NUMERIC_TYPES = frozenset({FieldType.NUMBER, FieldType.DECIMAL, FieldType.INTEGER})
_TEXT_TYPES = frozenset({FieldType.TEXT, FieldType.LONG_TEXT, FieldType.EMAIL, FieldType.URL})
_ORDER_INCOMPATIBLE = frozenset({FieldType.BOOLEAN, FieldType.SELECT, FieldType.USER})


def guard_invalid(message: str, *, reason: str | None = None) -> HTTPException:
    detail: dict[str, Any] = {"code": "guard_invalid", "message": message}
    if reason is not None:
        detail["reason"] = reason
    return HTTPException(
        status_code=422,
        detail=detail,
        headers=CACHE,
    )


def active_guards(db: Session, module_id: UUID) -> list[ModuleGuard]:
    return list(
        db.scalars(
            select(ModuleGuard)
            .where(ModuleGuard.module_id == module_id, ModuleGuard.is_deleted.is_(False))
            .order_by(ModuleGuard.position, ModuleGuard.id)
        ).all()
    )


def guard_name_in_use(
    guards: Sequence[ModuleGuard], name: str, *, excluding: UUID | None = None
) -> bool:
    return any(g.name == name and g.id != excluding for g in guards)


def condition_referenced_field_ids(guard: ModuleGuard) -> list[UUID]:
    """All field UUIDs referenced in a guard's conditions, required field, or status path."""

    ids: list[UUID] = []
    if guard.required_field_id is not None:
        ids.append(guard.required_field_id)
    if guard.status_field_id is not None:
        ids.append(guard.status_field_id)
    for move in guard.moves or []:
        if not isinstance(move, dict):
            continue
        who = move.get("who")
        if not isinstance(who, dict):
            continue
        for key in ("user_field_ids", "except_user_field_ids"):
            for raw_id in who.get(key) or []:
                if not isinstance(raw_id, str):
                    continue
                try:
                    ids.append(UUID(raw_id))
                except ValueError:
                    continue
    for condition in guard.conditions or []:
        if not isinstance(condition, dict):
            continue
        for side in (condition.get("left"), condition.get("right")):
            if not isinstance(side, str):
                continue
            try:
                node = parse_stored(side).node
            except ExpressionError:
                continue
            for key in references(node):
                if key.startswith("f:"):
                    try:
                        ids.append(UUID(key[2:]))
                    except ValueError:
                        continue
    return list(dict.fromkeys(ids))


def record_warnings_for_query_rows(
    db: Session,
    module_id: UUID,
    rows: Sequence[Any],
    fields: dict[UUID, Field],
) -> dict[UUID, list[dict[str, Any]]]:
    """Re-evaluate ``warn`` guards for ``query_records`` projections (AC-10, spec 5)."""

    if not rows or not fields:
        return {}
    org_id = next(iter(fields.values())).org_id
    if not has_org_guards(db, org_id) or not rollups.has_feature(db, Feature.AUTOMATIONS):
        return {}
    guards_by_mod = _active_module_guards(db, org_id, [module_id], severity="warn")
    mod_guards = guards_by_mod.get(module_id)
    if not mod_guards:
        return {}
    from app.systems.sandbox.records.models import Record

    rec_ids = [row.id for row in rows]
    full_data = {
        rid: data
        for rid, data in db.execute(
            select(Record.id, Record.data).where(Record.id.in_(rec_ids))
        ).all()
    }
    calc_field_ids = [
        f.id for f in fields.values() if not f.is_deleted and f.type == FieldType.CALCULATED
    ]
    full_calcs = (
        rollups.fetch_existing_values(db, org_id, rec_ids, calc_field_ids)
        if calc_field_ids
        else {}
    )
    calcs_by_rec: dict[UUID, dict[str, Any]] = {}
    for (rid, fid), val in full_calcs.items():
        calcs_by_rec.setdefault(rid, {})[str(fid)] = val
    fields_by_id = {fid: f for fid, f in fields.items() if not f.is_deleted}
    result: dict[UUID, list[dict[str, Any]]] = {}
    for row in rows:
        _errs, warnings = evaluate_guards_for_record(
            mod_guards,
            row.id,
            full_data.get(row.id, row.data),
            calcs_by_rec.get(row.id, row.calculated),
            fields_by_id,
        )
        if warnings:
            result[row.id] = warnings_to_dicts(warnings)
    return result


def guard_dependents(db: Session, org_id: UUID, field: Field) -> list[dict[str, Any]]:
    """Live guards on the module (or org) that reference ``field`` (spec 6)."""

    guards = list(
        db.scalars(
            select(ModuleGuard).where(
                ModuleGuard.org_id == org_id,
                ModuleGuard.module_id == field.module_id,
                ModuleGuard.is_deleted.is_(False),
            )
        ).all()
    )
    return [
        {"kind": "guard", "id": str(g.id), "name": g.name}
        for g in guards
        if field.id in condition_referenced_field_ids(g)
    ]


def close_and_compact_guard(
    db: Session, target: ModuleGuard, guards: Sequence[ModuleGuard]
) -> None:
    target.is_deleted = True
    target.deleted_at = utc_now()
    later = [g for g in guards if g.id != target.id and g.position > target.position]
    for g in later:
        g.position += POSITION_STAGE
    db.flush()
    for g in later:
        g.position -= POSITION_STAGE + 1


def require_current_guard_revision(guard: ModuleGuard, if_match: str | None) -> None:
    if if_match is None:
        raise HTTPException(428, detail="If-Match required", headers=CACHE)
    token = if_match.strip().removeprefix("W/").strip('"')
    try:
        revision = datetime.fromisoformat(token)
    except ValueError:
        revision = None
    if revision is None or revision.tzinfo is None or revision != guard.updated_at:
        raise HTTPException(412, detail="Guard changed", headers=CACHE)


def _select_config_for(db: Session | None, field: Field | None) -> dict[str, Any]:
    if field is None:
        return {}
    if field.type == FieldType.SELECT:
        return dict(field.config)
    if (
        field.type == FieldType.CALCULATED
        and field.config.get("kind") == "lookup"
        and db is not None
    ):
        raw_src = field.config.get("source_field_id")
        if isinstance(raw_src, str):
            try:
                src = db.get(Field, UUID(raw_src))
            except ValueError:
                src = None
            if src is not None and src.type == FieldType.SELECT:
                return dict(src.config)
    return {}


def _validate_literal(
    db: Session | None,
    left_type: FieldType,
    left_field: Field | None,
    raw_literal: Any,
) -> Any:
    if raw_literal is None:
        raise guard_invalid("Condition literal cannot be null; use empty or not_empty")
    if left_type is FieldType.DECIMAL:
        if isinstance(raw_literal, bool):
            raise guard_invalid("Decimal literal cannot be boolean")
        if isinstance(raw_literal, (int, float)):
            if isinstance(raw_literal, float) and not isfinite(raw_literal):
                raise guard_invalid("Decimal literal must be finite")
            raw_literal = str(raw_literal)
        try:
            return _canonical_decimal(raw_literal, "literal")
        except ValueError as error:
            raise guard_invalid(str(error)) from error
    if left_type is FieldType.SELECT and left_field is None:
        raise guard_invalid("Select literal requires a select field operand")
    config = _select_config_for(db, left_field) if left_type is FieldType.SELECT else {}
    validator = Field(
        id=left_field.id if left_field is not None else UUID(int=0),
        type=left_type,
        required=False,
        config=config,
    )
    try:
        normalized = validate_field_value(validator, raw_literal)
    except ValueError as error:
        raise guard_invalid(str(error)) from error
    if left_type is FieldType.DATE and isinstance(normalized, str):
        date.fromisoformat(normalized)
    elif left_type is FieldType.DATETIME and isinstance(normalized, str):
        if parse_datetime(normalized) is None:
            raise guard_invalid("Condition literal must be a valid ISO datetime")
    elif left_type in {FieldType.NUMBER, FieldType.INTEGER}:
        if isinstance(normalized, Decimal):
            return float(normalized)
    return normalized


def _parse_module_expr(
    raw: str,
    adapter: calc_service._StoredOrNamed,
) -> Node:
    try:
        parsed = parse(raw, adapter, functions=FIELD_FUNCTIONS)
    except ExpressionError as error:
        raise guard_invalid(error.message) from None
    node = parsed.node
    if isinstance(node, PathRef) or any(
        isinstance(key, str) and key.startswith("l:") for key in references(node)
    ):
        raise guard_invalid("Guard conditions cannot read link paths directly")
    return node


def _check_operand_field(
    fields_by_id: dict[str, Field],
    key: str,
) -> Field:
    field = fields_by_id.get(key[2:]) if key.startswith("f:") else None
    if field is None or field.is_deleted or field.type == FieldType.RELATIONSHIP:
        raise guard_invalid("Guard condition references an unknown or closed field")
    if field.type == FieldType.CALCULATED and field.config.get("repair") is not None:
        raise guard_invalid(
            f"{{{field.name}}} needs repair before a guard can use it"
        )
    return field


def _validate_numeric_tree(
    fields: Sequence[Field],
    fields_by_id: dict[str, Field],
    node: Node,
) -> None:
    for key in references(node):
        _check_operand_field(fields_by_id, key)
    try:
        calc_service._require_numeric_operands(fields, node)
    except ExpressionError as error:
        raise guard_invalid(error.message) from None


def _types_compatible(left_type: FieldType, right_type: FieldType) -> bool:
    if left_type in _NUMERIC_TYPES and right_type in _NUMERIC_TYPES:
        return True
    if left_type in _TEXT_TYPES and right_type in _TEXT_TYPES:
        return True
    return left_type is right_type


def validate_guard_definition(
    *,
    fields: Sequence[Field],
    kind: str,
    conditions: Sequence[GuardConditionInput | dict[str, Any]],
    required_field_id: UUID | None,
    status_field_id: UUID | None = None,
    moves: Sequence[StatusMove | dict[str, Any]] | None = None,
    severity: str = "refuse",
    actor: User | None = None,
    db: Session | None = None,
) -> dict[str, Any]:
    """Validate guard operands, operators, literals, required_field_id, or status path."""

    if kind == "status_path":
        return validate_status_path_definition(
            fields=fields,
            conditions=conditions,
            required_field_id=required_field_id,
            status_field_id=status_field_id,
            moves=moves,
            severity=severity,
            actor=actor,
            db=db,
        )

    if status_field_id is not None or moves is not None:
        raise guard_invalid("status_field_id and moves are only allowed for status_path guards")

    live_fields = [f for f in fields if not f.is_deleted]
    fields_by_id = {str(f.id): f for f in live_fields}

    if kind == "condition":
        if required_field_id is not None:
            raise guard_invalid("required_field_id is only allowed for required_when guards")
    elif kind == "required_when":
        if required_field_id is None:
            raise guard_invalid("required_when guards require required_field_id")
        req_field = fields_by_id.get(str(required_field_id))
        if req_field is None:
            raise guard_invalid("required_field_id must reference an active field of the module")
        if req_field.type in {FieldType.RELATIONSHIP, FieldType.CALCULATED}:
            raise guard_invalid("required_field_id must be a writable module field")
    else:
        raise guard_invalid("Unsupported guard kind")

    if not conditions or len(conditions) > 10:
        raise guard_invalid("A guard must have between 1 and 10 conditions")

    module_id = live_fields[0].module_id if live_fields else UUID(int=0)
    adapter = calc_service._StoredOrNamed(module_id, live_fields)

    normalized_conditions: list[dict[str, Any]] = []
    for raw_cond in conditions:
        cond = (
            raw_cond
            if isinstance(raw_cond, GuardConditionInput)
            else GuardConditionInput.model_validate(raw_cond)
        )
        left_node = _parse_module_expr(cond.left, adapter)
        if isinstance(left_node, Ref):
            resolved_left = _check_operand_field(fields_by_id, left_node.key)
            left_field = resolved_left
            left_type = effective_type(resolved_left)
        else:
            if not any(k.startswith("f:") for k in references(left_node)):
                raise guard_invalid("Left side of a guard condition must reference a field")
            _validate_numeric_tree(live_fields, fields_by_id, left_node)
            left_field = None
            left_type = FieldType.DECIMAL

        if cond.operator in {"empty", "not_empty"}:
            if cond.right is not None:
                raise guard_invalid(f"{cond.operator} takes no right-hand value")
            normalized_conditions.append(
                {
                    "left": stored_text(left_node),
                    "operator": cond.operator,
                    "right": None,
                }
            )
            continue

        if cond.right is None:
            raise guard_invalid(f"Operator {cond.operator} requires a right-hand value")
        if cond.operator in {"<", "<=", ">", ">="} and left_type in _ORDER_INCOMPATIBLE:
            raise guard_invalid(f"Operator {cond.operator} is not valid for {left_type.value}")

        stored_right: Any
        if isinstance(cond.right, GuardLiteral) or (
            isinstance(cond.right, dict) and "literal" in cond.right
        ):
            try:
                lit_val = (
                    cond.right.literal
                    if isinstance(cond.right, GuardLiteral)
                    else GuardLiteral.model_validate(cond.right).literal
                )
            except ValidationError:
                raise guard_invalid("The right-hand value must be {\"literal\": <value>}") from None
            stored_right = {"literal": _validate_literal(db, left_type, left_field, lit_val)}
        elif isinstance(cond.right, str):
            right_node = _parse_module_expr(cond.right, adapter)
            if isinstance(right_node, Ref):
                right_field = _check_operand_field(fields_by_id, right_node.key)
                right_type = effective_type(right_field)
                if not _types_compatible(left_type, right_type):
                    raise guard_invalid("Condition operands must have compatible types")
            else:
                if left_type not in _NUMERIC_TYPES:
                    raise guard_invalid("Numeric expression requires a numeric left operand")
                _validate_numeric_tree(live_fields, fields_by_id, right_node)
            stored_right = stored_text(right_node)
        else:
            raise guard_invalid("Invalid right-hand condition operand")

        normalized_conditions.append(
            {
                "left": stored_text(left_node),
                "operator": cond.operator,
                "right": stored_right,
            }
        )

    return {
        "conditions": normalized_conditions,
        "required_field_id": required_field_id,
    }
