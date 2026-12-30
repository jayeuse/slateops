"""Cross-organization job counts for the cloud server admin (cloud-permissions R7)."""

from __future__ import annotations

import threading
from collections.abc import Collection
from time import monotonic

from sqlalchemy.exc import SQLAlchemyError

from app.core.database.organization_scope import worker_organization
from app.core.database.session import AuditSession, get_engine
from app.systems.manage.backups.service import BackupStateError, installation_id
from app.systems.manage.health import diagnostics, usage
from app.systems.manage.health.schemas import ActiveJobCount
from app.systems.manage.jobs import registry

ACTIVE_CACHE_SECONDS = 15.0

_cache_lock = threading.Lock()
_active_cache: tuple[float, list[ActiveJobCount] | None] | None = None


def reset_cache() -> None:
    """Clear the cached active job counts (used by tests)."""

    global _active_cache
    with _cache_lock:
        _active_cache = None


def all_organizations_job_counts(
    *, states: Collection[str] | None = None
) -> list[tuple[str, str, int]]:
    """Sum job counts per ``(kind, state)`` over every organization plus backups once."""

    totals: dict[tuple[str, str], int] = {}
    with AuditSession(bind=get_engine()) as db:
        instance = installation_id(db)
        backup_rows = registry.job_counts(db, instance, states=states, backups="only")
        db.rollback()
    for kind, state, count in backup_rows:
        totals[(kind, state)] = totals.get((kind, state), 0) + count

    for org_id in diagnostics.organization_ids():
        with worker_organization(org_id), AuditSession(bind=get_engine()) as db:
            rows = registry.job_counts(db, instance, states=states, backups="exclude")
            db.rollback()
        for kind, state, count in rows:
            totals[(kind, state)] = totals.get((kind, state), 0) + count

    return [(kind, state, count) for (kind, state), count in sorted(totals.items())]


def cached_active_jobs() -> list[ActiveJobCount] | None:
    """Active job counts over all organizations, cached briefly for 5-second usage polling."""

    global _active_cache
    tick = monotonic()
    with _cache_lock:
        if _active_cache is not None and (tick - _active_cache[0]) < ACTIVE_CACHE_SECONDS:
            return list(_active_cache[1]) if _active_cache[1] is not None else None
    try:
        rows = all_organizations_job_counts(states=usage.ACTIVE_JOB_STATES)
    except (BackupStateError, SQLAlchemyError):
        result: list[ActiveJobCount] | None = None
    else:
        result = [
            ActiveJobCount(kind=kind, state=state, count=count) for kind, state, count in rows
        ]
    with _cache_lock:
        _active_cache = (tick, result)
    return list(result) if result is not None else None
