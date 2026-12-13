"""calculated field type, department provenance, calculated_values

Automations S1 unit U2 (spec `docs/specs/automations-calculated-fields.md` 1.1 to 1.3):
the ``calculated`` field type, the ``fields.added_by_department_id`` provenance column
with its composite department reference, and the unaudited ``calculated_values`` table
that stores one computed value per record and calculated field.

The value table gets the ``organization_rows`` RLS policy for ``slateops_app`` on
``nullif(current_setting('slateops.org_id', true), '')::uuid``, no ``FORCE``, following
the ``POLICIES`` of root ``e46611902f25``. Both cascading references let a record or
field delete remove its values with no extra code.

The two ``fields`` checks (the widened ``ck_fields_type`` and the new
``ck_fields_added_by_department_provenance``) are added by hand: autogenerate cannot
detect check constraints. Existing rows are untouched: the new column is nullable, so
every pre-U2 row keeps ``added_by_department_id IS NULL`` and passes the provenance
check, and no existing row has the new type.

Downgrade: assumes no row of type ``calculated`` and no provenance value remain (close
or remove the manager-added fields first); it does not delete them. Dropping the column
removes the provenance check with it, the type check returns to the root's list, and
dropping the table removes its policy and RLS flag.

Revision ID: c28d2ddb1bd8
Revises: 733503f8bc8c
Create Date: 2026-12-06 11:18:44.799176
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "c28d2ddb1bd8"
down_revision: str | None = "733503f8bc8c"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

FIELDS_TYPE_WITH_CALCULATED = (
    "type IN ('text', 'long_text', 'email', 'url', 'number', 'decimal', 'int', "
    "'boolean', 'date', 'datetime', 'select', 'user', 'relationship', 'calculated')"
)
FIELDS_TYPE_ROOT = (
    "type IN ('text', 'long_text', 'email', 'url', 'number', 'decimal', "
    "'int', 'boolean', 'date', 'datetime', 'select', 'user', 'relationship')"
)
ORGANIZATION_ROWS = """
CREATE POLICY organization_rows ON public.calculated_values TO slateops_app USING
    ((org_id = ( SELECT (NULLIF(current_setting('slateops.org_id'::text, true),
    ''::text))::uuid AS "nullif"))) WITH CHECK ((org_id = ( SELECT
    (NULLIF(current_setting('slateops.org_id'::text, true), ''::text))::uuid AS
    "nullif")))
"""


def upgrade() -> None:
    op.create_table(
        "calculated_values",
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("record_id", sa.Uuid(), nullable=False),
        sa.Column("field_id", sa.Uuid(), nullable=False),
        sa.Column("value", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column(
            "computed_at", sa.DateTime(timezone=True), server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "field_id"], ["fields.org_id", "fields.id"],
            name="fk_calculated_values_field_id_fields", ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "record_id"], ["records.org_id", "records.id"],
            name="fk_calculated_values_record_id_records", ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["org_id"], ["organizations.id"],
            name=op.f("fk_calculated_values_org_id_organizations"), ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint(
            "org_id", "record_id", "field_id", name=op.f("calculated_values_pkey"),
        ),
    )
    op.create_index(
        "ix_calculated_values_field", "calculated_values", ["org_id", "field_id"],
        unique=False,
    )
    op.execute("ALTER TABLE public.calculated_values ENABLE ROW LEVEL SECURITY")
    op.execute(ORGANIZATION_ROWS)
    op.add_column("fields", sa.Column("added_by_department_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "fk_fields_added_by_department_id_departments", "fields", "departments",
        ["org_id", "added_by_department_id"], ["org_id", "id"], ondelete="RESTRICT",
    )
    op.drop_constraint("ck_fields_type", "fields", type_="check")
    op.create_check_constraint("ck_fields_type", "fields", FIELDS_TYPE_WITH_CALCULATED)
    op.create_check_constraint(
        "ck_fields_added_by_department_provenance",
        "fields",
        "added_by_department_id IS NULL OR type IN ('calculated', 'relationship')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_fields_added_by_department_provenance", "fields", type_="check")
    op.drop_constraint("ck_fields_type", "fields", type_="check")
    op.create_check_constraint("ck_fields_type", "fields", FIELDS_TYPE_ROOT)
    op.drop_constraint(
        "fk_fields_added_by_department_id_departments", "fields", type_="foreignkey"
    )
    op.drop_column("fields", "added_by_department_id")
    op.drop_index("ix_calculated_values_field", table_name="calculated_values")
    op.drop_table("calculated_values")
