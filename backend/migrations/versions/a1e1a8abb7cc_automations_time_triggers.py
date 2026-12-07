"""automations time triggers

Revision ID: a1e1a8abb7cc
Revises: b8cc0b8468b5
Create Date: 2026-12-07 07:57:25.965152
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "a1e1a8abb7cc"
down_revision: str | None = "b8cc0b8468b5"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


_POLICY = """
CREATE POLICY organization_rows ON public.automation_date_marks TO slateops_app USING
    ((org_id = ( SELECT (NULLIF(current_setting('slateops.org_id'::text, true),
    ''::text))::uuid AS "nullif"))) WITH CHECK ((org_id = ( SELECT
    (NULLIF(current_setting('slateops.org_id'::text, true), ''::text))::uuid AS
    "nullif")))
"""

# (table, name): (old, new). An old value of None marks a check this revision adds.
_CHECKS: dict[tuple[str, str], tuple[str | None, str]] = {
    ("automations", "ck_automations_when_kind"): (
        "when_kind IN ('record-created', 'field-changed', 'threshold-crossed')",
        "when_kind IN ('record-created', 'field-changed', 'threshold-crossed', "
        "'date-reached', 'schedule')",
    ),
    ("automations", "ck_automations_when_shape"): (
        "(when_kind = 'record-created' AND when_field_id IS NULL "
        "AND when_condition IS NULL) OR "
        "(when_kind = 'field-changed' AND when_condition IS NULL) OR "
        "(when_kind = 'threshold-crossed' AND when_field_id IS NOT NULL "
        "AND jsonb_typeof(when_condition) = 'object')",
        "(when_kind = 'record-created' AND when_field_id IS NULL "
        "AND when_condition IS NULL AND when_offset_days IS NULL "
        "AND schedule IS NULL) OR "
        "(when_kind = 'field-changed' AND when_condition IS NULL "
        "AND when_offset_days IS NULL AND schedule IS NULL) OR "
        "(when_kind = 'threshold-crossed' AND when_field_id IS NOT NULL "
        "AND when_condition IS NOT NULL AND jsonb_typeof(when_condition) = 'object' "
        "AND when_offset_days IS NULL AND schedule IS NULL) OR "
        "(when_kind = 'date-reached' AND when_field_id IS NOT NULL "
        "AND when_offset_days IS NOT NULL AND when_condition IS NULL "
        "AND schedule IS NULL) OR "
        "(when_kind = 'schedule' AND when_field_id IS NULL AND when_condition IS NULL "
        "AND when_offset_days IS NULL AND schedule IS NOT NULL "
        "AND jsonb_typeof(schedule) = 'object')",
    ),
    ("automations", "ck_automations_when_offset"): (
        None,
        "when_offset_days BETWEEN -365 AND 365",
    ),
    ("automations", "ck_automations_schedule_conditions"): (
        None,
        "when_kind <> 'schedule' OR jsonb_array_length(conditions) = 0",
    ),
    ("record_trigger_events", "ck_record_trigger_events_kind"): (
        "event_kind IN ('record-created', 'field-changed', 'schedule')",
        "event_kind IN ('record-created', 'field-changed', 'schedule', "
        "'daily-check', 'date-reached', 'rule-schedule')",
    ),
    ("record_trigger_events", "ck_record_trigger_events_subject"): (
        "(event_kind = 'schedule' AND scheduled_trigger_id IS NOT NULL) OR "
        "(event_kind IN ('record-created', 'field-changed') "
        "AND scheduled_trigger_id IS NULL AND record_id IS NOT NULL)",
        "(event_kind = 'schedule' AND scheduled_trigger_id IS NOT NULL "
        "AND automation_id IS NULL) OR "
        "(event_kind IN ('record-created', 'field-changed') "
        "AND scheduled_trigger_id IS NULL AND automation_id IS NULL "
        "AND record_id IS NOT NULL) OR "
        "(event_kind = 'date-reached' AND scheduled_trigger_id IS NULL "
        "AND automation_id IS NOT NULL AND record_id IS NOT NULL) OR "
        "(event_kind = 'rule-schedule' AND scheduled_trigger_id IS NULL "
        "AND automation_id IS NOT NULL AND record_id IS NULL) OR "
        "(event_kind = 'daily-check' AND scheduled_trigger_id IS NULL "
        "AND automation_id IS NULL AND record_id IS NULL)",
    ),
    ("record_trigger_events", "ck_record_trigger_events_schedule_progress"): (
        "(event_kind = 'schedule') OR (schedule_upper_record_id IS NULL "
        "AND schedule_cursor_record_id IS NULL AND schedule_matched_count = 0 "
        "AND schedule_action_count = 0)",
        "event_kind IN ('schedule', 'daily-check') OR (schedule_upper_record_id IS NULL "
        "AND schedule_cursor_record_id IS NULL AND schedule_matched_count = 0 "
        "AND schedule_action_count = 0)",
    ),
}


def upgrade() -> None:
    op.create_table(
        "automation_date_marks",
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("automation_id", sa.Uuid(), nullable=False),
        sa.Column("record_id", sa.Uuid(), nullable=False),
        sa.Column("target_on", sa.Date(), nullable=False),
        sa.Column(
            "marked_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "automation_id"],
            ["automations.org_id", "automations.id"],
            name="fk_automation_date_marks_automation_id_automations",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "record_id"],
            ["records.org_id", "records.id"],
            name="fk_automation_date_marks_record_id_records",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["org_id"],
            ["organizations.id"],
            name=op.f("fk_automation_date_marks_org_id_organizations"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint(
            "org_id", "automation_id", "record_id", name=op.f("automation_date_marks_pkey")
        ),
    )
    op.create_index(
        "ix_automation_date_marks_record",
        "automation_date_marks",
        ["org_id", "record_id"],
        unique=False,
    )
    op.alter_column("automation_runs", "record_id", existing_type=sa.UUID(), nullable=True)
    op.add_column("automations", sa.Column("when_offset_days", sa.Integer(), nullable=True))
    op.add_column(
        "automations",
        sa.Column(
            "schedule", postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), nullable=True
        ),
    )
    op.create_index(
        "ix_automations_time_active",
        "automations",
        ["org_id", "module_id"],
        unique=False,
        postgresql_where=sa.text(
            "is_deleted IS FALSE AND enabled AND when_kind IN ('date-reached', 'schedule')"
        ),
    )
    op.add_column("record_trigger_events", sa.Column("automation_id", sa.UUID(), nullable=True))
    for (table, name), (old, new) in _CHECKS.items():
        if old is not None:
            op.drop_constraint(name, table, type_="check")
        op.create_check_constraint(name, table, new)
    op.execute("ALTER TABLE public.automation_date_marks ENABLE ROW LEVEL SECURITY")
    op.execute(_POLICY)


def downgrade() -> None:
    # Fails while a time rule, time event or scheduled run exists: delete those first.
    for (table, name), (old, _) in _CHECKS.items():
        op.drop_constraint(name, table, type_="check")
        if old is not None:
            op.create_check_constraint(name, table, old)
    op.drop_column("record_trigger_events", "automation_id")
    op.drop_index(
        "ix_automations_time_active",
        table_name="automations",
        postgresql_where=sa.text(
            "is_deleted IS FALSE AND enabled AND when_kind IN ('date-reached', 'schedule')"
        ),
    )
    op.drop_column("automations", "schedule")
    op.drop_column("automations", "when_offset_days")
    op.alter_column("automation_runs", "record_id", existing_type=sa.UUID(), nullable=False)
    op.drop_index("ix_automation_date_marks_record", table_name="automation_date_marks")
    op.drop_table("automation_date_marks")
