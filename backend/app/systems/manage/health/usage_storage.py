"""Cached database storage, 30-day DB health trend, and host disk snapshot."""

from __future__ import annotations

import threading
from datetime import datetime, timedelta
from time import monotonic
from uuid import UUID

import psutil
from sqlalchemy import column, func, select, table
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database.organization_scope import worker_organization
from app.core.database.session import AuditSession, get_engine
from app.systems.access.users.membership import transaction_organization
from app.systems.manage.health import diagnostics, installation
from app.systems.manage.health.models import SystemHealthSample
from app.systems.manage.health.schemas import DatabaseHistoryPoint, StorageSnapshot

_CACHE_TTL_SECONDS = 60.0
_HISTORY_DAYS = 30
_MAX_POINTS = 90

_cache_lock = threading.Lock()
_cached_at: float | None = None
_cached_db_bytes: int | None = None
_cached_history: list[DatabaseHistoryPoint] = []
_files_cache: dict[UUID | None, tuple[float, int | None]] = {}
_all_files_cache: tuple[float, int | None] | None = None


def _downsample(points: list[DatabaseHistoryPoint], limit: int) -> list[DatabaseHistoryPoint]:
    if len(points) <= limit:
        return points
    step = (len(points) - 1) / (limit - 1)
    indices = {round(i * step) for i in range(limit)}
    indices.add(len(points) - 1)
    return [points[index] for index in sorted(indices)]


def _read_db_storage(
    db: Session, now: datetime
) -> tuple[int | None, list[DatabaseHistoryPoint]]:
    since = now - timedelta(days=_HISTORY_DAYS)
    history: list[DatabaseHistoryPoint] = []
    db_bytes: int | None = None
    try:
        with db.begin_nested():
            rows = db.execute(
                select(
                    SystemHealthSample.sampled_at,
                    SystemHealthSample.database_bytes,
                    SystemHealthSample.data_ms,
                )
                .where(SystemHealthSample.sampled_at >= since)
                .order_by(SystemHealthSample.sampled_at)
            ).all()
        history = _downsample(
            [
                DatabaseHistoryPoint(
                    at=sampled_at,
                    database_bytes=int(sample_bytes) if sample_bytes is not None else None,
                    data_ms=int(data_ms) if data_ms is not None else None,
                )
                for sampled_at, sample_bytes, data_ms in rows
            ],
            _MAX_POINTS,
        )
        fresh_cutoff = now - installation.SIZE_FRESH
        for point in reversed(history):
            if point.database_bytes is not None and point.at >= fresh_cutoff:
                db_bytes = point.database_bytes
                break
        if db_bytes is None:
            with db.begin_nested():
                live_size = db.scalar(select(func.pg_database_size(func.current_database())))
            if live_size is not None:
                db_bytes = int(live_size)
                history.append(
                    DatabaseHistoryPoint(at=now, database_bytes=db_bytes, data_ms=None)
                )
    except SQLAlchemyError:
        pass
    return db_bytes, history


def _org_files_bytes(db: Session, tick: float) -> int | None:
    org_id = transaction_organization(db)
    with _cache_lock:
        entry = _files_cache.get(org_id)
        if entry is not None and (tick - entry[0]) < _CACHE_TTL_SECONDS:
            return entry[1]
    files_bytes = installation.storage_used_bytes(db, org_id)
    with _cache_lock:
        _files_cache[org_id] = (tick, files_bytes)
    return files_bytes


def _all_files_bytes(tick: float) -> int | None:
    global _all_files_cache
    with _cache_lock:
        if _all_files_cache is not None and (tick - _all_files_cache[0]) < _CACHE_TTL_SECONDS:
            return _all_files_cache[1]
    total = 0
    result: int | None
    try:
        org_ids = diagnostics.organization_ids()
    except SQLAlchemyError:
        result = None
    else:
        for org_id in org_ids:
            with worker_organization(org_id), AuditSession(bind=get_engine()) as db:
                used = installation.storage_used_bytes(db, org_id)
                db.rollback()
            if used is None:
                result = None
                break
            total += used
        else:
            result = total
    with _cache_lock:
        _all_files_cache = (tick, result)
    return result


def _disk_usage() -> tuple[int, int]:
    try:
        disk = psutil.disk_usage("/")
        return int(disk.used), int(disk.total)
    except (psutil.Error, OSError):
        return 0, 0


_PG_STAT_ACTIVITY = table("pg_stat_activity", column("usename"))


def _runtime_pool_open(db: Session) -> int | None:
    """Count open runtime-role sessions only, matching the API pool ceiling."""

    try:
        with db.begin_nested():
            count = db.scalar(
                select(func.count()).where(_PG_STAT_ACTIVITY.c.usename == "slateops_runtime")
            )
            return int(count or 0)
    except SQLAlchemyError:
        return None


def storage_and_history(
    db: Session, now: datetime, *, all_organizations: bool = False
) -> tuple[StorageSnapshot, list[DatabaseHistoryPoint]]:
    """Return host disk, DB pool limit, file bytes, and cached 30-day DB size/latency trend."""

    global _cached_at, _cached_db_bytes, _cached_history
    tick = monotonic()
    with _cache_lock:
        fresh = _cached_at is not None and (tick - _cached_at) < _CACHE_TTL_SECONDS
        db_bytes = _cached_db_bytes
        history = list(_cached_history)
    if not fresh:
        db_bytes, history = _read_db_storage(db, now)
        with _cache_lock:
            _cached_at = tick
            _cached_db_bytes = db_bytes
            _cached_history = list(history)
    files_bytes = _all_files_bytes(tick) if all_organizations else _org_files_bytes(db, tick)
    disk_used, disk_total = _disk_usage()
    settings = get_settings()
    # Include readiness, LISTEN, and invalidation publisher connections per API worker.
    aux_connections = 3
    pool_max = int(
        (settings.database_pool_size + settings.database_max_overflow + aux_connections)
        * settings.api_workers
    )
    return (
        StorageSnapshot(
            database_bytes=db_bytes,
            files_bytes=files_bytes,
            disk_used_bytes=disk_used,
            disk_total_bytes=disk_total,
            pool_open=_runtime_pool_open(db),
            pool_max=pool_max,
        ),
        history,
    )
