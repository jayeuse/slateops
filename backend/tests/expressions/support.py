"""Fixtures for the shared expression tests (U1, D8).

The API these tests pin (docs/specs/automations-calculated-fields.md, section 2):

- ``grammar.parse(text, resolve, *, functions, decimal_mark=".", stored=False,
  saving=True)``
- ``grammar.parse_stored(text, *, functions=FIELD_FUNCTIONS)``
- ``paths.PathRef(link, direction, field=None)``
- ``paths.Field(id, name, module_id)``
- ``paths.Link(id, name, source_module_id, target_module_id, multiple_targets=False)``
- ``paths.FieldResolver(module_id, fields, links, module_names)``: resolves the editor
  form for one module (``{Salary}``, ``{Receivable → Budget}``, ``{Paylists}``) and
  answers ``cardinality(path)`` with ``"one"`` or ``"many"`` (an ``in`` path is always
  ``"many"``; an ``out`` path is ``"many"`` only with ``multiple_targets``).

Paylists holds Salary and Tax; Receivable holds Budget and receives many Paylists;
Invoice points at one Receivable. That covers a formula, a rollup and a lookup.
"""

from uuid import UUID

from app.common.expressions.paths import Field, FieldResolver, Link


def _id(number: int) -> str:
    return str(UUID(int=number))


def field_key(number: int) -> str:
    """A stored field reference for a field the catalogue does not need to know."""

    return f"f:{_id(number)}"


MODULE_PAYLISTS = _id(1)
MODULE_RECEIVABLE = _id(2)
MODULE_INVOICE = _id(4)
SALARY = _id(11)
TAX = _id(12)
BUDGET = _id(21)
ROLLUP_LINK = _id(31)
LOOKUP_LINK = _id(32)

MODULE_NAMES = {
    MODULE_PAYLISTS: "Paylists",
    MODULE_RECEIVABLE: "Receivable",
    MODULE_INVOICE: "Invoice",
}


def formula_resolver(*, renamed: bool = False) -> FieldResolver:
    """Paylists with Salary and Tax, renamed to prove the stored form holds ids."""

    salary, tax = ("Base salary", "Deductions") if renamed else ("Salary", "Tax")
    return FieldResolver(
        MODULE_PAYLISTS,
        [Field(SALARY, salary, MODULE_PAYLISTS), Field(TAX, tax, MODULE_PAYLISTS)],
        [],
        MODULE_NAMES,
    )


def rollup_resolver() -> FieldResolver:
    """Receivable with Budget, receiving many Paylists that each hold Salary."""

    return FieldResolver(
        MODULE_RECEIVABLE,
        [Field(BUDGET, "Budget", MODULE_RECEIVABLE),
         Field(SALARY, "Salary", MODULE_PAYLISTS)],
        [Link(ROLLUP_LINK, "Paylists", MODULE_PAYLISTS, MODULE_RECEIVABLE)],
        MODULE_NAMES,
    )


def lookup_resolver(*, multiple_targets: bool = False) -> FieldResolver:
    """Invoice pointing at a Receivable, whose Budget it may look up."""

    return FieldResolver(
        MODULE_INVOICE,
        [Field(BUDGET, "Budget", MODULE_RECEIVABLE)],
        [Link(LOOKUP_LINK, "Receivable", MODULE_INVOICE, MODULE_RECEIVABLE,
              multiple_targets=multiple_targets)],
        MODULE_NAMES,
    )
