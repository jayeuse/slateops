"""Worker start/stop ownership stays safe around application shutdown."""

import asyncio
import threading
from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest
from fastapi import FastAPI
from uuid6 import uuid7

import app.main as main
from app.systems.sandbox.record_events.execution import ClaimedRecordEvent
from app.systems.sandbox.record_events.worker import AutomationWorker


@pytest.fixture(autouse=True)
def _one_organization(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    """Unit tests poll one organization without a database to list them."""
    if request.node.get_closest_marker("integration") is None:
        organization = uuid7()
        target = "app.systems.sandbox.record_events.worker.active_organization_ids"
        monkeypatch.setattr(target, lambda _engine: [organization])


def test_test_environment_never_starts_a_background_worker() -> None:
    worker = AutomationWorker(
        SimpleNamespace(environment="test", e2e_background_workers=False, automation_workers=4)
    )

    worker.start()

    assert not worker.running
    assert worker.stop()


def test_stop_reports_when_a_worker_did_not_join() -> None:
    worker = AutomationWorker(SimpleNamespace(environment="development", automation_workers=1))
    worker._threads = [SimpleNamespace(join=lambda **_kwargs: None, is_alive=lambda: True)]  # type: ignore[list-item]

    assert not worker.stop()

def test_claim_failure_logs_context_and_increases_the_next_idle_wait(monkeypatch) -> None:
    worker = AutomationWorker(SimpleNamespace(environment="development", automation_workers=1))
    log_event = Mock()
    monkeypatch.setattr("app.systems.sandbox.record_events.worker.get_engine", Mock())
    monkeypatch.setattr(
        "app.systems.sandbox.record_events.worker.claim_due_events",
        Mock(side_effect=RuntimeError("database unavailable")),
    )
    monkeypatch.setattr("app.systems.sandbox.record_events.worker.log_event", log_event)

    assert worker.run_once() == 0

    assert worker._claim_retry_seconds == 2
    assert log_event.call_args.kwargs["reason_code"] == (
        "sandbox_automation_claim_failed_runtimeerror"
    )


def test_claim_retry_delay_caps_and_resets_after_a_successful_claim_pass(monkeypatch) -> None:
    worker = AutomationWorker(SimpleNamespace(environment="development", automation_workers=1))
    worker._claim_retry_seconds = 32
    monkeypatch.setattr("app.systems.sandbox.record_events.worker.get_engine", Mock())
    monkeypatch.setattr(
        "app.systems.sandbox.record_events.worker.claim_due_events",
        Mock(side_effect=RuntimeError("database unavailable")),
    )

    assert worker.run_once() == 0
    assert worker._claim_retry_seconds == 60

    database = Mock()
    session = Mock()
    session.__enter__ = Mock(return_value=database)  # type: ignore[attr-defined]
    session.__exit__ = Mock(return_value=False)  # type: ignore[attr-defined]
    monkeypatch.setattr(
        "app.systems.sandbox.record_events.worker.AuditSession", Mock(return_value=session)
    )
    monkeypatch.setattr(
        "app.systems.sandbox.record_events.worker.claim_due_events", Mock(return_value=[])
    )

    assert worker.run_once() == 0
    assert worker._claim_retry_seconds == 1


def test_shutdown_releases_every_claim_that_was_not_executed(monkeypatch) -> None:
    worker = AutomationWorker(SimpleNamespace(environment="development", automation_workers=1))
    claims = [
        ClaimedRecordEvent(id=uuid7(), lease_token=uuid7()),
        ClaimedRecordEvent(id=uuid7(), lease_token=uuid7()),
    ]
    worker._enqueue_and_claim = Mock(return_value=claims)  # type: ignore[method-assign]
    worker._execute = Mock()  # type: ignore[method-assign]
    worker._stop.set()
    database = Mock()
    session = Mock()
    session.__enter__ = Mock(return_value=database)  # type: ignore[attr-defined]
    session.__exit__ = Mock(return_value=False)  # type: ignore[attr-defined]
    release_claim = Mock(return_value=True)
    monkeypatch.setattr(
        "app.systems.sandbox.record_events.worker.AuditSession", Mock(return_value=session)
    )
    monkeypatch.setattr(
        "app.systems.sandbox.record_events.worker.release_claim", release_claim, raising=False
    )

    assert worker.run_once() == len(claims)

    worker._execute.assert_not_called()
    assert release_claim.call_args_list == [
        call(database, claims[0]),
        call(database, claims[1]),
    ]
    database.commit.assert_called_once_with()


def test_lifespan_keeps_database_pool_when_automation_worker_is_alive(monkeypatch) -> None:
    app = FastAPI()
    app.state.events_listener = SimpleNamespace(start=lambda: None, stop=lambda: None)
    app.state.smtp_outbox_worker = SimpleNamespace(start=lambda: None, stop=lambda: None)
    app.state.automation_worker = SimpleNamespace(start=lambda: None, stop=lambda: False)
    # create_app() always installs the Comms publisher; the lifespan starts and stops it.
    app.state.comms_publisher = SimpleNamespace(start=lambda: None, stop=lambda: True)
    dispose_database = Mock()
    dispose_readiness = Mock()
    monkeypatch.setattr(main, "configure_observability_logging", lambda: None)
    monkeypatch.setattr(main, "instance_target_for_process", lambda *_args: None)
    monkeypatch.setattr(main, "dispose_database_resources", dispose_database)
    monkeypatch.setattr(main, "dispose_readiness_resources", dispose_readiness)

    async def exercise() -> None:
        context = main.application_lifespan(app)
        await context.__aenter__()
        await context.__aexit__(None, None, None)

    asyncio.run(exercise())

    dispose_database.assert_not_called()
    dispose_readiness.assert_not_called()


def test_the_worker_reports_events_run_their_mean_time_and_the_longest_wait(monkeypatch) -> None:
    # Live seven-pack run: automations waited 16-21 s, and the worker logged no wait or run time.
    # Several lanes run events at once; they share one line per interval, not one per lane.
    from datetime import timedelta

    from app.core.base_model import utc_now
    from app.systems.sandbox.record_events import worker as automation_worker

    worker = AutomationWorker(SimpleNamespace(environment="development", automation_workers=4))
    events = []
    monkeypatch.setattr(automation_worker, "log_event", lambda *a, **k: events.append((a, k)))
    monkeypatch.setattr(worker, "_run_claim", lambda _claim: None)
    together = threading.Barrier(4, timeout=10)

    def lane(waited_seconds: int) -> None:
        together.wait()
        for _event in range(50):
            queued = utc_now() - timedelta(seconds=waited_seconds)
            worker._execute(ClaimedRecordEvent(uuid7(), uuid7(), queued))
        together.wait()
        worker._report_metrics()

    worker._metrics_started -= automation_worker._METRICS_SECONDS
    lanes = [threading.Thread(target=lane, args=(seconds,)) for seconds in (0, 0, 0, 3)]
    for thread in lanes:
        thread.start()
    for thread in lanes:
        thread.join(10)

    ((name,), fields), = events
    assert name == "worker_metrics"
    assert fields["upstream"] == "sandbox-automations" and fields["count"] == 200
    assert 3000 <= fields["age_ms"] < 10000


def test_an_idle_lane_polls_again_as_soon_as_another_lane_ran_events(monkeypatch) -> None:
    # A lane's runs queue follow-up events; an idle lane must not leave them for its next poll.
    worker = AutomationWorker(SimpleNamespace(environment="development", automation_workers=2))
    worker._claim_retry_seconds = 60
    idle_polls = []
    first_idle_poll = threading.Event()
    polled_again = threading.Event()
    ran = threading.Event()

    def run_once(lane: int = 0) -> int:
        if lane == 1:
            if ran.is_set():
                worker._stop.wait(10)
                return 0
            # Run only after the idle lane found nothing, so its wait is the one tested.
            assert first_idle_poll.wait(10)
            ran.set()
            return 1
        idle_polls.append(lane)
        first_idle_poll.set()
        if len(idle_polls) == 2:
            polled_again.set()
        return 0

    monkeypatch.setattr(worker, "run_once", run_once)
    worker.start()
    try:
        assert polled_again.wait(10), "the idle lane slept through the other lane's work"
    finally:
        assert worker.stop()


def test_worker_dispatches_time_events_and_isolates_time_enqueue_failures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.systems.sandbox.record_events import worker as automation_worker

    org_fail = uuid7()
    org_ok = uuid7()
    session = Mock()
    db = Mock()
    session.__enter__ = Mock(return_value=db)
    session.__exit__ = Mock(return_value=False)
    monkeypatch.setattr(automation_worker, "get_engine", Mock())
    monkeypatch.setattr(automation_worker, "AuditSession", Mock(return_value=session))
    monkeypatch.setattr(automation_worker, "active_organization_ids", lambda _e: [org_fail, org_ok])

    logged: list[dict[str, object]] = []
    monkeypatch.setattr(
        automation_worker, "log_event", lambda *a, **k: logged.append({"a": a, **k})
    )

    def _enqueue(_db: object, *, now: object) -> int:
        from app.core.database.organization_scope import current_worker_organization

        if current_worker_organization() == org_fail:
            raise RuntimeError("boom")
        return 1

    monkeypatch.setattr(automation_worker, "enqueue_time_work", _enqueue)
    handed: list[object] = []
    worker = AutomationWorker(SimpleNamespace(environment="development", automation_workers=1))
    monkeypatch.setattr(worker, "hand", lambda orgs: handed.append(orgs))

    worker._refresh_time_work()

    assert handed == [frozenset({org_ok})]
    assert any(entry.get("reason_code") == "automation_time_enqueue_failed" for entry in logged)

    time_calls: list[object] = []
    legacy_calls: list[object] = []
    monkeypatch.setattr(
        automation_worker,
        "execute_time_claim",
        lambda _db, c: time_calls.append(c.id) or True,
    )
    monkeypatch.setattr(
        automation_worker,
        "execute_claim",
        lambda _db, c: legacy_calls.append(c.id) or True,
    )
    c_daily = ClaimedRecordEvent(uuid7(), uuid7(), event_kind="daily-check")
    c_date = ClaimedRecordEvent(uuid7(), uuid7(), event_kind="date-reached")
    c_sched = ClaimedRecordEvent(uuid7(), uuid7(), event_kind="rule-schedule")
    c_rec = ClaimedRecordEvent(uuid7(), uuid7(), event_kind="field-changed")
    for c in (c_daily, c_date, c_sched, c_rec):
        worker._run_claim(c)

    assert time_calls == [c_daily.id, c_date.id, c_sched.id]
    assert legacy_calls == [c_rec.id]
