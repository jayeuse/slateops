"""Unit tests for automation rule trial route, response mapping, and rollback (no DB)."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from uuid6 import uuid7

from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
from app.core.database import get_db
from app.systems.access.users.models import User
from app.systems.manage.licensing.limits import edition_required
from app.systems.openview.automations import _routing
from app.systems.openview.automations import rules_router as router_mod
from app.systems.sandbox.automations import trials as rule_trials
from app.systems.sandbox.automations import validate as rule_validate
from app.systems.sandbox.automations.plan_types import (
    ActionPlan,
    PlanFailure,
    PlannedAction,
    PlannedBoardCard,
    PlannedFieldChange,
    PlannedNotify,
    PlannedPost,
    PlannedRecordCreate,
    PlanRefusal,
)
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f3001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f3002")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000f3003")
ACTOR_ID = UUID("018f0000-0000-7000-8000-0000000f3004")
RECORD_ID = UUID("018f0000-0000-7000-8000-0000000f3005")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _module(module_id: UUID = MODULE_ID) -> Module:
    module = Module(
        id=module_id,
        org_id=ORG_ID,
        department_id=DEPT_ID,
        module_name="Paylist",
        is_deleted=False,
    )
    module.deleted_at = None
    return module


def _department() -> Department:
    department = Department(
        id=DEPT_ID,
        org_id=ORG_ID,
        department_name="Payroll",
        is_deleted=False,
    )
    department.deleted_at = None
    return department


def _actor() -> User:
    return User(
        id=ACTOR_ID,
        username="mgr",
        email="mgr@example.com",
        status="active",
        is_deleted=False,
    )


def _record(
    record_id: UUID = RECORD_ID,
    *,
    module_id: UUID = MODULE_ID,
    is_deleted: bool = False,
) -> Record:
    return Record(
        id=record_id,
        org_id=ORG_ID,
        module_id=module_id,
        data={},
        is_deleted=is_deleted,
        deleted_at=NOW if is_deleted else None,
    )


class _TrialFakeDB:
    def __init__(self, *, module: Module | None, record: Record | None) -> None:
        self.info: dict[str, Any] = {}
        self.module = module
        self.record = record
        self.department = _department()
        self.fields: list[Field] = []
        self.commits = 0
        self.rollbacks = 0
        self.added: list[Any] = []

    def get(self, model: Any, ident: Any, **_kw: Any) -> Any:
        if model is Module:
            return self.module if self.module and self.module.id == ident else None
        if model is Record:
            return self.record if self.record and self.record.id == ident else None
        if model is Department:
            return self.department
        return None

    def scalars(self, *_a: Any, **_kw: Any) -> Any:
        return SimpleNamespace(all=lambda: list(self.fields))

    def add(self, obj: Any) -> None:
        self.added.append(obj)

    def commit(self) -> None:
        self.commits += 1

    def rollback(self) -> None:
        self.rollbacks += 1

    def flush(self) -> None:
        raise AssertionError("Trial must not flush")


def _client(db: _TrialFakeDB, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    import app.systems.manage.licensing.limits as limits

    monkeypatch.setattr(limits, "require_feature", lambda _db, _feature: None)
    app = FastAPI()
    app.include_router(router_mod.router, prefix="/api")
    actor = _actor()
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: actor
    app.dependency_overrides[get_current_identity] = lambda: CurrentIdentity(
        actor, uuid7(), False, False
    )
    return TestClient(app)


def _allow(monkeypatch: pytest.MonkeyPatch) -> None:
    actor = _actor()
    monkeypatch.setattr(_routing, "require_module_access", lambda *_a, **_kw: None)
    monkeypatch.setattr(_routing, "require_fresh_module_access", lambda *_a, **_kw: actor)
    monkeypatch.setattr(router_mod, "require_department_manage", lambda *_a, **_kw: None)
    monkeypatch.setattr(_routing, "require_department_manage", lambda *_a, **_kw: None)


def _draft_payload(field_id: UUID | None = None) -> dict[str, Any]:
    fid = str(field_id or uuid7())
    return {
        "record_id": str(RECORD_ID),
        "automation": {
            "name": "Draft rule",
            "when_kind": "record-created",
            "match": "all",
            "conditions": [{"left": f"{{f:{fid}}}", "operator": ">", "right": {"literal": 0}}],
            "actions": [{"kind": "set_field", "field_id": fid, "value": {"literal": 10}}],
        },
    }


def test_trial_desk_edition_and_role_refusals_and_hidden_record(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-E7, AC-E8: trial enforces Desk edition gate, dept manage, and 404 on hidden records."""

    import app.systems.manage.licensing.limits as limits

    monkeypatch.setattr(
        limits,
        "require_feature",
        lambda _db, feature: (_ for _ in ()).throw(edition_required(feature)),
    )
    app = FastAPI()
    app.include_router(router_mod.router, prefix="/api")
    db = _TrialFakeDB(module=_module(), record=_record())
    actor = _actor()
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: actor
    app.dependency_overrides[get_current_identity] = lambda: CurrentIdentity(
        actor, uuid7(), False, False
    )
    desk_res = TestClient(app).post(
        f"/api/modules/{MODULE_ID}/automation-trials", json=_draft_payload()
    )
    assert desk_res.status_code == 403
    assert desk_res.json()["detail"]["code"] == "edition_required"

    client = _client(db, monkeypatch)
    _allow(monkeypatch)
    monkeypatch.setattr(
        router_mod,
        "require_department_manage",
        lambda *_a, **_kw: (_ for _ in ()).throw(HTTPException(403, detail="Forbidden")),
    )
    assert (
        client.post(
            f"/api/modules/{MODULE_ID}/automation-trials", json=_draft_payload()
        ).status_code
        == 403
    )

    _allow(monkeypatch)
    for bad_rec in (_record(is_deleted=True), _record(module_id=uuid7()), None):
        db.record = bad_rec
        res = client.post(f"/api/modules/{MODULE_ID}/automation-trials", json=_draft_payload())
        assert res.status_code == 404


def test_trial_response_maps_all_action_kinds_conditions_refusals_and_rolls_back(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-12, AC-E7: trial maps all 5 action shapes, skips/unchanged, refusals, and rolls back."""

    field_id = uuid7()
    target_mod_id = uuid7()
    link_id = uuid7()
    target_field_id = uuid7()
    recipient_id = uuid7()
    channel_id = uuid7()
    board_id = uuid7()
    stage_id = uuid7()

    db = _TrialFakeDB(module=_module(), record=_record())
    db.fields = [
        Field(
            id=field_id,
            org_id=ORG_ID,
            module_id=MODULE_ID,
            name="Amount",
            type=FieldType.NUMBER,
            required=False,
            position=0,
            config={},
        )
    ]
    client = _client(db, monkeypatch)
    _allow(monkeypatch)

    monkeypatch.setattr(
        rule_validate,
        "validate_automation_definition",
        lambda **_kw: {
            "when_kind": "record-created",
            "when_field_id": None,
            "when_condition": None,
            "conditions": [
                {"left": f"{{f:{field_id}}}", "operator": ">", "right": {"literal": 0}}
            ],
            "actions": [
                {"kind": "set_field", "field_id": str(field_id), "value": {"literal": 10}},
            ],
        },
    )
    monkeypatch.setattr(
        rule_trials,
        "evaluate_conditions_with_details",
        lambda *_a, **_kw: (
            True,
            [{"index": 0, "met": True, "left_value": Decimal("120.5")}],
        ),
    )
    monkeypatch.setattr(
        rule_trials,
        "plan_actions",
        lambda *_a, **_kw: ActionPlan(
            actions=(
                PlannedAction(
                    index=0,
                    kind="set_field",
                    outcome="applied",
                    detail={"field_id": str(field_id), "from": 1200, "to": 180},
                    field_change=PlannedFieldChange(field_id, "Amount", 1200, 180),
                ),
                PlannedAction(
                    index=1,
                    kind="set_field",
                    outcome="unchanged",
                    detail={"field_id": str(field_id), "value": 180},
                ),
                PlannedAction(
                    index=2,
                    kind="set_field",
                    outcome="skipped",
                    detail={"field_id": str(field_id), "reason": "missing_value"},
                ),
                PlannedAction(
                    index=3,
                    kind="create_record",
                    outcome="applied",
                    detail={
                        "module_id": str(target_mod_id),
                        "link_field_id": str(link_id),
                        "values": {str(target_field_id): "1020"},
                    },
                    record_create=PlannedRecordCreate(
                        target_mod_id, link_id, {str(target_field_id): "1020"}, (), "Disbursement"
                    ),
                ),
                PlannedAction(
                    index=4,
                    kind="notify",
                    outcome="applied",
                    detail={
                        "recipient_count": 1,
                        "recipients": [{"id": str(recipient_id), "name": "Mara"}],
                        "message": "Heads up",
                    },
                    notify=PlannedNotify((recipient_id,), 1, "Heads up"),
                ),
                PlannedAction(
                    index=5,
                    kind="post",
                    outcome="applied",
                    detail={
                        "conversation_id": str(channel_id),
                        "channel_name": "payroll",
                        "message": "Posted text",
                    },
                    post=PlannedPost(channel_id, "payroll", "Posted text", "Automation: ..."),
                ),
                PlannedAction(
                    index=6,
                    kind="board_card",
                    outcome="applied",
                    detail={
                        "stage_name": "To do",
                        "title": "Follow up",
                        "description": "Check total",
                    },
                    board_card=PlannedBoardCard(
                        board_id, stage_id, "To do", "Follow up", "Check total"
                    ),
                ),
            ),
            refusal=PlanRefusal(
                index=7, code="outside_department", message="Outside the department"
            ),
        ),
    )

    res = client.post(
        f"/api/modules/{MODULE_ID}/automation-trials", json=_draft_payload(field_id)
    )
    assert res.status_code == 200, res.text
    assert res.headers["cache-control"] == "private, no-store"
    body = res.json()
    assert body["when"] == "not_evaluated"
    assert body["conditions_met"] is True
    assert body["conditions"] == [{"index": 0, "met": True, "left_value": 120.5}]
    assert body["guards_note"] == "Guards run when the rule runs."
    assert body["refusals"] == [
        {"index": 7, "code": "outside_department", "message": "Outside the department"}
    ]
    assert body["actions"] == [
        {
            "index": 0,
            "kind": "set_field",
            "field_id": str(field_id),
            "from": 1200,
            "to": 180,
            "outcome": "applied",
        },
        {
            "index": 1,
            "kind": "set_field",
            "field_id": str(field_id),
            "from": 180,
            "to": 180,
            "outcome": "unchanged",
        },
        {
            "index": 2,
            "kind": "set_field",
            "field_id": str(field_id),
            "from": None,
            "to": None,
            "outcome": "skipped",
            "reason": "missing_value",
        },
        {
            "index": 3,
            "kind": "create_record",
            "module_id": str(target_mod_id),
            "link_field_id": str(link_id),
            "values": {str(target_field_id): "1020"},
            "outcome": "applied",
        },
        {
            "index": 4,
            "kind": "notify",
            "recipient_count": 1,
            "recipients": [{"id": str(recipient_id), "name": "Mara"}],
            "message": "Heads up",
            "outcome": "applied",
        },
        {
            "index": 5,
            "kind": "post",
            "channel_name": "payroll",
            "message": "Posted text",
            "outcome": "applied",
        },
        {
            "index": 6,
            "kind": "board_card",
            "stage_name": "To do",
            "title": "Follow up",
            "description": "Check total",
            "outcome": "applied",
        },
    ]
    assert "reason" not in body["actions"][0]
    assert db.commits == 0
    assert db.rollbacks == 1
    assert db.added == []


def test_trial_maps_plan_failure_and_unmet_conditions(monkeypatch: pytest.MonkeyPatch) -> None:
    """AC-12, AC-E7: plan failures appear in refusals; unmet conditions skip planning."""

    field_id = uuid7()
    db = _TrialFakeDB(module=_module(), record=_record())
    client = _client(db, monkeypatch)
    _allow(monkeypatch)
    monkeypatch.setattr(
        rule_validate,
        "validate_automation_definition",
        lambda **_kw: {
            "when_kind": "record-created",
            "when_field_id": None,
            "when_condition": None,
            "conditions": [{"left": f"{{f:{field_id}}}", "operator": "=", "right": {"literal": 5}}],
            "actions": [{"kind": "set_field", "field_id": str(field_id), "value": {"literal": 1}}],
        },
    )

    monkeypatch.setattr(
        rule_trials,
        "evaluate_conditions_with_details",
        lambda *_a, **_kw: (False, [{"index": 0, "met": False, "left_value": 1}]),
    )
    monkeypatch.setattr(
        rule_trials,
        "plan_actions",
        lambda *_a, **_kw: (_ for _ in ()).throw(AssertionError("Should not plan when unmet")),
    )
    unmet = client.post(
        f"/api/modules/{MODULE_ID}/automation-trials", json=_draft_payload(field_id)
    )
    assert unmet.status_code == 200
    assert unmet.json()["conditions_met"] is False
    assert unmet.json()["actions"] == []
    assert unmet.json()["refusals"] == []

    monkeypatch.setattr(
        rule_trials,
        "evaluate_conditions_with_details",
        lambda *_a, **_kw: (True, [{"index": 0, "met": True, "left_value": 5}]),
    )
    monkeypatch.setattr(
        rule_trials,
        "plan_actions",
        lambda *_a, **_kw: ActionPlan(
            actions=(),
            failure=PlanFailure(index=0, message="Target record already has a linked child"),
        ),
    )
    failed = client.post(
        f"/api/modules/{MODULE_ID}/automation-trials", json=_draft_payload(field_id)
    )
    assert failed.status_code == 200
    assert failed.json()["refusals"] == [
        {
            "index": 0,
            "code": "action_failed",
            "message": "Target record already has a linked child",
        }
    ]
    assert db.rollbacks == 2
