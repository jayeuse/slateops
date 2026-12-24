"""Action applier for planned automation effects (spec 4.1-4.6)."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid5

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.systems.boards.kanban_models import BoardCard
from app.systems.boards.kanban_service import active_stage, place
from app.systems.boards.models import Board, BoardStatus
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from app.systems.sandbox.automations.models import (
    AUTOMATION_POST_NS,
    Automation,
    AutomationPost,
)
from app.systems.sandbox.automations.plan import ActionPlan, PlannedAction
from app.systems.sandbox.fields.models import Field
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.assignment_notifications import notify_record_assignments
from app.systems.sandbox.records.display import record_title
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.relationships.edges import stage_edge
from app.systems.sandbox.relationships.errors import RelationshipConflict


class AutomationActionFailed(ValueError):
    """Raised when applying an action fails because a target is stale or incomplete."""


class AutomationActionRefused(ValueError):
    """Raised when applying an action is refused by department reach at apply time."""


@dataclass(slots=True)
class AppliedPlan:
    summary: list[dict[str, Any]] = field(default_factory=list)
    applied_count: int = 0
    source_previous: dict[str, Any] | None = None
    created_records: list[tuple[Record, tuple[Field, ...]]] = field(default_factory=list)


def _apply_set_field(
    item: PlannedAction,
    *,
    record: Record | None,
    applied: AppliedPlan,
) -> dict[str, Any]:
    if record is None:
        raise AutomationActionFailed("Set field requires a source record")
    change = item.field_change
    assert change is not None
    if applied.source_previous is None:
        applied.source_previous = dict(record.data)
    record.data = {**record.data, str(change.field_id): change.new_value}
    applied.applied_count += 1
    return {
        "index": item.index,
        "kind": item.kind,
        "outcome": item.outcome,
        "detail": dict(item.detail),
    }


def _apply_create_record(
    db: Session,
    item: PlannedAction,
    *,
    rule: Automation,
    record: Record | None,
    source_module: Module,
    applied: AppliedPlan,
) -> dict[str, Any]:
    spec = item.record_create
    assert spec is not None
    link_field: Field | None = None
    if spec.link_field_id is not None:
        if record is None:
            raise AutomationActionFailed("Link field requires a source record")
        link_field = next((f for f in spec.target_fields if f.id == spec.link_field_id), None)
        if link_field is None or link_field.is_deleted:
            raise RelationshipConflict("Link field is unavailable")

    new_record = Record(org_id=rule.org_id, module_id=spec.module_id, data=dict(spec.data))
    db.add(new_record)
    db.flush()
    if link_field is not None:
        assert record is not None
        try:
            stage_edge(db, link_field, source=new_record, target=record)
        except RelationshipConflict as error:
            if str(error.detail) == "Target already has a relationship source":
                title = record_title(db, record, source_module)
                raise RelationshipConflict(
                    f"{title} already has a linked {spec.target_module_name}"
                ) from error
            raise

    notify_record_assignments(db, new_record, previous=None, fields=spec.target_fields)
    applied.created_records.append((new_record, spec.target_fields))
    applied.applied_count += 1
    detail = dict(item.detail)
    detail["record_id"] = str(new_record.id)
    return {
        "index": item.index,
        "kind": item.kind,
        "outcome": item.outcome,
        "detail": detail,
    }


def _apply_notify(
    db: Session,
    item: PlannedAction,
    *,
    rule: Automation,
    run_id: UUID | None,
    applied: AppliedPlan,
) -> dict[str, Any]:
    spec = item.notify
    assert spec is not None
    if run_id is None:
        raise AutomationActionFailed("Automation run id is required for notifications")
    for recipient_id in spec.recipient_ids:
        db.add(
            InAppNotification(
                org_id=rule.org_id,
                recipient_id=recipient_id,
                kind=NotificationKind.AUTOMATION_NOTICE,
                subject_type="automation_run",
                subject_id=run_id,
            )
        )
    applied.applied_count += 1
    return {
        "index": item.index,
        "kind": item.kind,
        "outcome": item.outcome,
        "detail": dict(item.detail),
    }


def _apply_post(
    db: Session,
    item: PlannedAction,
    *,
    rule: Automation,
    run_id: UUID | None,
    applied: AppliedPlan,
) -> dict[str, Any]:
    spec = item.post
    assert spec is not None
    if run_id is None:
        raise AutomationActionFailed("Automation run id is required for posts")
    if rule.enabled_by is None:
        raise AutomationActionFailed("Automation has no poster assigned")
    client_key = uuid5(AUTOMATION_POST_NS, f"{run_id}:{item.index}")
    post = AutomationPost(
        org_id=rule.org_id,
        run_id=run_id,
        action_index=item.index,
        conversation_id=spec.conversation_id,
        author_id=rule.enabled_by,
        client_key=client_key,
        body=spec.body,
        state="pending",
        attempts=0,
        next_attempt_at=utc_now(),
    )
    db.add(post)
    db.flush()
    applied.applied_count += 1
    detail = dict(item.detail)
    detail["post_id"] = str(post.id)
    return {
        "index": item.index,
        "kind": item.kind,
        "outcome": item.outcome,
        "detail": detail,
    }


def _apply_board_card(
    db: Session,
    item: PlannedAction,
    *,
    rule: Automation,
    applied: AppliedPlan,
) -> dict[str, Any]:
    spec = item.board_card
    assert spec is not None
    board = db.scalar(
        select(Board)
        .where(
            Board.org_id == rule.org_id,
            Board.id == spec.board_id,
            Board.is_deleted.is_(False),
            Board.status == BoardStatus.ACTIVE,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if board is None:
        raise AutomationActionRefused("Department Board is unavailable")
    try:
        stage = active_stage(db, board.id, spec.stage_id)
    except HTTPException as error:
        msg = (
            str(error.detail["message"])
            if isinstance(error.detail, dict) and "message" in error.detail
            else str(error.detail)
        )
        raise AutomationActionFailed(msg) from error

    card = BoardCard(
        id=uuid7(),
        org_id=rule.org_id,
        board_id=board.id,
        kind="objective",
        title=spec.title,
        description=spec.description,
        in_kanban=True,
        in_gantt=True,
        in_calendar=False,
    )
    place(db, card, stage.id, None)
    db.add(card)
    db.flush()
    applied.applied_count += 1
    detail = dict(item.detail)
    detail["card_id"] = str(card.id)
    return {
        "index": item.index,
        "kind": item.kind,
        "outcome": item.outcome,
        "detail": detail,
    }


def apply_plan(
    db: Session,
    plan: ActionPlan,
    *,
    rule: Automation,
    record: Record | None,
    source_module: Module,
    source_fields: Sequence[Field],
    run_id: UUID | None = None,
) -> AppliedPlan:
    """Apply a validated read-only ``ActionPlan`` inside the caller's savepoint."""

    del source_fields  # reserved for callers / engine extensions
    applied = AppliedPlan()
    for item in plan.actions:
        if item.outcome != "applied":
            applied.summary.append(
                {
                    "index": item.index,
                    "kind": item.kind,
                    "outcome": item.outcome,
                    "detail": dict(item.detail),
                }
            )
            continue
        if item.kind == "set_field" and item.field_change is not None:
            applied.summary.append(_apply_set_field(item, record=record, applied=applied))
        elif item.kind == "create_record" and item.record_create is not None:
            applied.summary.append(
                _apply_create_record(
                    db,
                    item,
                    rule=rule,
                    record=record,
                    source_module=source_module,
                    applied=applied,
                )
            )
        elif item.kind == "notify" and item.notify is not None:
            applied.summary.append(
                _apply_notify(db, item, rule=rule, run_id=run_id, applied=applied)
            )
        elif item.kind == "post" and item.post is not None:
            applied.summary.append(
                _apply_post(db, item, rule=rule, run_id=run_id, applied=applied)
            )
        elif item.kind == "board_card" and item.board_card is not None:
            applied.summary.append(_apply_board_card(db, item, rule=rule, applied=applied))
        else:
            applied.summary.append(
                {
                    "index": item.index,
                    "kind": item.kind,
                    "outcome": "skipped",
                    "detail": {"message": "not implemented here"},
                }
            )
    return applied
