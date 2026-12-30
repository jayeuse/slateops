"""owner offer

Support cloud ownership transfer offers on ``memberships`` and add the
``owner-offer`` and ``owner-changed`` notification kinds (spec
``docs/specs/cloud-accounts.md``, O3 and O4).

Upgrade: adds nullable ``memberships.owner_offer_expires_at``, creates the
partial unique index ``uq_memberships_owner_offer`` on ``(org_id)`` where
``owner_offer_expires_at IS NOT NULL``, and extends
``ck_in_app_notifications_reference`` for ``owner-offer`` and ``owner-changed``.

Downgrade: restores the previous check constraint (PostgreSQL refuses if rows
with either new kind exist), drops the index, and drops the column.

Revision ID: c7e3a9d1f5b2
Revises: b2d5f8c3e1a7
Create Date: 2026-12-30 22:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c7e3a9d1f5b2"
down_revision: str | None = "b2d5f8c3e1a7"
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
    "AND work_id IS NULL AND org_id IS NULL)"
)
_NEW_REFERENCE_CHECK = (
    f"{_OLD_REFERENCE_CHECK} OR "
    "(kind = 'owner-offer' AND subject_type = 'user' AND work_id IS NULL "
    "AND subject_id = recipient_id) OR "
    "(kind = 'owner-changed' AND subject_type = 'user' AND work_id IS NULL)"
)


def upgrade() -> None:
    op.add_column(
        "memberships",
        sa.Column("owner_offer_expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "uq_memberships_owner_offer",
        "memberships",
        ["org_id"],
        unique=True,
        postgresql_where=sa.text("owner_offer_expires_at IS NOT NULL"),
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
    op.drop_index("uq_memberships_owner_offer", table_name="memberships")
    op.drop_column("memberships", "owner_offer_expires_at")
