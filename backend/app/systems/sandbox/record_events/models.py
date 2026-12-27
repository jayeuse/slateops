"""Durable record event queue that automation rules run on."""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Any, ClassVar
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PostgreSQLUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.base_model import BaseModel


class RecordEventState(StrEnum):
    PENDING = "pending"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


# Events the rules engine owns; old 'schedule' rows drain through them.
TIME_EVENT_KINDS = ("daily-check", "date-reached", "rule-schedule")


# A rule that starts a rule goes this deep, and one first event pays for this many actions.
MAX_AUTOMATION_DEPTH = 10
EVENT_ACTION_BUDGET = 100


class RecordEvent(BaseModel):
    __tablename__ = "record_events"
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="uq_record_events_org_id_id"),
        ForeignKeyConstraint(
            ["org_id", "record_id"], ["records.org_id", "records.id"],
            name="fk_record_events_record_id_records", ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["org_id", "module_id"], ["modules.org_id", "modules.id"],
            name="fk_record_events_module_id_modules", ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["org_id", "root_event_id"],
            ["record_events.org_id", "record_events.id"],
            name="fk_record_events_root_event_id_record_events",
            ondelete="RESTRICT", use_alter=True,
        ),
        CheckConstraint(
            f"depth >= 0 AND depth <= {MAX_AUTOMATION_DEPTH}", name="ck_record_events_depth"
        ),
        CheckConstraint(
            f"action_budget >= 0 AND action_budget <= {EVENT_ACTION_BUDGET}",
            name="ck_record_events_budget",
        ),
        CheckConstraint(
            "attempt_count >= 0 AND attempt_count <= 5",
            name="ck_record_events_attempt_count",
        ),
        CheckConstraint(
            "event_kind IN ('record-created', 'field-changed', 'schedule', "
            "'daily-check', 'date-reached', 'rule-schedule')",
            name="ck_record_events_kind",
        ),
        CheckConstraint(
            "state IN ('pending', 'running', 'succeeded', 'failed')",
            name="ck_record_events_state",
        ),
        CheckConstraint(
            "(depth = 0 AND root_event_id IS NULL) OR (depth > 0 AND root_event_id IS NOT NULL)",
            name="ck_record_events_root_depth",
        ),
        CheckConstraint(
            # 'schedule' rows are old schedule rows (no automation); new writes
            # never produce them.
            "(event_kind = 'schedule' AND automation_id IS NULL) OR "
            "(event_kind IN ('record-created', 'field-changed') "
            "AND automation_id IS NULL AND record_id IS NOT NULL) OR "
            "(event_kind = 'date-reached' AND automation_id IS NOT NULL "
            "AND record_id IS NOT NULL) OR "
            "(event_kind = 'rule-schedule' AND automation_id IS NOT NULL "
            "AND record_id IS NULL) OR "
            "(event_kind = 'daily-check' AND automation_id IS NULL AND record_id IS NULL)",
            name="ck_record_events_subject",
        ),
        CheckConstraint(
            "(state = 'running' AND lease_token IS NOT NULL "
            "AND lease_expires_at IS NOT NULL) OR "
            "(state <> 'running' AND lease_token IS NULL AND lease_expires_at IS NULL)",
            name="ck_record_events_lease",
        ),
        CheckConstraint(
            "event_kind IN ('schedule', 'daily-check') OR (schedule_upper_record_id IS NULL "
            "AND schedule_cursor_record_id IS NULL AND schedule_matched_count = 0 "
            "AND schedule_action_count = 0)",
            name="ck_record_events_schedule_progress",
        ),
        Index("ix_record_events_due", "state", "next_attempt_at", "id"),
    )
    # Queue state only (decision D2): runs, notifications and record changes keep their audit.
    __audit_enabled__: ClassVar[bool] = False
    org_id: Mapped[UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="RESTRICT"), nullable=False
    )
    record_id: Mapped[UUID | None] = mapped_column(index=True)
    module_id: Mapped[UUID] = mapped_column(nullable=False, index=True)
    # The rule of a time event. No FK: events are purged by module, not by rule.
    automation_id: Mapped[UUID | None] = mapped_column(PostgreSQLUUID(as_uuid=True))
    event_kind: Mapped[str] = mapped_column(String(24), nullable=False)
    changed_field_ids: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    values: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    previous_values: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict
    )
    root_event_id: Mapped[UUID | None] = mapped_column(index=True)
    depth: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    action_budget: Mapped[int] = mapped_column(Integer, nullable=False, default=EVENT_ACTION_BUDGET)
    schedule_upper_record_id: Mapped[UUID | None] = mapped_column(PostgreSQLUUID(as_uuid=True))
    schedule_cursor_record_id: Mapped[UUID | None] = mapped_column(PostgreSQLUUID(as_uuid=True))
    schedule_matched_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    schedule_action_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    schedule_key: Mapped[str | None] = mapped_column(String(120), unique=True)
    state: Mapped[RecordEventState] = mapped_column(
        String(16), nullable=False, default=RecordEventState.PENDING
    )
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    lease_token: Mapped[UUID | None] = mapped_column(PostgreSQLUUID(as_uuid=True))
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
