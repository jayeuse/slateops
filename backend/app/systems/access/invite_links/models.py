"""Persistence models for cloud organization invite links and join requests."""

from datetime import datetime
from enum import StrEnum
from typing import ClassVar
from uuid import UUID

from sqlalchemy import (
    Boolean,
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
from sqlalchemy.orm import Mapped, mapped_column

from app.core.base_model import BaseModel


class JoinRequestStatus(StrEnum):
    WAITING = "waiting"
    APPROVED = "approved"
    DECLINED = "declined"
    WITHDRAWN = "withdrawn"


class JoinRequestReason(StrEnum):
    APPROVAL = "approval"
    GUEST = "guest"
    REMOVED = "removed"
    PAUSED = "paused"


class OrganizationInviteLink(BaseModel):
    """A reusable organization invite link stored only as a keyed hash."""

    __tablename__ = "organization_invite_links"
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="uq_organization_invite_links_org_id_id"),
        UniqueConstraint("code_hash", name="uq_organization_invite_links_code_hash"),
        CheckConstraint(
            "code_hash ~ '^[0-9a-f]{64}$'", name="ck_organization_invite_links_code_hash"
        ),
        CheckConstraint("char_length(note) <= 100", name="ck_organization_invite_links_note"),
        CheckConstraint("role IN ('member', 'guest')", name="ck_organization_invite_links_role"),
        CheckConstraint(
            "(role = 'guest') = (guest_access_ends_at IS NOT NULL)",
            name="ck_organization_invite_links_guest_end",
        ),
        CheckConstraint(
            "max_uses BETWEEN 1 AND 100", name="ck_organization_invite_links_max_uses"
        ),
        CheckConstraint(
            "direct_join_count >= 0", name="ck_organization_invite_links_direct_join_count"
        ),
        CheckConstraint(
            "NOT is_deleted AND deleted_at IS NULL", name="ck_organization_invite_links_live"
        ),
        Index("ix_organization_invite_links_org_created", "org_id", "created_at", "id"),
    )
    __audit_redacted_fields__: ClassVar[frozenset[str]] = frozenset({"code_hash"})

    org_id: Mapped[UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="RESTRICT"), nullable=False
    )
    code_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    note: Mapped[str] = mapped_column(
        String(100), nullable=False, default="", server_default=text("''")
    )
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    approval: Mapped[bool] = mapped_column(Boolean, nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    max_uses: Mapped[int] = mapped_column(Integer, nullable=False)
    direct_join_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    guest_access_ends_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    maker_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    turned_off_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class OrganizationJoinRequest(BaseModel):
    """A person's waiting or decided request to join an organization via an invite link."""

    __tablename__ = "organization_join_requests"
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="uq_organization_join_requests_org_id_id"),
        ForeignKeyConstraint(
            ["org_id", "link_id"],
            ["organization_invite_links.org_id", "organization_invite_links.id"],
            name="fk_organization_join_requests_link",
            ondelete="RESTRICT",
        ),
        CheckConstraint("char_length(note) <= 100", name="ck_organization_join_requests_note"),
        CheckConstraint("role IN ('member', 'guest')", name="ck_organization_join_requests_role"),
        CheckConstraint(
            "(role = 'guest') = (guest_access_ends_at IS NOT NULL AND sponsor_user_id IS NOT NULL)",
            name="ck_organization_join_requests_guest",
        ),
        CheckConstraint(
            "reason IN ('approval', 'guest', 'removed', 'paused')",
            name="ck_organization_join_requests_reason",
        ),
        CheckConstraint(
            "status IN ('waiting', 'approved', 'declined', 'withdrawn')",
            name="ck_organization_join_requests_status",
        ),
        CheckConstraint(
            "(status = 'waiting') = (decided_at IS NULL)",
            name="ck_organization_join_requests_decision_time",
        ),
        CheckConstraint(
            "(status IN ('approved', 'declined')) = (decided_by IS NOT NULL)",
            name="ck_organization_join_requests_decided_by",
        ),
        CheckConstraint(
            "NOT is_deleted AND deleted_at IS NULL", name="ck_organization_join_requests_live"
        ),
        Index(
            "uq_organization_join_requests_waiting",
            "org_id",
            "user_id",
            unique=True,
            postgresql_where=text("status = 'waiting' AND is_deleted IS FALSE"),
        ),
        Index(
            "ix_organization_join_requests_link_used",
            "org_id",
            "link_id",
            postgresql_where=text("status IN ('waiting', 'approved') AND is_deleted IS FALSE"),
        ),
        Index(
            "ix_organization_join_requests_waiting_order",
            "org_id",
            "created_at",
            "id",
            postgresql_where=text("status = 'waiting' AND is_deleted IS FALSE"),
        ),
        Index(
            "ix_organization_join_requests_user",
            "user_id",
            "org_id",
            postgresql_where=text(
                "status IN ('waiting', 'declined') AND hidden_at IS NULL AND is_deleted IS FALSE"
            ),
        ),
    )

    org_id: Mapped[UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="RESTRICT"), nullable=False
    )
    link_id: Mapped[UUID] = mapped_column(nullable=False)
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    guest_access_ends_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    sponsor_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=True
    )
    note: Mapped[str] = mapped_column(
        String(100), nullable=False, default="", server_default=text("''")
    )
    reason: Mapped[str] = mapped_column(String(16), nullable=False)
    status: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default=JoinRequestStatus.WAITING.value,
        server_default=text("'waiting'"),
    )
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    decided_by: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=True
    )
    hidden_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
