"""organization session end markers and former member columns

Upgrade: adds ``identity_sessions.ended_org_ids`` (``uuid[] NOT NULL DEFAULT '{}'``)
so an organization can end a sign-in for itself without ending access to other
organizations, and adds nullable ``memberships.former_email`` and
``memberships.former_name`` to record the values an organization saw when removing
a member in cloud mode.

Both tables have table-level grants and no RLS, so no grant or policy is added.
The revision changes no ``audit_logs`` row (K36). PostgreSQL adds nullable columns
and a constant default without rewriting rows.

Downgrade: drops ``memberships.former_name``, ``memberships.former_email``, and
``identity_sessions.ended_org_ids``. Values stored in those columns are lost.

Revision ID: f3a8c9d2e5b1
Revises: e7b9c2d4a8f1
Create Date: 2026-12-30 15:45:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "f3a8c9d2e5b1"
down_revision: str | None = "e7b9c2d4a8f1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "identity_sessions",
        sa.Column(
            "ended_org_ids",
            postgresql.ARRAY(postgresql.UUID(as_uuid=True)),
            server_default=sa.text("'{}'::uuid[]"),
            nullable=False,
        ),
    )
    op.add_column(
        "memberships",
        sa.Column("former_email", sa.String(length=320), nullable=True),
    )
    op.add_column(
        "memberships",
        sa.Column("former_name", sa.String(length=200), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("memberships", "former_name")
    op.drop_column("memberships", "former_email")
    op.drop_column("identity_sessions", "ended_org_ids")
