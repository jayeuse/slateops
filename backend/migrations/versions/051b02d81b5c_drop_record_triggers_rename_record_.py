"""drop record triggers and test runs, rename record_trigger_events to record_events

The trigger feature is gone (decisions D-T1, D-T4, D-T7): nobody uses the
system in production, so the trigger tables go with their rows. Only old
audit rows keep trigger labels (D-T11). The shared queue keeps its data and
is renamed to ``record_events``: a rename is metadata only in PostgreSQL, so
rows, RLS policies, grants, and storage parameters follow it.

Upgrade:
- drop ``record_trigger_runs``, ``record_trigger_conditions``,
  ``record_trigger_actions``, then ``record_triggers`` (children first);
- delete ``sandbox_bindings`` rows of kind ``trigger``, drop the
  ``trigger_id`` column with its foreign key and unique, and tighten the kind
  and exactly-one-target checks;
- rename ``record_trigger_events`` to ``record_events``, drop the
  ``scheduled_trigger_id`` column (drained schedules finished through the
  automation path), and rename its constraints and indexes;
- point ``automation_runs.event_id`` at ``record_events``;
- remap the ``record_triggers`` health signal row to ``automations`` and
  tighten the signal key check;
- drop ``sandbox_test_runs`` (the removed Sandbox Test view).

Downgrade: renames the queue, the health key, and the automation_runs key
back and recreates the dropped tables and columns empty. It does not restore
deleted trigger rows, bindings, or test runs.

Revision ID: 051b02d81b5c
Revises: 19c98a14fa93
Create Date: 2026-12-13
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = '051b02d81b5c'
down_revision: str | None = '19c98a14fa93'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


_QUEUE_RENAMES = (
    ("record_trigger_events_pkey", "record_events_pkey"),
    ("uq_record_trigger_events_org_id_id", "uq_record_events_org_id_id"),
    ("uq_record_trigger_events_schedule_key", "uq_record_events_schedule_key"),
    ("fk_record_trigger_events_record_id_records", "fk_record_events_record_id_records"),
    ("fk_record_trigger_events_module_id_modules", "fk_record_events_module_id_modules"),
    (
        "fk_record_trigger_events_root_event_id_record_trigger_events",
        "fk_record_events_root_event_id_record_events",
    ),
    (
        "fk_record_trigger_events_org_id_organizations",
        "fk_record_events_org_id_organizations",
    ),
    (
        "fk_record_trigger_events_performed_by_users",
        "fk_record_events_performed_by_users",
    ),
    ("ck_record_trigger_events_depth", "ck_record_events_depth"),
    ("ck_record_trigger_events_budget", "ck_record_events_budget"),
    ("ck_record_trigger_events_attempt_count", "ck_record_events_attempt_count"),
    ("ck_record_trigger_events_kind", "ck_record_events_kind"),
    ("ck_record_trigger_events_state", "ck_record_events_state"),
    ("ck_record_trigger_events_root_depth", "ck_record_events_root_depth"),
    ("ck_record_trigger_events_lease", "ck_record_events_lease"),
    ("ck_record_trigger_events_schedule_progress", "ck_record_events_schedule_progress"),
    ("ck_record_trigger_events_deletion_state", "ck_record_events_deletion_state"),
)

_QUEUE_INDEX_RENAMES = (
    ("ix_record_trigger_events_due", "ix_record_events_due"),
    ("ix_record_trigger_events_module_id", "ix_record_events_module_id"),
    ("ix_record_trigger_events_record_id", "ix_record_events_record_id"),
    ("ix_record_trigger_events_root_event_id", "ix_record_events_root_event_id"),
)

_NEW_SUBJECT_CHECK = (
    "(event_kind = 'schedule' AND automation_id IS NULL) OR "
    "(event_kind IN ('record-created', 'field-changed') "
    "AND automation_id IS NULL AND record_id IS NOT NULL) OR "
    "(event_kind = 'date-reached' AND automation_id IS NOT NULL "
    "AND record_id IS NOT NULL) OR "
    "(event_kind = 'rule-schedule' AND automation_id IS NOT NULL "
    "AND record_id IS NULL) OR "
    "(event_kind = 'daily-check' AND automation_id IS NULL AND record_id IS NULL)"
)

_OLD_SUBJECT_CHECK = (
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
    "AND automation_id IS NULL AND record_id IS NULL)"
)

_NEW_SIGNAL_KEYS = (
    "'automations','report_scheduling','comms_jobs','provider_signout',"
    "'email_failed','email_accepted'"
)
_OLD_SIGNAL_KEYS = (
    "'record_triggers','report_scheduling','comms_jobs','provider_signout',"
    "'email_failed','email_accepted'"
)

_OLD_BINDINGS_KIND = "kind IN ('department', 'module', 'field', 'relationship', 'trigger')"
_NEW_BINDINGS_KIND = "kind IN ('department', 'module', 'field', 'relationship')"
_OLD_BINDINGS_TARGET = (
    "(kind = 'department' AND department_id IS NOT NULL "
    "AND module_id IS NULL AND field_id IS NULL AND trigger_id IS NULL) "
    "OR (kind = 'module' AND department_id IS NULL "
    "AND module_id IS NOT NULL AND field_id IS NULL AND trigger_id IS NULL) "
    "OR (kind IN ('field', 'relationship') AND department_id IS NULL "
    "AND module_id IS NULL AND field_id IS NOT NULL AND trigger_id IS NULL) "
    "OR (kind = 'trigger' AND department_id IS NULL "
    "AND module_id IS NULL AND field_id IS NULL AND trigger_id IS NOT NULL)"
)
_NEW_BINDINGS_TARGET = (
    "(kind = 'department' AND department_id IS NOT NULL "
    "AND module_id IS NULL AND field_id IS NULL) "
    "OR (kind = 'module' AND department_id IS NULL "
    "AND module_id IS NOT NULL AND field_id IS NULL) "
    "OR (kind IN ('field', 'relationship') AND department_id IS NULL "
    "AND module_id IS NULL AND field_id IS NOT NULL)"
)


def upgrade() -> None:
    # Children first: runs reference both events and triggers, conditions and
    # actions reference triggers.
    op.drop_table("record_trigger_runs")
    op.drop_table("record_trigger_conditions")
    op.drop_table("record_trigger_actions")
    # Bindings of kind 'trigger' die with the feature; nothing converts them (D-T1).
    op.execute(sa.text("DELETE FROM public.sandbox_bindings WHERE kind = 'trigger'"))
    op.drop_constraint(
        "fk_sandbox_bindings_trigger_id_record_triggers",
        "sandbox_bindings",
        type_="foreignkey",
    )
    op.drop_constraint("uq_sandbox_bindings_trigger_id", "sandbox_bindings", type_="unique")
    op.drop_column("sandbox_bindings", "trigger_id")
    # Dropping the column also drops the table constraints that involve it; the
    # conditional drops keep the migration exact on a server that does not.
    op.execute(
        sa.text(
            "ALTER TABLE public.sandbox_bindings "
            "DROP CONSTRAINT IF EXISTS ck_sandbox_bindings_kind"
        )
    )
    op.create_check_constraint(
        "ck_sandbox_bindings_kind", "sandbox_bindings", _NEW_BINDINGS_KIND
    )
    op.execute(
        sa.text(
            "ALTER TABLE public.sandbox_bindings "
            "DROP CONSTRAINT IF EXISTS ck_sandbox_bindings_exactly_one_live_target"
        )
    )
    op.create_check_constraint(
        "ck_sandbox_bindings_exactly_one_live_target",
        "sandbox_bindings",
        _NEW_BINDINGS_TARGET,
    )
    op.drop_constraint(
        "fk_automation_runs_event_id_record_trigger_events",
        "automation_runs",
        type_="foreignkey",
    )
    op.drop_constraint(
        "ck_record_trigger_events_subject", "record_trigger_events", type_="check"
    )
    op.drop_index(
        "ix_record_trigger_events_scheduled_trigger_id", table_name="record_trigger_events"
    )
    op.drop_constraint(
        "fk_record_trigger_events_scheduled_trigger_id_record_triggers",
        "record_trigger_events",
        type_="foreignkey",
    )
    op.drop_table("record_triggers")
    # The queue keeps its rows (D-T7): rename, then drop the drained schedule column.
    op.execute(sa.text("ALTER TABLE public.record_trigger_events RENAME TO record_events"))
    op.drop_column("record_events", "scheduled_trigger_id")
    for old, new in _QUEUE_RENAMES:
        op.execute(sa.text(f"ALTER TABLE public.record_events RENAME CONSTRAINT {old} TO {new}"))
    op.create_check_constraint("ck_record_events_subject", "record_events", _NEW_SUBJECT_CHECK)
    for old, new in _QUEUE_INDEX_RENAMES:
        op.execute(sa.text(f"ALTER INDEX public.{old} RENAME TO {new}"))
    op.create_foreign_key(
        "fk_automation_runs_event_id_record_events",
        "automation_runs",
        "record_events",
        ["org_id", "event_id"],
        ["org_id", "id"],
        ondelete="RESTRICT",
    )
    # The worker reports under its new key (D-T8).
    op.drop_constraint("ck_system_health_signals_key", "system_health_signals", type_="check")
    op.execute(
        sa.text(
            "UPDATE public.system_health_signals "
            "SET key = 'automations' WHERE key = 'record_triggers'"
        )
    )
    op.create_check_constraint(
        "ck_system_health_signals_key", "system_health_signals", f"key IN ({_NEW_SIGNAL_KEYS})"
    )
    op.drop_table("sandbox_test_runs")


def downgrade() -> None:
    op.drop_constraint("ck_system_health_signals_key", "system_health_signals", type_="check")
    op.execute(
        sa.text(
            "UPDATE public.system_health_signals "
            "SET key = 'record_triggers' WHERE key = 'automations'"
        )
    )
    op.create_check_constraint(
        "ck_system_health_signals_key", "system_health_signals", f"key IN ({_OLD_SIGNAL_KEYS})"
    )
    op.drop_constraint(
        "fk_automation_runs_event_id_record_events", "automation_runs", type_="foreignkey"
    )
    for old, new in _QUEUE_INDEX_RENAMES:
        op.execute(sa.text(f"ALTER INDEX public.{new} RENAME TO {old}"))
    op.drop_constraint("ck_record_events_subject", "record_events", type_="check")
    for old, new in _QUEUE_RENAMES:
        op.execute(sa.text(f"ALTER TABLE public.record_events RENAME CONSTRAINT {new} TO {old}"))
    op.add_column("record_events", sa.Column("scheduled_trigger_id", sa.UUID(), nullable=True))
    op.create_index(
        "ix_record_trigger_events_scheduled_trigger_id",
        "record_events",
        ["scheduled_trigger_id"],
        unique=False,
    )
    op.execute(sa.text("ALTER TABLE public.record_events RENAME TO record_trigger_events"))
    op.create_check_constraint(
        "ck_record_trigger_events_subject", "record_trigger_events", _OLD_SUBJECT_CHECK
    )
    op.create_foreign_key(
        "fk_automation_runs_event_id_record_trigger_events",
        "automation_runs",
        "record_trigger_events",
        ["org_id", "event_id"],
        ["org_id", "id"],
        ondelete="RESTRICT",
    )
    _recreate_trigger_tables()
    op.add_column("sandbox_bindings", sa.Column("trigger_id", sa.UUID(), nullable=True))
    op.drop_constraint("ck_sandbox_bindings_kind", "sandbox_bindings", type_="check")
    op.create_check_constraint(
        "ck_sandbox_bindings_kind", "sandbox_bindings", _OLD_BINDINGS_KIND
    )
    op.drop_constraint(
        "ck_sandbox_bindings_exactly_one_live_target", "sandbox_bindings", type_="check"
    )
    op.create_check_constraint(
        "ck_sandbox_bindings_exactly_one_live_target",
        "sandbox_bindings",
        _OLD_BINDINGS_TARGET,
    )
    op.create_foreign_key(
        "fk_sandbox_bindings_trigger_id_record_triggers",
        "sandbox_bindings",
        "record_triggers",
        ["org_id", "trigger_id"],
        ["org_id", "id"],
        ondelete="RESTRICT",
    )
    op.create_unique_constraint(
        "uq_sandbox_bindings_trigger_id", "sandbox_bindings", ["org_id", "trigger_id"]
    )


def _recreate_trigger_tables() -> None:
    """Recreate the dropped trigger and test-run tables empty (no data restored)."""

    _create_record_triggers()
    _create_record_trigger_conditions()
    _create_record_trigger_actions()
    _create_record_trigger_runs()
    _create_sandbox_test_runs()
    for table in (
        "record_triggers",
        "record_trigger_conditions",
        "record_trigger_actions",
        "record_trigger_runs",
        "sandbox_test_runs",
    ):
        op.execute(sa.text(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY"))
        op.execute(
            sa.text(
                f"CREATE POLICY organization_rows ON public.{table} TO slateops_app USING "
                "((org_id = ( SELECT (NULLIF(current_setting('slateops.org_id'::text, "
                "true), ''::text))::uuid AS \"nullif\"))) WITH CHECK ((org_id = ( SELECT "
                "(NULLIF(current_setting('slateops.org_id'::text, true), ''::text))::uuid "
                "AS \"nullif\")))"
            )
        )
        op.execute(
            sa.text(
                f"GRANT SELECT, INSERT, DELETE, UPDATE ON TABLE public.{table} "
                "TO slateops_app"
            )
        )


def _create_record_triggers() -> None:
    op.create_table(
        "record_triggers",
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("publication_id", sa.UUID(), nullable=False),
        sa.Column("published_version_id", sa.UUID(), nullable=False),
        sa.Column("publisher_id", sa.UUID(), nullable=False),
        sa.Column("module_id", sa.UUID(), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("priority", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("execution_position", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("event_kind", sa.String(length=24), nullable=False),
        sa.Column("trigger_field_id", sa.UUID(), nullable=True),
        sa.Column("trigger_operator", sa.String(length=2), nullable=True),
        sa.Column("trigger_value_kind", sa.String(length=16), nullable=True),
        sa.Column("trigger_literal_value", postgresql.JSONB(), nullable=True),
        sa.Column("trigger_value_field_id", sa.UUID(), nullable=True),
        sa.Column("schedule_frequency", sa.String(length=8), nullable=True),
        sa.Column("schedule_time", sa.String(length=5), nullable=True),
        sa.Column("schedule_weekday", sa.Integer(), nullable=True),
        sa.Column("workspace_timezone", sa.String(length=64), nullable=False),
        sa.Column("condition_operator", sa.String(length=3), nullable=False, server_default="all"),
        sa.Column("suspended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("suspension_reason", sa.String(length=240), nullable=True),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("performed_by", sa.UUID(), nullable=True),
        sa.CheckConstraint(
            "event_kind IN ('record-created', 'field-changed', 'threshold-crossed', "
            "'schedule')",
            name="ck_record_triggers_event_kind",
        ),
        sa.CheckConstraint(
            "priority >= -10000 AND priority <= 10000", name="ck_record_triggers_priority"
        ),
        sa.CheckConstraint("execution_position >= 0", name="ck_record_triggers_execution_position"),
        sa.CheckConstraint(
            "condition_operator IN ('all', 'any')", name="ck_record_triggers_condition_operator"
        ),
        sa.CheckConstraint(
            "trigger_value_kind IS NULL OR trigger_value_kind IN ('literal', "
            "'field-reference')",
            name="ck_record_triggers_trigger_value_kind",
        ),
        sa.CheckConstraint(
            "(is_deleted AND deleted_at IS NOT NULL) OR (NOT is_deleted AND deleted_at IS NULL)",
            name="ck_record_triggers_deletion_state",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "publication_id"],
            ["sandbox_publications.org_id", "sandbox_publications.id"],
            name="fk_record_triggers_publication_id_sandbox_publications", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "published_version_id"],
            ["sandbox_versions.org_id", "sandbox_versions.id"],
            name="fk_record_triggers_published_version_id_sandbox_versions", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "module_id"], ["modules.org_id", "modules.id"],
            name="fk_record_triggers_module_id_modules", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "trigger_field_id"], ["fields.org_id", "fields.id"],
            name="fk_record_triggers_trigger_field_id_fields", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "trigger_value_field_id"], ["fields.org_id", "fields.id"],
            name="fk_record_triggers_trigger_value_field_id_fields", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id"], ["organizations.id"],
            name="fk_record_triggers_org_id_organizations", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["performed_by"], ["users.id"],
            name="fk_record_triggers_performed_by_users", ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name="record_triggers_pkey"),
        sa.UniqueConstraint("org_id", "id", name="uq_record_triggers_org_id_id"),
    )
    op.create_foreign_key(
        "fk_record_triggers_publisher_id_users",
        "record_triggers",
        "users",
        ["publisher_id"],
        ["id"],
        ondelete="RESTRICT",
        use_alter=True,
    )
    op.create_index("ix_record_triggers_module", "record_triggers", ["module_id", "is_deleted"])
    for column in (
        "publication_id",
        "published_version_id",
        "publisher_id",
        "trigger_field_id",
        "trigger_value_field_id",
    ):
        op.create_index(f"ix_record_triggers_{column}", "record_triggers", [column])
    op.create_foreign_key(
        "fk_record_trigger_events_scheduled_trigger_id_record_triggers",
        "record_trigger_events",
        "record_triggers",
        ["org_id", "scheduled_trigger_id"],
        ["org_id", "id"],
        ondelete="RESTRICT",
    )


def _create_record_trigger_conditions() -> None:
    op.create_table(
        "record_trigger_conditions",
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("trigger_id", sa.UUID(), nullable=False),
        sa.Column("field_id", sa.UUID(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("operator", sa.String(length=2), nullable=False),
        sa.Column("value_kind", sa.String(length=16), nullable=False),
        sa.Column("literal_value", postgresql.JSONB(), nullable=True),
        sa.Column("value_field_id", sa.UUID(), nullable=True),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("performed_by", sa.UUID(), nullable=True),
        sa.CheckConstraint(
            "operator IN ('>', '>=', '<', '<=', '=', '!=')",
            name="ck_record_trigger_conditions_operator",
        ),
        sa.CheckConstraint("position >= 0", name="ck_record_trigger_conditions_position"),
        sa.CheckConstraint(
            "value_kind IN ('literal', 'field-reference')",
            name="ck_record_trigger_conditions_value_kind",
        ),
        sa.CheckConstraint(
            "(is_deleted AND deleted_at IS NOT NULL) OR (NOT is_deleted AND deleted_at IS NULL)",
            name="ck_record_trigger_conditions_deletion_state",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "trigger_id"], ["record_triggers.org_id", "record_triggers.id"],
            name="fk_record_trigger_conditions_trigger_id_record_triggers", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "field_id"], ["fields.org_id", "fields.id"],
            name="fk_record_trigger_conditions_field_id_fields", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "value_field_id"], ["fields.org_id", "fields.id"],
            name="fk_record_trigger_conditions_value_field_id_fields", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id"], ["organizations.id"],
            name="fk_record_trigger_conditions_org_id_organizations", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["performed_by"], ["users.id"],
            name="fk_record_trigger_conditions_performed_by_users", ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name="record_trigger_conditions_pkey"),
        sa.UniqueConstraint("org_id", "id", name="uq_record_trigger_conditions_org_id_id"),
    )
    op.create_index(
        "ix_record_trigger_conditions_trigger_id", "record_trigger_conditions", ["trigger_id"]
    )
    op.create_index(
        "ix_record_trigger_conditions_field_id", "record_trigger_conditions", ["field_id"]
    )
    op.create_index(
        "ix_record_trigger_conditions_value_field_id",
        "record_trigger_conditions",
        ["value_field_id"],
    )
    op.create_index(
        "uq_record_trigger_conditions_position_active",
        "record_trigger_conditions",
        ["trigger_id", "position"],
        unique=True,
        postgresql_where=sa.text("is_deleted IS FALSE"),
    )


def _create_record_trigger_actions() -> None:
    op.create_table(
        "record_trigger_actions",
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("trigger_id", sa.UUID(), nullable=False),
        sa.Column("target_field_id", sa.UUID(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(length=24), nullable=False, server_default="set-field"),
        sa.Column("value_kind", sa.String(length=16), nullable=False),
        sa.Column("literal_value", postgresql.JSONB(), nullable=True),
        sa.Column("value_field_id", sa.UUID(), nullable=True),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("performed_by", sa.UUID(), nullable=True),
        sa.CheckConstraint("kind = 'set-field'", name="ck_record_trigger_actions_supported_kind"),
        sa.CheckConstraint("position >= 0", name="ck_record_trigger_actions_position"),
        sa.CheckConstraint(
            "value_kind IN ('literal', 'field-reference')",
            name="ck_record_trigger_actions_value_kind",
        ),
        sa.CheckConstraint(
            "(is_deleted AND deleted_at IS NOT NULL) OR (NOT is_deleted AND deleted_at IS NULL)",
            name="ck_record_trigger_actions_deletion_state",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "trigger_id"], ["record_triggers.org_id", "record_triggers.id"],
            name="fk_record_trigger_actions_trigger_id_record_triggers", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "target_field_id"], ["fields.org_id", "fields.id"],
            name="fk_record_trigger_actions_target_field_id_fields", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "value_field_id"], ["fields.org_id", "fields.id"],
            name="fk_record_trigger_actions_value_field_id_fields", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id"], ["organizations.id"],
            name="fk_record_trigger_actions_org_id_organizations", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["performed_by"], ["users.id"],
            name="fk_record_trigger_actions_performed_by_users", ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name="record_trigger_actions_pkey"),
        sa.UniqueConstraint("org_id", "id", name="uq_record_trigger_actions_org_id_id"),
    )
    op.create_index(
        "ix_record_trigger_actions_trigger_id", "record_trigger_actions", ["trigger_id"]
    )
    op.create_index(
        "ix_record_trigger_actions_target_field_id",
        "record_trigger_actions",
        ["target_field_id"],
    )
    op.create_index(
        "ix_record_trigger_actions_value_field_id",
        "record_trigger_actions",
        ["value_field_id"],
    )
    op.create_index(
        "uq_record_trigger_actions_position_active",
        "record_trigger_actions",
        ["trigger_id", "position"],
        unique=True,
        postgresql_where=sa.text("is_deleted IS FALSE"),
    )


def _create_record_trigger_runs() -> None:
    op.create_table(
        "record_trigger_runs",
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("event_id", sa.UUID(), nullable=False),
        sa.Column("trigger_id", sa.UUID(), nullable=False),
        sa.Column("state", sa.String(length=16), nullable=False),
        sa.Column("details", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("performed_by", sa.UUID(), nullable=True),
        sa.CheckConstraint(
            "state IN ('succeeded', 'skipped', 'suspended', 'failed')",
            name="ck_record_trigger_runs_state",
        ),
        sa.CheckConstraint(
            "(is_deleted AND deleted_at IS NOT NULL) OR (NOT is_deleted AND deleted_at IS NULL)",
            name="ck_record_trigger_runs_deletion_state",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "event_id"], ["record_trigger_events.org_id", "record_trigger_events.id"],
            name="fk_record_trigger_runs_event_id_record_trigger_events", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "trigger_id"], ["record_triggers.org_id", "record_triggers.id"],
            name="fk_record_trigger_runs_trigger_id_record_triggers", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id"], ["organizations.id"],
            name="fk_record_trigger_runs_org_id_organizations", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["performed_by"], ["users.id"],
            name="fk_record_trigger_runs_performed_by_users", ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name="record_trigger_runs_pkey"),
        sa.UniqueConstraint("org_id", "id", name="uq_record_trigger_runs_org_id_id"),
        sa.UniqueConstraint(
            "event_id", "trigger_id", name="uq_record_trigger_runs_event_trigger"
        ),
    )
    op.create_index(
        "ix_record_trigger_runs_trigger_id", "record_trigger_runs", ["trigger_id"]
    )
    op.create_index(
        "ix_record_trigger_runs_org_created",
        "record_trigger_runs",
        ["org_id", "created_at", "id"],
    )


def _create_sandbox_test_runs() -> None:
    op.create_table(
        "sandbox_test_runs",
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("document_id", sa.UUID(), nullable=False),
        sa.Column("document_revision", sa.Integer(), nullable=False),
        sa.Column("document_hash", sa.String(length=64), nullable=False),
        sa.Column("module_id", sa.String(length=1000), nullable=False),
        sa.Column("input_values", postgresql.JSONB(), nullable=False),
        sa.Column("event", postgresql.JSONB(), nullable=False),
        sa.Column("trigger_ids", postgresql.JSONB(), nullable=True),
        sa.Column("result", postgresql.JSONB(), nullable=False),
        sa.Column("result_byte_count", sa.Integer(), nullable=False),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("performed_by", sa.UUID(), nullable=True),
        sa.CheckConstraint(
            "document_revision > 0", name="ck_sandbox_test_runs_document_revision_positive"
        ),
        sa.CheckConstraint(
            "result_byte_count >= 0",
            name="ck_sandbox_test_runs_result_byte_count_nonnegative",
        ),
        sa.CheckConstraint(
            "(is_deleted AND deleted_at IS NOT NULL) OR (NOT is_deleted AND deleted_at IS NULL)",
            name="ck_sandbox_test_runs_deletion_state",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "document_id"],
            ["sandbox_documents.org_id", "sandbox_documents.id"],
            name="fk_sandbox_test_runs_document_id_sandbox_documents", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id"], ["organizations.id"],
            name="fk_sandbox_test_runs_org_id_organizations", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["performed_by"], ["users.id"],
            name="fk_sandbox_test_runs_performed_by_users", ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name="sandbox_test_runs_pkey"),
        sa.UniqueConstraint("org_id", "id", name="uq_sandbox_test_runs_org_id_id"),
    )
    op.create_index(
        "ix_sandbox_test_runs_document_created",
        "sandbox_test_runs",
        ["document_id", "created_at", "id"],
    )
