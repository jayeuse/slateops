"""Pure schedule occurrence math for scheduled automations (spec 6.2)."""

from __future__ import annotations

import calendar
from collections.abc import Mapping
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo


def _as_zone(zone: ZoneInfo | str) -> ZoneInfo:
    return zone if isinstance(zone, ZoneInfo) else ZoneInfo(zone)


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _parse_time(raw: Any) -> time | None:
    if not isinstance(raw, str) or len(raw) != 5 or raw[2] != ":":
        return None
    try:
        hour = int(raw[:2])
        minute = int(raw[3:])
        return time(hour, minute)
    except ValueError:
        return None


def _parse_schedule(
    schedule: Mapping[str, Any],
) -> tuple[str, time, int | None, set[int], bool] | None:
    cadence = schedule.get("cadence")
    local_time = _parse_time(schedule.get("time"))
    if local_time is None or cadence not in {"daily", "weekly", "monthly"}:
        return None
    if cadence == "daily":
        return ("daily", local_time, None, set(), False)
    if cadence == "weekly":
        weekday = schedule.get("weekday")
        if isinstance(weekday, bool) or not isinstance(weekday, int) or not (1 <= weekday <= 7):
            return None
        return ("weekly", local_time, weekday, set(), False)

    raw_days = schedule.get("month_days")
    if not isinstance(raw_days, list) or not raw_days:
        return None
    fixed_days: set[int] = set()
    has_last = False
    for item in raw_days:
        if item == "last":
            has_last = True
        elif not isinstance(item, bool) and isinstance(item, int) and 1 <= item <= 28:
            fixed_days.add(item)
        else:
            return None
    return ("monthly", local_time, None, fixed_days, has_last)


def _day_matches(
    day: date,
    cadence: str,
    weekday: int | None,
    fixed_days: set[int],
    has_last: bool,
) -> bool:
    if cadence == "daily":
        return True
    if cadence == "weekly":
        return day.isoweekday() == weekday
    if day.day in fixed_days:
        return True
    if has_last:
        return day.day == calendar.monthrange(day.year, day.month)[1]
    return False


def _wall_instant(day: date, local_time: time, tz: ZoneInfo) -> datetime:
    # Match next_due_after: fold=0 picks earlier offset on repeat; DST gap shifts forward.
    return datetime.combine(day, local_time).replace(tzinfo=tz, fold=0).astimezone(UTC)


def occurrences(
    schedule: Mapping[str, Any],
    zone: ZoneInfo | str,
    after: datetime,
    before: datetime,
) -> list[datetime]:
    """Return UTC wall-clock instants in ``(after, before]`` for ``schedule``."""

    parsed = _parse_schedule(schedule)
    if parsed is None:
        return []
    cadence, local_time, weekday, fixed_days, has_last = parsed
    tz = _as_zone(zone)
    after_utc = _as_utc(after)
    before_utc = _as_utc(before)
    if before_utc <= after_utc:
        return []

    start_day = after_utc.astimezone(tz).date() - timedelta(days=1)
    end_day = before_utc.astimezone(tz).date() + timedelta(days=1)
    total_days = (end_day - start_day).days
    hits: list[datetime] = []
    for offset in range(total_days + 1):
        day = start_day + timedelta(days=offset)
        if not _day_matches(day, cadence, weekday, fixed_days, has_last):
            continue
        instant = _wall_instant(day, local_time, tz)
        if after_utc < instant <= before_utc:
            hits.append(instant)
    hits.sort()
    return hits


def latest_occurrence(
    schedule: Mapping[str, Any],
    zone: ZoneInfo | str,
    at: datetime,
) -> datetime | None:
    """Return the latest scheduled UTC instant at or before ``at`` within 32 days."""

    at_utc = _as_utc(at)
    lower_exclusive = at_utc - timedelta(days=32) - timedelta(microseconds=1)
    hits = occurrences(schedule, zone, lower_exclusive, at_utc)
    return hits[-1] if hits else None


def next_occurrences(
    schedule: Mapping[str, Any],
    zone: ZoneInfo | str,
    after: datetime,
    *,
    count: int = 3,
) -> list[datetime]:
    """Return the next ``count`` scheduled UTC instants strictly after ``after``."""

    if count <= 0:
        return []
    parsed = _parse_schedule(schedule)
    if parsed is None:
        return []
    cadence, local_time, weekday, fixed_days, has_last = parsed
    tz = _as_zone(zone)
    after_utc = _as_utc(after)
    start_day = after_utc.astimezone(tz).date() - timedelta(days=1)
    max_days = max(400, count * 370)
    hits: list[datetime] = []
    for offset in range(max_days + 1):
        day = start_day + timedelta(days=offset)
        if not _day_matches(day, cadence, weekday, fixed_days, has_last):
            continue
        instant = _wall_instant(day, local_time, tz)
        if instant > after_utc:
            hits.append(instant)
            if len(hits) >= count:
                break
    hits.sort()
    return hits[:count]


def target_date(day: date, offset_days: int) -> date | None:
    """The day a date rule is due, or None when that day is outside the calendar."""
    try:
        return day + timedelta(days=offset_days)
    except OverflowError:
        return None
