"""Bounded background worker for record automation events."""

from __future__ import annotations

import threading
import time
from uuid import UUID

from app.core.base_model import utc_now
from app.core.config import Settings
from app.core.database.organization_scope import worker_organization
from app.core.database.session import AuditSession, get_engine
from app.core.observability import failure_cause, log_event
from app.systems.manage.health import signals
from app.systems.manage.licensing.editions import Feature
from app.systems.manage.licensing.limits import has_feature
from app.systems.manage.workspace.organizations import active_organization_ids
from app.systems.platform.scheduling.work_signals import WorkSignals
from app.systems.sandbox.automations.time_enqueue import enqueue_time_work
from app.systems.sandbox.automations.time_run import execute_time_claim
from app.systems.sandbox.record_events.execution import (
    MAX_CLAIM_BATCH,
    ClaimedRecordEvent,
    claim_due_events,
    mark_claim_failed,
    release_claim,
)
from app.systems.sandbox.record_events.models import TIME_EVENT_KINDS
from app.systems.sandbox.record_events.runner import execute_claim

# Every interval with work, log how many events ran, their mean run time and the longest
# wait from the record change to the run (the automation delay users see).
_METRICS_SECONDS = 10.0
# Shutdown waits this long in total for every lane to finish its current event.
_STOP_SECONDS = 5.0
# Lane 0 re-runs every organization's time enqueue at least this often.
_TIME_REFRESH_SECONDS = 30.0


class AutomationWorker:
    """Claim and execute durable events on several lanes, woken by work, not by a timer.

    Each lane is one thread. It sleeps until it is handed organizations: by a work hint
    (``WorkSignals``), by the scheduler's due probe (a retry or an expired lease), or by
    another lane. At start every lane visits every organization. A lane claims a small
    batch from the shared queue (FOR UPDATE SKIP LOCKED) in each organization it holds,
    starting at a different one per lane, so a burst spreads over every lane; the claim
    keeps one record's events in order. A lane that ran events hands the same
    organizations to every lane: its runs may have queued follow-up events or freed a
    record's next event. Lane 0 also re-runs each organization's automation time
    enqueue, so daily checks and scheduled rules queue without a separate scheduler.
    """

    def __init__(self, settings: Settings, *, work_signals: WorkSignals | None = None) -> None:
        self._enabled = settings.environment != "test" or settings.e2e_background_workers
        self._lanes = settings.automation_workers
        self._claim_limit = max(1, MAX_CLAIM_BATCH // self._lanes)
        self._stop = threading.Event()
        self._threads: list[threading.Thread] = []
        self._lock = threading.Lock()
        self._wake = threading.Condition()
        # Per lane, under ``_wake``: every organization, or these organizations, to visit.
        self._everything = [True] * self._lanes
        self._targets: list[set[UUID]] = [set() for _ in range(self._lanes)]
        # The organizations of each lane's current pass; absent: every organization.
        self._passes: dict[int, frozenset[UUID]] = {}
        self._refresh_at = 0.0
        self._failures = 0
        self._active_lanes = 0
        self._claim_retry_seconds = 1
        self._metrics_started = time.monotonic()
        self._metrics_count = 0
        self._metrics_run_ms = 0
        self._metrics_max_wait_ms = 0
        if work_signals is not None:
            work_signals.attach_automations(self.hand, self.refresh_schedules)

    @property
    def running(self) -> bool:
        return self._active_lanes > 0

    def start(self) -> None:
        if not self._enabled or self._threads:
            return
        self._stop.clear()
        self._threads = [
            threading.Thread(
                target=self._run,
                args=(lane,),
                name=f"slateops-automations-{lane}",
                daemon=True,
            )
            for lane in range(self._lanes)
        ]
        for thread in self._threads:
            thread.start()

    def stop(self) -> bool:
        self._stop.set()
        with self._wake:
            self._wake.notify_all()
        deadline = time.monotonic() + _STOP_SECONDS
        for thread in self._threads:
            thread.join(timeout=max(0.0, deadline - time.monotonic()))
        if any(thread.is_alive() for thread in self._threads):
            log_event(
                "operational_attention",
                reason_code="sandbox_automation_shutdown_timeout",
                upstream="sandbox-automations",
            )
            return False
        self._threads = []
        return True

    def hand(self, organizations: frozenset[UUID] | None) -> None:
        """Wake every lane to claim in these organizations (None: every organization)."""

        with self._wake:
            for lane in range(self._lanes):
                if organizations is None:
                    self._everything[lane] = True
                else:
                    self._targets[lane].update(organizations)
            self._wake.notify_all()

    def refresh_schedules(self, organizations: frozenset[UUID] | None) -> None:
        """A definition changed: lane 0 re-runs the time enqueue early."""

        with self._wake:
            self._refresh_at = 0.0
            self._wake.notify_all()

    def run_once(self, lane: int = 0) -> int:
        try:
            organizations = active_organization_ids(get_engine())
        except Exception as error:
            self._claim_failed(error)
            return 0
        held = self._passes.get(lane)
        if held is not None:
            organizations = [org_id for org_id in organizations if org_id in held]
        if organizations:
            first = lane % len(organizations)
            organizations = organizations[first:] + organizations[:first]
        processed = 0
        for org_id in organizations:
            with worker_organization(org_id):
                processed += self._run_organization(lane)
            if self._stop.is_set():
                break
        return processed

    def _run_organization(self, lane: int) -> int:
        claims = self._enqueue_and_claim(lane)
        for index, claim in enumerate(claims):
            if self._stop.is_set():
                self._release(claims[index:])
                break
            self._execute(claim)
        return len(claims)

    def _take(self, lane: int) -> tuple[bool, frozenset[UUID] | None]:
        """This lane's next pass: (False, _) for none; None for every organization."""

        if self._everything[lane]:
            self._everything[lane] = False
            self._targets[lane].clear()
            return True, None
        if self._targets[lane]:
            held = frozenset(self._targets[lane])
            self._targets[lane].clear()
            return True, held
        return False, None

    def _run(self, lane: int) -> None:
        with self._lock:
            self._active_lanes += 1
        try:
            while not self._stop.is_set():
                with self._wake:
                    has_pass, target = self._take(lane)
                    failures = self._failures
                processed = 0
                if has_pass:
                    if target is None:
                        self._passes.pop(lane, None)
                    else:
                        self._passes[lane] = target
                    try:
                        processed = self.run_once(lane)
                    finally:
                        self._passes.pop(lane, None)
                if lane == 0:
                    # One lane speaks for the worker; outside any organization binding.
                    signals.beat("record_events")
                self._report_metrics()
                if self._stop.is_set():
                    break
                if lane == 0:
                    self._refresh_time_work()
                with self._wake:
                    if processed and has_pass:
                        self._hand_locked(target)
                    elif self._failures != failures and has_pass:
                        # A claim failed: try the same organizations after the back-off.
                        self._wake.wait(self._claim_retry_seconds)
                        self._hand_locked(target, lane)
                    while not self._stop.is_set() and not self._ready(lane):
                        self._wake.wait(self._idle_seconds(lane))
        finally:
            with self._lock:
                self._active_lanes -= 1

    def _hand_locked(self, target: frozenset[UUID] | None, only: int | None = None) -> None:
        for lane in range(self._lanes) if only is None else (only,):
            if target is None:
                self._everything[lane] = True
            else:
                self._targets[lane].update(target)
        self._wake.notify_all()

    def _ready(self, lane: int) -> bool:
        return self._everything[lane] or bool(self._targets[lane]) or (
            lane == 0 and time.monotonic() >= self._refresh_at
        )

    def _idle_seconds(self, lane: int) -> float | None:
        if lane != 0:
            return None
        return max(0.0, self._refresh_at - time.monotonic())

    def _refresh_time_work(self) -> None:
        """Lane 0: re-run every organization's automation time enqueue."""

        with self._wake:
            if time.monotonic() < self._refresh_at:
                return
            self._refresh_at = time.monotonic() + _TIME_REFRESH_SECONDS
        try:
            organizations = active_organization_ids(get_engine())
            for org_id in organizations:
                with worker_organization(org_id):
                    self._enqueue_org_time_work(org_id)
        except Exception as error:
            log_event(
                "operational_attention",
                reason_code="sandbox_automation_schedule_read_failed",
                upstream="sandbox-automations",
                cause=failure_cause(error),
            )

    def _enqueue_org_time_work(self, org_id: UUID) -> None:
        try:
            with AuditSession(bind=get_engine()) as db:
                queued = enqueue_time_work(db, now=utc_now())
                db.commit()
            if queued:
                self.hand(frozenset({org_id}))
        except Exception as error:
            log_event(
                "operational_attention",
                reason_code="automation_time_enqueue_failed",
                upstream="sandbox-automations",
                cause=failure_cause(error),
            )

    def _enqueue_and_claim(self, lane: int = 0) -> list[ClaimedRecordEvent]:
        try:
            with AuditSession(bind=get_engine()) as db:
                if not has_feature(db, Feature.AUTOMATIONS):
                    return []  # Desk runs no automation; queued events wait (ED-7)
                claims = claim_due_events(db, limit=self._claim_limit)
                db.commit()
                with self._lock:
                    self._claim_retry_seconds = 1
                return claims
        except Exception as error:
            self._claim_failed(error)
            return []

    def _claim_failed(self, error: Exception) -> None:
        with self._lock:
            self._failures += 1
            self._claim_retry_seconds = min(self._claim_retry_seconds * 2, 60)
        log_event(
            "operational_attention",
            reason_code=f"sandbox_automation_claim_failed_{type(error).__name__.lower()}",
            upstream="sandbox-automations",
        )

    def _release(self, claims: list[ClaimedRecordEvent]) -> None:
        try:
            with AuditSession(bind=get_engine()) as db:
                for claim in claims:
                    release_claim(db, claim)
                db.commit()
        except Exception as error:
            log_event(
                "operational_attention",
                reason_code=f"sandbox_automation_release_failed_{type(error).__name__.lower()}",
                upstream="sandbox-automations",
            )

    def _report_metrics(self) -> None:
        """Log one line for every lane together, once per interval."""

        with self._lock:
            if time.monotonic() - self._metrics_started < _METRICS_SECONDS:
                return
            count, run_ms, max_wait_ms = (
                self._metrics_count,
                self._metrics_run_ms,
                self._metrics_max_wait_ms,
            )
            self._metrics_started = time.monotonic()
            self._metrics_count = self._metrics_run_ms = self._metrics_max_wait_ms = 0
        if count:
            log_event(
                "worker_metrics",
                upstream="sandbox-automations",
                count=count,
                duration_ms=run_ms // count,
                age_ms=max_wait_ms,
            )

    def _execute(self, claim: ClaimedRecordEvent) -> None:
        waited = 0
        if claim.queued_at is not None:
            waited = int((utc_now() - claim.queued_at).total_seconds() * 1000)
        started = time.perf_counter()
        try:
            self._run_claim(claim)
        finally:
            run_ms = int((time.perf_counter() - started) * 1000)
            with self._lock:
                self._metrics_max_wait_ms = max(self._metrics_max_wait_ms, waited)
                self._metrics_count += 1
                self._metrics_run_ms += run_ms

    def _run_claim(self, claim: ClaimedRecordEvent) -> None:
        executor = execute_time_claim if claim.event_kind in TIME_EVENT_KINDS else execute_claim
        try:
            with AuditSession(bind=get_engine()) as db:
                if executor(db, claim):
                    db.commit()
                else:
                    db.rollback()
        except Exception:
            log_event(
                "operational_attention",
                reason_code="sandbox_automation_execution_failed",
                operation_id=claim.id,
                upstream="sandbox-automations",
            )
            try:
                with AuditSession(bind=get_engine()) as db:
                    if mark_claim_failed(db, claim):
                        log_event(
                            "operational_attention",
                            reason_code="sandbox_automation_event_failed",
                            operation_id=claim.id,
                            upstream="sandbox-automations",
                        )
                    db.commit()
            except Exception:
                log_event(
                    "operational_attention",
                    reason_code="sandbox_automation_retry_failed",
                    operation_id=claim.id,
                    upstream="sandbox-automations",
                )
