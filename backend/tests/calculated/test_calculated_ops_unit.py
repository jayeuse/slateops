"""U5b: calculated-field warnings, dependents, and preview branches (no DB).

Covers the editor helper branches the route tests do not: no link paths, unknown links
and modules, missing reader grants, non-expression and corrupt dependents, the empty
record preview, and the rollup/lookup preview path.
"""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from uuid6 import uuid7

from app.common.expressions.grammar import PathRef, parse_stored
from app.systems.openview.automations import calculated_ops
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record

ORG_ID = UUID("018f0000-0000-7000-8000-0000000e6001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000e6002")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000e6003")
TARGET_ID = UUID("018f0000-0000-7000-8000-0000000e6004")
USER_ID = UUID("018f0000-0000-7000-8000-0000000e6005")


def _field(
    module_id: UUID,
    name: str,
    field_type: FieldType = FieldType.CALCULATED,
    *,
    config: dict[str, Any] | None = None,
    target_module_id: UUID | None = None,
) -> Field:
    return Field(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=module_id,
        name=name,
        type=field_type,
        required=False,
        position=0,
        is_deleted=False,
        config=config or {},
        relationship_target_module_id=target_module_id,
    )


def _calc(name: str, *, kind: str = "formula", expression: str | None = None) -> Field:
    config: dict[str, Any] = {"kind": kind, "result_type": "decimal", "repair": None}
    if expression is not None:
        config["expression"] = expression
    return _field(MODULE_ID, name, config=config)


def _module(module_id: UUID = TARGET_ID, name: str = "Target") -> Module:
    module = Module(
        id=module_id,
        org_id=ORG_ID,
        department_id=DEPT_ID,
        module_name=name,
        is_deleted=False,
    )
    module.deleted_at = None
    return module


def test_d9_warnings_returns_early_without_paths_links_or_known_modules(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Only a path whose linked module is known and narrower than this one warns."""

    readers: dict[UUID, set[UUID]] = {MODULE_ID: {USER_ID}, TARGET_ID: {uuid7()}}
    monkeypatch.setattr(
        calculated_ops, "module_reader_ids", lambda _db, module_id: readers.get(module_id, set())
    )

    assert calculated_ops.d9_warnings(
        SimpleNamespace(), MODULE_ID, parse_stored(f"{{f:{uuid7()}}}").node, links=[], modules={}
    ) == []

    link_id = str(uuid7())
    path_node = parse_stored(f"COUNT({{l:{link_id}:in}})").node
    assert calculated_ops.d9_warnings(
        SimpleNamespace(), MODULE_ID, path_node, links=[], modules={}
    ) == []

    link = _field(
        TARGET_ID, "Paylist", FieldType.RELATIONSHIP, target_module_id=MODULE_ID
    )
    link.id = UUID(link_id)
    assert (
        calculated_ops.d9_warnings(
            SimpleNamespace(), MODULE_ID, path_node, links=[link], modules={}
        )
        == []
    )

    readers[TARGET_ID] = {uuid7()}
    warnings = calculated_ops.d9_warnings(
        SimpleNamespace(),
        MODULE_ID,
        path_node,
        links=[link],
        modules={TARGET_ID: _module()},
    )
    assert [(w.code, w.module_id, w.module_name) for w in warnings] == [
        ("readers_cannot_read_source", TARGET_ID, "Target")
    ]

    readers[TARGET_ID] = {USER_ID, uuid7()}
    assert (
        calculated_ops.d9_warnings(
            SimpleNamespace(),
            MODULE_ID,
            path_node,
            links=[link],
            modules={TARGET_ID: _module()},
        )
        == []
    )


def test_dependents_lists_readers_and_skips_missing_or_corrupt_expressions() -> None:
    """Dependents are live calculated fields that read the target by ref or path."""

    target = _field(MODULE_ID, "Target")
    readers = [
        _calc("Direct", expression=f"{{f:{target.id}}}"),
        _calc("Path", expression=f"COUNT({{l:{target.id}:in}})"),
    ]
    ignored = [
        _field(MODULE_ID, "Primitive", FieldType.DECIMAL, config={}),
        _calc("No expression"),
        _calc("Corrupt", expression="{broken"),
        _calc("Other", expression=f"{{f:{uuid7()}}}"),
    ]

    found = calculated_ops.dependents([*readers, *ignored], target)

    assert found == [
        {"kind": "calculated_field", "id": str(readers[0].id), "name": "Direct"},
        {"kind": "calculated_field", "id": str(readers[1].id), "name": "Path"},
    ]


def test_preview_value_returns_none_without_a_live_record() -> None:
    """A module with no record has no preview value and runs no computation."""

    class _NoRecordDB:
        def scalar(self, *_a: Any, **_kw: Any) -> Any:
            return None

    assert (
        calculated_ops.preview_value(
            _NoRecordDB(), MODULE_ID, [], {"kind": "formula", "expression": "{f:x}"}, "Total"
        )
        is None
    )


def test_preview_value_computes_a_formula_for_the_first_record() -> None:
    """A formula-only module previews the candidate value from stored record data."""

    salary = _field(MODULE_ID, "Salary", FieldType.DECIMAL, config={})
    record = Record(
        id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, is_deleted=False, data={str(salary.id): "5"}
    )

    class _RecordDB:
        def scalar(self, *_a: Any, **_kw: Any) -> Any:
            return record

    preview = calculated_ops.preview_value(
        _RecordDB(),
        MODULE_ID,
        [salary],
        {"kind": "formula", "expression": f"{{f:{salary.id}}}", "repair": None},
        "Copy",
    )

    assert preview is not None
    assert preview.record_id == record.id
    assert preview.value == Decimal("5")


def test_preview_value_uses_rollups_when_the_module_has_path_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A rollup/lookup module previews through the batched lookup and aggregate helpers."""

    relation = _field(MODULE_ID, "Paylist", FieldType.RELATIONSHIP, target_module_id=TARGET_ID)
    link = str(uuid7())
    source = str(uuid7())
    record = Record(
        id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, is_deleted=False, data={}
    )

    class _RecordDB:
        def scalar(self, *_a: Any, **_kw: Any) -> Any:
            return record

    path = PathRef(link, "in", source)
    monkeypatch.setattr(
        calculated_ops.settle,
        "_collect_path_specs",
        lambda _fields: ({}, {MODULE_ID: [(relation, path, "SUM")]}, set(), set(), {}),
    )
    monkeypatch.setattr(calculated_ops.rollups, "compute_lookups", lambda *_a, **_kw: {})
    monkeypatch.setattr(
        calculated_ops.rollups,
        "fetch_rollup_aggregates",
        lambda *_a, **_kw: {(record.id, link, "in", source, "SUM"): Decimal("2")},
    )

    def _compute(fields: list[Field], _data: Any, **_kw: Any) -> dict[str, Any]:
        return {str(fields[-1].id): "5"}

    monkeypatch.setattr(calculated_ops.settle, "_compute_record_calculated", _compute)

    preview = calculated_ops.preview_value(
        _RecordDB(),
        MODULE_ID,
        [relation],
        {"kind": "rollup", "expression": "{l:x:in}", "repair": None},
        "Total",
    )

    assert preview is not None
    assert preview.value == "5"
