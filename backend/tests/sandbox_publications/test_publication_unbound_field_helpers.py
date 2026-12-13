"""Unit guarantees for the unbound-field publish helpers (plan D5, AC-5).

D5 makes a manager-added field or link a normal ``fields`` row with no ``SandboxBinding``.
AC-5 requires the next Sandbox publish to leave it open, so the publish pipeline must stage
and re-place it, and must refuse a name it cannot share. These tests pin the helpers with a
session double; the database behaviour is in
``tests/sandbox_publications/test_publication_unbound_fields_integration.py``.

The double answers the reads each helper makes and evaluates only the two predicates that
separate bound from unbound live fields (provenance set, or bound ids excluded). It is not a
database: a helper that adds a new, differently shaped read needs the double extended.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from uuid import UUID

from uuid6 import uuid7

from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.designs.schemas import DesignField
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.publications.models import SandboxBinding
from app.systems.sandbox.publications.preflight import live_name_blockers
from app.systems.sandbox.publications.structure_mutations import (
    stage_bound_names_and_positions,
)
from tests.sandbox_designs.fixtures import sample_document

FIELD_NAME_CONFLICT = "field_name_conflict"


class _Rows(list[Any]):
    """A query result the helpers can iterate, unpack, or call ``all()`` on."""

    def all(self) -> _Rows:
        return self

    def tuples(self) -> _Rows:
        return self

    def scalars(self) -> _Rows:
        return self

    def unique(self) -> _Rows:
        return self

    def first(self) -> Any | None:
        return self[0] if self else None


def _entity(statement: Any) -> Any:
    for description in getattr(statement, "column_descriptions", ()):
        if description.get("entity") is not None:
            return description["entity"]
    return None


class _Session:
    """Answer every read a publication helper makes, from rows the test owns."""

    def __init__(
        self,
        *,
        live_fields: list[Field],
        modules: tuple[Any, ...] = (),
        module_pairs: tuple[tuple[UUID, str], ...] = (),
        department_names: tuple[str, ...] = (),
        bound_field_ids: tuple[UUID, ...] = (),
    ) -> None:
        self.live_fields = live_fields
        self.modules = {row.id: row for row in modules}
        self.module_pairs = module_pairs
        self.department_names = department_names
        self.bound_field_ids = bound_field_ids

    def get(self, model: Any, identity: UUID) -> Any | None:
        if model is Module:
            return self.modules.get(identity)
        return next((row for row in self.live_fields if row.id == identity), None)

    def scalars(self, statement: Any) -> _Rows:
        return self._rows(statement)

    def execute(self, statement: Any) -> _Rows:
        return self._rows(statement)

    def flush(self) -> None:
        return None

    def _rows(self, statement: Any) -> _Rows:
        entity = _entity(statement)
        if entity is Field:
            return _Rows(self._field_rows(statement))
        if entity is SandboxBinding:
            return _Rows(SimpleNamespace(field_id=field_id) for field_id in self.bound_field_ids)
        if entity is Department:
            return _Rows(self.department_names)
        if entity is Module:
            return _Rows(self.module_pairs)
        return _Rows()

    def _field_rows(self, statement: Any) -> list[Field]:
        text = str(statement)
        rows = self.live_fields
        if "added_by_department_id IS NOT NULL" in text:
            rows = [row for row in rows if row.added_by_department_id is not None]
        if "fields.id NOT IN" in text:
            rows = [row for row in rows if row.id not in self.bound_field_ids]
        return rows


def _live_field(
    module_id: UUID,
    name: str,
    position: int,
    provenance: UUID | None = None,
) -> Field:
    """A live field; a provenance id marks the manager-added (unbound) kind of D5."""

    manager_added = provenance is not None
    return Field(
        id=uuid7(),
        org_id=uuid7(),
        module_id=module_id,
        name=name,
        type=FieldType.RELATIONSHIP if manager_added else FieldType.TEXT,
        position=position,
        required=False,
        config={},
        relationship_target_module_id=uuid7() if manager_added else None,
        relationship_multiple_targets=True if manager_added else None,
        relationship_multiple_sources=True if manager_added else None,
        added_by_department_id=provenance,
    )


def _live_module(module_id: UUID) -> SimpleNamespace:
    return SimpleNamespace(
        id=module_id,
        is_deleted=False,
        module_name="Service requests",
        performed_by=None,
    )


def _binding(**target: Any) -> SimpleNamespace:
    values: dict[str, Any] = {
        "department_id": None,
        "module_id": None,
        "field_id": None,
        "sandbox_id": "",
    }
    values.update(target)
    return SimpleNamespace(**values)


def _document_with_field(name: str) -> Any:
    document = sample_document().model_copy(deep=True)
    module = next(item for item in document.design.modules if item.id == "sample-requests")
    module.fields.append(
        DesignField.model_validate(
            {
                "id": "sample-field-requests-new",
                "name": name,
                "type": "Text",
                "required": False,
                "closed": False,
                "config": {"kind": "text", "defaultValue": ""},
            }
        )
    )
    return document


def _bindings(*, module_id: UUID, department_id: UUID) -> dict[str, dict[str, Any]]:
    return {
        "department": {
            "sample-operations": _binding(
                department_id=department_id, sandbox_id="sample-operations"
            )
        },
        "module": {"sample-requests": _binding(module_id=module_id, sandbox_id="sample-requests")},
        "field": {},
        "relationship": {},
    }


def _unbound(module_id: UUID, name: str) -> Field:
    return _live_field(module_id, name, 9, provenance=uuid7())


def test_field_name_conflict_blocks_a_design_field_named_like_an_unbound_field() -> None:
    """AC-5, D5: a publish cannot take an unbound field's name in the same module."""

    module_id = uuid7()
    database = _Session(live_fields=[_unbound(module_id, "Take-home pay")])

    blockers = live_name_blockers(
        database,
        _document_with_field("Take-home pay"),
        _bindings(module_id=module_id, department_id=uuid7()),
    )

    assert [blocker.code for blocker in blockers] == [FIELD_NAME_CONFLICT]


def test_a_different_unbound_field_name_does_not_block_the_publish() -> None:
    """AC-5: no blocker when the design field name and the unbound field name differ."""

    module_id = uuid7()
    database = _Session(live_fields=[_unbound(module_id, "Take-home pay")])

    blockers = live_name_blockers(
        database,
        _document_with_field("Notes"),
        _bindings(module_id=module_id, department_id=uuid7()),
    )

    assert blockers == []


def test_the_field_name_conflict_follows_the_case_sensitive_uniqueness_rule() -> None:
    """D5 keeps the ``uq_fields_module_name_active`` rule, which is case-sensitive."""

    module_id = uuid7()
    database = _Session(live_fields=[_unbound(module_id, "Take-home pay")])

    blockers = live_name_blockers(
        database,
        _document_with_field("take-home pay"),
        _bindings(module_id=module_id, department_id=uuid7()),
    )

    assert blockers == []


def test_a_bound_live_field_keeps_its_own_design_name_without_a_conflict() -> None:
    """D5: every publish names its bound fields, so a bound live name is never a conflict."""

    module_id = uuid7()
    bound = _live_field(module_id, "Title", 0)
    database = _Session(live_fields=[bound], bound_field_ids=(bound.id,))
    bindings = _bindings(module_id=module_id, department_id=uuid7())
    bindings["field"]["sample-requests:sample-field-requests-title"] = _binding(
        field_id=bound.id,
        sandbox_id="sample-requests:sample-field-requests-title",
    )

    blockers = live_name_blockers(database, sample_document(), bindings)

    assert blockers == []


def test_stage_bound_names_and_positions_also_stages_an_unbound_field() -> None:
    """D5: staging frees the unbound field's position and leaves its name alone."""

    module_id = uuid7()
    bound = _live_field(module_id, "Title", 0)
    manager_added = _live_field(module_id, "Budget owner", 1, provenance=uuid7())
    database = _Session(
        live_fields=[bound, manager_added],
        modules=(_live_module(module_id),),
        bound_field_ids=(bound.id,),
    )
    bindings = _bindings(module_id=module_id, department_id=uuid7())
    bindings["field"]["sample-requests:sample-field-requests-title"] = _binding(
        field_id=bound.id,
        sandbox_id="sample-requests:sample-field-requests-title",
    )

    stage_bound_names_and_positions(database, sample_document(), bindings, uuid7())

    assert bound.position == 10_000_000
    assert bound.name.startswith("__sandbox_publish_")
    assert manager_added.position == 1 + 10_000_000
    assert manager_added.name == "Budget owner"


def test_place_unbound_fields_appends_manager_added_fields_after_the_bound_ones() -> None:
    """AC-5, D5: bound fields keep 0..n-1; unbound fields follow in their previous order."""

    from app.systems.sandbox.publications.structure_mutations import place_unbound_fields

    module_id = uuid7()
    first_bound = _live_field(module_id, "Title", 0)
    second_bound = _live_field(module_id, "Priority", 1)
    earlier_manager = _live_field(module_id, "Remaining", 3, provenance=uuid7())
    later_manager = _live_field(module_id, "Budget owner", 5, provenance=uuid7())
    database = _Session(
        live_fields=[first_bound, second_bound, earlier_manager, later_manager],
        modules=(_live_module(module_id),),
        bound_field_ids=(first_bound.id, second_bound.id),
    )

    place_unbound_fields(database, {"sample-requests": _live_module(module_id)}, uuid7())

    assert (first_bound.position, second_bound.position) == (0, 1)
    assert (earlier_manager.position, later_manager.position) == (2, 3)
    assert earlier_manager.name == "Remaining"
    assert later_manager.name == "Budget owner"
