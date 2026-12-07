"""Guard and status-path edge paths: malformed stored data and save refusals (S7)."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from uuid6 import uuid7

from app.systems.manage.audit.context import set_audit_actor
from app.systems.sandbox.calculated import rollups
from app.systems.sandbox.fields.models import FieldType
from app.systems.sandbox.guards import evaluate, schemas, service
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.records.models import Record
from tests.guards.test_status_path_unit import (
    MODULE_ID,
    OPT_APPROVED,
    OPT_DRAFT,
    OPT_SUBMITTED,
    ORG_ID,
    PERSON_A,
    _ac23_moves,
    _actor,
    _field,
    _select_field,
    _status_guard,
    _status_paths_mod,
)


def _reason(excinfo: pytest.ExceptionInfo[HTTPException]) -> str:
    return str(excinfo.value.detail["reason"])


def test_status_path_definition_refuses_bad_shape_and_move_shapes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Severity, conditions, required field, and malformed move objects are refused."""

    sp = _status_paths_mod()
    status = _select_field()
    approver = _field(uuid7(), "Approver", FieldType.USER)
    fields = [status, approver]
    original_group_ids = sp._manageable_group_ids
    monkeypatch.setattr(sp, "_manageable_group_ids", lambda *args, **kwargs: [])

    def _expect(reason: str, **overrides: Any) -> None:
        kwargs: dict[str, Any] = {
            "fields": fields,
            "conditions": [],
            "required_field_id": None,
            "status_field_id": status.id,
            "moves": _ac23_moves(approver.id, uuid7()),
            "actor": _actor(),
            "db": SimpleNamespace(info={}),
            **overrides,
        }
        with pytest.raises(HTTPException) as refused:
            service.validate_guard_definition(kind="status_path", **kwargs)
        assert _reason(refused) == reason

    _expect("move_invalid", severity="warn")
    _expect(
        "move_invalid",
        conditions=[{"left": "1", "operator": "=", "right": {"literal": 1}}],
    )
    _expect("move_invalid", required_field_id=status.id)
    _expect("move_invalid", moves=[{"from": "not-a-uuid", "to": OPT_DRAFT, "who": {}}])

    # No groups means no group lookup, even without a session or actor.
    assert original_group_ids(None, ORG_ID, _actor(), []) == []


def test_active_module_status_paths_returns_nothing_without_modules_or_enabled_paths() -> None:
    """An empty module list and a switched-off path (no repair) load no enforcement."""

    sp = _status_paths_mod()
    status = _select_field()
    disabled = _status_guard(status.id, _ac23_moves(uuid7(), uuid7()), enabled=False)
    enabled = _status_guard(status.id, _ac23_moves(uuid7(), uuid7()))

    class _GuardRows:
        def __init__(self, guard_rows: list[ModuleGuard]) -> None:
            self.guard_rows = guard_rows

        def scalars(self, *_args: Any, **_kwargs: Any) -> Any:
            return SimpleNamespace(all=lambda: list(self.guard_rows))

    assert sp.active_module_status_paths(_GuardRows([disabled]), ORG_ID, []) == {}
    assert sp.active_module_status_paths(_GuardRows([disabled]), ORG_ID, [MODULE_ID]) == {}
    loaded = sp.active_module_status_paths(_GuardRows([enabled]), ORG_ID, [MODULE_ID])
    assert loaded == {MODULE_ID: [enabled]}


def test_malformed_option_config_and_field_ids_fall_back_to_placeholders() -> None:
    """A bad options config or a non-UUID field id still produces a readable refusal."""

    sp = _status_paths_mod()
    broken_status = _field(
        uuid7(), "Broken status", FieldType.SELECT, config={"options": "not-a-list"}
    )
    assert sp._options_map(broken_status) == {}
    assert sp._field_label("not-a-uuid", {}) == "(removed field)"

    moves = [
        {
            "from": OPT_DRAFT,
            "to": OPT_SUBMITTED,
            "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
        }
    ]
    guard = _status_guard(broken_status.id, moves)
    record = Record(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        is_deleted=False,
        data={str(broken_status.id): OPT_SUBMITTED},
    )
    errors = sp.evaluate_status_paths_for_change(
        [guard],
        record,
        created=False,
        previous_data={str(broken_status.id): OPT_APPROVED},
        fields_by_id={broken_status.id: broken_status},
        person=PERSON_A,
        get_groups=lambda _uid: frozenset(),
    )
    assert len(errors) == 1
    assert "(removed option) → (removed option) is not allowed." in errors[0].message

    who_guard = _status_guard(
        broken_status.id,
        [
            {
                "from": OPT_DRAFT,
                "to": OPT_SUBMITTED,
                "who": {
                    "group_ids": [],
                    "user_field_ids": ["not-a-uuid"],
                    "except_user_field_ids": [],
                },
            }
        ],
    )
    who_errors = sp.evaluate_status_paths_for_change(
        [who_guard],
        record,
        created=False,
        previous_data={str(broken_status.id): OPT_DRAFT},
        fields_by_id={broken_status.id: broken_status},
        person=PERSON_A,
        get_groups=lambda _uid: frozenset(),
    )
    assert len(who_errors) == 1
    assert "only by the person in (removed field)." in who_errors[0].message


def test_who_allows_ignores_a_malformed_group_id() -> None:
    """A stored group id that is not a UUID cannot grant access."""

    sp = _status_paths_mod()
    assert (
        sp._who_allows(
            {"group_ids": ["not-a-uuid"]},
            person=PERSON_A,
            previous_data=None,
            get_groups=lambda _uid: frozenset(),
        )
        is False
    )


def test_evaluate_skips_other_kinds_disabled_paths_and_other_modules(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Only live, enabled status paths of the changed record's module are judged."""

    sp = _status_paths_mod()
    status = _select_field()
    approver = _field(uuid7(), "Approver", FieldType.USER)
    fields_by_id = {status.id: status, approver.id: approver}
    moves = _ac23_moves(approver.id, uuid7())
    live = _status_guard(status.id, moves)
    disabled = _status_guard(status.id, moves, enabled=False)
    deleted = _status_guard(status.id, moves, deleted=True)
    condition = ModuleGuard(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        added_by_department_id=uuid7(),
        name="Condition guard",
        kind="condition",
        severity="refuse",
        match="all",
        conditions=[{"left": "1", "operator": "=", "right": {"literal": 1}}],
        required_field_id=None,
        status_field_id=None,
        moves=None,
        message="Blocked",
        enabled=True,
        repair=None,
        position=0,
        is_deleted=False,
        created_at=None,
        updated_at=None,
    )
    record = Record(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        is_deleted=False,
        data={str(status.id): OPT_APPROVED},
    )
    assert (
        sp.evaluate_status_paths_for_change(
            [condition, disabled, deleted],
            record,
            created=False,
            previous_data={str(status.id): OPT_DRAFT},
            fields_by_id=fields_by_id,
            person=PERSON_A,
            get_groups=lambda _uid: frozenset(),
        )
        == []
    )

    other_module = uuid7()
    other_record = Record(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=other_module,
        is_deleted=False,
        data={str(status.id): OPT_APPROVED},
    )
    changes = [
        SimpleNamespace(
            record=record, created=False, previous_data={str(status.id): OPT_DRAFT}
        ),
        SimpleNamespace(
            record=other_record, created=False, previous_data={str(status.id): OPT_DRAFT}
        ),
    ]

    monkeypatch.setattr(evaluate, "has_org_guards", lambda _db, _org: True)
    monkeypatch.setattr(rollups, "has_feature", lambda _db, _feature: True)
    monkeypatch.setattr(
        sp, "active_module_status_paths", lambda _db, _org, _mods: {MODULE_ID: [live]}
    )
    monkeypatch.setattr(
        evaluate,
        "_fields_index_for_modules",
        lambda _db, _mods, _loaded: {MODULE_ID: fields_by_id},
    )
    db = SimpleNamespace(info={})
    set_audit_actor(db, PERSON_A)
    errors = sp.evaluate_status_paths(db, ORG_ID, changes, [status])
    assert [error.record_id for error in errors] == [record.id]


def test_guard_service_tolerates_malformed_stored_moves_and_refuses_mixed_kinds() -> None:
    """Malformed stored moves are ignored for dependencies; other kinds refuse status fields."""

    status = _select_field()
    approver = _field(uuid7(), "Approver", FieldType.USER)
    guard = _status_guard(status.id, _ac23_moves(approver.id, uuid7()))
    guard.moves = [
        "not-a-mapping",
        {"who": "not-a-mapping"},
        {"who": {"user_field_ids": [123]}},
        {"who": {"user_field_ids": ["not-a-uuid"]}},
        {"from": OPT_DRAFT, "to": OPT_SUBMITTED, "who": {"user_field_ids": [str(approver.id)]}},
    ]
    assert set(service.condition_referenced_field_ids(guard)) == {status.id, approver.id}

    with pytest.raises(HTTPException) as refused:
        service.validate_guard_definition(
            fields=[status],
            kind="condition",
            conditions=[{"left": f"{{f:{status.id}}}", "operator": "empty", "right": None}],
            required_field_id=None,
            status_field_id=status.id,
            moves=None,
            db=None,
            actor=None,
        )
    assert refused.value.detail["code"] == "guard_invalid"
    assert "only allowed for status_path" in refused.value.detail["message"]


def test_guard_create_request_refuses_mixed_status_fields() -> None:
    """The wire model refuses conditions, required fields, and status fields on wrong kinds."""

    status = _select_field()
    approver = _field(uuid7(), "Approver", FieldType.USER)
    moves = _ac23_moves(approver.id, uuid7())
    condition = {"left": f"{{f:{status.id}}}", "operator": "empty", "right": None}

    with pytest.raises(ValidationError) as with_conditions:
        schemas.GuardCreateRequest(
            name="Bad",
            kind="status_path",
            severity="refuse",
            status_field_id=status.id,
            moves=moves,
            conditions=[condition],
        )
    assert "Status paths cannot define conditions" in str(with_conditions.value)

    with pytest.raises(ValidationError) as with_required:
        schemas.GuardCreateRequest(
            name="Bad",
            kind="status_path",
            severity="refuse",
            status_field_id=status.id,
            moves=moves,
            required_field_id=approver.id,
        )
    assert "Status paths cannot define required_field_id" in str(with_required.value)

    with pytest.raises(ValidationError) as missing_message:
        schemas.GuardCreateRequest(name="Bad", kind="condition", conditions=[condition])
    assert "message is required for this guard kind" in str(missing_message.value)

    with pytest.raises(ValidationError) as wrong_kind:
        schemas.GuardCreateRequest(
            name="Bad",
            kind="condition",
            conditions=[condition],
            message="Blocked",
            status_field_id=status.id,
        )
    assert "only allowed for status_path" in str(wrong_kind.value)
