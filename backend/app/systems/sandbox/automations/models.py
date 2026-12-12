"""Persistent automation definitions, runs, and post outbox (spec section 2)."""

from datetime import date, datetime
from typing import Any, ClassVar
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PostgreSQLUUID
from sqlalchemy.orm import Mapped, mapped_column
from uuid6 import uuid7

from app.core.base_model import BaseModel, utc_now
from app.core.database.base import Base

AUTOMATION_POST_NS = UUID("8b7a5e2f-3d1c-4e8a-9b6c-2f4a1c8d7e90")


class Automation(BaseModel):
    """A department-owned automation rule on one module (spec 2.1)."""

    __tablename__ = "automations"
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="uq_automations_org_id_id"),
        ForeignKeyConstraint(
            ["org_id", "module_id"],
            ["modules.org_id", "modules.id"],
            name="fk_automations_module_id_modules",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["org_id", "added_by_department_id"],
            ["departments.org_id", "departments.id"],
            name="fk_automations_added_by_department_id_departments",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["org_id", "when_field_id"],
            ["fields.org_id", "fields.id"],
            name="fk_automations_when_field_id_fields",
            ondelete="RESTRICT",
        ),
        CheckConstraint(
            "(is_deleted AND deleted_at IS NOT NULL) OR (NOT is_deleted AND deleted_at IS NULL)",
            name="ck_automations_deletion_state",
        ),
        CheckConstraint(
            "length(btrim(name)) > 0 AND char_length(name) <= 120",
            name="ck_automations_name",
        ),
        CheckConstraint(
            "when_kind IN ('record-created', 'field-changed', 'threshold-crossed', "
            "'date-reached', 'schedule')",
            name="ck_automations_when_kind",
        ),
        CheckConstraint(
            "(when_kind = 'record-created' AND when_field_id IS NULL "
            "AND when_condition IS NULL AND when_offset_days IS NULL "
            "AND schedule IS NULL) OR "
            "(when_kind = 'field-changed' AND when_condition IS NULL "
            "AND when_offset_days IS NULL AND schedule IS NULL) OR "
            "(when_kind = 'threshold-crossed' AND when_field_id IS NOT NULL "
            "AND when_condition IS NOT NULL AND jsonb_typeof(when_condition) = 'object' "
            "AND when_offset_days IS NULL AND schedule IS NULL) OR "
            "(when_kind = 'date-reached' AND when_field_id IS NOT NULL "
            "AND when_offset_days IS NOT NULL AND when_condition IS NULL "
            "AND schedule IS NULL) OR "
            "(when_kind = 'schedule' AND when_field_id IS NULL AND when_condition IS NULL "
            "AND when_offset_days IS NULL AND schedule IS NOT NULL "
            "AND jsonb_typeof(schedule) = 'object')",
            name="ck_automations_when_shape",
        ),
        CheckConstraint(
            "when_offset_days BETWEEN -365 AND 365",
            name="ck_automations_when_offset",
        ),
        CheckConstraint(
            "when_kind <> 'schedule' OR jsonb_array_length(conditions) = 0",
            name="ck_automations_schedule_conditions",
        ),
        CheckConstraint(
            "match IN ('all', 'any')",
            name="ck_automations_match",
        ),
        CheckConstraint(
            "jsonb_typeof(conditions) = 'array' "
            "AND jsonb_array_length(conditions) BETWEEN 0 AND 10",
            name="ck_automations_conditions",
        ),
        CheckConstraint(
            "jsonb_typeof(actions) = 'array' "
            "AND jsonb_array_length(actions) BETWEEN 1 AND 10",
            name="ck_automations_actions",
        ),
        CheckConstraint(
            "repair IS NULL OR enabled IS FALSE",
            name="ck_automations_repair_disabled",
        ),
        CheckConstraint("position >= 0", name="ck_automations_position_nonnegative"),
        Index(
            "uq_automations_module_name_active",
            "module_id",
            "name",
            unique=True,
            postgresql_where=text("is_deleted IS FALSE"),
        ),
        Index(
            "ix_automations_module_active",
            "org_id",
            "module_id",
            postgresql_where=text("is_deleted IS FALSE"),
        ),
        Index(
            "ix_automations_org_active",
            "org_id",
            "enabled",
            postgresql_where=text("is_deleted IS FALSE"),
        ),
    )

    org_id: Mapped[UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="RESTRICT"), nullable=False
    )
    module_id: Mapped[UUID] = mapped_column(nullable=False)
    added_by_department_id: Mapped[UUID | None] = mapped_column(nullable=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    enabled_by: Mapped[UUID | None] = mapped_column(
        PostgreSQLUUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    when_kind: Mapped[str] = mapped_column(String(24), nullable=False)
    when_field_id: Mapped[UUID | None] = mapped_column(nullable=True)
    when_condition: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB(none_as_null=True), nullable=True
    )
    when_offset_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    schedule: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB(none_as_null=True), nullable=True
    )
    match: Mapped[str] = mapped_column(
        String(3), nullable=False, default="all", server_default=text("'all'")
    )
    conditions: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    actions: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    repair: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB(none_as_null=True), nullable=True
    )
    position: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )


class AutomationApproval(BaseModel):
    """One target department's approval of an automation's cross-department create (A2)."""

    __tablename__ = "automation_approvals"
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="uq_automation_approvals_org_id_id"),
        UniqueConstraint(
            "org_id",
            "automation_id",
            "department_id",
            name="uq_automation_approvals_automation_department",
        ),
        ForeignKeyConstraint(
            ["org_id", "automation_id"],
            ["automations.org_id", "automations.id"],
            name="fk_automation_approvals_automation_id_automations",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["org_id", "department_id"],
            ["departments.org_id", "departments.id"],
            name="fk_automation_approvals_department_id_departments",
            ondelete="RESTRICT",
        ),
        CheckConstraint(
            "char_length(fingerprint) = 64",
            name="ck_automation_approvals_fingerprint",
        ),
        Index("ix_automation_approvals_department", "org_id", "department_id"),
    )

    org_id: Mapped[UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="RESTRICT"), nullable=False
    )
    automation_id: Mapped[UUID] = mapped_column(nullable=False)
    department_id: Mapped[UUID] = mapped_column(nullable=False)
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    approved_by: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    approved_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, server_default=text("now()")
    )


class AutomationRun(Base):
    """One run per event and rule whose When matched (spec 2.2, unaudited)."""

    __tablename__ = "automation_runs"
    __audit_enabled__: ClassVar[bool] = False
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="uq_automation_runs_org_id_id"),
        UniqueConstraint("event_id", "automation_id", name="uq_automation_runs_event_automation"),
        ForeignKeyConstraint(
            ["org_id", "event_id"],
            ["record_trigger_events.org_id", "record_trigger_events.id"],
            name="fk_automation_runs_event_id_record_trigger_events",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["org_id", "automation_id"],
            ["automations.org_id", "automations.id"],
            name="fk_automation_runs_automation_id_automations",
            ondelete="RESTRICT",
        ),
        CheckConstraint(
            "state IN ('succeeded', 'failed', 'stopped_loop', 'skipped', 'refused')",
            name="ck_automation_runs_state",
        ),
        CheckConstraint(
            "message IS NULL OR char_length(message) <= 500",
            name="ck_automation_runs_message",
        ),
        CheckConstraint(
            "jsonb_typeof(summary) = 'array'",
            name="ck_automation_runs_summary",
        ),
        Index(
            "ix_automation_runs_automation_created",
            "org_id",
            "automation_id",
            "created_at",
            "id",
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, default=uuid7
    )
    org_id: Mapped[UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="RESTRICT"), nullable=False
    )
    event_id: Mapped[UUID] = mapped_column(nullable=False)
    automation_id: Mapped[UUID] = mapped_column(nullable=False)
    record_id: Mapped[UUID | None] = mapped_column(PostgreSQLUUID(as_uuid=True))
    state: Mapped[str] = mapped_column(String(16), nullable=False)
    message: Mapped[str | None] = mapped_column(String(500), nullable=True)
    summary: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, server_default=text("now()")
    )


class AutomationDateMark(Base):
    """The last target date a date-reached rule was queued for on one record.

    Unaudited and without retention: runs are trimmed, and a record still past its
    date must not run again. Both references cascade.
    """

    __tablename__ = "automation_date_marks"
    __audit_enabled__: ClassVar[bool] = False
    __table_args__ = (
        ForeignKeyConstraint(
            ["org_id", "automation_id"],
            ["automations.org_id", "automations.id"],
            name="fk_automation_date_marks_automation_id_automations",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["org_id", "record_id"],
            ["records.org_id", "records.id"],
            name="fk_automation_date_marks_record_id_records",
            ondelete="CASCADE",
        ),
        Index("ix_automation_date_marks_record", "org_id", "record_id"),
    )

    org_id: Mapped[UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="RESTRICT"), primary_key=True
    )
    automation_id: Mapped[UUID] = mapped_column(primary_key=True)
    record_id: Mapped[UUID] = mapped_column(primary_key=True)
    target_on: Mapped[date] = mapped_column(Date, nullable=False)
    marked_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, server_default=text("now()")
    )


class AutomationPost(Base):
    """Post-commit Comms outbox row for AX-CM actions (spec 2.3, unaudited)."""

    __tablename__ = "automation_posts"
    __audit_enabled__: ClassVar[bool] = False
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="uq_automation_posts_org_id_id"),
        UniqueConstraint("client_key", name="uq_automation_posts_client_key"),
        ForeignKeyConstraint(
            ["org_id", "run_id"],
            ["automation_runs.org_id", "automation_runs.id"],
            name="fk_automation_posts_run_id_automation_runs",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["org_id", "conversation_id"],
            ["comms_conversations.org_id", "comms_conversations.id"],
            name="fk_automation_posts_conversation_id_comms_conversations",
            ondelete="RESTRICT",
        ),
        CheckConstraint("action_index >= 0", name="ck_automation_posts_action_index"),
        CheckConstraint(
            "length(btrim(body)) > 0 AND char_length(body) <= 1000",
            name="ck_automation_posts_body",
        ),
        CheckConstraint(
            "state IN ('pending', 'sent', 'failed')",
            name="ck_automation_posts_state",
        ),
        CheckConstraint("attempts >= 0", name="ck_automation_posts_attempts"),
        CheckConstraint(
            "failure IS NULL OR char_length(failure) <= 500",
            name="ck_automation_posts_failure",
        ),
        Index(
            "ix_automation_posts_pending",
            "org_id",
            "state",
            "next_attempt_at",
            "id",
            postgresql_where=text("state = 'pending'"),
        ),
        Index("ix_automation_posts_run_id", "org_id", "run_id"),
    )

    id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, default=uuid7
    )
    org_id: Mapped[UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="RESTRICT"), nullable=False
    )
    run_id: Mapped[UUID] = mapped_column(nullable=False)
    action_index: Mapped[int] = mapped_column(Integer, nullable=False)
    conversation_id: Mapped[UUID] = mapped_column(nullable=False)
    author_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    client_key: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    state: Mapped[str] = mapped_column(
        String(16), nullable=False, default="pending", server_default=text("'pending'")
    )
    attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    next_attempt_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, server_default=text("now()")
    )
    message_id: Mapped[UUID | None] = mapped_column(
        PostgreSQLUUID(as_uuid=True), nullable=True
    )
    failure: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        onupdate=utc_now,
        server_default=text("now()"),
    )
