"""Guards and automations agree on which types a condition compares and which literals it takes.

Each answers in its own words: a guard with ``guard_invalid`` and no path, an automation
with ``automation_invalid``, a path and a reason.
"""

from typing import Any, cast
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.systems.access.users.models import User
from app.systems.openview.automations import service as calc_service
from app.systems.sandbox.automations import validate
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards import service as guard_service

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f5001")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000f5002")
ACTOR_ID = UUID("018f0000-0000-7000-8000-0000000f5003")
OPTION_ID = "018f0000-0000-7000-8000-0000000f5004"

# The types that a condition may compare with each other share a family.
FAMILY = {
    "text": "text",
    "long_text": "text",
    "email": "text",
    "url": "text",
    "number": "number",
    "decimal": "number",
    "int": "number",
    "boolean": "boolean",
    "date": "date",
    "datetime": "datetime",
    "select": "select",
    "user": "user",
}
NO_ORDER = {"boolean", "select", "user"}


def _field(position: int, field_type: str) -> Field:
    options = [{"id": OPTION_ID, "label": "Open", "color": "gray"}]
    return Field(
        id=UUID(f"018f0000-0000-7000-8000-0000000f600{position}"),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        name=f"Field {position}",
        type=FieldType(field_type),
        required=False,
        position=position,
        is_deleted=False,
        config={"options": options} if field_type == "select" else {},
    )


def _guard(fields: list[Field], condition: dict[str, Any]) -> Any:
    try:
        saved = guard_service.validate_guard_definition(
            fields=fields, kind="condition", conditions=[condition], required_field_id=None
        )
    except HTTPException as error:
        return error.status_code, error.detail
    return saved["conditions"][0]["right"]


def _automation(fields: list[Field], condition: dict[str, Any]) -> Any:
    by_id = {str(field.id): field for field in fields}
    try:
        saved = validate._validate_condition(
            cast(Session, None),
            ORG_ID,
            MODULE_ID,
            User(id=ACTOR_ID, username="mgr", email="mgr@example.com", status="active"),
            condition,
            path="conditions[0]",
            own_fields=fields,
            own_fields_by_id=by_id,
            all_fields_by_id=by_id,
            links_by_id={},
            adapter=calc_service._StoredOrNamed(MODULE_ID, fields),
        )
    except HTTPException as error:
        return error.status_code, error.detail
    return saved["right"]


def _refusals(message: str, side: str = "right") -> tuple[Any, Any]:
    automation = {
        "code": "automation_invalid",
        "message": message,
        "path": f"conditions[0].{side}",
        "reason": "expression_invalid",
    }
    return (422, {"code": "guard_invalid", "message": message}), (422, automation)


def _ref(field: Field) -> str:
    return f"{{f:{field.id}}}"


def test_the_table_names_every_type_that_a_condition_can_read() -> None:
    assert set(FAMILY) == {kind.value for kind in FieldType} - {"relationship", "calculated"}


@pytest.mark.parametrize("left_type", FAMILY)
def test_two_fields_compare_only_inside_one_family(left_type: str) -> None:
    for right_type in FAMILY:
        left, right = _field(0, left_type), _field(1, right_type)
        condition = {"left": _ref(left), "operator": "=", "right": _ref(right)}

        answers = (_guard([left, right], condition), _automation([left, right], condition))

        if FAMILY[left_type] == FAMILY[right_type]:
            assert answers == (_ref(right), _ref(right)), right_type
        else:
            refused = _refusals("Condition operands must have compatible types")
            assert answers == refused, right_type


@pytest.mark.parametrize("left_type", FAMILY)
def test_only_types_with_an_order_take_a_greater_or_less_operator(left_type: str) -> None:
    left, right = _field(0, left_type), _field(1, left_type)
    for operator in ("<", "<=", ">", ">="):
        condition = {"left": _ref(left), "operator": operator, "right": _ref(right)}

        answers = (_guard([left, right], condition), _automation([left, right], condition))

        if left_type in NO_ORDER:
            message = f"Operator {operator} is not valid for {left_type}"
            assert answers == _refusals(message, "operator")
        else:
            assert answers == (_ref(right), _ref(right))


@pytest.mark.parametrize(
    ("left_type", "literal", "stored"),
    [
        ("decimal", 5, "5"),
        ("decimal", 1.5, "1.5"),
        ("decimal", "1.50", "1.5"),
        ("number", 5, 5),
        ("number", 1.5, 1.5),
        ("int", 5, 5),
        ("text", "note", "note"),
        ("boolean", True, True),
        ("date", "2026-12-06", "2026-12-06"),
        ("datetime", "2026-12-06T14:00:00Z", "2026-12-06T14:00:00Z"),
        ("select", OPTION_ID, OPTION_ID),
        ("user", str(ACTOR_ID), str(ACTOR_ID)),
    ],
)
def test_a_literal_of_the_type_is_stored_in_its_canonical_form(
    left_type: str, literal: Any, stored: Any
) -> None:
    field = _field(0, left_type)
    condition = {"left": _ref(field), "operator": "=", "right": {"literal": literal}}

    answers = (_guard([field], condition), _automation([field], condition))

    assert answers == ({"literal": stored}, {"literal": stored})
    assert type(answers[0]["literal"]) is type(stored)


OF_FIELD = "Field 018f0000-0000-7000-8000-0000000f6000 must be"


@pytest.mark.parametrize(
    ("left_type", "literal", "message"),
    [
        ("text", None, "Condition literal cannot be null; use empty or not_empty"),
        ("decimal", True, "Decimal literal cannot be boolean"),
        ("decimal", "abc", "Decimal literal must be a valid decimal string"),
        ("number", "abc", f"{OF_FIELD} a number"),
        ("int", 1.5, f"{OF_FIELD} an integer"),
        ("text", 5, f"{OF_FIELD} text"),
        ("boolean", "yes", f"{OF_FIELD} boolean"),
        ("date", "2026-13-06", f"{OF_FIELD} an ISO date"),
        ("datetime", "soon", f"{OF_FIELD} an ISO datetime"),
        ("select", str(ACTOR_ID), f"{OF_FIELD} one of the configured options"),
        ("user", "nobody", f"{OF_FIELD} a user ID"),
    ],
)
def test_a_literal_of_another_type_is_refused_with_one_message(
    left_type: str, literal: Any, message: str
) -> None:
    field = _field(0, left_type)
    condition = {"left": _ref(field), "operator": "=", "right": {"literal": literal}}

    answers = (_guard([field], condition), _automation([field], condition))

    assert answers == _refusals(message)
