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
from app.systems.access.policy.models import Group
from app.systems.access.policy.readers import module_reader_ids
from app.systems.access.policy.scope import effective_levels, manageable_group_clause
from app.systems.access.users.models import User
from app.systems.boards.kanban_models import BoardStage
from app.systems.boards.models import Board, BoardScope, BoardStatus
from app.systems.comms.conversations.models import CommsConversation
from app.systems.comms.messages.admission import authorize_send as authorize_send
from app.systems.comms.messages.schemas import SendRequest
from app.systems.openview.automations import service as calc_service
from app.systems.sandbox.automations.models import Automation, AutomationPost, AutomationRun
from app.systems.sandbox.automations.schemas import (
    AutomationActionInput,
    AutomationConditionInput,
    AutomationCreateRequest,
    AutomationLastRunInfo,
    AutomationRepairInfo,
    AutomationResponse,
    AutomationRunPostInfo,
    AutomationRunResponse,
    AutomationTargetBoard,
    AutomationTargetField,
    AutomationTargetLink,
    AutomationTargetModule,
    AutomationTargetNamed,
    AutomationTargetsResponse,
    AutomationUpdateRequest,
)
from app.systems.sandbox.fields.models import Field, FieldType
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

    next_when_kind = payload.when_kind if payload.when_kind is not None else rule.when_kind
    if "when_field_id" in payload.model_fields_set:
        next_when_field_id = payload.when_field_id
    elif payload.when_kind == "record-created":
        next_when_field_id = None
    else:
        next_when_field_id = rule.when_field_id

    if "when_condition" in payload.model_fields_set:
        next_when_condition: AutomationConditionInput | dict[str, Any] | None = (
            payload.when_condition
        )
    elif payload.when_kind in {"record-created", "field-changed"}:
        next_when_condition = None
    else:
        next_when_condition = rule.when_condition

    next_match = payload.match if payload.match is not None else rule.match
    next_conditions: list[AutomationConditionInput | dict[str, Any]] = (
        list(payload.conditions) if payload.conditions is not None else list(rule.conditions)
    )
    next_actions: list[AutomationActionInput | dict[str, Any]] = (
        list(payload.actions) if payload.actions is not None else list(rule.actions)
    )

    candidate = AutomationCreateRequest.model_validate({
        "name": next_name,
        "when_kind": next_when_kind,
        "when_field_id": next_when_field_id,
        "when_condition": next_when_condition,
        "match": next_match,
        "conditions": next_conditions,
        "actions": next_actions,
    })
    validated = validate_fn(db=db, module=module, actor=actor, payload=candidate)
    new_actions = validated["actions"]
    posts_changed = _post_actions(new_actions) != _post_actions(rule.actions)

    if next_enabled and (not rule.enabled or (posts_changed and rule.enabled_by != actor.id)):
        _verify_can_post_in_channels(db, actor, new_actions, authorize_send_fn)
        rule.enabled_by = actor.id
    elif next_enabled and posts_changed:
        _verify_can_post_in_channels(db, actor, new_actions, authorize_send_fn)

    rule.name = next_name
    rule.when_kind = validated["when_kind"]
    rule.when_field_id = validated["when_field_id"]
    rule.when_condition = validated["when_condition"]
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
            "match": rule.match,
            "conditions": list(rule.conditions),
            "actions": list(rule.actions),
            "repair": repair,
            "position": rule.position,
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
    return [
        automation_response(
            rule,
            module_name=names.get(rule.module_id, ""),
            last_run=runs.get(rule.id),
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


def build_targets_response(db: Session, module: Module, actor: User) -> AutomationTargetsResponse:
    dept_modules = list(
        db.scalars(
            select(Module)
            .where(
                Module.org_id == module.org_id,
                Module.department_id == module.department_id,
                Module.is_deleted.is_(False),
            )
            .order_by(Module.module_name, Module.id)
        ).all()
    )
    mod_ids = [item.id for item in dept_modules]
    fields_by_mod: dict[UUID, list[AutomationTargetField]] = {}
    links_by_mod: dict[UUID, list[AutomationTargetLink]] = {}
    if mod_ids:
        for field in db.scalars(
            select(Field)
            .where(
                Field.org_id == module.org_id,
                Field.module_id.in_(mod_ids),
                Field.is_deleted.is_(False),
            )
            .order_by(Field.position, Field.id)
        ).all():
            if field.type == FieldType.RELATIONSHIP:
                if field.relationship_target_module_id == module.id:
                    links_by_mod.setdefault(field.module_id, []).append(
                        AutomationTargetLink(
                            id=field.id,
                            name=field.name,
                            multiple_targets=bool(field.relationship_multiple_targets),
                            multiple_sources=bool(field.relationship_multiple_sources),
                        )
                    )
            else:
                raw_opts = field.config.get("options")
                is_sel = field.type == FieldType.SELECT and isinstance(raw_opts, list)
                options = raw_opts if is_sel else None
                fields_by_mod.setdefault(field.module_id, []).append(
                    AutomationTargetField(
                        id=field.id,
                        name=field.name,
                        type=str(field.type),
                        required=field.required,
                        options=options,
                    )
                )

    channels = [
        AutomationTargetNamed(id=conv.id, name=conv.name)
        for conv in db.scalars(
            select(CommsConversation)
            .where(
                CommsConversation.org_id == module.org_id,
                CommsConversation.kind == "channel",
                CommsConversation.scope == "department",
                CommsConversation.department_id == module.department_id,
                CommsConversation.is_deleted.is_(False),
                CommsConversation.deleted_at.is_(None),
                CommsConversation.archived_at.is_(None),
            )
            .order_by(CommsConversation.position, CommsConversation.id)
        ).all()
    ]

    board_row = db.scalar(
        select(Board).where(
            Board.org_id == module.org_id,
            Board.scope == BoardScope.DEPARTMENT.value,
            Board.department_id == module.department_id,
            Board.status == BoardStatus.ACTIVE.value,
            Board.is_deleted.is_(False),
        )
    )
    board: AutomationTargetBoard | None = None
    if board_row is not None:
        stages = [
            AutomationTargetNamed(id=stage.id, name=stage.name)
            for stage in db.scalars(
                select(BoardStage)
                .where(
                    BoardStage.org_id == module.org_id,
                    BoardStage.board_id == board_row.id,
                    BoardStage.is_deleted.is_(False),
                    BoardStage.archived_at.is_(None),
                )
                .order_by(BoardStage.position, BoardStage.id)
            ).all()
        ]
        board = AutomationTargetBoard(id=board_row.id, stages=stages)

    groups = [
        AutomationTargetNamed(id=group.id, name=group.name)
        for group in db.scalars(
            select(Group)
            .where(
                Group.org_id == module.org_id,
                Group.is_deleted.is_(False),
                manageable_group_clause(effective_levels(db, actor)),
            )
            .order_by(Group.name, Group.id)
        ).all()
    ]

    reader_ids = module_reader_ids(db, module.id)
    people: list[AutomationTargetNamed] = []
    if reader_ids:
        people = [
            AutomationTargetNamed(id=user.id, name=user.display_name or user.username)
            for user in db.scalars(
                select(User)
                .where(User.id.in_(sorted(reader_ids)))
                .order_by(User.display_name, User.username, User.id)
            ).all()
        ]

    return AutomationTargetsResponse(
        modules=[
            AutomationTargetModule(
                id=item.id,
                name=item.module_name,
                fields=fields_by_mod.get(item.id, []),
                links_to_this=links_by_mod.get(item.id, []),
            )
            for item in dept_modules
        ],
        channels=channels,
        board=board,
        groups=groups,
        people=people,
    )
