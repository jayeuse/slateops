"""Desk claims no queued automation event (spec editions.md ED-7)."""

from contextlib import nullcontext
from types import SimpleNamespace
from typing import Any, cast

import pytest

from app.systems.sandbox.record_events import worker as automation_worker


def test_desk_leaves_queued_automation_events_unclaimed(monkeypatch: pytest.MonkeyPatch) -> None:
    claimed: list[str] = []
    monkeypatch.setattr(automation_worker, "AuditSession", lambda bind: nullcontext(object()))
    monkeypatch.setattr(automation_worker, "get_engine", lambda: None)
    monkeypatch.setattr(automation_worker, "has_feature", lambda db, feature: False)
    monkeypatch.setattr(
        automation_worker, "claim_due_events", lambda db, limit: claimed.append("claim") or []
    )
    worker = SimpleNamespace(_schedule_at=None, _claim_limit=10, _lock=nullcontext())
    assert automation_worker.AutomationWorker._enqueue_and_claim(cast(Any, worker)) == []
    assert claimed == []
