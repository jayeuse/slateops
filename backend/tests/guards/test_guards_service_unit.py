"""U11: module-guard definition validation and helper queries (no DB, spec 1.5, 3.4, 6).

Covers the branches the route-level tests do not reach:
- ``condition_referenced_field_ids``: required field, malformed conditions, bad refs
- ``record_warnings_for_query_rows``: warn guards over stored and calculated values
- ``guard_dependents``, ``close_and_compact``, ``require_current_guard_revision``
- Condition operands by field type: numeric, text, boolean, date, datetime, select
  (direct and through a select lookup), literals, malformed literals, numeric
  expressions, cross-field comparison and required-field rules.
"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from fastapi import HTTPException
from uuid6 import uuid7

from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards import service
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.guards.schemas import GuardConditionInput
from app.systems.sandbox.positions import close_and_compact

ORG_ID = UUID("018f0000-0000-7000-8000-0000000e0001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000e0002")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000e0003")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _field(
    field_id: UUID,
    name: str,
    field_type: FieldType = FieldType.DECIMAL,
    *,
    module_id: UUID = MODULE_ID,
    position: int = 0,
    config: dict[str, Any] | None = None,
    deleted: bool = False,
) -> Field:
    return Field(
        id=field_id,
        org_id=ORG_ID,
        module_id=module_id,
        name=name,
        type=field_type,
        required=False,
        position=position,
        is_deleted=deleted,
        config=config or {},
        created_at=NOW,
        updated_at=NOW,
    )


def _guard(
    guard_id: UUID,
    name: str,
    *,
    kind: str = "condition",
    severity: str = "refuse",
    conditions: list[dict[str, Any]] | None = None,
    required_field_id: UUID | None = None,
    message: str = "Guard failed",
    enabled: bool = True,
    position: int = 0,
    deleted: bool = False,
) -> ModuleGuard:
    return ModuleGuard(
        id=guard_id,
        org_id=ORG_ID,
        module_id=MODULE_ID,
        added_by_department_id=DEPT_ID,
        name=name,
        kind=kind,
        severity=severity,
        match="all",
        conditions=conditions or [],
        required_field_id=required_field_id,
        message=message,
        enabled=enabled,
        repair=None,
        position=position,
        is_deleted=deleted,
        deleted_at=NOW if deleted else None,
        created_at=NOW,
        updated_at=NOW,
    )


def _decimal_field(pos: int = 0) -> Field:
    return _field(uuid7(), f"Decimal {pos}", FieldType.DECIMAL, position=pos)


def _invalid_definition(
    *,
    fields: list[Field],
    kind: str,
    conditions: list[Any],
    required_field_id: UUID | None = None,
    db: Any = None,
) -> str:
    with pytest.raises(HTTPException) as err:
        service.validate_guard_definition(
            fields=fields,
            kind=kind,
            conditions=conditions,
            required_field_id=required_field_id,
            db=db,
        )
    assert err.value.status_code == 422
    assert err.value.detail["code"] == "guard_invalid"
    return str(err.value.detail["message"])


def test_condition_referenced_field_ids_collects_required_fields_and_skips_junk() -> None:
    """A guard's dependency list reads ``required_field_id`` and valid stored refs."""

    field_id, other_id, required_id = uuid7(), uuid7(), uuid7()
    broken_link = "{f:not-a-uuid}"
    guard = _guard(
        uuid7(),
        "Dependencies",
        required_field_id=required_id,
        conditions=[
            {"left": f"{{f:{field_id}}}", "operator": "<", "right": {"literal": 0}},
            "not-a-condition",
            {"left": 5, "operator": "=", "right": "x"},  # non-string side
            {"left": "f:missing-brace", "operator": "=", "right": None},  # parse error
            {"left": broken_link, "operator": "=", "right": None},  # unknown stored ref
            {"left": f"{{f:{other_id}}}", "operator": "=", "right": "{not-a-reference}"},
            {"left": "{l:" + str(uuid7()) + ":in}", "operator": ">", "right": {"literal": 0}},
        ],
    )

    ids = service.condition_referenced_field_ids(guard)

    assert ids[0] == required_id
    assert set(ids[1:]) == {field_id, other_id}


def test_record_warnings_for_query_rows_rechecks_warn_guards_with_calculated_values(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-10: projections re-evaluate warn guards against the stored record and calc values."""

    amount = _decimal_field(0)
    remaining = _field(
        uuid7(),
        "Remaining",
        FieldType.CALCULATED,
        position=1,
        config={"kind": "rollup", "result_type": "decimal", "repair": None},
    )
    closed = _field(uuid7(), "Closed", FieldType.DECIMAL, position=2, deleted=True)
    guard = _guard(
        uuid7(),
        "Low remaining",
        severity="warn",
        conditions=[
            {"left": f"{{f:{remaining.id}}}", "operator": "<", "right": {"literal": "10"}}
        ],
        message="Remaining is below 10",
    )
    first, second = uuid7(), uuid7()
    rows = [
        SimpleNamespace(id=first, data={str(amount.id): "100"}, calculated={}),
        SimpleNamespace(id=second, data={str(amount.id): "100"}, calculated={}),
    ]

    class _WarningDB:
        info: dict[str, Any] = {}

        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            desc = getattr(statement, "column_descriptions", ())
            entity = desc[0].get("entity") if desc else None
            if entity is ModuleGuard:
                return SimpleNamespace(all=lambda: [guard])
            return SimpleNamespace(all=lambda: [])

        def execute(self, *_a: Any, **_kw: Any) -> Any:
            return SimpleNamespace(
                all=lambda: [
                    (first, {str(amount.id): "100"}),
                    (second, {str(amount.id): "100"}),
                ]
            )

    db = _WarningDB()
    monkeypatch.setattr(service, "has_org_guards", lambda _db, _org: True)
    monkeypatch.setattr(service.rollups, "has_feature", lambda _db, _feature: True)
    monkeypatch.setattr(
        service.rollups,
        "fetch_existing_values",
        lambda _db, _org, _rids, _fids: {(first, remaining.id): "4", (second, remaining.id): "40"},
    )

    result = service.record_warnings_for_query_rows(
        db,
        MODULE_ID,
        rows,
        {amount.id: amount, remaining.id: remaining, closed.id: closed},
    )

    assert result == {
        first: [
            {
                "guard_id": guard.id,
                "record_id": first,
                "message": "Remaining is below 10",
            }
        ]
    }
    assert service.record_warnings_for_query_rows(db, MODULE_ID, [], {}) == {}
    assert (
        service.record_warnings_for_query_rows(
            db, MODULE_ID, [rows[1]], {amount.id: amount, remaining.id: remaining}
        )
        == {}
    )

    class _NoGuardDB(_WarningDB):
        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            return SimpleNamespace(all=lambda: [])

    assert (
        service.record_warnings_for_query_rows(
            _NoGuardDB(),
            MODULE_ID,
            [rows[0]],
            {amount.id: amount, remaining.id: remaining},
        )
        == {}
    )


def test_guard_dependents_lists_live_guards_that_read_the_field() -> None:
    """Spec 6: closing a field names the guards whose conditions read it."""

    field_id = uuid7()
    dependent = _guard(
        uuid7(),
        "Reads field",
        conditions=[
            {"left": f"{{f:{field_id}}}", "operator": "<", "right": {"literal": "0"}}
        ],
    )
    by_required = _guard(
        uuid7(), "Requires field", kind="required_when", required_field_id=field_id
    )
    unrelated = _guard(
        uuid7(),
        "Reads another",
        conditions=[
            {"left": f"{{f:{uuid7()}}}", "operator": "=", "right": {"literal": "0"}}
        ],
    )

    class _DependentsDB:
        def scalars(self, *_a: Any, **_kw: Any) -> Any:
            return SimpleNamespace(all=lambda: [dependent, by_required, unrelated])

    result = service.guard_dependents(_DependentsDB(), ORG_ID, _field(field_id, "Budget"))

    assert result == [
        {"kind": "guard", "id": str(dependent.id), "name": "Reads field"},
        {"kind": "guard", "id": str(by_required.id), "name": "Requires field"},
    ]


def test_close_and_compact_guard_soft_closes_and_keeps_positions_dense() -> None:
    """Spec 3.4: closing a guard leaves the module's positions dense from 0."""

    first = _guard(uuid7(), "First", position=0)
    target = _guard(uuid7(), "Target", position=1)
    last = _guard(uuid7(), "Last", position=2)

    class _CompactDB:
        def __init__(self) -> None:
            self.flushes = 0

        def flush(self) -> None:
            self.flushes += 1

    db = _CompactDB()
    close_and_compact(db, target, [first, target, last])

    assert target.is_deleted is True
    assert target.deleted_at is not None
    assert [(first.position, last.position)] == [(0, 1)]
    assert db.flushes == 1


def test_require_current_guard_revision_accepts_matching_weak_etag_and_refuses_others() -> None:
    """PATCH requires If-Match: 428 when absent, 412 when stale or not a datetime."""

    guard = _guard(uuid7(), "Guarded")
    service.require_current_guard_revision(guard, f'W/"{guard.updated_at.isoformat()}"')

    with pytest.raises(HTTPException) as missing:
        service.require_current_guard_revision(guard, None)
    assert missing.value.status_code == 428

    with pytest.raises(HTTPException) as garbage:
        service.require_current_guard_revision(guard, '"not-a-date"')
    assert garbage.value.status_code == 412

    with pytest.raises(HTTPException) as naive:
        service.require_current_guard_revision(guard, '"2026-12-06T14:00:00"')
    assert naive.value.status_code == 412

    with pytest.raises(HTTPException) as stale:
        service.require_current_guard_revision(guard, '"2026-12-06T13:00:00+00:00"')
    assert stale.value.status_code == 412


def test_validate_guard_definition_enforces_kind_and_required_field_rules() -> None:
    """Spec 1.5: kind decides where ``required_field_id`` may appear."""

    magnitude = _decimal_field(0)
    link = _field(uuid7(), "Link", FieldType.RELATIONSHIP, position=1)
    fields = [magnitude, link]
    condition = [GuardConditionInput(left="{Decimal 0}", operator="=", right={"literal": 1})]

    message = _invalid_definition(
        fields=fields, kind="condition", conditions=condition, required_field_id=magnitude.id
    )
    assert "only allowed for required_when" in message

    message = _invalid_definition(fields=fields, kind="required_when", conditions=condition)
    assert "require required_field_id" in message

    message = _invalid_definition(
        fields=fields, kind="required_when", conditions=condition, required_field_id=uuid7()
    )
    assert "active field" in message

    message = _invalid_definition(
        fields=fields, kind="required_when", conditions=condition, required_field_id=link.id
    )
    assert "writable module field" in message

    message = _invalid_definition(fields=fields, kind="something", conditions=condition)
    assert "Unsupported guard kind" in message

    message = _invalid_definition(fields=fields, kind="condition", conditions=[])
    assert "between 1 and 10" in message

    too_many = [
        GuardConditionInput(left="{Decimal 0}", operator="=", right={"literal": i})
        for i in range(11)
    ]
    message = _invalid_definition(fields=fields, kind="condition", conditions=too_many)
    assert "between 1 and 10" in message


def test_validate_guard_definition_accepts_typed_literals_and_expressions() -> None:
    """Every writable field type accepts its literal; expressions keep their stored form."""

    budget = _decimal_field(0)
    count = _field(uuid7(), "Count", FieldType.INTEGER, position=1)
    note = _field(uuid7(), "Note", FieldType.TEXT, position=2)
    second_note = _field(uuid7(), "Second note", FieldType.TEXT, position=3)
    flag = _field(uuid7(), "Flag", FieldType.BOOLEAN, position=4)
    due = _field(uuid7(), "Due", FieldType.DATE, position=5)
    at = _field(uuid7(), "At", FieldType.DATETIME, position=6)
    option_id = str(uuid7())
    status = _field(
        uuid7(),
        "Status",
        FieldType.SELECT,
        position=6,
        config={"options": [{"id": option_id, "label": "Open"}]},
    )
    fields = [budget, count, note, second_note, flag, due, at, status]

    def normalize(left: str, operator: str, right: Any) -> dict[str, Any]:
        return service.validate_guard_definition(
            fields=fields,
            kind="condition",
            conditions=[GuardConditionInput(left=left, operator=operator, right=right)],
            required_field_id=None,
        )["conditions"][0]

    assert normalize("{Decimal 0}", "=", {"literal": 5})["right"] == {"literal": "5"}
    assert normalize("{Decimal 0}", "=", {"literal": 1.5})["right"] == {"literal": "1.5"}
    assert normalize("{Count}", ">", {"literal": 3})["right"] == {"literal": 3}
    assert normalize("{Note}", "=", {"literal": "hello"})["right"] == {"literal": "hello"}
    assert normalize("{Flag}", "=", {"literal": True})["right"] == {"literal": True}
    assert normalize("{Due}", "=", {"literal": "2026-12-06"})["right"] == {
        "literal": "2026-12-06"
    }
    assert normalize("{At}", "=", {"literal": "2026-12-06T14:00:00+00:00"})["right"] == {
        "literal": "2026-12-06T14:00:00+00:00"
    }
    assert normalize("{Status}", "=", {"literal": option_id})["right"] == {"literal": option_id}

    empty = normalize("{Note}", "empty", None)
    assert empty == {"left": f"{{f:{note.id}}}", "operator": "empty", "right": None}
    not_empty = normalize("{Note}", "not_empty", None)
    assert not_empty["operator"] == "not_empty"

    expression = normalize("{Decimal 0} + {Count}", "<", {"literal": 10})
    assert expression["left"] == f"{{f:{budget.id}}} + {{f:{count.id}}}"
    assert expression["right"] == {"literal": "10"}

    right_expression = normalize("{Decimal 0}", ">", "{Count} * 2")
    assert right_expression["right"] == f"{{f:{count.id}}} * 2"

    cross_field = normalize("{Note}", "=", "{Second note}")
    assert cross_field["right"] == f"{{f:{second_note.id}}}"

    numeric_pair = normalize("{Decimal 0}", ">=", "{Count}")
    assert numeric_pair["right"] == f"{{f:{count.id}}}"

    same_type = normalize("{Note}", "=", "{Note}")
    assert same_type["right"] == f"{{f:{note.id}}}"


def test_validate_guard_definition_refuses_bad_literals_operators_and_operands() -> None:
    """Every refused literal, operator/type pair, and malformed operand answers 422."""

    budget = _decimal_field(0)
    count = _field(uuid7(), "Count", FieldType.INTEGER, position=1)
    note = _field(uuid7(), "Note", FieldType.TEXT, position=2)
    flag = _field(uuid7(), "Flag", FieldType.BOOLEAN, position=3)
    link = _field(uuid7(), "Link", FieldType.RELATIONSHIP, position=4)
    fields = [budget, count, note, flag, link]

    def refuse(left: str, operator: str, right: Any) -> str:
        return _invalid_definition(
            fields=fields,
            kind="condition",
            conditions=[GuardConditionInput(left=left, operator=operator, right=right)],
        )

    assert "cannot be null" in refuse("{Decimal 0}", "=", {"literal": None})
    assert "cannot be boolean" in refuse("{Decimal 0}", "=", {"literal": True})
    assert "must be finite" in refuse("{Decimal 0}", "=", {"literal": float("inf")})
    assert "valid decimal string" in refuse("{Decimal 0}", "=", {"literal": "not-decimal"})
    assert "takes no right-hand value" in refuse("{Note}", "empty", {"literal": 1})
    assert "requires a right-hand value" in refuse("{Note}", "=", None)
    assert "not valid for boolean" in refuse("{Flag}", "<", {"literal": True})
    assert "unknown or closed field" in refuse(f"{{f:{link.id}}}", "empty", None)
    assert "must be {" in refuse("{Note}", "=", {"literal": 1, "extra": 2})
    assert "Invalid right-hand" in refuse("{Note}", "=", {"value": 1})
    assert "compatible types" in refuse("{Note}", "=", "{Decimal 0}")
    assert "numeric left operand" in refuse("{Note}", ">", "{Decimal 0} + 1")
    assert "not a number" in refuse("{Decimal 0}", ">", "{Note} + 1")
    assert "must reference a field" in refuse("1 + 2", "<", {"literal": 3})


def test_validate_guard_definition_reads_select_options_through_a_lookup_source() -> None:
    """A select lookup validates its literal against the source select's options."""

    source_id = uuid7()
    option_id = str(uuid7())
    source = _field(
        source_id,
        "Status",
        FieldType.SELECT,
        config={"options": [{"id": option_id, "label": "Open"}]},
    )
    lookup = _field(
        uuid7(),
        "Lookup status",
        FieldType.CALCULATED,
        config={
            "kind": "lookup",
            "expression": f"{{l:{uuid7()}:out:{source_id}}}",
            "result_type": "select",
            "source_field_id": str(source_id),
            "repair": None,
        },
    )

    class _LookupDB:
        def get(self, model: Any, ident: Any, **_kw: Any) -> Any:
            if model is Field and ident == source_id:
                return source
            return None

    normalized = service.validate_guard_definition(
        fields=[lookup],
        kind="condition",
        conditions=[
            GuardConditionInput(
                left=f"{{f:{lookup.id}}}",
                operator="=",
                right={"literal": option_id},
            )
        ],
        required_field_id=None,
        db=_LookupDB(),
    )
    assert normalized["conditions"][0]["right"] == {"literal": option_id}

    unknown_lookup = _field(
        uuid7(),
        "Broken lookup",
        FieldType.CALCULATED,
        config={
            "kind": "lookup",
            "expression": f"{{l:{uuid7()}:out:{source_id}}}",
            "result_type": "select",
            "source_field_id": "not-a-uuid",
            "repair": None,
        },
    )
    message = _invalid_definition(
        fields=[unknown_lookup],
        kind="condition",
        conditions=[
            GuardConditionInput(
                left=f"{{f:{unknown_lookup.id}}}", operator="=", right={"literal": option_id}
            )
        ],
        db=_LookupDB(),
    )
    assert message
