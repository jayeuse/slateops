"""The test files that a stack shard reads."""

from pathlib import Path

MARK = "pytest.mark.integration"
# The files that the shards would miss, as the stack-free lane sees them (conftest.py).
missed_files: set[str] = set()


def names_the_mark(path: Path) -> bool:
    return MARK in path.read_text(encoding="utf-8")


def integration_files(backend: Path) -> list[str]:
    """List the test files that name the mark; the other files cost a shard about 11 s."""
    return sorted(
        path.relative_to(backend).as_posix()
        # The names that pytest collects.
        for pattern in ("test_*.py", "*_test.py")
        for path in (backend / "tests").rglob(pattern)
        if names_the_mark(path)
    )


def files_the_shards_miss(items) -> list[str]:
    """List the files with an integration test that `integration_files` does not find."""
    marked = {item.path for item in items if item.get_closest_marker("integration")}
    return sorted(path.name for path in marked if not names_the_mark(path))
