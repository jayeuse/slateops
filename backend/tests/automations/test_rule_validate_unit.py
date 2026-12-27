"""Unit tests for automation models, schemas, and save-time validation (no DB)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, cast
from uuid import UUID

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import CheckConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session
from uuid6 import uuid7

import app.core.database.model_registry as model_registry
from app.core.base_model import BaseModel
from app.core.database.base import Base
from app.systems.access.users.models import User
from app.systems.boards.items.card_models import BoardStage
from app.systems.boards.models import Board, BoardScope, BoardStatus
from app.systems.comms.conversations.models import CommsConversation
from app.systems.platform.scheduling.models import InAppNotification, NotificationKind
from app.systems.sandbox.automations import models as auto_models
from app.systems.sandbox.automations import schemas, validate, validate_actions
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f1001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f1002")
OTHER_DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f1003")
PAYLIST_ID = UUID("018f0000-0000-7000-8000-0000000f1004")
DISB_ID = UUID("018f0000-0000-7000-8000-0000000f1005")
OTHER_MOD_ID = UUID("018f0000-0000-7000-8000-0000000f1006")
ACTOR_ID = UUID("018f0000-0000-7000-8000-0000000f1007")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _field(
    field_id: UUID,
    name: str,
    field_type: FieldType,
    *,
    module_id: UUID = PAYLIST_ID,
    required: bool = False,
    config: dict[str, Any] | None = None,
    target_module_id: UUID | None = None,
    multiple_targets: bool | None = None,
    multiple_sources: bool | None = None,
    deleted: bool = False,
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


def _module(module_id: UUID, dept_id: UUID, name: str, *, deleted: bool = False) -> Module:
    return Module(
        id=module_id,
        org_id=ORG_ID,
        department_id=dept_id,
        module_name=name,
        is_deleted=deleted,
        deleted_at=NOW if deleted else None,
        created_at=NOW,
        updated_at=NOW,
    )


def _actor() -> User:
    return User(
        id=ACTOR_ID,
        username="mgr",
        email="mgr@example.com",
        status="active",
        is_deleted=False,
    )


class _StubDB:
    """Minimal DB fake for save-time validation unit tests."""

    def __init__(
        self,
        *,
        modules: dict[UUID, Module],
        fields_by_mod: dict[UUID, list[Field]],
        conversations: dict[UUID, CommsConversation] | None = None,
        boards: list[Board] | None = None,
        stages: dict[UUID, BoardStage] | None = None,
        readers: frozenset[UUID] = frozenset(),
        manageable_groups: set[UUID] | None = None,
    ) -> None:
        self.modules = modules
        self.fields_by_mod = fields_by_mod
        self.conversations = conversations or {}
        self.boards = boards or []
        self.stages = stages or {}
        self.readers = readers
        self.manageable_groups = manageable_groups or set()
        self._scalar_queue: list[Any] = []
        self._scalars_queue: list[list[Any]] = []

    def get(self, model: Any, ident: Any, **_kw: Any) -> Any:
        if model is Module:
            return self.modules.get(ident)
        if model is CommsConversation:
            return self.conversations.get(ident)
        if model is BoardStage:
            return self.stages.get(ident)
        if model is Field:
            for flist in self.fields_by_mod.values():
                for f in flist:
                    if f.id == ident:
                        return f
        return None


def _patch_validation_queries(monkeypatch: pytest.MonkeyPatch, db: _StubDB) -> None:
    monkeypatch.setattr(
        validate, "_live_module_fields", lambda _db, mid: db.fields_by_mod.get(mid, [])
    )
    monkeypatch.setattr(validate, "_all_live_org_modules", lambda _db, _org_id: db.modules)
    monkeypatch.setattr(
        validate,
        "_all_live_org_links",
        lambda _db, _org_id: [
            f
            for flist in db.fields_by_mod.values()
            for f in flist
            if f.type == FieldType.RELATIONSHIP and not f.is_deleted
        ],
    )
    monkeypatch.setattr(
        validate,
        "_all_live_non_rel_fields",
        lambda _db, _org_id, mod_ids: [
            f
            for mid in mod_ids
            for f in db.fields_by_mod.get(mid, [])
            if f.type != FieldType.RELATIONSHIP and not f.is_deleted
        ],
    )
    monkeypatch.setattr(validate, "module_reader_ids", lambda _db, _mid: db.readers)
    monkeypatch.setattr(validate_actions, "can_read_module", lambda _db, _actor, _mid: True)
    monkeypatch.setattr(
        validate,
        "_manageable_group_ids",
        lambda _db, _org_id, _actor, gids: [gid for gid in gids if gid in db.manageable_groups],
    )
    monkeypatch.setattr(
        validate,
        "_active_department_board",
        lambda _db, _org_id, dept_id: next(
            (
                b
                for b in db.boards
                if b.department_id == dept_id
                and b.scope == BoardScope.DEPARTMENT.value
                and b.status == BoardStatus.ACTIVE.value
                and not b.is_deleted
            ),
            None,
        ),
    )


def _world() -> tuple[Module, dict[str, Field], dict[str, UUID], _StubDB]:
    paylist = _module(PAYLIST_ID, DEPT_ID, "Paylist")
    disb = _module(DISB_ID, DEPT_ID, "Disbursement")
    other = _module(OTHER_MOD_ID, OTHER_DEPT_ID, "Finance")

    status_f = _field(
        uuid7(),
        "Status",
        FieldType.SELECT,
        config={
            "options": [{"id": "draft", "label": "Draft"}, {"id": "approved", "label": "Approved"}]
        },
    )
    salary_f = _field(uuid7(), "Salary", FieldType.DECIMAL)
    tax_f = _field(uuid7(), "Tax", FieldType.DECIMAL)
    take_home_f = _field(
        uuid7(),
        "Take-home",
        FieldType.CALCULATED,
        config={
            "kind": "formula",
            "result_type": "decimal",
            "expression": f"{{f:{salary_f.id}}} - {{f:{tax_f.id}}}",
        },
    )
    repaired_f = _field(
        uuid7(),
        "Repaired",
        FieldType.CALCULATED,
        config={"kind": "formula", "result_type": "decimal", "repair": {"reason": "field_closed"}},
    )
    approver_f = _field(uuid7(), "Approver", FieldType.USER)
    review_date_f = _field(uuid7(), "Review date", FieldType.DATE)
    rec_link_f = _field(
        uuid7(),
        "Disbursement",
        FieldType.RELATIONSHIP,
        target_module_id=DISB_ID,
        multiple_targets=False,
        multiple_sources=True,
    )
    many_link_f = _field(
        uuid7(),
        "ManyDisb",
        FieldType.RELATIONSHIP,
        target_module_id=DISB_ID,
        multiple_targets=True,
        multiple_sources=True,
    )

    disb_amount_f = _field(uuid7(), "Amount", FieldType.DECIMAL, module_id=DISB_ID, required=True)
    disb_note_f = _field(uuid7(), "Note", FieldType.TEXT, module_id=DISB_ID)
    disb_calc_f = _field(
        uuid7(),
        "Calc",
        FieldType.CALCULATED,
        module_id=DISB_ID,
        config={"kind": "formula", "result_type": "decimal"},
    )
    disb_link_f = _field(
        uuid7(),
        "Paylist",
        FieldType.RELATIONSHIP,
        module_id=DISB_ID,
        target_module_id=PAYLIST_ID,
        multiple_targets=False,
        multiple_sources=True,
    )
    wrong_link_f = _field(
        uuid7(),
        "Wrong",
        FieldType.RELATIONSHIP,
        module_id=DISB_ID,
        target_module_id=OTHER_MOD_ID,
        multiple_targets=False,
        multiple_sources=True,
    )
    other_field_f = _field(uuid7(), "Secret", FieldType.TEXT, module_id=OTHER_MOD_ID)
    other_link_f = _field(
        uuid7(),
        "Paylist",
        FieldType.RELATIONSHIP,
        module_id=OTHER_MOD_ID,
        target_module_id=PAYLIST_ID,
        multiple_targets=False,
        multiple_sources=True,
    )

    dept_channel = CommsConversation(
        id=uuid7(),
        org_id=ORG_ID,
        kind="channel",
        scope="department",
        department_id=DEPT_ID,
        name="payroll",
        created_by=ACTOR_ID,
        is_deleted=False,
        deleted_at=None,
        archived_at=None,
    )
    other_channel = CommsConversation(
        id=uuid7(),
        org_id=ORG_ID,
        kind="channel",
        scope="department",
        department_id=OTHER_DEPT_ID,
        name="finance",
        created_by=ACTOR_ID,
        is_deleted=False,
        deleted_at=None,
        archived_at=None,
    )
    org_channel = CommsConversation(
        id=uuid7(),
        org_id=ORG_ID,
        kind="channel",
        scope="organization",
        department_id=None,
        name="general",
        created_by=ACTOR_ID,
        is_deleted=False,
        deleted_at=None,
        archived_at=None,
    )
    dept_board = Board(
        id=uuid7(),
        org_id=ORG_ID,
        scope=BoardScope.DEPARTMENT.value,
        department_id=DEPT_ID,
        name="Payroll",
        status=BoardStatus.ACTIVE.value,
        is_deleted=False,
    )
    other_board = Board(
        id=uuid7(),
        org_id=ORG_ID,
        scope=BoardScope.DEPARTMENT.value,
        department_id=OTHER_DEPT_ID,
        name="Finance",
        status=BoardStatus.ACTIVE.value,
        is_deleted=False,
    )
    dept_stage = BoardStage(
        id=uuid7(),
        org_id=ORG_ID,
        board_id=dept_board.id,
        name="To do",
        position=0,
        is_deleted=False,
        archived_at=None,
    )
    other_stage = BoardStage(
        id=uuid7(),
        org_id=ORG_ID,
        board_id=other_board.id,
        name="Elsewhere",
        position=0,
        is_deleted=False,
        archived_at=None,
    )

    group_ok = uuid7()
    reader_ok = uuid7()
    db = _StubDB(
        modules={PAYLIST_ID: paylist, DISB_ID: disb, OTHER_MOD_ID: other},
        fields_by_mod={
            PAYLIST_ID: [
                status_f,
                salary_f,
                tax_f,
                take_home_f,
                repaired_f,
                approver_f,
                review_date_f,
                rec_link_f,
                many_link_f,
            ],
            DISB_ID: [disb_amount_f, disb_note_f, disb_calc_f, disb_link_f, wrong_link_f],
            OTHER_MOD_ID: [other_field_f, other_link_f],
        },
        conversations={
            dept_channel.id: dept_channel,
            other_channel.id: other_channel,
            org_channel.id: org_channel,
        },
        boards=[dept_board, other_board],
        stages={dept_stage.id: dept_stage, other_stage.id: other_stage},
        readers=frozenset({ACTOR_ID, reader_ok}),
        manageable_groups={group_ok},
    )
    fields = {
        "status": status_f,
        "salary": salary_f,
        "tax": tax_f,
        "take_home": take_home_f,
        "repaired": repaired_f,
        "approver": approver_f,
        "review_date": review_date_f,
        "rec_link": rec_link_f,
        "many_link": many_link_f,
        "disb_amount": disb_amount_f,
        "disb_note": disb_note_f,
        "disb_calc": disb_calc_f,
        "disb_link": disb_link_f,
        "wrong_link": wrong_link_f,
        "other_link": other_link_f,
        "other_field": other_field_f,
    }
    ids = {
        "dept_channel_id": dept_channel.id,
        "other_channel_id": other_channel.id,
        "org_channel_id": org_channel.id,
        "dept_stage_id": dept_stage.id,
        "other_stage_id": other_stage.id,
        "group_ok": group_ok,
        "reader_ok": reader_ok,
    }
    return paylist, fields, ids, db


def test_automation_models_metadata_constraints_and_registry() -> None:
    """All 3 tables register in Base.metadata with JSONB(none_as_null=True) and RLS checks."""

    assert hasattr(model_registry, "Automation")
    assert hasattr(model_registry, "AutomationRun")
    assert hasattr(model_registry, "AutomationPost")
    assert issubclass(auto_models.Automation, BaseModel)
    assert issubclass(auto_models.AutomationRun, Base)
    assert issubclass(auto_models.AutomationPost, Base)

    assert {"automations", "automation_runs", "automation_posts"} <= set(Base.metadata.tables)
    auto_table = Base.metadata.tables["automations"]
    assert isinstance(auto_table.c.when_condition.type, JSONB)
    assert auto_table.c.when_condition.type.none_as_null is True
    assert isinstance(auto_table.c.repair.type, JSONB)
    assert auto_table.c.repair.type.none_as_null is True

    checks = {c.name for c in auto_table.constraints if isinstance(c, CheckConstraint)}
    assert "ck_automations_deletion_state" in checks
    assert "ck_automations_when_kind" in checks
    assert "ck_automations_when_shape" in checks
    assert "ck_automations_repair_disabled" in checks
    assert NotificationKind.AUTOMATION_NOTICE == "automation-notice"
    notif_checks = {
        c.name for c in InAppNotification.__table__.constraints if isinstance(c, CheckConstraint)
    }
    assert "ck_in_app_notifications_reference" in notif_checks


def test_create_schema_forbids_enabled_extra_and_enforces_limits() -> None:
    """Create schema rejects enabled, >10 conditions, 0 or >10 actions, and empty notify."""

    fid = uuid7()
    valid_action = {"kind": "set_field", "field_id": str(fid), "value": {"literal": 10}}

    with pytest.raises(ValidationError):
        schemas.AutomationCreateRequest.model_validate(
            {
                "name": "Rule",
                "when_kind": "record-created",
                "enabled": True,
                "actions": [valid_action],
            }
        )
    with pytest.raises(ValidationError):
        schemas.AutomationCreateRequest.model_validate(
            {
                "name": "Rule",
                "when_kind": "record-created",
                "actions": [],
            }
        )
    with pytest.raises(ValidationError):
        schemas.AutomationCreateRequest.model_validate(
            {
                "name": "Rule",
                "when_kind": "record-created",
                "actions": [valid_action] * 11,
            }
        )
    with pytest.raises(ValidationError):
        schemas.AutomationCreateRequest.model_validate(
            {
                "name": "Rule",
                "when_kind": "record-created",
                "conditions": [{"left": f"{{f:{fid}}}", "operator": "=", "right": {"literal": 1}}]
                * 11,
                "actions": [valid_action],
            }
        )
    with pytest.raises(ValidationError):
        schemas.AutomationCreateRequest.model_validate(
            {
                "name": "Rule",
                "when_kind": "record-created",
                "actions": [{"kind": "notify", "message": "Hello"}],
            }
        )


def test_validate_automation_normalizes_valid_rule_with_all_action_kinds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Valid threshold-crossed rule with CO-2 condition and all 5 actions normalizes cleanly."""

    module, f, ids, db = _world()
    _patch_validation_queries(monkeypatch, db)
    payload = schemas.AutomationCreateRequest.model_validate(
        {
            "name": "Payroll flow",
            "when_kind": "threshold-crossed",
            "when_field_id": f["take_home"].id,
            "when_condition": {
                "left": "{Take-home}",
                "operator": "<",
                "right": "{Salary} * 0.1",
            },
            "match": "all",
            "conditions": [
                {
                    "left": "{Disbursement → Amount}",
                    "operator": ">=",
                    "right": {"literal": "100"},
                },
                {
                    "left": "{Salary} + {Tax}",
                    "operator": ">",
                    "right": "{Take-home}",
                },
                {
                    "left": "{Status}",
                    "operator": "not_empty",
                    "right": None,
                },
            ],
            "actions": [
                {
                    "kind": "set_field",
                    "field_id": f["tax"].id,
                    "value": {"expression": "ROUND({Salary} * 0.15, 2)"},
                },
                {
                    "kind": "create_record",
                    "module_id": DISB_ID,
                    "link_field_id": f["disb_link"].id,
                    "values": [
                        {"field_id": f["disb_amount"].id, "value": {"copy": f["take_home"].id}},
                        {"field_id": f["disb_note"].id, "value": {"literal": None}},
                    ],
                },
                {
                    "kind": "notify",
                    "user_ids": [ids["reader_ok"]],
                    "group_ids": [ids["group_ok"]],
                    "user_field_ids": [f["approver"].id],
                    "message": "Pay {Disbursement → Amount} for {Salary}",
                },
                {
                    "kind": "post",
                    "conversation_id": ids["dept_channel_id"],
                    "message": "Posted {Status}",
                },
                {
                    "kind": "board_card",
                    "title": "Review {Status}",
                    "description": "Amount {Take-home}",
                    "stage_id": ids["dept_stage_id"],
                },
            ],
        }
    )

    out = validate.validate_automation_definition(
        db=cast(Session, db),
        module=module,
        actor=_actor(),
        payload=payload,
    )

    assert out["when_field_id"] == f["take_home"].id
    assert out["when_condition"] == {
        "left": f"{{f:{f['take_home'].id}}}",
        "operator": "<",
        "right": f"{{f:{f['salary'].id}}} * 0.1",
    }
    assert out["conditions"][0] == {
        "left": f"{{l:{f['rec_link'].id}:out:{f['disb_amount'].id}}}",
        "operator": ">=",
        "right": {"literal": "100"},
    }
    assert out["actions"][0]["value"] == {"expression": f"ROUND({{f:{f['salary'].id}}} * 0.15, 2)"}
    assert out["actions"][1]["values"][1]["value"] == {"literal": None}
    assert out["actions"][2]["message"] == (
        f"Pay {{l:{f['rec_link'].id}:out:{f['disb_amount'].id}}} for {{f:{f['salary'].id}}}"
    )


def test_validate_automation_allows_other_department_create_record(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A1, A10, A11: record-based When kinds may target another department's module."""

    module, f, ids, db = _world()
    _patch_validation_queries(monkeypatch, db)
    action = {
        "kind": "create_record",
        "module_id": OTHER_MOD_ID,
        "link_field_id": f["other_link"].id,
        "values": [{"field_id": f["other_field"].id, "value": {"literal": "note"}}],
    }
    cases = [
        ("record-created", {}),
        ("field-changed", {}),
        (
            "threshold-crossed",
            {
                "when_field_id": f["salary"].id,
                "when_condition": {
                    "left": "{Salary}",
                    "operator": ">",
                    "right": {"literal": "0"},
                },
            },
        ),
    ]
    for when_kind, extras in cases:
        payload = schemas.AutomationCreateRequest.model_validate(
            {
                "name": f"Cross-department {when_kind}",
                "when_kind": when_kind,
                **extras,
                "actions": [action],
            }
        )

        out = validate.validate_automation_definition(
            db=cast(Session, db),
            module=module,
            actor=_actor(),
            payload=payload,
        )

        assert out["when_kind"] == when_kind
        assert out["actions"][0]["module_id"] == str(OTHER_MOD_ID)
        # The stored action stays round-trippable; AutomationResponse adds the marker.
        assert "cross_department" not in out["actions"][0]


@pytest.mark.parametrize("when_kind", ["schedule", "date-reached"])
def test_validate_automation_refuses_a_foreign_create_on_a_time_rule(
    monkeypatch: pytest.MonkeyPatch, when_kind: str
) -> None:
    """A11, AP-12: a schedule or date-reached rule creates only in this department."""

    module, f, _ids, db = _world()
    _patch_validation_queries(monkeypatch, db)
    raw: dict[str, Any] = {
        "name": "Time rule cross create",
        "when_kind": when_kind,
        "actions": [
            {
                "kind": "create_record",
                "module_id": OTHER_MOD_ID,
                "link_field_id": None if when_kind == "schedule" else f["other_link"].id,
                "values": [],
            }
        ],
    }
    if when_kind == "schedule":
        raw["schedule"] = {"cadence": "daily", "time": "09:00"}
    else:
        raw["when_field_id"] = str(f["review_date"].id)
        raw["when_offset_days"] = 0

    payload = schemas.AutomationCreateRequest.model_validate(raw)
    with pytest.raises(HTTPException) as err:
        validate.validate_automation_definition(
            db=cast(Session, db),
            module=module,
            actor=_actor(),
            payload=payload,
        )
    assert err.value.status_code == 422
    assert err.value.detail == {
        "code": "automation_invalid",
        "message": "Scheduled workflows can only create records in this department",
        "path": "actions[0].module_id",
        "reason": "outside_department",
    }


def _invalid_case(
    db: _StubDB,
    module: Module,
    raw: dict[str, Any],
) -> tuple[str, str]:
    payload = schemas.AutomationCreateRequest.model_validate(raw)
    with pytest.raises(HTTPException) as err:
        validate.validate_automation_definition(
            db=cast(Session, db),
            module=module,
            actor=_actor(),
            payload=payload,
        )
    assert err.value.status_code == 422
    detail = err.value.detail
    assert detail["code"] == "automation_invalid"
    return detail["reason"], detail["path"]


def test_validate_automation_refuses_invalid_targets_reach_and_references(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Every save-time validation failure reports the documented 422 reason and path."""

    module, f, ids, db = _world()
    _patch_validation_queries(monkeypatch, db)
    base_action = {"kind": "set_field", "field_id": f["tax"].id, "value": {"literal": 10}}

    cases: list[tuple[dict[str, Any], str, str]] = [
        (
            {
                "name": "Calculated target",
                "when_kind": "record-created",
                "actions": [
                    {"kind": "set_field", "field_id": f["take_home"].id, "value": {"literal": 1}}
                ],
            },
            "target_not_writable",
            "actions[0].field_id",
        ),
        (
            {
                "name": "Relationship target",
                "when_kind": "record-created",
                "actions": [
                    {"kind": "set_field", "field_id": f["rec_link"].id, "value": {"literal": "x"}}
                ],
            },
            "target_not_writable",
            "actions[0].field_id",
        ),
        (
            {
                "name": "Missing target",
                "when_kind": "record-created",
                "actions": [{"kind": "set_field", "field_id": uuid7(), "value": {"literal": 1}}],
            },
            "field_unavailable",
            "actions[0].field_id",
        ),
        (
            {
                "name": "Path in set_field expr",
                "when_kind": "record-created",
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": f["tax"].id,
                        "value": {"expression": "{Disbursement → Amount}"},
                    }
                ],
            },
            "expression_invalid",
            "actions[0].value",
        ),
        (
            {
                "name": "Expr on non-numeric target",
                "when_kind": "record-created",
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": f["status"].id,
                        "value": {"expression": "{Salary} + 1"},
                    }
                ],
            },
            "expression_invalid",
            "actions[0].value",
        ),
        (
            {
                "name": "Wrong link field",
                "when_kind": "record-created",
                "actions": [
                    {
                        "kind": "create_record",
                        "module_id": DISB_ID,
                        "link_field_id": f["wrong_link"].id,
                        "values": [],
                    }
                ],
            },
            "link_not_to_this_module",
            "actions[0].link_field_id",
        ),
        (
            {
                "name": "Create calculated value field",
                "when_kind": "record-created",
                "actions": [
                    {
                        "kind": "create_record",
                        "module_id": DISB_ID,
                        "link_field_id": f["disb_link"].id,
                        "values": [{"field_id": f["disb_calc"].id, "value": {"literal": 1}}],
                    }
                ],
            },
            "target_not_writable",
            "actions[0].values[0].field_id",
        ),
        (
            {
                "name": "Non-reader notify",
                "when_kind": "record-created",
                "actions": [
                    {"kind": "notify", "user_ids": [uuid7()], "message": "Hi"},
                ],
            },
            "recipient_not_reader",
            "actions[0].user_ids",
        ),
        (
            {
                "name": "Unmanageable group notify",
                "when_kind": "record-created",
                "actions": [
                    {"kind": "notify", "group_ids": [uuid7()], "message": "Hi"},
                ],
            },
            "group_not_manageable",
            "actions[0].group_ids",
        ),
        (
            {
                "name": "Non-user field notify",
                "when_kind": "record-created",
                "actions": [
                    {"kind": "notify", "user_field_ids": [f["salary"].id], "message": "Hi"},
                ],
            },
            "field_unavailable",
            "actions[0].user_field_ids",
        ),
        (
            {
                "name": "Bad template notify",
                "when_kind": "record-created",
                "actions": [
                    {
                        "kind": "notify",
                        "user_ids": [ids["reader_ok"]],
                        "message": "Hi {NoSuchField}",
                    },
                ],
            },
            "template_invalid",
            "actions[0].message",
        ),
        (
            {
                "name": "Post other dept channel",
                "when_kind": "record-created",
                "actions": [
                    {"kind": "post", "conversation_id": ids["other_channel_id"], "message": "Hi"},
                ],
            },
            "outside_department",
            "actions[0].conversation_id",
        ),
        (
            {
                "name": "Post org channel",
                "when_kind": "record-created",
                "actions": [
                    {"kind": "post", "conversation_id": ids["org_channel_id"], "message": "Hi"},
                ],
            },
            "outside_department",
            "actions[0].conversation_id",
        ),
        (
            {
                "name": "Board stage outside dept",
                "when_kind": "record-created",
                "actions": [
                    {"kind": "board_card", "title": "Check", "stage_id": ids["other_stage_id"]},
                ],
            },
            "outside_department",
            "actions[0].stage_id",
        ),
        (
            {
                "name": "Missing board stage",
                "when_kind": "record-created",
                "actions": [
                    {"kind": "board_card", "title": "Check", "stage_id": uuid7()},
                ],
            },
            "field_unavailable",
            "actions[0].stage_id",
        ),
        (
            {
                "name": "Duplicate create_record field",
                "when_kind": "record-created",
                "actions": [
                    {
                        "kind": "create_record",
                        "module_id": DISB_ID,
                        "link_field_id": f["disb_link"].id,
                        "values": [
                            {"field_id": f["disb_note"].id, "value": {"literal": "a"}},
                            {"field_id": f["disb_note"].id, "value": {"literal": "b"}},
                        ],
                    }
                ],
            },
            "target_not_writable",
            "actions[0].values[1].field_id",
        ),
        (
            {
                "name": "Incompatible copy type",
                "when_kind": "record-created",
                "actions": [
                    {
                        "kind": "set_field",
                        "field_id": f["tax"].id,
                        "value": {"copy": f["status"].id},
                    }
                ],
            },
            "expression_invalid",
            "actions[0].value",
        ),
        (
            {
                "name": "Order operator on select",
                "when_kind": "record-created",
                "conditions": [
                    {"left": "{Status}", "operator": "<", "right": {"literal": "draft"}}
                ],
                "actions": [base_action],
            },
            "expression_invalid",
            "conditions[0].operator",
        ),
        (
            {
                "name": "Empty with right",
                "when_kind": "record-created",
                "conditions": [
                    {"left": "{Status}", "operator": "empty", "right": {"literal": "x"}}
                ],
                "actions": [base_action],
            },
            "expression_invalid",
            "conditions[0].right",
        ),
        (
            {
                "name": "Missing right on =",
                "when_kind": "record-created",
                "conditions": [{"left": "{Status}", "operator": "=", "right": None}],
                "actions": [base_action],
            },
            "expression_invalid",
            "conditions[0].right",
        ),
        (
            {
                "name": "Incompatible right field",
                "when_kind": "record-created",
                "conditions": [{"left": "{Status}", "operator": "=", "right": "{Salary}"}],
                "actions": [base_action],
            },
            "expression_invalid",
            "conditions[0].right",
        ),
        (
            {
                "name": "Record created with field",
                "when_kind": "record-created",
                "when_field_id": f["salary"].id,
                "actions": [base_action],
            },
            "field_unavailable",
            "when_field_id",
        ),
        (
            {
                "name": "Field changed with condition",
                "when_kind": "field-changed",
                "when_field_id": f["salary"].id,
                "when_condition": {"left": "{Salary}", "operator": ">", "right": {"literal": 0}},
                "actions": [base_action],
            },
            "expression_invalid",
            "when_condition",
        ),
        (
            {
                "name": "Threshold missing field",
                "when_kind": "threshold-crossed",
                "actions": [base_action],
            },
            "field_unavailable",
            "when_field_id",
        ),
        (
            {
                "name": "Threshold missing condition",
                "when_kind": "threshold-crossed",
                "when_field_id": f["salary"].id,
                "actions": [base_action],
            },
            "expression_invalid",
            "when_condition",
        ),
        (
            {
                "name": "Threshold mismatched left",
                "when_kind": "threshold-crossed",
                "when_field_id": f["salary"].id,
                "when_condition": {"left": "{Tax}", "operator": "<", "right": {"literal": 0}},
                "actions": [base_action],
            },
            "expression_invalid",
            "when_condition.left",
        ),
        (
            {
                "name": "Multi-valued path in condition",
                "when_kind": "record-created",
                "conditions": [
                    {"left": "{ManyDisb → Amount}", "operator": ">", "right": {"literal": 0}}
                ],
                "actions": [base_action],
            },
            "field_unavailable",
            "conditions[0].left",
        ),
    ]

    for raw, expected_reason, expected_path in cases:
        reason, path = _invalid_case(db, module, raw)
        assert (reason, path) == (expected_reason, expected_path), raw["name"]
