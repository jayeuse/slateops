"""The stored values of calculated fields, unaudited and fully derived.

Values follow every record write in the same transaction, so the rows need no audit
trail of their own (decision D6): the triggering record write is already audited,
like a report run's rows (decision D9). Both references cascade, so closing a record
or a field removes its values with no extra code.
"""

from datetime import datetime
from typing import Any, ClassVar
from uuid import UUID

from sqlalchemy import DateTime, ForeignKey, ForeignKeyConstraint, Index, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database.base import Base


class CalculatedValue(Base):
    """One computed value of one calculated field on one record."""

    __tablename__ = "calculated_values"
    __audit_enabled__: ClassVar[bool] = False
    __table_args__ = (
        ForeignKeyConstraint(
            ["org_id", "record_id"], ["records.org_id", "records.id"],
            name="fk_calculated_values_record_id_records", ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["org_id", "field_id"], ["fields.org_id", "fields.id"],
            name="fk_calculated_values_field_id_fields", ondelete="CASCADE",
        ),
        # Module-wide sort and the repair clean-up read one field's values.
        Index("ix_calculated_values_field", "org_id", "field_id"),
    )

    org_id: Mapped[UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="RESTRICT"), nullable=False, primary_key=True
    )
    record_id: Mapped[UUID] = mapped_column(primary_key=True)
    field_id: Mapped[UUID] = mapped_column(primary_key=True)
    # The JSON shape the record stores for the field's result type.
    value: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    computed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
