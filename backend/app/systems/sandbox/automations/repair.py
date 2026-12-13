"""Needs repair dependency extraction and lifecycle/publish hooks for rules (spec 3.5, D16)."""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import ColumnElement, select
from sqlalchemy.orm import Session

from app.common.expressions.grammar import (
    Binary,
    Call,
    ExpressionError,
    Negate,
    Node,
    PathRef,
    parse_stored,
    references,
)
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.automations.templates import template_referenced_ids
from app.systems.sandbox.modules.models import Module

RepairReason = Literal["field_closed", "field_retyped", "module_closed", "link_closed"]


@dataclass(frozen=True, slots=True)
class RuleDependencies:
    """Every structure and target reference extracted from a stored Automation rule."""

    field_ids: tuple[UUID, ...]
    module_ids: tuple[UUID, ...]
    conversation_ids: tuple[UUID, ...]
    stage_ids: tuple[UUID, ...]
    group_ids: tuple[UUID, ...]


@dataclass(frozen=True, slots=True)
class AutomationImpact:
    """One live automation rule a close or retype switches to Needs repair."""

    id: UUID
    name: str
    reason: RepairReason
    field_id: UUID


def _parse_uuid(raw: Any) -> UUID | None:
    if isinstance(raw, UUID):
        return raw
    if not isinstance(raw, str):
        return None
    try:
        return UUID(raw)
    except ValueError:
        return None


def _dedupe(items: Iterable[UUID]) -> tuple[UUID, ...]:
    return tuple(dict.fromkeys(items))


def _path_refs(node: Node) -> list[PathRef]:
    found: list[PathRef] = []
    if isinstance(node, PathRef):
        found.append(node)
    elif isinstance(node, Negate):
        found.extend(_path_refs(node.operand))
    elif isinstance(node, Binary):
        found.extend(_path_refs(node.left))
        found.extend(_path_refs(node.right))
    elif isinstance(node, Call):
        for argument in node.arguments:
            found.extend(_path_refs(argument))
    return found


def _extract_expr_field_ids(raw: Any, out: list[UUID]) -> None:
    if not isinstance(raw, str):
        return
    try:
        node = parse_stored(raw).node
    except ExpressionError:
        return
    for key in references(node):
        if not key.startswith("f:"):
            continue
        parsed = _parse_uuid(key[2:])
        if parsed is not None:
            out.append(parsed)
    for path in _path_refs(node):
        for part in (path.link, path.field):
            parsed = _parse_uuid(part)
            if parsed is not None:
                out.append(parsed)


def _extract_value_spec(spec: Any, out: list[UUID]) -> None:
    if not isinstance(spec, dict):
        return
    copy_id = _parse_uuid(spec.get("copy"))
    if copy_id is not None:
        out.append(copy_id)
    _extract_expr_field_ids(spec.get("expression"), out)


def _extract_template_ids(raw: Any, out: list[UUID]) -> None:
    if not isinstance(raw, str):
        return
    field_ids, link_ids = template_referenced_ids(raw)
    out.extend(link_ids)
    out.extend(field_ids)


def _extract_condition_ids(
    cond: Any, out_fields: list[UUID], out_groups: list[UUID] | None = None
) -> None:
    if not isinstance(cond, dict):
        return
    field_id = _parse_uuid(cond.get("field_id"))
    if field_id is not None:
        out_fields.append(field_id)
    if out_groups is not None:
        group_id = _parse_uuid(cond.get("group_id"))
        if group_id is not None:
            out_groups.append(group_id)
    _extract_expr_field_ids(cond.get("left"), out_fields)
    _extract_expr_field_ids(cond.get("right"), out_fields)


def extract_rule_dependencies(rule: Automation) -> RuleDependencies:
    """Compute referenced fields, links, target modules, channels, stages, and groups (pure)."""

    field_ids: list[UUID] = []
    module_ids: list[UUID] = []
    conversation_ids: list[UUID] = []
    stage_ids: list[UUID] = []
    group_ids: list[UUID] = []

    if rule.when_field_id is not None:
        field_ids.append(rule.when_field_id)
    if rule.when_condition is not None:
        _extract_condition_ids(rule.when_condition, field_ids)
    for cond in rule.conditions or ():
        _extract_condition_ids(cond, field_ids, group_ids)

    for action in rule.actions or ():
        if not isinstance(action, dict):
            continue
        kind = action.get("kind")
        if kind == "set_field":
            target_id = _parse_uuid(action.get("field_id"))
            if target_id is not None:
                field_ids.append(target_id)
            _extract_value_spec(action.get("value"), field_ids)
        elif kind == "create_record":
            target_mod = _parse_uuid(action.get("module_id"))
            if target_mod is not None:
                module_ids.append(target_mod)
            link_id = _parse_uuid(action.get("link_field_id"))
            if link_id is not None:
                field_ids.append(link_id)
            for entry in action.get("values") or ():
                if not isinstance(entry, dict):
                    continue
                val_field_id = _parse_uuid(entry.get("field_id"))
                if val_field_id is not None:
                    field_ids.append(val_field_id)
                _extract_value_spec(entry.get("value"), field_ids)
        elif kind == "notify":
            for raw_group in action.get("group_ids") or ():
                gid = _parse_uuid(raw_group)
                if gid is not None:
                    group_ids.append(gid)
            for raw_uf in action.get("user_field_ids") or ():
                uf_id = _parse_uuid(raw_uf)
                if uf_id is not None:
                    field_ids.append(uf_id)
            _extract_template_ids(action.get("message"), field_ids)
        elif kind == "post":
            conv_id = _parse_uuid(action.get("conversation_id"))
            if conv_id is not None:
                conversation_ids.append(conv_id)
            _extract_template_ids(action.get("message"), field_ids)
        elif kind == "board_card":
            stage_id = _parse_uuid(action.get("stage_id"))
            if stage_id is not None:
                stage_ids.append(stage_id)
            _extract_template_ids(action.get("title"), field_ids)
            _extract_template_ids(action.get("description"), field_ids)

    return RuleDependencies(
        field_ids=_dedupe(field_ids),
        module_ids=_dedupe(module_ids),
        conversation_ids=_dedupe(conversation_ids),
        stage_ids=_dedupe(stage_ids),
        group_ids=_dedupe(group_ids),
    )


def _create_record_link_id(rule: Automation, target_module_id: UUID) -> UUID | None:
    for action in rule.actions or ():
        if not isinstance(action, dict) or action.get("kind") != "create_record":
            continue
        if _parse_uuid(action.get("module_id")) == target_module_id:
            link_id = _parse_uuid(action.get("link_field_id"))
            if link_id is not None:
                return link_id
    return None


def automation_impacts(
    db: Session,
    org_filter: UUID | ColumnElement[UUID],
    *,
    closing_modules: set[UUID],
    broken: set[UUID],
    repaired: set[UUID],
    direct_reason: Callable[[UUID], RepairReason],
    calc_reason: Callable[[UUID], RepairReason],
) -> list[AutomationImpact]:
    """Return live automation rules in open modules broken by the given closes/retypes."""

    rules = list(db.scalars(select(Automation).where(Automation.org_id == org_filter)).all())
    impacts: list[AutomationImpact] = []
    for rule in rules:
        if rule.is_deleted or rule.module_id in closing_modules:
            continue
        deps = extract_rule_dependencies(rule)
        operand = next((ref for ref in deps.field_ids if ref in broken or ref in repaired), None)
        if operand is not None:
            reason = direct_reason(operand) if operand in broken else calc_reason(operand)
            impacts.append(
                AutomationImpact(id=rule.id, name=rule.name, reason=reason, field_id=operand)
            )
            continue
        closing_mod = next((mid for mid in deps.module_ids if mid in closing_modules), None)
        if closing_mod is not None:
            impacts.append(
                AutomationImpact(
                    id=rule.id,
                    name=rule.name,
                    reason="module_closed",
                    field_id=_create_record_link_id(rule, closing_mod) or closing_mod,
                )
            )
    return impacts


def clear_automation_repairs(
    db: Session,
    org_filter: UUID | ColumnElement[UUID],
    live_field_ids: set[UUID],
    repaired_calc_ids: set[UUID],
) -> list[Automation]:
    """Clear repair on live rules whose references are live again; rules stay off (Q12)."""

    rules = list(db.scalars(select(Automation).where(Automation.org_id == org_filter)).all())
    repaired_rules = [
        rule for rule in rules if not rule.is_deleted and isinstance(rule.repair, dict)
    ]
    if not repaired_rules:
        return []
    deps_by_id = {rule.id: extract_rule_dependencies(rule) for rule in repaired_rules}
    live_module_ids: set[UUID] | None = None
    if any(deps.module_ids for deps in deps_by_id.values()):
        modules = list(db.scalars(select(Module).where(Module.org_id == org_filter)).all())
        if modules:
            live_module_ids = {mod.id for mod in modules if not mod.is_deleted}
    cleared: list[Automation] = []
    for rule in repaired_rules:
        deps = deps_by_id[rule.id]
        if any(ref not in live_field_ids or ref in repaired_calc_ids for ref in deps.field_ids):
            continue
        if live_module_ids is not None and (
            rule.module_id not in live_module_ids
            or any(mid not in live_module_ids for mid in deps.module_ids)
        ):
            continue
        rule.repair = None
        cleared.append(rule)
    return cleared
