"""add the Important mark to Board posts

Upgrade: add ``board_posts.important`` (default no), so every post keeps its look.

Downgrade: drop the column. The marks are lost; the posts stay.

Revision ID: 7c1e5a90b2d4
Revises: 051b02d81b5c
Create Date: 2026-12-24
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = '7c1e5a90b2d4'
down_revision: str | None = '051b02d81b5c'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'board_posts',
        sa.Column('important', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    )


def downgrade() -> None:
    op.drop_column('board_posts', 'important')
