"""add server notification kinds

Upgrade: extends ``ck_in_app_notifications_organization`` and
``ck_in_app_notifications_reference`` so ``part-stopped``
(``system_health_sample``) and ``new-release`` (``update_status``) are allowed
with ``org_id IS NULL`` and ``work_id IS NULL``. ``ck_audit_logs_organization``
lets the audit rows of both kinds have no organization, as ``backup-failed`` does.

Downgrade: restores the prior check constraints without deleting rows.
PostgreSQL refuses the downgrade if ``part-stopped`` or ``new-release`` rows, or
their audit rows, still exist.

Revision ID: e7b9c2d4a8f1
Revises: c62577ef0fa5
Create Date: 2026-12-30 15:05:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "e7b9c2d4a8f1"
down_revision: str | None = "c62577ef0fa5"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD_ORGANIZATION_CHECK = "(kind = 'backup-failed') = (org_id IS NULL)"
_NEW_ORGANIZATION_CHECK = (
    "(kind IN ('backup-failed', 'part-stopped', 'new-release')) = (org_id IS NULL)"
)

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
    "AND work_id IS NULL AND org_id IS NOT NULL)"
)
_NEW_REFERENCE_CHECK = (
    f"{_OLD_REFERENCE_CHECK} OR "
    "(kind = 'part-stopped' AND subject_type = 'system_health_sample' "
    "AND work_id IS NULL AND org_id IS NULL) OR "
    "(kind = 'new-release' AND subject_type = 'update_status' "
    "AND work_id IS NULL AND org_id IS NULL)"
)

_AUDIT_ORGANIZATION_CHECK = """org_id IS NOT NULL OR entity_type IN ('users','platform_settings',
'platform_operators','backup_policies','backup_runs','backup_export_operations',
'update_statuses','installation_licenses') OR COALESCE((
COALESCE(NULLIF("after", 'null'::jsonb), "before") -> 'org_id' = 'null'::jsonb
AND ((entity_type = 'files' AND COALESCE(NULLIF("after", 'null'::jsonb),
"before") ->> 'purpose' = 'user_avatar') OR
(entity_type = 'in_app_notifications' AND COALESCE(NULLIF("after", 'null'::jsonb),
"before") ->> 'kind' {kinds}))), false)"""


def _audit_organization_check(kinds: str) -> None:
    op.drop_constraint("ck_audit_logs_organization", "audit_logs", type_="check")
    op.create_check_constraint(
        "ck_audit_logs_organization", "audit_logs", _AUDIT_ORGANIZATION_CHECK.format(kinds=kinds)
    )


def upgrade() -> None:
    _audit_organization_check("IN ('backup-failed','part-stopped','new-release')")
    op.drop_constraint(
        "ck_in_app_notifications_organization", "in_app_notifications", type_="check"
    )
    op.create_check_constraint(
        "ck_in_app_notifications_organization",
        "in_app_notifications",
        _NEW_ORGANIZATION_CHECK,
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
    _audit_organization_check("= 'backup-failed'")
    op.drop_constraint(
        "ck_in_app_notifications_reference", "in_app_notifications", type_="check"
    )
    op.create_check_constraint(
        "ck_in_app_notifications_reference",
        "in_app_notifications",
        _OLD_REFERENCE_CHECK,
    )
    op.drop_constraint(
        "ck_in_app_notifications_organization", "in_app_notifications", type_="check"
    )
    op.create_check_constraint(
        "ck_in_app_notifications_organization",
        "in_app_notifications",
        _OLD_ORGANIZATION_CHECK,
    )
