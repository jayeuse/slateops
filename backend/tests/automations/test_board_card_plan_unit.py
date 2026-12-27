"""Unit tests for AX-BC objective board card planning and apply."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.boards.items.card_models import BoardCard, BoardStage
from app.systems.boards.models import Board, BoardScope, BoardStatus
from app.systems.sandbox.automations import apply as apply_mod
from app.systems.sandbox.automations import plan as plan_mod
from app.systems.sandbox.automations import plan_outside as outside_mod
from app.systems.sandbox.automations.models import Automation
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f9001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f9002")
PAYLIST_ID = UUID("018f0000-0000-7000-8000-0000000f9003")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _module() -> Module:
    return Module(
        id=PAYLIST_ID,
        org_id=ORG_ID,
        department_id=DEPT_ID,
        module_name="Paylists",
        is_deleted=False,
        deleted_at=None,
    )


def _board(status: BoardStatus = BoardStatus.ACTIVE) -> Board:
    return Board(
        id=uuid7(),
        org_id=ORG_ID,
        scope=BoardScope.DEPARTMENT,
        department_id=DEPT_ID,
        name="Payroll",
        status=status,
        is_deleted=False,
    )


def _stage(board_id: UUID, name: str = "To do", *, archived: bool = False) -> BoardStage:
    return BoardStage(
        id=uuid7(),
        org_id=ORG_ID,
        board_id=board_id,
        name=name,
        position=0,
        archived_at=NOW if archived else None,
        is_deleted=False,
    )


def _rule(actions: list[dict[str, Any]]) -> Automation:
    return Automation(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=PAYLIST_ID,
        added_by_department_id=DEPT_ID,
        name="Card Rule",
        enabled=True,
        when_kind="record-created",
        when_field_id=None,
        when_condition=None,
        match="all",
        conditions=[],
        actions=actions,
        repair=None,
        position=0,
        is_deleted=False,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )


def test_plan_and_apply_board_card_creates_objective_card_in_explicit_or_first_stage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    title_fid = uuid7()
    own_fields = {
        title_fid: Field(
            id=title_fid,
            org_id=ORG_ID,
            module_id=PAYLIST_ID,
            name="Title",
            type=FieldType.TEXT,
            required=False,
            position=0,
            is_deleted=False,
            config={},
            created_at=NOW,
            updated_at=NOW,
        )
    }
    board = _board()
    first_stage = _stage(board.id, "Inbox")
    explicit_stage = _stage(board.id, "Review")
    record = Record(
        id=uuid7(), org_id=ORG_ID, module_id=PAYLIST_ID, data={str(title_fid): "Batch 4"}
    )

    monkeypatch.setattr(plan_mod, "load_template_context", lambda *_a, **_kw: (None, {}))
    monkeypatch.setattr(outside_mod, "_department_board", lambda *_a, **_kw: board)
    monkeypatch.setattr(outside_mod, "_first_active_stage", lambda *_a, **_kw: first_stage)

    db = Mock(spec=Session)
    db.get.side_effect = lambda model, key: (
        explicit_stage if model is BoardStage and key == explicit_stage.id else None
    )

    # Explicit stage + template title & description.
    plan_explicit = plan_mod.plan_actions(
        db,
        _rule(
            [
                {
                    "kind": "board_card",
                    "title": f"Review {{f:{title_fid}}}",
                    "description": "Details",
                    "stage_id": str(explicit_stage.id),
                }
            ]
        ),
        record,
        own_fields,
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert plan_explicit.refusal is None
    assert plan_explicit.failure is None
    db.add.assert_not_called()
    action = plan_explicit.actions[0]
    assert action.outcome == "applied"
    assert action.detail["stage_name"] == "Review"
    assert action.detail["title"] == "Review Batch 4"
    assert action.detail["summary"] == "Added a card"
    assert action.board_card is not None
    assert action.board_card.stage_id == explicit_stage.id

    # Null stage_id falls back to first active stage by position.
    plan_default = plan_mod.plan_actions(
        db,
        _rule(
            [
                {
                    "kind": "board_card",
                    "title": "Default stage",
                    "description": None,
                    "stage_id": None,
                }
            ]
        ),
        record,
        own_fields,
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert plan_default.actions[0].board_card is not None
    assert plan_default.actions[0].board_card.stage_id == first_stage.id

    # Apply locks Board, validates active_stage, places objective BoardCard.
    added: list[Any] = []
    placed: list[tuple[UUID, UUID, int | None]] = []
    db_apply = Mock(spec=Session)
    db_apply.scalar.return_value = board
    db_apply.add.side_effect = added.append
    monkeypatch.setattr(apply_mod, "active_stage", lambda _db, _bid, _sid: explicit_stage)

    def fake_place(_db: Session, item: BoardCard, stage_id: UUID, pos: int | None) -> None:
        item.stage_id = stage_id
        item.rank = 1024
        placed.append((item.board_id, stage_id, pos))

    monkeypatch.setattr(apply_mod, "place", fake_place)
    applied = apply_mod.apply_plan(
        db_apply,
        plan_explicit,
        rule=_rule([]),
        record=record,
        source_module=_module(),
        source_fields=(),
        run_id=uuid7(),
    )
    cards = [row for row in added if isinstance(row, BoardCard)]
    assert len(cards) == 1
    assert cards[0].kind == "objective"
    assert cards[0].title == "Review Batch 4"
    assert cards[0].description == "Details"
    assert cards[0].module_id is None
    assert cards[0].record_id is None
    assert (cards[0].in_kanban, cards[0].in_gantt, cards[0].in_calendar) == (
        True, True, False,
    )
    assert placed == [(board.id, explicit_stage.id, None)]
    assert applied.applied_count == 1
    assert applied.summary[0]["detail"]["card_id"] == str(cards[0].id)


def test_plan_and_apply_board_card_refuses_archived_board_and_fails_on_missing_stage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    title_fid = uuid7()
    own_fields = {
        title_fid: Field(
            id=title_fid,
            org_id=ORG_ID,
            module_id=PAYLIST_ID,
            name="Title",
            type=FieldType.TEXT,
            required=False,
            position=0,
            is_deleted=False,
            config={},
            created_at=NOW,
            updated_at=NOW,
        )
    }
    record = Record(id=uuid7(), org_id=ORG_ID, module_id=PAYLIST_ID, data={})
    db = Mock(spec=Session)
    monkeypatch.setattr(plan_mod, "load_template_context", lambda *_a, **_kw: (None, {}))

    # Archived department Board -> refused.
    monkeypatch.setattr(
        outside_mod, "_department_board", lambda *_a, **_kw: _board(BoardStatus.ARCHIVED)
    )
    res_arch_board = plan_mod.plan_actions(
        db,
        _rule([{"kind": "board_card", "title": "Ping", "stage_id": None}]),
        record,
        own_fields,
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert res_arch_board.refusal is not None
    assert res_arch_board.refusal.code == "outside_department"

    # Active Board, stage on another Board -> refused.
    board = _board()
    other_stage = _stage(uuid7(), "Foreign")
    monkeypatch.setattr(outside_mod, "_department_board", lambda *_a, **_kw: board)
    db.get.side_effect = lambda model, key: (
        other_stage if model is BoardStage and key == other_stage.id else None
    )
    res_other_stage = plan_mod.plan_actions(
        db,
        _rule([{"kind": "board_card", "title": "Ping", "stage_id": str(other_stage.id)}]),
        record,
        own_fields,
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert res_other_stage.refusal is not None
    assert res_other_stage.refusal.code == "outside_department"

    # No active stage on Board -> failed.
    monkeypatch.setattr(outside_mod, "_first_active_stage", lambda *_a, **_kw: None)
    res_no_stage = plan_mod.plan_actions(
        db,
        _rule([{"kind": "board_card", "title": "Ping", "stage_id": None}]),
        record,
        own_fields,
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert res_no_stage.failure is not None

    # Empty rendered title -> failed.
    monkeypatch.setattr(outside_mod, "_first_active_stage", lambda *_a, **_kw: _stage(board.id))
    res_empty_title = plan_mod.plan_actions(
        db,
        _rule([{"kind": "board_card", "title": f"{{f:{title_fid}}}", "stage_id": None}]),
        record,
        own_fields,
        owner_department_id=DEPT_ID,
        own_calculated={},
    )
    assert res_empty_title.failure is not None

    # Stale stage during apply (active_stage raises 409) -> AutomationActionFailed.
    db_apply = Mock(spec=Session)
    db_apply.scalar.return_value = board
    monkeypatch.setattr(
        apply_mod,
        "active_stage",
        Mock(
            side_effect=HTTPException(
                409, detail={"code": "stage_unavailable", "message": "Stage gone"}
            )
        ),
    )
    with pytest.raises(apply_mod.AutomationActionFailed, match="Stage gone"):
        apply_mod.apply_plan(
            db_apply,
            plan_mod.ActionPlan(
                actions=(
                    plan_mod.PlannedAction(
                        index=0,
                        kind="board_card",
                        outcome="applied",
                        detail={},
                        board_card=outside_mod.PlannedBoardCard(
                            board_id=board.id,
                            stage_id=other_stage.id,
                            stage_name="X",
                            title="Title",
                            description=None,
                        ),
                    ),
                )
            ),
            rule=_rule([]),
            record=record,
            source_module=_module(),
            source_fields=(),
            run_id=uuid7(),
        )
