"""Row write helpers that need no database (D9.3 import mode)."""

from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException


@pytest.mark.parametrize("limit", ["row_size", "sheet_size", "rows", "cell"])
def test_import_mode_empties_only_the_cell_length_limit(
    monkeypatch: pytest.MonkeyPatch, limit: str,
) -> None:
    """Of the sheet limits, only a cell's own length is a cell problem (D9.3)."""

    from app.systems.openview.worksheets import row_writes
    from app.systems.openview.worksheets.cells import worksheet_limit

    def refuse(*_args: Any) -> Any:
        raise worksheet_limit(limit, 1, "A limit")

    monkeypatch.setattr(row_writes, "_convert", refuse)
    context = SimpleNamespace(empty_invalid=True, emptied=0,
                              columns={"c3": SimpleNamespace(type="text")})
    if limit == "cell":
        assert row_writes._create_cell(None, None, context, "c3", "x") is row_writes._EMPTIED
        assert context.emptied == 1
    else:
        with pytest.raises(HTTPException):
            row_writes._create_cell(None, None, context, "c3", "x")
        assert context.emptied == 0
