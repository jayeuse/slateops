"""PostgreSQL integration tests for cloud server admin read routes (cloud-permissions P2).

Covers acceptance criteria M-1 to M-5 against real committed rows and row-level security.
Not run by the implementation sub-agent; the parent runs integration tests on the disposable
PostgreSQL stack.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies import get_current_user
from app.core.config import get_settings
from app.core.database.session import get_db
from app.main import create_app
from app.systems.access.users.models import Membership, User
from app.systems.manage.backups.models import BackupRun
from app.systems.manage.health import history, service, usage_storage
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.openview.reports.models import Report
from app.systems.platform.files.models import File
from app.systems.platform.scheduling.models import ScheduledWork
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.modules.models import Module
from app.systems.server import monitoring_jobs
from tests.auth.session_policy_support import PolicyWorld
from tests.organization_scope_support import scoped_override
from tests.runtime.health_support import (
    add_sample,
    add_server_error,
    clear_samples,
    owner_engine,
    remove_server_errors,
)

pytest_plugins = ("tests.auth.session_policy_support",)
pytestmark = pytest.mark.integration

READY = {
    "status": "ready",
    "components": {
        name: {"status": "ready", "required": True}
        for name in ("database", "auth", "storage", "smtp")
    },
}
ROUTES = (
    "/api/server/status",
    "/api/server/health-periods?limit=5&offset=0",
    "/api/server/usage",
    "/api/server/errors?limit=2&offset=0",
    "/api/server/jobs",
    "/api/server/diagnostics",
    "/api/server/email",
)


@dataclass(frozen=True, slots=True)
class SeededWorld:
    org_a: UUID
    org_b: UUID
    org_a_name: str
    org_b_name: str
    report_a_name: str
    report_b_name: str
    backup_queued_name: str
    backup_failed_name: str
    org_a_admin_id: UUID
    error_ids_newest_first: list[UUID]
    baseline_files_bytes: int
    baseline_report_pending: int
    baseline_report_failed: int
    baseline_backup_queued: int
    baseline_backup_failed: int


def _insert_org(org_id: UUID, label: str) -> str:
    display_name = f"TenantCorp{label}{org_id.hex[:8]}"
    with owner_engine().begin() as connection:
        connection.execute(
            WorkspaceProfile.__table__.insert().values(
                id=org_id,
                slug=f"srv-mon-{label.lower()}-{org_id}",
                display_name=display_name,
                timezone="UTC",
                locale="en-US",
            )
        )
    return display_name


def _insert_admin(org_id: UUID) -> UUID:
    user_id = uuid7()
    with owner_engine().begin() as connection:
        connection.execute(
            User.__table__.insert().values(
                id=user_id,
                email=f"srv-mon-{user_id}@example.test",
                username=f"srv-mon-{user_id.hex[:16]}",
                status="active",
            )
        )
        connection.execute(
            Membership.__table__.insert().values(
                id=uuid7(),
                org_id=org_id,
                user_id=user_id,
                role="admin",
                status="active",
            )
        )
    return user_id


def _insert_file(org_id: UUID, creator_id: UUID, size: int) -> None:
    with owner_engine().begin() as connection:
        connection.execute(
            File.__table__.insert().values(
                id=uuid7(),
                org_id=org_id,
                purpose="workspace_logo",
                creator_id=creator_id,
                filename="logo.png",
                expected_size=size,
                actual_size=size,
                digest="a" * 64,
                object_key=uuid4().hex,
                state="ready",
                is_deleted=False,
            )
        )


def _insert_report_jobs(
    org_id: UUID,
    report_name: str,
    now: datetime,
    *,
    pending_count: int,
    failed_count: int,
) -> None:
    dept_id, mod_id, report_id = uuid7(), uuid7(), uuid7()
    with owner_engine().begin() as connection:
        connection.execute(
            Department.__table__.insert().values(
                id=dept_id, org_id=org_id, department_name=f"Dept-{report_name}", is_deleted=False
            )
        )
        connection.execute(
            Module.__table__.insert().values(
                id=mod_id,
                org_id=org_id,
                department_id=dept_id,
                module_name=f"Mod-{report_name}",
                is_deleted=False,
            )
        )
        connection.execute(
            Report.__table__.insert().values(
                id=report_id,
                org_id=org_id,
                module_id=mod_id,
                name=report_name,
                revision=1,
                recipe={},
                is_deleted=False,
            )
        )
        for index in range(pending_count):
            when = now - timedelta(minutes=10 + index)
            connection.execute(
                ScheduledWork.__table__.insert().values(
                    org_id=org_id,
                    id=uuid7(),
                    kind="report-run",
                    report_id=report_id,
                    scheduled_for=when,
                    next_attempt_at=when,
                    state="pending",
                    attempt_count=0,
                )
            )
        for index in range(failed_count):
            when = now - timedelta(minutes=30 + index)
            connection.execute(
                ScheduledWork.__table__.insert().values(
                    org_id=org_id,
                    id=uuid7(),
                    kind="report-run",
                    report_id=report_id,
                    scheduled_for=when,
                    next_attempt_at=when,
                    state="failed",
                    attempt_count=5,
                    last_attempt_started_at=when,
                    finished_at=when + timedelta(seconds=1),
                    failure_code="attempts_exhausted",
                )
            )


def _insert_backups(
    instance: str, requester_id: UUID, now: datetime, queued_name: str, failed_name: str
) -> list[UUID]:
    queued_id, failed_id = uuid7(), uuid7()
    with owner_engine().begin() as connection:
        connection.execute(
            BackupRun.__table__.insert().values(
                id=queued_id,
                installation_id=instance,
                name=queued_name,
                provenance="manual",
                requester_id=requester_id,
                idempotency_hash=hashlib.sha256(queued_name.encode()).hexdigest(),
                schedule="disabled",
                retention_days=30,
                requested_at=now - timedelta(minutes=5),
                state="queued",
                is_deleted=False,
            )
        )
        connection.execute(
            BackupRun.__table__.insert().values(
                id=failed_id,
                installation_id=instance,
                name=failed_name,
                provenance="manual",
                requester_id=requester_id,
                idempotency_hash=hashlib.sha256(failed_name.encode()).hexdigest(),
                schedule="disabled",
                retention_days=30,
                requested_at=now - timedelta(minutes=15),
                state="failed",
                claim_id=uuid7(),
                claimed_schedule="disabled",
                claimed_retention_days=30,
                started_at=now - timedelta(minutes=14),
                finished_at=now - timedelta(minutes=13),
                failure_code="backup_failed",
                is_deleted=False,
            )
        )
    return [queued_id, failed_id]


def _reset_caches() -> None:
    monitoring_jobs.reset_cache()
    with usage_storage._cache_lock:
        usage_storage._cached_at = None
        usage_storage._all_files_cache = None
        usage_storage._files_cache.clear()


@pytest.fixture
def seeded(policy_world: PolicyWorld, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(service, "_cached", None)
    monkeypatch.setattr(service, "get_readiness_snapshot", lambda: READY)
    monkeypatch.setattr(history, "_cached", None)
    _reset_caches()
    clear_samples()

    with owner_engine().connect() as connection:
        instance = str(
            connection.scalar(text("SELECT current_setting('cluster_name', true)")) or ""
        )
        baseline_files = int(
            connection.scalar(
                select(func.coalesce(func.sum(File.actual_size), 0)).where(
                    File.state.in_(("ready", "deleting")), File.actual_size.is_not(None)
                )
            )
            or 0
        )
        baseline_pending = int(
            connection.scalar(
                select(func.count()).where(
                    ScheduledWork.kind == "report-run", ScheduledWork.state == "pending"
                )
            )
            or 0
        )
        baseline_failed = int(
            connection.scalar(
                select(func.count()).where(
                    ScheduledWork.kind == "report-run", ScheduledWork.state == "failed"
                )
            )
            or 0
        )
        baseline_bk_queued = int(
            connection.scalar(select(func.count()).where(BackupRun.state == "queued")) or 0
        )
        baseline_bk_failed = int(
            connection.scalar(select(func.count()).where(BackupRun.state == "failed")) or 0
        )

    assert instance, "test PostgreSQL cluster_name must be set"
    org_a, org_b = uuid7(), uuid7()
    org_a_name = _insert_org(org_a, "Alpha")
    org_b_name = _insert_org(org_b, "Beta")
    admin_a = _insert_admin(org_a)
    admin_b = _insert_admin(org_b)
    _insert_file(org_a, admin_a, 100)
    _insert_file(org_b, admin_b, 250)

    now = datetime.now(UTC)
    report_a_name = f"SecretReportAlpha{org_a.hex[:8]}"
    report_b_name = f"SecretReportBeta{org_b.hex[:8]}"
    backup_queued_name = f"SecretBackupQueued{uuid4().hex[:8]}"
    backup_failed_name = f"SecretBackupFailed{uuid4().hex[:8]}"
    _insert_report_jobs(org_a, report_a_name, now, pending_count=1, failed_count=1)
    _insert_report_jobs(org_b, report_b_name, now, pending_count=2, failed_count=1)
    backup_ids = _insert_backups(
        instance, policy_world.actor_id, now, backup_queued_name, backup_failed_name
    )

    # Interleaved timestamps across org A, org B and unbound rows, newest first.
    error_specs = [
        (org_b, now + timedelta(seconds=60)),
        (None, now + timedelta(seconds=50)),
        (org_a, now + timedelta(seconds=40)),
        (org_b, now + timedelta(seconds=30)),
        (org_a, now + timedelta(seconds=20)),
        (None, now + timedelta(seconds=10)),
    ]
    error_ids = [uuid7() for _ in error_specs]
    for error_id, (scope_org, moment) in zip(error_ids, error_specs, strict=True):
        add_server_error(error_id, org_id=scope_org, occurred_at=moment)

    minute = now.replace(second=0, microsecond=0)
    add_sample(minute - timedelta(minutes=2), database_bytes=4096)
    add_sample(minute - timedelta(minutes=1), files_status="not_working", files_ms=2000)

    try:
        yield SeededWorld(
            org_a=org_a,
            org_b=org_b,
            org_a_name=org_a_name,
            org_b_name=org_b_name,
            report_a_name=report_a_name,
            report_b_name=report_b_name,
            backup_queued_name=backup_queued_name,
            backup_failed_name=backup_failed_name,
            org_a_admin_id=admin_a,
            error_ids_newest_first=error_ids,
            baseline_files_bytes=baseline_files,
            baseline_report_pending=baseline_pending,
            baseline_report_failed=baseline_failed,
            baseline_backup_queued=baseline_bk_queued,
            baseline_backup_failed=baseline_bk_failed,
        )
    finally:
        _reset_caches()
        remove_server_errors(*error_ids)
        clear_samples()
        with owner_engine().begin() as connection:
            connection.execute(
                text("DELETE FROM public.backup_runs WHERE id = ANY(:ids)"),
                {"ids": backup_ids},
            )
            org_params = {"ids": [org_a, org_b]}
            for table in (
                "scheduled_work",
                "reports",
                "modules",
                "departments",
                "files",
                "memberships",
            ):
                connection.execute(
                    text(f"DELETE FROM public.{table} WHERE org_id = ANY(:ids)"), org_params
                )
            connection.execute(
                text("DELETE FROM public.organizations WHERE id = ANY(:ids)"), org_params
            )
            connection.execute(
                text("DELETE FROM public.users WHERE id = ANY(:ids)"),
                {"ids": [admin_a, admin_b]},
            )


def test_server_monitoring_routes_return_aggregated_data_without_org_details(
    policy_world: PolicyWorld, seeded: SeededWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """M-1, M-2, M-3, M-4: all seven routes return 200 with summed data and no org leaks."""
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    policy_world.factor_status = "verified"
    headers = policy_world.headers("aal2")
    with Session(policy_world.owner) as db:
        world_org = db.get(WorkspaceProfile, policy_world.org_id)
        world_org_name = world_org.display_name if world_org is not None else ""

    forbidden = [
        str(seeded.org_a),
        str(seeded.org_b),
        str(policy_world.org_id),
        seeded.org_a_name,
        seeded.org_b_name,
        seeded.report_a_name,
        seeded.report_b_name,
        seeded.backup_queued_name,
        seeded.backup_failed_name,
    ]
    if world_org_name:
        forbidden.append(world_org_name)

    responses = {}
    for route in ROUTES:
        response = policy_world.client.get(route, headers=headers)
        assert response.status_code == 200, (route, response.text)
        for secret in forbidden:
            assert secret not in response.text, (route, secret)
        responses[route] = response

    status_body = responses["/api/server/status"].json()
    assert status_body["organization"] is None
    assert status_body["installation"]["database_bytes"] == 4096

    periods_body = responses["/api/server/health-periods?limit=5&offset=0"].json()
    assert periods_body["items"][0]["part"] == "files"

    usage_body = responses["/api/server/usage"].json()
    assert usage_body["storage"]["files_bytes"] == seeded.baseline_files_bytes + 350
    active = {(item["kind"], item["state"]): item["count"] for item in usage_body["jobs"]["active"]}
    assert active[("report-run", "pending")] == seeded.baseline_report_pending + 3
    assert active[("backup", "queued")] == seeded.baseline_backup_queued + 1

    jobs_body = responses["/api/server/jobs"].json()
    counts = {(item["kind"], item["state"]): item["count"] for item in jobs_body["counts"]}
    assert counts[("report-run", "pending")] == seeded.baseline_report_pending + 3
    assert counts[("report-run", "failed")] == seeded.baseline_report_failed + 2
    assert counts[("backup", "queued")] == seeded.baseline_backup_queued + 1
    assert counts[("backup", "failed")] == seeded.baseline_backup_failed + 1
    assert all(set(item) == {"kind", "state", "count"} for item in jobs_body["counts"])

    diag_response = responses["/api/server/diagnostics"]
    assert "attachment; filename=\"slateops-diagnostics-installation-" in (
        diag_response.headers["Content-Disposition"]
    )
    diag_body = diag_response.json()
    assert "organizations" not in diag_body
    assert "org_id" not in diag_response.text

    email_body = responses["/api/server/email"].json()
    assert set(email_body) == {"configured", "status", "last_accepted_at", "last_failed_at"}

    page_1 = responses["/api/server/errors?limit=2&offset=0"].json()
    page_2 = policy_world.client.get("/api/server/errors?limit=2&offset=2", headers=headers).json()
    page_3 = policy_world.client.get("/api/server/errors?limit=2&offset=4", headers=headers).json()
    ids_1 = [UUID(item["request_id"]) for item in page_1["items"]]
    ids_2 = [UUID(item["request_id"]) for item in page_2["items"]]
    ids_3 = [UUID(item["request_id"]) for item in page_3["items"]]
    assert ids_1 + ids_2 + ids_3 == seeded.error_ids_newest_first
    assert len(set(ids_1 + ids_2 + ids_3)) == 6
    assert all(
        set(item) == {"request_id", "occurred_at", "status", "method", "route"}
        for item in page_1["items"] + page_2["items"] + page_3["items"]
    )


def test_hidden_manage_routes_answer_404_in_cloud_and_stay_open_on_premise(
    policy_world: PolicyWorld, seeded: SeededWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """M-5: hidden Manage routes return 404 to an org admin in cloud and work on-premise."""
    on_prem_headers = policy_world.headers("aal2")
    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    assert policy_world.client.get("/api/system/usage", headers=on_prem_headers).status_code == 200
    assert (
        policy_world.client.get(
            "/api/system/diagnostics/installation", headers=on_prem_headers
        ).status_code
        == 200
    )
    assert (
        policy_world.client.put(
            "/api/license", json={"text": "invalid"}, headers=on_prem_headers
        ).status_code
        == 422
    )

    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    with Session(policy_world.owner) as db:
        org_admin = db.get(User, seeded.org_a_admin_id)
        assert org_admin is not None
        app = create_app()
        app.dependency_overrides[get_db] = lambda: db
        app.dependency_overrides[get_current_user] = scoped_override(
            lambda: org_admin, org_id=seeded.org_a
        )
        client = TestClient(app)
        assert client.get("/api/system/usage").status_code == 404
        assert client.get("/api/system/diagnostics/installation").status_code == 404
        assert client.put("/api/license", json={"text": "invalid"}).status_code == 404
