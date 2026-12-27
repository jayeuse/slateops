"""The instant of a wall time around a clock change."""

from datetime import UTC, date, datetime, time
from zoneinfo import ZoneInfo

import pytest

from app.common.wall_time import wall_instant


@pytest.mark.parametrize(
    ("day", "local_time", "expected"),
    [
        # 02:30 does not exist on this day, so it becomes 03:30 of summer time.
        (date(2026, 3, 8), time(2, 30), datetime(2026, 3, 8, 7, 30, tzinfo=UTC)),
        # 01:30 comes twice on this day; the first one counts.
        (date(2026, 11, 1), time(1, 30), datetime(2026, 11, 1, 5, 30, tzinfo=UTC)),
        (date(2026, 7, 1), time(9), datetime(2026, 7, 1, 13, 0, tzinfo=UTC)),
    ],
)
def test_a_new_york_clock_change_keeps_its_instants(
    day: date, local_time: time, expected: datetime
) -> None:
    assert wall_instant(day, local_time, ZoneInfo("America/New_York")) == expected
