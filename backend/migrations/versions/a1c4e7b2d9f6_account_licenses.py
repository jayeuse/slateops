"""account licenses and license levels

The plans of the cloud (spec `docs/specs/cloud-accounts.md`, P1, P10 and P11): the license that
the server admin gave to an account, and the changed numbers of each level. Both tables belong
to the server, like `installation_licenses`: they have no `org_id` and no RLS. The API reads,
adds and changes rows; it never deletes one.

Downgrade: PostgreSQL refuses it while audit rows of the two tables exist.

Revision ID: a1c4e7b2d9f6
Revises: f3a8c9d2e5b1
Create Date: 2026-12-30 17:20:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "a1c4e7b2d9f6"
down_revision: str | None = "f3a8c9d2e5b1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLES = ("account_licenses", "license_levels")
_AUDIT_ORGANIZATION_CHECK = """org_id IS NOT NULL OR entity_type IN ('users','platform_settings',
'platform_operators','backup_policies','backup_runs','backup_export_operations',
'update_statuses','installation_licenses'{extra}) OR COALESCE((
COALESCE(NULLIF("after", 'null'::jsonb), "before") -> 'org_id' = 'null'::jsonb
AND ((entity_type = 'files' AND COALESCE(NULLIF("after", 'null'::jsonb),
"before") ->> 'purpose' = 'user_avatar') OR
(entity_type = 'in_app_notifications' AND COALESCE(NULLIF("after", 'null'::jsonb),
"before") ->> 'kind' IN ('backup-failed','part-stopped','new-release')))), false)"""


def _audit_organization_check(extra: str) -> None:
    op.drop_constraint("ck_audit_logs_organization", "audit_logs", type_="check")
    op.create_check_constraint(
        "ck_audit_logs_organization", "audit_logs", _AUDIT_ORGANIZATION_CHECK.format(extra=extra)
    )


def _common_columns() -> tuple[sa.Column[object], ...]:
    now = sa.text("now()")
    return (
        sa.Column("revision", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=now, nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=now, nullable=False),
        sa.Column("performed_by", sa.UUID(), nullable=True),
    )


def _deletion_state(table: str) -> sa.CheckConstraint:
    return sa.CheckConstraint(
        "(is_deleted AND deleted_at IS NOT NULL) OR (NOT is_deleted AND deleted_at IS NULL)",
        name=op.f(f"ck_{table}_deletion_state"),
    )


def upgrade() -> None:
    empty = sa.text("'{}'::jsonb")
    op.create_table(
        "account_licenses",
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("level", sa.String(length=20), nullable=False),
        sa.Column("starts", sa.Date(), nullable=False),
        sa.Column("ends", sa.Date(), nullable=False),
        sa.Column("own_limits", postgresql.JSONB(), server_default=empty, nullable=False),
        *_common_columns(),
        _deletion_state("account_licenses"),
        sa.CheckConstraint("level IN ('office', 'headquarters')", name="ck_account_licenses_level"),
        sa.CheckConstraint("ends >= starts", name="ck_account_licenses_dates"),
        sa.CheckConstraint(
            "jsonb_typeof(own_limits) = 'object'", name="ck_account_licenses_limits"
        ),
        sa.CheckConstraint("revision > 0", name="ck_account_licenses_revision"),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_account_licenses_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("account_licenses_pkey")),
    )
    op.create_index(
        "uq_account_licenses_user", "account_licenses", ["user_id"], unique=True,
        postgresql_where=sa.text("is_deleted IS FALSE"),
    )
    op.create_table(
        "license_levels",
        sa.Column("level", sa.String(length=20), nullable=False),
        sa.Column("limits", postgresql.JSONB(), server_default=empty, nullable=False),
        *_common_columns(),
        _deletion_state("license_levels"),
        sa.CheckConstraint(
            "level IN ('free', 'office', 'headquarters')", name="ck_license_levels_level"
        ),
        sa.CheckConstraint("jsonb_typeof(limits) = 'object'", name="ck_license_levels_limits"),
        sa.CheckConstraint("revision > 0", name="ck_license_levels_revision"),
        sa.CheckConstraint("NOT is_deleted AND deleted_at IS NULL", name="ck_license_levels_live"),
        sa.PrimaryKeyConstraint("id", name=op.f("license_levels_pkey")),
        sa.UniqueConstraint("level", name="uq_license_levels_level"),
    )
    for table in _TABLES:
        op.create_foreign_key(
            op.f(f"fk_{table}_performed_by_users"), table, "users", ["performed_by"], ["id"],
            ondelete="SET NULL",
        )
        # The installation's default privileges grant every new table full DML; narrow it.
        op.execute(f"REVOKE ALL ON TABLE public.{table} FROM slateops_app")
        op.execute(f"GRANT SELECT, INSERT, UPDATE ON TABLE public.{table} TO slateops_app")
    _audit_organization_check(",'account_licenses','license_levels'")


def downgrade() -> None:
    _audit_organization_check("")
    for table in _TABLES:
        op.drop_table(table)
