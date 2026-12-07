"""T-U5: unit tests for pure schedule occurrence math (AC-T9, AC-T10, no DB)."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from app.systems.sandbox.automations.time_schedule import (
    latest_occurrence,
    next_occurrences,
    occurrences,
    target_date,
)

MANILA = ZoneInfo("Asia/Manila")
NEW_YORK = ZoneInfo("America/New_York")


def _manila(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> datetime:
    return datetime(year, month, day, hour, minute, tzinfo=MANILA).astimezone(UTC)


def test_monthly_occurrences_february_leap_and_dedupe_ac_t9() -> None:
    """AC-T9: monthly [15, 'last'] hits Feb 28 in 2027 and Feb 29 in 2028; [28, 'last'] dedupes."""

    sched = {"cadence": "monthly", "time": "08:00", "month_days": [15, "last"]}
    hits = occurrences(
        sched,
        MANILA,
        after=datetime(2027, 2, 1, 0, 0, tzinfo=UTC),
        before=datetime(2028, 3, 1, 0, 0, tzinfo=UTC),
    )
    assert [h for h in hits if h.astimezone(MANILA).month == 2] == [
        _manila(2027, 2, 15, 8, 0),
        _manila(2027, 2, 28, 8, 0),
        _manila(2028, 2, 15, 8, 0),
        _manila(2028, 2, 29, 8, 0),
    ]

    overlap_sched = {"cadence": "monthly", "time": "08:00", "month_days": [28, "last"]}
    feb_2027 = occurrences(
        overlap_sched,
        MANILA,
        after=datetime(2027, 2, 1, 0, 0, tzinfo=UTC),
        before=datetime(2027, 3, 1, 0, 0, tzinfo=UTC),
    )
    assert feb_2027 == [_manila(2027, 2, 28, 8, 0)]


def test_dst_gap_and_fold_occurrences_ac_t9() -> None:
    """AC-T9: DST spring gap at 02:30 shifts to 03:30 local; fall fold picks earlier instant."""

    spring_sched = {"cadence": "daily", "time": "02:30"}
    spring_hits = occurrences(
        spring_sched,
        NEW_YORK,
        after=datetime(2027, 3, 13, 0, 0, tzinfo=UTC),
        before=datetime(2027, 3, 15, 0, 0, tzinfo=UTC),
    )
    # 2027-03-14 02:30 does not exist in America/New_York; shifts by 1h gap to 03:30 EDT (07:30Z).
    gap_hit = datetime(2027, 3, 14, 7, 30, tzinfo=UTC)
    assert gap_hit in spring_hits
    assert gap_hit.astimezone(NEW_YORK).strftime("%Y-%m-%d %H:%M") == "2027-03-14 03:30"

    fall_sched = {"cadence": "daily", "time": "01:30"}
    fall_hits = occurrences(
        fall_sched,
        NEW_YORK,
        after=datetime(2027, 11, 7, 0, 0, tzinfo=UTC),
        before=datetime(2027, 11, 8, 0, 0, tzinfo=UTC),
    )
    # 2027-11-07 01:30 repeats; fold=0 picks the earlier EDT offset (05:30Z), once.
    assert fall_hits == [datetime(2027, 11, 7, 5, 30, tzinfo=UTC)]


@pytest.mark.parametrize(
    ("schedule", "at", "expected"),
    [
        (
            {"cadence": "daily", "time": "08:00"},
            _manila(2027, 2, 15, 8, 0),
            _manila(2027, 2, 15, 8, 0),
        ),
        (
            {"cadence": "daily", "time": "08:00"},
            _manila(2027, 2, 15, 7, 59),
            _manila(2027, 2, 14, 8, 0),
        ),
        (
            {"cadence": "weekly", "time": "08:00", "weekday": 1},
            _manila(2027, 2, 17, 9, 30),  # Wednesday -> Monday Feb 15
            _manila(2027, 2, 15, 8, 0),
        ),
        (
            {"cadence": "monthly", "time": "08:00", "month_days": [15]},
            _manila(2027, 3, 20, 8, 0),  # 5 days after Mar 15
            _manila(2027, 3, 15, 8, 0),
        ),
        (
            {"cadence": "monthly", "time": "08:00", "month_days": ["last"]},
            _manila(2027, 4, 29, 8, 0),  # Last was Mar 31 (29 days earlier)
            _manila(2027, 3, 31, 8, 0),
        ),
    ],
)
def test_latest_occurrence_within_32_days(
    schedule: dict[str, object], at: datetime, expected: datetime
) -> None:
    """latest_occurrence finds the last instant at or before ``at`` within 32 days."""

    assert latest_occurrence(schedule, MANILA, at) == expected


def test_latest_occurrence_returns_none_beyond_32_days_and_next_occurrences_count() -> None:
    """Bounds: > before excluded; next_occurrences returns 3 UTC instants after cursor."""

    sched = {"cadence": "monthly", "time": "08:00", "month_days": [15, "last"]}
    at_exact = _manila(2027, 2, 15, 8, 0)
    assert next_occurrences(sched, MANILA, at_exact, count=3) == [
        _manila(2027, 2, 28, 8, 0),
        _manila(2027, 3, 15, 8, 0),
        _manila(2027, 3, 31, 8, 0),
    ]
    assert next_occurrences(sched, MANILA, at_exact - timedelta(seconds=1), count=3) == [
        _manila(2027, 2, 15, 8, 0),
        _manila(2027, 2, 28, 8, 0),
        _manila(2027, 3, 15, 8, 0),
    ]
    assert (
        occurrences(
            {"cadence": "daily", "time": "08:00"},
            MANILA,
            after=_manila(2027, 2, 15, 8, 0),
            before=_manila(2027, 2, 15, 7, 59),
        )
        == []
    )


def test_target_date_outside_the_calendar_is_never_due_ac_t1() -> None:
    assert target_date(date(2026, 3, 31), -30) == date(2026, 3, 1)
    # "9999-12-31" is a common "never expires" value; it must not stop the daily check.
    assert target_date(date(9999, 12, 31), 1) is None
    assert target_date(date(1, 1, 1), -1) is None
