"""Purge inventory and delete order helpers for automations, runs, and posts."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.database.organization_scope import bound_organization_column
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from app.systems.sandbox.automations.models import Automation, AutomationPost, AutomationRun
from app.systems.sandbox.lifecycle.department_board_dependencies import dependency_state
from app.systems.sandbox.lifecycle.planning_scope import LifecycleScope, row_state
from app.systems.sandbox.lifecycle.schemas import (
    LifecycleBlocker,
    LifecycleBlockerCode,
    LifecycleRowState,
    LifecycleTargetType,
)
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent, TriggerEventState

AUTOMATION_HISTORY_MODELS: tuple[tuple[str, type[Any]], ...] = (
    ("automation_posts", AutomationPost),
    ("automation_runs", AutomationRun),
)
AUTOMATION_PURGE_MODELS: tuple[tuple[str, type[Any]], ...] = (
    ("automations", Automation),
    ("automation_runs", AutomationRun),
    ("automation_posts", AutomationPost),
)


def _owned_terminal_event(event: RecordTriggerEvent, record_ids: Sequence[UUID]) -> bool:
    return event.record_id in record_ids and event.state in {
        TriggerEventState.SUCCEEDED,
        TriggerEventState.FAILED,
    }


def _blocker_detail(target: LifecycleTargetType) -> str:
    if target is LifecycleTargetType.RECORD:
        return (
            "Automation work is still pending or running, or history belongs "
            "to another record that depends on this item"
        )
    return "Remove the automation execution history that references this item before purging it"


def load_automation_purge_dependencies(
    db: Session,
    scope: LifecycleScope,
    event_ids: Sequence[UUID],
    events_by_id: Mapping[UUID, RecordTriggerEvent],
    record_ids: Sequence[UUID],
    target: LifecycleTargetType,
    fingerprint: Callable[[object], str],
) -> tuple[
    list[LifecycleRowState], list[LifecycleBlocker], dict[str, tuple[UUID, ...]], tuple[UUID, ...]
]:
    """Inventory automations, runs, posts, and automation-notice notifications for purge."""

    automation_ids = [item.id for item in scope.automations]
    run_filters = []
    if automation_ids:
        run_filters.append(AutomationRun.automation_id.in_(automation_ids))
    if event_ids:
        run_filters.append(AutomationRun.event_id.in_(event_ids))
    if record_ids:
        run_filters.append(AutomationRun.record_id.in_(record_ids))
    runs = (
        list(db.scalars(select(AutomationRun).where(or_(*run_filters)).order_by(AutomationRun.id)))
        if run_filters
        else []
    )
    run_ids = [item.id for item in runs]
    runs_by_id = {item.id: item for item in runs}
    posts = (
        list(
            db.scalars(
                select(AutomationPost)
                .where(AutomationPost.run_id.in_(run_ids))
                .order_by(AutomationPost.id)
            )
        )
        if run_ids
        else []
    )
    notices = (
        list(
            db.scalars(
                select(InAppNotification)
                .where(
                    InAppNotification.org_id == bound_organization_column(),
                    InAppNotification.kind == NotificationKind.AUTOMATION_NOTICE,
                    InAppNotification.subject_id.in_(run_ids),
                )
                .order_by(InAppNotification.id)
            )
        )
        if run_ids
        else []
    )

    rows: list[LifecycleRowState] = []
    blockers: list[LifecycleBlocker] = []

    for automation in scope.automations:
        state = row_state("automations", automation)
        state.state_fingerprint = fingerprint(
            {
                key: getattr(automation, key)
                for key in (
                    "module_id",
                    "name",
                    "enabled",
                    "enabled_by",
                    "when_kind",
                    "when_field_id",
                    "when_condition",
                    "match",
                    "conditions",
                    "actions",
                    "position",
                )
            }
        )
        rows.append(state)

    for run in runs:
        fp = fingerprint(
            {
                key: getattr(run, key)
                for key in ("event_id", "automation_id", "record_id", "state", "message")
            }
        )
        rows.append(
            LifecycleRowState(
                entity_type="automation_runs",
                entity_id=run.id,
                is_deleted=False,
                deleted_at=None,
                updated_at=run.created_at,
                state_fingerprint=fp,
            )
        )
        event = events_by_id.get(run.event_id)
        if event is None or not _owned_terminal_event(event, record_ids):
            blockers.append(
                LifecycleBlocker(
                    code=LifecycleBlockerCode.PURGE_TRIGGER_DEPENDENCY,
                    entity_type="automation_runs",
                    entity_id=run.id,
                    detail=_blocker_detail(target),
                )
            )

    for post in posts:
        rows.append(dependency_state("automation_posts", post, fingerprint))
        parent_run = runs_by_id.get(post.run_id)
        event = events_by_id.get(parent_run.event_id) if parent_run is not None else None
        if event is None or not _owned_terminal_event(event, record_ids) or post.state == "pending":
            blockers.append(
                LifecycleBlocker(
                    code=LifecycleBlockerCode.PURGE_TRIGGER_DEPENDENCY,
                    entity_type="automation_posts",
                    entity_id=post.id,
                    detail=_blocker_detail(target),
                )
            )

    for notice in notices:
        rows.append(dependency_state("in_app_notifications", notice, fingerprint))

    ids = {
        "automation_runs": tuple(item.id for item in runs),
        "automation_posts": tuple(item.id for item in posts),
    }
    return rows, blockers, ids, tuple(item.id for item in notices)
