"""Unit tests for the cloud server admin read routes and the three hidden Manage routes."""

from __future__ import annotations

from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity, get_current_user
from app.core.config import get_settings
from app.core.database.session import get_db
from app.main import create_app
from app.systems.access.users import email_setup
from app.systems.access.users.models import User, UserRole
from app.systems.manage.backups.service import BackupStateError
from app.systems.manage.health import (
    diagnostics,
    history,
    installation,
    organization,
    service,
    usage,
    usage_storage,
)
from app.systems.manage.health import router as health_router
from app.systems.manage.health.schemas import (
    InstallationStatus,
    InstallationWorker,
    MachineSnapshot,
    ProcessUsage,
    StorageSnapshot,
    UsageJobs,
)
from app.systems.manage.jobs import registry
from app.systems.manage.licensing import router as licensing_router
from app.systems.server.access import get_server_identity

NOW = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
ADMIN_ID = UUID("00000000-0000-4000-8000-000000000001")
SESSION_ID = UUID("00000000-0000-4000-8000-000000000002")
ORG_A = UUID("00000000-0000-4000-8000-0000000000a1")
ORG_B = UUID("00000000-0000-4000-8000-0000000000b2")
ERR_IDS = [UUID(f"00000000-0000-4000-8000-0000000001{i:02d}") for i in range(6)]

READY = {
    "status": "ready",
    "components": {
        name: {"status": "ready", "required": True}
        for name in ("database", "auth", "storage", "smtp")
    },
}
NO_HISTORY = history.HealthHistory(
    periods=(
        history.Period(
            part="files", kind="not_working", started_at=NOW - timedelta(minutes=10), ended_at=None
        ),
        history.Period(
            part="data",
            kind="slow",
            started_at=NOW - timedelta(hours=2),
            ended_at=NOW - timedelta(hours=1),
        ),
    ),
    slow=frozenset(),
    oldest_sample_at=NOW - timedelta(days=3),
    email_accepted_at=None,
    email_failed_at=None,
)
INST_STATUS = InstallationStatus(
    database_bytes=4096,
    database_measured_at=NOW,
    workers=[
        InstallationWorker(key="automations", state="running", last_seen_at=NOW),
        InstallationWorker(key="backup_runner", state="not_seen", last_seen_at=None),
    ],
)


def _admin_user() -> User:
    return User(
        id=ADMIN_ID, email="server@example.test", username="server-admin", status="active"
    )


def _server_client(db: Session | None = None) -> TestClient:
    app = create_app()
    user = _admin_user()
    app.dependency_overrides[get_server_identity] = lambda: CurrentIdentity(
        user=user,
        session_id=SESSION_ID,
        cookie_authenticated=False,
        setup_only=False,
        assurance_level="aal2",
    )
    app.dependency_overrides[get_db] = lambda: db if db is not None else Mock(spec=Session)
    return TestClient(app)


def _scope_context(tracker: list[UUID]):
    from contextlib import contextmanager

    @contextmanager
    def fake_worker_org(org_id: UUID):
        tracker.append(org_id)
        yield

    return fake_worker_org


@pytest.mark.parametrize(
    ("method", "path", "payload"),
    [
        ("GET", "/api/system/usage", None),
        ("GET", "/api/system/diagnostics/installation", None),
        ("PUT", "/api/license", {"text": "invalid"}),
    ],
)
def test_hidden_manage_routes_return_404_in_cloud(
    monkeypatch: pytest.MonkeyPatch, method: str, path: str, payload: dict[str, str] | None
) -> None:
    """Break caught: an old Manage server route remains reachable in cloud mode (M-5, R8)."""
    monkeypatch.setattr(get_settings(), "deployment_mode", "cloud")
    app = create_app()
    app.dependency_overrides[get_current_user] = _admin_user
    app.dependency_overrides[get_db] = lambda: Mock(spec=Session)
    response = TestClient(app).request(method, path, json=payload)

    assert response.status_code == 404


def test_hidden_manage_routes_stay_active_on_premise(monkeypatch: pytest.MonkeyPatch) -> None:
    """Break caught: gating cloud mode breaks existing on-premise route behavior (M-5)."""
    monkeypatch.setattr(get_settings(), "deployment_mode", "on_premise")
    monkeypatch.setattr(
        health_router, "current_membership", lambda db, person: SimpleNamespace(role=UserRole.ADMIN)
    )
    monkeypatch.setattr(health_router, "is_platform_operator", lambda db, user_id: True)
    monkeypatch.setattr(usage, "owner_read", lambda now=None: None)
    monkeypatch.setattr(usage, "_latest_processes", lambda: [])
    monkeypatch.setattr(usage, "database_connections", lambda db: [])
    monkeypatch.setattr(
        usage, "_usage_jobs", lambda db, person: UsageJobs(workers=[], active=[])
    )
    monkeypatch.setattr(
        usage,
        "_machine_snapshot",
        lambda: MachineSnapshot(
            cpu_percent=1.0, cpu_count=2, memory_used_bytes=10, memory_total_bytes=100
        ),
    )
    monkeypatch.setattr(
        usage_storage,
        "storage_and_history",
        lambda db, now: (
            StorageSnapshot(
                database_bytes=1,
                files_bytes=2,
                disk_used_bytes=3,
                disk_total_bytes=4,
                pool_open=1,
                pool_max=2,
            ),
            [],
        ),
    )
    monkeypatch.setattr(
        licensing_router, "current_membership", lambda db, person: SimpleNamespace(
            user_id=ADMIN_ID, role=UserRole.ADMIN.value
        )
    )
    monkeypatch.setattr(licensing_router, "require_fresh_exact_admin", lambda db, user_id: None)
    monkeypatch.setattr(licensing_router, "require_platform_operator", lambda db, user_id: None)
    monkeypatch.setattr(licensing_router, "stored_license", lambda db: None)
    monkeypatch.setattr(health_router, "require_fresh_exact_admin", lambda db, user_id: None)
    monkeypatch.setattr(health_router, "require_platform_operator", lambda db, user_id: None)
    monkeypatch.setattr(
        diagnostics,
        "installation_file",
        lambda db, person, version, now: diagnostics.InstallationDiagnostics(
            summary=diagnostics.InstallationSummary(
                kind="installation",
                generated_at=now,
                application_version=version,
                parts=[],
                problem_periods_30d=0,
                server_errors_30d=0,
                workers_not_running=[],
                database_bytes=None,
            ),
            versions=diagnostics.InstallationVersions(
                application=version, schema_revision=None, postgresql=None
            ),
            database=diagnostics.DatabaseSize(bytes=None, measured_at=None),
            workers=[],
            organizations=[],
            samples=diagnostics.SampleTable(columns=[], rows=[]),
            periods=[],
            server_errors=diagnostics.InstallationServerErrors(
                total_30d=0, truncated=False, items=[]
            ),
        ),
    )
    app = create_app()
    app.dependency_overrides[get_current_user] = _admin_user
    app.dependency_overrides[get_db] = lambda: Mock(spec=Session)
    client = TestClient(app)

    assert client.get("/api/system/usage").status_code == 200
    assert client.get("/api/system/diagnostics/installation").status_code == 200
    assert client.put("/api/license", json={"text": "invalid"}).status_code == 422


def test_server_status_returns_installation_with_no_organization(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: server status tries to read bound organization data or omits installation."""
    monkeypatch.setattr(service, "_cached", None)
    monkeypatch.setattr(service, "get_readiness_snapshot", lambda: READY)
    monkeypatch.setattr(history, "cached_history", lambda db: NO_HISTORY)
    monkeypatch.setattr(installation, "installation_status", lambda db, person: INST_STATUS)
    monkeypatch.setattr(
        organization,
        "organization_status",
        lambda db, person: (_ for _ in ()).throw(AssertionError("must not read organization")),
    )

    response = _server_client().get("/api/server/status")

    assert response.status_code == 200
    body = response.json()
    assert body["organization"] is None
    assert body["installation"]["database_bytes"] == 4096
    assert [worker["key"] for worker in body["installation"]["workers"]] == [
        "automations",
        "backup_runner",
    ]
    assert [part["key"] for part in body["parts"]] == ["data", "signing_in", "files", "email"]
    assert response.headers["Cache-Control"] == "no-store"


def test_server_health_periods_pages_like_system_health_periods(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: server health periods ignores limit/offset or alters response shape."""
    monkeypatch.setattr(history, "cached_history", lambda db: NO_HISTORY)

    response = _server_client().get("/api/server/health-periods?limit=1&offset=1")

    assert response.status_code == 200
    body = response.json()
    assert len(body["items"]) == 1
    assert body["items"][0]["part"] == "data"
    assert body["items"][0]["kind"] == "slow"
    assert body["pagination"] == {
        "limit": 1,
        "offset": 1,
        "count": 1,
        "total": 2,
        "total_is_capped": False,
        "has_more": False,
    }
    assert body["oldest_sample_at"] is not None


def test_server_usage_route_is_excluded_from_request_figures() -> None:
    """Break caught: polling /api/server/usage pollutes request summary and recent requests."""
    assert "/api/server/usage" in usage.EXCLUDED_ROUTES


def test_server_usage_sums_all_org_storage_and_caches_files_bytes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: storage.files_bytes reads one org or skips caching across 5s refreshes."""
    visited: list[UUID] = []
    monkeypatch.setattr(diagnostics, "organization_ids", lambda: [ORG_A, ORG_B])
    monkeypatch.setattr(usage_storage, "worker_organization", _scope_context(visited))
    monkeypatch.setattr(usage_storage, "AuditSession", lambda bind: nullcontext(Mock(spec=Session)))
    monkeypatch.setattr(usage_storage, "get_engine", lambda: object())
    monkeypatch.setattr(
        usage_storage.installation,
        "storage_used_bytes",
        lambda db, org_id=None: 120 if org_id == ORG_A else 380,
    )
    monkeypatch.setattr(usage_storage, "_read_db_storage", lambda db, now: (8192, []))
    monkeypatch.setattr(usage_storage, "_disk_usage", lambda: (1000, 5000))
    monkeypatch.setattr(
        usage_storage,
        "get_settings",
        lambda: SimpleNamespace(database_pool_size=5, database_max_overflow=5, api_workers=1),
    )
    tick = [100.0]
    monkeypatch.setattr(usage_storage, "monotonic", lambda: tick[0])
    with usage_storage._cache_lock:
        usage_storage._cached_at = None
        usage_storage._all_files_cache = None
    try:
        db = Mock(spec=Session)
        db.begin_nested.side_effect = lambda: nullcontext()
        db.scalar.return_value = 3
        first, _ = usage_storage.storage_and_history(db, NOW, all_organizations=True)
        tick[0] = 105.0
        second, _ = usage_storage.storage_and_history(db, NOW, all_organizations=True)
        assert first.files_bytes == 500
        assert second.files_bytes == 500
        assert visited == [ORG_A, ORG_B]
    finally:
        with usage_storage._cache_lock:
            usage_storage._cached_at = None
            usage_storage._all_files_cache = None


def test_server_usage_sums_and_caches_active_jobs_across_organizations(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: active jobs loop every org on each 5s refresh or double-count backups."""
    from app.systems.server import monitoring_jobs

    visited: list[UUID | None] = []
    current_org: list[UUID | None] = [None]
    from contextlib import contextmanager

    @contextmanager
    def track_org(org_id: UUID):
        current_org[0] = org_id
        visited.append(org_id)
        try:
            yield
        finally:
            current_org[0] = None

    def fake_job_counts(db, instance, *, states=None, backups="exclude"):
        if backups == "only":
            visited.append(None)
            return [("backup", "queued", 1)]
        if current_org[0] == ORG_A:
            return [("report-run", "pending", 2), ("post-publish", "running", 1)]
        return [("report-run", "pending", 3)]

    tick = [200.0]
    monkeypatch.setattr(monitoring_jobs, "monotonic", lambda: tick[0])
    monkeypatch.setattr(monitoring_jobs.diagnostics, "organization_ids", lambda: [ORG_A, ORG_B])
    monkeypatch.setattr(monitoring_jobs, "worker_organization", track_org)
    monkeypatch.setattr(
        monitoring_jobs, "AuditSession", lambda bind: nullcontext(Mock(spec=Session))
    )
    monkeypatch.setattr(monitoring_jobs, "get_engine", lambda: object())
    monkeypatch.setattr(monitoring_jobs, "installation_id", lambda db: "inst-1")
    monkeypatch.setattr(monitoring_jobs.registry, "job_counts", fake_job_counts)
    monkeypatch.setattr(usage, "owner_read", lambda now=None: None)
    monkeypatch.setattr(usage, "utc_now", lambda: NOW)
    monkeypatch.setattr(
        usage,
        "_latest_processes",
        lambda: [
            ProcessUsage(label="API server", cpu_percent=1.0, memory_bytes=10, started_at=NOW)
        ],
    )
    monkeypatch.setattr(
        usage,
        "_machine_snapshot",
        lambda: MachineSnapshot(
            cpu_percent=5.0, cpu_count=2, memory_used_bytes=10, memory_total_bytes=100
        ),
    )
    monkeypatch.setattr(usage, "database_connections", lambda db: [])
    monkeypatch.setattr(installation, "installation_status", lambda db, person: INST_STATUS)
    monkeypatch.setattr(
        usage_storage,
        "storage_and_history",
        lambda db, now, *, all_organizations=False: (
            StorageSnapshot(
                database_bytes=4096,
                files_bytes=500 if all_organizations else 0,
                disk_used_bytes=100,
                disk_total_bytes=200,
                pool_open=2,
                pool_max=10,
            ),
            [],
        ),
    )
    monitoring_jobs.reset_cache()
    try:
        client = _server_client()
        first = client.get("/api/server/usage")
        tick[0] = 205.0
        second = client.get("/api/server/usage")
        assert first.status_code == 200
        assert second.status_code == 200
        assert first.json()["jobs"]["active"] == [
            {"kind": "backup", "state": "queued", "count": 1},
            {"kind": "post-publish", "state": "running", "count": 1},
            {"kind": "report-run", "state": "pending", "count": 5},
        ]
        assert second.json()["jobs"]["active"] == first.json()["jobs"]["active"]
        assert first.json()["storage"]["files_bytes"] == 500
        # One unbound backup pass plus one pass per organization; cached on the 5s refresh.
        assert visited == [None, ORG_A, ORG_B]
    finally:
        monitoring_jobs.reset_cache()


def test_server_jobs_counts_all_orgs_and_backups_without_private_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: jobs endpoint drops failed counts, double-counts backups, or leaks labels."""
    from app.systems.server import monitoring_jobs

    current_org: list[UUID | None] = [None]
    from contextlib import contextmanager

    @contextmanager
    def track_org(org_id: UUID):
        current_org[0] = org_id
        try:
            yield
        finally:
            current_org[0] = None

    def fake_job_counts(db, instance, *, states=None, backups="exclude"):
        assert states is None
        if backups == "only":
            return [("backup", "failed", 1), ("backup", "succeeded", 4)]
        if current_org[0] == ORG_A:
            return [("report-run", "failed", 2), ("post-publish", "pending", 1)]
        return [("report-run", "failed", 3)]

    monkeypatch.setattr(monitoring_jobs.diagnostics, "organization_ids", lambda: [ORG_A, ORG_B])
    monkeypatch.setattr(monitoring_jobs, "worker_organization", track_org)
    monkeypatch.setattr(
        monitoring_jobs, "AuditSession", lambda bind: nullcontext(Mock(spec=Session))
    )
    monkeypatch.setattr(monitoring_jobs, "get_engine", lambda: object())
    monkeypatch.setattr(monitoring_jobs, "installation_id", lambda db: "inst-1")
    monkeypatch.setattr(monitoring_jobs.registry, "job_counts", fake_job_counts)

    response = _server_client().get("/api/server/jobs")

    assert response.status_code == 200
    assert response.json() == {
        "counts": [
            {"kind": "backup", "state": "failed", "count": 1},
            {"kind": "backup", "state": "succeeded", "count": 4},
            {"kind": "post-publish", "state": "pending", "count": 1},
            {"kind": "report-run", "state": "failed", "count": 5},
        ]
    }
    assert all(set(item) == {"kind", "state", "count"} for item in response.json()["counts"])


def test_server_jobs_returns_503_when_installation_id_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: backup identity failure exposes raw error instead of 503."""
    from app.systems.server import monitoring_jobs

    monkeypatch.setattr(
        monitoring_jobs, "AuditSession", lambda bind: nullcontext(Mock(spec=Session))
    )
    monkeypatch.setattr(monitoring_jobs, "get_engine", lambda: object())
    monkeypatch.setattr(
        monitoring_jobs,
        "installation_id",
        lambda db: (_ for _ in ()).throw(BackupStateError("backup_identity_conflict")),
    )

    response = _server_client().get("/api/server/jobs")

    assert response.status_code == 503
    assert response.json()["detail"] == {
        "code": "jobs_unavailable",
        "message": "Job metadata is unavailable",
    }


def test_server_errors_merges_scopes_orders_correctly_and_pages_without_gaps(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: errors drop org rows, duplicate nulls, mis-order across scopes, or leak org."""
    from contextlib import contextmanager

    from app.systems.server import monitoring_errors

    def row(idx: int, minutes_ago: int):
        return SimpleNamespace(
            request_id=ERR_IDS[idx],
            occurred_at=NOW - timedelta(minutes=minutes_ago),
            status=500,
            method="GET",
            route=f"/api/r/{idx}",
        )

    by_scope = {
        ORG_A: [row(0, 10), row(1, 30)],
        ORG_B: [row(2, 5), row(3, 20)],
        None: [row(4, 15), row(5, 40)],
    }
    current_org: list[UUID | None] = [None]

    @contextmanager
    def track_org(org_id: UUID):
        current_org[0] = org_id
        try:
            yield
        finally:
            current_org[0] = None

    class FakeDb:
        def scalar(self, _stmt):
            return len(by_scope[current_org[0]])

        def execute(self, _stmt):
            return SimpleNamespace(all=lambda: list(by_scope[current_org[0]]))

        def rollback(self):
            return None

    monkeypatch.setattr(monitoring_errors.diagnostics, "organization_ids", lambda: [ORG_A, ORG_B])
    monkeypatch.setattr(monitoring_errors, "worker_organization", track_org)
    monkeypatch.setattr(monitoring_errors, "AuditSession", lambda bind: nullcontext(FakeDb()))
    monkeypatch.setattr(monitoring_errors, "get_engine", lambda: object())

    client = _server_client()
    page_1 = client.get("/api/server/errors?limit=2&offset=0")
    page_2 = client.get("/api/server/errors?limit=2&offset=2")
    page_3 = client.get("/api/server/errors?limit=2&offset=4")
    unsupported_search = client.get("/api/server/errors?search=foo")
    unsupported_deleted = client.get("/api/server/errors?deleted=only")

    assert page_1.status_code == page_2.status_code == page_3.status_code == 200
    assert [UUID(item["request_id"]) for item in page_1.json()["items"]] == [ERR_IDS[2], ERR_IDS[0]]
    assert [UUID(item["request_id"]) for item in page_2.json()["items"]] == [ERR_IDS[4], ERR_IDS[3]]
    assert [UUID(item["request_id"]) for item in page_3.json()["items"]] == [ERR_IDS[1], ERR_IDS[5]]
    assert page_1.json()["pagination"] == {
        "limit": 2, "offset": 0, "count": 2, "total": 6, "total_is_capped": False, "has_more": True,
    }
    assert page_3.json()["pagination"]["has_more"] is False
    for item in page_1.json()["items"]:
        assert set(item) == {"request_id", "occurred_at", "status", "method", "route"}
    assert unsupported_search.status_code == 422
    assert unsupported_deleted.status_code == 422


def test_server_diagnostics_omits_organizations_and_error_org_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: cloud diagnostics exposes organizations list or error org_id."""
    error_row = SimpleNamespace(
        request_id=ERR_IDS[0],
        occurred_at=NOW,
        status=500,
        method="GET",
        route="/api/records/{record_id}",
        org_id=ORG_A,
    )
    monkeypatch.setattr(history, "read_samples", lambda db, since: [])
    monkeypatch.setattr(history, "history_from", lambda db, samples, now: NO_HISTORY)
    monkeypatch.setattr(service, "get_readiness_snapshot", lambda: READY)
    monkeypatch.setattr(service, "_cached", None)
    monkeypatch.setattr(
        installation, "installation_status", lambda db, person, now=None: INST_STATUS
    )
    monkeypatch.setattr(
        diagnostics,
        "_every_organization",
        lambda since: (
            [diagnostics.OrganizationStorageTotal(org_id=ORG_A, storage_used_bytes=99)],
            1,
            [error_row],
        ),
    )
    db = Mock(spec=Session)
    db.scalar.side_effect = ["rev123", "16.1"]

    response = _server_client(db).get("/api/server/diagnostics")

    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert 'attachment; filename="slateops-diagnostics-installation-' in (
        response.headers["Content-Disposition"]
    )
    body = response.json()
    assert "organizations" not in body
    assert str(ORG_A) not in response.text
    assert set(body["server_errors"]["items"][0]) == {
        "request_id",
        "occurred_at",
        "status",
        "method",
        "route",
    }
    schema = create_app().openapi()["components"]["schemas"]["ServerDiagnostics"]
    assert "organizations" not in schema["properties"]
    err_schema = create_app().openapi()["components"]["schemas"]["OrganizationServerError"]
    assert "org_id" not in err_schema["properties"]


@pytest.mark.parametrize(
    ("configured", "accepted_ago", "failed_ago", "expected"),
    [
        (False, None, None, "not_set_up"),
        (True, None, None, "set_up"),
        (True, timedelta(hours=1), None, "working"),
        (True, timedelta(hours=2), timedelta(minutes=30), "not_working"),
    ],
)
def test_server_email_reports_status_without_credentials(
    monkeypatch: pytest.MonkeyPatch,
    configured: bool,
    accepted_ago: timedelta | None,
    failed_ago: timedelta | None,
    expected: str,
) -> None:
    """Break caught: email endpoint misreports status word or leaks host/address/password."""
    from app.systems.server import monitoring_router

    accepted_at = NOW - accepted_ago if accepted_ago is not None else None
    failed_at = NOW - failed_ago if failed_ago is not None else None
    monkeypatch.setattr(email_setup, "email_configured", lambda: configured)
    monkeypatch.setattr(history, "email_signals", lambda db: (accepted_at, failed_at))
    monkeypatch.setattr(monitoring_router, "utc_now", lambda: NOW)

    response = _server_client().get("/api/server/email")

    assert response.status_code == 200
    assert response.json() == {
        "configured": configured,
        "status": expected,
        "last_accepted_at": accepted_at.isoformat().replace("+00:00", "Z") if accepted_at else None,
        "last_failed_at": failed_at.isoformat().replace("+00:00", "Z") if failed_at else None,
    }


def test_server_errors_handles_database_error_and_registry_job_counts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: registry.job_counts ignores backups mode or states filter."""
    from sqlalchemy import column

    db = Mock(spec=Session)
    db.execute.return_value.all.return_value = [("report-run", "failed", 2)]
    cols = SimpleNamespace(kind=column("kind"), state=column("state"))
    monkeypatch.setattr(registry, "jobs_query", lambda inst: (None, cols))

    assert registry.job_counts(db, "inst-1", backups="exclude") == [("report-run", "failed", 2)]
    excluded_sql = str(db.execute.call_args.args[0])
    assert "!=" in excluded_sql

    registry.job_counts(db, "inst-1", states=("pending",), backups="only")
    only_sql = str(db.execute.call_args.args[0])
    assert "IN" in only_sql
    assert "!=" not in only_sql

    db.execute.side_effect = SQLAlchemyError("boom")
    with pytest.raises(SQLAlchemyError):
        registry.job_counts(db, "inst-1")
