"""Cross-organization server error listing for the cloud server admin (cloud-permissions R7)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, cast
from uuid import UUID

from sqlalchemy import ColumnElement, Select, select
from sqlalchemy.orm import Session

from app.common.listing import ListQuerySpec, SortOrder, StandardListResponse
from app.common.listing.query import TOTAL_CAP, build_standard_list_statements, list_pagination
from app.core.database.organization_scope import worker_organization
from app.core.database.session import AuditSession, get_engine
from app.systems.manage.health import diagnostics
from app.systems.manage.health.models import ServerError
from app.systems.server.schemas import ServerErrorItem, ServerErrorsListRequest, ServerErrorSort

ERRORS_LIST_SPEC = ListQuerySpec(
    sort_fields={ServerErrorSort.OCCURRED_AT: cast(ColumnElement[Any], ServerError.occurred_at)},
    default_sort=ServerErrorSort.OCCURRED_AT,
    tie_breaker=cast(ColumnElement[Any], ServerError.request_id),
)


def _base_select() -> Select[UUID, datetime, int, str, str]:
    return select(
        ServerError.request_id,
        ServerError.occurred_at,
        ServerError.status,
        ServerError.method,
        ServerError.route,
    )


def _read_scope(
    db: Session,
    scope: ColumnElement[bool],
    params: ServerErrorsListRequest,
    per_scope: int,
    *,
    need_count: bool,
) -> tuple[int, list[ServerErrorItem]]:
    item_stmt, count_stmt = build_standard_list_statements(
        _base_select().where(scope), params, ERRORS_LIST_SPEC
    )
    found = int(db.scalar(count_stmt) or 0) if need_count else 0
    rows = db.execute(item_stmt.offset(0).limit(per_scope)).all()
    items = [
        ServerErrorItem(
            request_id=UUID(str(row.request_id)),
            occurred_at=row.occurred_at,
            status=int(row.status),
            method=str(row.method),
            route=str(row.route),
        )
        for row in rows
    ]
    return found, items


def _sort_key(item: ServerErrorItem) -> tuple[datetime, UUID]:
    return (item.occurred_at, item.request_id)


def list_server_errors(
    params: ServerErrorsListRequest,
) -> StandardListResponse[ServerErrorItem]:
    """Page server errors across every organization and unbound rows in one order.

    ``server_errors`` uses row-level security so one transaction can read at most one
    organization's rows. Each scope reuses ``build_standard_list_statements`` and keeps
    only the bounded newest/oldest window needed for the requested page.
    """

    # Validate unsupported list parameters (search/deleted) before touching any session.
    build_standard_list_statements(_base_select(), params, ERRORS_LIST_SPEC)

    page_end = params.offset + params.limit + 1
    per_scope = min(page_end, diagnostics.MAX_ERRORS + 1)
    reverse = params.sort_order is SortOrder.DESC
    total = 0
    merged: list[ServerErrorItem] = []

    def merge(found: int, items: list[ServerErrorItem]) -> None:
        nonlocal total
        total = min(total + found, TOTAL_CAP + 1)
        merged.extend(items)
        merged.sort(key=_sort_key, reverse=reverse)
        del merged[page_end:]

    for org_id in diagnostics.organization_ids():
        with worker_organization(org_id), AuditSession(bind=get_engine()) as db:
            # Explicit org filter avoids repeating NULL-org rows admitted by RLS in each pass.
            found, items = _read_scope(
                db,
                ServerError.org_id == org_id,
                params,
                per_scope,
                need_count=total <= TOTAL_CAP,
            )
            db.rollback()
        merge(found, items)

    with AuditSession(bind=get_engine()) as db:
        found, items = _read_scope(
            db,
            ServerError.org_id.is_(None),
            params,
            per_scope,
            need_count=total <= TOTAL_CAP,
        )
        db.rollback()
    merge(found, items)

    page, pagination = list_pagination(
        params, ERRORS_LIST_SPEC, merged[params.offset : page_end], total
    )
    return StandardListResponse(items=page, pagination=pagination)
