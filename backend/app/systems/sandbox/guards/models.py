"""Persistent module guard definitions (automations S3, spec 1.5)."""

from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ColumnElement,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    UniqueConstraint,
    and_,
    or_,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.base_model import BaseModel

if TYPE_CHECKING:
    from app.systems.sandbox.modules.models import Module


class ModuleGuard(BaseModel):
    """A synchronous save-time validation or warning rule on one module."""

    __tablename__ = "module_guards"
    __table_args__ = (
        UniqueConstraint("org_id", "id", name="uq_module_guards_org_id_id"),
        ForeignKeyConstraint(
            ["org_id", "module_id"],
            ["modules.org_id", "modules.id"],
            name="fk_module_guards_module_id_modules",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["org_id", "added_by_department_id"],
            ["departments.org_id", "departments.id"],
            name="fk_module_guards_added_by_department_id_departments",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["org_id", "required_field_id"],
            ["fields.org_id", "fields.id"],
            name="fk_module_guards_required_field_id_fields",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["org_id", "status_field_id"],
            ["fields.org_id", "fields.id"],
            name="fk_module_guards_status_field_id_fields",
            ondelete="RESTRICT",
        ),
        CheckConstraint(
            "(is_deleted AND deleted_at IS NOT NULL) OR (NOT is_deleted AND deleted_at IS NULL)",
            name="ck_module_guards_deletion_state",
        ),
        CheckConstraint(
            "length(btrim(name)) > 0 AND char_length(name) <= 120",
            name="ck_module_guards_name",
        ),
        CheckConstraint(
            "kind IN ('condition', 'required_when', 'status_path')",
            name="ck_module_guards_kind",
        ),
        CheckConstraint(
            "severity IN ('refuse', 'warn')",
            name="ck_module_guards_severity",
        ),
        CheckConstraint(
            "match IN ('all', 'any')",
            name="ck_module_guards_match",
        ),
        CheckConstraint(
            "jsonb_typeof(conditions) = 'array' AND "
            "((kind = 'status_path' AND jsonb_array_length(conditions) = 0) OR "
            "(kind <> 'status_path' AND jsonb_array_length(conditions) BETWEEN 1 AND 10))",
            name="ck_module_guards_conditions",
        ),
        CheckConstraint(
            "(kind = 'required_when' AND required_field_id IS NOT NULL) "
            "OR (kind <> 'required_when' AND required_field_id IS NULL)",
            name="ck_module_guards_required_field",
        ),
        CheckConstraint(
            "(kind = 'status_path') = (status_field_id IS NOT NULL AND moves IS NOT NULL) "
            "AND (kind <> 'status_path' OR (severity = 'refuse' "
            "AND jsonb_typeof(moves) = 'array' "
            "AND jsonb_array_length(moves) BETWEEN 1 AND 50))",
            name="ck_module_guards_status_path",
        ),
        CheckConstraint(
            "length(btrim(message)) > 0 AND char_length(message) <= 200",
            name="ck_module_guards_message",
        ),
        CheckConstraint(
            "repair IS NULL OR enabled IS FALSE",
            name="ck_module_guards_repair_disabled",
        ),
        CheckConstraint("position >= 0", name="ck_module_guards_position_nonnegative"),
        Index(
            "uq_module_guards_module_name_active",
            "module_id",
            "name",
            unique=True,
            postgresql_where=text("is_deleted IS FALSE"),
        ),
        Index(
            "uq_module_guards_status_path_field_active",
            "module_id",
            "status_field_id",
            unique=True,
            postgresql_where=text("is_deleted IS FALSE AND kind = 'status_path'"),
        ),
        Index(
            "ix_module_guards_module_active",
            "org_id",
            "module_id",
            postgresql_where=text("is_deleted IS FALSE"),
        ),
        Index(
            "ix_module_guards_org_active",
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
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    severity: Mapped[str] = mapped_column(String(10), nullable=False)
    match: Mapped[str] = mapped_column(
        String(3), nullable=False, default="all", server_default=text("'all'")
    )
    conditions: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    required_field_id: Mapped[UUID | None] = mapped_column(nullable=True)
    status_field_id: Mapped[UUID | None] = mapped_column(nullable=True)
    moves: Mapped[list[dict[str, Any]] | None] = mapped_column(
        JSONB(none_as_null=True), nullable=True
    )
    message: Mapped[str] = mapped_column(String(200), nullable=False)
    enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    repair: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB(none_as_null=True), nullable=True
    )
    position: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    module: Mapped["Module"] = relationship(
        foreign_keys=[module_id],
        back_populates="guards",
    )


def enforced_guard_clause() -> ColumnElement[bool]:
    """A guard that a save must still consult.

    That is a switched-on guard, or a status path in Needs repair: it refuses every
    change of its field, so no lookup may treat it as switched off.
    """

    return or_(
        ModuleGuard.enabled.is_(True),
        and_(ModuleGuard.kind == "status_path", ModuleGuard.repair.is_not(None)),
    )

