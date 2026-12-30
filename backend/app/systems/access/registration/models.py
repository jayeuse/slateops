"""Persistence models for cloud account registration (no org_id, no RLS)."""

from datetime import datetime
from typing import ClassVar
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PostgreSQLUUID
from sqlalchemy.orm import Mapped, mapped_column, validates

from app.common.normalization import normalize_email
from app.core.base_model import BaseModel, utc_now
from app.core.database.base import Base


class RegistrationCode(BaseModel):
    """A server-admin invite code for cloud registration; stored only as a keyed hash."""

    __tablename__ = "registration_codes"
    __table_args__ = (
        UniqueConstraint("code_hash", name="uq_registration_codes_code_hash"),
        CheckConstraint("code_hash ~ '^[0-9a-f]{64}$'", name="ck_registration_codes_hash"),
        CheckConstraint("max_uses BETWEEN 1 AND 1000", name="ck_registration_codes_max_uses"),
        CheckConstraint("used_count >= 0", name="ck_registration_codes_used_count"),
        CheckConstraint("char_length(note) <= 100", name="ck_registration_codes_note"),
        CheckConstraint("NOT is_deleted AND deleted_at IS NULL", name="ck_registration_codes_live"),
    )
    __audit_redacted_fields__: ClassVar[frozenset[str]] = frozenset({"code_hash"})

    code_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    note: Mapped[str] = mapped_column(
        String(100), nullable=False, default="", server_default=text("''")
    )
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    max_uses: Mapped[int] = mapped_column(Integer, nullable=False)
    used_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class AccountRegistration(Base):
    """A pending cloud registration request waiting for email delivery or link completion."""

    __tablename__ = "account_registrations"
    __audit_enabled__: ClassVar[bool] = False
    __table_args__ = (
        UniqueConstraint("email", name="uq_account_registrations_email"),
        UniqueConstraint("provider_operation_id", name="uq_account_registrations_operation_id"),
        CheckConstraint(
            "email = lower(btrim(email)) AND length(email) > 0",
            name="ck_account_registrations_email_normalized",
        ),
        CheckConstraint(
            "char_length(btrim(name)) BETWEEN 1 AND 200",
            name="ck_account_registrations_name",
        ),
        CheckConstraint("attempts >= 0", name="ck_account_registrations_attempts"),
        Index(
            "ix_account_registrations_pending",
            "next_attempt_at",
            postgresql_where=text("sent_at IS NULL"),
        ),
        Index("ix_account_registrations_created_at", "created_at"),
    )

    # Random uuid4 so identifiers do not expose creation time.
    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True, default=uuid4)
    email: Mapped[str] = mapped_column(String(320), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    provider_operation_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), nullable=False, default=uuid4
    )
    supabase_user_id: Mapped[UUID | None] = mapped_column(
        PostgreSQLUUID(as_uuid=True), nullable=True, index=True
    )
    code_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("registration_codes.id", ondelete="RESTRICT"), nullable=True, index=True
    )
    terms_version: Mapped[str | None] = mapped_column(String(50), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )
    next_attempt_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, server_default=text("now()"), nullable=False
    )
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )

    @validates("email")
    def normalize_registration_email(self, _key: str, value: str) -> str:
        normalized = normalize_email(value)
        return normalized if isinstance(normalized, str) else value
