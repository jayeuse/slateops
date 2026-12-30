"""Persistence models for cloud recovery codes and device recovery waits."""

from datetime import datetime
from enum import StrEnum
from typing import ClassVar
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PostgreSQLUUID
from sqlalchemy.orm import Mapped, mapped_column
from uuid6 import uuid7

from app.core.base_model import utc_now
from app.core.database.base import Base


class RecoveryWaitState(StrEnum):
    SENT = "sent"
    WAITING = "waiting"
    READY = "ready"
    STOPPED = "stopped"
    DONE = "done"
    LAPSED = "lapsed"


OPEN_WAIT_STATES: tuple[str, ...] = (
    RecoveryWaitState.SENT.value,
    RecoveryWaitState.WAITING.value,
    RecoveryWaitState.READY.value,
)


class IdentityRecoveryCode(Base):
    """One single-use recovery code of a person, stored only as a keyed hash."""

    __tablename__ = "identity_recovery_codes"
    __audit_enabled__: ClassVar[bool] = False
    __table_args__ = (
        UniqueConstraint("user_id", "code_hash", name="uq_identity_recovery_codes_user_hash"),
        CheckConstraint("code_hash ~ '^[0-9a-f]{64}$'", name="ck_identity_recovery_codes_hash"),
        Index(
            "ix_identity_recovery_codes_user_unused",
            "user_id",
            postgresql_where=text("used_at IS NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True, default=uuid7)
    user_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    code_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, server_default=text("now()"), nullable=False
    )
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class IdentityRecoveryWait(Base):
    """One 24-hour device recovery request without a recovery code."""

    __tablename__ = "identity_recovery_waits"
    __audit_enabled__: ClassVar[bool] = False
    __table_args__ = (
        CheckConstraint(
            "state IN ('sent', 'waiting', 'ready', 'stopped', 'done', 'lapsed')",
            name="ck_identity_recovery_waits_state",
        ),
        CheckConstraint(
            "(confirmed_at IS NULL) = (ready_at IS NULL)",
            name="ck_identity_recovery_waits_confirmed_pair",
        ),
        CheckConstraint(
            "(state = 'sent' AND confirmed_at IS NULL) OR "
            "(state IN ('waiting', 'ready', 'done') AND confirmed_at IS NOT NULL) OR "
            "(state IN ('stopped', 'lapsed'))",
            name="ck_identity_recovery_waits_state_confirmed",
        ),
        CheckConstraint(
            "(state IN ('sent', 'waiting', 'ready') AND ended_at IS NULL AND end_reason IS NULL) "
            "OR (state IN ('stopped', 'done', 'lapsed') AND ended_at IS NOT NULL "
            "AND end_reason IS NOT NULL)",
            name="ck_identity_recovery_waits_end_pair",
        ),
        CheckConstraint(
            "end_reason IS NULL OR end_reason IN ("
            "'device_used', 'new_device', 'device_removed', 'person_stopped', "
            "'recovery_code_used', 'admin_reset', 'account_disabled', 'email_changed', "
            "'password_recovered', 'completed', 'confirmation_expired', 'ready_expired')",
            name="ck_identity_recovery_waits_end_reason",
        ),
        Index(
            "uq_identity_recovery_waits_open_user",
            "user_id",
            unique=True,
            postgresql_where=text("state IN ('sent', 'waiting', 'ready')"),
        ),
        Index("ix_identity_recovery_waits_user_id", "user_id"),
    )

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True, default=uuid7)
    user_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    state: Mapped[str] = mapped_column(String(16), nullable=False)
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, server_default=text("now()"), nullable=False
    )
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ready_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    end_reason: Mapped[str | None] = mapped_column(String(32), nullable=True)
