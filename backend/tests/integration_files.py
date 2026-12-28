"""The test files that a stack shard reads."""

from functools import cache
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
MARK = "pytest.mark.integration"
# The files that the shards would miss, as the stack-free lane sees them (conftest.py).
missed_files: set[str] = set()


@cache
def integration_files(backend: Path) -> list[str]:
    """List the test files that name the mark; the other files cost a shard about 11 s."""
    return sorted(
        {
            path.relative_to(backend).as_posix()
            # The names that pytest collects.
            for pattern in ("test_*.py", "*_test.py")
            for path in (backend / "tests").rglob(pattern)
            if MARK in path.read_text(encoding="utf-8")
        }
    )


def files_the_shards_miss(items, backend: Path = BACKEND) -> list[str]:
    """List the files with an integration test that `integration_files` does not find."""
    marked = {item.path for item in items if item.get_closest_marker("integration")}
    found = {backend / name for name in integration_files(backend)}
    return sorted(str(path) for path in marked - found)
