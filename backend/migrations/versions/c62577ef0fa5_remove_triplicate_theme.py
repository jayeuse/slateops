"""remove triplicate theme

Upgrade: moves organizations using ``triplicate`` to ``slate``, then replaces
``ck_workspace_profiles_theme`` so only ``slate``, ``whiteboard``, and
``stockroom`` are allowed.

Downgrade: puts the old check constraint back so ``triplicate`` is allowed
again. It does not restore the old ``triplicate`` choice for organizations
that moved to ``slate``.

Revision ID: c62577ef0fa5
Revises: b4d98e6f9fc5
Create Date: 2026-12-25 09:15:08.206669
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c62577ef0fa5"
down_revision: str | None = "b4d98e6f9fc5"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        sa.text("UPDATE public.organizations SET theme = 'slate' WHERE theme = 'triplicate'")
    )
    op.drop_constraint("ck_workspace_profiles_theme", "organizations", type_="check")
    op.create_check_constraint(
        "ck_workspace_profiles_theme",
        "organizations",
        "theme IN ('slate', 'whiteboard', 'stockroom')",
    )


def downgrade() -> None:
    # Restores the old check constraint only; does not restore the old choice.
    op.drop_constraint("ck_workspace_profiles_theme", "organizations", type_="check")
    op.create_check_constraint(
        "ck_workspace_profiles_theme",
        "organizations",
        "theme IN ('slate', 'whiteboard', 'triplicate', 'stockroom')",
    )
