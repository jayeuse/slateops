"""U5a: settle compute helpers skip invalid configs and read dependency order (no DB).

Covers the branches the formula tests do not: formula and record-calculated fields
with a missing or corrupt expression, formula link paths, arithmetic failures, lookup
and rollup answers, path-spec indexing, and the empty change list.
"""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from uuid import UUID

from uuid6 import uuid7

from app.systems.sandbox.calculated import settle
from app.systems.sandbox.fields.models import Field, FieldType

ORG_ID = UUID("018f0000-0000-7000-8000-0000000e5001")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000e5002")


def _field(
    name: str,
    field_type: FieldType = FieldType.CALCULATED,
    *,
    kind: str | None = "formula",
    expression: str | None = None,
    result_type: str = "decimal",
    repair: dict[str, Any] | None = None,
    position: int = 0,
) -> Field:
    config: dict[str, Any] = {"result_type": result_type, "repair": repair}
    if kind is not None:
        config["kind"] = kind
    if expression is not None:
        config["expression"] = expression
    return Field(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        name=name,
        type=field_type,
        required=False,
        position=position,
        is_deleted=False,
        config=config,
    )


def _stored(value: Decimal | None) -> Any:
    return settle._stored_decimal(value)


def test_compute_formulas_skips_missing_corrupt_and_link_expressions() -> None:
    """Only a valid stored formula computes; a link path and a bad config give null."""

    salary = _field("Salary", FieldType.DECIMAL, kind=None)
    tax = _field("Tax", FieldType.DECIMAL, kind=None)
    net = _field("Net", expression=f"{{f:{salary.id}}} - {{f:{tax.id}}}", position=0)
    missing = _field("Missing", position=1)
    corrupt = _field("Corrupt", expression="{broken", position=2)
    link_formula = _field(
        "Link formula", expression=f"SUM({{l:{__import__('uuid6').uuid7()}:in}})", position=3
    )
    repaired = _field(
        "Repaired",
        expression=f"{{f:{salary.id}}}",
        repair={"reason": "field_closed", "field_id": str(salary.id)},
        position=4,
    )

    result = settle.compute_formulas(
        [salary, tax, net, missing, corrupt, link_formula, repaired],
        {str(salary.id): "10", str(tax.id): "4"},
        {},
    )

    assert result == {
        str(net.id): Decimal("6"),
        str(missing.id): None,
        str(corrupt.id): None,
        str(link_formula.id): None,
    }
    assert str(repaired.id) not in result


def test_compute_record_calculated_skips_invalid_kinds_and_orders_dependencies() -> None:
    """Lookup values pass through; formula order, rollup answers, and errors are handled."""

    salary = _field("Salary", FieldType.DECIMAL, kind=None)
    repaired = _field("Repaired", expression=f"{{f:{salary.id}}}", repair={"reason": "x"})
    mystery = _field("Mystery", kind="mystery")
    missing = _field("Missing", position=1)
    corrupt = _field("Corrupt", expression="{broken", position=2)
    lookup = _field("Lookup", kind="lookup", expression="{Paylist → Name}", position=3)
    doubled = _field("Doubled", expression=f"{{f:{salary.id}}} * 2", position=4)
    plus_one = _field("Plus one", expression=f"{{f:{doubled.id}}} + 1", position=5)
    rollup_link = str(uuid7())
    rollup_source = str(uuid7())
    rollup = _field(
        "Rollup",
        kind="rollup",
        expression=f"SUM({{l:{rollup_link}:in:{rollup_source}}})",
        position=6,
    )
    divided = _field("Divided", expression=f"{{f:{salary.id}}} / 0", position=7)
    bare_path = _field(
        "Bare path", expression=f"{{l:{rollup_link}:out:{rollup_source}}}", position=8
    )
    uses_lookup = _field("Uses lookup", expression=f"{{f:{lookup.id}}} + 1", position=9)

    result = settle._compute_record_calculated(
        [
            salary,
            repaired,
            mystery,
            missing,
            corrupt,
            lookup,
            doubled,
            plus_one,
            rollup,
            divided,
            bare_path,
            uses_lookup,
        ],
        {str(salary.id): "3"},
        lookups={str(lookup.id): "High"},
        rollup_answers={(rollup_link, "in", rollup_source, "SUM"): Decimal("5")},
    )

    assert result[str(lookup.id)] == "High"
    assert result[str(doubled.id)] == _stored(Decimal("6"))
    assert result[str(plus_one.id)] == _stored(Decimal("7"))
    assert result[str(rollup.id)] == _stored(Decimal("5"))
    assert result[str(divided.id)] is None
    assert result[str(bare_path.id)] is None
    assert result[str(uses_lookup.id)] is None
    assert result[str(missing.id)] is None
    assert result[str(corrupt.id)] is None
    assert str(repaired.id) not in result
    assert str(mystery.id) not in result


def test_collect_path_specs_indexes_out_lookups_and_rollups_and_skips_bad_configs() -> None:
    """Only live stored lookup/rollup configs contribute links and modules."""

    lookup_link = str(uuid7())
    in_link = str(uuid7())
    out_link = str(uuid7())
    source_field = str(uuid7())

    repaired = _field("Repaired", kind="rollup", expression="SUM({f:x})", repair={"reason": "x"})
    primitive = _field("Primitive", FieldType.DECIMAL, kind=None)
    formula = _field("Formula", expression=f"{{f:{source_field}}}")
    missing = _field("Missing", kind="lookup")
    corrupt = _field("Corrupt", kind="rollup", expression="{broken")
    lookup = _field(
        "Lookup",
        kind="lookup",
        expression=f"{{l:{lookup_link}:out:{source_field}}}",
    )
    in_rollup = _field(
        "In rollup",
        kind="rollup",
        expression=f"SUM({{l:{in_link}:in:{source_field}}})",
    )
    out_rollup = _field(
        "Out rollup",
        kind="rollup",
        expression=f"SUM({{l:{out_link}:out:{source_field}}})",
    )

    lookups, rollups, in_links, out_links, by_module = settle._collect_path_specs(
        [repaired, primitive, formula, missing, corrupt, lookup, in_rollup, out_rollup]
    )

    assert [item.id for item, _path in lookups[MODULE_ID]] == [lookup.id]
    assert [(item.id, function) for item, _path, function in rollups[MODULE_ID]] == [
        (in_rollup.id, "SUM"),
        (out_rollup.id, "SUM"),
    ]
    assert in_links == {UUID(in_link)}
    assert out_links == {UUID(lookup_link), UUID(out_link)}
    assert by_module == {
        UUID(lookup_link): {MODULE_ID},
        UUID(out_link): {MODULE_ID},
    }


def test_settle_records_with_no_changes_returns_no_warnings() -> None:
    """An empty change list short-circuits before any query or guard evaluation."""

    settled = settle.settle_records(SimpleNamespace(), [], cause=settle.record_cause())

    assert settled.warnings == []
