"""Retry and exhaustion of scheduled work, for every worker that claims it."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from uuid6 import uuid7

from app.systems.comms.jobs import export_worker, schedule_worker
from app.systems.comms.previews import jobs as previews
from app.systems.platform.scheduling import post_execution, reminder_execution, service
from app.systems.platform.scheduling.models import ScheduledWork, WorkState

NOW = datetime(2030, 1, 2, 3, 4, tzinfo=UTC)
FAIL = [
    pytest.param(service.fail_report_work, "run_failed", id="report"),
    pytest.param(post_execution.fail_post_work, "publication_failed", id="post"),
    pytest.param(reminder_execution.fail_reminder_work, "delivery_failed", id="reminder"),
]


def _work(state: WorkState, attempts: int) -> ScheduledWork:
    running = state == WorkState.RUNNING
    return ScheduledWork(
        id=uuid7(),
        state=state,
        attempt_count=attempts,
        next_attempt_at=NOW,
        lease_token=uuid7() if running else None,
        lease_expires_at=NOW if running else None,
    )


def _db(work: ScheduledWork) -> Any:
    return SimpleNamespace(scalar=lambda *_a, **_k: work, scalars=lambda *_a, **_k: [work])


def _claim(work: ScheduledWork) -> service.WorkClaim:
    return service.WorkClaim(work.id, work.lease_token or uuid7())


@pytest.mark.parametrize(("fail", "code"), FAIL)
def test_a_failed_attempt_waits_and_keeps_the_code_of_its_kind(fail: Any, code: str) -> None:
    for attempts, seconds in ((1, 2), (4, 16)):
        work = _work(WorkState.RUNNING, attempts)
        assert fail(_db(work), _claim(work), now=NOW) is True
        assert (work.state, work.failure_code) == (WorkState.PENDING, code)
        assert work.next_attempt_at == NOW + timedelta(seconds=seconds)
        assert (work.lease_token, work.lease_expires_at, work.finished_at) == (None, None, None)


@pytest.mark.parametrize(("fail", "code"), FAIL)
def test_the_fifth_failed_attempt_ends_the_work(
    fail: Any, code: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    noticed: list[UUID] = []
    monkeypatch.setattr(service, "_notify_failed_report", lambda _db, work: noticed.append(work.id))
    work = _work(WorkState.RUNNING, 5)
    assert fail(_db(work), _claim(work), now=NOW) is True
    assert (work.state, work.failure_code) == (WorkState.FAILED, "attempts_exhausted")
    assert (work.finished_at, work.next_attempt_at) == (NOW, NOW)
    assert (work.lease_token, work.lease_expires_at) == (None, None)
    # Only a report tells its readers that it stopped.
    assert noticed == ([work.id] if code == "run_failed" else [])


def _schedule(db: Any, work: ScheduledWork) -> service.WorkClaim | None:
    try:
        return schedule_worker.claim_schedule(db, work.id, now=NOW)
    except schedule_worker.StaleClaim:
        return None


CLAIM = [
    pytest.param(
        lambda db, _w: next(iter(service.claim_due_work(db, now=NOW)), None),
        "attempts_exhausted",
        id="report",
    ),
    pytest.param(
        lambda db, _w: next(iter(post_execution.claim_due_post_work(db, now=NOW)), None),
        "attempts_exhausted",
        id="post",
    ),
    pytest.param(
        lambda db, _w: next(iter(reminder_execution.claim_due_reminder_work(db, now=NOW)), None),
        "attempts_exhausted",
        id="reminder",
    ),
    pytest.param(lambda db, w: export_worker._claim(db, w.id, NOW), "unavailable", id="export"),
    pytest.param(_schedule, "unavailable", id="message"),
    pytest.param(
        lambda db, w: previews.claim_preview(db, w.id, now=NOW), "preview_unavailable", id="preview"
    ),
]


@pytest.mark.parametrize(("claim", "code"), CLAIM)
def test_a_claim_starts_one_attempt_with_a_new_two_minute_lease(claim: Any, code: str) -> None:
    for state, attempts in ((WorkState.PENDING, 0), (WorkState.RUNNING, 4)):
        work = _work(state, attempts)
        old = work.lease_token
        claimed = claim(_db(work), work)
        assert claimed == service.WorkClaim(work.id, work.lease_token)
        assert work.lease_token not in (None, old)
        assert (work.state, work.attempt_count) == (WorkState.RUNNING, attempts + 1)
        assert work.last_attempt_started_at == NOW
        assert work.lease_expires_at == NOW + timedelta(minutes=2)


@pytest.mark.parametrize(("claim", "code"), CLAIM)
def test_a_sixth_claim_ends_the_work_with_the_code_of_its_kind(
    claim: Any, code: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service, "_notify_failed_report", lambda *_a: None)
    work = _work(WorkState.RUNNING, 5)
    assert claim(_db(work), work) is None
    assert (work.state, work.failure_code) == (WorkState.FAILED, code)
    assert (work.finished_at, work.attempt_count) == (NOW, 5)
    assert (work.lease_token, work.lease_expires_at) == (None, None)
