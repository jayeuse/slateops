"""The test files that a stack shard reads, and those that the stack-free lane reads."""

from functools import cache
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
MARK = "pytest.mark.integration"
# The files that the shards would miss, as the stack-free lane sees them (conftest.py).
missed_files: set[str] = set()


@cache
def _test_files(backend: Path) -> dict[str, str]:
    """Map each file that pytest collects by its default names to its text."""
    return {
        path.relative_to(backend).as_posix(): path.read_text(encoding="utf-8")
        for pattern in ("test_*.py", "*_test.py")
        for path in (backend / "tests").rglob(pattern)
    }


def integration_files(backend: Path) -> list[str]:
    """List the test files that name the mark; the other files cost a shard about 11 s."""
    return sorted(name for name, text in _test_files(backend).items() if MARK in text)


def unit_files(backend: Path) -> list[str]:
    """List the test files without the line that marks every test in the file."""
    line = f"pytestmark = {MARK}"
    files = _test_files(backend).items()
    return sorted(name for name, text in files if line not in text.splitlines())


def files_the_shards_miss(items, backend: Path = BACKEND) -> list[str]:
    """List the files with an integration test that `integration_files` does not find."""
    marked = {item.path for item in items if item.get_closest_marker("integration")}
    found = {backend / name for name in integration_files(backend)}
    return sorted(str(path) for path in marked - found)
