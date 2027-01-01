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
    usage._minute_buckets.clear()
    usage._route_buckets.clear()
    yield
    usage._requests.clear()
    usage._minute_buckets.clear()
    usage._route_buckets.clear()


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
            ("supabase_auth_admin", 3, 1),
            ("supabase_storage_admin", 2, 0),
            ("postgres", 5, 4),
        ]
    )
    connections = usage.database_connections(db)

    assert db.execute.call_args.args[0].is_select is True
    assert [(row.part, row.label, row.open, row.busy) for row in connections] == [
        ("data", "Saving and loading your data", 4, 2),
        ("signing_in", "Signing in", 3, None),
        ("files", "Files and pictures", 2, None),
        ("other", "Other", 5, None),
    ]

    mixed = _database([("slateops_runtime", 4, 2), ("slateops_owner", 1, 0)])
    assert usage.database_connections(mixed) == [
        usage.DatabaseConnections(
            part="data", label="Saving and loading your data", open=5, busy=None
        )
    ]

    failing = Mock(spec=Session)
    failing.begin_nested.return_value = _Savepoint()
    failing.execute.side_effect = SQLAlchemyError("read refused")
    assert usage.database_connections(failing) is None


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
                pool_open=4,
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
        "pool_open": 4,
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
        from contextlib import nullcontext

        from sqlalchemy.exc import SQLAlchemyError

        db = Mock(spec=Session)
        db.begin_nested.side_effect = lambda: nullcontext()
        db.scalar.return_value = 4
        snap_a, _ = usage_storage.storage_and_history(db, NOW)
        assert snap_a.files_bytes == 100
        assert snap_a.pool_open == 4
        assert snap_a.pool_max == 39

        active_org[0] = org_b
        db.scalar.side_effect = SQLAlchemyError("read refused")
        snap_b, _ = usage_storage.storage_and_history(db, NOW)
        assert snap_b.files_bytes == 250
        assert snap_b.pool_open is None
    finally:
        with usage_storage._cache_lock:
            usage_storage._cached_at = None
            usage_storage._files_cache.clear()


def test_request_middleware_skips_sse_and_ring_overflow_preserves_summary(monkeypatch):
    import io
    from collections import deque
    from datetime import UTC, datetime, timedelta

    from fastapi import FastAPI, Request
    from fastapi.responses import StreamingResponse
    from fastapi.testclient import TestClient

    from app.core.config.settings import get_settings
    from app.request_middleware import install_request_middleware
    from app.systems.manage.backups.downloads import ExportStreamResponse

    class FakeLease:
        def run(self, fn):
            return fn()

        def release(self):
            return None

    app = FastAPI()
    install_request_middleware(app, get_settings(), relaxed_development=True)

    @app.get("/api/events")
    def sse_stream():
        return StreamingResponse(iter([b"data: hi\n\n"]), media_type="text/event-stream")

    @app.get("/api/backups/exports/{export_id}/content")
    def export_stream(request: Request, export_id: UUID):
        stream = ExportStreamResponse(FakeLease(), io.BytesIO(b"tar-bytes"), export_id, 9)
        request.state.backup_export_stream = stream
        return stream

    @app.get("/api/ok")
    def ok_route():
        return {"ok": True}

    client = TestClient(app)
    assert client.get("/api/events").status_code == 200
    export_res = client.get("/api/backups/exports/00000000-0000-4000-8000-0000000000e1/content")
    assert export_res.status_code == 200
    assert export_res.content == b"tar-bytes"
    assert client.get("/api/ok").status_code == 200
    routes = [item.route for item in usage.recent_requests()]
    assert routes == ["/api/ok"]

    usage._requests.clear()
    usage._minute_buckets.clear()
    usage._route_buckets.clear()
    small_ring: deque = deque(maxlen=2)
    monkeypatch.setattr(usage, "_requests", small_ring)
    monkeypatch.setattr(usage, "_ROUTE_SAMPLE_CAP", 2)
    monkeypatch.setattr(usage.random, "randrange", lambda _n: 0)
    usage.record_request(method="GET", route="/api/a", status=200, duration_ms=10, reference="r1")
    usage.record_request(method="GET", route="/api/a", status=200, duration_ms=50, reference="r2")
    usage.record_request(method="GET", route="/api/a", status=500, duration_ms=30, reference="r3")
    usage.record_request(method="GET", route="/api/b", status=404, duration_ms=15, reference="r4")
    usage.record_request(method="GET", route="/api/c", status=500, duration_ms=20, reference="r5")

    now = datetime.now(UTC)
    summary, timeline = usage.request_summary_and_timeline(now)
    assert len(usage.recent_requests()) == 2
    assert summary.total == 5
    assert summary.ok == 2
    assert summary.client_error == 1
    assert summary.failed == 2
    assert len(timeline) == 16
    assert sum(point.ok + point.client_error + point.failed for point in timeline) == 5
    # Idle minutes keep zero-count entries so categorical axes preserve time gaps.
    idle_points = [
        p for p in timeline if p.ok == 0 and p.client_error == 0 and p.failed == 0
    ]
    assert len(idle_points) == 15

    timings_by_route = {item.route: item for item in usage.route_timings(now)}
    assert timings_by_route["/api/a"].count == 3
    assert timings_by_route["/api/a"].failed == 1
    assert timings_by_route["/api/a"].max_ms == 50

    # Traffic-volume weighting keeps a sparse slow minute from skewing high-volume routes.
    minute_heavy = now.replace(second=0, microsecond=0) - timedelta(minutes=2)
    minute_light = now.replace(second=0, microsecond=0) - timedelta(minutes=1)
    usage._route_buckets[(minute_heavy, "GET", "/api/weighted")] = usage._RouteBucket(
        count=1000, failed=0, max_ms=12, samples=[10, 12]
    )
    usage._route_buckets[(minute_light, "GET", "/api/weighted")] = usage._RouteBucket(
        count=2, failed=0, max_ms=500, samples=[500, 500]
    )
    weighted_entry = {item.route: item for item in usage.route_timings(now)}["/api/weighted"]
    assert weighted_entry.count == 1002
    assert weighted_entry.p50_ms == 12
    assert weighted_entry.p95_ms == 12
    assert weighted_entry.max_ms == 500

    # Stale buckets outside the 15-minute window are pruned and broken ring raises are swallowed.
    stale_minute = now.replace(second=0, microsecond=0) - timedelta(minutes=30)
    usage._minute_buckets[stale_minute] = [9, 0, 0]
    usage._route_buckets[(stale_minute, "GET", "/api/stale")] = usage._RouteBucket(count=1)
    usage.record_request(method="GET", route="/api/d", status=200, duration_ms=5, reference="r6")
    assert stale_minute not in usage._minute_buckets
    assert (stale_minute, "GET", "/api/stale") not in usage._route_buckets

    class BrokenRing:
        def append(self, _item):
            raise RuntimeError("boom")

    monkeypatch.setattr(usage, "_requests", BrokenRing())
    usage.record_request(method="GET", route="/api/e", status=200, duration_ms=5, reference="r5")


def test_sampler_lifecycle_and_machine_sampling(monkeypatch):
    import threading
    from time import monotonic

    with usage._history_lock:
        usage._history.clear()
        usage._cached_process_entries = []
        usage._sampler_thread = None
    usage._stop_sampler.clear()
    usage._last_owner_read = 0.0

    try:
        assert usage.stop_sampler() is True

        monkeypatch.setattr(usage.psutil, "cpu_percent", lambda interval=None: 23.4)
        monkeypatch.setattr(
            usage.psutil,
            "virtual_memory",
            lambda: SimpleNamespace(total=8_000_000_000, used=2_000_000_000),
        )
        sample = usage._sample_machine()
        assert sample.cpu_percent == 23.4
        assert sample.memory_percent == 25.0

        monkeypatch.setattr(
            usage.psutil,
            "virtual_memory",
            lambda: SimpleNamespace(total=0, used=0),
        )
        zero_mem = usage._sample_machine()
        assert zero_mem.memory_percent == 0.0

        monkeypatch.setattr(usage, "_process_entries", lambda: [])
        usage._record_machine_sample()
        assert len(usage._history) == 1

        def broken_sample():
            raise RuntimeError("psutil failed")

        monkeypatch.setattr(usage, "_sample_machine", broken_sample)
        usage._record_machine_sample()
        assert len(usage._history) == 1

        # _sampler_loop records a sample while active and exits when keepalive expires.
        usage._stop_sampler.clear()
        recorded = []
        monkeypatch.setattr(usage, "SAMPLE_SECONDS", 0.0)
        monkeypatch.setattr(usage, "READ_KEEPALIVE_SECONDS", 60.0)
        monkeypatch.setattr(usage, "_last_owner_read", monotonic() + 60.0)

        def record_and_stop():
            recorded.append(1)
            usage._stop_sampler.set()

        monkeypatch.setattr(usage, "_record_machine_sample", record_and_stop)
        usage._sampler_loop()
        assert recorded == [1]

        usage._stop_sampler.clear()
        monkeypatch.setattr(usage, "READ_KEEPALIVE_SECONDS", -1.0)
        usage._last_owner_read = 0.0
        usage._sampler_loop()
        assert recorded == [1]

        # _ensure_sampler starts a daemon thread once and stop_sampler joins it cleanly.
        usage._stop_sampler.clear()
        ready = threading.Event()
        monkeypatch.setattr(usage, "SAMPLE_SECONDS", 0.5)
        monkeypatch.setattr(usage, "READ_KEEPALIVE_SECONDS", 60.0)
        monkeypatch.setattr(usage, "_last_owner_read", monotonic() + 60.0)

        def one_tick_loop():
            ready.set()
            usage._stop_sampler.wait(2.0)

        monkeypatch.setattr(usage, "_sampler_loop", one_tick_loop)
        usage._ensure_sampler()
        usage._ensure_sampler()
        assert ready.wait(2.0)
        assert usage.stop_sampler() is True
    finally:
        usage.stop_sampler()
        with usage._history_lock:
            usage._history.clear()
            usage._cached_process_entries = []
            usage._sampler_thread = None
        usage._stop_sampler.clear()
        usage._last_owner_read = 0.0


def test_process_tracking_jobs_and_percentile(monkeypatch):
    from contextlib import nullcontext

    import psutil
    from sqlalchemy.exc import SQLAlchemyError

    from app.systems.manage.health.schemas import InstallationStatus, InstallationWorker

    class FakeProc:
        def __init__(
            self,
            pid: int,
            name: str,
            cmdline: list[str],
            rss: int,
            parent=None,
            children=None,
            *,
            fail_on_second_cpu: bool = False,
        ):
            self.pid = pid
            self._name = name
            self._cmdline = cmdline
            self._rss = rss
            self._parent = parent
            self._children = children or []
            self._fail_on_second_cpu = fail_on_second_cpu
            self.cpu_calls = 0

        def cmdline(self):
            return self._cmdline

        def name(self):
            return self._name

        def cpu_percent(self, interval=None):
            self.cpu_calls += 1
            if self._fail_on_second_cpu and self.cpu_calls >= 2:
                raise psutil.NoSuchProcess(self.pid)
            return 12.5

        def memory_info(self):
            return SimpleNamespace(rss=self._rss)

        def create_time(self):
            return 1_700_000_000.0

        def parent(self):
            return self._parent

        def children(self, recursive=False):
            return self._children

    class BrokenProc:
        def __init__(self, pid: int):
            self.pid = pid

        def cmdline(self):
            raise psutil.NoSuchProcess(self.pid)

        def name(self):
            raise psutil.NoSuchProcess(self.pid)

        def cpu_percent(self, interval=None):
            raise psutil.NoSuchProcess(self.pid)

        def memory_info(self):
            raise psutil.NoSuchProcess(self.pid)

        def create_time(self):
            raise psutil.NoSuchProcess(self.pid)

    parent = FakeProc(10, "uvicorn", ["uvicorn", "app.main:app"], 200 * 1024 * 1024)
    child_api = FakeProc(
        20, "python", ["python", "-m", "uvicorn"], 100 * 1024 * 1024, parent=parent
    )
    dying_worker = FakeProc(
        25,
        "python",
        ["python", "-m", "uvicorn"],
        50 * 1024 * 1024,
        parent=parent,
        fail_on_second_cpu=True,
    )
    child_other = FakeProc(30, "postgres", ["postgres"], 50 * 1024 * 1024, parent=parent)
    parent._children = [child_api, dying_worker, child_other]
    proc_map = {10: parent, 20: child_api, 25: dying_worker, 30: child_other}

    def fake_process(pid=None):
        if pid is None:
            return child_api
        if pid in proc_map:
            return proc_map[pid]
        return BrokenProc(pid)

    monkeypatch.setattr(usage.psutil, "Process", fake_process)
    usage._processes.clear()
    try:
        assert usage._tracked(10) is parent
        assert usage._tracked(10) is parent
        assert usage._tracked(404) is None
        usage._forget_process(10)
        assert 10 not in usage._processes

        assert usage._is_api_process(parent) is True
        assert usage._is_api_process(child_api) is True
        assert usage._is_api_process(child_other) is False
        assert usage._is_api_process(BrokenProc(500)) is False

        entries = usage._process_entries()
        assert [entry.label for entry in entries] == ["API server", "API launcher"]
        assert 25 not in usage._processes
    finally:
        usage._processes.clear()

    bad_db = Mock(spec=Session)
    bad_db.begin_nested.return_value = nullcontext()
    bad_db.execute.side_effect = SQLAlchemyError("db error")
    assert usage._active_jobs(bad_db) is None

    monkeypatch.setattr(
        usage.installation,
        "installation_status",
        lambda db, person: InstallationStatus(
            database_bytes=1024,
            database_measured_at=NOW,
            workers=[InstallationWorker(key="backup_runner", state="running", last_seen_at=NOW)],
        ),
    )
    monkeypatch.setattr(usage, "_active_jobs", lambda db: [])
    jobs = usage._usage_jobs(Mock(spec=Session), Mock())
    assert len(jobs.workers) == 1
    assert jobs.workers[0].key == "backup_runner"
    assert jobs.active == []
    assert usage._weighted_quantile([], 0.95) == 0


def test_usage_storage_helpers_downsample_db_fallback_and_disk(monkeypatch):
    from contextlib import nullcontext
    from datetime import timedelta

    from sqlalchemy.exc import SQLAlchemyError

    from app.systems.manage.health.schemas import DatabaseHistoryPoint

    points = [
        DatabaseHistoryPoint(at=NOW - timedelta(minutes=12 - idx), database_bytes=idx, data_ms=idx)
        for idx in range(12)
    ]
    downsampled = usage_storage._downsample(points, 5)
    assert len(downsampled) == 5
    assert downsampled[0] == points[0]
    assert downsampled[-1] == points[-1]

    db = Mock(spec=Session)
    db.begin_nested.side_effect = lambda: nullcontext()
    db.execute.return_value.all.return_value = [
        (NOW - timedelta(hours=2), 1000, 4),
        (NOW - timedelta(minutes=5), 2000, 7),
    ]
    size, history = usage_storage._read_db_storage(db, NOW)
    assert size == 2000
    assert len(history) == 2

    # A stale (>10m) non-null sample keeps history intact but refreshes the live size.
    db.execute.return_value.all.return_value = [
        (NOW - timedelta(hours=2), 2000, 4),
    ]
    db.scalar.return_value = 4096
    size_live, history_live = usage_storage._read_db_storage(db, NOW)
    assert size_live == 4096
    assert len(history_live) == 2
    assert history_live[-1].database_bytes == 4096

    db.execute.side_effect = SQLAlchemyError("db error")
    assert usage_storage._read_db_storage(db, NOW) == (None, [])

    org = UUID("00000000-0000-4000-8000-0000000000c3")
    monkeypatch.setattr(usage_storage, "transaction_organization", lambda _db: org)
    calls = []
    monkeypatch.setattr(
        usage_storage.installation,
        "storage_used_bytes",
        lambda _db, org_id=None: calls.append(org_id) or 777,
    )
    with usage_storage._cache_lock:
        usage_storage._cached_at = None
        usage_storage._files_cache.clear()
    try:
        assert usage_storage._org_files_bytes(Mock(spec=Session), 100.0) == 777
        assert usage_storage._org_files_bytes(Mock(spec=Session), 110.0) == 777
        assert calls == [org]
    finally:
        with usage_storage._cache_lock:
            usage_storage._cached_at = None
            usage_storage._files_cache.clear()

    monkeypatch.setattr(
        usage_storage.psutil,
        "disk_usage",
        lambda _path: SimpleNamespace(used=500, total=1000),
    )
    assert usage_storage._disk_usage() == (500, 1000)

    def broken_disk(_path):
        raise OSError("no disk")

    monkeypatch.setattr(usage_storage.psutil, "disk_usage", broken_disk)
    assert usage_storage._disk_usage() == (0, 0)


def test_system_usage_reports_configured_api_workers_as_minimum_process_count(monkeypatch):
    from app.systems.manage.health.schemas import MachineSnapshot, StorageSnapshot, UsageJobs

    monkeypatch.setattr(usage, "owner_read", lambda _now=None: None)
    monkeypatch.setattr(usage, "_latest_processes", lambda: [])
    monkeypatch.setattr(usage, "database_connections", lambda _db: [])
    monkeypatch.setattr(usage, "_usage_jobs", lambda _db, _person: UsageJobs(workers=[], active=[]))
    monkeypatch.setattr(
        usage,
        "_machine_snapshot",
        lambda: MachineSnapshot(
            cpu_percent=10.0, cpu_count=4, memory_used_bytes=100, memory_total_bytes=1000
        ),
    )
    monkeypatch.setattr(
        usage_storage,
        "storage_and_history",
        lambda _db, _now: (
            StorageSnapshot(
                database_bytes=100,
                files_bytes=50,
                disk_used_bytes=10,
                disk_total_bytes=100,
                pool_open=4,
                pool_max=20,
            ),
            [],
        ),
    )
    monkeypatch.setattr(usage, "get_settings", lambda: SimpleNamespace(api_workers=4))
    response = usage.system_usage(Mock(spec=Session), Mock())
    assert response.process_count == 4

    monkeypatch.setattr(
        usage,
        "_latest_processes",
        lambda: [
            ProcessUsage(label="API server", cpu_percent=1.0, memory_bytes=100, started_at=NOW),
            ProcessUsage(label="API launcher", cpu_percent=0.5, memory_bytes=50, started_at=NOW),
        ],
    )
    monkeypatch.setattr(usage, "get_settings", lambda: SimpleNamespace(api_workers=1))
    assert usage.system_usage(Mock(spec=Session), Mock()).process_count == 1


def test_cold_first_cpu_sample_uses_brief_interval_then_non_blocking(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[float | None] = []

    def fake_cpu(interval: float | None = None) -> float:
        calls.append(interval)
        return 0.0 if interval is None and len(calls) == 1 else 14.5

    monkeypatch.setattr(usage.psutil, "cpu_percent", fake_cpu)
    monkeypatch.setattr(
        usage.psutil,
        "virtual_memory",
        lambda: SimpleNamespace(total=100, used=50),
    )
    monkeypatch.setattr(usage, "_cpu_primed", False, raising=False)

    first = usage._sample_machine()
    second = usage._sample_machine()
    assert first.cpu_percent == 14.5
    assert calls[0] is not None and calls[0] > 0
    assert calls[1] is None
    assert second.cpu_percent == 14.5
