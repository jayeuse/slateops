"""module_guards table for synchronous save guards

Automations S3 unit U11 (spec `docs/specs/automations-calculated-fields.md` 1.5, 5):
creates ``module_guards`` with organization ownership, composite foreign keys to
``modules``, ``departments``, and ``fields``, soft-delete and domain check constraints,
partial indexes on active rows, and the ``organization_rows`` RLS policy for
``slateops_app``.

Downgrade: drops ``module_guards``, its indexes, and its RLS policy. Assumes any guard
rows may be dropped when reverting S3.

Revision ID: 9a4f2c8e1b0d
Revises: c28d2ddb1bd8
Create Date: 2026-12-06 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "9a4f2c8e1b0d"
down_revision: str | None = "c28d2ddb1bd8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ORGANIZATION_ROWS = """
CREATE POLICY organization_rows ON public.module_guards TO slateops_app USING
    ((org_id = ( SELECT (NULLIF(current_setting('slateops.org_id'::text, true),
    ''::text))::uuid AS "nullif"))) WITH CHECK ((org_id = ( SELECT
    (NULLIF(current_setting('slateops.org_id'::text, true), ''::text))::uuid AS
    "nullif")))
"""


def upgrade() -> None:
    op.create_table(
        "module_guards",
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("module_id", sa.UUID(), nullable=False),
        sa.Column("added_by_department_id", sa.UUID(), nullable=True),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("kind", sa.String(length=20), nullable=False),
        sa.Column("severity", sa.String(length=10), nullable=False),
        sa.Column("match", sa.String(length=3), server_default=sa.text("'all'"), nullable=False),
        sa.Column("conditions", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("required_field_id", sa.UUID(), nullable=True),
        sa.Column("message", sa.String(length=200), nullable=False),
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("repair", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("position", sa.Integer(), server_default=sa.text("0"), nullable=False),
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
            name="ck_module_guards_deletion_state",
        ),
        sa.CheckConstraint(
            "length(btrim(name)) > 0 AND char_length(name) <= 120",
            name="ck_module_guards_name",
        ),
        sa.CheckConstraint(
            "kind IN ('condition', 'required_when')",
            name="ck_module_guards_kind",
        ),
        sa.CheckConstraint(
            "severity IN ('refuse', 'warn')",
            name="ck_module_guards_severity",
        ),
        sa.CheckConstraint(
            "match IN ('all', 'any')",
            name="ck_module_guards_match",
        ),
        sa.CheckConstraint(
            "jsonb_typeof(conditions) = 'array' "
            "AND jsonb_array_length(conditions) BETWEEN 1 AND 10",
            name="ck_module_guards_conditions",
        ),
        sa.CheckConstraint(
            "(kind = 'required_when' AND required_field_id IS NOT NULL) "
            "OR (kind = 'condition' AND required_field_id IS NULL)",
            name="ck_module_guards_required_field",
        ),
        sa.CheckConstraint(
            "length(btrim(message)) > 0 AND char_length(message) <= 200",
            name="ck_module_guards_message",
        ),
        sa.CheckConstraint(
            "repair IS NULL OR enabled IS FALSE",
            name="ck_module_guards_repair_disabled",
        ),
        sa.CheckConstraint(
            "position >= 0",
            name="ck_module_guards_position_nonnegative",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "added_by_department_id"],
            ["departments.org_id", "departments.id"],
            name="fk_module_guards_added_by_department_id_departments",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "module_id"],
            ["modules.org_id", "modules.id"],
            name="fk_module_guards_module_id_modules",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id"],
            ["organizations.id"],
            name=op.f("fk_module_guards_org_id_organizations"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["performed_by"],
            ["users.id"],
            name=op.f("fk_module_guards_performed_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "required_field_id"],
            ["fields.org_id", "fields.id"],
            name="fk_module_guards_required_field_id_fields",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("module_guards_pkey")),
        sa.UniqueConstraint("org_id", "id", name="uq_module_guards_org_id_id"),
    )
    op.create_index(
        "ix_module_guards_module_active",
        "module_guards",
        ["org_id", "module_id"],
        unique=False,
        postgresql_where=sa.text("is_deleted IS FALSE"),
    )
    op.create_index(
        "ix_module_guards_org_active",
        "module_guards",
        ["org_id", "enabled"],
        unique=False,
        postgresql_where=sa.text("is_deleted IS FALSE"),
    )
    op.create_index(
        "uq_module_guards_module_name_active",
        "module_guards",
        ["module_id", "name"],
        unique=True,
        postgresql_where=sa.text("is_deleted IS FALSE"),
    )
    op.execute("ALTER TABLE public.module_guards ENABLE ROW LEVEL SECURITY")
    op.execute(ORGANIZATION_ROWS)


def downgrade() -> None:
    op.drop_index("uq_module_guards_module_name_active", table_name="module_guards")
    op.drop_index("ix_module_guards_org_active", table_name="module_guards")
    op.drop_index("ix_module_guards_module_active", table_name="module_guards")
    op.drop_table("module_guards")
