"""cloud recovery codes, device recovery waits and notice kinds

Adds ``identity_recovery_codes`` and ``identity_recovery_waits`` (no ``org_id``, no RLS,
grants matching ``identity_sessions``: ``SELECT, INSERT, UPDATE, DELETE`` to
``slateops_app``), and extends ``ck_in_app_notifications_reference`` for
``device-recovery`` and ``license-changed``.

Downgrade: restores the previous notification check constraint (PostgreSQL refuses if
``device-recovery`` or ``license-changed`` rows exist) and drops both new tables.

Revision ID: a8c4e2f19b30
Revises: e2b6c9a4d7f1
Create Date: 2026-12-30 21:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "a8c4e2f19b30"
down_revision: str | None = "e2b6c9a4d7f1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD_REFERENCE_CHECK = (
    "(kind = 'report-run' AND subject_type = 'report_run' AND work_id IS NOT NULL) OR "
    "(kind = 'post-publish' AND subject_type = 'board_post' AND work_id IS NOT NULL) OR "
    "(kind = 'event-reminder' AND subject_type = 'board_event' AND work_id IS NOT NULL) OR "
    "(kind = 'report-run-failed' AND subject_type = 'scheduled_work' "
    "AND work_id IS NOT NULL AND subject_id = work_id) OR "
    "(kind = 'backup-failed' AND subject_type = 'backup_run' AND work_id IS NULL) OR "
    "(kind = 'record-assigned' AND subject_type = 'record' AND work_id IS NULL) OR "
    "(kind = 'invitation-accepted' AND subject_type = 'user' AND work_id IS NULL) OR "
    "(kind = 'sandbox-published' AND subject_type = 'sandbox_version' "
    "AND work_id IS NULL) OR "
    "(kind = 'access-changed' AND subject_type = 'user' AND work_id IS NULL "
    "AND subject_id = recipient_id) OR "
    "(kind IN ('comms-mention','comms-direct','comms-thread-reply','comms-keyword') "
    "AND subject_type = 'comms_message' AND work_id IS NULL AND org_id IS NOT NULL) OR "
    "(kind = 'automation-notice' AND subject_type = 'automation_run' "
    "AND work_id IS NULL AND org_id IS NOT NULL) OR "
    "(kind = 'part-stopped' AND subject_type = 'system_health_sample' "
    "AND work_id IS NULL AND org_id IS NULL) OR "
    "(kind = 'new-release' AND subject_type = 'update_status' "
    "AND work_id IS NULL AND org_id IS NULL) OR "
    "(kind = 'owner-offer' AND subject_type = 'user' AND work_id IS NULL "
    "AND subject_id = recipient_id) OR "
    "(kind = 'owner-changed' AND subject_type = 'user' AND work_id IS NULL) OR "
    "(kind = 'join-request' AND subject_type = 'join_request' AND work_id IS NULL "
    "AND org_id IS NOT NULL)"
)
_NEW_REFERENCE_CHECK = (
    f"{_OLD_REFERENCE_CHECK} OR "
    "(kind = 'device-recovery' AND subject_type = 'user' AND work_id IS NULL "
    "AND org_id IS NOT NULL) OR "
    "(kind = 'license-changed' AND subject_type = 'user' AND work_id IS NULL "
    "AND subject_id = recipient_id AND org_id IS NOT NULL)"
)


def upgrade() -> None:
    op.create_table(
        "identity_recovery_codes",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "code_hash ~ '^[0-9a-f]{64}$'",
            name="ck_identity_recovery_codes_hash",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_identity_recovery_codes_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("identity_recovery_codes_pkey")),
        sa.UniqueConstraint(
            "user_id",
            "code_hash",
            name="uq_identity_recovery_codes_user_hash",
        ),
    )
    op.create_index(
        "ix_identity_recovery_codes_user_unused",
        "identity_recovery_codes",
        ["user_id"],
        unique=False,
        postgresql_where=sa.text("used_at IS NULL"),
    )
    op.execute(
        "GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.identity_recovery_codes "
        "TO slateops_app"
    )

    op.create_table(
        "identity_recovery_waits",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("state", sa.String(length=16), nullable=False),
        sa.Column(
            "requested_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ready_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("end_reason", sa.String(length=32), nullable=True),
        sa.CheckConstraint(
            "state IN ('sent', 'waiting', 'ready', 'stopped', 'done', 'lapsed')",
            name="ck_identity_recovery_waits_state",
        ),
        sa.CheckConstraint(
            "(confirmed_at IS NULL) = (ready_at IS NULL)",
            name="ck_identity_recovery_waits_confirmed_pair",
        ),
        sa.CheckConstraint(
            "(state = 'sent' AND confirmed_at IS NULL) OR "
            "(state IN ('waiting', 'ready', 'done') AND confirmed_at IS NOT NULL) OR "
            "(state IN ('stopped', 'lapsed'))",
            name="ck_identity_recovery_waits_state_confirmed",
        ),
        sa.CheckConstraint(
            "(state IN ('sent', 'waiting', 'ready') AND ended_at IS NULL AND end_reason IS NULL) "
            "OR (state IN ('stopped', 'done', 'lapsed') AND ended_at IS NOT NULL "
            "AND end_reason IS NOT NULL)",
            name="ck_identity_recovery_waits_end_pair",
        ),
        sa.CheckConstraint(
            "end_reason IS NULL OR end_reason IN ("
            "'device_used', 'new_device', 'device_removed', 'person_stopped', "
            "'recovery_code_used', 'admin_reset', 'account_disabled', 'email_changed', "
            "'password_recovered', 'completed', 'confirmation_expired', 'ready_expired')",
            name="ck_identity_recovery_waits_end_reason",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_identity_recovery_waits_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("identity_recovery_waits_pkey")),
    )
    op.create_index(
        "uq_identity_recovery_waits_open_user",
        "identity_recovery_waits",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("state IN ('sent', 'waiting', 'ready')"),
    )
    op.create_index(
        "ix_identity_recovery_waits_user_id",
        "identity_recovery_waits",
        ["user_id"],
        unique=False,
    )
    op.execute(
        "GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.identity_recovery_waits "
        "TO slateops_app"
    )

    op.add_column(
        "identity_mfa_observations",
        sa.Column("recovery_requested_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "identity_mfa_observations",
        sa.Column("password_recovered_at", sa.DateTime(timezone=True), nullable=True),
    )

    op.drop_constraint(
        "ck_in_app_notifications_reference", "in_app_notifications", type_="check"
    )
    op.create_check_constraint(
        "ck_in_app_notifications_reference",
        "in_app_notifications",
        _NEW_REFERENCE_CHECK,
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_in_app_notifications_reference", "in_app_notifications", type_="check"
    )
    op.create_check_constraint(
        "ck_in_app_notifications_reference",
        "in_app_notifications",
        _OLD_REFERENCE_CHECK,
    )

    op.drop_column("identity_mfa_observations", "password_recovered_at")
    op.drop_column("identity_mfa_observations", "recovery_requested_at")

    op.drop_index("ix_identity_recovery_waits_user_id", table_name="identity_recovery_waits")
    op.drop_index("uq_identity_recovery_waits_open_user", table_name="identity_recovery_waits")
    op.drop_table("identity_recovery_waits")

    op.drop_index("ix_identity_recovery_codes_user_unused", table_name="identity_recovery_codes")
    op.drop_table("identity_recovery_codes")
