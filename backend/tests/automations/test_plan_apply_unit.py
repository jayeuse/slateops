"""Unit tests for automation conditions, read-only planning, and action application (no DB)."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.sandbox.automations import apply as apply_mod
from app.systems.sandbox.automations import conditions as cond_mod
from app.systems.sandbox.automations import plan as plan_mod
from app.systems.sandbox.automations import plan_outside as outside_mod
from app.systems.sandbox.automations import plan_values
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.evaluate import _compare_condition, guard_refusal_message
from app.systems.sandbox.guards.schemas import GuardError, GuardRefused
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.mutation_validation import (
    RecordValidationError,
    RecordValidationIssue,
)
from app.systems.sandbox.relationships import edges as edges_mod
from app.systems.sandbox.relationships.errors import (
    RelationshipConflict,
    RelationshipInvalid,
    RelationshipUnavailable,
)
from app.systems.sandbox.relationships.models import RelationshipEdge

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f4001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f4002")
OTHER_DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f4003")
PAYLIST_ID = UUID("018f0000-0000-7000-8000-0000000f4004")
DISB_ID = UUID("018f0000-0000-7000-8000-0000000f4005")
RECEIVABLE_ID = UUID("018f0000-0000-7000-8000-0000000f4006")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _module(module_id: UUID, name: str, department_id: UUID = DEPT_ID) -> Module:
    return Module(
        id=module_id,
        org_id=ORG_ID,
        department_id=department_id,
        module_name=name,
        is_deleted=False,
        deleted_at=None,
    )


def _field(
    field_id: UUID,
    module_id: UUID,
    name: str,
    field_type: FieldType,
    *,
    required: bool = False,
    config: dict[str, Any] | None = None,
    deleted: bool = False,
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
        required=required,
        position=0,
        is_deleted=deleted,
        config=config or {},
        relationship_target_module_id=target_module_id,
        relationship_multiple_targets=multiple_targets,
        relationship_multiple_sources=multiple_sources,
        created_at=NOW,
        updated_at=NOW,
    )


def _rule(
    actions: list[dict[str, Any]],
    *,
    conditions: list[dict[str, Any]] | None = None,
    match: str = "all",
) -> Automation:
    return Automation(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=PAYLIST_ID,
        added_by_department_id=DEPT_ID,
        name="Payroll Rule",
        enabled=True,
        when_kind="record-created",
        when_field_id=None,
        when_condition=None,
        match=match,
        conditions=conditions or [],
        actions=actions,
        repair=None,
        position=0,
        is_deleted=False,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )


def test_conditions_evaluate_empty_and_co2_link_paths(monkeypatch: pytest.MonkeyPatch) -> None:
    link_id = uuid7()
    salary_id = uuid7()
    recv_status_id = uuid7()
    recv_rem_id = uuid7()
    source_id = uuid7()
    target_id = uuid7()

    own_fields = {
        salary_id: _field(salary_id, PAYLIST_ID, "Salary", FieldType.NUMBER),
        link_id: _field(
            link_id,
            PAYLIST_ID,
            "Receivable",
            FieldType.RELATIONSHIP,
            target_module_id=RECEIVABLE_ID,
            multiple_targets=False,
            multiple_sources=True,
        ),
    }
    target_fields = [
        _field(
            recv_status_id,
            RECEIVABLE_ID,
            "Status",
            FieldType.SELECT,
            config={"options": [{"id": "open", "label": "Open"}]},
        ),
        _field(
            recv_rem_id,
            RECEIVABLE_ID,
            "Remaining",
            FieldType.CALCULATED,
            config={"kind": "rollup", "result_type": "decimal"},
        ),
    ]
    source = Record(id=source_id, org_id=ORG_ID, module_id=PAYLIST_ID, data={str(salary_id): 500})
    target = Record(
        id=target_id, org_id=ORG_ID, module_id=RECEIVABLE_ID, data={str(recv_status_id): "open"}
    )
    edge = RelationshipEdge(
        id=uuid7(),
        org_id=ORG_ID,
        field_id=link_id,
        source_record_id=source_id,
        target_record_id=target_id,
        is_deleted=False,
    )

    db = Mock(spec=Session)
    # Empty conditions always match for both all and any.
    assert cond_mod.evaluate_conditions(db, _rule([], match="any"), source, own_fields) is True
    assert cond_mod.evaluate_conditions(db, _rule([], match="all"), source, own_fields) is True

    monkeypatch.setattr(cond_mod, "_load_outgoing_edges", lambda *_a, **_kw: {link_id: edge})
    monkeypatch.setattr(cond_mod, "_load_target_records", lambda *_a, **_kw: {target_id: target})
    # Department reach has its own unit tests (test_rule_reach_unit.py).
    monkeypatch.setattr(cond_mod, "keep_same_department", lambda _db, _source, found: found)
    monkeypatch.setattr(
        cond_mod,
        "_load_fields_by_id",
        lambda *_a, **_kw: {f.id: f for f in target_fields},
    )
    monkeypatch.setattr(
        cond_mod.settle_effects,
        "calculated_values",
        lambda *_a, **_kw: {target_id: {str(recv_rem_id): "250"}},
    )

    conditions = [
        {
            "left": f"{{l:{link_id}:out:{recv_status_id}}}",
            "operator": "=",
            "right": {"literal": "open"},
        },
        {
            "left": f"{{l:{link_id}:out:{recv_rem_id}}}",
            "operator": ">",
            "right": {"literal": "100"},
        },
        {"left": f"{{f:{salary_id}}}", "operator": "<=", "right": {"literal": 500}},
    ]
    rule = _rule([], conditions=conditions, match="all")
    assert cond_mod.evaluate_conditions(db, rule, source, own_fields) is True

    # When linked record is absent, empty matches and equality fails.
    monkeypatch.setattr(cond_mod, "_load_outgoing_edges", lambda *_a, **_kw: {})
    assert cond_mod.evaluate_conditions(db, rule, source, own_fields) is False
    empty_rule = _rule(
        [],
        conditions=[
            {
                "left": f"{{l:{link_id}:out:{recv_status_id}}}",
                "operator": "empty",
                "right": None,
            }
        ],
    )
    assert cond_mod.evaluate_conditions(db, empty_rule, source, own_fields) is True


def test_plan_actions_is_read_only_and_handles_math_copy_and_placeholders(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    salary_id = uuid7()
    tax_id = uuid7()
    take_home_id = uuid7()
    notes_id = uuid7()
    link_id = uuid7()
    amount_id = uuid7()

    own_fields = {
        salary_id: _field(salary_id, PAYLIST_ID, "Salary", FieldType.NUMBER),
        tax_id: _field(tax_id, PAYLIST_ID, "Tax", FieldType.DECIMAL),
        take_home_id: _field(
            take_home_id,
            PAYLIST_ID,
            "Take-home",
            FieldType.CALCULATED,
            config={
                "kind": "formula",
                "expression": f"{{f:{salary_id}}} - {{f:{tax_id}}}",
                "result_type": "decimal",
            },
        ),
        notes_id: _field(notes_id, PAYLIST_ID, "Notes", FieldType.TEXT),
    }
    disb_fields = [
        _field(amount_id, DISB_ID, "Amount", FieldType.DECIMAL, required=True),
        _field(
            link_id,
            DISB_ID,
            "Paylist",
            FieldType.RELATIONSHIP,
            target_module_id=PAYLIST_ID,
            multiple_targets=False,
            multiple_sources=False,
        ),
    ]
    disb_mod = _module(DISB_ID, "Disbursements")
    record_id = uuid7()
    record = Record(
        id=record_id,
        org_id=ORG_ID,
        module_id=PAYLIST_ID,
        data={str(salary_id): 1000, str(notes_id): "keep"},
    )
    snapshot = dict(record.data)

    rule = _rule(
        [
            {
                "kind": "set_field",
                "field_id": str(tax_id),
                "value": {"expression": f"ROUND({{f:{salary_id}}} * 0.15, 2)"},
            },
            {
                "kind": "set_field",
                "field_id": str(notes_id),
                "value": {"expression": f"{{f:{salary_id}}} / 0"},
            },
            {
                "kind": "set_field",
                "field_id": str(notes_id),
                "value": {"literal": "keep"},
            },
            {
                "kind": "create_record",
                "module_id": str(DISB_ID),
                "link_field_id": str(link_id),
                "values": [{"field_id": str(amount_id), "value": {"copy": str(take_home_id)}}],
            },
            {
                "kind": "notify",
                "user_ids": [str(uuid7())],
                "group_ids": [],
                "user_field_ids": [],
                "message": "Hi",
            },
        ]
    )

    db = Mock(spec=Session)
    db.get.side_effect = lambda model, key: disb_mod if model is Module and key == DISB_ID else None
    monkeypatch.setattr(plan_mod, "_module_fields", lambda _db, _mid: disb_fields)
    monkeypatch.setattr(plan_mod, "require_records", lambda *_a, **_kw: None)
    monkeypatch.setattr(plan_mod, "_active_link_conflict", lambda *_a, **_kw: None)
    monkeypatch.setattr(outside_mod, "module_reader_ids", lambda *_a, **_kw: frozenset())

    planned = plan_mod.plan_actions(
        db,
        rule,
        record,
        own_fields,
        owner_department_id=DEPT_ID,
        own_calculated={str(take_home_id): "1000"},
    )

    assert planned.refusal is None
    assert planned.failure is None
    # Read-only guarantee: no writes or ORM mutations during plan_actions.
    db.add.assert_not_called()
    db.flush.assert_not_called()
    assert record.data == snapshot

    assert len(planned.actions) == 5
    assert planned.actions[0].outcome == "applied"
    assert planned.actions[0].field_change is not None
    assert planned.actions[0].field_change.new_value == "150"
    # Divide by zero skips without failing.
    assert planned.actions[1].outcome == "skipped"
    # Identical literal is unchanged.
    assert planned.actions[2].outcome == "unchanged"
    # Create record sees the updated working_calc (1000 - 150 = 850).
    assert planned.actions[3].outcome == "applied"
    assert planned.actions[3].record_create is not None
    assert planned.actions[3].record_create.data == {str(amount_id): "850"}
    # Notify with no module readers skips cleanly.
    assert planned.actions[4].outcome == "skipped"
    assert planned.actions[4].detail["reason"] == "no_recipients"


def test_plan_actions_refuses_moved_module_and_fails_on_stale_or_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    link_id = uuid7()
    amount_id = uuid7()
    moved_mod = _module(DISB_ID, "Disbursements", department_id=OTHER_DEPT_ID)
    live_mod = _module(DISB_ID, "Disbursements", department_id=DEPT_ID)
    disb_fields = [
        _field(amount_id, DISB_ID, "Amount", FieldType.NUMBER, required=True),
        _field(
            link_id,
            DISB_ID,
            "Paylist",
            FieldType.RELATIONSHIP,
            target_module_id=PAYLIST_ID,
            multiple_targets=False,
            multiple_sources=True,
        ),
    ]
    record = Record(id=uuid7(), org_id=ORG_ID, module_id=PAYLIST_ID, data={})
    create_action = {
        "kind": "create_record",
        "module_id": str(DISB_ID),
        "link_field_id": str(link_id),
        "values": [],
    }
    db = Mock(spec=Session)

    # Moved module -> refused (D13).
    db.get.return_value = moved_mod
    res_moved = plan_mod.plan_actions(
        db, _rule([create_action]), record, {}, owner_department_id=DEPT_ID
    )
    assert res_moved.refusal is not None
    assert res_moved.refusal.code == "approval_required"
    assert res_moved.refusal.message == "Waiting for another department approval"

    # Edition record limit -> failed.
    db.get.return_value = live_mod
    monkeypatch.setattr(plan_mod, "_module_fields", lambda _db, _mid: disb_fields)
    monkeypatch.setattr(
        plan_mod,
        "require_records",
        Mock(
            side_effect=HTTPException(
                403, detail={"code": "edition_limit", "message": "Over limit"}
            )
        ),
    )
    res_limit = plan_mod.plan_actions(
        db, _rule([create_action]), record, {}, owner_department_id=DEPT_ID
    )
    assert res_limit.failure is not None
    assert res_limit.failure.message == "Over limit"

    # Missing required field -> failed with validation message.
    monkeypatch.setattr(plan_mod, "require_records", lambda *_a, **_kw: None)
    res_req = plan_mod.plan_actions(
        db, _rule([create_action]), record, {}, owner_department_id=DEPT_ID
    )
    assert res_req.failure is not None
    assert "required" in res_req.failure.message.lower()

    # Stale calculated/deleted target in set_field -> failed.
    calc_id = uuid7()
    calc_field = _field(calc_id, PAYLIST_ID, "Calc", FieldType.CALCULATED)
    res_stale = plan_mod.plan_actions(
        db,
        _rule([{"kind": "set_field", "field_id": str(calc_id), "value": {"literal": 1}}]),
        record,
        {calc_id: calc_field},
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert res_stale.failure is not None


def test_apply_plan_writes_changes_stages_edge_and_formats_one_to_one_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tax_id = uuid7()
    amount_id = uuid7()
    link_id = uuid7()
    tax_field = _field(tax_id, PAYLIST_ID, "Tax", FieldType.NUMBER)
    amount_field = _field(amount_id, DISB_ID, "Amount", FieldType.NUMBER)
    link_field = _field(
        link_id,
        DISB_ID,
        "Paylist",
        FieldType.RELATIONSHIP,
        target_module_id=PAYLIST_ID,
        multiple_targets=False,
        multiple_sources=False,
    )
    paylist_mod = _module(PAYLIST_ID, "Paylist")
    source = Record(id=uuid7(), org_id=ORG_ID, module_id=PAYLIST_ID, data={})
    rule = _rule([])

    action_plan = plan_mod.ActionPlan(
        actions=(
            plan_mod.PlannedAction(
                index=0,
                kind="set_field",
                outcome="applied",
                detail={"field_id": str(tax_id), "from": None, "to": 150},
                field_change=plan_mod.PlannedFieldChange(
                    field_id=tax_id, field_name="Tax", old_value=None, new_value=150
                ),
            ),
            plan_mod.PlannedAction(
                index=1,
                kind="create_record",
                outcome="applied",
                detail={"module_id": str(DISB_ID), "link_field_id": str(link_id)},
                record_create=plan_mod.PlannedRecordCreate(
                    module_id=DISB_ID,
                    link_field_id=link_id,
                    data={str(amount_id): 850},
                    target_fields=(amount_field, link_field),
                    target_module_name="Disbursement",
                ),
            ),
            plan_mod.PlannedAction(
                index=2,
                kind="post",
                outcome="skipped",
                detail={"message": "not implemented here"},
            ),
        )
    )

    db = Mock(spec=Session)
    staged: list[tuple[UUID, UUID, UUID]] = []
    notified: list[UUID] = []

    def fake_stage_edge(_db: Session, field: Field, source: Record, target: Record) -> object:
        staged.append((field.id, source.module_id, target.id))
        return SimpleNamespace(id=uuid7())

    monkeypatch.setattr(apply_mod, "stage_edge", fake_stage_edge)
    monkeypatch.setattr(
        apply_mod,
        "notify_record_assignments",
        lambda _db, rec, **_kw: notified.append(rec.id),
    )

    result = apply_mod.apply_plan(
        db,
        action_plan,
        rule=rule,
        record=source,
        source_module=paylist_mod,
        source_fields=(tax_field,),
    )

    assert source.data == {str(tax_id): 150}
    assert result.source_previous == {}
    assert result.applied_count == 2
    assert len(result.created_records) == 1
    created = result.created_records[0][0]
    assert created.module_id == DISB_ID
    assert created.data == {str(amount_id): 850}
    assert staged == [(link_id, DISB_ID, source.id)]
    assert notified == [created.id]
    assert result.summary[1]["detail"]["record_id"] == str(created.id)
    assert result.summary[2] == {
        "index": 2,
        "kind": "post",
        "outcome": "skipped",
        "detail": {"message": "not implemented here"},
    }

    # One-to-one link conflict maps to "<record> already has a linked <module>".
    monkeypatch.setattr(
        apply_mod,
        "stage_edge",
        Mock(side_effect=RelationshipConflict("Target already has a relationship source")),
    )
    monkeypatch.setattr(apply_mod, "record_title", lambda *_a: "Paylist #1")
    with pytest.raises(RelationshipConflict, match="Paylist #1 already has a linked Disbursement"):
        apply_mod.apply_plan(
            db,
            action_plan,
            rule=rule,
            record=source,
            source_module=paylist_mod,
            source_fields=(tax_field,),
        )

    # Validation error helper sanity check.
    err = RecordValidationError([], False)
    assert isinstance(err, RecordValidationError)


def test_conditions_loaders_and_guard_path_resolver_branches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    link_id = uuid7()
    target_field_id = uuid7()
    target_calc_id = uuid7()
    repaired_calc_id = uuid7()
    own_calc_id = uuid7()
    source_id = uuid7()
    target_id = uuid7()

    own_fields = {
        own_calc_id: _field(
            own_calc_id,
            PAYLIST_ID,
            "OwnCalc",
            FieldType.CALCULATED,
            config={"kind": "formula", "result_type": "decimal"},
        ),
        link_id: _field(
            link_id,
            PAYLIST_ID,
            "Receivable",
            FieldType.RELATIONSHIP,
            target_module_id=RECEIVABLE_ID,
            multiple_targets=False,
            multiple_sources=True,
        ),
    }
    target_fields = [
        _field(target_field_id, RECEIVABLE_ID, "Title", FieldType.TEXT),
        _field(
            target_calc_id,
            RECEIVABLE_ID,
            "Rem",
            FieldType.CALCULATED,
            config={"kind": "rollup", "result_type": "decimal"},
        ),
        _field(
            repaired_calc_id,
            RECEIVABLE_ID,
            "Broken",
            FieldType.CALCULATED,
            config={"kind": "rollup", "result_type": "decimal", "repair": {"reason": "x"}},
        ),
    ]
    source = Record(id=source_id, org_id=ORG_ID, module_id=PAYLIST_ID, data={})
    target = Record(
        id=target_id,
        org_id=ORG_ID,
        module_id=RECEIVABLE_ID,
        data={str(target_field_id): "Payroll"},
        is_deleted=False,
    )
    edge = RelationshipEdge(
        id=uuid7(),
        org_id=ORG_ID,
        field_id=link_id,
        source_record_id=source_id,
        target_record_id=target_id,
        is_deleted=False,
    )

    # Exercise SQL loader helpers directly with Mock Session.
    db = Mock(spec=Session)
    db.scalars.return_value.all.side_effect = [[edge], [target], target_fields]
    assert cond_mod._load_outgoing_edges(db, ORG_ID, source_id, []) == {}
    assert cond_mod._load_outgoing_edges(db, ORG_ID, source_id, [link_id]) == {link_id: edge}
    assert cond_mod._load_target_records(db, [], lock_share=True) == {}
    assert cond_mod._load_target_records(db, [target_id], lock_share=True) == {target_id: target}
    assert cond_mod._load_fields_by_id(db, []) == {}
    assert set(cond_mod._load_fields_by_id(db, [target_field_id])) == {
        target_field_id,
        target_calc_id,
        repaired_calc_id,
    }

    # Exercise evaluate_conditions with own_calculated=None, CO-2 stored & repaired fields.
    db.scalars.return_value.all.side_effect = [[edge], [target], target_fields]
    # Department reach has its own unit tests (test_rule_reach_unit.py).
    monkeypatch.setattr(cond_mod, "keep_same_department", lambda _db, _source, found: found)
    monkeypatch.setattr(
        cond_mod.settle_effects,
        "calculated_values",
        lambda _db, _org, rids, _fids: (
            {source_id: {str(own_calc_id): "10"}}
            if rids == [source_id]
            else {target_id: {str(target_calc_id): "99"}}
        ),
    )
    conds = [
        {
            "left": f"{{l:{link_id}:out:{target_field_id}}}",
            "operator": "=",
            "right": {"literal": "Payroll"},
        },
        {"left": f"{{l:{link_id}:out:{repaired_calc_id}}}", "operator": "empty", "right": None},
        {"left": f"{{f:{own_calc_id}}}", "operator": "=", "right": {"literal": "10"}},
    ]
    assert cond_mod.evaluate_conditions(db, _rule([], conditions=conds), source, own_fields) is True

    # Guard evaluate helpers: path_resolver=None and guard_refusal_message.
    assert _compare_condition(conds[0], {}, {}, own_fields) is False
    db.execute.return_value.all.return_value = [(link_id, "Max budget")]
    assert (
        guard_refusal_message(db, GuardRefused([GuardError(link_id, source_id, "Over")]))
        == "Refused by guard Max budget"
    )
    assert guard_refusal_message(db, GuardRefused([])) == "Refused by guard"
    db.execute.return_value.all.return_value = []
    assert guard_refusal_message(db, GuardRefused([GuardError(link_id, source_id, "Over")])) == (
        "Refused by guard"
    )


def test_plan_value_coercion_user_validation_and_error_branches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    num_id = uuid7()
    int_id = uuid7()
    dec_id = uuid7()
    user_id = uuid7()
    link_id = uuid7()
    req_id = uuid7()

    num_field = _field(num_id, PAYLIST_ID, "Num", FieldType.NUMBER)
    int_field = _field(int_id, PAYLIST_ID, "Count", FieldType.INTEGER)
    dec_field = _field(dec_id, PAYLIST_ID, "Dec", FieldType.DECIMAL)
    user_field = _field(user_id, PAYLIST_ID, "Owner", FieldType.USER)
    own_fields = {num_id: num_field, int_id: int_field, dec_id: dec_field, user_id: user_field}

    assert plan_values.coerce_numeric_for_target(dec_field, 12.5) == "12.5"
    assert plan_values.coerce_numeric_for_target(num_field, Decimal("5")) == 5
    assert plan_values.coerce_numeric_for_target(num_field, Decimal("5.5")) == 5.5
    assert plan_values.coerce_numeric_for_target(int_field, Decimal("5")) == 5
    assert plan_values.coerce_numeric_for_target(int_field, "7") == 7

    record = Record(id=uuid7(), org_id=ORG_ID, module_id=PAYLIST_ID, data={str(num_id): 10})
    db = Mock(spec=Session)

    # Copy missing value -> skipped; user assignment error -> failure.
    monkeypatch.setattr(
        plan_mod,
        "validate_live_user_assignments",
        Mock(
            side_effect=RecordValidationError(
                [RecordValidationIssue("invalid_field_value", user_id, "Not a reader")], False
            )
        ),
    )
    res_user = plan_mod.plan_actions(
        db,
        _rule(
            [
                {"kind": "set_field", "field_id": str(int_id), "value": {"copy": str(dec_id)}},
                {"kind": "set_field", "field_id": str(user_id), "value": {"literal": str(uuid7())}},
            ]
        ),
        record,
        own_fields,
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert res_user.actions[0].outcome == "skipped"
    assert res_user.failure is not None
    assert res_user.failure.message == "Not a reader"

    # Unsupported action kind and 1-to-1 conflict in create_record plan.
    res_bad_kind = plan_mod.plan_actions(
        db,
        _rule([{"kind": "unknown_kind"}]),
        record,
        own_fields,
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert res_bad_kind.failure is not None
    assert "Unsupported action kind" in res_bad_kind.failure.message

    disb_mod = _module(DISB_ID, "Disbursement")
    disb_fields = [
        _field(req_id, DISB_ID, "Amount", FieldType.NUMBER),
        _field(
            link_id,
            DISB_ID,
            "Paylist",
            FieldType.RELATIONSHIP,
            target_module_id=PAYLIST_ID,
            multiple_targets=False,
            multiple_sources=False,
        ),
    ]
    db.get.return_value = disb_mod
    monkeypatch.setattr(plan_mod, "_module_fields", lambda *_a: disb_fields)
    monkeypatch.setattr(plan_mod, "_active_link_conflict", lambda *_a: uuid7())
    res_link_used = plan_mod.plan_actions(
        db,
        _rule(
            [
                {
                    "kind": "create_record",
                    "module_id": str(DISB_ID),
                    "link_field_id": str(link_id),
                    "values": [{"field_id": str(req_id), "value": {"literal": 100}}],
                }
            ]
        ),
        record,
        own_fields,
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert res_link_used.failure is not None
    assert "already has a linked Disbursement" in res_link_used.failure.message


def test_stage_edge_validation_and_conflict_paths(monkeypatch: pytest.MonkeyPatch) -> None:
    link_id = uuid7()
    field = _field(
        link_id,
        DISB_ID,
        "Paylist",
        FieldType.RELATIONSHIP,
        target_module_id=PAYLIST_ID,
        multiple_targets=False,
        multiple_sources=False,
    )
    src = Record(id=uuid7(), org_id=ORG_ID, module_id=DISB_ID, data={}, is_deleted=False)
    tgt = Record(id=uuid7(), org_id=ORG_ID, module_id=PAYLIST_ID, data={}, is_deleted=False)

    # Self-link rejected.
    with pytest.raises(RelationshipInvalid, match="must differ"):
        edges_mod.validate_dependencies(field, src, src)
    # Wrong source module rejected.
    with pytest.raises(RelationshipConflict, match="Source record module"):
        edges_mod.validate_dependencies(
            field,
            Record(id=uuid7(), org_id=ORG_ID, module_id=PAYLIST_ID, is_deleted=False),
            tgt,
        )
    # Wrong target module rejected.
    with pytest.raises(RelationshipConflict, match="Target record module"):
        edges_mod.validate_dependencies(
            field,
            src,
            Record(id=uuid7(), org_id=ORG_ID, module_id=DISB_ID, is_deleted=False),
        )

    db = Mock(spec=Session)
    db.in_nested_transaction.return_value = True
    monkeypatch.setattr(edges_mod, "wait_briefly_for_locks", lambda _db: None)

    # Duplicate, single-target, single-source, and clean stage_edge.
    dup = RelationshipEdge(field_id=link_id, source_record_id=src.id, target_record_id=tgt.id)
    db.scalars.return_value = [dup]
    with pytest.raises(RelationshipConflict, match="already exists"):
        edges_mod.stage_edge(db, field, src, tgt)

    single_tgt = RelationshipEdge(
        field_id=link_id, source_record_id=src.id, target_record_id=uuid7()
    )
    db.scalars.return_value = [single_tgt]
    assert (
        edges_mod.create_conflict(db, field, src.id, tgt.id)
        == "Source already has a relationship target"
    )

    single_src = RelationshipEdge(
        field_id=link_id, source_record_id=uuid7(), target_record_id=tgt.id
    )
    db.scalars.return_value = [single_src]
    assert (
        edges_mod.create_conflict(db, field, src.id, tgt.id)
        == "Target already has a relationship source"
    )

    db.scalars.return_value = []
    staged = edges_mod.stage_edge(db, field, src, tgt)
    assert isinstance(staged, RelationshipEdge)
    db.add.assert_called_once_with(staged)

    # OperationalError inside nested tx does NOT call db.rollback().
    db.scalars.side_effect = OperationalError("timeout", {}, SimpleNamespace(pgcode="55P03"))
    with pytest.raises(RelationshipUnavailable, match="temporarily unavailable"):
        edges_mod.create_conflict(db, field, src.id, tgt.id)
    db.rollback.assert_not_called()


@pytest.mark.parametrize(
    ("action_builder", "expected_fragment"),
    [
        (
            lambda _f: {"kind": "set_field", "field_id": "bad-uuid", "value": {"literal": 1}},
            "invalid",
        ),
        (
            lambda f: {
                "kind": "set_field",
                "field_id": str(f["num"]),
                "value": {"copy": "not-uuid"},
            },
            "invalid",
        ),
        (
            lambda f: {
                "kind": "set_field",
                "field_id": str(f["num"]),
                "value": {"copy": str(uuid7())},
            },
            "closed or unavailable",
        ),
        (
            lambda f: {
                "kind": "set_field",
                "field_id": str(f["num"]),
                "value": {"expression": "1 +"},
            },
            "expect",
        ),
        (
            lambda f: {
                "kind": "set_field",
                "field_id": str(f["num"]),
                "value": {"expression": f"{{f:{uuid7()}}} + 1"},
            },
            "unavailable",
        ),
        (
            lambda f: {
                "kind": "set_field",
                "field_id": str(f["num"]),
                "value": {"literal": "not-a-number"},
            },
            "must be a number",
        ),
        (
            lambda f: {
                "kind": "create_record",
                "module_id": str(DISB_ID),
                "link_field_id": str(uuid7()),
                "values": [],
            },
            "Link field is unavailable",
        ),
        (
            lambda f: {
                "kind": "create_record",
                "module_id": str(DISB_ID),
                "link_field_id": str(f["link"]),
                "values": [{"field_id": str(uuid7()), "value": {"literal": 1}}],
            },
            "closed or unavailable",
        ),
        (
            lambda f: {
                "kind": "create_record",
                "module_id": str(DISB_ID),
                "link_field_id": str(f["link"]),
                "values": [{"field_id": str(f["disb_calc"]), "value": {"literal": 1}}],
            },
            "not a writable field",
        ),
    ],
)
def test_plan_actions_error_cases(
    monkeypatch: pytest.MonkeyPatch,
    action_builder: Any,
    expected_fragment: str,
) -> None:
    num_id, link_id, disb_num_id, disb_calc_id = uuid7(), uuid7(), uuid7(), uuid7()
    own_fields = {num_id: _field(num_id, PAYLIST_ID, "Num", FieldType.NUMBER)}
    disb_fields = [
        _field(disb_num_id, DISB_ID, "Amount", FieldType.NUMBER),
        _field(disb_calc_id, DISB_ID, "Calc", FieldType.CALCULATED),
        _field(
            link_id,
            DISB_ID,
            "Paylist",
            FieldType.RELATIONSHIP,
            target_module_id=PAYLIST_ID,
            multiple_targets=False,
            multiple_sources=True,
        ),
    ]
    ids = {"num": num_id, "link": link_id, "disb_num": disb_num_id, "disb_calc": disb_calc_id}
    db = Mock(spec=Session)
    db.get.return_value = _module(DISB_ID, "Disbursement")
    monkeypatch.setattr(plan_mod, "_module_fields", lambda *_a: disb_fields)
    monkeypatch.setattr(plan_mod, "require_records", lambda *_a: None)

    record = Record(id=uuid7(), org_id=ORG_ID, module_id=PAYLIST_ID, data={})
    res = plan_mod.plan_actions(
        db,
        _rule([action_builder(ids)]),
        record,
        own_fields,
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert res.failure is not None
    assert expected_fragment.lower() in res.failure.message.lower()


def test_outside_planners_require_their_context() -> None:
    """A recordless notify needs a module, and a recordless card needs an organization."""

    with pytest.raises(outside_mod.OutsidePlanError, match="Notify requires a module context"):
        outside_mod.plan_notify(
            None,
            {},
            record=None,
            fields_by_id={},
            working_data={},
            working_calc={},
            own_display=None,
            linked_templates={},
            already_notified=set(),
            org_id=None,
            module_id=None,
        )
    with pytest.raises(
        outside_mod.OutsidePlanError, match="Board card requires an organization context"
    ):
        outside_mod.plan_board_card(
            None,
            {},
            record=None,
            owner_department_id=uuid7(),
            fields_by_id={},
            working_data={},
            working_calc={},
            own_display=None,
            linked_templates={},
            org_id=None,
        )


def test_apply_plan_refuses_record_only_actions_without_a_record(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Set field and link need a source record; a missing link field or edge is refused."""

    rule = _rule([])
    module = _module(PAYLIST_ID, "Paylist")
    set_plan = plan_mod.ActionPlan(
        actions=(
            plan_mod.PlannedAction(
                index=0,
                kind="set_field",
                outcome="applied",
                detail={},
                field_change=plan_mod.PlannedFieldChange(
                    field_id=uuid7(), field_name="Tax", old_value=None, new_value=1
                ),
            ),
        )
    )
    with pytest.raises(
        apply_mod.AutomationActionFailed, match="Set field requires a source record"
    ):
        apply_mod.apply_plan(
            None, set_plan, rule=rule, record=None, source_module=module, source_fields=()
        )

    missing_link = plan_mod.ActionPlan(
        actions=(
            plan_mod.PlannedAction(
                index=0,
                kind="create_record",
                outcome="applied",
                detail={},
                record_create=plan_mod.PlannedRecordCreate(
                    module_id=DISB_ID,
                    link_field_id=uuid7(),
                    data={},
                    target_fields=(),
                    target_module_name="Disbursement",
                ),
            ),
        )
    )
    with pytest.raises(
        apply_mod.AutomationActionFailed, match="Link field requires a source record"
    ):
        apply_mod.apply_plan(
            None,
            missing_link,
            rule=rule,
            record=None,
            source_module=module,
            source_fields=(),
        )

    source = Record(id=uuid7(), org_id=ORG_ID, module_id=PAYLIST_ID, data={})
    with pytest.raises(RelationshipConflict, match="Link field is unavailable"):
        apply_mod.apply_plan(
            Mock(spec=Session),
            missing_link,
            rule=rule,
            record=source,
            source_module=module,
            source_fields=(),
        )

    link_field = _field(
        uuid7(),
        DISB_ID,
        "Paylist",
        FieldType.RELATIONSHIP,
        target_module_id=PAYLIST_ID,
        multiple_targets=False,
    )
    link_plan = plan_mod.ActionPlan(
        actions=(
            plan_mod.PlannedAction(
                index=0,
                kind="create_record",
                outcome="applied",
                detail={},
                record_create=plan_mod.PlannedRecordCreate(
                    module_id=DISB_ID,
                    link_field_id=link_field.id,
                    data={},
                    target_fields=(link_field,),
                    target_module_name="Disbursement",
                ),
            ),
        )
    )

    def _stage_edge(*_args: Any, **_kwargs: Any) -> None:
        raise RelationshipConflict("another link owns the target")

    monkeypatch.setattr(apply_mod, "stage_edge", _stage_edge)
    with pytest.raises(RelationshipConflict, match="another link owns the target"):
        apply_mod.apply_plan(
            Mock(spec=Session),
            link_plan,
            rule=rule,
            record=source,
            source_module=module,
            source_fields=(),
        )
