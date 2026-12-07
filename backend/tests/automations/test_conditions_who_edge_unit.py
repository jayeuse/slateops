"""Edge paths for CO-3 who conditions, trial person facts, and When refusals (S7 5.1-5.2)."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.manage.audit.context import set_audit_actor
from app.systems.sandbox.automations import conditions as cond_mod
from app.systems.sandbox.automations import schemas, trials, validate
from app.systems.sandbox.automations.conditions import WhoFacts
from app.systems.sandbox.fields.models import FieldType
from app.systems.sandbox.records.models import Record
from tests.automations.test_rule_who_unit import (
    GROUP_LIVE,
    MODULE_ID,
    ORG_ID,
    USER_A,
    USER_B,
    _actor,
    _field,
    _rule,
)


def _who(
    cond: dict[str, Any],
    *,
    person: Any = USER_A,
    people: dict[str, Any] | None = None,
    fields_by_id: dict[Any, Any] | None = None,
) -> tuple[bool, str | None]:
    return cond_mod._evaluate_who_condition(
        cond,
        person=person,
        people=people or {},
        fields_by_id=fields_by_id or {},
        person_group_ids=frozenset({GROUP_LIVE}),
        live_groups=frozenset(),
    )


def test_live_group_read_of_no_groups_returns_nothing() -> None:
    """An empty condition list never queries the group table."""

    assert cond_mod._live_group_ids_in_org(None, ORG_ID, []) == set()


def test_who_condition_accepts_uuid_objects_and_refuses_malformed_parts() -> None:
    """Group ids may arrive as UUIDs; missing or malformed operands are never met."""

    assert _who({"who": "in_group", "group_id": GROUP_LIVE}) == (True, None)
    assert _who({"who": "in_group", "group_id": 42}) == (False, None)
    assert _who({"who": "in_group", "group_id": "not-a-uuid"}) == (False, None)
    assert _who({"who": "in_group"}) == (False, None)
    assert _who({"who": "is_field"}) == (False, None)
    assert _who({"who": "elsewhere", "group_id": str(GROUP_LIVE)}) == (False, None)

    text = _field(uuid7(), "Notes", FieldType.TEXT)
    user = _field(uuid7(), "Approver", FieldType.USER)
    assert _who(
        {"who": "is_field", "field_id": str(text.id)},
        people={str(text.id): str(USER_A)},
        fields_by_id={text.id: text},
    ) == (False, None)
    assert _who(
        {"who": "is_field", "field_id": str(user.id)},
        people={str(user.id): 42},
        fields_by_id={user.id: user},
    ) == (False, None)
    assert _who(
        {"who": "is_field", "field_id": str(user.id)},
        people={str(user.id): str(USER_A)},
        fields_by_id={user.id: user},
    ) == (True, None)


def test_who_only_conditions_do_not_load_calculated_values() -> None:
    """A rule whose conditions are all CO-3 needs no calculated-value lookup."""

    approver = _field(uuid7(), "Approver", FieldType.USER)
    rule = _rule([{"who": "is_field", "field_id": str(approver.id)}])
    record = Record(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        is_deleted=False,
        data={str(approver.id): str(USER_A)},
    )
    overall, details = cond_mod.evaluate_conditions_with_details(
        cast(Session, SimpleNamespace()),
        rule,
        record,
        {approver.id: approver},
        who=WhoFacts(person=USER_A, people=record.data),
    )
    assert overall is True
    assert details == [{"index": 0, "met": True, "left_value": None, "reason": None}]


class _PersonDB:
    def __init__(self, user: Any) -> None:
        self.info: dict[str, Any] = {}
        self.user = user

    def get(self, model: Any, _identifier: Any, **_kwargs: Any) -> Any:
        from app.systems.access.users.models import User

        return self.user if model is User else None


def test_trial_who_context_reads_the_bound_person_and_its_display_name() -> None:
    """Without an explicit actor, Try uses the audit person; a missing user has no name."""

    db = _PersonDB(_actor(USER_A, "Alice"))
    set_audit_actor(db, USER_A)
    who_conditions = [{"who": "in_group", "group_id": str(GROUP_LIVE)}]
    assert trials._who_trial_context(cast(Session, db), who_conditions, None) == (
        USER_A,
        "Alice",
    )
    assert trials._who_trial_context(cast(Session, db), [], None) == (USER_A, None)

    missing = _PersonDB(None)
    set_audit_actor(missing, USER_B)
    assert trials._who_trial_context(cast(Session, missing), who_conditions, None) == (
        USER_B,
        None,
    )

    actor = _actor(USER_A, "Alice")
    assert trials._who_trial_context(cast(Session, db), who_conditions, actor) == (
        USER_A,
        "Alice",
    )

    documentless = SimpleNamespace()
    assert trials._who_trial_context(cast(Session, documentless), who_conditions, None) == (
        None,
        None,
    )


def test_validate_who_condition_refuses_a_when_operand() -> None:
    """The shared validator refuses CO-3 when it is used in When (spec 5.1)."""

    cond = schemas.WhoGroupConditionInput.model_validate(
        {"who": "in_group", "group_id": str(GROUP_LIVE)}
    )
    with pytest.raises(HTTPException) as refused:
        validate._validate_who_condition(
            cast(Session, SimpleNamespace()),
            ORG_ID,
            _actor(),
            cond,
            path="when_condition",
            own_fields_by_id={str(_field(uuid7(), "Approver", FieldType.USER).id): None},
            allow_who=False,
        )
    assert refused.value.status_code == 422
    assert refused.value.detail["reason"] == "who_not_allowed_in_when"
    assert refused.value.detail["path"] == "when_condition"
