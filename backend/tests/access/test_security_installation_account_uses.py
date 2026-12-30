"""Each place that gives the installation account a right (cloud-permissions R3)."""

import ast
from pathlib import Path

APP = Path(__file__).resolve().parents[2] / "app"
RIGHTS = {"is_platform_operator", "require_platform_operator", "PlatformOperator"}


def _uses() -> set[str]:
    found = set()

    def visit(node: ast.AST, path: str, function: str) -> None:
        for child in ast.iter_child_nodes(node):
            name = child.name if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef) else None
            if isinstance(child, ast.Name | ast.Attribute):
                used = child.id if isinstance(child, ast.Name) else child.attr
                if used in RIGHTS:
                    found.add(f"{path}:{function}")
            visit(child, path, name or function)

    for source in APP.rglob("*.py"):
        text = source.read_text(encoding="utf-8")
        if any(right in text for right in RIGHTS):
            visit(ast.parse(text), source.relative_to(APP).as_posix(), "<module>")
    return found


def test_every_use_of_the_installation_account_right_is_known() -> None:
    """A new use must not give this account a right inside an organization unseen.

    In the cloud the account enters no organization, so a use behind a bound organization
    is out of its reach. Before you add a line here, check that this holds for the new use.
    """
    assert _uses() == {
        "common/dependencies/auth.py:require_organization_owner",
        "common/dependencies/auth.py:require_platform_operator",
        "systems/access/identity/mfa.py:unenroll_factor",
        "systems/access/identity/server_admin_recovery.py:_operator",
        "systems/access/invite_links/requests.py:list_join_requests",
        "systems/access/users/account_operations.py:delete_user",
        "systems/access/users/account_operations.py:restore_user",
        "systems/access/users/account_operations.py:update_user",
        "systems/access/users/coordination.py:protect_owners",
        "systems/access/users/membership.py:is_platform_operator",
        "systems/access/users/membership.py:never_installation_account",
        "systems/access/users/membership.py:refused_as_member",
        "systems/access/users/profile.py:self_profile_response",
        "systems/access/users/security.py:checkpoint",
        "systems/access/users/sessions_router.py:_session_target",
        "systems/access/users/temporary_password.py:_refuse_owner",
        "systems/manage/audit/router.py:get_security_event",
        "systems/manage/audit/security_events.py:list_security_events",
        "systems/manage/backups/downloads.py:fresh_server_admin",
        "systems/manage/backups/policy_default.py:_owner_organization_timezone",
        "systems/manage/backups/router.py:admit_backup_export_download",
        "systems/manage/backups/router.py:get_backup_export",
        "systems/manage/backups/router.py:get_status",
        "systems/manage/backups/router.py:get_version",
        "systems/manage/backups/router.py:list_backups",
        "systems/manage/backups/router.py:queue_backup",
        "systems/manage/backups/router.py:queue_backup_export",
        "systems/manage/backups/router.py:update_policy",
        "systems/manage/health/installation.py:installation_status",
        "systems/manage/health/organization.py:_failed_jobs",
        "systems/manage/health/router.py:download_installation_diagnostics",
        "systems/manage/health/router.py:get_system_usage",
        "systems/manage/jobs/registry.py:_retry_backup",
        "systems/manage/jobs/router.py:list_jobs",
        "systems/manage/licensing/router.py:_status",
        "systems/manage/licensing/router.py:import_license",
        "systems/manage/workspace/security_router.py:update_workspace_security",
        "systems/platform/events/router.py:_reauthorize_in_database",
        "systems/platform/files/service.py:authorize_lifecycle",
        "systems/platform/scheduling/notification_creation.py:_installation_admin_ids",
        "systems/platform/scheduling/notification_creation.py:_server_admin_ids",
        "systems/server/access.py:get_server_identity",
        "systems/server/account_records.py:_lock_target_user",
        "systems/server/account_records.py:not_server_admin",
        "systems/server/separation.py:_operator_ids",
        "systems/server/startup.py:require_separated_server_admin",
    }
