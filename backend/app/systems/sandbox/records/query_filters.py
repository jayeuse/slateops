"""Workspace calendar resolution and SQL predicates for range and relative-date filters."""

from collections.abc import Sequence
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from sqlalchemy import Date, and_, func, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from app.systems.access.users.models import User
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.sandbox.fields.effective import effective_type
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import validate_field_value
from app.systems.sandbox.records.aggregate_buckets import bucket_start, next_bucket
from app.systems.sandbox.records.display import select_options_for
from app.systems.sandbox.records.query_schemas import (
    DATE_FIELD_TYPES,
    RangeValue,
    RelativeDateToken,
)


def parse_between_bounds(
    field: Field, kind: FieldType, raw_value: object
) -> tuple[Decimal | date | None, Decimal | date | None]:
    if not isinstance(raw_value, RangeValue):
        raise HTTPException(422, detail="Filter value does not match the field type")
    effective = FieldType.DATE if kind in DATE_FIELD_TYPES else kind
    validator = Field(id=field.id, type=effective, required=False, config={})

    def convert(bound: object) -> Decimal | date | None:
        if bound is None:
            return None
        try:
            normalized = validate_field_value(validator, bound)
        except ValueError as error:
            raise HTTPException(422, detail="Filter value does not match the field type") from error
        return (
            date.fromisoformat(normalized)
            if effective == FieldType.DATE
            else Decimal(str(normalized))
        )

    lower, upper = convert(raw_value.min), convert(raw_value.max)
    if lower is not None and upper is not None and lower > upper:  # type: ignore[operator]
        raise HTTPException(422, detail="Range start must not exceed its end")
    return lower, upper


def text_match_predicate(
    db: Session | None, field: Field, expression: ColumnElement[Any], operator: str, value: str
) -> ColumnElement[bool]:
    if effective_type(field) == FieldType.SELECT:
        options = select_options_for(db, field)
        selected_label = next(option["label"] for option in options if option["id"] == value)
        matching_ids = [
            option["id"]
            for option in options
            if selected_label.casefold() in option["label"].casefold()
        ]
        return expression.in_(matching_ids)
    escaped = value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    pattern = (
        f"%{escaped}%"
        if operator == "contains"
        else f"{escaped}%"
        if operator == "prefix"
        else f"%{escaped}"
    )
    return expression.ilike(pattern, escape="\\")


def resolve_user_tokens(values: Sequence[Any], reader: User | None) -> list[Any]:
    resolved: list[Any] = []
    for item in values:
        if item == "me":
            if reader is None:
                raise HTTPException(422, detail="Filter value 'me' requires a signed-in reader")
            resolved.append(str(reader.id))
        else:
            resolved.append(item)
    return resolved


def workspace_timezone(db: Session, org_id: UUID) -> tuple[str, ZoneInfo]:
    timezone_name = db.scalars(
        select(WorkspaceProfile.timezone).where(WorkspaceProfile.id == org_id)
    ).one_or_none()
    if not timezone_name:
        raise HTTPException(503, detail="Workspace configuration is unavailable")
    try:
        return timezone_name, ZoneInfo(timezone_name)
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise HTTPException(503, detail="Workspace timezone is unavailable") from error


def workspace_week_start(db: Session, org_id: UUID) -> str:
    value = db.scalars(
        select(WorkspaceProfile.week_start).where(WorkspaceProfile.id == org_id)
    ).one_or_none()
    if value not in {"monday", "sunday"}:
        raise HTTPException(503, detail="Workspace configuration is unavailable")
    return str(value)


def date_window_predicates(
    db: Session,
    field: Field,
    expression: ColumnElement[Any],
    from_date: date | None,
    to_date: date | None,
) -> tuple[ColumnElement[bool], ...]:
    """Inclusive whole-day bounds, converted in the organization's time zone for datetimes."""

    if effective_type(field) == FieldType.DATE:
        parts: list[ColumnElement[bool]] = []
        if from_date is not None:
            parts.append(expression >= from_date)
        if to_date is not None:
            parts.append(expression <= to_date)
        return tuple(parts)

    timezone_name, org_tz = workspace_timezone(db, field.org_id)
    parts = []
    if from_date is not None:
        parts.append(expression >= datetime.combine(from_date, time.min, tzinfo=org_tz))
    if to_date is not None:
        if to_date == date.max:
            parts.append(func.timezone(timezone_name, expression).cast(Date()) <= to_date)
        else:
            upper = datetime.combine(to_date + timedelta(days=1), time.min, tzinfo=org_tz)
            parts.append(expression < upper)
    return tuple(parts)


def relative_date_bounds(
    db: Session, org_id: UUID, token: RelativeDateToken, now: datetime
) -> tuple[date, date]:
    _, org_tz = workspace_timezone(db, org_id)
    local_today = now.astimezone(org_tz).date()
    if token == "today":
        return local_today, local_today
    bucket: Literal["week", "month"] = "week" if token == "this_week" else "month"
    week_start = workspace_week_start(db, org_id) if bucket == "week" else "monday"
    start = bucket_start(local_today, bucket, week_start)
    following = next_bucket(start, bucket)
    end = date.max if following is None else following - timedelta(days=1)
    return start, end


def relative_date_predicate(
    db: Session | None,
    field: Field,
    expression: ColumnElement[Any],
    token: RelativeDateToken,
    now: datetime,
) -> ColumnElement[bool]:
    if db is None:
        raise HTTPException(503, detail="Workspace configuration is unavailable")
    from_date, to_date = relative_date_bounds(db, field.org_id, token, now)
    return and_(*date_window_predicates(db, field, expression, from_date, to_date))


def between_predicate(
    db: Session | None,
    field: Field,
    expression: ColumnElement[Any],
    bounds: tuple[Decimal | date | None, Decimal | date | None],
) -> ColumnElement[bool]:
    lower, upper = bounds
    kind = effective_type(field)
    if kind in {FieldType.DATE, FieldType.DATETIME}:
        assert lower is None or isinstance(lower, date)
        assert upper is None or isinstance(upper, date)
        if kind == FieldType.DATETIME and db is None:
            raise HTTPException(503, detail="Workspace configuration is unavailable")
        assert db is not None or kind == FieldType.DATE
        # For date fields, db is never read; pass through only when needed.
        predicates = (
            date_window_predicates(db, field, expression, lower, upper)
            if db is not None
            else tuple(
                part
                for part in (
                    expression >= lower if lower is not None else None,
                    expression <= upper if upper is not None else None,
                )
                if part is not None
            )
        )
        return and_(*predicates)
    parts: list[ColumnElement[bool]] = []
    if lower is not None:
        parts.append(expression >= lower)
    if upper is not None:
        parts.append(expression <= upper)
    return and_(*parts)
