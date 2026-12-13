"""U5b: calculated-field expression bookkeeping branches (no DB, spec 3.2, 6).

Covers the stored/named resolver link paths, formula dependency discovery through a
lookup, one-hop refusals, outside-department link refusals, repaired and relationship
sources, graph skips, best-effort linked-module discovery, and If-Match revisions.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from fastapi import HTTPException
from uuid6 import uuid7

from app.common.expressions.grammar import ExpressionError, parse_stored
from app.systems.openview.automations import service
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module

ORG_ID = UUID("018f0000-0000-7000-8000-0000000e3001")
DEPT_A = UUID("018f0000-0000-7000-8000-0000000e3002")
DEPT_B = UUID("018f0000-0000-7000-8000-0000000e3003")
SOURCE_ID = UUID("018f0000-0000-7000-8000-0000000e3004")
TARGET_ID = UUID("018f0000-0000-7000-8000-0000000e3005")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _module(module_id: UUID, name: str, department_id: UUID = DEPT_A) -> Module:
    module = Module(
        id=module_id,
        org_id=ORG_ID,
        department_id=department_id,
        module_name=name,
        is_deleted=False,
    )
    module.deleted_at = None
    return module


def _field(
    module_id: UUID,
    name: str,
    field_type: FieldType = FieldType.DECIMAL,
    *,
    config: dict[str, Any] | None = None,
    target_module_id: UUID | None = None,
    multiple_targets: bool | None = None,
    position: int = 0,
) -> Field:
    return Field(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=module_id,
        name=name,
        type=field_type,
        required=False,
        position=position,
        is_deleted=False,
        config=config or {},
        relationship_target_module_id=target_module_id,
        relationship_multiple_targets=multiple_targets,
        created_at=NOW,
        updated_at=NOW,
    )


def _calc(
    module_id: UUID,
    name: str,
    *,
    kind: str = "formula",
    expression: str | None = None,
    result_type: str = "decimal",
    repair: dict[str, Any] | None = None,
    source_field_id: UUID | None = None,
) -> Field:
    config: dict[str, Any] = {"kind": kind, "result_type": result_type, "repair": repair}
    if expression is not None:
        config["expression"] = expression
    if source_field_id is not None:
        config["source_field_id"] = str(source_field_id)
    return _field(module_id, name, FieldType.CALCULATED, config=config)


def _world() -> tuple[Module, Module, Field, Field, list[Field]]:
    source = _module(SOURCE_ID, "Source")
    target = _module(TARGET_ID, "Target")
    salary = _field(SOURCE_ID, "Salary")
    link = _field(
        SOURCE_ID,
        "Paylist",
        FieldType.RELATIONSHIP,
        target_module_id=TARGET_ID,
        multiple_targets=False,
    )
    target_fields = [_field(TARGET_ID, "Tax", position=0)]
    return source, target, salary, link, target_fields


def _lookup_config(
    expression: str,
    *,
    salary: Field,
    link: Field,
    target: Module,
    target_fields: list[Field],
    source: Module | None = None,
) -> dict[str, Any]:
    source = source or _module(SOURCE_ID, "Source")
    return service.calculated_config(
        SOURCE_ID,
        [salary, link],
        expression,
        name="Lookup",
        links=[link],
        linked_fields=target_fields,
        modules={SOURCE_ID: source, TARGET_ID: target},
    )


def test_stored_or_named_resolves_own_fields_and_link_paths() -> None:
    """The adapter accepts stored ids, bare names, and out paths with or without a field."""

    source, _target, salary, link, target_fields = _world()
    target_tax = target_fields[0]
    adapter = service._StoredOrNamed(
        SOURCE_ID,
        [salary, link],
        links=[link],
        linked_fields=target_fields,
        modules={SOURCE_ID: source, TARGET_ID: _module(TARGET_ID, "Target")},
    )

    assert adapter(f"f:{salary.id}").key == f"f:{salary.id}"
    assert adapter("Salary").key == f"f:{salary.id}"

    out_path = adapter(f"l:{link.id}:out")
    assert (out_path.link, out_path.direction, out_path.field) == (str(link.id), "out", None)

    field_path = adapter(f"l:{link.id}:out:{target_tax.id}")
    assert (field_path.link, field_path.direction, field_path.field) == (
        str(link.id),
        "out",
        str(target_tax.id),
    )

    with pytest.raises(ExpressionError):
        adapter(f"l:{link.id}:in:{target_tax.id}")
    with pytest.raises(ExpressionError):
        adapter(f"l:{link.id}:out:{uuid7()}")
    with pytest.raises(ExpressionError):
        adapter(f"f:{uuid7()}")


def test_lookup_source_discovery_follows_formula_dependencies_and_refuses_one_hop() -> None:
    """A lookup may read a plain formula, but not a rollup, a path formula, or a cycle."""

    source, target, salary, link, target_fields = _world()
    amount = target_fields[0]
    rollup_node = f"SUM({{l:{uuid7()}:in:{amount.id}}})"
    path_node = f"COUNT({{l:{uuid7()}:in}})"

    cases = {
        "Rollup": _calc(TARGET_ID, "Rollup", kind="rollup", expression=rollup_node),
        "Path formula": _calc(TARGET_ID, "Path formula", expression=path_node),
        "Missing expression": _calc(TARGET_ID, "Missing expression"),
        "Corrupt expression": _calc(TARGET_ID, "Corrupt expression", expression="{broken"),
    }
    cycle_a = _calc(TARGET_ID, "Cycle A")
    cycle_b = _calc(TARGET_ID, "Cycle B")
    cycle_a.config = {
        "kind": "formula",
        "result_type": "decimal",
        "repair": None,
        "expression": f"{{f:{cycle_b.id}}}",
    }
    cycle_b.config = {
        "kind": "formula",
        "result_type": "decimal",
        "repair": None,
        "expression": f"{{f:{cycle_a.id}}}",
    }
    cases["Cycle A"] = cycle_a
    cases["Cycle B"] = cycle_b
    primitive_formula = _calc(TARGET_ID, "Primitive formula", expression=f"{{f:{amount.id}}}")
    chain_formula = _calc(
        TARGET_ID,
        "Chain",
        expression=f"{{f:{cases['Rollup'].id}}}",
    )
    cases["Primitive formula"] = primitive_formula
    cases["Chain"] = chain_formula

    for name in ("Rollup", "Path formula", "Chain"):
        target_fields = [amount, *cases.values()]
        with pytest.raises(HTTPException) as raised:
            _lookup_config(
                f"{{Paylist → {name}}}",
                salary=salary,
                link=link,
                target=target,
                target_fields=target_fields,
            )
        assert raised.value.status_code == 422
        assert raised.value.detail["code"] == "expression_invalid"
        assert raised.value.detail["reason"] == "one_hop"

    successes = (
        "Missing expression",
        "Corrupt expression",
        "Cycle A",
        "Cycle B",
        "Primitive formula",
    )
    for name in successes:
        target_fields = [amount, *cases.values()]
        config = _lookup_config(
            f"{{Paylist → {name}}}",
            salary=salary,
            link=link,
            target=target,
            target_fields=target_fields,
        )
        assert config["kind"] == "lookup"
        assert config["source_field_id"] == str(cases[name].id)


def test_lookup_refuses_a_relationship_source_a_repaired_source_and_another_department() -> None:
    """A lookup cannot read a link, a repaired calculated field, or leave the department."""

    source, target, salary, link, target_fields = _world()
    amount = target_fields[0]
    relationship = _field(
        TARGET_ID, "Parent", FieldType.RELATIONSHIP, target_module_id=SOURCE_ID
    )
    repaired = _calc(
        TARGET_ID,
        "Repaired",
        expression=f"{{f:{amount.id}}}",
        repair={"reason": "field_closed", "field_id": str(amount.id)},
    )
    target_fields = [amount, relationship, repaired]

    for name, reason in (("Parent", "unknown_column"), ("Repaired", "unknown_column")):
        with pytest.raises(HTTPException) as raised:
            _lookup_config(
                f"{{Paylist → {name}}}",
                salary=salary,
                link=link,
                target=target,
                target_fields=target_fields,
            )
        assert raised.value.status_code == 422
        assert raised.value.detail["reason"] == reason

    other_department = _module(TARGET_ID, "Target", department_id=DEPT_B)
    with pytest.raises(HTTPException) as raised:
        _lookup_config(
            f"{{Paylist → {amount.name}}}",
            salary=salary,
            link=link,
            target=other_department,
            target_fields=[amount],
        )
    assert raised.value.detail["reason"] == "outside_department"


def test_calculated_config_skips_calculated_fields_without_a_usable_expression() -> None:
    """The dependency graph ignores formula fields that have no stored expression."""

    source, target, salary, link, target_fields = _world()
    broken = _calc(SOURCE_ID, "Broken", expression="{broken")
    missing = _calc(SOURCE_ID, "Missing")
    valid = _calc(SOURCE_ID, "Valid", expression=f"{{f:{salary.id}}}")
    fields = [salary, link, valid, broken, missing]

    config = service.calculated_config(
        SOURCE_ID,
        fields,
        "{Salary}",
        name="Copy",
        links=[link],
        linked_fields=target_fields,
        modules={SOURCE_ID: source, TARGET_ID: target},
    )

    assert config == {
        "expression": f"{{f:{salary.id}}}",
        "kind": "formula",
        "result_type": "decimal",
        "repair": None,
    }


def test_require_numeric_operands_refuses_an_unknown_field_reference() -> None:
    """A stored reference to a field outside the module names an unknown column."""

    salary = _field(SOURCE_ID, "Salary")
    node = parse_stored(f"{{f:{uuid7()}}}").node

    with pytest.raises(ExpressionError) as raised:
        service._require_numeric_operands([salary], node)

    assert raised.value.reason == "unknown_column"


def test_calculated_config_accepts_rollups_and_refuses_non_numeric_operands() -> None:
    """Rollup paths are accepted; text and repaired operands are refused as non-numeric."""

    source, target, salary, link, target_fields = _world()
    incoming = _field(
        TARGET_ID,
        "Parents",
        FieldType.RELATIONSHIP,
        target_module_id=SOURCE_ID,
        multiple_targets=True,
    )
    label = _field(TARGET_ID, "Label", FieldType.TEXT)
    comment = _field(SOURCE_ID, "Comment", FieldType.TEXT)
    repaired = _calc(
        SOURCE_ID,
        "Repaired",
        expression=f"{{f:{salary.id}}}",
        repair={"reason": "field_closed", "field_id": str(salary.id)},
    )
    fields = [salary, link, incoming, comment, repaired]
    links = [link, incoming]
    modules = {SOURCE_ID: source, TARGET_ID: target}

    count_config = service.calculated_config(
        SOURCE_ID,
        fields,
        "COUNT({Parents})",
        name="Link count",
        links=links,
        linked_fields=[label],
        modules=modules,
    )
    assert count_config["kind"] == "rollup"
    assert count_config["result_type"] == "decimal"

    with pytest.raises(HTTPException) as summed:
        service.calculated_config(
            SOURCE_ID,
            fields,
            "SUM({Parents → Label})",
            name="Label total",
            links=links,
            linked_fields=[label],
            modules=modules,
        )
    assert summed.value.detail["reason"] == "not_numeric"

    with pytest.raises(HTTPException) as text_operand:
        service.calculated_config(
            SOURCE_ID,
            fields,
            "{Comment}",
            name="Comment copy",
            links=links,
            linked_fields=[label],
            modules=modules,
        )
    assert text_operand.value.detail["reason"] == "not_numeric"

    with pytest.raises(HTTPException) as repaired_operand:
        service.calculated_config(
            SOURCE_ID,
            fields,
            "{Repaired}",
            name="Repaired copy",
            links=links,
            linked_fields=[label],
            modules=modules,
        )
    assert repaired_operand.value.detail["reason"] == "unknown_column"


def test_validate_link_paths_refuses_a_relationship_source() -> None:
    """A link path cannot read another link, even when the candidate is live."""

    source, target, salary, link, target_fields = _world()
    relationship = _field(
        TARGET_ID, "Parent", FieldType.RELATIONSHIP, target_module_id=SOURCE_ID
    )
    node = parse_stored(f"{{l:{link.id}:out:{relationship.id}}}").node

    with pytest.raises(ExpressionError) as raised:
        service._validate_link_paths(
            SOURCE_ID,
            node,
            links=[link],
            all_fields_by_id={str(relationship.id): relationship},
            modules={SOURCE_ID: source, TARGET_ID: target},
        )

    assert raised.value.reason == "unknown_column"


def test_linked_module_ids_for_expression_is_best_effort_and_deduplicated() -> None:
    """Discovery returns live linked module ids and an empty list for a bad expression."""

    source, target, salary, link, target_fields = _world()
    target_tax = target_fields[0]

    found = service.linked_module_ids_for_expression(
        SOURCE_ID,
        [salary, link],
        f"SUM({{Paylist → {target_tax.name}}})",
        links=[link],
        linked_fields=target_fields,
        modules={SOURCE_ID: source, TARGET_ID: target},
    )
    assert found == [TARGET_ID]

    assert (
        service.linked_module_ids_for_expression(
            SOURCE_ID,
            [salary, link],
            "{broken",
            links=[link],
            linked_fields=target_fields,
            modules={SOURCE_ID: source, TARGET_ID: target},
        )
        == []
    )
    assert service.linked_module_ids_for_expression(SOURCE_ID, [salary], "{Salary}") == []


def test_require_current_revision_accepts_matching_weak_etag_and_refuses_others() -> None:
    """PATCH requires If-Match: 428 when absent, 412 when stale or not a datetime."""

    field = _field(SOURCE_ID, "Salary")
    service.require_current_revision(field, f'W/"{field.updated_at.isoformat()}"')

    with pytest.raises(HTTPException) as missing:
        service.require_current_revision(field, None)
    assert missing.value.status_code == 428

    with pytest.raises(HTTPException) as garbage:
        service.require_current_revision(field, '"not-a-date"')
    assert garbage.value.status_code == 412

    with pytest.raises(HTTPException) as naive:
        service.require_current_revision(field, '"2026-12-06T14:00:00"')
    assert naive.value.status_code == 412

    with pytest.raises(HTTPException) as stale:
        service.require_current_revision(field, '"2026-12-06T13:00:00+00:00"')
    assert stale.value.status_code == 412
