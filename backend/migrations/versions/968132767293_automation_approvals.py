"""automation approvals

Cross-department approval S8 (spec ``docs/specs/automations-approval.md`` A2):
creates ``automation_approvals`` with organization ownership, composite foreign
keys, a per-automation-and-department unique key, a fingerprint length check, and
the ``organization_rows`` RLS policy for ``slateops_app``.

Downgrade: drops ``automation_approvals`` (the table owns no other object).

Revision ID: 968132767293
Revises: a1e1a8abb7cc
Create Date: 2026-12-12 20:46:24.662535
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "968132767293"
down_revision: str | None = "a1e1a8abb7cc"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_POLICY = """
CREATE POLICY organization_rows ON public.automation_approvals TO slateops_app USING
    ((org_id = ( SELECT (NULLIF(current_setting('slateops.org_id'::text, true),
    ''::text))::uuid AS "nullif"))) WITH CHECK ((org_id = ( SELECT
    (NULLIF(current_setting('slateops.org_id'::text, true), ''::text))::uuid AS
    "nullif")))
"""


def upgrade() -> None:
    op.create_table(
        "automation_approvals",
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("automation_id", sa.UUID(), nullable=False),
        sa.Column("department_id", sa.UUID(), nullable=False),
        sa.Column("fingerprint", sa.String(length=64), nullable=False),
        sa.Column("approved_by", sa.UUID(), nullable=False),
        sa.Column(
            "approved_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("performed_by", sa.UUID(), nullable=True),
        sa.CheckConstraint(
            "(is_deleted AND deleted_at IS NOT NULL) OR (NOT is_deleted AND deleted_at IS NULL)",
            name="ck_automation_approvals_deletion_state",
        ),
        sa.CheckConstraint(
            "char_length(fingerprint) = 64",
            name="ck_automation_approvals_fingerprint",
        ),
        sa.ForeignKeyConstraint(
            ["approved_by"],
            ["users.id"],
            name=op.f("fk_automation_approvals_approved_by_users"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "automation_id"],
            ["automations.org_id", "automations.id"],
            name="fk_automation_approvals_automation_id_automations",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "department_id"],
            ["departments.org_id", "departments.id"],
            name="fk_automation_approvals_department_id_departments",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id"],
            ["organizations.id"],
            name=op.f("fk_automation_approvals_org_id_organizations"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["performed_by"],
            ["users.id"],
            name=op.f("fk_automation_approvals_performed_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("automation_approvals_pkey")),
        sa.UniqueConstraint(
            "org_id",
            "automation_id",
            "department_id",
            name="uq_automation_approvals_automation_department",
        ),
        sa.UniqueConstraint("org_id", "id", name="uq_automation_approvals_org_id_id"),
    )
    op.create_index(
        "ix_automation_approvals_department",
        "automation_approvals",
        ["org_id", "department_id"],
        unique=False,
    )
    op.execute("ALTER TABLE public.automation_approvals ENABLE ROW LEVEL SECURITY")
    op.execute(_POLICY)


def downgrade() -> None:
    op.drop_index("ix_automation_approvals_department", table_name="automation_approvals")
    op.drop_table("automation_approvals")
