"""A CSV file that stops at its size limit."""

import csv
import io
from collections.abc import Callable, Sequence


class BoundedCsvWriter:
    """Encodes each row before it counts, so the content never passes the limit."""

    def __init__(self, max_bytes: int, limit_exceeded: Callable[[], Exception]) -> None:
        self._content = bytearray()
        self._row = io.StringIO(newline="")
        self._writer = csv.writer(self._row)
        self._max_bytes = max_bytes
        self._limit_exceeded = limit_exceeded

    def append(self, cells: Sequence[str]) -> None:
        self._row.seek(0)
        self._row.truncate()
        self._writer.writerow(cells)
        encoded = self._row.getvalue().encode("utf-8")
        if len(self._content) + len(encoded) > self._max_bytes:
            raise self._limit_exceeded()
        self._content.extend(encoded)

    def content(self) -> bytes:
        return bytes(self._content)
