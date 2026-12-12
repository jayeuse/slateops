"""Computed-column expressions: the sheet-only checks over the shared grammar (spec
D7.1, D7.4, S3; automations D8).

The grammar itself lives in ``app.common.expressions`` (automations D8): the nodes,
limits, parser and helpers are re-exported below, so this module's importers do not
change. What stays here is the sheet's own reference resolution (``c…`` keys and
column names), the stored-form choice on save, and the cross-column graph rules.
Sheets keep compiling to SQL (``compile.py``); nothing is computed here (D7.2). The
editor form names columns (``{Quiz 1}``) and uses the organization's separators; the
stored form names column keys (``{c3}``) with ``.`` and ``,``. An expression saved
unchanged is read in its stored form. Limits hold while parsing: the length first,
then the nesting depth and the node count as the tree grows, so a hostile expression
is refused before it costs recursion or memory. Across columns, a reference loop, a
chain deeper than ten computed columns or an expanded size above 2,000 nodes is
refused, so one save cannot make every read build a huge expression.
"""

import re
from collections.abc import Collection, Mapping

from app.common.expressions import grammar
from app.common.expressions.grammar import (  # noqa: F401  (re-exported, see __all__)
    MAX_ARGUMENTS,
    MAX_CHAIN,
    MAX_DEPTH,
    MAX_EXPANDED_NODES,
    MAX_LITERAL_DIGITS,
    MAX_NODES,
    MAX_STORED_CHARACTERS,
    Binary,
    Call,
    ExpressionError,
    Function,
    Negate,
    Node,
    Number,
    Operator,
    Parsed,
    Ref,
    references,
    renamed,
    stored_text,
)
from app.systems.openview.worksheets.structure import (
    Column,
    SheetComputedColumn,
    SheetFromSheetColumn,
    SheetLookupColumn,
)

__all__ = [
    "Binary", "Call", "ExpressionError", "Function", "MAX_ARGUMENTS", "MAX_CHAIN",
    "MAX_DEPTH", "MAX_EXPANDED_NODES", "MAX_LITERAL_DIGITS", "MAX_NODES",
    "MAX_STORED_CHARACTERS", "Negate", "Node", "NUMERIC_TYPES", "Number", "Operator",
    "Parsed", "Ref", "check_expressions", "parse_stored", "references", "renamed",
    "stored_text",
]

NUMERIC_TYPES = frozenset({"number", "decimal", "int"})
_KEY = re.compile(r"c[0-9a-z]{1,8}")


class _Resolver:
    """A ``{...}`` reference to a column key: by key in the stored form, by name or key in
    the editor form; a name that is also another column's key is ambiguous."""

    def __init__(self, keys: Collection[str], names: Mapping[str, str], stored: bool) -> None:
        self.keys, self.names, self.stored = keys, names, stored

    def __call__(self, text: str) -> Ref:
        if self.stored:
            if _KEY.fullmatch(text) and text in self.keys:
                return Ref(text)
            raise ExpressionError("", "unknown_column", f"the sheet has no column {{{text}}}")
        named = self.names.get(text.strip().casefold())
        keyed = text if text in self.keys else None
        if named is not None and keyed is not None and named != keyed:
            raise ExpressionError("", "ambiguous_column", f"{{{text}}} is a column name "
                                  "and another column's key; rename the column")
        found = named or keyed
        if found is None:
            raise ExpressionError("", "unknown_column", f"the sheet has no column {{{text}}}")
        return Ref(found)


class _StoredKeys(set[str]):
    """Any well-formed key: the structure that holds the expression was checked on save."""

    def __contains__(self, item: object) -> bool:
        return isinstance(item, str) and _KEY.fullmatch(item) is not None


def _parse(text: str, resolve: _Resolver, decimal_mark: str, *, stored: bool,
           saving: bool) -> Parsed:
    """The sheet's window on the shared parser: the sheet function set, no link paths."""

    return grammar.parse(text, resolve, functions=grammar.SHEET_FUNCTIONS,
                         decimal_mark=decimal_mark, stored=stored, saving=saving)


def parse_stored(text: str) -> Parsed:
    """A stored expression, read back for a request: keys only, canonical separators."""

    return _parse(text, _Resolver(_StoredKeys(), {}, stored=True), ".", stored=True,
                  saving=False)


def _graph(parsed: dict[str, Parsed], names: dict[str, str]) -> None:
    """Loops, the chain depth and the expanded size, each named by its column (D7.4, S3)."""

    state: dict[str, int] = {}  # 1 visiting, 2 done
    depth: dict[str, int] = {}
    expanded: dict[str, int] = {}

    def visit(key: str, path: list[str]) -> None:
        if state.get(key) == 2:
            return
        if state.get(key) == 1:
            cycle = list(dict.fromkeys(path[path.index(key):]))
            raise ExpressionError(key, "loop", f"{names[key]}: the columns "
                                  f"{', '.join(names[item] for item in cycle)} use each other")
        state[key] = 1
        computed = [ref for ref in references(parsed[key].node) if ref in parsed]
        for ref in dict.fromkeys(computed):
            visit(ref, [*path, ref])
        depth[key] = 1 + max((depth[ref] for ref in computed), default=0)
        if depth[key] > MAX_CHAIN:
            raise ExpressionError(key, "chain_too_deep", f"{names[key]}: at most {MAX_CHAIN} "
                                  "computed columns can build on each other")
        size = parsed[key].node_count + sum(expanded[ref] - 1 for ref in computed)
        if size > MAX_EXPANDED_NODES:
            raise ExpressionError(key, "too_large", f"{names[key]}: with the computed columns "
                                  f"it uses, the expression is above {MAX_EXPANDED_NODES:,} "
                                  "parts")
        expanded[key] = size
        state[key] = 2

    for key in parsed:
        visit(key, [key])


_BRACED = re.compile(r"\{([^}]*)\}")


def _keys_only(text: str, keys: Collection[str], names: Mapping[str, str]) -> bool:
    """The text names columns only by key, the way a copy or a template sends it."""

    braced = _BRACED.findall(text)
    return bool(braced) and all(
        item in keys and names.get(item.strip().casefold(), item) == item for item in braced
    )


def _saved_form(column: SheetComputedColumn, keys: Collection[str], names: Mapping[str, str],
                unchanged: Collection[str], decimal_mark: str) -> Parsed:
    """The stored form when the text is saved again or sent in it (B10 review N-2), else
    the editor form with names and the organization's separators."""

    text = column.computed.expression
    if column.key in unchanged:
        return _parse(text, _Resolver(keys, names, True), ".", stored=True, saving=True)
    if _keys_only(text, keys, names):
        try:
            return _parse(text, _Resolver(keys, names, True), ".", stored=True, saving=True)
        except ExpressionError:
            pass  # typed with keys in the editor form, such as "{c3} * 1,5"
    return _parse(text, _Resolver(keys, names, False), decimal_mark, stored=False, saving=True)


def check_expressions(columns: list[Column], *, numeric_lookups: Collection[str],
                      unchanged: Collection[str], decimal_mark: str) -> dict[str, str]:
    """The stored text of each computed column, or :class:`ExpressionError` (route 6).

    ``numeric_lookups`` are the lookup and From another sheet keys that hold numbers
    (route 6 checks the From another sheet ones across sheets afterwards); ``unchanged``
    are computed keys saved again with their stored text, read in the stored form.
    """

    keys = {column.key for column in columns}
    names = {column.key: column.name for column in columns}
    by_name = {column.name.strip().casefold(): column.key for column in columns}
    numeric = {
        column.key for column in columns
        if column.type in NUMERIC_TYPES or isinstance(column, SheetComputedColumn)
        or (isinstance(column, SheetLookupColumn | SheetFromSheetColumn)
            and column.key in numeric_lookups)
    }
    parsed: dict[str, Parsed] = {}
    for column in columns:
        if not isinstance(column, SheetComputedColumn):
            continue
        try:
            found = _saved_form(column, keys, by_name, unchanged, decimal_mark)
        except ExpressionError as error:
            raise ExpressionError(column.key, error.reason,
                                   f"{column.name}: {error.message}") from error
        if len(stored_text(found.node)) > MAX_STORED_CHARACTERS:
            raise ExpressionError(column.key, "too_long", f"{column.name}: the expression is "
                                  "too long to keep; shorten it")
        for ref in references(found.node):
            if ref not in numeric:
                raise ExpressionError(column.key, "not_numeric",
                                       f"{column.name}: {names[ref]} does not hold numbers")
        parsed[column.key] = found
    _graph(parsed, names)
    return {key: stored_text(found.node) for key, found in parsed.items()}
