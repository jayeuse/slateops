"""cloud invite links and join requests

Adds organization-scoped ``organization_invite_links`` and ``organization_join_requests``
with row-level security (``organization_rows`` for ``slateops_app``, no ``FORCE``),
least-privilege runtime grants (``SELECT, INSERT, UPDATE``), two narrow owner-owned
lookup functions for routes that start without a bound organization, and extends
``ck_in_app_notifications_reference`` for the ``join-request`` notice kind.

Downgrade: restores the previous notification check constraint (PostgreSQL refuses if
``join-request`` rows exist), drops the two lookup functions, and drops both tables.

Revision ID: e2b6c9a4d7f1
Revises: d1f4b8e2c6a9
Create Date: 2026-12-30 23:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "e2b6c9a4d7f1"
down_revision: str | None = "d1f4b8e2c6a9"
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
    "(kind = 'owner-changed' AND subject_type = 'user' AND work_id IS NULL)"
)
_NEW_REFERENCE_CHECK = (
    f"{_OLD_REFERENCE_CHECK} OR "
    "(kind = 'join-request' AND subject_type = 'join_request' AND work_id IS NULL "
    "AND org_id IS NOT NULL)"
)

_LINK_ORG_SIGNATURE = "public.organization_invite_link_org(text)"
_MY_REQUESTS_SIGNATURE = "public.my_join_request_orgs(uuid)"


def _enable_org_rls(table: str) -> None:
    op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY organization_rows ON public.{table} TO slateops_app USING "
        "((org_id = ( SELECT (NULLIF(current_setting('slateops.org_id'::text, true), "
        "''::text))::uuid AS \"nullif\"))) WITH CHECK ((org_id = ( SELECT "
        "(NULLIF(current_setting('slateops.org_id'::text, true), ''::text))::uuid AS \"nullif\")))"
    )
    op.execute(f"REVOKE ALL ON TABLE public.{table} FROM slateops_app")
    op.execute(f"GRANT SELECT, INSERT, UPDATE ON TABLE public.{table} TO slateops_app")


def upgrade() -> None:
    now = sa.text("now()")
    op.create_table(
        "organization_invite_links",
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("note", sa.String(length=100), server_default=sa.text("''"), nullable=False),
        sa.Column("role", sa.String(length=16), nullable=False),
        sa.Column("approval", sa.Boolean(), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("max_uses", sa.Integer(), nullable=False),
        sa.Column(
            "direct_join_count", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("guest_access_ends_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("maker_user_id", sa.UUID(), nullable=False),
        sa.Column("turned_off_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=now, nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=now, nullable=False),
        sa.Column("performed_by", sa.UUID(), nullable=True),
        sa.CheckConstraint(
            "(is_deleted AND deleted_at IS NOT NULL) OR (NOT is_deleted AND deleted_at IS NULL)",
            name=op.f("ck_organization_invite_links_deletion_state"),
        ),
        sa.CheckConstraint(
            "code_hash ~ '^[0-9a-f]{64}$'", name="ck_organization_invite_links_code_hash"
        ),
        sa.CheckConstraint("char_length(note) <= 100", name="ck_organization_invite_links_note"),
        sa.CheckConstraint("role IN ('member', 'guest')", name="ck_organization_invite_links_role"),
        sa.CheckConstraint(
            "(role = 'guest') = (guest_access_ends_at IS NOT NULL)",
            name="ck_organization_invite_links_guest_end",
        ),
        sa.CheckConstraint(
            "max_uses BETWEEN 1 AND 100", name="ck_organization_invite_links_max_uses"
        ),
        sa.CheckConstraint(
            "direct_join_count >= 0", name="ck_organization_invite_links_direct_join_count"
        ),
        sa.CheckConstraint(
            "NOT is_deleted AND deleted_at IS NULL", name="ck_organization_invite_links_live"
        ),
        sa.ForeignKeyConstraint(
            ["org_id"],
            ["organizations.id"],
            name=op.f("fk_organization_invite_links_org_id_organizations"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["maker_user_id"],
            ["users.id"],
            name=op.f("fk_organization_invite_links_maker_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("organization_invite_links_pkey")),
        sa.UniqueConstraint("org_id", "id", name="uq_organization_invite_links_org_id_id"),
        sa.UniqueConstraint("code_hash", name="uq_organization_invite_links_code_hash"),
    )
    op.create_foreign_key(
        op.f("fk_organization_invite_links_performed_by_users"),
        "organization_invite_links",
        "users",
        ["performed_by"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        "ix_organization_invite_links_org_created",
        "organization_invite_links",
        ["org_id", "created_at", "id"],
        unique=False,
    )
    _enable_org_rls("organization_invite_links")

    op.create_table(
        "organization_join_requests",
        sa.Column("org_id", sa.UUID(), nullable=False),
        sa.Column("link_id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("role", sa.String(length=16), nullable=False),
        sa.Column("guest_access_ends_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sponsor_user_id", sa.UUID(), nullable=True),
        sa.Column("note", sa.String(length=100), server_default=sa.text("''"), nullable=False),
        sa.Column("reason", sa.String(length=16), nullable=False),
        sa.Column(
            "status", sa.String(length=16), server_default=sa.text("'waiting'"), nullable=False
        ),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decided_by", sa.UUID(), nullable=True),
        sa.Column("hidden_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=now, nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=now, nullable=False),
        sa.Column("performed_by", sa.UUID(), nullable=True),
        sa.CheckConstraint(
            "(is_deleted AND deleted_at IS NOT NULL) OR (NOT is_deleted AND deleted_at IS NULL)",
            name=op.f("ck_organization_join_requests_deletion_state"),
        ),
        sa.CheckConstraint("char_length(note) <= 100", name="ck_organization_join_requests_note"),
        sa.CheckConstraint(
            "role IN ('member', 'guest')", name="ck_organization_join_requests_role"
        ),
        sa.CheckConstraint(
            "(role = 'guest') = (guest_access_ends_at IS NOT NULL AND sponsor_user_id IS NOT NULL)",
            name="ck_organization_join_requests_guest",
        ),
        sa.CheckConstraint(
            "reason IN ('approval', 'guest', 'removed', 'paused')",
            name="ck_organization_join_requests_reason",
        ),
        sa.CheckConstraint(
            "status IN ('waiting', 'approved', 'declined', 'withdrawn')",
            name="ck_organization_join_requests_status",
        ),
        sa.CheckConstraint(
            "(status = 'waiting') = (decided_at IS NULL)",
            name="ck_organization_join_requests_decision_time",
        ),
        sa.CheckConstraint(
            "(status IN ('approved', 'declined')) = (decided_by IS NOT NULL)",
            name="ck_organization_join_requests_decided_by",
        ),
        sa.CheckConstraint(
            "NOT is_deleted AND deleted_at IS NULL", name="ck_organization_join_requests_live"
        ),
        sa.ForeignKeyConstraint(
            ["org_id"],
            ["organizations.id"],
            name=op.f("fk_organization_join_requests_org_id_organizations"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["org_id", "link_id"],
            ["organization_invite_links.org_id", "organization_invite_links.id"],
            name="fk_organization_join_requests_link",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_organization_join_requests_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["sponsor_user_id"],
            ["users.id"],
            name=op.f("fk_organization_join_requests_sponsor_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["decided_by"],
            ["users.id"],
            name=op.f("fk_organization_join_requests_decided_by_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("organization_join_requests_pkey")),
        sa.UniqueConstraint("org_id", "id", name="uq_organization_join_requests_org_id_id"),
    )
    op.create_foreign_key(
        op.f("fk_organization_join_requests_performed_by_users"),
        "organization_join_requests",
        "users",
        ["performed_by"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        "uq_organization_join_requests_waiting",
        "organization_join_requests",
        ["org_id", "user_id"],
        unique=True,
        postgresql_where=sa.text("status = 'waiting' AND is_deleted IS FALSE"),
    )
    op.create_index(
        "ix_organization_join_requests_link_used",
        "organization_join_requests",
        ["org_id", "link_id"],
        unique=False,
        postgresql_where=sa.text("status IN ('waiting', 'approved') AND is_deleted IS FALSE"),
    )
    op.create_index(
        "ix_organization_join_requests_waiting_order",
        "organization_join_requests",
        ["org_id", "created_at", "id"],
        unique=False,
        postgresql_where=sa.text("status = 'waiting' AND is_deleted IS FALSE"),
    )
    op.create_index(
        "ix_organization_join_requests_user",
        "organization_join_requests",
        ["user_id", "org_id"],
        unique=False,
        postgresql_where=sa.text(
            "status IN ('waiting', 'declined') AND hidden_at IS NULL AND is_deleted IS FALSE"
        ),
    )
    _enable_org_rls("organization_join_requests")

    op.execute(
        """
CREATE FUNCTION public.organization_invite_link_org(text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT l.org_id FROM public.organization_invite_links AS l
  WHERE l.code_hash = $1 AND l.is_deleted IS FALSE
  LIMIT 1
$$
"""
    )
    op.execute(f"REVOKE ALL ON FUNCTION {_LINK_ORG_SIGNATURE} FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {_LINK_ORG_SIGNATURE} TO slateops_app")

    op.execute(
        """
CREATE FUNCTION public.my_join_request_orgs(uuid)
RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT r.org_id, r.id FROM public.organization_join_requests AS r
  WHERE r.user_id = $1
    AND r.is_deleted IS FALSE
    AND r.hidden_at IS NULL
    AND r.status IN ('waiting', 'declined')
$$
"""
    )
    op.execute(f"REVOKE ALL ON FUNCTION {_MY_REQUESTS_SIGNATURE} FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {_MY_REQUESTS_SIGNATURE} TO slateops_app")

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

    op.execute(f"DROP FUNCTION IF EXISTS {_MY_REQUESTS_SIGNATURE}")
    op.execute(f"DROP FUNCTION IF EXISTS {_LINK_ORG_SIGNATURE}")

    op.drop_index("ix_organization_join_requests_user", table_name="organization_join_requests")
    op.drop_index(
        "ix_organization_join_requests_waiting_order", table_name="organization_join_requests"
    )
    op.drop_index(
        "ix_organization_join_requests_link_used", table_name="organization_join_requests"
    )
    op.drop_index("uq_organization_join_requests_waiting", table_name="organization_join_requests")
    op.drop_table("organization_join_requests")

    op.drop_index(
        "ix_organization_invite_links_org_created", table_name="organization_invite_links"
    )
    op.drop_table("organization_invite_links")
