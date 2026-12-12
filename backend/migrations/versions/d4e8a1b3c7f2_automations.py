"""automations, automation_runs, automation_posts, and automation-notice notifications

Automations S4/S5 unit E-U1 (spec `docs/specs/automations-engine.md` section 2):
creates ``automations``, ``automation_runs``, and ``automation_posts`` with
organization ownership, composite foreign keys, domain check constraints, partial
indexes, and the ``organization_rows`` RLS policy for ``slateops_app``; extends
``in_app_notifications`` with ``automation-notice`` reference validation and unique
recipient index.

Downgrade: drops the new notification index, restores the prior
``ck_in_app_notifications_reference`` constraint, and drops ``automation_posts``,
``automation_runs``, and ``automations``.

Revision ID: d4e8a1b3c7f2
Revises: 9a4f2c8e1b0d
Create Date: 2026-12-06 23:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "d4e8a1b3c7f2"
down_revision: str | None = "9a4f2c8e1b0d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_POLICY_TMPL = """
CREATE POLICY organization_rows ON public.{table} TO slateops_app USING
    ((org_id = ( SELECT (NULLIF(current_setting('slateops.org_id'::text, true),
    ''::text))::uuid AS "nullif"))) WITH CHECK ((org_id = ( SELECT
    (NULLIF(current_setting('slateops.org_id'::text, true), ''::text))::uuid AS
    "nullif")))
"""

_OLD_NOTIFICATION_CHECK = (
    "(kind = 'report-run' AND subject_type = 'report_run' AND work_id IS NOT NULL) OR "
    "(kind = 'post-publish' AND subject_type = 'board_post' AND work_id IS NOT NULL) OR "
    "(kind = 'event-reminder' AND subject_type = 'board_event' AND work_id IS NOT NULL) OR "
    "(kind = 'report-run-failed' AND subject_type = 'scheduled_work' "
    "AND work_id IS NOT NULL AND subject_id = work_id) OR "
    "(kind = 'backup-failed' AND subject_type = 'backup_run' AND work_id IS NULL) OR "
    "(kind = 'record-assigned' AND subject_type = 'record' AND work_id IS NULL) OR "
    "(kind = 'invitation-accepted' AND subject_type = 'user' AND work_id IS NULL) OR "
    "(kind = 'sandbox-published' AND subject_type = 'sandbox_version' AND work_id IS NULL) OR "
    "(kind = 'access-changed' AND subject_type = 'user' AND work_id IS NULL "
    "AND subject_id = recipient_id) OR "
    "(kind IN ('comms-mention','comms-direct','comms-thread-reply','comms-keyword') "
    "AND subject_type = 'comms_message' AND work_id IS NULL AND org_id IS NOT NULL)"
)
_NEW_NOTIFICATION_CHECK = (
    f"{_OLD_NOTIFICATION_CHECK} OR "
    "(kind = 'automation-notice' AND subject_type = 'automation_run' "
    "AND work_id IS NULL AND org_id IS NOT NULL)"
)


def upgrade() -> None:
    op.create_table(
        "automations",
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("module_id", sa.UUID(), nullable=False),
        sa.Column("added_by_department_id", sa.UUID(), nullable=True),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("enabled_by", sa.UUID(), nullable=True),
        sa.Column("when_kind", sa.String(length=24), nullable=False),
        sa.Column("when_field_id", sa.UUID(), nullable=True),
        sa.Column("when_condition", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("match", sa.String(length=3), server_default=sa.text("'all'"), nullable=False),
        sa.Column(
            "conditions",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("actions", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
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
            name="ck_automations_deletion_state",
        ),
        sa.CheckConstraint(
            "length(btrim(name)) > 0 AND char_length(name) <= 120",
            name="ck_automations_name",
        ),
        sa.CheckConstraint(
            "when_kind IN ('record-created', 'field-changed', 'threshold-crossed')",
            name="ck_automations_when_kind",
        ),
        sa.CheckConstraint(
            "(when_kind = 'record-created' AND when_field_id IS NULL "
            "AND when_condition IS NULL) OR "
            "(when_kind = 'field-changed' AND when_condition IS NULL) OR "
            "(when_kind = 'threshold-crossed' AND when_field_id IS NOT NULL "
            "AND jsonb_typeof(when_condition) = 'object')",
            name="ck_automations_when_shape",
        ),
        sa.CheckConstraint("match IN ('all', 'any')", name="ck_automations_match"),
        sa.CheckConstraint(
            "jsonb_typeof(conditions) = 'array' "
            "AND jsonb_array_length(conditions) BETWEEN 0 AND 10",
            name="ck_automations_conditions",
        ),
        sa.CheckConstraint(
            "jsonb_typeof(actions) = 'array' "
            "AND jsonb_array_length(actions) BETWEEN 1 AND 10",
            name="ck_automations_actions",
        ),
        sa.CheckConstraint(
            "repair IS NULL OR enabled IS FALSE",
            name="ck_automations_repair_disabled",
        ),
        sa.CheckConstraint("position >= 0", name="ck_automations_position_nonnegative"),
        sa.ForeignKeyConstraint(
            ["org_id", "added_by_department_id"],
            ["departments.org_id", "departments.id"],
            name="fk_automations_added_by_department_id_departments",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["enabled_by"],
            ["users.id"],
            name=op.f("fk_automations_enabled_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "module_id"],
            ["modules.org_id", "modules.id"],
            name="fk_automations_module_id_modules",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id"],
            ["organizations.id"],
            name=op.f("fk_automations_org_id_organizations"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["performed_by"],
            ["users.id"],
            name=op.f("fk_automations_performed_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "when_field_id"],
            ["fields.org_id", "fields.id"],
            name="fk_automations_when_field_id_fields",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("automations_pkey")),
        sa.UniqueConstraint("org_id", "id", name="uq_automations_org_id_id"),
    )
    op.create_index(
        "ix_automations_module_active",
        "automations",
        ["org_id", "module_id"],
        unique=False,
        postgresql_where=sa.text("is_deleted IS FALSE"),
    )
    op.create_index(
        "ix_automations_org_active",
        "automations",
        ["org_id", "enabled"],
        unique=False,
        postgresql_where=sa.text("is_deleted IS FALSE"),
    )
    op.create_index(
        "uq_automations_module_name_active",
        "automations",
        ["module_id", "name"],
        unique=True,
        postgresql_where=sa.text("is_deleted IS FALSE"),
    )

    op.create_table(
        "automation_runs",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("event_id", sa.UUID(), nullable=False),
        sa.Column("automation_id", sa.UUID(), nullable=False),
        sa.Column("record_id", sa.UUID(), nullable=False),
        sa.Column("state", sa.String(length=16), nullable=False),
        sa.Column("message", sa.String(length=500), nullable=True),
        sa.Column(
            "summary",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "state IN ('succeeded', 'failed', 'stopped_loop', 'skipped', 'refused')",
            name="ck_automation_runs_state",
        ),
        sa.CheckConstraint(
            "message IS NULL OR char_length(message) <= 500",
            name="ck_automation_runs_message",
        ),
        sa.CheckConstraint(
            "jsonb_typeof(summary) = 'array'",
            name="ck_automation_runs_summary",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "automation_id"],
            ["automations.org_id", "automations.id"],
            name="fk_automation_runs_automation_id_automations",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "event_id"],
            ["record_trigger_events.org_id", "record_trigger_events.id"],
            name="fk_automation_runs_event_id_record_trigger_events",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id"],
            ["organizations.id"],
            name=op.f("fk_automation_runs_org_id_organizations"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("automation_runs_pkey")),
        sa.UniqueConstraint(
            "event_id", "automation_id", name="uq_automation_runs_event_automation"
        ),
        sa.UniqueConstraint("org_id", "id", name="uq_automation_runs_org_id_id"),
    )
    op.create_index(
        "ix_automation_runs_automation_created",
        "automation_runs",
        ["org_id", "automation_id", "created_at", "id"],
        unique=False,
    )

    op.create_table(
        "automation_posts",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("run_id", sa.UUID(), nullable=False),
        sa.Column("action_index", sa.Integer(), nullable=False),
        sa.Column("conversation_id", sa.UUID(), nullable=False),
        sa.Column("author_id", sa.UUID(), nullable=False),
        sa.Column("client_key", sa.UUID(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column(
            "state", sa.String(length=16), server_default=sa.text("'pending'"), nullable=False
        ),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "next_attempt_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("message_id", sa.UUID(), nullable=True),
        sa.Column("failure", sa.String(length=500), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("action_index >= 0", name="ck_automation_posts_action_index"),
        sa.CheckConstraint(
            "length(btrim(body)) > 0 AND char_length(body) <= 1000",
            name="ck_automation_posts_body",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'sent', 'failed')",
            name="ck_automation_posts_state",
        ),
        sa.CheckConstraint("attempts >= 0", name="ck_automation_posts_attempts"),
        sa.CheckConstraint(
            "failure IS NULL OR char_length(failure) <= 500",
            name="ck_automation_posts_failure",
        ),
        sa.ForeignKeyConstraint(
            ["author_id"],
            ["users.id"],
            name=op.f("fk_automation_posts_author_id_users"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "conversation_id"],
            ["comms_conversations.org_id", "comms_conversations.id"],
            name="fk_automation_posts_conversation_id_comms_conversations",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id"],
            ["organizations.id"],
            name=op.f("fk_automation_posts_org_id_organizations"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "run_id"],
            ["automation_runs.org_id", "automation_runs.id"],
            name="fk_automation_posts_run_id_automation_runs",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("automation_posts_pkey")),
        sa.UniqueConstraint("client_key", name="uq_automation_posts_client_key"),
        sa.UniqueConstraint("org_id", "id", name="uq_automation_posts_org_id_id"),
    )
    op.create_index(
        "ix_automation_posts_pending",
        "automation_posts",
        ["org_id", "state", "next_attempt_at", "id"],
        unique=False,
        postgresql_where=sa.text("state = 'pending'"),
    )
    op.create_index(
        "ix_automation_posts_run_id",
        "automation_posts",
        ["org_id", "run_id"],
        unique=False,
    )

    for table in ("automations", "automation_runs", "automation_posts"):
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
        op.execute(_POLICY_TMPL.format(table=table))

    op.drop_constraint(
        "ck_in_app_notifications_reference", "in_app_notifications", type_="check"
    )
    op.create_check_constraint(
        "ck_in_app_notifications_reference",
        "in_app_notifications",
        _NEW_NOTIFICATION_CHECK,
    )
    op.create_index(
        "uq_in_app_notifications_automation_recipient",
        "in_app_notifications",
        ["subject_id", "recipient_id"],
        unique=True,
        postgresql_where=sa.text("kind = 'automation-notice'"),
    )


def downgrade() -> None:
    op.drop_index(
        "uq_in_app_notifications_automation_recipient", table_name="in_app_notifications"
    )
    op.drop_constraint(
        "ck_in_app_notifications_reference", "in_app_notifications", type_="check"
    )
    op.create_check_constraint(
        "ck_in_app_notifications_reference",
        "in_app_notifications",
        _OLD_NOTIFICATION_CHECK,
    )

    op.drop_index("ix_automation_posts_run_id", table_name="automation_posts")
    op.drop_index("ix_automation_posts_pending", table_name="automation_posts")
    op.drop_table("automation_posts")

    op.drop_index("ix_automation_runs_automation_created", table_name="automation_runs")
    op.drop_table("automation_runs")

    op.drop_index("uq_automations_module_name_active", table_name="automations")
    op.drop_index("ix_automations_org_active", table_name="automations")
    op.drop_index("ix_automations_module_active", table_name="automations")
    op.drop_table("automations")
