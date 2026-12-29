"""How long a job, its steps and an update's outage took (``report.json``, ``timing``).

``progress.report`` starts a step, which ends the one before; the update marks the time its
services are down. ``cli`` records the result of a job in ``JOBS`` when the job succeeds, so
the report keeps the last complete run of each. ``total_ms`` is the whole job, with the
cleanup of an earlier, interrupted update. An entry holds whole milliseconds and the time of
the record, and nothing about the installation.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

JOBS = frozenset({"receive", "prepare", "install", "update"})


def _ms(start: float, end: float) -> int:
    return round((end - start) * 1000)


class Stopwatch:
    def __init__(self, read: Callable[[], float] = time.monotonic) -> None:
        self._read = read
        self._started = read()
        self._current: tuple[str, float] | None = None
        self._steps: dict[str, int] = {}
        self._down: float | None = None
        self._downtime: int | None = None

    def step(self, name: str | None) -> None:
        """End the current step and start ``name``; ``None`` starts no step."""
        now = self._read()
        if self._current is not None:
            current, started = self._current
            self._steps[current] = _ms(started, now)
        self._current = None if name is None else (name, now)

    def down(self) -> None:
        self._down = self._read()

    def up(self) -> None:
        if self._down is not None:
            self._downtime = _ms(self._down, self._read())

    def result(self) -> dict[str, Any]:
        """The times of the finished job; empty when it ran no step."""
        self.step(None)
        if not self._steps:
            return {}
        outage = {} if self._downtime is None else {"downtime_ms": self._downtime}
        return {"steps": self._steps, "total_ms": _ms(self._started, self._read()), **outage}
