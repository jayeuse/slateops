"""Unit tests for automation engine execution, loop guard, isolation, and outbox (no DB)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, cast
from unittest.mock import Mock
from uuid import UUID

import pytest
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.manage.audit.context import AUDIT_CONTEXT_KEY
from app.systems.sandbox.automations import apply as apply_mod
from app.systems.sandbox.automations import engine as engine_mod
from app.systems.sandbox.automations import plan as plan_mod
from app.systems.sandbox.automations.models import Automation, AutomationRun
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.schemas import GuardError, GuardRefused
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers import runner as runner_mod
from app.systems.sandbox.record_triggers.execution import ClaimedTriggerEvent
from app.systems.sandbox.record_triggers.models import (
    RecordTrigger,
    RecordTriggerEvent,
    TriggerEventState,
)
from app.systems.sandbox.record_triggers.outbox import enqueue_child_created_event
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.mutation_validation import (
    RecordValidationError,
    RecordValidationIssue,
)
from app.systems.sandbox.relationships.errors import RelationshipConflict

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f5001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f5002")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000f5003")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


class _NestedTx:
    def __init__(self, db: _FakeSession) -> None:
        self.db = db
        self.committed = False
        self.rolled_back = False
        self.snapshot_added = list(db.added)
        self.snapshot_data = dict(db.record.data)

    def commit(self) -> None:
        self.committed = True
        self.db.nested_commits += 1

    def rollback(self) -> None:
        self.rolled_back = True
        self.db.nested_rollbacks += 1
        self.db.added = list(self.snapshot_added)
        self.db.record.data = dict(self.snapshot_data)

    def __enter__(self) -> _NestedTx:
        return self

    def __exit__(self, exc_type: Any, *_args: Any) -> None:
        if exc_type is not None and not self.rolled_back:
            self.rollback()


class _FakeSession:
    def __init__(self, module: Module, record: Record) -> None:
        self.info: dict[str, Any] = {}
        self.module = module
        self.record = record
        self.added: list[Any] = []
        self.flushes = 0
        self.nested_commits = 0
        self.nested_rollbacks = 0
        self.guard_names: dict[UUID, str] = {}

    def get(self, model: Any, ident: Any, **_kw: Any) -> Any:
        if model is Module and ident == self.module.id:
            return self.module
        if model is Record and ident == self.record.id:
            return self.record
        return None

    def add(self, item: Any) -> None:
        if getattr(item, "id", None) is None:
            item.id = uuid7()
        self.added.append(item)

    def flush(self) -> None:
        self.flushes += 1

    def expire(self, _obj: Any) -> None:
        pass

    def begin_nested(self) -> _NestedTx:
        return _NestedTx(self)


def _as_session(fake: _FakeSession) -> Session:
    return cast(Session, fake)


def _field(field_id: UUID, name: str = "Status") -> Field:
    return Field(
        id=field_id,
        org_id=ORG_ID,
        module_id=MODULE_ID,
        name=name,
        type=FieldType.TEXT,
        required=False,
        position=0,
        is_deleted=False,
        config={},
        created_at=NOW,
        updated_at=NOW,
    )


def _rule(name: str, field_id: UUID, value: str, *, position: int = 0) -> Automation:
    return Automation(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        added_by_department_id=DEPT_ID,
        name=name,
        enabled=True,
        when_kind="record-created",
        when_field_id=None,
        when_condition=None,
        match="all",
        conditions=[],
        actions=[{"kind": "set_field", "field_id": str(field_id), "value": {"literal": value}}],
        repair=None,
        position=position,
        is_deleted=False,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )


def _event(
    *,
    depth: int = 0,
    budget: int = 100,
    kind: str = "record-created",
) -> RecordTriggerEvent:
    return RecordTriggerEvent(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        record_id=uuid7() if kind != "schedule" else None,
        event_kind=kind,
        changed_field_ids=[],
        values={},
        previous_values={},
        root_event_id=uuid7() if depth > 0 else None,
        depth=depth,
        action_budget=budget,
        state=TriggerEventState.RUNNING,
        attempt_count=1,
        next_attempt_at=NOW,
    )


def test_enqueue_child_created_event_enforces_depth_and_budget() -> None:
    db = Mock(spec=Session)
    parent = _event(depth=0, budget=10)
    record = Record(id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, data={"k": "v"})

    assert (
        enqueue_child_created_event(db, record=record, parent=_event(depth=10), action_budget=5)
        is None
    )
    assert enqueue_child_created_event(db, record=record, parent=parent, action_budget=0) is None

    child = enqueue_child_created_event(db, record=record, parent=parent, action_budget=9)
    assert child is not None
    assert child.event_kind == "record-created"
    assert child.depth == 1
    assert child.root_event_id == parent.id
    assert child.action_budget == 9
    assert child.changed_field_ids == ["k"]
    db.add.assert_called_once_with(child)


def test_desk_and_schedule_skip_rules_and_module_locking_sorts_targets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mod = Module(
        id=MODULE_ID, org_id=ORG_ID, department_id=DEPT_ID, module_name="Paylist", is_deleted=False
    )
    rec = Record(id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, data={})
    db = _FakeSession(mod, rec)
    event = _event()

    monkeypatch.setattr(engine_mod, "has_feature", lambda *_a: False)
    engine_mod.run_automations(_as_session(db), event, event, {}, record=rec)
    assert db.added == []

    monkeypatch.setattr(engine_mod, "has_feature", lambda *_a: True)
    sched = _event(kind="schedule")
    engine_mod.run_automations(_as_session(db), sched, sched, {}, record=None)
    assert db.added == []

    # lock_event_modules sorts event.module_id and AX-CR targets in one statement.
    smaller_id = UUID("018f0000-0000-7000-8000-000000000001")
    locked_calls: list[list[UUID]] = []
    monkeypatch.setattr(engine_mod, "_enabled_action_target_module_ids", lambda *_a: {smaller_id})
    monkeypatch.setattr(
        engine_mod,
        "_lock_modules_key_share",
        lambda _db, _ev_mod, ids: locked_calls.append(list(ids)),
    )
    engine_mod.lock_event_modules(_as_session(db), event)
    assert locked_calls == [[smaller_id, MODULE_ID]]


def test_run_automations_order_audit_context_and_guard_isolation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    f1, f2 = uuid7(), uuid7()
    fields = {f1: _field(f1, "A"), f2: _field(f2, "B")}
    mod = Module(
        id=MODULE_ID, org_id=ORG_ID, department_id=DEPT_ID, module_name="Paylist", is_deleted=False
    )
    rec = Record(id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, data={})
    event = _event(budget=5)
    event.record_id = rec.id
    db = _FakeSession(mod, rec)

    rule_a = _rule("First " + "X" * 110, f1, "bad", position=0)
    rule_b = _rule("Second", f2, "good", position=1)
    guard_id = uuid7()

    monkeypatch.setattr(engine_mod, "has_feature", lambda *_a: True)
    monkeypatch.setattr(engine_mod, "_load_enabled_rules", lambda *_a: [rule_a, rule_b])
    monkeypatch.setattr(engine_mod, "_existing_run_rule_ids", lambda *_a: set())
    monkeypatch.setattr(engine_mod, "evaluate_conditions", lambda *_a, **_kw: True)
    monkeypatch.setattr(engine_mod.settle_effects, "calculated_values", lambda *_a, **_kw: {})
    monkeypatch.setattr(engine_mod, "guard_refusal_message", lambda *_a: "Refused by guard Budget")
    monkeypatch.setattr(engine_mod, "notify_record_assignments", lambda *_a, **_kw: None)
    monkeypatch.setattr(engine_mod, "enqueue_child_field_event", lambda *_a, **_kw: None)

    contexts: list[Any] = []

    def fake_settle(_db: Any, changes: Any, **_kw: Any) -> None:
        contexts.append(db.info[AUDIT_CONTEXT_KEY])
        if changes[0].record.data.get(str(f1)) == "bad":
            raise GuardRefused([GuardError(guard_id, rec.id, "Over budget")])

    monkeypatch.setattr(engine_mod, "settle_records", fake_settle)

    engine_mod.run_automations(_as_session(db), event, event, fields, record=rec)

    # Rule A rolled back its write; Rule B still ran and succeeded.
    assert rec.data == {str(f2): "good"}
    assert event.action_budget == 4
    assert db.nested_rollbacks == 1
    assert db.nested_commits == 1

    runs = [item for item in db.added if isinstance(item, AutomationRun)]
    assert len(runs) == 2
    assert runs[0].automation_id == rule_a.id
    assert runs[0].state == "failed"
    assert runs[0].message == "Refused by guard Budget"
    assert runs[1].automation_id == rule_b.id
    assert runs[1].state == "succeeded"

    assert len(contexts) == 2
    assert contexts[0].performed_by is None
    assert contexts[0].actor_label == f"Automation: {rule_a.name}"[:100]
    assert len(contexts[0].actor_label) == 100
    assert contexts[0].request_method == "AUTOMATION"
    assert contexts[0].request_path == f"/internal/automations/{rule_a.id}"


def test_run_automations_loop_stop_skip_refusal_idempotency_and_retry_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    f1 = uuid7()
    fields = {f1: _field(f1, "A")}
    mod = Module(
        id=MODULE_ID, org_id=ORG_ID, department_id=DEPT_ID, module_name="Paylist", is_deleted=False
    )
    rec = Record(id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, data={})

    monkeypatch.setattr(engine_mod, "has_feature", lambda *_a: True)
    monkeypatch.setattr(engine_mod.settle_effects, "calculated_values", lambda *_a, **_kw: {})

    # 1. Depth 10 -> stopped_loop, writes nothing.
    r_depth = _rule("Depth", f1, "v")
    ev_depth = _event(depth=10, budget=10)
    ev_depth.record_id = rec.id
    db = _FakeSession(mod, rec)
    monkeypatch.setattr(engine_mod, "_load_enabled_rules", lambda *_a: [r_depth])
    monkeypatch.setattr(engine_mod, "_existing_run_rule_ids", lambda *_a: set())
    monkeypatch.setattr(engine_mod, "evaluate_conditions", lambda *_a, **_kw: True)
    engine_mod.run_automations(_as_session(db), ev_depth, ev_depth, fields, record=rec)
    run = next(item for item in db.added if isinstance(item, AutomationRun))
    assert run.state == "stopped_loop"
    assert run.message == "Stopped: loop (10 steps)"
    assert rec.data == {}

    # 2. Budget < len(actions) -> stopped_loop (action limit), writes nothing.
    r_budget = _rule("Budget", f1, "v")
    r_budget.actions = [
        {"kind": "set_field", "field_id": str(f1), "value": {"literal": "a"}},
        {"kind": "set_field", "field_id": str(f1), "value": {"literal": "b"}},
    ]
    ev_budget = _event(depth=1, budget=1)
    ev_budget.record_id = rec.id
    db = _FakeSession(mod, rec)
    monkeypatch.setattr(engine_mod, "_load_enabled_rules", lambda *_a: [r_budget])
    engine_mod.run_automations(_as_session(db), ev_budget, ev_budget, fields, record=rec)
    run_b = next(item for item in db.added if isinstance(item, AutomationRun))
    assert run_b.state == "stopped_loop"
    assert run_b.message == "Stopped: loop (action limit)"

    # 3. Unmet conditions -> skipped, and idempotent when already run.
    r_skip = _rule("Skip", f1, "v")
    r_done = _rule("Done", f1, "v")
    db = _FakeSession(mod, rec)
    monkeypatch.setattr(engine_mod, "_load_enabled_rules", lambda *_a: [r_skip, r_done])
    monkeypatch.setattr(engine_mod, "_existing_run_rule_ids", lambda *_a: {r_done.id})
    monkeypatch.setattr(engine_mod, "evaluate_conditions", lambda *_a, **_kw: False)
    ev_ok = _event(depth=0, budget=10)
    ev_ok.record_id = rec.id
    engine_mod.run_automations(_as_session(db), ev_ok, ev_ok, fields, record=rec)
    runs = [item for item in db.added if isinstance(item, AutomationRun)]
    assert len(runs) == 1
    assert runs[0].automation_id == r_skip.id
    assert runs[0].state == "skipped"
    assert runs[0].message == "Conditions not met"

    # 4. Plan refusal -> refused; RecordValidationError -> failed; OperationalError -> retry.
    r_ref = _rule("Refuse", f1, "v")
    r_val = _rule("Val", f1, "v")
    r_op = _rule("Op", f1, "v")
    db = _FakeSession(mod, rec)
    monkeypatch.setattr(engine_mod, "_load_enabled_rules", lambda *_a: [r_ref, r_val])
    monkeypatch.setattr(engine_mod, "_existing_run_rule_ids", lambda *_a: set())
    monkeypatch.setattr(engine_mod, "evaluate_conditions", lambda *_a, **_kw: True)
    plans = iter(
        [
            plan_mod.ActionPlan(
                actions=(),
                refusal=plan_mod.PlanRefusal(0, "outside_department", "Outside the department"),
            ),
            plan_mod.ActionPlan(actions=()),
        ]
    )
    monkeypatch.setattr(engine_mod, "plan_actions", lambda *_a, **_kw: next(plans))
    val_err = RecordValidationError(
        [RecordValidationIssue("required_field", f1, "Field is required")], False
    )
    monkeypatch.setattr(engine_mod, "apply_plan", Mock(side_effect=val_err))
    engine_mod.run_automations(_as_session(db), ev_ok, ev_ok, fields, record=rec)
    runs = [item for item in db.added if isinstance(item, AutomationRun)]
    assert [(r.state, r.message) for r in runs] == [
        ("refused", "Outside the department"),
        ("failed", "Field is required"),
    ]

    # OperationalError propagates so the worker retries the claim.
    db_op = _FakeSession(mod, rec)
    monkeypatch.setattr(engine_mod, "_load_enabled_rules", lambda *_a: [r_op])
    monkeypatch.setattr(
        engine_mod,
        "plan_actions",
        Mock(side_effect=OperationalError("lock timeout", {}, Exception("lock"))),
    )
    with pytest.raises(OperationalError, match="lock timeout"):
        engine_mod.run_automations(_as_session(db_op), ev_ok, ev_ok, fields, record=rec)


def test_terminalize_automations_writes_failed_for_matched_only(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    f1 = uuid7()
    r_match = _rule("Matched", f1, "v")
    r_other = _rule("NoMatch", f1, "v")
    r_already = _rule("Already", f1, "v")
    event = _event(depth=0, budget=10)
    mod = Module(
        id=MODULE_ID, org_id=ORG_ID, department_id=DEPT_ID, module_name="Paylist", is_deleted=False
    )
    assert event.record_id is not None
    db = _FakeSession(mod, Record(id=event.record_id, org_id=ORG_ID, module_id=MODULE_ID, data={}))

    monkeypatch.setattr(engine_mod, "has_feature", lambda *_a: True)
    monkeypatch.setattr(
        engine_mod, "_load_enabled_rules", lambda *_a, **_kw: [r_match, r_other, r_already]
    )
    monkeypatch.setattr(engine_mod, "_existing_run_rule_ids", lambda *_a: {r_already.id})
    monkeypatch.setattr(engine_mod, "_load_module_fields_map", lambda *_a: {f1: _field(f1)})
    monkeypatch.setattr(engine_mod, "when_matches", lambda _ev, rule, _f: rule.id != r_other.id)

    engine_mod.terminalize_automations(_as_session(db), event)
    runs = [item for item in db.added if isinstance(item, AutomationRun)]
    assert len(runs) == 1
    assert runs[0].automation_id == r_match.id
    assert runs[0].state == "failed"
    assert runs[0].message == "Stopped after 5 failed attempts"


def test_engine_sql_loaders_child_created_settle_and_trigger_savepoint(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    target_mod_id = uuid7()
    f1 = uuid7()
    field = _field(f1, "A")
    rule = _rule("Create", f1, "v")
    rule.actions = [
        {
            "kind": "create_record",
            "module_id": str(target_mod_id),
            "link_field_id": str(uuid7()),
            "values": [],
        }
    ]

    # Exercise SQL query helper functions against Mock(spec=Session).
    mock_db = Mock(spec=Session)
    mock_db.scalars.return_value.all.side_effect = [
        [rule.actions],
        [rule],
        [rule.id],
        [field],
    ]
    assert engine_mod._enabled_action_target_module_ids(mock_db, ORG_ID, MODULE_ID) == {
        target_mod_id
    }
    assert engine_mod._load_enabled_rules(mock_db, ORG_ID, MODULE_ID) == [rule]
    assert engine_mod._existing_run_rule_ids(mock_db, uuid7()) == {rule.id}
    assert engine_mod._load_module_fields_map(mock_db, MODULE_ID) == {f1: field}

    # Exercise plan.failure, apply with created_records, and RelationshipConflict.
    mod = Module(
        id=MODULE_ID, org_id=ORG_ID, department_id=DEPT_ID, module_name="Paylist", is_deleted=False
    )
    rec = Record(id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, data={})
    created = Record(id=uuid7(), org_id=ORG_ID, module_id=target_mod_id, data={})
    event = _event(depth=0, budget=10)
    event.record_id = rec.id
    db = _FakeSession(mod, rec)

    monkeypatch.setattr(engine_mod, "has_feature", lambda *_a: True)
    monkeypatch.setattr(engine_mod, "_load_enabled_rules", lambda *_a: [rule, rule, rule])
    monkeypatch.setattr(engine_mod, "_existing_run_rule_ids", lambda *_a: set())
    monkeypatch.setattr(engine_mod, "evaluate_conditions", lambda *_a, **_kw: True)
    monkeypatch.setattr(engine_mod.settle_effects, "calculated_values", lambda *_a, **_kw: {})
    monkeypatch.setattr(
        engine_mod,
        "enqueue_child_created_event",
        lambda *_a, **_kw: _event(depth=1, budget=9),
    )
    monkeypatch.setattr(engine_mod, "settle_records", lambda *_a, **_kw: None)

    plans = iter(
        [
            plan_mod.ActionPlan(
                actions=(), failure=plan_mod.PlanFailure(0, "Required field missing")
            ),
            plan_mod.ActionPlan(actions=()),
            plan_mod.ActionPlan(actions=()),
        ]
    )
    monkeypatch.setattr(engine_mod, "plan_actions", lambda *_a, **_kw: next(plans))
    applies = iter(
        [
            apply_mod.AppliedPlan(
                summary=[
                    {"index": 0, "kind": "create_record", "outcome": "applied", "detail": {}}
                ],
                applied_count=1,
                created_records=[(created, (field,))],
            ),
            RelationshipConflict("Paylist already has a linked Disbursement"),
        ]
    )

    def fake_apply(*_a: Any, **_kw: Any) -> apply_mod.AppliedPlan:
        nxt = next(applies)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt

    monkeypatch.setattr(engine_mod, "apply_plan", fake_apply)
    engine_mod.run_automations(_as_session(db), event, event, {f1: field}, record=rec)
    runs = [item for item in db.added if isinstance(item, AutomationRun)]
    assert [(r.state, r.message) for r in runs] == [
        ("failed", "Required field missing"),
        ("succeeded", None),
        ("failed", "Paylist already has a linked Disbursement"),
    ]
    assert event.action_budget == 9

    # Exercise runner._run_trigger_phase GuardRefused rollback & failed/skipped run creation.
    t_match = RecordTrigger(
        id=uuid7(),
        org_id=ORG_ID,
        publication_id=uuid7(),
        published_version_id=uuid7(),
        publisher_id=uuid7(),
        module_id=MODULE_ID,
        name="Matched trigger",
        event_kind="record-created",
        workspace_timezone="UTC",
    )
    t_skip = RecordTrigger(
        id=uuid7(),
        org_id=ORG_ID,
        publication_id=uuid7(),
        published_version_id=uuid7(),
        publisher_id=uuid7(),
        module_id=MODULE_ID,
        name="Skipped trigger",
        event_kind="record-created",
        workspace_timezone="UTC",
    )
    t_db = Mock(spec=Session)
    t_db.info = {}
    t_db.begin_nested.return_value = Mock()
    t_rec = Record(id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, data={})
    t_ev = _event(depth=0, budget=10)
    t_ev.schedule_matched_count = 0
    t_ev.schedule_action_count = 0
    finished: list[tuple[UUID, str, dict[str, Any]]] = []
    monkeypatch.setattr(runner_mod, "_trigger_matches", lambda _ev, d, _f: d.id == t_match.id)
    monkeypatch.setattr(
        runner_mod,
        "_apply_definition",
        lambda _db, _ev, root, _d, _recs, changed, _f: (
            changed.setdefault(t_rec.id, (t_rec, {})),
            setattr(root, "action_budget", root.action_budget - 1),
            (1, 1),
        )[-1],
    )
    monkeypatch.setattr(runner_mod, "notify_record_assignments", lambda *_a, **_kw: None)
    monkeypatch.setattr(runner_mod, "enqueue_child_field_event", lambda *_a, **_kw: None)
    monkeypatch.setattr(
        runner_mod,
        "settle_records",
        Mock(side_effect=GuardRefused([GuardError(uuid7(), t_rec.id, "Blocked")])),
    )
    monkeypatch.setattr(runner_mod, "guard_refusal_message", lambda *_a: "Refused by guard Limit")
    monkeypatch.setattr(
        runner_mod,
        "_finish_run",
        lambda _db, _ev, d, state, details: finished.append((d.id, state, details)),
    )

    refused = runner_mod._run_trigger_phase(
        t_db,
        t_ev,
        t_ev,
        [t_match, t_skip],
        [t_rec],
        {f1: field},
        has_more=False,
    )
    assert refused is True
    assert t_ev.action_budget == 10
    assert finished[-2:] == [
        (t_match.id, "failed", {"reason": "guard_refused", "message": "Refused by guard Limit"}),
        (t_skip.id, "skipped", {}),
    ]
    assert ClaimedTriggerEvent is not None

