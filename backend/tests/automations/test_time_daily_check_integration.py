"""T-U4: daily check, date-reached runs, once-ledger, catch-up, chunking, and terminalization."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import get_current_user
from app.core.database import get_db
from app.core.database.organization_scope import ORGANIZATION_SCOPE_KEY
from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User, UserRole
from app.systems.manage.audit.context import set_audit_actor
from app.systems.manage.audit.models import AuditLog
from app.systems.manage.licensing import license_file
from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.models import InstallationLicense
from app.systems.manage.licensing.state import forget_cached_state
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.openview.automations.router import router as calc_router
from app.systems.openview.automations.rules_router import router as rules_router
from app.systems.sandbox.automations import time_enqueue
from app.systems.sandbox.automations.engine import terminalize_automations
from app.systems.sandbox.automations.models import Automation, AutomationDateMark, AutomationRun
from app.systems.sandbox.automations.time_check import run_daily_check
from app.systems.sandbox.automations.time_enqueue import enqueue_time_work
from app.systems.sandbox.automations.time_run import (
    execute_time_claim,
    run_date_reached,
    terminalize_time_event,
)
from app.systems.sandbox.calculated import clock
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.calculated.repair import apply_repairs, clear_repairs, repair_impacts
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers import execution as trigger_execution
from app.systems.sandbox.record_triggers.execution import (
    claim_due_events,
    mark_claim_failed,
)
from app.systems.sandbox.record_triggers.models import (
    TIME_EVENT_KINDS,
    RecordTrigger,
    RecordTriggerEvent,
    RecordTriggerRun,
    TriggerEventState,
)
from app.systems.sandbox.record_triggers.runner import execute_claim
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.router import router as records_router
from tests.licensing.support import development_public_key, install, license_text
from tests.live_session_support import with_live_session
from tests.organization_scope_support import scoped_override
from tests.rbac.support import add_department, add_module, add_user, make_group_access, organization

pytestmark = pytest.mark.integration


@dataclass
class _DailyWorld:
    db: Session
    org: WorkspaceProfile
    dept: Department
    products: Module
    expiry: Field
    status: Field
    days_past: Field
    manager: User

    def client(self) -> TestClient:
        app = FastAPI()
        app.include_router(rules_router, prefix="/api")
        app.include_router(calc_router, prefix="/api")
        app.include_router(records_router, prefix="/api")
        app.dependency_overrides[get_db] = lambda: self.db
        client = with_live_session(TestClient(app), self.db, self.manager)

        def bound_user() -> User:
            set_audit_actor(self.db, self.manager.id)
            return self.manager

        app.dependency_overrides[get_current_user] = scoped_override(bound_user)
        return client


def _manila_utc(year: int, month: int, day: int, hour: int = 0, minute: int = 1) -> datetime:
    # Asia/Manila is UTC+8
    return datetime(year, month, day, hour, minute, tzinfo=UTC) - timedelta(hours=8)


def _run_daily_cycle(
    db: Session, *, at: datetime, monkeypatch: pytest.MonkeyPatch
) -> list[UUID]:
    """Run enqueue_time_work and drain all pending time events at fixed clock ``at``."""

    monkeypatch.setattr(clock, "utc_now", lambda: at)
    enqueue_time_work(db, now=at)
    db.commit()
    executed: list[UUID] = []
    while claims := claim_due_events(db):
        db.commit()
        for claim in claims:
            executor = execute_time_claim if claim.event_kind in TIME_EVENT_KINDS else execute_claim
            assert executor(db, claim)
            db.commit()
            executed.append(claim.id)
    return executed


@pytest.fixture
def daily_world(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch
) -> Iterator[_DailyWorld]:
    monkeypatch.setattr(license_file, "DEVELOPMENT_PUBLIC_KEY", development_public_key())
    forget_cached_state()
    db = integration_owner_db
    for row in db.scalars(select(InstallationLicense)).all():
        db.delete(row)
    db.flush()
    install(db, license_text(Edition.OFFICE))

    org = organization(db)
    org.timezone = "Asia/Manila"
    db.flush()

    suffix = uuid7().hex[-8:]
    dept = add_department(db, f"Inventory {suffix}")
    products = add_module(db, dept, f"Products {suffix}")
    manager = add_user(db, f"daily-mgr-{suffix}", role=UserRole.MEMBER)
    make_group_access(db, [manager], dept, None, level=AccessLevel.MANAGE)

    expiry = Field(
        org_id=org.id,
        module_id=products.id,
        name="Expiry",
        type=FieldType.DATE,
        required=False,
        position=0,
        config={},
    )
    status = Field(
        org_id=org.id,
        module_id=products.id,
        name="Status",
        type=FieldType.SELECT,
        required=False,
        position=1,
        config={
            "options": [
                {"id": "active", "label": "Active"},
                {"id": "near", "label": "Near expiry"},
                {"id": "expired", "label": "Expired"},
            ]
        },
    )
    db.add_all([expiry, status])
    db.flush()

    days_past = Field(
        org_id=org.id,
        module_id=products.id,
        name="Days past due",
        type=FieldType.CALCULATED,
        required=False,
        position=2,
        added_by_department_id=dept.id,
        config={
            "kind": "formula",
            "result_type": "decimal",
            "expression": f"DAYS({{f:{expiry.id}}}, TODAY())",
            "repair": None,
        },
    )
    db.add(days_past)
    db.commit()

    try:
        yield _DailyWorld(
            db=db,
            org=org,
            dept=dept,
            products=products,
            expiry=expiry,
            status=status,
            days_past=days_past,
            manager=manager,
        )
    finally:
        for row in db.scalars(select(InstallationLicense)).all():
            db.delete(row)
        db.commit()
        forget_cached_state()


def _add_date_rule(
    db: Session,
    w: _DailyWorld,
    *,
    name: str,
    offset: int,
    status_option: str,
    position: int = 0,
    enabled: bool = True,
    updated_at: datetime | None = None,
) -> Automation:
    ts = updated_at or datetime(2026, 2, 1, 0, 0, tzinfo=UTC)
    rule = Automation(
        org_id=w.org.id,
        module_id=w.products.id,
        added_by_department_id=w.dept.id,
        name=name,
        enabled=enabled,
        enabled_by=w.manager.id if enabled else None,
        when_kind="date-reached",
        when_field_id=w.expiry.id,
        when_offset_days=offset,
        match="all",
        conditions=[],
        actions=[
            {
                "kind": "set_field",
                "field_id": str(w.status.id),
                "value": {"literal": status_option},
            }
        ],
        position=position,
        created_at=ts,
        updated_at=ts,
    )
    db.add(rule)
    db.flush()
    return rule


def _add_product(
    db: Session, w: _DailyWorld, *, expiry: str | None, status: str = "active"
) -> Record:
    data: dict[str, Any] = {str(w.status.id): status}
    if expiry is not None:
        data[str(w.expiry.id)] = expiry
    rec = Record(org_id=w.org.id, module_id=w.products.id, data=data)
    db.add(rec)
    db.flush()
    return rec


def test_date_reached_lifecycle_order_rearm_catchup_and_durability_ac_t1_to_t5(
    daily_world: _DailyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-T1, AC-T2, AC-T3, AC-T4, AC-T5, AC-T10 (daily), AC-T15."""

    w = daily_world
    rule_a = _add_date_rule(
        w.db, w, name="Near expiry", offset=-30, status_option="near", position=1
    )
    rule_b = _add_date_rule(
        w.db, w, name="Expired", offset=1, status_option="expired", position=0
    )
    p = _add_product(w.db, w, expiry="2026-03-31", status="active")
    no_date = _add_product(w.db, w, expiry=None, status="active")
    w.db.commit()

    # AC-T1: 2026-02-28 -> no run
    _run_daily_cycle(w.db, at=_manila_utc(2026, 2, 28), monkeypatch=monkeypatch)
    w.db.expire_all()
    assert p.data[str(w.status.id)] == "active"
    assert w.db.scalars(select(AutomationRun)).all() == []

    # AC-T1 + AC-T15: 2026-03-01 -> A runs once, Status=near, audit labeled "Automation: ..."
    _run_daily_cycle(w.db, at=_manila_utc(2026, 3, 1), monkeypatch=monkeypatch)
    w.db.expire_all()
    assert p.data[str(w.status.id)] == "near"
    a_runs = list(
        w.db.scalars(
            select(AutomationRun).where(
                AutomationRun.automation_id == rule_a.id,
                AutomationRun.record_id == p.id,
            )
        ).all()
    )
    assert len(a_runs) == 1
    assert a_runs[0].state == "succeeded"

    audit_rows = list(
        w.db.scalars(
            select(AuditLog).where(AuditLog.entity_id == p.id).order_by(AuditLog.id)
        ).all()
    )
    assert any(
        row.actor_label == "Automation: Near expiry" and row.performed_by is None
        for row in audit_rows
    )
    assert no_date.data[str(w.status.id)] == "active"

    # 2026-03-02 and 2026-03-31 -> no new run
    _run_daily_cycle(w.db, at=_manila_utc(2026, 3, 2), monkeypatch=monkeypatch)
    _run_daily_cycle(w.db, at=_manila_utc(2026, 3, 31), monkeypatch=monkeypatch)
    assert (
        len(
            w.db.scalars(
                select(AutomationRun).where(AutomationRun.record_id == p.id)
            ).all()
        )
        == 1
    )

    # AC-T1: 2026-04-01 -> B runs once, Status=expired
    _run_daily_cycle(w.db, at=_manila_utc(2026, 4, 1), monkeypatch=monkeypatch)
    w.db.expire_all()
    assert p.data[str(w.status.id)] == "expired"
    b_runs = list(
        w.db.scalars(
            select(AutomationRun).where(
                AutomationRun.automation_id == rule_b.id,
                AutomationRun.record_id == p.id,
            )
        ).all()
    )
    assert len(b_runs) == 1
    assert b_runs[0].state == "succeeded"

    # AC-T10 (daily missed day): check on 2026-04-02 does not re-run
    _run_daily_cycle(w.db, at=_manila_utc(2026, 4, 2), monkeypatch=monkeypatch)
    assert (
        len(
            w.db.scalars(
                select(AutomationRun).where(AutomationRun.record_id == p.id)
            ).all()
        )
        == 2
    )

    # AC-T2: 2026-04-05 check done, then P2 created with Expiry 2026-03-31 (both A and B due).
    # Even though B has lower position (0 < 1), A's target (2026-03-01) < B's target (2026-04-01),
    # so 2026-04-06 check queues A before B and final Status is Expired.
    _run_daily_cycle(w.db, at=_manila_utc(2026, 4, 5), monkeypatch=monkeypatch)
    p2 = _add_product(w.db, w, expiry="2026-03-31", status="active")
    w.db.commit()

    _run_daily_cycle(w.db, at=_manila_utc(2026, 4, 6), monkeypatch=monkeypatch)
    w.db.expire_all()
    assert p2.data[str(w.status.id)] == "expired"
    p2_runs = list(
        w.db.scalars(
            select(AutomationRun)
            .where(AutomationRun.record_id == p2.id)
            .order_by(AutomationRun.id)
        ).all()
    )
    assert [r.automation_id for r in p2_runs] == [rule_a.id, rule_b.id]
    assert all(r.state == "succeeded" for r in p2_runs)

    # AC-T4: Catch-up: third rule switched on during 2026-04-06 after check -> runs on refresh
    rule_c = _add_date_rule(
        w.db,
        w,
        name="Catch up rule",
        offset=-10,
        status_option="near",
        position=2,
        updated_at=_manila_utc(2026, 4, 6, hour=10),
    )
    w.db.commit()
    _run_daily_cycle(w.db, at=_manila_utc(2026, 4, 6, hour=10, minute=1), monkeypatch=monkeypatch)
    w.db.expire_all()
    c_runs = list(
        w.db.scalars(
            select(AutomationRun).where(AutomationRun.automation_id == rule_c.id)
        ).all()
    )
    assert {r.record_id for r in c_runs} == {p.id, p2.id}
    # A and B did not re-run for P or P2, and no_date did not run
    assert (
        len(
            w.db.scalars(
                select(AutomationRun).where(AutomationRun.record_id == no_date.id)
            ).all()
        )
        == 0
    )

    # AC-T3: Re-arm: change P's Expiry on 2026-04-10 to 2026-06-30 -> A runs on 2026-05-31
    p.data = {**p.data, str(w.expiry.id): "2026-06-30", str(w.status.id): "active"}
    w.db.commit()
    _run_daily_cycle(w.db, at=_manila_utc(2026, 5, 30), monkeypatch=monkeypatch)
    w.db.expire_all()
    assert p.data[str(w.status.id)] == "active"

    _run_daily_cycle(w.db, at=_manila_utc(2026, 5, 31), monkeypatch=monkeypatch)
    w.db.expire_all()
    assert p.data[str(w.status.id)] == "near"
    assert (
        len(
            w.db.scalars(
                select(AutomationRun).where(
                    AutomationRun.automation_id == rule_a.id,
                    AutomationRun.record_id == p.id,
                    AutomationRun.state == "succeeded",
                )
            ).all()
        )
        == 2
    )

    # AC-T3 (queued then date changed before run): queue event on 2026-06-05, edit date before claim
    p3 = _add_product(w.db, w, expiry="2026-07-05", status="active")
    w.db.commit()
    at_jun5 = _manila_utc(2026, 6, 5)
    monkeypatch.setattr(clock, "utc_now", lambda: at_jun5)
    enqueue_time_work(w.db, now=at_jun5)
    w.db.commit()
    daily_claim = next(c for c in claim_due_events(w.db))
    w.db.commit()
    assert execute_time_claim(w.db, daily_claim)
    w.db.commit()
    # Now date-reached event for rule_a on p3 is pending; change p3's Expiry to 2026-12-31
    p3.data = {**p3.data, str(w.expiry.id): "2026-12-31"}
    w.db.commit()
    for claim in claim_due_events(w.db):
        w.db.commit()
        executor = execute_time_claim if claim.event_kind in TIME_EVENT_KINDS else execute_claim
        assert executor(w.db, claim)
        w.db.commit()
    skipped_run = w.db.scalar(
        select(AutomationRun).where(
            AutomationRun.automation_id == rule_a.id,
            AutomationRun.record_id == p3.id,
        )
    )
    assert skipped_run is not None
    assert skipped_run.state == "skipped"
    assert skipped_run.message == "The date changed before the rule ran"

    # AC-T5: Retention deletes runs and events; mark persists and stops re-run on 2026-06-15
    for run_row in w.db.scalars(select(AutomationRun)).all():
        w.db.delete(run_row)
    w.db.flush()
    for ev_row in w.db.scalars(
        select(RecordTriggerEvent).where(RecordTriggerEvent.root_event_id.is_not(None))
    ).all():
        w.db.delete(ev_row)
    w.db.flush()
    for ev_row in w.db.scalars(select(RecordTriggerEvent)).all():
        w.db.delete(ev_row)
    w.db.commit()
    assert w.db.scalar(select(AutomationDateMark).limit(1)) is not None

    _run_daily_cycle(w.db, at=_manila_utc(2026, 6, 15), monkeypatch=monkeypatch)
    assert (
        w.db.scalars(
            select(AutomationRun).where(
                AutomationRun.automation_id == rule_a.id,
                AutomationRun.record_id == p.id,
            )
        ).all()
        == []
    )


def test_daily_check_formula_recompute_has_no_events_or_audit_ac_t6_ac_t7(
    daily_world: _DailyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-T6 (daily check) + AC-T7: recomputes time-based formulas with no event and no audit."""

    w = daily_world
    rec = _add_product(w.db, w, expiry="2026-03-01")
    w.db.commit()

    # 2026-03-05T03:00Z is 2026-03-05 11:00+08:00 in Manila -> Days past due = 4.
    _run_daily_cycle(w.db, at=datetime(2026, 3, 5, 3, 0, tzinfo=UTC), monkeypatch=monkeypatch)
    val_row = w.db.get(CalculatedValue, (w.org.id, rec.id, w.days_past.id))
    assert val_row is not None
    assert val_row.value == "4"

    # 2026-03-05T16:30Z is 2026-03-06 00:30+08:00 in Manila -> Days past due = 5.
    at_manila_mar6 = datetime(2026, 3, 5, 16, 30, tzinfo=UTC)
    audits_before = len(w.db.scalars(select(AuditLog)).all())
    _run_daily_cycle(w.db, at=at_manila_mar6, monkeypatch=monkeypatch)

    w.db.expire_all()
    val_row = w.db.get(CalculatedValue, (w.org.id, rec.id, w.days_past.id))
    assert val_row is not None
    assert val_row.value == "5"

    # No field-changed event queued, no audit log written
    field_events = list(
        w.db.scalars(
            select(RecordTriggerEvent).where(RecordTriggerEvent.event_kind == "field-changed")
        ).all()
    )
    assert field_events == []
    assert len(w.db.scalars(select(AuditLog)).all()) == audits_before


def test_daily_check_chunks_bound_and_retry_ac_t12(
    daily_world: _DailyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-T12: 250 records run in 3 chunks (100, 100, 50); >500 events splits at record boundary;
    a failed chunk retry does not double-queue."""

    w = daily_world
    # 3 rules due on every record -> 250 * 3 = 750 events -> first chunk hits 500 cap cleanly
    rules = [
        _add_date_rule(w.db, w, name=f"R{idx}", offset=0, status_option="near", position=idx)
        for idx in range(3)
    ]
    for _ in range(250):
        _add_product(w.db, w, expiry="2026-03-01")
    w.db.commit()

    at = _manila_utc(2026, 3, 10)
    monkeypatch.setattr(clock, "utc_now", lambda: at)
    monkeypatch.setattr(trigger_execution, "utc_now", lambda: at)
    assert enqueue_time_work(w.db, now=at) == 1
    w.db.commit()

    daily_ev = w.db.scalar(
        select(RecordTriggerEvent).where(RecordTriggerEvent.event_kind == "daily-check")
    )
    assert daily_ev is not None

    # Chunk 1: claim and simulate failure BEFORE commit (rolls back queued events and marks)
    claim1 = claim_due_events(w.db, limit=1)[0]
    assert claim1.event_kind == "daily-check"
    w.db.commit()
    execute_time_claim(w.db, claim1)
    w.db.rollback()
    mark_claim_failed(w.db, claim1)
    daily_ev.next_attempt_at = at - timedelta(seconds=1)
    w.db.commit()
    assert (
        w.db.scalars(
            select(RecordTriggerEvent).where(RecordTriggerEvent.event_kind == "date-reached")
        ).all()
        == []
    )

    # Retry and drain continuation chunks (100/500-capped chunks until daily-check succeeds)
    chunk_counts: list[int] = []
    while True:
        claims = claim_due_events(w.db, limit=1)
        if not claims or claims[0].event_kind != "daily-check":
            if claims:
                trigger_execution.release_claim(w.db, claims[0])
                w.db.commit()
            break
        w.db.commit()
        before = len(
            w.db.scalars(
                select(RecordTriggerEvent).where(RecordTriggerEvent.event_kind == "date-reached")
            ).all()
        )
        assert execute_time_claim(w.db, claims[0])
        w.db.commit()
        after = len(
            w.db.scalars(
                select(RecordTriggerEvent).where(RecordTriggerEvent.event_kind == "date-reached")
            ).all()
        )
        chunk_counts.append(after - before)

    assert sum(chunk_counts) == 750
    # 100 records * 3 = 300 <= 500 per chunk, so 250 records finishes in 3 chunks: 300, 300, 150
    assert chunk_counts == [300, 300, 150]
    w.db.expire_all()
    assert daily_ev.state == TriggerEventState.SUCCEEDED
    assert len(w.db.scalars(select(AutomationDateMark)).all()) == 250 * len(rules)


def test_daily_check_stops_at_record_boundary_after_500_events_ac_t12(
    daily_world: _DailyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-T12: a 100-record chunk with >500 due events stops at a record boundary after 500."""

    w = daily_world
    for idx in range(6):
        _add_date_rule(w.db, w, name=f"Cap{idx}", offset=0, status_option="near", position=idx)
    for _ in range(90):
        _add_product(w.db, w, expiry="2026-03-01")
    w.db.commit()

    at = _manila_utc(2026, 3, 11)
    monkeypatch.setattr(clock, "utc_now", lambda: at)
    monkeypatch.setattr(trigger_execution, "utc_now", lambda: at)
    assert enqueue_time_work(w.db, now=at) == 1
    w.db.commit()

    # 90 records * 6 rules = 540 due events. Chunk 1 finishes 84 records (504 events) and yields
    # continuation; Chunk 2 finishes remaining 6 records (36 events).
    chunk_counts: list[int] = []
    while True:
        claims = claim_due_events(w.db, limit=1)
        if not claims or claims[0].event_kind != "daily-check":
            if claims:
                trigger_execution.release_claim(w.db, claims[0])
                w.db.commit()
            break
        w.db.commit()
        before = len(
            w.db.scalars(
                select(RecordTriggerEvent).where(RecordTriggerEvent.event_kind == "date-reached")
            ).all()
        )
        assert execute_time_claim(w.db, claims[0])
        w.db.commit()
        after = len(
            w.db.scalars(
                select(RecordTriggerEvent).where(RecordTriggerEvent.event_kind == "date-reached")
            ).all()
        )
        chunk_counts.append(after - before)

    assert chunk_counts == [504, 36]


def test_repair_desk_switch_off_and_terminal_failure_ac_t13_t16_t17(
    daily_world: _DailyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-T13 (repair/reopen), AC-T16 (Desk), AC-T17 (switch-off & 5-failure terminalization)."""

    w = daily_world
    rule = _add_date_rule(w.db, w, name="Check expiry", offset=0, status_option="expired")
    rec = _add_product(w.db, w, expiry="2026-03-01", status="active")
    w.db.commit()

    # AC-T13: closing the date field switches the rule off with repair; reopening leaves it off
    w.expiry.is_deleted = True
    w.expiry.deleted_at = datetime.now(UTC)
    w.db.flush()
    apply_repairs(w.db, repair_impacts(w.db, {w.expiry.id}, set(), set()), w.manager.id)
    w.db.commit()
    w.db.expire_all()
    assert rule.enabled is False
    assert rule.repair is not None

    w.expiry.is_deleted = False
    w.expiry.deleted_at = None
    w.db.flush()
    clear_repairs(w.db)
    w.db.commit()
    w.db.expire_all()
    assert rule.repair is None
    assert rule.enabled is False

    # AC-T17 part 1: rule switched off after date-reached event queued -> writes no run
    rule.enabled = True
    rule.updated_at = _manila_utc(2026, 3, 2, hour=1)
    w.db.commit()
    at = _manila_utc(2026, 3, 2, hour=2)
    monkeypatch.setattr(clock, "utc_now", lambda: at)
    enqueue_time_work(w.db, now=at)
    w.db.commit()
    daily_claim = claim_due_events(w.db)[0]
    w.db.commit()
    assert execute_time_claim(w.db, daily_claim)
    w.db.commit()

    rule.enabled = False
    w.db.commit()
    dr_claim = claim_due_events(w.db)[0]
    assert dr_claim.event_kind == "date-reached"
    w.db.commit()
    assert execute_time_claim(w.db, dr_claim)
    w.db.commit()
    assert w.db.scalars(select(AutomationRun)).all() == []

    # AC-T17 part 2: 5th failure terminalizes date-reached with failed run and no trigger runs
    # (even when a live RecordTrigger exists on the module).
    from app.systems.sandbox.designs.models import SandboxVersion
    from app.systems.sandbox.publications.models import SandboxPublication
    from tests.sandbox_record_triggers.support import document_baseline

    baseline = document_baseline(w.db)
    digest = "a" * 64
    ver = SandboxVersion(
        org_id=w.org.id,
        document_id=baseline.id,
        sequence=1,
        kind="published",
        label="v1",
        source_document_revision=baseline.revision,
        snapshot={"schemaVersion": "4"},
        content_hash=digest,
        byte_count=2,
    )
    w.db.add(ver)
    w.db.flush()
    pub = SandboxPublication(
        org_id=w.org.id,
        document_id=baseline.id,
        version_id=ver.id,
        actor_id=w.manager.id,
        document_revision=baseline.revision,
        document_hash=digest,
        impact_digest=digest,
        live_state_digest=digest,
        preview_token_digest=digest,
        idempotency_key=f"pub-{uuid7().hex}",
        request_fingerprint=digest,
        response_body={},
    )
    w.db.add(pub)
    w.db.flush()
    w.db.add(
        RecordTrigger(
            org_id=w.org.id,
            publication_id=pub.id,
            published_version_id=ver.id,
            publisher_id=w.manager.id,
            module_id=w.products.id,
            name="Retiring trigger",
            enabled=True,
            event_kind="record-created",
            workspace_timezone="Asia/Manila",
            condition_operator="all",
        )
    )
    rule.enabled = True
    ev_fail = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=rec.id,
        automation_id=rule.id,
        event_kind="date-reached",
        values={"date": "2026-03-01", "target": "2026-03-01"},
        depth=0,
        action_budget=100,
        attempt_count=4,
        state=TriggerEventState.PENDING,
        next_attempt_at=at - timedelta(seconds=1),
    )
    w.db.add(ev_fail)
    w.db.commit()
    fail_claim = claim_due_events(w.db)[0]
    w.db.commit()
    assert mark_claim_failed(w.db, fail_claim) is True
    w.db.commit()

    failed_runs = list(
        w.db.scalars(
            select(AutomationRun).where(AutomationRun.event_id == ev_fail.id)
        ).all()
    )
    assert len(failed_runs) == 1
    assert failed_runs[0].state == "failed"
    assert failed_runs[0].message == "Stopped after 5 failed attempts"
    assert failed_runs[0].record_id == rec.id
    assert w.db.scalars(select(RecordTriggerRun)).all() == []

    # AC-T16: Desk queues no daily-check events
    for row in w.db.scalars(select(InstallationLicense)).all():
        w.db.delete(row)
    w.db.flush()
    install(w.db, license_text(Edition.DESK))
    w.db.commit()
    forget_cached_state()
    assert enqueue_time_work(w.db, now=_manila_utc(2026, 3, 3)) == 0


def test_date_reached_skips_unparseable_targets_and_an_existing_run(
    daily_world: _DailyWorld,
) -> None:
    """A malformed event target and an event that already wrote a run both finish quietly."""

    w = daily_world
    rule = _add_date_rule(w.db, w, name="Check expiry", offset=0, status_option="expired")
    rec = _add_product(w.db, w, expiry="2026-03-01", status="active")
    w.db.flush()

    for bad_target in ("not-a-date", 5, None):
        event = RecordTriggerEvent(
            org_id=w.org.id,
            module_id=w.products.id,
            record_id=rec.id,
            automation_id=rule.id,
            event_kind="date-reached",
            values={"date": "2026-03-01", "target": bad_target},
            depth=0,
            action_budget=100,
            state=TriggerEventState.PENDING,
            next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
        )
        w.db.add(event)
        w.db.flush()
        run_date_reached(w.db, event, event)
        w.db.flush()
        skipped = w.db.scalar(
            select(AutomationRun).where(AutomationRun.event_id == event.id)
        )
        assert skipped is not None
        assert skipped.state == "skipped"
        assert skipped.message == "The date changed before the rule ran"
        assert event.state == TriggerEventState.SUCCEEDED
        assert event.values == {}

    duplicate = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=rec.id,
        automation_id=rule.id,
        event_kind="date-reached",
        values={"date": "2026-03-01", "target": "2026-03-01"},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(duplicate)
    w.db.flush()
    w.db.add(
        AutomationRun(
            org_id=w.org.id,
            event_id=duplicate.id,
            automation_id=rule.id,
            record_id=rec.id,
            state="succeeded",
            summary=[],
        )
    )
    w.db.flush()
    run_date_reached(w.db, duplicate, duplicate)
    w.db.flush()
    runs_for_duplicate = w.db.scalars(
        select(AutomationRun).where(AutomationRun.event_id == duplicate.id)
    ).all()
    assert len(runs_for_duplicate) == 1
    assert duplicate.state == TriggerEventState.SUCCEEDED


def test_date_reached_finishes_for_a_deleted_module_and_skips_a_closed_field(
    daily_world: _DailyWorld,
) -> None:
    """A deleted source module ends the event; a closed date field skips it with a reason."""

    w = daily_world
    suffix = uuid7().hex[-8:]
    second = add_module(w.db, w.dept, f"Second {suffix}")
    second_date = Field(
        org_id=w.org.id,
        module_id=second.id,
        name="Expiry",
        type=FieldType.DATE,
        required=False,
        position=0,
        config={},
    )
    w.db.add(second_date)
    w.db.flush()
    second_rule = _add_date_rule(w.db, w, name="Second rule", offset=0, status_option="expired")
    second_rule.module_id = second.id
    second_rule.when_field_id = second_date.id
    second_rec = Record(
        org_id=w.org.id,
        module_id=second.id,
        data={str(second_date.id): "2026-03-01"},
    )
    w.db.add(second_rec)
    w.db.flush()

    closed_event = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=second.id,
        record_id=second_rec.id,
        automation_id=second_rule.id,
        event_kind="date-reached",
        values={"date": "2026-03-01", "target": "2026-03-01"},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(closed_event)
    w.db.flush()
    second_date.is_deleted = True
    second_date.deleted_at = datetime.now(UTC)
    w.db.flush()

    run_date_reached(w.db, closed_event, closed_event)
    w.db.flush()
    closed_run = w.db.scalar(
        select(AutomationRun).where(AutomationRun.event_id == closed_event.id)
    )
    assert closed_run is not None
    assert closed_run.state == "skipped"
    assert closed_event.state == TriggerEventState.SUCCEEDED

    loophole = _add_date_rule(w.db, w, name="Loophole", offset=0, status_option="expired")
    leak_rec = _add_product(w.db, w, expiry="2026-03-01")
    w.db.flush()
    leak_event = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=leak_rec.id,
        automation_id=loophole.id,
        event_kind="date-reached",
        values={"date": "2026-03-01", "target": "2026-03-01"},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(leak_event)
    w.db.flush()
    w.products.is_deleted = True
    w.products.deleted_at = datetime.now(UTC)
    w.db.flush()

    run_date_reached(w.db, leak_event, leak_event)
    w.db.flush()
    assert w.db.scalar(select(AutomationRun).where(AutomationRun.event_id == leak_event.id)) is None
    assert leak_event.state == TriggerEventState.SUCCEEDED


def test_daily_check_module_without_time_formulas_still_runs_date_rules(
    daily_world: _DailyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A module with a date rule but no time formula needs no calculated values."""

    w = daily_world
    suffix = uuid7().hex[-8:]
    plain = add_module(w.db, w.dept, f"Plain {suffix}")
    plain_date = Field(
        org_id=w.org.id,
        module_id=plain.id,
        name="Due",
        type=FieldType.DATE,
        required=False,
        position=0,
        config={},
    )
    w.db.add(plain_date)
    w.db.flush()
    plain_status = Field(
        org_id=w.org.id,
        module_id=plain.id,
        name="Status",
        type=FieldType.SELECT,
        required=False,
        position=1,
        config={"options": [{"id": "open", "label": "Open"}, {"id": "done", "label": "Done"}]},
    )
    w.db.add(plain_status)
    w.db.flush()
    plain_rule = _add_date_rule(w.db, w, name="Plain rule", offset=0, status_option="expired")
    plain_rule.module_id = plain.id
    plain_rule.when_field_id = plain_date.id
    plain_rule.actions = [
        {
            "kind": "set_field",
            "field_id": str(plain_status.id),
            "value": {"literal": "done"},
        }
    ]
    plain_rec = Record(
        org_id=w.org.id,
        module_id=plain.id,
        data={str(plain_date.id): "2026-03-01", str(plain_status.id): "open"},
    )
    w.db.add(plain_rec)
    w.db.commit()

    _run_daily_cycle(w.db, at=_manila_utc(2026, 3, 1), monkeypatch=monkeypatch)
    w.db.expire_all()
    run = w.db.scalar(
        select(AutomationRun).where(AutomationRun.automation_id == plain_rule.id)
    )
    assert run is not None
    assert run.state == "succeeded"
    assert w.db.scalars(
        select(CalculatedValue).where(CalculatedValue.record_id == plain_rec.id)
    ).all() == []


def test_daily_check_completes_on_a_missing_module_or_an_empty_chunk(
    daily_world: _DailyWorld,
) -> None:
    """A deleted module and a chunk with no live records both finish the check."""

    w = daily_world
    suffix = uuid7().hex[-8:]
    empty = add_module(w.db, w.dept, f"Empty {suffix}")
    w.db.flush()

    empty_event = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=empty.id,
        record_id=None,
        event_kind="daily-check",
        values={"today": "2026-03-01"},
        schedule_upper_record_id=uuid7(),
        schedule_key=f"manual-empty-{suffix}",
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(empty_event)
    w.db.flush()
    run_daily_check(w.db, empty_event, empty_event)
    w.db.flush()
    assert empty_event.state == TriggerEventState.SUCCEEDED

    deleted = add_module(w.db, w.dept, f"Deleted {suffix}")
    w.db.flush()
    deleted.is_deleted = True
    deleted.deleted_at = datetime.now(UTC)
    w.db.flush()
    deleted_event = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=deleted.id,
        record_id=None,
        event_kind="daily-check",
        values={"today": "2026-03-01"},
        schedule_upper_record_id=uuid7(),
        schedule_key=f"manual-deleted-{suffix}",
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(deleted_event)
    w.db.flush()
    run_daily_check(w.db, deleted_event, deleted_event)
    w.db.flush()
    assert deleted_event.state == TriggerEventState.SUCCEEDED


def test_daily_check_skips_a_closed_date_field_without_repair(
    daily_world: _DailyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A rule whose date field closed between enqueue and run queues nothing."""

    w = daily_world
    _add_date_rule(w.db, w, name="Closed field rule", offset=0, status_option="expired")
    _add_product(w.db, w, expiry="2026-03-01")
    w.db.commit()

    w.expiry.is_deleted = True
    w.expiry.deleted_at = datetime.now(UTC)
    w.db.commit()

    _run_daily_cycle(w.db, at=_manila_utc(2026, 3, 1), monkeypatch=monkeypatch)
    assert (
        w.db.scalars(
            select(RecordTriggerEvent).where(RecordTriggerEvent.event_kind == "date-reached")
        ).all()
        == []
    )
    assert w.db.scalars(select(AutomationRun)).all() == []


def test_daily_check_survives_an_existing_date_reached_key(
    daily_world: _DailyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A retried chunk whose date-reached keys exist queues no duplicate event."""

    w = daily_world
    _add_date_rule(w.db, w, name="Retry rule", offset=0, status_option="expired")
    _add_product(w.db, w, expiry="2026-03-01")
    w.db.commit()

    _run_daily_cycle(w.db, at=_manila_utc(2026, 3, 1), monkeypatch=monkeypatch)
    queued = list(
        w.db.scalars(
            select(RecordTriggerEvent).where(RecordTriggerEvent.event_kind == "date-reached")
        ).all()
    )
    assert len(queued) == 1

    for mark in w.db.scalars(select(AutomationDateMark)).all():
        w.db.delete(mark)
    w.db.flush()

    upper = w.db.scalar(
        select(Record.id).where(Record.module_id == w.products.id).order_by(Record.id.desc())
    )
    retry_event = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=None,
        event_kind="daily-check",
        values={"today": "2026-03-01"},
        schedule_upper_record_id=upper,
        schedule_key=f"manual-retry-{uuid7().hex}",
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(retry_event)
    w.db.flush()
    run_daily_check(w.db, retry_event, retry_event)
    w.db.flush()

    assert retry_event.state == TriggerEventState.SUCCEEDED
    assert (
        len(
            w.db.scalars(
                select(RecordTriggerEvent).where(
                    RecordTriggerEvent.event_kind == "date-reached"
                )
            ).all()
        )
        == len(queued)
    )
    assert w.db.scalars(select(AutomationDateMark)).all() != []


def test_enqueue_time_work_is_idempotent_for_a_day_and_accepts_a_naive_clock(
    daily_world: _DailyWorld,
) -> None:
    """A second refresh queues nothing, and a naive clock is read as UTC (spec 4.2)."""

    w = daily_world
    _add_date_rule(w.db, w, name="Daily rule", offset=0, status_option="expired")
    w.db.commit()

    at = datetime(2026, 3, 1, 0, 0)
    assert enqueue_time_work(w.db, now=at) == 1
    w.db.flush()
    assert enqueue_time_work(w.db, now=at) == 0
    events = list(
        w.db.scalars(
            select(RecordTriggerEvent).where(
                RecordTriggerEvent.event_kind == "daily-check",
                RecordTriggerEvent.module_id == w.products.id,
            )
        ).all()
    )
    assert len(events) == 1
    assert events[0].schedule_key is not None
    assert "2026-03-01" in events[0].schedule_key


def test_enqueue_event_with_a_losing_key_returns_false(
    daily_world: _DailyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A concurrent insert of the same schedule key loses to the unique index."""

    w = daily_world
    key = f"race-{uuid7().hex}"
    first = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=None,
        event_kind="daily-check",
        schedule_upper_record_id=None,
        schedule_key=key,
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(first)
    w.db.flush()

    second = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=None,
        event_kind="daily-check",
        schedule_upper_record_id=None,
        schedule_key=key,
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    monkeypatch.setattr(time_enqueue, "_key_is_queued", lambda *_args: False)
    assert time_enqueue._enqueue_event_with_key(w.db, second) is False
    assert (
        len(
            w.db.scalars(
                select(RecordTriggerEvent).where(RecordTriggerEvent.schedule_key == key)
            ).all()
        )
        == 1
    )


def test_resolve_org_id_falls_back_to_the_bound_transaction(daily_world: _DailyWorld) -> None:
    """Without a session scope, the bound transaction still names the organization."""

    w = daily_world
    original = w.db.info.pop(ORGANIZATION_SCOPE_KEY)
    try:
        assert time_enqueue._resolve_org_id(w.db) == w.org.id
    finally:
        w.db.info[ORGANIZATION_SCOPE_KEY] = original


def test_execute_time_claim_returns_false_for_a_missing_event_or_other_kind(
    daily_world: _DailyWorld, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A vanished claim and a non-time kind are refused, not reported as handled."""

    w = daily_world
    rule = _add_date_rule(w.db, w, name="Rule", offset=0, status_option="expired")
    rec = _add_product(w.db, w, expiry="2026-03-01")
    w.db.flush()

    event = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=rec.id,
        automation_id=rule.id,
        event_kind="date-reached",
        values={"date": "2026-03-01", "target": "2026-03-01"},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(event)
    w.db.commit()
    claim = claim_due_events(w.db, limit=1)[0]
    w.db.delete(w.db.get(RecordTriggerEvent, event.id))
    w.db.flush()
    assert execute_time_claim(w.db, claim) is False
    w.db.commit()

    monkeypatch.setattr(clock, "utc_now", lambda: datetime(2026, 3, 1, tzinfo=UTC))
    other = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=rec.id,
        event_kind="record-created",
        values={},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(other)
    w.db.commit()
    other_claim = claim_due_events(w.db, limit=1)[0]
    assert execute_time_claim(w.db, other_claim) is False


def test_execute_time_claim_finishes_an_event_when_the_edition_is_desk(
    daily_world: _DailyWorld,
) -> None:
    """Desk has no automation queue: the claimed time event ends without a run (AC-T16)."""

    w = daily_world
    for row in w.db.scalars(select(InstallationLicense)).all():
        w.db.delete(row)
    w.db.flush()
    install(w.db, license_text(Edition.DESK))
    w.db.commit()
    forget_cached_state()

    event = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=None,
        event_kind="daily-check",
        values={"today": "2026-03-01"},
        schedule_upper_record_id=None,
        schedule_key=f"desk-{uuid7().hex}",
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(event)
    w.db.commit()
    claim = claim_due_events(w.db, limit=1)[0]
    assert execute_time_claim(w.db, claim) is True
    w.db.commit()
    w.db.refresh(event)
    assert event.state == TriggerEventState.SUCCEEDED
    assert w.db.scalars(select(AutomationRun)).all() == []


def test_terminalize_time_event_ignores_kinds_rules_and_existing_runs(
    daily_world: _DailyWorld,
) -> None:
    """Terminal failure writes one run only for a live rule that never wrote one."""

    w = daily_world
    rule = _add_date_rule(w.db, w, name="Terminal rule", offset=0, status_option="expired")
    rec = _add_product(w.db, w, expiry="2026-03-01")
    w.db.flush()

    daily = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=None,
        event_kind="daily-check",
        values={},
        schedule_upper_record_id=None,
        schedule_key=f"term-daily-{uuid7().hex}",
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(daily)
    w.db.flush()
    terminalize_time_event(w.db, daily)

    ignored = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=rec.id,
        event_kind="field-changed",
        values={},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    terminalize_time_event(w.db, ignored)

    no_record = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=None,
        automation_id=rule.id,
        event_kind="date-reached",
        values={},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    terminalize_time_event(w.db, no_record)

    existing_event = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=rec.id,
        automation_id=rule.id,
        event_kind="date-reached",
        values={},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(existing_event)
    w.db.flush()
    w.db.add(
        AutomationRun(
            org_id=w.org.id,
            event_id=existing_event.id,
            automation_id=rule.id,
            record_id=rec.id,
            state="failed",
            summary=[],
        )
    )
    w.db.flush()
    terminalize_time_event(w.db, existing_event)

    schedule_rule = Automation(
        org_id=w.org.id,
        module_id=w.products.id,
        added_by_department_id=w.dept.id,
        name="Schedule rule",
        enabled=True,
        when_kind="schedule",
        schedule={"cadence": "daily", "time": "08:00"},
        match="all",
        conditions=[],
        actions=[
            {
                "kind": "set_field",
                "field_id": str(w.status.id),
                "value": {"literal": "expired"},
            }
        ],
        position=0,
    )
    w.db.add(schedule_rule)
    w.db.flush()
    mismatch = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=rec.id,
        automation_id=schedule_rule.id,
        event_kind="date-reached",
        values={},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    w.db.add(mismatch)
    w.db.flush()
    terminalize_time_event(w.db, mismatch)

    runs = list(w.db.scalars(select(AutomationRun)).all())
    assert len(runs) == 1
    assert runs[0].event_id == existing_event.id


def test_terminalize_automations_ignores_a_recordless_non_time_event(
    daily_world: _DailyWorld,
) -> None:
    """The engine terminalizer writes nothing for a non-time event without a record."""

    w = daily_world
    event = RecordTriggerEvent(
        org_id=w.org.id,
        module_id=w.products.id,
        record_id=None,
        event_kind="field-changed",
        values={},
        depth=0,
        action_budget=100,
        state=TriggerEventState.PENDING,
        next_attempt_at=datetime(2026, 3, 1, tzinfo=UTC),
    )
    terminalize_automations(w.db, event)
    assert w.db.scalars(select(AutomationRun)).all() == []
