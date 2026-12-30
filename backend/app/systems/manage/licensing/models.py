"""License records: the imported file of an installation, and the plans of the cloud."""

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.base_model import BaseModel


class InstallationLicense(BaseModel):
    """The one imported license file (no row means no license file: Desk)."""

    __tablename__ = "installation_licenses"
    __table_args__ = (
        CheckConstraint("singleton_key = true", name="ck_installation_licenses_singleton"),
        CheckConstraint(
            "NOT is_deleted AND deleted_at IS NULL", name="ck_installation_licenses_live"
        ),
        CheckConstraint(
            "length(license_text) BETWEEN 1 AND 4000", name="ck_installation_licenses_text"
        ),
        UniqueConstraint("singleton_key", name="uq_installation_licenses_singleton"),
    )
    singleton_key: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("true"))
    license_text: Mapped[str] = mapped_column(Text, nullable=False)
    imported_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # The latest UTC day the installation has seen, so a clock set back cannot
    # extend a license (spec editions.md, States).
    seen_through: Mapped[date] = mapped_column(Date, nullable=False)


class AccountLicense(BaseModel):
    """Cloud: the license that the server admin gave to one account (no live row: Free)."""

    __tablename__ = "account_licenses"
    __table_args__ = (
        CheckConstraint("level IN ('office', 'headquarters')", name="ck_account_licenses_level"),
        CheckConstraint("ends >= starts", name="ck_account_licenses_dates"),
        CheckConstraint("jsonb_typeof(own_limits) = 'object'", name="ck_account_licenses_limits"),
        CheckConstraint("revision > 0", name="ck_account_licenses_revision"),
        Index(
            "uq_account_licenses_user", "user_id", unique=True,
            postgresql_where=text("is_deleted IS FALSE"),
        ),
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    level: Mapped[str] = mapped_column(String(20), nullable=False)
    starts: Mapped[date] = mapped_column(Date, nullable=False)
    ends: Mapped[date] = mapped_column(Date, nullable=False)
    # Numbers of this account alone, by limit name. They win over the level.
    own_limits: Mapped[dict[str, int]] = mapped_column(
        JSONB, default=dict, server_default=text("'{}'::jsonb"), nullable=False
    )
    revision: Mapped[int] = mapped_column(
        Integer, default=1, server_default=text("1"), nullable=False
    )


class LicenseLevel(BaseModel):
    """Cloud: the changed numbers of one level (no row or no key: the number in the code)."""

    __tablename__ = "license_levels"
    __table_args__ = (
        CheckConstraint(
            "level IN ('free', 'office', 'headquarters')", name="ck_license_levels_level"
        ),
        CheckConstraint("jsonb_typeof(limits) = 'object'", name="ck_license_levels_limits"),
        CheckConstraint("revision > 0", name="ck_license_levels_revision"),
        CheckConstraint("NOT is_deleted AND deleted_at IS NULL", name="ck_license_levels_live"),
        UniqueConstraint("level", name="uq_license_levels_level"),
    )
    level: Mapped[str] = mapped_column(String(20), nullable=False)
    limits: Mapped[dict[str, int]] = mapped_column(
        JSONB, default=dict, server_default=text("'{}'::jsonb"), nullable=False
    )
    revision: Mapped[int] = mapped_column(
        Integer, default=1, server_default=text("1"), nullable=False
    )
