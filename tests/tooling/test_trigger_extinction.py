"""The trigger-removal extinction gate (TR-14, D3).

Fails if any git-tracked text file outside the allowlist names a table, route,
setting or key of the removed record-trigger feature. The word "trigger" itself
is free: automations, popovers, SQL and Windows tasks use it.
"""

from __future__ import annotations

import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

# Whole files that must keep old names. Each has a one-line reason.
ALLOW_FILES = {
    # The removal record itself.
    "docs/plans/trigger-removal.md",
    # This gate.
    "tests/tooling/test_trigger_extinction.py",
    # Historical data that assertion_guard and mutation tooling read exactly.
    "docs/plans/test-ledger.md",
    "docs/plans/mutation-baseline.json",
    "backend/tests/.test_durations",
    "backend/tests/.test_durations_unit",
    # Migration tests must name the old tables to prove the rename and strip.
    "backend/tests/migrations/test_record_events_rename_migration.py",
    "backend/tests/migrations/test_keyset_list_indexes.py",
    "backend/tests/migrations/test_table_storage_parameters.py",
}

# Names of the removed feature. A match outside ALLOW_FILES or LINE_EXCEPTIONS fails.
HARD_PATTERNS = [
    r"record_trigger",
    r"sandbox/triggers",
    r"trigger-runs",
    r"trigger_workers",
    r"scheduled_trigger",
    r"/api/sandbox/tests",
    r"triggerids",
    r"triggertraces",
    r"purge_trigger",
    r"data-test-mark",
    r"canvas-test-fill",
]

# (path, line pattern, reason). A hit is excused only when its line matches one of
# these for its file.
LINE_EXCEPTIONS: tuple[tuple[str, str, str], ...] = (
    # TR-8: the dead probe proves the removed route is never called.
    (
        "frontend/tests/http/auth-sign-in-destination.spec.ts",
        r"/api/sandbox/tests",
        "dead-probe 404 guard",
    ),
    # D-T11: the generic fallback still renders old trigger entities.
    (
        "frontend/tests/isolated/manage/audit-rules.spec.ts",
        r"record_trigger",
        "generic-fallback coverage",
    ),
    (
        "frontend/tests/isolated/api/route-manifest.spec.ts",
        r"/api/sandbox/(trigger-runs|tests|triggers|record-triggers)",
        "retired-path absence guard",
    ),
    (
        "backend/tests/contracts/test_retired_trigger_routes.py",
        r"/api/sandbox/(trigger-runs|tests|triggers|record-triggers)",
        "retired-route coverage (TR-8)",
    ),
)


def tracked_files() -> list[str]:
    out = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True)
    return out.stdout.split()


def is_text(path: Path) -> bool:
    try:
        with path.open("rb") as handle:
            return b"\0" not in handle.read(65536)
    except OSError:
        return False


def line_excused(name: str, line: str) -> bool:
    for allowed_path, pattern, _reason in LINE_EXCEPTIONS:
        if name == allowed_path and re.search(pattern, line):
            return True
    return False


class TriggerExtinctionTests(unittest.TestCase):
    def test_no_trigger_feature_references_outside_the_allowlist(self) -> None:
        hard = [re.compile(p, re.IGNORECASE) for p in HARD_PATTERNS]
        offenders: list[str] = []
        for name in tracked_files():
            if name.endswith(("uv.lock", "package-lock.json")):
                continue
            if name in ALLOW_FILES or name.startswith("backend/migrations/versions/"):
                continue
            path = ROOT / name
            if not is_text(path):
                continue
            try:
                lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
            except OSError:
                continue
            for number, line in enumerate(lines, 1):
                if any(pattern.search(line) for pattern in hard) and not line_excused(name, line):
                    offenders.append(f"{name}:{number}: {line.strip()[:160]}")
        self.assertEqual(offenders, [])
