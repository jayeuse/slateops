"""organization pause

The server admin can pause an organization (spec `docs/specs/cloud-accounts.md`, O8). Two nullable
columns on `organizations`; both are set or both are empty.

Revision ID: b2d5f8c3e1a7
Revises: a1c4e7b2d9f6
Create Date: 2026-12-30 20:10:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "b2d5f8c3e1a7"
down_revision: str | None = "a1c4e7b2d9f6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "organizations", sa.Column("paused_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "organizations", sa.Column("pause_reason", sa.String(length=500), nullable=True)
    )
    op.create_check_constraint(
        "ck_workspace_profiles_pause",
        "organizations",
        "(paused_at IS NULL) = (pause_reason IS NULL)",
    )


def downgrade() -> None:
    op.drop_constraint("ck_workspace_profiles_pause", "organizations", type_="check")
    op.drop_column("organizations", "pause_reason")
    op.drop_column("organizations", "paused_at")
