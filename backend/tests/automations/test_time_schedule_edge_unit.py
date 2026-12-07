"""Edge and refusal paths of the pure schedule occurrence math (spec 6.2)."""

from __future__ import annotations

from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import pytest

from app.systems.sandbox.automations.time_schedule import (
    latest_occurrence,
    next_occurrences,
    occurrences,
)

MANILA = ZoneInfo("Asia/Manila")


def _manila(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> datetime:
    return datetime(year, month, day, hour, minute, tzinfo=MANILA).astimezone(UTC)


@pytest.mark.parametrize(
    "schedule",
    [
        {"cadence": "daily", "time": "08:0"},
        {"cadence": "daily", "time": "8:00"},
        {"cadence": "daily", "time": "aa:bb"},
        {"cadence": "daily", "time": "24:00"},
        {"cadence": "hourly", "time": "08:00"},
        {"cadence": "weekly", "time": "08:00"},
        {"cadence": "weekly", "time": "08:00", "weekday": 0},
        {"cadence": "weekly", "time": "08:00", "weekday": 8},
        {"cadence": "weekly", "time": "08:00", "weekday": True},
        {"cadence": "monthly", "time": "08:00"},
        {"cadence": "monthly", "time": "08:00", "month_days": []},
        {"cadence": "monthly", "time": "08:00", "month_days": "15"},
        {"cadence": "monthly", "time": "08:00", "month_days": [29]},
        {"cadence": "monthly", "time": "08:00", "month_days": ["middle"]},
        {"cadence": "monthly", "time": "08:00", "month_days": [True]},
    ],
)
def test_invalid_schedules_never_produce_occurrences(schedule: dict[str, object]) -> None:
    """A bad time, cadence, weekday, or month day yields no runs, not an exception."""

    after = datetime(2027, 2, 1, 0, 0, tzinfo=UTC)
    before = datetime(2027, 3, 1, 0, 0, tzinfo=UTC)
    assert occurrences(schedule, MANILA, after, before) == []
    assert next_occurrences(schedule, MANILA, after, count=3) == []
    assert latest_occurrence(schedule, MANILA, before) is None


def test_naive_bounds_are_treated_as_utc() -> None:
    """Naive callers still get the same wall-clock instants, read as UTC."""

    schedule = {"cadence": "daily", "time": "08:00"}
    hits = occurrences(
        schedule,
        MANILA,
        after=datetime(2027, 2, 14, 12, 0),
        before=datetime(2027, 2, 15, 12, 0),
    )
    assert hits == [_manila(2027, 2, 15, 8, 0)]


def test_next_occurrences_count_and_bounds_guards() -> None:
    """A non-positive count asks for nothing; a reversed range holds nothing."""

    schedule = {"cadence": "daily", "time": "08:00"}
    at = _manila(2027, 2, 15, 8, 0)
    assert next_occurrences(schedule, MANILA, at, count=0) == []
    assert next_occurrences(schedule, MANILA, at, count=-2) == []
    assert (
        occurrences(
            schedule,
            MANILA,
            after=_manila(2027, 2, 15, 9, 0),
            before=_manila(2027, 2, 15, 8, 0),
        )
        == []
    )
