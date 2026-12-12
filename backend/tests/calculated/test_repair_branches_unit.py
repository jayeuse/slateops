"""U7: repair reference parsing, fixed-point cycles, and skip branches (no DB).

Covers the branches the impact tests do not: ``_referenced_ids`` over negation, link
paths, missing and corrupt expressions; a stored cycle stays finite; guards without a
broken reference are skipped; repairs tolerate vanished rows; and reopen clearing skips
fields without a repair dict or with a still-closed reference.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from uuid6 import uuid7

from app.systems.sandbox.calculated import repair
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards.models import ModuleGuard
from tests.calculated.test_repair_impacts_unit import (
    ORG_ID,
    _field,
    _ref,
    _Rows,
    _Session,
)


class _GuardSession(_Session):
    """The impact-test session plus guard rows for the guard half of the seam."""

    def __init__(self, fields: list[Field], guards: list[ModuleGuard]) -> None:
        super().__init__(fields)
        self._guards = list(guards)

    @staticmethod
    def _entity(statement: Any) -> Any:
        descriptions = getattr(statement, "column_descriptions", ())
        return descriptions[0].get("entity") if descriptions else None

    def scalars(self, statement: Any, *args: Any, **kwargs: Any) -> _Rows:
        if self._entity(statement) is ModuleGuard:
            return _Rows(self._guards)
        return super().scalars(statement, *args, **kwargs)


def _guard(
    *,
    conditions: list[dict[str, Any]],
    name: str = "Guard",
    repair: dict[str, Any] | None = None,
    deleted: bool = False,
) -> ModuleGuard:
    return ModuleGuard(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=UUID("018f0000-0000-7000-8000-0000000b0002"),
        added_by_department_id=uuid7(),
        name=name,
        kind="condition",
        severity="refuse",
        match="all",
        conditions=conditions,
        required_field_id=None,
        message="Guard failed",
        enabled=True,
        repair=repair,
        position=0,
        is_deleted=deleted,
        deleted_at=None,
    )


def test_referenced_ids_reads_refs_negation_and_paths_and_ignores_bad_stored_forms() -> None:
    """Stored refs and paths name ids; a missing or corrupt expression names none."""

    target_id = uuid7()
    link_id = str(uuid7())
    path_field_id = str(uuid7())

    assert repair._referenced_ids(_field(uuid7(), "No expression", position=0)) == []
    assert (
        repair._referenced_ids(_field(uuid7(), "Corrupt", position=0, expression="{broken")) == []
    )
    assert repair._referenced_ids(
        _field(uuid7(), "Negated", position=0, expression=f"-{_ref(target_id)}")
    ) == [target_id]
    assert repair._referenced_ids(
        _field(
            uuid7(),
            "Path count",
            position=0,
            expression=f"COUNT({{l:{link_id}:in}})",
        )
    ) == [UUID(link_id)]
    assert repair._referenced_ids(
        _field(
            uuid7(),
            "Path field",
            position=0,
            expression=f"COUNT({{l:{link_id}:in:{path_field_id}}})",
        )
    ) == [UUID(link_id), UUID(path_field_id)]


def test_repair_impacts_keeps_a_stored_cycle_finite_and_skips_live_guards() -> None:
    """Two readers that read each other resolve one reason without looping."""

    broken = _field(uuid7(), "Closed", position=0)
    left = _field(uuid7(), "Left", position=1, field_type=FieldType.CALCULATED)
    right = _field(uuid7(), "Right", position=2, field_type=FieldType.CALCULATED)
    left.config = {
        "kind": "formula",
        "result_type": "decimal",
        "repair": None,
        "expression": f"{_ref(right.id)} + {_ref(broken.id)}",
    }
    right.config = {
        "kind": "formula",
        "result_type": "decimal",
        "repair": None,
        "expression": f"{_ref(left.id)} + {_ref(broken.id)}",
    }
    live = _field(uuid7(), "Live", position=3)
    guard = _guard(
        conditions=[{"left": _ref(live.id), "operator": "=", "right": {"literal": "1"}}]
    )

    impacts = repair.repair_impacts(
        _GuardSession([broken, left, right, live], [guard]),
        {broken.id},
        set(),
        set(),
    )

    assert [(item.id, item.reason, item.field_id) for item in impacts] == [
        (left.id, "field_closed", right.id),
        (right.id, "field_closed", left.id),
    ]


def test_apply_repairs_tolerates_rows_that_disappeared() -> None:
    """A field or guard removed before the repair lands is skipped, not an error."""

    class _MissingRowsDB:
        def get(self, *_a: Any, **_kw: Any) -> Any:
            return None

    model = repair.Dependent
    impacts = [
        model("guard", uuid7(), "Gone guard", "field_closed", uuid7()),
        model("calculated_field", uuid7(), "Gone field", "field_closed", uuid7()),
    ]

    repair.apply_repairs(_MissingRowsDB(), impacts, None)


def test_clear_repairs_skips_fields_without_repair_and_guards_with_closed_refs() -> None:
    """Only a repaired field with live refs clears; a stale guard reference keeps it off."""

    clean = _field(
        uuid7(),
        "Clean",
        position=0,
        field_type=FieldType.CALCULATED,
        expression=f"{{f:{uuid7()}}}",
    )
    plain = _field(uuid7(), "Plain", position=1)
    missing_ref = uuid7()
    guard = _guard(
        conditions=[{"left": _ref(missing_ref), "operator": "=", "right": {"literal": "1"}}],
        repair={"reason": "field_closed", "field_id": str(missing_ref)},
    )
    unmarked = _guard(
        conditions=[{"left": _ref(clean.id), "operator": "=", "right": {"literal": "1"}}]
    )

    cleared = repair.clear_repairs(
        _GuardSession([clean, plain], [guard, unmarked])
    )

    assert cleared == []
    assert guard.repair == {"reason": "field_closed", "field_id": str(missing_ref)}
