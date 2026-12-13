"""automations status paths

Revision ID: b8cc0b8468b5
Revises: d4e8a1b3c7f2
Create Date: 2026-12-07 07:53:44.780751
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = 'b8cc0b8468b5'
down_revision: str | None = 'd4e8a1b3c7f2'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


_CHECKS: dict[str, tuple[str, str]] = {
    # name: (old, new)
    "ck_module_guards_kind": (
        "kind IN ('condition', 'required_when')",
        "kind IN ('condition', 'required_when', 'status_path')",
    ),
    "ck_module_guards_conditions": (
        "jsonb_typeof(conditions) = 'array' AND jsonb_array_length(conditions) BETWEEN 1 AND 10",
        "jsonb_typeof(conditions) = 'array' AND "
        "((kind = 'status_path' AND jsonb_array_length(conditions) = 0) OR "
        "(kind <> 'status_path' AND jsonb_array_length(conditions) BETWEEN 1 AND 10))",
    ),
    "ck_module_guards_required_field": (
        "(kind = 'required_when' AND required_field_id IS NOT NULL) "
        "OR (kind = 'condition' AND required_field_id IS NULL)",
        "(kind = 'required_when' AND required_field_id IS NOT NULL) "
        "OR (kind <> 'required_when' AND required_field_id IS NULL)",
    ),
}
_STATUS_PATH_CHECK = (
    "(kind = 'status_path') = (status_field_id IS NOT NULL AND moves IS NOT NULL) "
    "AND (kind <> 'status_path' OR (severity = 'refuse' "
    "AND jsonb_typeof(moves) = 'array' "
    "AND jsonb_array_length(moves) BETWEEN 1 AND 50))"
)
_ACTIVE_STATUS_PATH = "is_deleted IS FALSE AND kind = 'status_path'"


def upgrade() -> None:
    op.add_column("module_guards", sa.Column("status_field_id", sa.Uuid(), nullable=True))
    op.add_column(
        "module_guards",
        sa.Column("moves", postgresql.JSONB(none_as_null=True), nullable=True),
    )
    op.create_foreign_key(
        "fk_module_guards_status_field_id_fields",
        "module_guards",
        "fields",
        ["org_id", "status_field_id"],
        ["org_id", "id"],
        ondelete="RESTRICT",
    )
    for name, (_, new) in _CHECKS.items():
        op.drop_constraint(name, "module_guards", type_="check")
        op.create_check_constraint(name, "module_guards", new)
    op.create_check_constraint("ck_module_guards_status_path", "module_guards", _STATUS_PATH_CHECK)
    op.create_index(
        "uq_module_guards_status_path_field_active",
        "module_guards",
        ["module_id", "status_field_id"],
        unique=True,
        postgresql_where=sa.text(_ACTIVE_STATUS_PATH),
    )


def downgrade() -> None:
    # Fails while a status path row exists: delete those guards first.
    op.drop_index("uq_module_guards_status_path_field_active", table_name="module_guards")
    op.drop_constraint("ck_module_guards_status_path", "module_guards", type_="check")
    for name, (old, _) in _CHECKS.items():
        op.drop_constraint(name, "module_guards", type_="check")
        op.create_check_constraint(name, "module_guards", old)
    op.drop_constraint(
        "fk_module_guards_status_field_id_fields", "module_guards", type_="foreignkey"
    )
    op.drop_column("module_guards", "moves")
    op.drop_column("module_guards", "status_field_id")
