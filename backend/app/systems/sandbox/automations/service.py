"""Query helpers and response builders for module automations (spec section 6)."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from datetime import datetime
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.systems.access.policy.checks import can_read_module
from app.systems.access.users.models import User
from app.systems.comms.messages.admission import authorize_send as authorize_send
from app.systems.comms.messages.schemas import SendRequest
from app.systems.openview.automations import service as calc_service
from app.systems.sandbox.automations import approvals
from app.systems.sandbox.automations.models import Automation, AutomationPost, AutomationRun
from app.systems.sandbox.automations.schemas import (
    AutomationActionInput,
    AutomationApprovalState,
    AutomationConditionInput,
    AutomationCreateRequest,
    AutomationLastRunInfo,
    AutomationRepairInfo,
    AutomationResponse,
    AutomationRunPostInfo,
    AutomationRunResponse,
    AutomationUpdateRequest,
)
from app.systems.sandbox.automations.targets import (
    build_targets_response as build_targets_response,
)
from app.systems.sandbox.automations.validate_time import merge_when_update
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.display import record_title
from app.systems.sandbox.records.models import Record

CACHE = calc_service.CACHE
POSITION_STAGE = 10_000_000


def active_automations(db: Session, module_id: UUID) -> list[Automation]:
    return list(
        db.scalars(
            select(Automation)
            .where(Automation.module_id == module_id, Automation.is_deleted.is_(False))
            .order_by(Automation.position, Automation.id)
        ).all()
    )


def automation_name_in_use(
    automations: Sequence[Automation], name: str, *, excluding: UUID | None = None
) -> bool:
    return any(item.name == name and item.id != excluding for item in automations)


def close_and_compact_automation(
    db: Session, target: Automation, automations: Sequence[Automation]
) -> None:
    target.is_deleted = True
    target.deleted_at = utc_now()
    later = [
        item for item in automations if item.id != target.id and item.position > target.position
    ]
    for item in later:
        item.position += POSITION_STAGE
    db.flush()
    for item in later:
        item.position -= POSITION_STAGE + 1


def require_current_automation_revision(automation: Automation, if_match: str | None) -> None:
    if if_match is None:
        raise HTTPException(428, detail="If-Match required", headers=CACHE)
    token = if_match.strip().removeprefix("W/").strip('"')
    try:
        revision = datetime.fromisoformat(token)
    except ValueError:
        revision = None
    if revision is None or revision.tzinfo is None or revision != automation.updated_at:
        raise HTTPException(412, detail="Automation changed", headers=CACHE)


def _post_actions(actions: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    return [dict(item) for item in actions if item.get("kind") == "post"]


def _verify_can_post_in_channels(
    db: Session,
    actor: User,
    actions: Sequence[Mapping[str, Any]],
    authorize_send_fn: Callable[..., Any],
) -> None:
    for item in _post_actions(actions):
        try:
            conv_id = UUID(str(item["conversation_id"]))
            authorize_send_fn(
                db,
                actor,
                conv_id,
                SendRequest(client_key=uuid7(), body="Automation post check"),
            )
        except (ValueError, HTTPException) as error:
            raise calc_service.conflict(
                "poster_cannot_post",
                "You cannot post in one of the selected channels",
            ) from error


def _require_current_approvals(
    db: Session,
    rule: Automation,
    module: Module,
    actions: Sequence[Mapping[str, Any]],
) -> None:
    """A5: enabling needs a current approval from every foreign target department."""

    missing = approvals.missing_departments(db, rule, module, actions)
    if not missing:
        return
    names = [name or "another department" for _department_id, name, _value in missing]
    raise calc_service.conflict(
        "approval_required",
        f"Waiting for {', '.join(names)} approval",
        departments=[
            {"id": str(department_id), "name": name}
            for department_id, name, _value in missing
        ],
    )


def apply_automation_update(
    db: Session,
    *,
    module: Module,
    actor: User,
    rule: Automation,
    payload: AutomationUpdateRequest,
    rules: Sequence[Automation],
    validate_fn: Callable[..., dict[str, Any]],
    authorize_send_fn: Callable[..., Any] = authorize_send,
) -> None:
    """Validate and apply a PATCH update onto a locked Automation row (D12, D13, spec 6)."""

    next_name = payload.name if payload.name is not None else rule.name
    if payload.name is not None and automation_name_in_use(rules, next_name, excluding=rule.id):
        raise calc_service.conflict(
            "name_conflict", f"An automation named {next_name} already exists"
        )

    definition_fields = {
        "when_kind",
        "when_field_id",
        "when_condition",
        "when_offset_days",
        "schedule",
        "match",
        "conditions",
        "actions",
    }
    definition_changed = bool(payload.model_fields_set & definition_fields)
    next_enabled = payload.enabled if payload.enabled is not None else rule.enabled

    if rule.repair is not None and next_enabled and not definition_changed:
        raise calc_service.conflict(
            "automation_needs_repair",
            "Repair this automation before enabling it",
        )

    when_inputs = merge_when_update(payload, rule)
    next_match = payload.match if payload.match is not None else rule.match
    next_conditions: list[AutomationConditionInput | dict[str, Any]] = (
        list(payload.conditions) if payload.conditions is not None else list(rule.conditions)
    )
    next_actions: list[AutomationActionInput | dict[str, Any]] = (
        list(payload.actions) if payload.actions is not None else list(rule.actions)
    )

    candidate = AutomationCreateRequest.model_validate({
        "name": next_name,
        **when_inputs,
        "match": next_match,
        "conditions": next_conditions,
        "actions": next_actions,
    })
    validated = validate_fn(db=db, module=module, actor=actor, payload=candidate)
    new_actions = validated["actions"]
    posts_changed = _post_actions(new_actions) != _post_actions(rule.actions)

    cross_before = approvals.cross_department_fingerprints(db, module, rule.actions)
    cross_after = approvals.cross_department_fingerprints(db, module, new_actions)
    cross_changed = cross_before != cross_after
    if cross_changed:
        # A4: any change to the cross-department part clears every approval and switches off.
        approvals.delete_approvals(db, rule.id)
        next_enabled = False
        rule.enabled_by = None
    elif payload.enabled is True:
        # A5: switching on needs a current approval from every foreign target department.
        _require_current_approvals(db, rule, module, new_actions)

    if next_enabled and (not rule.enabled or (posts_changed and rule.enabled_by != actor.id)):
        _verify_can_post_in_channels(db, actor, new_actions, authorize_send_fn)
        rule.enabled_by = actor.id
    elif next_enabled and posts_changed:
        _verify_can_post_in_channels(db, actor, new_actions, authorize_send_fn)

    rule.name = next_name
    rule.when_kind = validated["when_kind"]
    rule.when_field_id = validated["when_field_id"]
    rule.when_condition = validated["when_condition"]
    rule.when_offset_days = validated.get("when_offset_days")
    rule.schedule = validated.get("schedule")
    rule.match = next_match
    rule.conditions = validated["conditions"]
    rule.actions = new_actions
    rule.repair = None
    rule.enabled = next_enabled
    if payload.position is not None:
        rule.position = payload.position


def last_runs_map(db: Session, automation_ids: Sequence[UUID]) -> dict[UUID, AutomationLastRunInfo]:
    if not automation_ids:
        return {}
    order = (AutomationRun.created_at.desc(), AutomationRun.id.desc())
    rn = func.row_number().over(partition_by=AutomationRun.automation_id, order_by=order)
    ranked = (
        select(AutomationRun.id.label("run_id"), rn.label("rn"))
        .where(AutomationRun.automation_id.in_(sorted(set(automation_ids))))
        .subquery()
    )
    stmt = (
        select(AutomationRun)
        .join(ranked, AutomationRun.id == ranked.c.run_id)
        .where(ranked.c.rn == 1)
    )
    rows = db.scalars(stmt).all()
    return {
        row.automation_id: AutomationLastRunInfo.model_validate(
            {"state": row.state, "created_at": row.created_at}
        )
        for row in rows
    }


def module_names_map(db: Session, module_ids: Sequence[UUID]) -> dict[UUID, str]:
    if not module_ids:
        return {}
    stmt = select(Module.id, Module.module_name).where(Module.id.in_(sorted(set(module_ids))))
    return dict(db.execute(stmt).all())


def automation_response(
    rule: Automation,
    *,
    module_name: str,
    last_run: AutomationLastRunInfo | None = None,
    approval_states: Sequence[AutomationApprovalState] = (),
    actions: Sequence[dict[str, Any]] | None = None,
) -> AutomationResponse:
    repair = (
        AutomationRepairInfo.model_validate(rule.repair)
        if isinstance(rule.repair, dict)
        else None
    )
    return AutomationResponse.model_validate(
        {
            "id": rule.id,
            "module_id": rule.module_id,
            "module_name": module_name,
            "name": rule.name,
            "enabled": rule.enabled,
            "enabled_by": rule.enabled_by,
            "when_kind": rule.when_kind,
            "when_field_id": rule.when_field_id,
            "when_condition": rule.when_condition,
            "when_offset_days": rule.when_offset_days,
            "schedule": rule.schedule,
            "match": rule.match,
            "conditions": list(rule.conditions),
            "actions": list(actions if actions is not None else rule.actions),
            "repair": repair,
            "position": rule.position,
            "approvals": list(approval_states),
            "last_run": last_run,
            "created_at": rule.created_at,
            "updated_at": rule.updated_at,
            "performed_by": rule.performed_by,
        }
    )


def build_automation_responses(
    db: Session,
    rules: Sequence[Automation],
    *,
    module_names: Mapping[UUID, str] | None = None,
    last_runs: Mapping[UUID, AutomationLastRunInfo] | None = None,
) -> list[AutomationResponse]:
    if not rules:
        return []
    names = (
        dict(module_names)
        if module_names is not None
        else module_names_map(db, [rule.module_id for rule in rules])
    )
    runs = (
        dict(last_runs)
        if last_runs is not None
        else last_runs_map(db, [rule.id for rule in rules])
    )
    states = approvals.approval_states(db, rules)
    marked = approvals.mark_cross_department_actions(db, rules)
    return [
        automation_response(
            rule,
            module_name=names.get(rule.module_id, ""),
            last_run=runs.get(rule.id),
            approval_states=states.get(rule.id, ()),
            actions=marked.get(rule.id),
        )
        for rule in rules
    ]


def build_run_responses(
    db: Session,
    module: Module,
    actor: User,
    runs: Sequence[AutomationRun],
) -> list[AutomationRunResponse]:
    if not runs:
        return []
    run_ids = [run.id for run in runs]
    posts_by_run: dict[UUID, list[AutomationRunPostInfo]] = {}
    for post in db.scalars(
        select(AutomationPost)
        .where(AutomationPost.run_id.in_(run_ids))
        .order_by(AutomationPost.run_id, AutomationPost.action_index, AutomationPost.id)
    ).all():
        posts_by_run.setdefault(post.run_id, []).append(
            AutomationRunPostInfo.model_validate({"state": post.state, "failure": post.failure})
        )

    titles: dict[UUID, str] = {}
    if can_read_module(db, actor, module.id):
        # A scheduled run has no record.
        record_ids = sorted({run.record_id for run in runs if run.record_id is not None})
        records = db.scalars(
            select(Record).where(
                Record.id.in_(record_ids),
                Record.module_id == module.id,
                Record.is_deleted.is_(False),
            )
        ).all()
        for record in records:
            titles[record.id] = record_title(db, record, module)

    return [
        AutomationRunResponse.model_validate(
            {
                "id": run.id,
                "created_at": run.created_at,
                "record_id": run.record_id,
                "record_title": titles.get(run.record_id) if run.record_id else None,
                "state": run.state,
                "message": run.message,
                "summary": list(run.summary),
                "posts": posts_by_run.get(run.id, []),
            }
        )
        for run in runs
    ]
