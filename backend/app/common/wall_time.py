"""The UTC instant of a time on the wall clock of a place."""

from datetime import UTC, date, datetime, time
from zoneinfo import ZoneInfo


def wall_instant(day: date, local_time: time, zone: ZoneInfo) -> datetime:
    """The first of two equal wall times; a time that a clock change skips moves forward."""

    # A round trip through UTC shifts the time of a gap forward by the gap.
    return datetime.combine(day, local_time).replace(tzinfo=zone, fold=0).astimezone(UTC)
