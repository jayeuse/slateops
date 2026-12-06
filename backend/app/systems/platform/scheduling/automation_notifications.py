"""Response schema and batch metadata builder for automation-notice notifications (spec 4.3)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import HTTPException, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.access.users.models import User
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from app.systems.sandbox.automations.models import Automation, AutomationRun


@dataclass(frozen=True, slots=True)
class AutomationNoticeDetail:
    record_id: UUID
    module_id: UUID
    automation_name: str
    summary: list[dict[str, Any]]


class AutomationNoticeNotificationResponse(BaseModel):
    id: UUID
    status: Literal["unread", "read"]
    scheduled_for: None
    created_at: datetime
    read_at: datetime | None
    kind: Literal["automation-notice"]
    subject_type: Literal["automation_run"]
    subject_id: UUID
    module_id: UUID
    record_id: UUID
    automation_name: str
    message: str | None = None


def automation_notice_details(
    db: Session, run_ids: set[UUID]
) -> dict[UUID, AutomationNoticeDetail]:
    if not run_ids:
        return {}
    rows = db.execute(
        select(
            AutomationRun.id,
            AutomationRun.record_id,
            Automation.module_id,
            Automation.name,
            AutomationRun.summary,
        )
        .join(Automation, Automation.id == AutomationRun.automation_id)
        .where(AutomationRun.id.in_(run_ids))
    ).tuples()
    return {
        run_id: AutomationNoticeDetail(
            record_id=record_id,
            module_id=module_id,
            automation_name=name,
            summary=list(summary) if isinstance(summary, list) else [],
        )
        for run_id, record_id, module_id, name, summary in rows
    }


def _recipient_message(summary: list[dict[str, Any]], reader_id: UUID) -> str | None:
    reader_str = str(reader_id)
    for entry in summary:
        if (
            not isinstance(entry, dict)
            or entry.get("kind") != "notify"
            or entry.get("outcome") != "applied"
        ):
            continue
        detail = entry.get("detail")
        if not isinstance(detail, dict):
            continue
        recipients = detail.get("recipient_ids")
        if isinstance(recipients, list) and reader_str in recipients:
            msg = detail.get("message")
            if isinstance(msg, str):
                return msg[:300]
            return None
    return None


def build_automation_notice(
    db: Session,
    notification: InAppNotification,
    *,
    user: User,
    work: object | None = None,
    details: Mapping[UUID, AutomationNoticeDetail] | None = None,
) -> AutomationNoticeNotificationResponse:
    if (
        work is not None
        or notification.kind != NotificationKind.AUTOMATION_NOTICE
        or notification.subject_type != "automation_run"
        or notification.work_id is not None
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Notification not found")
    resolved = (
        details
        if details is not None
        else automation_notice_details(db, {notification.subject_id})
    )
    meta = resolved.get(notification.subject_id)
    if meta is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Notification not found")
    return AutomationNoticeNotificationResponse(
        id=notification.id,
        status="read" if notification.read_at is not None else "unread",
        scheduled_for=None,
        created_at=notification.created_at,
        read_at=notification.read_at,
        kind="automation-notice",
        subject_type="automation_run",
        subject_id=notification.subject_id,
        module_id=meta.module_id,
        record_id=meta.record_id,
        automation_name=meta.automation_name,
        message=_recipient_message(meta.summary, user.id),
    )
