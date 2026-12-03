"""LU-C1 to LU-C9: the in-memory request telemetry and the owner-only usage read.

The collector keeps bounded samples of finished API requests and the live machine
read is only for the installation owner. These tests own the collection rules of
``usage.py`` and the access outcome of ``GET /api/system/usage``.
"""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import get_current_user
from app.core.database.session import get_db
from app.main import create_app
from app.systems.access.users.models import UserRole
from app.systems.manage.health import router as health_router
from app.systems.manage.health import usage, usage_storage
from app.systems.manage.health.schemas import (
    MachineSnapshot,
    ProcessUsage,
    StorageSnapshot,
    UsageJobs,
)

NOW = datetime(2026, 11, 2, 10, 45, tzinfo=UTC)
OWNER_ID = UUID("00000000-0000-4000-8000-0000000000aa")


class _Clock:
    """A settable wall clock for ``usage.utc_now``."""

    def __init__(self, now: datetime) -> None:
        self.now = now

    def __call__(self) -> datetime:
        return self.now


class _Savepoint:
    """The context manager ``Session.begin_nested()`` returns."""

    def __enter__(self) -> None:
        return None

    def __exit__(self, *exc: object) -> bool:
        return False


@pytest.fixture(autouse=True)
def empty_telemetry():
    usage._requests.clear()
    yield
    usage._requests.clear()


def _record(
    clock: _Clock,
    route: str,
    *,
    method: str = "GET",
    status: int = 200,
    duration_ms: int = 10,
    reference: str = "req00001",
) -> None:
    clock.now += timedelta(milliseconds=1)
    usage.record_request(
        method=method,
        route=route,
        status=status,
        duration_ms=duration_ms,
        reference=reference,
    )


def test_lu_c3_the_collector_skips_its_own_reads_and_probes_but_keeps_unknown_routes(
    monkeypatch,
):
    clock = _Clock(NOW)
    monkeypatch.setattr(usage, "utc_now", clock)

    for route in sorted(usage.EXCLUDED_ROUTES):
        _record(clock, route)
    # The excluded set wins whatever the method or the outcome.
    _record(clock, "/api/health", status=500)

    assert usage.recent_requests() == []
    assert usage.route_timings(NOW) == []

    # Starlette names a path no route matched "unknown"; the log keeps it.
    _record(clock, "unknown", status=404, duration_ms=3)

    assert [(row.route, row.status) for row in usage.recent_requests()] == [
        ("unknown", 404)
    ]
    assert [row.route for row in usage.route_timings(NOW)] == ["unknown"]


def test_lu_c4_route_timings_hold_the_window_count_percentiles_and_failures(
    monkeypatch,
):
    clock = _Clock(NOW)
    monkeypatch.setattr(usage, "utc_now", clock)

    for duration_ms in (10, 20, 30, 40, 50):
        _record(clock, "/api/records/{record_id}", duration_ms=duration_ms)
    _record(clock, "/api/records/{record_id}", status=503, duration_ms=90)

    # Exactly at the 15-minute edge it still counts; one minute past it does not.
    clock.now = NOW - usage.ROUTE_WINDOW
    _record(clock, "/api/edge/{id}", duration_ms=7)
    clock.now = NOW - usage.ROUTE_WINDOW - timedelta(minutes=1)
    _record(clock, "/api/stale/{id}", duration_ms=5000)
    clock.now = NOW

    timings = usage.route_timings(NOW)

    assert [
        (
            row.method,
            row.route,
            row.count,
            row.p50_ms,
            row.p95_ms,
            row.max_ms,
            row.failed,
        )
        for row in timings
    ] == [
        ("GET", "/api/records/{record_id}", 6, 35, 90, 90, 1),
        ("GET", "/api/edge/{id}", 1, 7, 7, 7, 0),
    ]
    # The window only filters the timings; the log still shows the older request.
    assert [row.route for row in usage.recent_requests()][0] == "/api/stale/{id}"


def test_lu_c5_recent_requests_keep_the_newest_200_with_eight_character_references(
    monkeypatch,
):
    clock = _Clock(NOW)
    monkeypatch.setattr(usage, "utc_now", clock)

    for index in range(205):
        _record(
            clock,
            "/api/records/{record_id}",
            reference=usage.request_reference(f"00000000-0000-4000-8000-{index:012d}"),
        )

    newest = usage.recent_requests()

    assert len(newest) == usage.REQUESTS_SHOWN == 200
    # Newest first: request 204 down to request 5, and nothing older.
    assert newest[0].reference == "00000204"
    assert newest[-1].reference == "00000005"
    assert {len(row.reference) for row in newest} == {8}
    assert {row.route for row in newest} == {"/api/records/{record_id}"}
    # A route template carries no query string, identifier or other request data.
    assert not any("?" in row.route for row in newest)
    # The reference is always the last 8 characters of the request ID.
    assert (
        usage.request_reference(UUID("019a4a3c-7d2e-7b10-8c4f-5e6d7f8a9b0c"))
        == "7f8a9b0c"
    )


def _database(rows: list[tuple[str, int, int]]) -> Mock:
    database = Mock(spec=Session)
    database.begin_nested.return_value = _Savepoint()
    database.execute.return_value.all.return_value = rows
    return database


def test_lu_c4_database_connections_keep_the_r1_parts_and_hide_foreign_busy_counts():
    db = _database(
        [
            ("slateops_runtime", 4, 2),
            ("slateops_owner", 1, 0),
            ("supabase_auth_admin", 3, 1),
            ("supabase_storage_admin", 2, 0),
            ("postgres", 5, 4),
        ]
    )
    connections = usage.database_connections(db)

    assert db.execute.call_args.args[0].is_select is True
    assert [(row.part, row.label, row.open, row.busy) for row in connections] == [
        ("data", "Saving and loading your data", 5, 2),
        ("signing_in", "Signing in", 3, None),
        ("files", "Files and pictures", 2, None),
        ("other", "Other", 5, None),
    ]

    failing = Mock(spec=Session)
    failing.begin_nested.return_value = _Savepoint()
    failing.execute.side_effect = SQLAlchemyError("read refused")
    assert usage.database_connections(failing) == []


def _usage_client(
    monkeypatch, *, role: UserRole | None, operator: bool
) -> TestClient:
    """The usage route with its live reads stubbed to literal values."""

    monkeypatch.setattr(usage, "owner_read", lambda now=None: None)
    monkeypatch.setattr(usage, "utc_now", lambda: NOW)
    monkeypatch.setattr(
        usage,
        "_process_entries",
        lambda: [
            ProcessUsage(
                label="API server",
                cpu_percent=12.0,
                memory_bytes=2048,
                started_at=NOW,
            )
        ],
    )
    monkeypatch.setattr(
        usage,
        "_machine_snapshot",
        lambda: MachineSnapshot(
            cpu_percent=10.0,
            cpu_count=4,
            memory_used_bytes=8,
            memory_total_bytes=16,
        ),
    )
    monkeypatch.setattr(usage, "_history_points", lambda now: [])
    monkeypatch.setattr(usage, "database_connections", lambda db: [])
    monkeypatch.setattr(
        usage, "_usage_jobs", lambda db, person: UsageJobs(workers=[], active=[])
    )
    monkeypatch.setattr(
        usage_storage,
        "storage_and_history",
        lambda db, now: (
            StorageSnapshot(
                database_bytes=4096,
                files_bytes=512,
                disk_used_bytes=1024,
                disk_total_bytes=8192,
                pool_max=10,
            ),
            [],
        ),
    )
    monkeypatch.setattr(usage, "route_timings", lambda now: [])
    monkeypatch.setattr(usage, "recent_requests", lambda: [])
    monkeypatch.setattr(
        health_router,
        "current_membership",
        lambda db, person: None
        if role is None
        else SimpleNamespace(role=role),
    )
    monkeypatch.setattr(health_router, "is_platform_operator", lambda db, user_id: operator)

    app = create_app()
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=OWNER_ID)
    app.dependency_overrides[get_db] = lambda: Mock(spec=Session)
    return TestClient(app)


@pytest.mark.parametrize(
    ("role", "operator", "status_code"),
    [
        (UserRole.ADMIN, True, 200),
        (UserRole.ADMIN, False, 404),
        (UserRole.MEMBER, True, 404),
        (UserRole.GUEST, True, 404),
        (None, True, 404),
    ],
)
def test_lu_c2_only_the_installation_owner_reads_the_usage_figures(
    monkeypatch, role, operator, status_code
):
    response = _usage_client(
        monkeypatch, role=role, operator=operator
    ).get("/api/system/usage")

    assert response.status_code == status_code
    if status_code == 404:
        # A non-owner is refused as "not found", never with a 403 that names it.
        assert response.json()["detail"] == "Not found"


def test_lu_c2_the_owner_reads_the_whole_usage_body(monkeypatch):
    response = _usage_client(
        monkeypatch, role=UserRole.ADMIN, operator=True
    ).get("/api/system/usage")

    assert response.status_code == 200
    body = response.json()
    assert response.headers["Cache-Control"] == "no-store"
    assert body["sampled_at"] == "2026-11-02T10:45:00Z"
    assert body["process_count"] == 1
    assert body["machine"] == {
        "cpu_percent": 10.0,
        "cpu_count": 4,
        "memory_used_bytes": 8,
        "memory_total_bytes": 16,
    }
    assert body["processes"] == [
        {
            "label": "API server",
            "cpu_percent": 12.0,
            "memory_bytes": 2048,
            "started_at": "2026-11-02T10:45:00Z",
        }
    ]
    for key in (
        "history",
        "database_connections",
        "database_history",
        "request_timeline",
        "routes",
        "requests",
    ):
        assert body[key] == []
    assert body["jobs"] == {"workers": [], "active": []}
    assert body["storage"] == {
        "database_bytes": 4096,
        "files_bytes": 512,
        "disk_used_bytes": 1024,
        "disk_total_bytes": 8192,
        "pool_max": 10,
    }
    assert body["request_summary"] == {
        "total": 0,
        "ok": 0,
        "client_error": 0,
        "failed": 0,
    }


def test_lu_c2_usage_without_a_session_gets_401():
    response = TestClient(create_app()).get("/api/system/usage")

    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid authentication credentials"


def test_lu_c3_middleware_skips_non_api_paths_but_records_unknown_api_paths():
    client = TestClient(create_app())

    client.get("/_next/static/chunks/app.js")
    assert usage.recent_requests() == []

    client.get("/api/does-not-exist")
    assert [(row.method, row.route, row.status) for row in usage.recent_requests()] == [
        ("GET", "unknown", 404)
    ]


def test_history_and_request_summary_keep_only_the_15_minute_window(monkeypatch):
    clock = _Clock(NOW)
    monkeypatch.setattr(usage, "utc_now", clock)
    with usage._history_lock:
        usage._history.clear()
        usage._history.append(
            usage._MachineSample(
                at=NOW - timedelta(minutes=20), cpu_percent=99.0, memory_percent=99.0
            )
        )
        usage._history.append(
            usage._MachineSample(
                at=NOW - timedelta(minutes=2), cpu_percent=12.0, memory_percent=40.0
            )
        )
    try:
        points = usage._history_points(NOW)
        assert [p.cpu_percent for p in points] == [12.0]
    finally:
        with usage._history_lock:
            usage._history.clear()

    # 12 distinct routes: top-10 routes omits 2, but request_summary keeps all 12.
    for idx in range(11):
        _record(clock, f"/api/r/{idx}", duration_ms=10 + idx)
    _record(clock, "/api/r/failing", status=500, duration_ms=1)

    summary, timeline = usage.request_summary_and_timeline(NOW)
    assert (summary.total, summary.ok, summary.client_error, summary.failed) == (12, 11, 0, 1)
    assert len(usage.route_timings(NOW)) == 10
    assert sum(point.ok + point.failed for point in timeline) == 12


def test_machine_snapshot_reuses_latest_sample_and_active_jobs_exclude_backups(monkeypatch):
    with usage._history_lock:
        usage._history.clear()
        usage._history.append(
            usage._MachineSample(at=NOW, cpu_percent=37.5, memory_percent=42.0)
        )
    monkeypatch.setattr(usage.psutil, "cpu_percent", lambda interval=None: 0.0)
    try:
        assert usage._machine_snapshot().cpu_percent == 37.5
    finally:
        with usage._history_lock:
            usage._history.clear()

    db = Mock(spec=Session)
    db.begin_nested.return_value = _Savepoint()
    db.execute.return_value.all.return_value = [("report_scheduling", "running", 1)]
    monkeypatch.setattr(usage, "installation_id", lambda session: UUID(int=1))
    cols = SimpleNamespace(
        kind=usage.column("kind"),
        state=usage.column("state"),
    )
    monkeypatch.setattr(usage.registry, "jobs_query", lambda inst: (None, cols))

    jobs = usage._active_jobs(db)
    assert [(j.kind, j.state, j.count) for j in jobs] == [("report_scheduling", "running", 1)]
    compiled = str(db.execute.call_args.args[0])
    assert "kind != :kind_1" in compiled


def test_owner_read_refreshes_stale_samples_and_reuses_cached_processes(monkeypatch):
    monkeypatch.setattr(usage, "_ensure_sampler", lambda: None)
    recorded: list[str] = []

    def fake_sample() -> usage._MachineSample:
        recorded.append("sample")
        return usage._MachineSample(at=NOW, cpu_percent=25.0, memory_percent=50.0)

    sample_proc = ProcessUsage(
        label="API server", cpu_percent=14.0, memory_bytes=1024, started_at=NOW
    )
    monkeypatch.setattr(usage, "_sample_machine", fake_sample)
    monkeypatch.setattr(usage, "_process_entries", lambda: [sample_proc])

    with usage._history_lock:
        usage._history.clear()
        usage._cached_process_entries = []
        usage._history.append(
            usage._MachineSample(
                at=NOW - timedelta(minutes=11), cpu_percent=99.0, memory_percent=99.0
            )
        )
    try:
        usage.owner_read(NOW)
        assert recorded == ["sample"]
        assert usage._machine_snapshot().cpu_percent == 25.0
        assert usage._latest_processes() == [sample_proc]
    finally:
        with usage._history_lock:
            usage._history.clear()
            usage._cached_process_entries = []


def test_storage_cache_isolates_orgs_and_scales_pool_by_api_workers(monkeypatch):
    org_a = UUID("00000000-0000-4000-8000-0000000000a1")
    org_b = UUID("00000000-0000-4000-8000-0000000000b2")
    active_org = [org_a]
    monkeypatch.setattr(usage_storage, "transaction_organization", lambda db: active_org[0])
    monkeypatch.setattr(
        usage_storage.installation,
        "storage_used_bytes",
        lambda db, org_id=None: 100 if org_id == org_a else 250,
    )
    monkeypatch.setattr(usage_storage, "_read_db_storage", lambda db, now: (4096, []))
    monkeypatch.setattr(usage_storage, "_disk_usage", lambda: (1000, 5000))
    monkeypatch.setattr(
        usage_storage,
        "get_settings",
        lambda: SimpleNamespace(
            database_pool_size=5, database_max_overflow=5, api_workers=3
        ),
    )

    with usage_storage._cache_lock:
        usage_storage._cached_at = None
        usage_storage._files_cache.clear()
    try:
        db = Mock(spec=Session)
        snap_a, _ = usage_storage.storage_and_history(db, NOW)
        assert snap_a.files_bytes == 100
        assert snap_a.pool_max == 30

        active_org[0] = org_b
        snap_b, _ = usage_storage.storage_and_history(db, NOW)
        assert snap_b.files_bytes == 250
    finally:
        with usage_storage._cache_lock:
            usage_storage._cached_at = None
            usage_storage._files_cache.clear()
