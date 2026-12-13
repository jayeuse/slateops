"""One transaction-cached definition of the organization's time zone and today (spec 3.2)."""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.core.database.organization_scope import bound_organization_column, session_organization
from app.systems.manage.workspace.models import WorkspaceProfile

_ZONE_CACHE_KEY = "slateops.org_timezone"


def _info_dict(db: Session) -> dict[str, Any] | None:
    info = getattr(db, "info", None)
    return info if isinstance(info, dict) else None


def clear_zone_cache(db: Session) -> None:
    """Drop the transaction-cached time zone for ``db``."""

    info = _info_dict(db)
    if info is not None:
        info.pop(_ZONE_CACHE_KEY, None)


@event.listens_for(Session, "after_commit")
def _clear_zone_after_commit(session: Session) -> None:
    if not session.in_nested_transaction():
        clear_zone_cache(session)


@event.listens_for(Session, "after_rollback")
def _clear_zone_after_rollback(session: Session) -> None:
    clear_zone_cache(session)


@event.listens_for(Session, "before_flush")
def _clear_zone_on_workspace_write(session: Session, _ctx: Any, _instances: Any) -> None:
    for item in (*session.new, *session.dirty, *session.deleted):
        if isinstance(item, WorkspaceProfile):
            clear_zone_cache(session)
            break


def _transaction_org(db: Session) -> UUID | None:
    org_id = session_organization(db)
    if org_id is None and isinstance(db, Session):
        org_id = db.scalar(select(bound_organization_column()))
    return org_id


def organization_zone(db: Session) -> ZoneInfo:
    """The bound organization's IANA time zone, read once per transaction (spec 3.2)."""

    org_id = _transaction_org(db)
    if org_id is None:
        return ZoneInfo("UTC")

    info = _info_dict(db)
    get_tx = getattr(db, "get_transaction", None)
    tx = get_tx() if info is not None and callable(get_tx) else None
    if info is not None and tx is not None:
        cached = info.get(_ZONE_CACHE_KEY)
        if cached is not None:
            cached_tx, cached_org, cached_zone = cached
            if cached_tx is tx and cached_org == org_id and isinstance(cached_zone, ZoneInfo):
                return cached_zone

    timezone_name = db.scalar(
        select(WorkspaceProfile.timezone).where(WorkspaceProfile.id == org_id)
    )
    try:
        zone = ZoneInfo(timezone_name) if timezone_name else ZoneInfo("UTC")
    except (ZoneInfoNotFoundError, ValueError):
        zone = ZoneInfo("UTC")

    if info is not None and tx is not None:
        info[_ZONE_CACHE_KEY] = (tx, org_id, zone)
    return zone


def organization_today(db: Session, *, now: datetime | None = None) -> date:
    """Today's calendar date in the bound organization's time zone (spec 3.2)."""

    current = utc_now() if now is None else now
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    return current.astimezone(organization_zone(db)).date()
