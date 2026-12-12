"""Unit guards for enqueueing without an organization or a schedule object (spec 4.2, 6.2)."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.orm import Session

from app.core.database.organization_scope import worker_organization
from app.systems.sandbox.automations import time_enqueue

ORG_ID = UUID("018f0000-0000-7000-8000-0000000c0001")


class _NullSession(Session):
    """A session double that finds no organization and no license query."""

    def scalar(self, _statement: Any) -> None:
        return None


class _NoScheduleRows:
    def scalars(self, *_args: Any, **_kwargs: Any) -> Any:
        return SimpleNamespace(
            all=lambda: [
                SimpleNamespace(schedule=None, id=ORG_ID, updated_at=datetime.now(UTC))
            ]
        )


def test_enqueue_time_work_returns_zero_without_an_organization(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A pass with no bound organization queues nothing and touches no event."""

    monkeypatch.setattr(time_enqueue, "has_feature", lambda _db, _feature: True)
    with worker_organization(None):
        assert time_enqueue.enqueue_time_work(_NullSession(), now=datetime.now(UTC)) == 0


def test_scheduled_enqueue_ignores_a_rule_without_a_schedule_object() -> None:
    """A schedule-kind row whose stored schedule is not an object is skipped, not read."""

    queued = time_enqueue._enqueue_scheduled_rules(
        _NoScheduleRows(),
        ORG_ID,
        instant=datetime(2027, 2, 15, 8, 0, tzinfo=UTC),
        zone=ZoneInfo("Asia/Manila"),
    )
    assert queued == 0
