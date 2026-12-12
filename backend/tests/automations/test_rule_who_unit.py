"""Unit tests for SP-U5: event person stamping and CO-3 ('who made the change') rule conditions."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.access.policy import service as policy_service
from app.systems.access.users.models import User
from app.systems.manage.audit.context import AUDIT_CONTEXT_KEY, AuditContext, set_audit_actor
from app.systems.sandbox.automations import conditions as cond_mod
from app.systems.sandbox.automations import engine as engine_mod
from app.systems.sandbox.automations import repair as repair_mod
from app.systems.sandbox.automations import schemas, trials, validate
from app.systems.sandbox.automations.models import Automation, AutomationRun
from app.systems.sandbox.calculated import settle_effects
from app.systems.sandbox.calculated.settle import RecordChange, SettleCause
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent, TriggerEventState
from app.systems.sandbox.record_triggers.outbox import (
    enqueue_child_created_event,
    enqueue_child_field_event,
    enqueue_record_event,
)
from app.systems.sandbox.records.models import Record

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f7001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f7002")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000f7003")
USER_A = UUID("018f0000-0000-7000-8000-0000000f7004")
USER_B = UUID("018f0000-0000-7000-8000-0000000f7005")
GROUP_LIVE = UUID("018f0000-0000-7000-8000-0000000f7006")
GROUP_OTHER = UUID("018f0000-0000-7000-8000-0000000f7007")
GROUP_DELETED = UUID("018f0000-0000-7000-8000-0000000f7008")
NOW = datetime(2026, 12, 7, 8, 0, tzinfo=UTC)


class _OutboxDB:
    def __init__(self, actor_id: UUID | None = None) -> None:
        self.info: dict[str, Any] = {}
        if actor_id is not None:
            self.info[AUDIT_CONTEXT_KEY] = AuditContext(performed_by=actor_id)
        self.added: list[Any] = []

    def add(self, item: Any) -> None:
        self.added.append(item)

    def flush(self) -> None:
        pass


def _as_session(fake: Any) -> Session:
    return cast(Session, fake)


def _field(
    field_id: UUID,
    name: str,
    field_type: FieldType,
    *,
    config: dict[str, Any] | None = None,
    deleted: bool = False,
) -> Field:
    return Field(
        id=field_id,
        org_id=ORG_ID,
        module_id=MODULE_ID,
        name=name,
        type=field_type,
        required=False,
        position=0,
        is_deleted=deleted,
        config=config or {},
        created_at=NOW,
        updated_at=NOW,
    )


def _module() -> Module:
    return Module(
        id=MODULE_ID,
        org_id=ORG_ID,
        department_id=DEPT_ID,
        module_name="Requests",
        is_deleted=False,
        created_at=NOW,
        updated_at=NOW,
    )


def _actor(user_id: UUID = USER_A, display_name: str = "Alice") -> User:
    return User(
        id=user_id,
        username="alice",
        display_name=display_name,
        email="alice@example.com",
        status="active",
        is_deleted=False,
    )


def _rule(
    conditions: list[dict[str, Any]],
    *,
    match: str = "all",
    when_kind: str = "field-changed",
) -> Automation:
    return Automation(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        added_by_department_id=DEPT_ID,
        name="Notify approver",
        enabled=True,
        when_kind=when_kind,
        when_field_id=None,
        when_condition=None,
        match=match,
        conditions=conditions,
        actions=[{"kind": "set_field", "field_id": str(uuid7()), "value": {"literal": "ok"}}],
        repair=None,
        position=0,
        is_deleted=False,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )


def test_outbox_and_settle_effects_stamp_event_performed_by(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """SP-D12: root and D6b events take audit actor; child automation/trigger events get None."""

    monkeypatch.setattr(
        "app.systems.sandbox.record_triggers.outbox.has_feature", lambda *_a: True
    )
    monkeypatch.setattr(settle_effects.rollups, "has_feature", lambda *_a: True)

    rec = Record(id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, data={"f": "1"})
    db_user = _OutboxDB(USER_A)
    created_ev = enqueue_record_event(_as_session(db_user), rec, previous=None)
    assert created_ev is not None
    assert created_ev.performed_by == USER_A

    db_anon = _OutboxDB(None)
    anon_ev = enqueue_record_event(_as_session(db_anon), rec, previous={"f": "0"})
    assert anon_ev is not None
    assert anon_ev.performed_by is None

    # Child events always stamp performed_by=None even if session has an actor.
    child_field = enqueue_child_field_event(
        _as_session(db_user),
        record=rec,
        previous={"f": "0"},
        parent=created_ev,
        action_budget=99,
    )
    assert child_field is not None
    assert child_field.performed_by is None

    child_created = enqueue_child_created_event(
        _as_session(db_user),
        record=rec,
        parent=created_ev,
        action_budget=98,
    )
    assert child_created is not None
    assert child_created.performed_by is None

    # D6b events (own_link_changed + changed_dependents) inherit audit actor; None when rule writes.
    dep_rec = Record(id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, data={})
    db_d6b = _OutboxDB(USER_B)
    settle_effects.emit_dependent_effects(
        _as_session(db_d6b),
        [RecordChange(record=rec, previous_data={"f": "0"}, event=None)],
        SettleCause(root_id=None, depth=0, budget=100),
        [(rec, ["c1"], {"c1": "2"}, {"c1": "1"})],
        [(dep_rec, ["c2"], {"c2": "3"}, {"c2": "1"})],
    )
    d6b_events = [item for item in db_d6b.added if isinstance(item, RecordTriggerEvent)]
    assert len(d6b_events) == 2
    assert [ev.performed_by for ev in d6b_events] == [USER_B, USER_B]

    db_rule_d6b = _OutboxDB(None)
    settle_effects.emit_dependent_effects(
        _as_session(db_rule_d6b),
        [RecordChange(record=rec, previous_data={"f": "0"}, event=None)],
        SettleCause(root_id=uuid7(), depth=1, budget=99),
        [],
        [(dep_rec, ["c2"], {"c2": "3"}, {"c2": "1"})],
    )
    rule_events = [item for item in db_rule_d6b.added if isinstance(item, RecordTriggerEvent)]
    assert len(rule_events) == 1
    assert rule_events[0].performed_by is None


def test_co3_schemas_reject_extra_fields_and_invalid_operators() -> None:
    """Spec 5.1: CO-3 union validates both who shapes with extra='forbid'."""

    with pytest.raises(ValidationError):
        schemas.AutomationCreateRequest.model_validate(
            {
                "name": "Bad extra",
                "when_kind": "record-created",
                "conditions": [{"who": "in_group", "group_id": str(GROUP_LIVE), "extra": 1}],
                "actions": [{"kind": "board_card", "title": "Ping"}],
            }
        )
    with pytest.raises(ValidationError):
        schemas.AutomationCreateRequest.model_validate(
            {
                "name": "Mismatch",
                "when_kind": "record-created",
                "conditions": [{"who": "in_group", "field_id": str(uuid7())}],
                "actions": [{"kind": "board_card", "title": "Ping"}],
            }
        )


def test_validate_co3_conditions_and_when_refusal(monkeypatch: pytest.MonkeyPatch) -> None:
    """Spec 5.1: validates manageable groups, stored user fields, limit 10, and when refusal."""

    approver_id = uuid7()
    calc_user_id = uuid7()
    text_id = uuid7()
    fields = [
        _field(approver_id, "Approver", FieldType.USER),
        _field(
            calc_user_id,
            "Approver Lookup",
            FieldType.CALCULATED,
            config={"kind": "lookup", "result_type": "user", "repair": None},
        ),
        _field(text_id, "Notes", FieldType.TEXT),
    ]
    mod = _module()
    monkeypatch.setattr(validate, "_live_module_fields", lambda _db, _mid: fields)
    monkeypatch.setattr(validate, "_all_live_org_modules", lambda _db, _org: {MODULE_ID: mod})
    monkeypatch.setattr(validate, "_all_live_org_links", lambda _db, _org: [])
    monkeypatch.setattr(validate, "_all_live_non_rel_fields", lambda _db, _org, _mids: fields)
    monkeypatch.setattr(
        validate,
        "_manageable_group_ids",
        lambda _db, _org, _actor, gids: [g for g in gids if g == GROUP_LIVE],
    )

    db = cast(Session, SimpleNamespace(info={}))
    actor = _actor()

    action = {"kind": "set_field", "field_id": str(text_id), "value": {"literal": "ok"}}
    valid_payload = schemas.AutomationCreateRequest.model_validate(
        {
            "name": "Valid CO-3",
            "when_kind": "field-changed",
            "conditions": [
                {"who": "in_group", "group_id": str(GROUP_LIVE)},
                {"who": "is_field", "field_id": str(approver_id)},
            ],
            "actions": [action],
        }
    )
    out = validate.validate_automation_definition(
        db=db, module=mod, actor=actor, payload=valid_payload
    )
    assert out["conditions"] == [
        {"who": "in_group", "group_id": str(GROUP_LIVE)},
        {"who": "is_field", "field_id": str(approver_id)},
    ]

    # Unmanageable group -> 422 group_not_manageable
    bad_group = schemas.AutomationCreateRequest.model_validate(
        {
            "name": "Bad group",
            "when_kind": "field-changed",
            "conditions": [{"who": "not_in_group", "group_id": str(GROUP_OTHER)}],
            "actions": [action],
        }
    )
    with pytest.raises(HTTPException) as err_group:
        validate.validate_automation_definition(db=db, module=mod, actor=actor, payload=bad_group)
    assert err_group.value.status_code == 422
    assert err_group.value.detail["reason"] == "group_not_manageable"
    assert err_group.value.detail["path"] == "conditions[0].group_id"

    # Non-user or calculated user field -> 422 field_unavailable
    for bad_fid in (calc_user_id, text_id, uuid7()):
        bad_field = schemas.AutomationCreateRequest.model_validate(
            {
                "name": "Bad field",
                "when_kind": "field-changed",
                "conditions": [{"who": "is_not_field", "field_id": str(bad_fid)}],
                "actions": [action],
            }
        )
        with pytest.raises(HTTPException) as err_field:
            validate.validate_automation_definition(
                db=db, module=mod, actor=actor, payload=bad_field
            )
        assert err_field.value.status_code == 422
        assert err_field.value.detail["reason"] == "field_unavailable"
        assert err_field.value.detail["path"] == "conditions[0].field_id"

    # CO-3 in when_condition -> 422 who_not_allowed_in_when
    bad_when = schemas.AutomationCreateRequest.model_validate(
        {
            "name": "Bad when",
            "when_kind": "threshold-crossed",
            "when_field_id": str(approver_id),
            "when_condition": {"who": "in_group", "group_id": str(GROUP_LIVE)},
            "conditions": [],
            "actions": [action],
        }
    )
    with pytest.raises(HTTPException) as err_when:
        validate.validate_automation_definition(db=db, module=mod, actor=actor, payload=bad_when)
    assert err_when.value.status_code == 422
    assert err_when.value.detail["reason"] == "who_not_allowed_in_when"
    assert err_when.value.detail["path"] == "when_condition"


@pytest.mark.parametrize(
    ("cond_template", "person", "people", "expected_met", "expected_reason"),
    [
        # No person -> NOT MET for ALL four operators, including negations (SP-D11).
        ({"who": "in_group", "group_id": str(GROUP_LIVE)}, None, {}, False, "no_person"),
        ({"who": "not_in_group", "group_id": str(GROUP_LIVE)}, None, {}, False, "no_person"),
        (
            {"who": "is_field", "field_id": "APPROVER"},
            None,
            {"APPROVER": str(USER_A)},
            False,
            "no_person",
        ),
        (
            {"who": "is_not_field", "field_id": "APPROVER"},
            None,
            {"APPROVER": str(USER_A)},
            False,
            "no_person",
        ),
        # in_group
        ({"who": "in_group", "group_id": str(GROUP_LIVE)}, USER_A, {}, True, None),
        ({"who": "in_group", "group_id": str(GROUP_OTHER)}, USER_A, {}, False, None),
        ({"who": "in_group", "group_id": str(GROUP_DELETED)}, USER_A, {}, False, None),
        # not_in_group: live group & not member -> True; member -> False; deleted/missing -> False
        ({"who": "not_in_group", "group_id": str(GROUP_OTHER)}, USER_A, {}, True, None),
        ({"who": "not_in_group", "group_id": str(GROUP_LIVE)}, USER_A, {}, False, None),
        ({"who": "not_in_group", "group_id": str(GROUP_DELETED)}, USER_A, {}, False, None),
        # is_field
        (
            {"who": "is_field", "field_id": "APPROVER"},
            USER_A,
            {"APPROVER": str(USER_A)},
            True,
            None,
        ),
        (
            {"who": "is_field", "field_id": "APPROVER"},
            USER_A,
            {"APPROVER": str(USER_B)},
            False,
            None,
        ),
        ({"who": "is_field", "field_id": "APPROVER"}, USER_A, {}, False, None),
        ({"who": "is_field", "field_id": "APPROVER"}, USER_A, {"APPROVER": None}, False, None),
        # is_not_field: non-empty & differs -> True; same -> False; empty -> False
        (
            {"who": "is_not_field", "field_id": "APPROVER"},
            USER_A,
            {"APPROVER": str(USER_B)},
            True,
            None,
        ),
        (
            {"who": "is_not_field", "field_id": "APPROVER"},
            USER_A,
            {"APPROVER": str(USER_A)},
            False,
            None,
        ),
        ({"who": "is_not_field", "field_id": "APPROVER"}, USER_A, {}, False, None),
        ({"who": "is_not_field", "field_id": "APPROVER"}, USER_A, {"APPROVER": None}, False, None),
    ],
)
def test_evaluate_co3_conditions_table(
    monkeypatch: pytest.MonkeyPatch,
    cond_template: dict[str, Any],
    person: UUID | None,
    people: dict[str, Any],
    expected_met: bool,
    expected_reason: str | None,
) -> None:
    """SP-D11, spec 5.2: all CO-3 operators fail closed on no person, empty, deleted groups."""

    approver_id = uuid7()
    fields_by_id = {approver_id: _field(approver_id, "Approver", FieldType.USER)}
    cond = dict(cond_template)
    if cond.get("field_id") == "APPROVER":
        cond["field_id"] = str(approver_id)
    mapped_people = {
        (str(approver_id) if k == "APPROVER" else k): v for k, v in people.items()
    }

    monkeypatch.setattr(
        policy_service,
        "live_group_ids",
        lambda _db, uid: {GROUP_LIVE} if uid == USER_A else set(),
    )
    monkeypatch.setattr(
        cond_mod,
        "_live_group_ids_in_org",
        lambda _db, _org_id, group_ids: {
            gid for gid in group_ids if gid in {GROUP_LIVE, GROUP_OTHER}
        },
        raising=False,
    )

    rec = Record(id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, data={})
    db = Mock(spec=Session)
    who = cond_mod.WhoFacts(person=person, people=mapped_people)
    met, details = cond_mod.evaluate_conditions_with_details(
        db, _rule([cond]), rec, fields_by_id, own_calculated={}, who=who
    )
    assert met is expected_met
    assert details == [
        {"index": 0, "met": expected_met, "left_value": None, "reason": expected_reason}
    ]


def test_engine_passes_who_facts_and_sets_no_person_skip_message(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Spec 5.2: engine passes previous_values/values and sets no-person skip message."""

    approver_id = uuid7()
    fields = {approver_id: _field(approver_id, "Approver", FieldType.USER)}
    mod = _module()
    rec = Record(
        id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, data={str(approver_id): str(USER_B)}
    )
    rule = _rule([{"who": "is_field", "field_id": str(approver_id)}])

    captured: list[cond_mod.WhoFacts | None] = []

    def fake_eval(
        _db: Session,
        _rule: Automation,
        _rec: Record,
        _fields: Any,
        **kwargs: Any,
    ) -> tuple[bool, list[dict[str, Any]]]:
        who = kwargs.get("who")
        captured.append(who)
        if who is None or who.person is None:
            return False, [{"index": 0, "met": False, "left_value": None, "reason": "no_person"}]
        return False, [{"index": 0, "met": False, "left_value": None, "reason": None}]

    monkeypatch.setattr(engine_mod, "has_feature", lambda *_a: True)
    monkeypatch.setattr(engine_mod, "_load_enabled_rules", lambda *_a: [rule])
    monkeypatch.setattr(engine_mod, "_existing_run_rule_ids", lambda *_a: set())
    monkeypatch.setattr(engine_mod, "when_matches", lambda *_a: True)
    monkeypatch.setattr(engine_mod, "evaluate_conditions_with_details", fake_eval)

    class _FakeNested:
        def commit(self) -> None:
            pass

        def rollback(self) -> None:
            pass

    class _FakeDB:
        def __init__(self) -> None:
            self.info: dict[str, Any] = {}
            self.added: list[Any] = []

        def get(self, model: Any, ident: Any, **_kw: Any) -> Any:
            if model is Module and ident == MODULE_ID:
                return mod
            if model is Record and ident == rec.id:
                return rec
            return None

        def add(self, obj: Any) -> None:
            if getattr(obj, "id", None) is None:
                obj.id = uuid7()
            self.added.append(obj)

        def flush(self) -> None:
            pass

        def begin_nested(self) -> _FakeNested:
            return _FakeNested()

    # 1. field-changed with no person -> reads previous_values, skip message names no person.
    db1 = _FakeDB()
    ev_no_person = RecordTriggerEvent(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        record_id=rec.id,
        event_kind="field-changed",
        changed_field_ids=[str(approver_id)],
        values={str(approver_id): str(USER_B)},
        previous_values={str(approver_id): str(USER_A)},
        performed_by=None,
        depth=0,
        action_budget=100,
        state=TriggerEventState.RUNNING,
        attempt_count=1,
        next_attempt_at=NOW,
    )
    engine_mod.run_automations(_as_session(db1), ev_no_person, ev_no_person, fields, record=rec)
    run1 = next(item for item in db1.added if isinstance(item, AutomationRun))
    assert run1.state == "skipped"
    assert run1.message == "Conditions not met: no person made this change"
    assert captured[-1] == cond_mod.WhoFacts(
        person=None, people={str(approver_id): str(USER_A)}
    )

    # 2. record-created with USER_B -> reads event.values, regular skip message.
    db2 = _FakeDB()
    ev_created = RecordTriggerEvent(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        record_id=rec.id,
        event_kind="record-created",
        changed_field_ids=[str(approver_id)],
        values={str(approver_id): str(USER_B)},
        previous_values={},
        performed_by=USER_B,
        depth=0,
        action_budget=100,
        state=TriggerEventState.RUNNING,
        attempt_count=1,
        next_attempt_at=NOW,
    )
    engine_mod.run_automations(_as_session(db2), ev_created, ev_created, fields, record=rec)
    run2 = next(item for item in db2.added if isinstance(item, AutomationRun))
    assert run2.state == "skipped"
    assert run2.message == "Conditions not met"
    assert captured[-1] == cond_mod.WhoFacts(
        person=USER_B, people={str(approver_id): str(USER_B)}
    )


def test_trial_passes_actor_and_sets_who_as_only_when_co3_present(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Spec 5.2: Try evaluates CO-3 as the person trying and adds who_as when rule has CO-3."""

    approver_id = uuid7()
    fields = [_field(approver_id, "Approver", FieldType.USER)]
    mod = _module()
    rec = Record(
        id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, data={str(approver_id): str(USER_A)}
    )
    actor = _actor(USER_A, "Alice Manager")

    class _TrialDB:
        def __init__(self) -> None:
            self.info: dict[str, Any] = {}
            set_audit_actor(cast(Session, self), actor.id)

        def scalars(self, *_a: Any, **_kw: Any) -> Any:
            return SimpleNamespace(all=lambda: fields)

    captured_who: list[cond_mod.WhoFacts | None] = []

    def fake_eval(
        _db: Session,
        _rule: Automation,
        _rec: Record,
        _fields: Any,
        **kwargs: Any,
    ) -> tuple[bool, list[dict[str, Any]]]:
        captured_who.append(kwargs.get("who"))
        return False, [{"index": 0, "met": False, "left_value": None, "reason": None}]

    monkeypatch.setattr(trials, "evaluate_conditions_with_details", fake_eval)

    draft_who = schemas.AutomationCreateRequest.model_validate(
        {
            "name": "Who trial",
            "when_kind": "field-changed",
            "conditions": [{"who": "is_field", "field_id": str(approver_id)}],
            "actions": [
                {"kind": "set_field", "field_id": str(approver_id), "value": {"literal": None}}
            ],
        }
    )
    res_who = trials.run_automation_trial(
        _as_session(_TrialDB()),
        module=mod,
        record=rec,
        draft=draft_who,
        validated={
            "when_kind": "field-changed",
            "when_field_id": None,
            "when_condition": None,
            "conditions": [{"who": "is_field", "field_id": str(approver_id)}],
            "actions": [],
        },
        actor=actor,
    )
    assert res_who.who_as == "Alice Manager"
    assert captured_who[-1] == cond_mod.WhoFacts(person=USER_A, people=rec.data)

    draft_plain = schemas.AutomationCreateRequest.model_validate(
        {
            "name": "Plain trial",
            "when_kind": "field-changed",
            "conditions": [],
            "actions": [
                {"kind": "set_field", "field_id": str(approver_id), "value": {"literal": None}}
            ],
        }
    )
    res_plain = trials.run_automation_trial(
        _as_session(_TrialDB()),
        module=mod,
        record=rec,
        draft=draft_plain,
        validated={
            "when_kind": "field-changed",
            "when_field_id": None,
            "when_condition": None,
            "conditions": [],
            "actions": [],
        },
        actor=actor,
    )
    assert res_plain.who_as is None


def test_repair_extracts_co3_field_and_group_dependencies() -> None:
    """Spec 5.1: repair extracts field_id from CO-3 conditions."""

    approver_id = uuid7()
    rule = _rule(
        [
            {"who": "is_field", "field_id": str(approver_id)},
            {"who": "in_group", "group_id": str(GROUP_LIVE)},
        ]
    )
    deps = repair_mod.extract_rule_dependencies(rule)
    assert approver_id in deps.field_ids
    assert GROUP_LIVE in deps.group_ids
