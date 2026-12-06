"""U1 shared expressions: the sheets keep every name they import (D8).

The spec's preserved behavior is that ``openview/worksheets/expression.py`` keeps its
public names and ``tests/worksheets/test_worksheet_expression*.py`` pass unchanged. This
file imports from the sheet module exactly what its eight importers read today and checks
that the node types and the error class are the shared ones, so a sheet column and a field
expression build the same tree.
"""

import pytest
from app.common.expressions import grammar

import app.systems.openview.worksheets.expression as sheets

# The import statements in each sheet importer at the shared-expression change (U1).
IMPORTS = {
    "compile.py": ["Binary", "Call", "Negate", "Node", "Number", "Ref"],
    "projection.py": ["ExpressionError", "Node", "parse_stored", "references"],
    "sheet_lookup_cost.py": ["ExpressionError", "parse_stored", "references"],
    "create_sources.py": [
        "NUMERIC_TYPES", "ExpressionError", "check_expressions", "parse_stored",
        "references", "renamed", "stored_text",
    ],
    "export.py": ["MAX_CHAIN"],
    "structure_save.py": ["NUMERIC_TYPES", "ExpressionError", "check_expressions"],
    "sheet_lookup_save.py": [
        "MAX_CHAIN", "MAX_EXPANDED_NODES", "NUMERIC_TYPES", "ExpressionError",
        "parse_stored", "references",
    ],
    "from_sheet.py": ["MAX_CHAIN"],
}


@pytest.mark.parametrize(("importer", "names"), IMPORTS.items())
def test_the_sheet_module_still_exports_what_an_importer_reads(
    importer: str, names: list[str],
) -> None:
    missing = [name for name in names if not hasattr(sheets, name)]
    assert not missing, f"{importer} imports missing names: {missing}"


def test_the_sheet_module_reuses_the_shared_nodes_error_and_limits() -> None:
    assert sheets.ExpressionError is grammar.ExpressionError
    assert sheets.Number is grammar.Number
    assert sheets.Ref is grammar.Ref
    assert sheets.Negate is grammar.Negate
    assert sheets.Binary is grammar.Binary
    assert sheets.Call is grammar.Call
    assert sheets.MAX_CHAIN == grammar.MAX_CHAIN
    assert sheets.MAX_EXPANDED_NODES == grammar.MAX_EXPANDED_NODES


def test_the_sheet_stored_form_and_helpers_still_work() -> None:
    assert sheets.NUMERIC_TYPES == frozenset({"number", "decimal", "int"})
    assert sheets.parse_stored("ROUND({c3} * 1.5, 2)").node_count == 5
    for helper in ("check_expressions", "renamed", "stored_text", "references"):
        assert callable(getattr(sheets, helper))
