"""Cross-department approval fingerprints, states, and lifecycle (spec A2 to A9)."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.access.users.display_names import user_display_name
from app.systems.access.users.models import User
from app.systems.sandbox.automations.models import Automation, AutomationApproval
from app.systems.sandbox.automations.schemas import (
    AutomationApprovalActionInfo,
    AutomationApprovalItem,
    AutomationApprovalState,
    AutomationApprovalValueInfo,
)
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field
from app.systems.sandbox.modules.models import Module

WAITING = "waiting"
APPROVED = "approved"


def fingerprint(actions: Sequence[Mapping[str, Any]]) -> str:
    """SHA-256 of the canonical JSON of one department's create-record actions (A3)."""

    canonical = json.dumps(
        [dict(action) for action in actions],
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _module_ids(actions: Sequence[Any]) -> set[UUID]:
    ids: set[UUID] = set()
    for action in actions:
        if not isinstance(action, Mapping) or action.get("kind") != "create_record":
            continue
        try:
            ids.add(UUID(str(action.get("module_id"))))
        except (TypeError, ValueError):
            continue
    return ids


def target_modules(db: Session, org_id: UUID, actions: Sequence[Any]) -> dict[UUID, Module]:
    ids = _module_ids(actions)
    if not ids:
        return {}
    return {
        module.id: module
        for module in db.scalars(
            select(Module).where(Module.org_id == org_id, Module.id.in_(sorted(ids)))
        ).all()
    }


def cross_actions_by_department(
    db: Session,
    source_module: Module,
    actions: Sequence[Any],
    *,
    modules: Mapping[UUID, Module] | None = None,
) -> dict[UUID, list[dict[str, Any]]]:
    """Group create-record actions by the target module's current foreign department (A3)."""

    by_id = (
        dict(modules)
        if modules is not None
        else target_modules(db, source_module.org_id, actions)
    )
    grouped: dict[UUID, list[dict[str, Any]]] = {}
    for action in actions:
        if not isinstance(action, Mapping) or action.get("kind") != "create_record":
            continue
        try:
            module_id = UUID(str(action.get("module_id")))
        except (TypeError, ValueError):
            continue
        module = by_id.get(module_id)
        if module is None or module.department_id == source_module.department_id:
            continue
        grouped.setdefault(module.department_id, []).append(dict(action))
    return grouped


def mark_cross_department_actions(
    db: Session, rules: Sequence[Automation]
) -> dict[UUID, list[dict[str, Any]]]:
    """Response-only marker so the editor shows which create actions need approval."""

    if not rules:
        return {}
    modules = _source_modules(db, rules)
    targets = target_modules(
        db, rules[0].org_id, [action for rule in rules for action in rule.actions]
    )
    marked: dict[UUID, list[dict[str, Any]]] = {}
    for rule in rules:
        source = modules.get(rule.module_id)
        actions: list[dict[str, Any]] = []
        for action in rule.actions:
            copy = dict(action)
            if source is not None and isinstance(action, Mapping):
                try:
                    module_id = UUID(str(action.get("module_id")))
                except (TypeError, ValueError):
                    module_id = None
                target = targets.get(module_id) if module_id is not None else None
                if (
                    action.get("kind") == "create_record"
                    and target is not None
                    and target.department_id != source.department_id
                ):
                    copy["cross_department"] = True
            actions.append(copy)
        marked[rule.id] = actions
    return marked


def cross_department_fingerprints(
    db: Session,
    source_module: Module,
    actions: Sequence[Any],
    *,
    modules: Mapping[UUID, Module] | None = None,
) -> dict[UUID, str]:
    return {
        department_id: fingerprint(items)
        for department_id, items in cross_actions_by_department(
            db, source_module, actions, modules=modules
        ).items()
    }


def department_names(db: Session, org_id: UUID, department_ids: Sequence[UUID]) -> dict[UUID, str]:
    ids = sorted(set(department_ids))
    if not ids:
        return {}
    return dict(
        db.execute(
            select(Department.id, Department.department_name).where(
                Department.org_id == org_id, Department.id.in_(ids)
            )
        ).all()
    )


def approval_rows(
    db: Session, automation_ids: Sequence[UUID]
) -> dict[tuple[UUID, UUID], AutomationApproval]:
    ids = sorted(set(automation_ids))
    if not ids:
        return {}
    return {
        (row.automation_id, row.department_id): row
        for row in db.scalars(
            select(AutomationApproval).where(AutomationApproval.automation_id.in_(ids))
        ).all()
    }


def _source_modules(db: Session, rules: Sequence[Automation]) -> dict[UUID, Module]:
    ids = sorted({rule.module_id for rule in rules})
    if not ids:
        return {}
    return {
        module.id: module
        for module in db.scalars(select(Module).where(Module.id.in_(ids))).all()
    }


def approval_states(
    db: Session, rules: Sequence[Automation]
) -> dict[UUID, list[AutomationApprovalState]]:
    """Current waiting or approved state per foreign target department (AutomationResponse)."""

    if not rules:
        return {}
    modules = _source_modules(db, rules)
    approvals = approval_rows(db, [rule.id for rule in rules])
    pending: dict[UUID, list[tuple[UUID, str]]] = {}
    all_departments: set[UUID] = set()
    for rule in rules:
        module = modules.get(rule.module_id)
        pending[rule.id] = []
        if module is None:
            continue
        fingerprints = cross_department_fingerprints(db, module, rule.actions)
        for department_id, value in fingerprints.items():
            all_departments.add(department_id)
            row = approvals.get((rule.id, department_id))
            state = APPROVED if row is not None and row.fingerprint == value else WAITING
            pending[rule.id].append((department_id, state))
    names = department_names(db, rules[0].org_id, sorted(all_departments))
    states: dict[UUID, list[AutomationApprovalState]] = {}
    for rule_id, entries in pending.items():
        states[rule_id] = sorted(
            (
                AutomationApprovalState(
                    department_id=department_id,
                    department_name=names.get(department_id, ""),
                    state=state,
                )
                for department_id, state in entries
            ),
            key=lambda item: (item.department_name, item.department_id),
        )
    return states


def missing_departments(
    db: Session,
    automation: Automation,
    source_module: Module,
    actions: Sequence[Any],
) -> list[tuple[UUID, str, str]]:
    """Departments without a current approval, with the fingerprint to approve."""

    fingerprints = cross_department_fingerprints(db, source_module, actions)
    if not fingerprints:
        return []
    rows = {
        row.department_id: row
        for row in db.scalars(
            select(AutomationApproval).where(
                AutomationApproval.automation_id == automation.id,
                AutomationApproval.department_id.in_(sorted(fingerprints)),
            )
        ).all()
    }
    missing = [
        department_id
        for department_id, value in fingerprints.items()
        if department_id not in rows or rows[department_id].fingerprint != value
    ]
    names = department_names(db, source_module.org_id, missing)
    return sorted(
        ((department_id, names.get(department_id, ""), fingerprints[department_id])
         for department_id in missing),
        key=lambda item: (item[1], item[0]),
    )


def approved_for_department(
    db: Session,
    automation_id: UUID,
    source_module: Module,
    department_id: UUID,
    actions: Sequence[Any],
) -> bool:
    """True when the stored approval covers the action's current fingerprint and department."""

    value = cross_department_fingerprints(db, source_module, actions).get(department_id)
    if value is None:
        return False
    row = db.scalar(
        select(AutomationApproval).where(
            AutomationApproval.automation_id == automation_id,
            AutomationApproval.department_id == department_id,
        )
    )
    return row is not None and row.fingerprint == value


def delete_approvals(db: Session, automation_id: UUID) -> None:
    for row in db.scalars(
        select(AutomationApproval).where(AutomationApproval.automation_id == automation_id)
    ).all():
        db.delete(row)


def _field_map(db: Session, org_id: UUID, field_ids: set[UUID]) -> dict[UUID, Field]:
    if not field_ids:
        return {}
    return {
        field.id: field
        for field in db.scalars(
            select(Field).where(Field.org_id == org_id, Field.id.in_(sorted(field_ids)))
        ).all()
    }


def _action_values(
    action: Mapping[str, Any], fields: Mapping[UUID, Field]
) -> list[AutomationApprovalValueInfo]:
    values: list[AutomationApprovalValueInfo] = []
    for entry in action.get("values") or ():
        if not isinstance(entry, Mapping):
            continue
        try:
            field_id = UUID(str(entry.get("field_id")))
        except (TypeError, ValueError):
            continue
        target = fields.get(field_id)
        spec = entry.get("value")
        source_id: UUID | None = None
        if isinstance(spec, Mapping) and "copy" in spec:
            try:
                source_id = UUID(str(spec["copy"]))
            except (TypeError, ValueError):
                source_id = None
        source = fields.get(source_id) if source_id is not None else None
        values.append(
            AutomationApprovalValueInfo(
                field_id=field_id,
                field_name=target.name if target is not None else "",
                value=dict(spec) if isinstance(spec, Mapping) else {},
                source_field_id=source_id,
                source_field_name=source.name if source is not None else None,
            )
        )
    return values


def _action_info(
    index: int,
    action: Mapping[str, Any],
    *,
    modules: Mapping[UUID, Module],
    fields: Mapping[UUID, Field],
) -> AutomationApprovalActionInfo | None:
    try:
        module_id = UUID(str(action.get("module_id")))
    except (TypeError, ValueError):
        return None
    module = modules.get(module_id)
    if module is None:
        return None
    link_id: UUID | None = None
    raw_link = action.get("link_field_id")
    if raw_link is not None:
        try:
            link_id = UUID(str(raw_link))
        except (TypeError, ValueError):
            link_id = None
    link = fields.get(link_id) if link_id is not None else None
    return AutomationApprovalActionInfo(
        index=index,
        module_id=module_id,
        module_name=module.module_name,
        link_field_id=link_id,
        link_field_name=link.name if link is not None else None,
        values=_action_values(action, fields),
    )


def _approver_names(db: Session, user_ids: Sequence[UUID]) -> dict[UUID, str]:
    ids = sorted(set(user_ids))
    if not ids:
        return {}
    return {
        user.id: user_display_name(user.display_name, user.username)
        for user in db.scalars(select(User).where(User.id.in_(ids))).all()
    }


def department_approval_items(
    db: Session, department: Department
) -> list[AutomationApprovalItem]:
    """The A9 view: foreign automations that target ``department`` and their cross actions."""

    rows = db.execute(
        select(Automation, Module)
        .join(Module, Module.id == Automation.module_id)
        .where(
            Automation.org_id == department.org_id,
            Automation.is_deleted.is_(False),
            Module.org_id == department.org_id,
            Module.is_deleted.is_(False),
            Module.department_id != department.id,
        )
        .order_by(Automation.name, Automation.id)
    ).tuples().all()
    if not rows:
        return []
    modules = target_modules(db, department.org_id, [a for rule, _m in rows for a in rule.actions])
    approvals = approval_rows(db, [rule.id for rule, _m in rows])
    grouped = {
        rule.id: cross_actions_by_department(db, module, rule.actions, modules=modules)
        for rule, module in rows
    }
    matching = [
        (rule, module)
        for rule, module in rows
        if department.id in grouped[rule.id]
    ]
    if not matching:
        return []
    field_ids: set[UUID] = set()
    for rule, _module in matching:
        for action in grouped[rule.id][department.id]:
            raw_link = action.get("link_field_id")
            if raw_link is not None:
                try:
                    field_ids.add(UUID(str(raw_link)))
                except (TypeError, ValueError):
                    pass
            for entry in action.get("values") or ():
                if not isinstance(entry, Mapping):
                    continue
                for key in ("field_id",):
                    try:
                        field_ids.add(UUID(str(entry.get(key))))
                    except (TypeError, ValueError):
                        pass
                spec = entry.get("value")
                if isinstance(spec, Mapping) and "copy" in spec:
                    try:
                        field_ids.add(UUID(str(spec["copy"])))
                    except (TypeError, ValueError):
                        pass
    fields = _field_map(db, department.org_id, field_ids)
    names = department_names(
        db, department.org_id, [module.department_id for _r, module in matching]
    )
    approvers = _approver_names(
        db,
        [
            row.approved_by
            for rule, _module in matching
            if (row := approvals.get((rule.id, department.id))) is not None
        ],
    )
    items: list[AutomationApprovalItem] = []
    for rule, module in matching:
        actions = grouped[rule.id][department.id]
        value = fingerprint(actions)
        row = approvals.get((rule.id, department.id))
        is_current = row is not None and row.fingerprint == value
        items.append(
            AutomationApprovalItem(
                automation_id=rule.id,
                automation_name=rule.name,
                source_department_id=module.department_id,
                source_department_name=names.get(module.department_id, ""),
                source_module_name=module.module_name,
                state=APPROVED if is_current else WAITING,
                fingerprint=value,
                actions=[
                    info
                    for index, action in enumerate(actions)
                    if (info := _action_info(index, action, modules=modules, fields=fields))
                    is not None
                ],
                approved_by_name=approvers.get(row.approved_by) if is_current and row else None,
                approved_at=row.approved_at if is_current and row else None,
            )
        )
    return items
