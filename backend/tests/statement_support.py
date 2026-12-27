"""Records the SQL that a request runs, for tests that hold a read to a number of statements."""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from sqlalchemy import event


@contextmanager
def recorded_statements(target: Any) -> Iterator[list[str]]:
    """The first 160 characters of each statement on `target`, an engine or one connection."""
    executed: list[str] = []

    def record(_connection: object, _cursor: object, statement: str, *_args: object) -> None:
        # Binding the transaction to its organization is infrastructure, not route work.
        if "set_config('slateops.org_id'" not in statement:
            executed.append(" ".join(statement.split())[:160])

    event.listen(target, "before_cursor_execute", record)
    try:
        yield executed
    finally:
        event.remove(target, "before_cursor_execute", record)
