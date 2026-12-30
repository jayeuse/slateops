"""cloud account registration and multiple pending invitations

Adds self-service cloud registration settings on ``platform_settings``, terms acceptance
columns on ``users``, ``memberships.invitation_email_due_at`` with its partial due-rows
index, drops ``uq_memberships_user_pending`` so one person can hold pending invitations
in several organizations (``uq_memberships_org_user`` stays), creates
``registration_codes`` (audited, no ``org_id``, no RLS) and ``account_registrations``
(not audited, no ``org_id``, no RLS), extends ``ck_audit_logs_organization`` for
``registration_codes``, and adds the ``account_emails`` worker signal.

Downgrade: refuses in plain words if any person has more than one live pending
membership. PostgreSQL refuses removing ``registration_codes`` from
``ck_audit_logs_organization`` while audit rows for that table exist.

Revision ID: d1f4b8e2c6a9
Revises: c7e3a9d1f5b2
Create Date: 2026-12-30 23:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "d1f4b8e2c6a9"
down_revision: str | None = "c7e3a9d1f5b2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_AUDIT_ORGANIZATION_CHECK = """org_id IS NOT NULL OR entity_type IN ('users','platform_settings',
'platform_operators','backup_policies','backup_runs','backup_export_operations',
'update_statuses','installation_licenses','account_licenses','license_levels'{extra})
OR COALESCE((
COALESCE(NULLIF("after", 'null'::jsonb), "before") -> 'org_id' = 'null'::jsonb
AND ((entity_type = 'files' AND COALESCE(NULLIF("after", 'null'::jsonb),
"before") ->> 'purpose' = 'user_avatar') OR
(entity_type = 'in_app_notifications' AND COALESCE(NULLIF("after", 'null'::jsonb),
"before") ->> 'kind' IN ('backup-failed','part-stopped','new-release')))), false)"""

_OLD_SIGNAL_KEYS = (
    "'automations','report_scheduling','comms_jobs','provider_signout',"
    "'email_accepted','email_failed'"
)
_NEW_SIGNAL_KEYS = (
    "'automations','report_scheduling','comms_jobs','provider_signout',"
    "'account_emails','email_accepted','email_failed'"
)


def _audit_organization_check(extra: str) -> None:
    op.drop_constraint("ck_audit_logs_organization", "audit_logs", type_="check")
    op.create_check_constraint(
        "ck_audit_logs_organization", "audit_logs", _AUDIT_ORGANIZATION_CHECK.format(extra=extra)
    )


def upgrade() -> None:
    op.add_column(
        "platform_settings",
        sa.Column(
            "registration_mode",
            sa.String(length=10),
            server_default=sa.text("'closed'"),
            nullable=False,
        ),
    )
    op.add_column(
        "platform_settings",
        sa.Column("registration_support_email", sa.String(length=320), nullable=True),
    )
    op.add_column(
        "platform_settings",
        sa.Column("registration_terms_url", sa.String(length=500), nullable=True),
    )
    op.add_column(
        "platform_settings",
        sa.Column("registration_terms_version", sa.String(length=50), nullable=True),
    )
    op.create_check_constraint(
        "ck_platform_settings_registration_mode",
        "platform_settings",
        "registration_mode IN ('closed', 'code', 'open')",
    )
    op.create_check_constraint(
        "ck_platform_settings_registration_terms_pair",
        "platform_settings",
        "(registration_terms_url IS NULL) = (registration_terms_version IS NULL)",
    )
    op.create_check_constraint(
        "ck_platform_settings_registration_terms_url",
        "platform_settings",
        "registration_terms_url IS NULL OR "
        "(registration_terms_url LIKE 'https://%' "
        "AND char_length(btrim(registration_terms_version)) > 0)",
    )
    op.create_check_constraint(
        "ck_platform_settings_registration_open_terms",
        "platform_settings",
        "registration_mode <> 'open' OR "
        "(registration_terms_url IS NOT NULL AND registration_terms_version IS NOT NULL)",
    )

    op.add_column("users", sa.Column("terms_version", sa.String(length=50), nullable=True))
    op.add_column(
        "users", sa.Column("terms_accepted_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_check_constraint(
        "ck_users_terms_pair",
        "users",
        "(terms_version IS NULL) = (terms_accepted_at IS NULL)",
    )

    op.add_column(
        "memberships",
        sa.Column("invitation_email_due_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_memberships_invitation_email_due",
        "memberships",
        ["invitation_email_due_at"],
        unique=False,
        postgresql_where=sa.text("invitation_email_due_at IS NOT NULL AND is_deleted IS FALSE"),
    )
    op.drop_index("uq_memberships_user_pending", table_name="memberships")

    now = sa.text("now()")
    op.create_table(
        "registration_codes",
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("note", sa.String(length=100), server_default=sa.text("''"), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("max_uses", sa.Integer(), nullable=False),
        sa.Column("used_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=now, nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=now, nullable=False),
        sa.Column("performed_by", sa.UUID(), nullable=True),
        sa.CheckConstraint(
            "(is_deleted AND deleted_at IS NOT NULL) OR (NOT is_deleted AND deleted_at IS NULL)",
            name=op.f("ck_registration_codes_deletion_state"),
        ),
        sa.CheckConstraint("code_hash ~ '^[0-9a-f]{64}$'", name="ck_registration_codes_hash"),
        sa.CheckConstraint("max_uses BETWEEN 1 AND 1000", name="ck_registration_codes_max_uses"),
        sa.CheckConstraint("used_count >= 0", name="ck_registration_codes_used_count"),
        sa.CheckConstraint("char_length(note) <= 100", name="ck_registration_codes_note"),
        sa.CheckConstraint(
            "NOT is_deleted AND deleted_at IS NULL", name="ck_registration_codes_live"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("registration_codes_pkey")),
        sa.UniqueConstraint("code_hash", name="uq_registration_codes_code_hash"),
    )
    op.create_foreign_key(
        op.f("fk_registration_codes_performed_by_users"),
        "registration_codes",
        "users",
        ["performed_by"],
        ["id"],
        ondelete="SET NULL",
    )
    # Default privileges grant every new table full DML; narrow to what the API uses.
    op.execute("REVOKE ALL ON TABLE public.registration_codes FROM slateops_app")
    op.execute("GRANT SELECT, INSERT, UPDATE ON TABLE public.registration_codes TO slateops_app")

    op.create_table(
        "account_registrations",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("provider_operation_id", sa.UUID(), nullable=False),
        sa.Column("supabase_user_id", sa.UUID(), nullable=True),
        sa.Column("code_id", sa.UUID(), nullable=True),
        sa.Column("terms_version", sa.String(length=50), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "next_attempt_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.CheckConstraint(
            "email = lower(btrim(email)) AND length(email) > 0",
            name="ck_account_registrations_email_normalized",
        ),
        sa.CheckConstraint(
            "char_length(btrim(name)) BETWEEN 1 AND 200",
            name="ck_account_registrations_name",
        ),
        sa.CheckConstraint("attempts >= 0", name="ck_account_registrations_attempts"),
        sa.ForeignKeyConstraint(
            ["code_id"],
            ["registration_codes.id"],
            name=op.f("fk_account_registrations_code_id_registration_codes"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("account_registrations_pkey")),
        sa.UniqueConstraint("email", name="uq_account_registrations_email"),
        sa.UniqueConstraint(
            "provider_operation_id", name="uq_account_registrations_operation_id"
        ),
    )
    op.create_index(
        op.f("ix_account_registrations_code_id"),
        "account_registrations",
        ["code_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_account_registrations_supabase_user_id"),
        "account_registrations",
        ["supabase_user_id"],
        unique=False,
    )
    op.create_index(
        "ix_account_registrations_pending",
        "account_registrations",
        ["next_attempt_at"],
        unique=False,
        postgresql_where=sa.text("sent_at IS NULL"),
    )
    op.create_index(
        "ix_account_registrations_created_at",
        "account_registrations",
        ["created_at"],
        unique=False,
    )
    op.execute("REVOKE ALL ON TABLE public.account_registrations FROM slateops_app")
    op.execute(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.account_registrations TO slateops_app"
    )

    _audit_organization_check(",'registration_codes'")

    op.drop_constraint("ck_system_health_signals_key", "system_health_signals", type_="check")
    op.create_check_constraint(
        "ck_system_health_signals_key",
        "system_health_signals",
        f"key IN ({_NEW_SIGNAL_KEYS})",
    )
    op.execute(
        "INSERT INTO public.system_health_signals (key) VALUES ('account_emails') "
        "ON CONFLICT (key) DO NOTHING"
    )


def downgrade() -> None:
    duplicates = op.get_bind().scalar(
        sa.text(
            "SELECT count(*) FROM ("
            "SELECT user_id FROM public.memberships "
            "WHERE status = 'pending' AND is_deleted IS FALSE "
            "GROUP BY user_id HAVING count(*) > 1"
            ") AS duplicates"
        )
    )
    if duplicates:
        raise RuntimeError(
            "Cannot downgrade: at least one person has more than one pending invitation."
        )

    op.execute("DELETE FROM public.system_health_signals WHERE key = 'account_emails'")
    op.drop_constraint("ck_system_health_signals_key", "system_health_signals", type_="check")
    op.create_check_constraint(
        "ck_system_health_signals_key",
        "system_health_signals",
        f"key IN ({_OLD_SIGNAL_KEYS})",
    )

    _audit_organization_check("")

    op.drop_index("ix_account_registrations_created_at", table_name="account_registrations")
    op.drop_index("ix_account_registrations_pending", table_name="account_registrations")
    op.drop_index(
        op.f("ix_account_registrations_supabase_user_id"), table_name="account_registrations"
    )
    op.drop_index(op.f("ix_account_registrations_code_id"), table_name="account_registrations")
    op.drop_table("account_registrations")
    op.drop_table("registration_codes")

    op.create_index(
        "uq_memberships_user_pending",
        "memberships",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("status = 'pending' AND is_deleted IS FALSE"),
    )
    op.drop_index("ix_memberships_invitation_email_due", table_name="memberships")
    op.drop_column("memberships", "invitation_email_due_at")

    op.drop_constraint("ck_users_terms_pair", "users", type_="check")
    op.drop_column("users", "terms_accepted_at")
    op.drop_column("users", "terms_version")

    op.drop_constraint(
        "ck_platform_settings_registration_open_terms", "platform_settings", type_="check"
    )
    op.drop_constraint(
        "ck_platform_settings_registration_terms_url", "platform_settings", type_="check"
    )
    op.drop_constraint(
        "ck_platform_settings_registration_terms_pair", "platform_settings", type_="check"
    )
    op.drop_constraint(
        "ck_platform_settings_registration_mode", "platform_settings", type_="check"
    )
    op.drop_column("platform_settings", "registration_terms_version")
    op.drop_column("platform_settings", "registration_terms_url")
    op.drop_column("platform_settings", "registration_support_email")
    op.drop_column("platform_settings", "registration_mode")
