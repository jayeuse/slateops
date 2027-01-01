"""In-memory request telemetry and the lazy machine sampler (LU-C2 to LU-C5, LU-C9).

The collector keeps the last 5000 finished API requests in a bounded ring. One entry
is the route template, the method, the status, the duration and the last 8 characters
of the request ID: never a raw URL, a query string, an identifier or personal data.
A daemon thread samples the machine every 5 seconds only while an owner reads the
usage page and stops 10 minutes after the last read, so an idle installation pays
nothing. Nothing here writes audit or security rows.
"""

import math
import random
import threading
from collections import deque
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from time import monotonic
from uuid import UUID

import psutil
from sqlalchemy import column, func, select, table
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.config import get_settings
from app.systems.access.users.models import User
from app.systems.manage.backups.service import BackupStateError, installation_id
from app.systems.manage.health import installation, usage_storage
from app.systems.manage.health.schemas import (
    ActiveJobCount,
    DatabaseConnections,
    MachineHistoryPoint,
    MachineSnapshot,
    ProcessUsage,
    RecentRequest,
    RequestSummary,
    RequestTimelinePoint,
    RouteTiming,
    SystemUsageResponse,
    UsageJobs,
)
from app.systems.manage.jobs import registry

EXCLUDED_ROUTES = frozenset(
    {"/api/system/usage", "/api/server/usage", "/api/health", "/api/ready", "/api/events"}
)
REQUEST_BUFFER = 50000
HISTORY_BUFFER = 180
SAMPLE_SECONDS = 5.0
READ_KEEPALIVE_SECONDS = 600.0
ROUTE_WINDOW = timedelta(minutes=15)
ROUTES_SHOWN = 10
REQUESTS_SHOWN = 200

ACTIVE_JOB_STATES = ("pending", "running", "queued")
_ROLE_PARTS: dict[str, str] = {
    "slateops_runtime": "data",
    "slateops_owner": "data",
    "supabase_auth_admin": "signing_in",
    "supabase_storage_admin": "files",
}
_PART_ORDER: tuple[str, ...] = ("data", "signing_in", "files", "other")
_PART_LABELS: dict[str, str] = {
    "data": "Saving and loading your data",
    "signing_in": "Signing in",
    "files": "Files and pictures",
    "other": "Other",
}
_NAME_HINTS = ("python", "uv", "uvicorn")
_ROUTE_SAMPLE_CAP = 512


@dataclass(frozen=True, slots=True)
class _RequestSample:
    at: datetime
    method: str
    route: str
    status: int
    duration_ms: int
    reference: str


@dataclass(frozen=True, slots=True)
class _MachineSample:
    at: datetime
    cpu_percent: float
    memory_percent: float


@dataclass(slots=True)
class _RouteBucket:
    count: int = 0
    failed: int = 0
    max_ms: int = 0
    samples: list[int] = field(default_factory=list)


_collecting_since = utc_now()
_request_lock = threading.Lock()
_requests: deque[_RequestSample] = deque(maxlen=REQUEST_BUFFER)
_minute_buckets: dict[datetime, list[int]] = {}
_route_buckets: dict[tuple[datetime, str, str], _RouteBucket] = {}
_history_lock = threading.Lock()
_history: deque[_MachineSample] = deque(maxlen=HISTORY_BUFFER)
_cached_process_entries: list[ProcessUsage] = []
_process_lock = threading.Lock()
_processes: dict[int, psutil.Process] = {}
_sampler_lock = threading.Lock()
_sampler_thread: threading.Thread | None = None
_last_owner_read = monotonic()
_stop_sampler = threading.Event()
_cpu_primed = False
_COLD_CPU_INTERVAL_SECONDS = 0.05


def request_reference(request_id: UUID | str) -> str:
    """The last 8 characters of the request ID; enough to match a log line, no more."""
    return str(request_id)[-8:]


def record_request(
    *, method: str, route: str, status: int, duration_ms: int, reference: str
) -> None:
    """Store one finished request. Telemetry never fails or delays the response."""
    if route in EXCLUDED_ROUTES:
        return
    now = utc_now()
    sample = _RequestSample(now, method, route, status, duration_ms, reference)
    minute = now.replace(second=0, microsecond=0)
    stale_minute = minute - ROUTE_WINDOW - timedelta(minutes=5)
    try:
        with _request_lock:
            _requests.append(sample)
            counts = _minute_buckets.setdefault(minute, [0, 0, 0])
            counts[2 if status >= 500 else (1 if status >= 400 else 0)] += 1
            rb = _route_buckets.get((minute, method, route))
            if rb is None:
                rb = _route_buckets[(minute, method, route)] = _RouteBucket()
            rb.count += 1
            rb.failed += int(status >= 500)
            rb.max_ms = max(rb.max_ms, duration_ms)
            if len(rb.samples) < _ROUTE_SAMPLE_CAP:
                rb.samples.append(duration_ms)
            elif (pos := random.randrange(rb.count)) < _ROUTE_SAMPLE_CAP:
                rb.samples[pos] = duration_ms
            for old in [key for key in _minute_buckets if key < stale_minute]:
                del _minute_buckets[old]
            for old_route in [key for key in _route_buckets if key[0] < stale_minute]:
                del _route_buckets[old_route]
    except Exception:
        pass  # A response was already produced; losing one telemetry entry is fine.


def owner_read(now: datetime | None = None) -> None:
    """One authorized read: keep the sampler alive and answer with fresh data."""
    global _last_owner_read
    _last_owner_read = monotonic()
    _ensure_sampler()
    current = now or utc_now()
    stale_after = timedelta(seconds=SAMPLE_SECONDS * 2)
    with _history_lock:
        stale = not _history or (current - _history[-1].at) > stale_after
    if stale:
        _record_machine_sample()


def stop_sampler() -> bool:
    """Stop the sampler thread; the next owner read starts a fresh one."""
    _stop_sampler.set()
    thread = _sampler_thread
    if thread is not None:
        thread.join(timeout=SAMPLE_SECONDS * 2)
        return not thread.is_alive()
    return True


def _read_cpu_percent() -> float:
    """Measure CPU load; prime the very first cold read briefly so it never reports a fake 0%."""
    global _cpu_primed
    if not _cpu_primed:
        _cpu_primed = True
        return float(psutil.cpu_percent(interval=_COLD_CPU_INTERVAL_SECONDS))
    return float(psutil.cpu_percent(interval=None))


def _sample_machine() -> _MachineSample:
    cpu = _read_cpu_percent()
    memory = psutil.virtual_memory()
    # Derive chart percentage from used/total so the line matches the Memory tile.
    memory_percent = round((float(memory.used) / memory.total) * 100, 1) if memory.total else 0.0
    return _MachineSample(at=utc_now(), cpu_percent=cpu, memory_percent=memory_percent)


def _record_machine_sample() -> None:
    global _cached_process_entries
    try:
        sample = _sample_machine()
        entries = _process_entries()
    except Exception:
        return
    with _history_lock:
        _history.append(sample)
        _cached_process_entries = entries


def _latest_processes() -> list[ProcessUsage]:
    with _history_lock:
        cached = list(_cached_process_entries)
    return cached if cached else _process_entries()


def _ensure_sampler() -> None:
    global _sampler_thread
    with _sampler_lock:
        if _sampler_thread is not None and _sampler_thread.is_alive():
            return
        _stop_sampler.clear()
        thread = threading.Thread(target=_sampler_loop, name="slateops-usage-sampler", daemon=True)
        thread.start()
        _sampler_thread = thread


def _sampler_loop() -> None:
    while not _stop_sampler.wait(SAMPLE_SECONDS):
        if monotonic() - _last_owner_read >= READ_KEEPALIVE_SECONDS:
            break
        _record_machine_sample()


def _tracked(pid: int) -> psutil.Process | None:
    """Reuse the Process object so CPU deltas survive across reads and sampler ticks."""
    with _process_lock:
        existing = _processes.get(pid)
    if existing is not None:
        return existing
    try:
        fresh = psutil.Process(pid)
        fresh.cpu_percent(interval=None)
    except (psutil.Error, OSError, ValueError):
        return None
    with _process_lock:
        _processes[pid] = fresh
    return fresh


def _forget_process(pid: int) -> None:
    with _process_lock:
        _processes.pop(pid, None)


def _is_api_process(proc: psutil.Process) -> bool:
    """Whether a surrounding process belongs to the API server, never its full command."""
    try:
        name = proc.name().lower()
    except psutil.Error:
        return False
    if any(hint in name for hint in _NAME_HINTS):
        return True
    try:
        return "uvicorn" in " ".join(proc.cmdline()).lower()
    except psutil.Error:
        return False


def _process_entries() -> list[ProcessUsage]:
    """This API process plus the API launcher and worker processes around it."""
    candidates: list[tuple[str, psutil.Process | None]]
    try:
        current = psutil.Process()
        candidates = [("API server", _tracked(current.pid))]
        parent = current.parent()
        if parent is not None and _is_api_process(parent):
            candidates.append(("API launcher", _tracked(parent.pid)))
        groups = [current.children(recursive=False)]
        if parent is not None:
            groups.append(parent.children(recursive=False))
        for group in groups:
            for proc in group:
                if proc.pid != current.pid and _is_api_process(proc):
                    candidates.append(("API worker", _tracked(proc.pid)))
    except (psutil.Error, OSError, ValueError):
        # A permission or race failure still answers with this process only.
        candidates = [("API server", _tracked(psutil.Process().pid))]
    entries: list[ProcessUsage] = []
    seen: set[int] = set()
    for label, tracked in candidates:
        if tracked is None or tracked.pid in seen:
            continue
        seen.add(tracked.pid)
        try:
            cpu = float(tracked.cpu_percent(interval=None))
            rss = int(tracked.memory_info().rss)
            started_at = datetime.fromtimestamp(tracked.create_time(), tz=UTC)
        except (psutil.Error, OSError, ValueError):
            _forget_process(tracked.pid)
            continue
        entries.append(
            ProcessUsage(label=label, cpu_percent=cpu, memory_bytes=rss, started_at=started_at)
        )
    return entries


def _machine_snapshot() -> MachineSnapshot:
    memory = psutil.virtual_memory()
    with _history_lock:
        latest_cpu = _history[-1].cpu_percent if _history else None
    cpu = latest_cpu if latest_cpu is not None else _read_cpu_percent()
    return MachineSnapshot(
        cpu_percent=cpu, cpu_count=int(psutil.cpu_count() or 0),
        memory_used_bytes=int(memory.used), memory_total_bytes=int(memory.total),
    )


def _history_points(now: datetime) -> list[MachineHistoryPoint]:
    cutoff = now - ROUTE_WINDOW
    with _history_lock:
        return [
            MachineHistoryPoint(at=s.at, cpu_percent=s.cpu_percent, memory_percent=s.memory_percent)
            for s in _history
            if s.at >= cutoff
        ]


_PG_STAT_ACTIVITY = table("pg_stat_activity", column("usename"), column("state"))


def database_connections(db: Session) -> list[DatabaseConnections] | None:
    """Open database connections per status part; ``None`` when the read fails."""
    try:
        with db.begin_nested():
            # Use SQLAlchemy select() so AuditSession recognizes it as a read.
            rows = db.execute(
                select(
                    _PG_STAT_ACTIVITY.c.usename,
                    func.count(),
                    func.count().filter(_PG_STAT_ACTIVITY.c.state == "active"),
                ).group_by(_PG_STAT_ACTIVITY.c.usename)
            ).all()
    except SQLAlchemyError:
        return None
    open_counts: dict[str, int] = {}
    active_counts: dict[str, int] = {}
    hidden_data = False
    for usename, opened, active in rows:
        role = str(usename)
        part = _ROLE_PARTS.get(role, "other")
        open_counts[part] = open_counts.get(part, 0) + int(opened)
        if part == "data":
            if role != "slateops_runtime" and int(opened) > 0:
                hidden_data = True
            active_counts[part] = active_counts.get(part, 0) + int(active)
    return [
        DatabaseConnections(
            part=part,
            label=_PART_LABELS[part],
            open=open_counts[part],
            # PostgreSQL hides other roles' state from the runtime role (LU-C4).
            busy=active_counts.get(part) if part == "data" and not hidden_data else None,
        )
        for part in _PART_ORDER
        if part in open_counts
    ]


def _active_jobs(db: Session) -> list[ActiveJobCount] | None:
    try:
        with db.begin_nested():
            _statement, columns = registry.jobs_query(installation_id(db))
            # Backups are installation-wide; keep active job counts bound to the org.
            rows = db.execute(
                select(columns.kind, columns.state, func.count())
                .where(columns.state.in_(ACTIVE_JOB_STATES), columns.kind != "backup")
                .group_by(columns.kind, columns.state)
                .order_by(columns.kind, columns.state)
            ).all()
    except (BackupStateError, SQLAlchemyError):
        return None
    return [ActiveJobCount(kind=str(k), state=str(s), count=int(c)) for k, s, c in rows]


def _usage_jobs(db: Session, person: User) -> UsageJobs:
    status = installation.installation_status(db, person)
    return UsageJobs(workers=status.workers if status else [], active=_active_jobs(db))


def _weighted_quantile(
    weighted: list[tuple[int, float]], fraction: float, *, midpoint: bool = False
) -> int:
    """Nearest-rank or midpoint quantile over ``(value, weight)`` pairs sorted by value."""
    total = sum(weight for _, weight in weighted)
    if total <= 0:
        return 0
    target = fraction * total if midpoint else float(math.ceil(fraction * total))
    seen = 0.0
    for idx, (value, weight) in enumerate(weighted):
        seen += weight
        if abs(seen - target) < 1e-9 and midpoint and idx + 1 < len(weighted):
            return (value + weighted[idx + 1][0]) // 2
        if seen + 1e-9 >= target:
            return value
    return weighted[-1][0]


def route_timings(now: datetime) -> list[RouteTiming]:
    """Route templates of the last 15 minutes, slowest first, at most 10."""
    cutoff = (now - ROUTE_WINDOW).replace(second=0, microsecond=0)
    totals: dict[tuple[str, str], list[int]] = {}
    weights: dict[tuple[str, str], list[tuple[int, float]]] = {}
    with _request_lock:
        for (minute, method, route), bucket in _route_buckets.items():
            if not (cutoff <= minute <= now) or not bucket.samples:
                continue
            key = (method, route)
            acc = totals.setdefault(key, [0, 0, 0])
            acc[0] += bucket.count
            acc[1] += bucket.failed
            acc[2] = max(acc[2], bucket.max_ms)
            weight = bucket.count / len(bucket.samples)
            weights.setdefault(key, []).extend((val, weight) for val in bucket.samples)
    timings: list[RouteTiming] = []
    for (method, route), acc in totals.items():
        ordered = sorted(weights[(method, route)])
        timings.append(
            RouteTiming(
                method=method, route=route, count=acc[0], failed=acc[1], max_ms=acc[2],
                p50_ms=_weighted_quantile(ordered, 0.5, midpoint=True),
                p95_ms=_weighted_quantile(ordered, 0.95),
            )
        )
    timings.sort(key=lambda timing: (-timing.p95_ms, -timing.count, timing.route))
    return timings[:ROUTES_SHOWN]


def recent_requests() -> list[RecentRequest]:
    """The newest 200 finished requests, newest first."""
    with _request_lock:
        newest = list(_requests)[-REQUESTS_SHOWN:]
    newest.reverse()
    return [
        RecentRequest(
            at=s.at, method=s.method, route=s.route, status=s.status,
            duration_ms=s.duration_ms, reference=s.reference,
        )
        for s in newest
    ]


def request_summary_and_timeline(
    now: datetime,
) -> tuple[RequestSummary, list[RequestTimelinePoint]]:
    """Whole-window request counts and 1-minute traffic buckets independent of ring size."""
    cutoff = (now - ROUTE_WINDOW).replace(second=0, microsecond=0)
    with _request_lock:
        counts_by_min = {
            minute: tuple(counts)
            for minute, counts in _minute_buckets.items()
            if cutoff <= minute <= now
        }
    if not counts_by_min:
        return RequestSummary(total=0, ok=0, client_error=0, failed=0), []
    ok = sum(c[0] for c in counts_by_min.values())
    client_error = sum(c[1] for c in counts_by_min.values())
    failed = sum(c[2] for c in counts_by_min.values())
    minutes = int((now.replace(second=0, microsecond=0) - cutoff) // timedelta(minutes=1)) + 1
    timeline = [
        RequestTimelinePoint(at=t, ok=c[0], client_error=c[1], failed=c[2])
        for t in (cutoff + timedelta(minutes=i) for i in range(minutes))
        for c in (counts_by_min.get(t, (0, 0, 0)),)
    ]
    summary = RequestSummary(
        total=ok + client_error + failed, ok=ok, client_error=client_error, failed=failed
    )
    return summary, timeline


def system_usage(
    db: Session,
    person: User,
    *,
    jobs: UsageJobs | None = None,
    all_organizations: bool = False,
) -> SystemUsageResponse:
    """The whole usage read; the route already proved the owner (LU-C2, LU-C5)."""
    now = utc_now()
    owner_read(now)
    processes = _latest_processes()
    serving = sum(1 for entry in processes if entry.label != "API launcher")
    storage, database_history = (
        usage_storage.storage_and_history(db, now, all_organizations=all_organizations)
        if all_organizations
        else usage_storage.storage_and_history(db, now)
    )
    request_summary, request_timeline = request_summary_and_timeline(now)
    return SystemUsageResponse(
        sampled_at=now,
        collecting_since=_collecting_since,
        process_count=max(serving, get_settings().api_workers, 1),
        machine=_machine_snapshot(),
        history=_history_points(now),
        processes=processes,
        database_connections=database_connections(db),
        jobs=jobs if jobs is not None else _usage_jobs(db, person),
        storage=storage,
        database_history=database_history,
        request_summary=request_summary,
        request_timeline=request_timeline,
        routes=route_timings(now),
        requests=recent_requests(),
    )
