"""U7: repair impacts, repairs and reopen clearing, without a database (spec 6).

Pins the seam of ``app.systems.sandbox.calculated.repair``:

* ``Dependent(kind, id, name, reason, field_id)`` names one live calculated field
  that must switch to Needs repair, with the reference that broke it.
* ``repair_impacts(db, closing_field_ids, retyped_field_ids, closing_module_ids)``
  reads the organization's live fields through one ``db.scalars(select(Field))`` and
  returns the fixed point: a formula that reads a now-repaired formula follows, at
  most ten rounds.
* ``apply_repairs(db, impacts, actor_id)`` writes ``config.repair`` on each named
  field and deletes its ``calculated_values`` rows per row (the audit listener
  refuses bulk writes).
* ``clear_repairs(db)`` clears repair on each field whose references are live again
  and recomputes its values through ``settle.backfill_field`` (Q9).

References AC-26 (Take-home pay = Salary - Tax is listed, then repaired and shows no
value), D16 (nothing fails silently) and Q9 (a reopen restores what it can).
"""

from __future__ import annotations

import importlib
import re
from typing import Any
from uuid import UUID

import pytest
from uuid6 import uuid7

from app.core.database.organization_scope import ORGANIZATION_SCOPE_KEY
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.publications.planner import _finish
from app.systems.sandbox.publications.rules import _field_key
from app.systems.sandbox.publications.schemas import PublicationChange

REPAIR_MODULE = "app.systems.sandbox.calculated.repair"
SETTLE_MODULE = "app.systems.sandbox.calculated.settle"
ORG_ID = UUID("018f0000-0000-7000-8000-0000000b0001")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000b0002")
OTHER_MODULE_ID = UUID("018f0000-0000-7000-8000-0000000b0003")
ACTOR_ID = UUID("018f0000-0000-7000-8000-0000000b0004")

# Frozen review digests (``planner._finish``); a plan with no calculated fields must
# keep these bytes so a review approved before U7 still matches its publish (spec 6).
EMPTY_IMPACT_DIGEST = "7e904e83e8573becff983962f1ac5a769ec5aea3733f70ad65ecae01d726db7f"
FIELD_CLOSE_IMPACT_DIGEST = "fb5473486bd26f9b49eabb3c699d6ffedb72df747b94b1c2baa037a1a717b1c6"
CLOSING_FIELD = _field_key("sample-requests", "sample-field-requests-tax")


def _module(name: str) -> Any:
    """Import late so a missing module fails each test with a clear reason."""

    try:
        return importlib.import_module(name)
    except ModuleNotFoundError as error:
        pytest.fail(f"{name} is missing: {error}", pytrace=False)


def _api(name: str) -> Any:
    module = _module(REPAIR_MODULE)
    value = getattr(module, name, None)
    if value is None:
        pytest.fail(f"{REPAIR_MODULE} must define {name}", pytrace=False)
    return value


def _ref(field_id: UUID) -> str:
    """The stored form of a same-record field reference (spec section 2)."""

    return "{f:" + str(field_id) + "}"


def _field(
    field_id: UUID,
    name: str,
    *,
    position: int,
    module_id: UUID = MODULE_ID,
    field_type: FieldType = FieldType.DECIMAL,
    expression: str | None = None,
    repair: dict[str, str] | None = None,
    deleted: bool = False,
) -> Field:
    """One live (or closed) field row, as the module stores it."""

    config: dict[str, Any] = {}
    if expression is not None:
        config = {
            "expression": expression,
            "kind": "formula",
            "result_type": "decimal",
            "repair": repair,
        }
    return Field(
        id=field_id,
        org_id=ORG_ID,
        module_id=module_id,
        name=name,
        type=field_type,
        required=False,
        position=position,
        is_deleted=deleted,
        config=config,
    )


def _dependent(impact: Any) -> tuple[Any, UUID, str, str, UUID | None]:
    return (impact.kind, impact.id, impact.name, impact.reason, impact.field_id)


class _Rows:
    """The slice of a SQLAlchemy scalar result the seam reads."""

    def __init__(self, rows: list[Any]) -> None:
        self._rows = list(rows)

    def all(self) -> list[Any]:
        return list(self._rows)

    def __iter__(self) -> Any:
        return iter(self._rows)


class _Session:
    """A session double that answers field and value selects by model.

    Any ``select(Field)`` returns every configured field; the seam filters in Python.
    Any ``select(CalculatedValue)`` returns every configured value row, and every
    ``db.delete`` records the row so a bulk delete cannot pass unnoticed.
    """

    def __init__(self, fields: list[Field], values: list[CalculatedValue] | None = None) -> None:
        self.info = {ORGANIZATION_SCOPE_KEY: ORG_ID}
        self._fields = list(fields)
        self._values = list(values or [])
        self.deleted: list[Any] = []
        self.added: list[Any] = []
        self.statements: list[Any] = []

    @staticmethod
    def _entity(statement: Any) -> Any:
        descriptions = getattr(statement, "column_descriptions", ())
        return descriptions[0].get("entity") if descriptions else None

    def scalars(self, statement: Any, *args: Any, **kwargs: Any) -> _Rows:
        self.statements.append(statement)
        entity = self._entity(statement)
        if entity is Field:
            return _Rows([item for item in self._fields if not item.is_deleted])
        if entity is CalculatedValue:
            return _Rows(self._values)
        return _Rows([])

    def execute(self, statement: Any, *args: Any, **kwargs: Any) -> _Rows:
        return self.scalars(statement, *args, **kwargs)

    def get(self, model: Any, ident: Any, *args: Any, **kwargs: Any) -> Any:
        if model is Field:
            return next((item for item in self._fields if item.id == ident), None)
        if model is CalculatedValue:
            key = tuple(ident) if isinstance(ident, (tuple, list)) else (ident,)
            return next(
                (row for row in self._values if (row.org_id, row.record_id, row.field_id) == key),
                None,
            )
        return None

    def add(self, instance: Any) -> None:
        self.added.append(instance)

    def delete(self, instance: Any) -> None:
        self.deleted.append(instance)

    def flush(self) -> None:
        return None


def test_field_close_is_listed_for_its_reader() -> None:
    """AC-26, D16: Take-home pay = {Salary} - {Tax} needs repair when Tax closes."""

    repair_impacts = _api("repair_impacts")
    salary, tax = uuid7(), uuid7()
    take_home = uuid7()
    fields = [
        _field(salary, "Salary", position=0),
        _field(tax, "Tax", position=1),
        _field(
            take_home,
            "Take-home pay",
            position=2,
            field_type=FieldType.CALCULATED,
            expression=f"{_ref(salary)} - {_ref(tax)}",
        ),
    ]

    impacts = repair_impacts(_Session(fields), {tax}, set(), set())

    assert [_dependent(item) for item in impacts] == [
        ("calculated_field", take_home, "Take-home pay", "field_closed", tax)
    ]


def test_a_retyped_operand_gives_field_retyped() -> None:
    """D16: an operand that changes type breaks the formula that reads it."""

    repair_impacts = _api("repair_impacts")
    salary, tax, take_home = uuid7(), uuid7(), uuid7()
    fields = [
        _field(salary, "Salary", position=0),
        _field(tax, "Tax", position=1),
        _field(
            take_home,
            "Take-home pay",
            position=2,
            field_type=FieldType.CALCULATED,
            expression=f"{_ref(salary)} - {_ref(tax)}",
        ),
    ]

    impacts = repair_impacts(_Session(fields), set(), {tax}, set())

    assert [_dependent(item) for item in impacts] == [
        ("calculated_field", take_home, "Take-home pay", "field_retyped", tax)
    ]


def test_a_reader_inside_a_closing_module_is_not_an_impact() -> None:
    """D16: a calculated field in a closing module closes with it, silently and correctly."""

    repair_impacts = _api("repair_impacts")
    salary, tax, take_home = uuid7(), uuid7(), uuid7()
    fields = [
        _field(salary, "Salary", position=0),
        _field(tax, "Tax", position=1),
        _field(
            take_home,
            "Take-home pay",
            position=2,
            field_type=FieldType.CALCULATED,
            expression=f"{_ref(salary)} - {_ref(tax)}",
        ),
    ]

    assert repair_impacts(_Session(fields), set(), set(), {MODULE_ID}) == []


def test_a_reader_of_a_field_in_a_closing_module_gives_module_closed() -> None:
    """D16: a live reader pointed at a field of a closing module is repaired."""

    repair_impacts = _api("repair_impacts")
    salary, tax, reader = uuid7(), uuid7(), uuid7()
    fields = [
        _field(salary, "Salary", position=0),
        _field(tax, "Tax", position=1, module_id=OTHER_MODULE_ID),
        _field(
            reader,
            "Tax lookup",
            position=2,
            field_type=FieldType.CALCULATED,
            expression=f"{_ref(salary)} - {_ref(tax)}",
        ),
    ]

    impacts = repair_impacts(_Session(fields), set(), set(), {OTHER_MODULE_ID})

    assert [_dependent(item) for item in impacts] == [
        ("calculated_field", reader, "Tax lookup", "module_closed", tax)
    ]


def test_a_closed_calculated_field_is_not_listed() -> None:
    """D16: a field that is already closed reads nothing, so it is not an impact."""

    repair_impacts = _api("repair_impacts")
    salary, tax, take_home = uuid7(), uuid7(), uuid7()
    fields = [
        _field(salary, "Salary", position=0),
        _field(tax, "Tax", position=1),
        _field(
            take_home,
            "Take-home pay",
            position=2,
            field_type=FieldType.CALCULATED,
            expression=f"{_ref(salary)} - {_ref(tax)}",
            deleted=True,
        ),
    ]

    assert repair_impacts(_Session(fields), {tax}, set(), set()) == []


def test_a_formula_reading_a_repaired_formula_follows_the_fixed_point() -> None:
    """D16: Net = {Take-home pay} - {Tax} must also switch off, or reads would break."""

    repair_impacts = _api("repair_impacts")
    salary, tax, take_home, net = uuid7(), uuid7(), uuid7(), uuid7()
    fields = [
        _field(salary, "Salary", position=0),
        _field(tax, "Tax", position=1),
        _field(
            take_home,
            "Take-home pay",
            position=2,
            field_type=FieldType.CALCULATED,
            expression=f"{_ref(salary)} - {_ref(tax)}",
        ),
        _field(
            net,
            "Net",
            position=3,
            field_type=FieldType.CALCULATED,
            expression=f"{_ref(take_home)} - {_ref(tax)}",
        ),
    ]

    impacts = repair_impacts(_Session(fields), {tax}, set(), set())

    assert {_dependent(item) for item in impacts} == {
        ("calculated_field", take_home, "Take-home pay", "field_closed", tax),
        ("calculated_field", net, "Net", "field_closed", take_home),
    }


def test_the_fixed_point_stops_after_ten_rounds() -> None:
    """D16: the chain is bounded; the eleventh reading formula keeps its last value."""

    repair_impacts = _api("repair_impacts")
    closing = uuid7()
    fields = [_field(closing, "Closed", position=0)]
    previous = closing
    for index in range(12):
        current = uuid7()
        fields.append(
            _field(
                current,
                f"Step {index}",
                position=index + 1,
                field_type=FieldType.CALCULATED,
                expression=_ref(previous),
            )
        )
        previous = current

    impacts = repair_impacts(_Session(fields), {closing}, set(), set())

    assert len(impacts) == 10
    assert {item.id for item in impacts} == {item.id for item in fields[1:11]}


def test_apply_repairs_sets_the_repair_and_deletes_value_rows() -> None:
    """D16, spec 1.1 and 1.3: one audited field update per row, one delete per value."""

    apply_repairs = _api("apply_repairs")
    Dependent = _api("Dependent")
    salary, tax, take_home, gross = uuid7(), uuid7(), uuid7(), uuid7()
    take_home_field = _field(
        take_home,
        "Take-home pay",
        position=2,
        field_type=FieldType.CALCULATED,
        expression=f"{_ref(salary)} - {_ref(tax)}",
    )
    gross_field = _field(
        gross,
        "Gross",
        position=3,
        field_type=FieldType.CALCULATED,
        expression=f"{_ref(salary)} * 2",
    )
    record_a, record_b = uuid7(), uuid7()
    stale = [
        CalculatedValue(org_id=ORG_ID, record_id=record_a, field_id=take_home, value={"v": 1}),
        CalculatedValue(org_id=ORG_ID, record_id=record_b, field_id=take_home, value={"v": 2}),
    ]
    # The double cannot reproduce the WHERE clause, so it holds only the impacted
    # field's rows; the integration file proves an unrelated field keeps its values.
    db = _Session([take_home_field, gross_field], stale)
    impacts = [
        Dependent(
            kind="calculated_field",
            id=take_home,
            name="Take-home pay",
            reason="field_closed",
            field_id=tax,
        )
    ]

    apply_repairs(db, impacts, ACTOR_ID)

    assert take_home_field.config["expression"] == f"{_ref(salary)} - {_ref(tax)}"
    assert take_home_field.config["repair"] == {"reason": "field_closed", "field_id": str(tax)}
    assert gross_field.config["repair"] is None
    assert [id(row) for row in db.deleted] == [id(row) for row in stale]


def test_clear_repairs_restores_a_field_whose_references_are_live(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Q9: a reopen clears repair and recomputes the field's values in the same call."""

    clear_repairs = _api("clear_repairs")
    settle = _module(SETTLE_MODULE)
    salary, tax, take_home, deductions, stale_field = (
        uuid7(),
        uuid7(),
        uuid7(),
        uuid7(),
        uuid7(),
    )
    backfills: list[Field] = []
    monkeypatch.setattr(settle, "backfill_field", lambda _db, item: backfills.append(item))
    take_home_field = _field(
        take_home,
        "Take-home pay",
        position=2,
        field_type=FieldType.CALCULATED,
        expression=f"{_ref(salary)} - {_ref(tax)}",
        repair={"reason": "field_closed", "field_id": str(tax)},
    )
    also_repaired = _field(
        deductions,
        "Also repaired",
        position=3,
        field_type=FieldType.CALCULATED,
        expression=f"{_ref(salary)} - {_ref(tax)}",
        repair={"reason": "field_closed", "field_id": str(tax)},
    )
    in_closed_module = _field(
        stale_field,
        "Stale",
        position=4,
        module_id=OTHER_MODULE_ID,
        field_type=FieldType.CALCULATED,
        expression=f"{_ref(salary)} + 1",
        repair={"reason": "module_closed", "field_id": str(salary)},
        deleted=True,
    )
    fields = [
        _field(salary, "Salary", position=0),
        _field(tax, "Tax", position=1),
        take_home_field,
        also_repaired,
        in_closed_module,
    ]
    db = _Session(fields)

    cleared = clear_repairs(db)

    assert {item.id for item in cleared} == {take_home, deductions}
    assert take_home_field.config["repair"] is None
    assert also_repaired.config["repair"] is None
    assert in_closed_module.config["repair"] == {
        "reason": "module_closed",
        "field_id": str(salary),
    }
    # One backfill per module: it recomputes every formula of the module, so a reader is
    # never backfilled while its operand is still in repair.
    assert len(backfills) == 1


def test_clear_repairs_keeps_a_field_with_a_closed_reference(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Q9: a reference that is still closed keeps its reader in repair, with no values."""

    clear_repairs = _api("clear_repairs")
    settle = _module(SETTLE_MODULE)
    salary, tax, take_home = uuid7(), uuid7(), uuid7()
    backfills: list[Field] = []
    monkeypatch.setattr(settle, "backfill_field", lambda _db, item: backfills.append(item))
    take_home_field = _field(
        take_home,
        "Take-home pay",
        position=2,
        field_type=FieldType.CALCULATED,
        expression=f"{_ref(salary)} - {_ref(tax)}",
        repair={"reason": "field_closed", "field_id": str(tax)},
    )
    fields = [
        _field(salary, "Salary", position=0),
        _field(tax, "Tax", position=1, deleted=True),
        take_home_field,
    ]

    cleared = clear_repairs(_Session(fields))

    assert cleared == []
    assert backfills == []
    assert take_home_field.config["repair"] == {
        "reason": "field_closed",
        "field_id": str(tax),
    }


def test_a_plan_without_calculated_fields_keeps_its_review_digest() -> None:
    """Preserved: a review with no calculated fields stays byte-identical (spec 6)."""

    empty = _finish([], [])
    assert empty.impact_digest == EMPTY_IMPACT_DIGEST

    closing = PublicationChange(kind="field", action="close", sandbox_id=CLOSING_FIELD, label="Tax")
    assert _finish([closing], []).impact_digest == FIELD_CLOSE_IMPACT_DIGEST


def test_the_impact_digest_covers_a_needs_repair_change() -> None:
    """Spec 6: the review digest covers a repair entry, so review and publish agree."""

    closing = PublicationChange(kind="field", action="close", sandbox_id=CLOSING_FIELD, label="Tax")
    needs_repair = PublicationChange(
        kind="calculated_field",
        action="needs_repair",
        sandbox_id="sample-requests:take-home-pay",
        label="Take-home pay",
    )

    plain = _finish([closing], [])
    with_repair = _finish([closing, needs_repair], [])

    assert with_repair.impact_digest != plain.impact_digest
    assert {(item.kind, item.action) for item in with_repair.changes} == {
        ("field", "close"),
        ("calculated_field", "needs_repair"),
    }


def test_clear_repairs_clears_all_repairs_and_flushes_before_backfilling_once_per_module(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """B3b: clear_repairs must clear all repair flags and flush before backfilling once per
    module, so reader B is never backfilled while dependency A is still in repair."""

    clear_repairs = _api("clear_repairs")
    settle = _module(SETTLE_MODULE)
    salary, field_a_id, field_b_id = uuid7(), uuid7(), uuid7()
    field_a = _field(
        field_a_id,
        "A",
        position=1,
        field_type=FieldType.CALCULATED,
        expression=f"{_ref(salary)} + 1",
        repair={"reason": "field_closed", "field_id": str(salary)},
    )
    field_b = _field(
        field_b_id,
        "B",
        position=2,
        field_type=FieldType.CALCULATED,
        expression=f"{_ref(field_a_id)} * 2",
        repair={"reason": "field_closed", "field_id": str(salary)},
    )
    # Put B before A so the old loop hits B while A is still in repair.
    db = _Session([_field(salary, "Salary", position=0), field_b, field_a])
    events: list[tuple[str, Any]] = []

    def spy_flush() -> None:
        events.append(("flush", (field_a.config["repair"], field_b.config["repair"])))

    def spy_backfill(_db: Any, item: Field) -> int:
        events.append(("backfill", (item.id, field_a.config["repair"], field_b.config["repair"])))
        return 0

    monkeypatch.setattr(db, "flush", spy_flush)
    monkeypatch.setattr(settle, "backfill_field", spy_backfill)

    clear_repairs(db)

    flush_events = [index for index, (kind, _data) in enumerate(events) if kind == "flush"]
    backfill_events = [
        (index, data) for index, (kind, data) in enumerate(events) if kind == "backfill"
    ]
    assert len(backfill_events) == 1
    assert flush_events, "clear_repairs must flush cleared repair flags before backfilling"
    assert flush_events[0] < backfill_events[0][0]
    _backfilled_id, a_repair_at_backfill, b_repair_at_backfill = backfill_events[0][1]
    assert a_repair_at_backfill is None
    assert b_repair_at_backfill is None


def test_repair_queries_carry_explicit_organization_filter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """N7: repair.py selects on Field and CalculatedValue must include an explicit org_id
    predicate in their WHERE clauses (backend/AGENTS.md organization-scope rule)."""

    repair_impacts = _api("repair_impacts")
    apply_repairs = _api("apply_repairs")
    clear_repairs = _api("clear_repairs")
    Dependent = _api("Dependent")
    settle = _module(SETTLE_MODULE)
    monkeypatch.setattr(settle, "backfill_field", lambda *_args, **_kwargs: 0)

    salary, tax, take_home = uuid7(), uuid7(), uuid7()
    take_home_field = _field(
        take_home,
        "Take-home pay",
        position=2,
        field_type=FieldType.CALCULATED,
        expression=f"{_ref(salary)} - {_ref(tax)}",
        repair={"reason": "field_closed", "field_id": str(tax)},
    )
    db = _Session(
        [_field(salary, "Salary", position=0), _field(tax, "Tax", position=1), take_home_field]
    )

    repair_impacts(db, {tax}, set(), set())
    apply_repairs(
        db,
        [Dependent("calculated_field", take_home, "Take-home pay", "field_closed", tax)],
        ACTOR_ID,
    )
    clear_repairs(db)

    assert len(db.statements) >= 3
    for statement in db.statements:
        compiled = str(statement.compile())
        where_clause = (
            re.split(r"\sWHERE\s", compiled, maxsplit=1)[-1]
            if re.search(r"\sWHERE\s", compiled)
            else ""
        )
        assert "org_id" in where_clause, f"Missing explicit org_id filter in: {compiled}"


def test_rollup_and_lookup_repair_on_closing_link_source_field_and_relationship_publish() -> None:
    """Spec 6: closing a link gives link_closed; closing a rollup source field gives field_closed;
    publication_closing_ids handles relationship closes."""

    repair_impacts = _api("repair_impacts")
    publication_closing_ids = _api("publication_closing_ids")
    from app.systems.sandbox.publications.models import SandboxBinding

    salary, link, remaining, lookup_field = uuid7(), uuid7(), uuid7(), uuid7()
    budget = uuid7()
    fields = [
        _field(salary, "Salary", position=0, module_id=OTHER_MODULE_ID),
        _field(budget, "Budget", position=0, module_id=MODULE_ID),
        _field(
            link,
            "Paylists",
            position=1,
            module_id=OTHER_MODULE_ID,
            field_type=FieldType.RELATIONSHIP,
        ),
        _field(
            remaining,
            "Remaining",
            position=1,
            module_id=MODULE_ID,
            field_type=FieldType.CALCULATED,
            expression=f"{_ref(budget)} - SUM({{l:{link}:in:{salary}}})",
        ),
        _field(
            lookup_field,
            "Client budget",
            position=2,
            module_id=OTHER_MODULE_ID,
            field_type=FieldType.CALCULATED,
            expression=f"{{l:{link}:out:{budget}}}",
        ),
    ]

    link_impacts = repair_impacts(_Session(fields), {link}, set(), set())
    assert {_dependent(item) for item in link_impacts} == {
        ("calculated_field", remaining, "Remaining", "link_closed", link),
        ("calculated_field", lookup_field, "Client budget", "link_closed", link),
    }

    salary_impacts = repair_impacts(_Session(fields), {salary}, set(), set())
    assert [_dependent(item) for item in salary_impacts] == [
        ("calculated_field", remaining, "Remaining", "field_closed", salary)
    ]

    changes = [
        PublicationChange(kind="relationship", action="close", sandbox_id="rel-1", label="Paylists")
    ]
    bindings = {
        "field": {},
        "module": {},
        "relationship": {
            "rel-1": SandboxBinding(
                org_id=ORG_ID, kind="relationship", sandbox_id="rel-1", field_id=link
            )
        },
    }
    closing_fields, closing_modules = publication_closing_ids(changes, bindings)
    assert closing_fields == {link}
    assert closing_modules == set()
