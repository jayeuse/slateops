"""Synchronous guard evaluation, error types, and transaction guard-existence cache."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from contextlib import AbstractContextManager, nullcontext
from datetime import date
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import event, exists, select
from sqlalchemy.orm import Session

from app.common.expressions.evaluate import evaluate
from app.common.expressions.grammar import (
    ExpressionError,
    Node,
    PathRef,
    Ref,
    parse_stored,
)
from app.systems.manage.licensing.editions import Feature
from app.systems.sandbox.calculated import rollups, settle_effects
from app.systems.sandbox.designs.date_values import parse_datetime
from app.systems.sandbox.fields.condition_types import NUMERIC_TYPES
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.models import ModuleGuard, enforced_guard_clause
from app.systems.sandbox.guards.schemas import (
    GuardError as GuardError,
)
from app.systems.sandbox.guards.schemas import (
    GuardRefused as GuardRefused,
)
from app.systems.sandbox.guards.schemas import (
    GuardWarning as GuardWarning,
)
from app.systems.sandbox.guards.schemas import (
    guard_refused_http_error as guard_refused_http_error,
)

_GUARD_CACHE_KEY = "slateops.org_has_guards"


def _info_dict(db: Session) -> dict[str, Any] | None:
    info = getattr(db, "info", None)
    return info if isinstance(info, dict) else None


def remember_org_has_guards(db: Session, org_id: UUID, has_guards: bool) -> None:
    info = _info_dict(db)
    tx = db.get_transaction() if info is not None and isinstance(db, Session) else None
    if info is None or tx is None:
        return
    info[_GUARD_CACHE_KEY] = (tx, org_id, has_guards)


def recall_org_has_guards(db: Session, org_id: UUID) -> bool | None:
    info = _info_dict(db)
    if info is None or not isinstance(db, Session):
        return None
    cached = info.get(_GUARD_CACHE_KEY)
    if cached is None:
        return None
    tx, cached_org, has_guards = cached
    if tx is not db.get_transaction() or cached_org != org_id:
        info.pop(_GUARD_CACHE_KEY, None)
        return None
    return bool(has_guards)


def clear_org_guards_cache(db: Session) -> None:
    info = _info_dict(db)
    if info is not None:
        info.pop(_GUARD_CACHE_KEY, None)


@event.listens_for(Session, "after_commit")
def _clear_guards_after_commit(session: Session) -> None:
    if not session.in_nested_transaction():
        clear_org_guards_cache(session)


@event.listens_for(Session, "after_rollback")
def _clear_guards_after_rollback(session: Session) -> None:
    clear_org_guards_cache(session)


@event.listens_for(Session, "before_flush")
def _clear_guards_on_write(session: Session, _ctx: Any, _instances: Any) -> None:
    for item in (*session.new, *session.dirty, *session.deleted):
        if isinstance(item, ModuleGuard):
            clear_org_guards_cache(session)
            break


def has_org_guards(db: Session, org_id: UUID) -> bool:
    """Whether the organization has any active enabled guards (0 queries when cached)."""

    cached = recall_org_has_guards(db, org_id)
    if cached is not None:
        return cached
    if not rollups.has_feature(db, Feature.AUTOMATIONS):
        remember_org_has_guards(db, org_id, False)
        return False
    autoflush_ctx = getattr(db, "no_autoflush", None)
    ctx: AbstractContextManager[Any] = (
        autoflush_ctx if isinstance(autoflush_ctx, AbstractContextManager) else nullcontext()
    )
    with ctx:
        found_raw = db.scalar(
            select(
                exists().where(
                    ModuleGuard.org_id == org_id,
                    ModuleGuard.is_deleted.is_(False),
                    enforced_guard_clause(),
                )
            )
        )
    found = found_raw is True
    remember_org_has_guards(db, org_id, found)
    return found


def _field_value(
    field_id: UUID,
    data: Mapping[str, Any],
    calculated: Mapping[str, Any],
    fields_by_id: Mapping[UUID, Field],
) -> tuple[Any, FieldType | None]:
    field = fields_by_id.get(field_id)
    if field is None or field.is_deleted:
        return None, None
    if field.type == FieldType.CALCULATED:
        if field.config.get("repair") is not None:
            return None, None
        return calculated.get(str(field_id)), effective_type(field)
    return data.get(str(field_id)), effective_type(field)


PathResolver = Callable[[PathRef], tuple[Any, FieldType | None]]


def _eval_stored_expr(
    expr: str,
    data: Mapping[str, Any],
    calculated: Mapping[str, Any],
    fields_by_id: Mapping[UUID, Field],
    *,
    path_resolver: PathResolver | None = None,
) -> tuple[Any, FieldType | None]:
    try:
        node: Node = parse_stored(expr).node
    except ExpressionError:
        return None, None
    if isinstance(node, PathRef):
        if path_resolver is None:
            return None, None
        return path_resolver(node)
    if isinstance(node, Ref):
        if not node.key.startswith("f:"):
            return None, None
        try:
            fid = UUID(node.key[2:])
        except ValueError:
            return None, None
        return _field_value(fid, data, calculated, fields_by_id)

    def operand(key: str) -> Decimal | None:
        if not key.startswith("f:"):
            return None
        try:
            fid = UUID(key[2:])
        except ValueError:
            return None
        raw, _kind = _field_value(fid, data, calculated, fields_by_id)
        return settle_effects.operand_decimal(raw)

    def no_rollup(_path: PathRef, _fn: str) -> Decimal | None:
        return None

    return evaluate(node, operand, no_rollup), FieldType.DECIMAL


def _is_empty_value(value: Any) -> bool:
    return value is None or (isinstance(value, str) and value == "")


def _ordered_compare(left: Any, operator: str, right: Any) -> bool:
    if operator == "=":
        return bool(left == right)
    if operator == "!=":
        return bool(left != right)
    try:
        if operator == "<":
            return bool(left < right)
        if operator == "<=":
            return bool(left <= right)
        if operator == ">":
            return bool(left > right)
        if operator == ">=":
            return bool(left >= right)
    except TypeError:
        return False
    return False


def _compare_condition(
    condition: Mapping[str, Any],
    data: Mapping[str, Any],
    calculated: Mapping[str, Any],
    fields_by_id: Mapping[UUID, Field],
    *,
    path_resolver: PathResolver | None = None,
) -> bool:
    left_expr = condition.get("left")
    operator = condition.get("operator")
    if not isinstance(left_expr, str) or not isinstance(operator, str):
        return False
    left_val, left_type = _eval_stored_expr(
        left_expr, data, calculated, fields_by_id, path_resolver=path_resolver
    )
    if operator == "empty":
        return _is_empty_value(left_val)
    if operator == "not_empty":
        return not _is_empty_value(left_val)
    if left_val is None:
        return False

    right_spec = condition.get("right")
    if isinstance(right_spec, Mapping) and "literal" in right_spec:
        right_val = right_spec["literal"]
    elif isinstance(right_spec, str):
        right_val, _ = _eval_stored_expr(right_spec, data, calculated, fields_by_id)
    else:
        return False
    if right_val is None:
        return False

    if left_type in NUMERIC_TYPES:
        d_left = settle_effects.operand_decimal(left_val)
        d_right = settle_effects.operand_decimal(right_val)
        if d_left is None or d_right is None:
            return False
        return _ordered_compare(d_left, operator, d_right)
    if left_type is FieldType.DATE:
        if not isinstance(left_val, str) or not isinstance(right_val, str):
            return False
        try:
            return _ordered_compare(
                date.fromisoformat(left_val), operator, date.fromisoformat(right_val)
            )
        except ValueError:
            return False
    if left_type is FieldType.DATETIME:
        if not isinstance(left_val, str) or not isinstance(right_val, str):
            return False
        p_left = parse_datetime(left_val)
        p_right = parse_datetime(right_val)
        if p_left is None or p_right is None:
            return False
        return _ordered_compare(p_left, operator, p_right)
    if left_type is FieldType.BOOLEAN:
        if not isinstance(left_val, bool) or not isinstance(right_val, bool):
            return False
        if operator not in {"=", "!="}:
            return False
        return _ordered_compare(left_val, operator, right_val)
    return _ordered_compare(left_val, operator, right_val)


def evaluate_guards_for_record(
    guards: Sequence[ModuleGuard],
    record_id: UUID,
    data: Mapping[str, Any],
    calculated: Mapping[str, Any],
    fields_by_id: Mapping[UUID, Field],
) -> tuple[list[GuardError], list[GuardWarning]]:
    """Evaluate active enabled non-repaired guards for one record (pure, spec section 5)."""

    errors: list[GuardError] = []
    warnings: list[GuardWarning] = []
    for guard in guards:
        if guard.is_deleted or not guard.enabled or guard.repair is not None:
            continue
        conditions = guard.conditions or []
        if not conditions:
            continue
        outcomes = [
            _compare_condition(cond, data, calculated, fields_by_id) for cond in conditions
        ]
        matched = all(outcomes) if guard.match == "all" else any(outcomes)
        if not matched:
            continue
        if guard.kind == "required_when":
            req_id = guard.required_field_id
            if req_id is None:
                continue
            req_field = fields_by_id.get(req_id)
            if req_field is None or req_field.is_deleted:
                continue
            if not _is_empty_value(data.get(str(req_id))):
                continue
        if guard.severity == "refuse":
            errors.append(GuardError(guard.id, record_id, guard.message))
        else:
            warnings.append(GuardWarning(guard.id, record_id, guard.message))
    return errors, warnings


def _active_module_guards(
    db: Session,
    org_id: UUID,
    module_ids: Iterable[UUID],
    *,
    severity: str | None = None,
) -> dict[UUID, list[ModuleGuard]]:
    unique_ids = sorted(set(module_ids))
    if not unique_ids:
        return {}
    stmt = (
        select(ModuleGuard)
        .where(
            ModuleGuard.org_id == org_id,
            ModuleGuard.module_id.in_(unique_ids),
            ModuleGuard.is_deleted.is_(False),
            ModuleGuard.enabled.is_(True),
            ModuleGuard.repair.is_(None),
            ModuleGuard.kind != "status_path",
        )
        .order_by(ModuleGuard.position, ModuleGuard.id)
    )
    if severity is not None:
        stmt = stmt.where(ModuleGuard.severity == severity)
    by_module: dict[UUID, list[ModuleGuard]] = {}
    for guard in db.scalars(stmt).all():
        by_module.setdefault(guard.module_id, []).append(guard)
    return by_module


def _fields_index_for_modules(
    db: Session,
    module_ids: Iterable[UUID],
    loaded_fields: Sequence[Field] = (),
) -> dict[UUID, dict[UUID, Field]]:
    by_mod: dict[UUID, dict[UUID, Field]] = {}
    for item in loaded_fields:
        if not item.is_deleted:
            by_mod.setdefault(item.module_id, {})[item.id] = item
    missing = [mid for mid in sorted(set(module_ids)) if mid not in by_mod]
    if missing:
        for mid, flist in rollups.module_fields_map(db, missing).items():
            by_mod[mid] = {item.id: item for item in flist}
    return by_mod


def evaluate_settled_guards(
    db: Session,
    org_id: UUID,
    targets: Sequence[tuple[UUID, UUID, Mapping[str, Any], Mapping[str, Any]]],
    *,
    loaded_fields: Sequence[Field] = (),
) -> list[GuardWarning]:
    """Step 7 of ``settle_records``: evaluate guards on changed records and dependents.

    ``targets`` is ``[(record_id, module_id, data, calculated), ...]``.
    """

    if not targets or not has_org_guards(db, org_id):
        return []
    if not rollups.has_feature(db, Feature.AUTOMATIONS):
        return []
    guards_by_mod = _active_module_guards(db, org_id, [mid for _, mid, _, _ in targets])
    if not guards_by_mod:
        return []
    fields_by_mod = _fields_index_for_modules(db, guards_by_mod.keys(), loaded_fields)
    all_errors: list[GuardError] = []
    all_warnings: list[GuardWarning] = []
    for record_id, module_id, data, calculated in targets:
        mod_guards = guards_by_mod.get(module_id)
        if not mod_guards:
            continue
        errors, warnings = evaluate_guards_for_record(
            mod_guards, record_id, data, calculated, fields_by_mod.get(module_id, {})
        )
        all_errors.extend(errors)
        all_warnings.extend(warnings)
    if all_errors:
        raise GuardRefused(all_errors, all_warnings)
    return all_warnings


def record_warnings_for_rows(
    db: Session,
    org_id: UUID,
    rows: Sequence[tuple[UUID, UUID, Mapping[str, Any], Mapping[str, Any]]],
    *,
    loaded_fields: Sequence[Field] = (),
) -> dict[UUID, list[dict[str, Any]]]:
    """Re-evaluate active ``warn`` guards on record reads (AC-10, spec 5)."""

    if not rows or not has_org_guards(db, org_id):
        return {}
    if not rollups.has_feature(db, Feature.AUTOMATIONS):
        return {}
    guards_by_mod = _active_module_guards(
        db, org_id, [mid for _, mid, _, _ in rows], severity="warn"
    )
    if not guards_by_mod:
        return {}
    fields_by_mod = _fields_index_for_modules(db, guards_by_mod.keys(), loaded_fields)
    result: dict[UUID, list[dict[str, Any]]] = {}
    for record_id, module_id, data, calculated in rows:
        mod_guards = guards_by_mod.get(module_id)
        if not mod_guards:
            continue
        _errs, warnings = evaluate_guards_for_record(
            mod_guards, record_id, data, calculated, fields_by_mod.get(module_id, {})
        )
        if warnings:
            result[record_id] = [
                {"guard_id": w.guard_id, "record_id": w.record_id, "message": w.message}
                for w in warnings
            ]
    return result


def warnings_to_dicts(warnings: Sequence[GuardWarning]) -> list[dict[str, Any]]:
    return [
        {"guard_id": w.guard_id, "record_id": w.record_id, "message": w.message}
        for w in warnings
    ]


def settle_or_409(db: Session, changes: Sequence[Any], loaded_fields: Sequence[Field]) -> Any:
    """Run ``settle_records`` and translate ``GuardRefused`` after rolling back."""

    from app.systems.sandbox.calculated.settle import record_cause, settle_records

    try:
        return settle_records(db, changes, cause=record_cause(), loaded_fields=loaded_fields)
    except GuardRefused as error:
        db.rollback()
        raise guard_refused_http_error(error) from None


def evaluate_settle_step(
    db: Session,
    org_id: UUID,
    changes: Sequence[Any],
    computed_by_record: Mapping[UUID, Mapping[str, Any]],
    changed_dependents: Sequence[tuple[Any, list[str], dict[str, Any], dict[str, Any]]],
    loaded_fields: Sequence[Field],
) -> list[dict[str, Any]]:
    """Evaluate step 7 guards for ``settle_records`` and serialize warnings."""

    from app.systems.sandbox.guards.status_paths import evaluate_status_paths

    status_errors = evaluate_status_paths(db, org_id, changes, loaded_fields)
    targets: list[tuple[UUID, UUID, Mapping[str, Any], Mapping[str, Any]]] = [
        (c.record.id, c.record.module_id, c.record.data, computed_by_record.get(c.record.id, {}))
        for c in changes
        if not c.record.is_deleted
    ]
    targets.extend(
        (rec.id, rec.module_id, rec.data, new_vals)
        for rec, _changed_ids, new_vals, _old_vals in changed_dependents
    )
    if status_errors:
        try:
            warnings = evaluate_settled_guards(db, org_id, targets, loaded_fields=loaded_fields)
        except GuardRefused as error:
            raise GuardRefused(
                [*status_errors, *error.errors], error.warnings, truncated=error.truncated
            ) from None
        raise GuardRefused(status_errors, warnings)
    warnings = evaluate_settled_guards(db, org_id, targets, loaded_fields=loaded_fields)
    return warnings_to_dicts(warnings)


def guard_refusal_message(db: Session, error: GuardRefused) -> str:
    """Format ``Refused by guard <name>`` (joined with ``, ``) for automation runs."""

    ordered_ids = list(dict.fromkeys(item.guard_id for item in error.errors))
    if not ordered_ids:
        return "Refused by guard"
    names_by_id = dict(
        db.execute(
            select(ModuleGuard.id, ModuleGuard.name).where(ModuleGuard.id.in_(ordered_ids))
        ).all()
    )
    names = [names_by_id[gid] for gid in ordered_ids if gid in names_by_id]
    if not names:
        return "Refused by guard"
    return f"Refused by guard {', '.join(names)}"[:500]
