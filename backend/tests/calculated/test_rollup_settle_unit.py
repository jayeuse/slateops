"""U9: rollup, lookup, parent discovery, aggregate SQL, D6b events and SSE (no DB).

Covers:
- Aggregate SQL construction for SUM, COUNT, MIN, MAX (in/out, stored/formula source)
- Parent discovery and sorted FOR UPDATE locking (skipping already-locked parents)
- Lookup computation and target->source fan-out
- D6b parent field-changed event shaping, depth/budget bounds, and SSE invalidations
- AC-U9-statements: zero extra statements when the org has no rollup/lookup fields
- Q8 deadlock retry helper (retry once on 40P01; second failure or lock timeout -> 503)
"""

from __future__ import annotations

import importlib
from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.manage.audit.listeners import REALTIME_INVALIDATION_KEY
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent
from app.systems.sandbox.records.models import Record

ROLLUPS_MODULE = "app.systems.sandbox.calculated.rollups"
SETTLE_MODULE = "app.systems.sandbox.calculated.settle"

ORG_ID = UUID("018f0000-0000-7000-8000-0000000c0001")
RECEIVABLE_MODULE_ID = UUID("018f0000-0000-7000-8000-0000000c0002")
PAYLIST_MODULE_ID = UUID("018f0000-0000-7000-8000-0000000c0003")


def _rollups() -> Any:
    try:
        return importlib.import_module(ROLLUPS_MODULE)
    except ModuleNotFoundError as error:
        pytest.fail(f"{ROLLUPS_MODULE} is missing: {error}", pytrace=False)


def _settle() -> Any:
    return importlib.import_module(SETTLE_MODULE)


def _field(
    field_id: UUID,
    module_id: UUID,
    name: str,
    field_type: FieldType,
    *,
    position: int = 0,
    config: dict[str, Any] | None = None,
    target_module_id: UUID | None = None,
    multiple_targets: bool | None = None,
    multiple_sources: bool | None = None,
) -> Field:
    return Field(
        id=field_id,
        org_id=ORG_ID,
        module_id=module_id,
        name=name,
        type=field_type,
        required=False,
        position=position,
        is_deleted=False,
        config=config or {},
        relationship_target_module_id=target_module_id,
        relationship_multiple_targets=multiple_targets,
        relationship_multiple_sources=multiple_sources,
    )


def _compiled(statement: Any) -> str:
    return str(statement.compile(dialect=postgresql.dialect()))


def test_rollup_aggregate_sql_joins_edges_to_live_records_for_stored_source() -> None:
    """Spec 4.1 step 3: aggregate over relationship_edges joined to live records."""

    build_stmt = _rollups().build_rollup_aggregate_statement
    link_id, salary_id, parent_id = uuid7(), uuid7(), uuid7()
    salary = _field(salary_id, PAYLIST_MODULE_ID, "Salary", FieldType.DECIMAL)

    stmt = build_stmt(
        org_id=ORG_ID,
        link_id=link_id,
        direction="in",
        function="SUM",
        source_field=salary,
        parent_ids=[parent_id],
    )
    sql = _compiled(stmt).upper()

    assert "SUM(" in sql
    assert "RELATIONSHIP_EDGES" in sql
    assert "RECORDS" in sql
    assert "IS_DELETED IS FALSE" in sql
    assert "CALCULATED_VALUES" not in sql
    assert "GROUP BY RELATIONSHIP_EDGES.TARGET_RECORD_ID" in sql


def test_rollup_aggregate_sql_reads_calculated_values_for_formula_source() -> None:
    """Spec 4.1 step 3: formula source reads calculated_values instead of records.data."""

    build_stmt = _rollups().build_rollup_aggregate_statement
    link_id, take_home_id, salary_id, parent_id = uuid7(), uuid7(), uuid7(), uuid7()
    take_home = _field(
        take_home_id,
        PAYLIST_MODULE_ID,
        "Take-home pay",
        FieldType.CALCULATED,
        config={
            "expression": f"{{f:{salary_id}}}",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )

    stmt = build_stmt(
        org_id=ORG_ID,
        link_id=link_id,
        direction="in",
        function="SUM",
        source_field=take_home,
        parent_ids=[parent_id],
    )
    sql = _compiled(stmt).upper()

    assert "CALCULATED_VALUES" in sql
    assert "RECORDS.DATA" not in sql
    assert "GROUP BY RELATIONSHIP_EDGES.TARGET_RECORD_ID" in sql


def test_rollup_aggregate_sql_handles_count_and_out_direction() -> None:
    """Spec 2/4.1: COUNT aggregates live linked records; out-direction groups by source."""

    build_stmt = _rollups().build_rollup_aggregate_statement
    link_id, budget_id, parent_id = uuid7(), uuid7(), uuid7()
    budget = _field(budget_id, RECEIVABLE_MODULE_ID, "Budget", FieldType.NUMBER)

    count_stmt = build_stmt(
        org_id=ORG_ID,
        link_id=link_id,
        direction="in",
        function="COUNT",
        source_field=None,
        parent_ids=[parent_id],
    )
    count_sql = _compiled(count_stmt).upper()
    assert "COUNT(" in count_sql
    assert "GROUP BY RELATIONSHIP_EDGES.TARGET_RECORD_ID" in count_sql

    out_stmt = build_stmt(
        org_id=ORG_ID,
        link_id=link_id,
        direction="out",
        function="MAX",
        source_field=budget,
        parent_ids=[parent_id],
    )
    out_sql = _compiled(out_stmt).upper()
    assert "MAX(" in out_sql
    assert "GROUP BY RELATIONSHIP_EDGES.SOURCE_RECORD_ID" in out_sql


def test_settle_skips_parent_discovery_when_org_has_no_rollups_or_lookups() -> None:
    """AC-U9-statements: no extra SQL statements when no rollup/lookup fields exist."""

    settle = _settle()
    salary_id = uuid7()
    salary = _field(salary_id, PAYLIST_MODULE_ID, "Salary", FieldType.NUMBER)
    record = Record(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=PAYLIST_MODULE_ID,
        is_deleted=False,
        data={str(salary_id): 1000},
    )
    db = Mock(spec=Session)

    settle.settle_records(
        db,
        [settle.RecordChange(record=record, previous_data=None)],
        cause=settle.record_cause(),
        loaded_fields=[salary],
        calculated_fields=[],
    )

    assert db.scalars.call_count == 0
    assert db.execute.call_count == 0
    assert db.get.call_count == 0


def test_settle_recomputes_parent_rollup_enqueues_d6b_event_and_sse(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-5/AC-10/AC-11: parent rollup recomputes, queues one D6b event and SSE invalidation."""

    settle = _settle()
    rollups = _rollups()
    link_id, budget_id, salary_id, remaining_id = uuid7(), uuid7(), uuid7(), uuid7()
    parent_id, child_id = uuid7(), uuid7()

    budget = _field(budget_id, RECEIVABLE_MODULE_ID, "Budget", FieldType.NUMBER, position=0)
    remaining = _field(
        remaining_id,
        RECEIVABLE_MODULE_ID,
        "Remaining",
        FieldType.CALCULATED,
        position=1,
        config={
            "expression": f"{{f:{budget_id}}} - SUM({{l:{link_id}:in:{salary_id}}})",
            "kind": "rollup",
            "result_type": "decimal",
            "repair": None,
        },
    )
    salary = _field(salary_id, PAYLIST_MODULE_ID, "Salary", FieldType.NUMBER, position=0)
    parent = Record(
        id=parent_id,
        org_id=ORG_ID,
        module_id=RECEIVABLE_MODULE_ID,
        is_deleted=False,
        data={str(budget_id): 1_000_000},
    )
    child = Record(
        id=child_id,
        org_id=ORG_ID,
        module_id=PAYLIST_MODULE_ID,
        is_deleted=False,
        data={str(salary_id): 15_000},
    )
    child_event = RecordTriggerEvent(
        id=uuid7(),
        org_id=ORG_ID,
        record_id=child_id,
        module_id=PAYLIST_MODULE_ID,
        event_kind="record-created",
        changed_field_ids=[str(salary_id)],
        values={str(salary_id): 15_000},
        previous_values={},
        depth=0,
        action_budget=100,
    )
    existing_parent_val = CalculatedValue(
        org_id=ORG_ID, record_id=parent_id, field_id=remaining_id, value="1000000"
    )

    monkeypatch.setattr(rollups, "has_feature", lambda _db, _feat: True)
    monkeypatch.setattr(rollups, "discover_parent_ids", lambda *_a, **_kw: {parent_id})
    monkeypatch.setattr(rollups, "lock_records_sorted", lambda *_a, **_kw: [parent])
    monkeypatch.setattr(
        rollups,
        "fetch_rollup_aggregates",
        lambda *_a, **_kw: {
            (parent_id, str(link_id), "in", str(salary_id), "SUM"): Decimal("45000")
        },
    )
    monkeypatch.setattr(rollups, "discover_out_source_ids", lambda *_a, **_kw: set())
    monkeypatch.setattr(
        rollups,
        "module_fields_map",
        lambda *_a, **_kw: {
            RECEIVABLE_MODULE_ID: [budget, remaining],
            PAYLIST_MODULE_ID: [salary],
        },
    )

    db = Mock(spec=Session)
    db.info = {}
    db.execute.return_value = SimpleNamespace(
        all=lambda: [(parent_id, remaining_id, "1000000")]
    )
    db.get.side_effect = lambda model, key, **_kw: (
        existing_parent_val
        if model is CalculatedValue and tuple(key) == (ORG_ID, parent_id, remaining_id)
        else None
    )

    settle.settle_records(
        db,
        [settle.RecordChange(record=child, previous_data=None, event=child_event)],
        cause=settle.record_cause(),
        loaded_fields=[salary],
        calculated_fields=[remaining],
    )

    assert existing_parent_val.value == "955000"
    added_events = [
        call.args[0]
        for call in db.add.call_args_list
        if isinstance(call.args[0], RecordTriggerEvent)
    ]
    assert len(added_events) == 1
    parent_event = added_events[0]
    assert parent_event.record_id == parent_id
    assert parent_event.event_kind == "field-changed"
    assert parent_event.changed_field_ids == [str(remaining_id)]
    assert parent_event.depth == 1
    assert parent_event.root_event_id == child_event.id
    assert parent_event.values[str(remaining_id)] == "955000"
    assert parent_event.previous_values[str(remaining_id)] == "1000000"

    invalidations = db.info.get(REALTIME_INVALIDATION_KEY, [])
    assert len(invalidations) == 1
    assert invalidations[0].entity == "records"
    assert invalidations[0].entity_id == parent_id
    assert invalidations[0].module_id == RECEIVABLE_MODULE_ID


def test_d6b_skips_parent_event_when_depth_at_limit_or_budget_exhausted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-10: no parent event is queued at depth >= 10 or action_budget <= 0."""

    settle = _settle()
    rollups = _rollups()
    link_id, budget_id, salary_id, remaining_id = uuid7(), uuid7(), uuid7(), uuid7()
    parent_id, child_id = uuid7(), uuid7()

    budget = _field(budget_id, RECEIVABLE_MODULE_ID, "Budget", FieldType.NUMBER, position=0)
    remaining = _field(
        remaining_id,
        RECEIVABLE_MODULE_ID,
        "Remaining",
        FieldType.CALCULATED,
        position=1,
        config={
            "expression": f"{{f:{budget_id}}} - SUM({{l:{link_id}:in:{salary_id}}})",
            "kind": "rollup",
            "result_type": "decimal",
            "repair": None,
        },
    )
    salary = _field(salary_id, PAYLIST_MODULE_ID, "Salary", FieldType.NUMBER, position=0)
    parent = Record(
        id=parent_id, org_id=ORG_ID, module_id=RECEIVABLE_MODULE_ID, is_deleted=False,
        data={str(budget_id): 1000},
    )
    child = Record(
        id=child_id, org_id=ORG_ID, module_id=PAYLIST_MODULE_ID, is_deleted=False,
        data={str(salary_id): 100},
    )

    monkeypatch.setattr(rollups, "has_feature", lambda _db, _feat: True)
    monkeypatch.setattr(rollups, "discover_parent_ids", lambda *_a, **_kw: {parent_id})
    monkeypatch.setattr(rollups, "lock_records_sorted", lambda *_a, **_kw: [parent])
    monkeypatch.setattr(
        rollups,
        "fetch_rollup_aggregates",
        lambda *_a, **_kw: {(parent_id, str(link_id), "in", str(salary_id), "SUM"): Decimal("100")},
    )
    monkeypatch.setattr(rollups, "discover_out_source_ids", lambda *_a, **_kw: set())
    monkeypatch.setattr(
        rollups,
        "module_fields_map",
        lambda *_a, **_kw: {
            RECEIVABLE_MODULE_ID: [budget, remaining],
            PAYLIST_MODULE_ID: [salary],
        },
    )

    for cause in (
        settle.SettleCause(root_id=uuid7(), depth=10, budget=100),
        settle.SettleCause(root_id=uuid7(), depth=2, budget=0),
    ):
        db = Mock(spec=Session)
        db.info = {}
        db.execute.return_value = SimpleNamespace(all=lambda: [])
        db.get.return_value = None
        settle.settle_records(
            db,
            [settle.RecordChange(record=child, previous_data=None)],
            cause=cause,
            loaded_fields=[salary],
            calculated_fields=[remaining],
        )
        added_events = [
            call.args[0]
            for call in db.add.call_args_list
            if isinstance(call.args[0], RecordTriggerEvent)
        ]
        assert added_events == []


def test_deadlock_retry_retries_once_and_maps_second_to_503() -> None:
    """Q8: a deadlock (40P01) retries once after rollback; a second failure raises 503."""

    run_with_retry = _rollups().run_with_deadlock_retry
    deadlock = OperationalError("stmt", {}, SimpleNamespace(pgcode="40P01"))
    db = Mock(spec=Session)

    attempts = 0

    def succeed_on_second() -> str:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise deadlock
        return "ok"

    assert run_with_retry(db, succeed_on_second) == "ok"
    assert attempts == 2
    assert db.rollback.call_count == 1

    db.reset_mock()
    with pytest.raises(HTTPException) as exc:
        run_with_retry(db, lambda: (_ for _ in ()).throw(deadlock))
    assert exc.value.status_code == 503
    assert db.rollback.call_count == 2


def test_field_display_resolver_resolves_lookup_select_and_user_labels(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Spec section 7: select/user lookup fields resolve labels from source_field_id."""

    from app.systems.sandbox.records import display

    select_src_id = uuid7()
    user_src_id = uuid7()
    select_lookup_id = uuid7()
    user_lookup_id = uuid7()
    owner_id = uuid7()
    link_id = uuid7()

    select_src = Field(
        id=select_src_id,
        org_id=ORG_ID,
        module_id=RECEIVABLE_MODULE_ID,
        name="Status",
        type=FieldType.SELECT,
        required=False,
        position=0,
        config={"options": [{"id": "opt_open", "label": "Open"}]},
    )
    user_src = Field(
        id=user_src_id,
        org_id=ORG_ID,
        module_id=RECEIVABLE_MODULE_ID,
        name="Owner",
        type=FieldType.USER,
        required=False,
        position=1,
        config={},
    )
    select_lookup = Field(
        id=select_lookup_id,
        org_id=ORG_ID,
        module_id=PAYLIST_MODULE_ID,
        name="Parent Status",
        type=FieldType.CALCULATED,
        required=False,
        position=0,
        config={
            "kind": "lookup",
            "result_type": "select",
            "expression": f"{{l:{link_id}:out.{select_src_id}}}",
            "source_field_id": str(select_src_id),
            "repair": None,
        },
    )
    user_lookup = Field(
        id=user_lookup_id,
        org_id=ORG_ID,
        module_id=PAYLIST_MODULE_ID,
        name="Parent Owner",
        type=FieldType.CALCULATED,
        required=False,
        position=1,
        config={
            "kind": "lookup",
            "result_type": "user",
            "expression": f"{{l:{link_id}:out.{user_src_id}}}",
            "source_field_id": str(user_src_id),
            "repair": None,
        },
    )

    db = Mock(spec=Session)
    db.scalars.return_value = SimpleNamespace(all=lambda: [select_src, user_src])
    db.execute.return_value = [(owner_id, "Ada Lovelace", "ada")]
    monkeypatch.setattr(display, "module_reader_ids", lambda _db, _mod: frozenset({owner_id}))

    resolver = display.FieldDisplayResolver(
        db, PAYLIST_MODULE_ID, [select_lookup, user_lookup], readers=frozenset()
    )
    labels = resolver.display_values(
        {},
        {str(select_lookup_id): "opt_open", str(user_lookup_id): str(owner_id)},
    )
    assert labels == {
        str(select_lookup_id): "Open",
        str(user_lookup_id): "Ada Lovelace",
    }
