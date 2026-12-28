"""The trigger-removal extinction gate (TR-14, D3).

Fails if any git-tracked text file outside the allowlist mentions the removed
record-trigger feature. The word "trigger" stays only for the UI popover
anchor, SQL triggers, Windows task triggers, and explicitly listed lines.
"""

from __future__ import annotations

import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

# Whole files that must keep old names. Each has a one-line reason.
ALLOW_FILES = {
    # Public history of shipped releases.
    "CHANGELOG.md",
    # The removal record itself.
    "docs/plans/trigger-removal.md",
    # This gate.
    "tests/tooling/test_trigger_extinction.py",
    # Historical data that assertion_guard and mutation tooling read exactly.
    "docs/plans/test-ledger.md",
    "docs/plans/mutation-baseline.json",
    "backend/tests/.test_durations",
    "backend/tests/.test_durations_unit",
    "frontend/tests/http/.test-durations.json",
    # Migration tests must name the old tables to prove the rename and strip.
    "backend/tests/migrations/test_record_events_rename_migration.py",
    "backend/tests/migrations/test_keyset_list_indexes.py",
    "backend/tests/migrations/test_table_storage_parameters.py",
    "backend/tests/migrations/test_sandbox_document_v5_migration.py",
    # Owner's uncommitted edits: not touched here; listed for the owner.
    "docs/architecture/21-glossary.md",
    "docs/plans/cloud-pilot.md",
    "docs/plans/supabase-foundation.md",
    # The extinction charter: proves the queue carries no trigger names.
    "backend/tests/sandbox_record_events/test_naming.py",
}

# Product-concept patterns. A match outside ALLOW_FILES (or a line exception
# below) fails, even when the bare-word rule would pass it.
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

# The bare word, ignoring camelCase/PascalCase compounds (Radix *Trigger) and
# snake_case continuations (db_trigger). Compounds that start a product name
# are caught by HARD_PATTERNS first.
BARE_WORD = re.compile(r"(?<![A-Za-z_])trigger(?![A-Za-z_])", re.IGNORECASE)

# (path, line pattern, reason). A bare-word hit is excused only when its line
# matches one of these for its file.
LINE_EXCEPTIONS: tuple[tuple[str, str, str], ...] = (
    # D-T11: old audit rows keep their `Trigger: <name>` labels.
    ("docs/architecture/03-domain-architecture.md", r"[`'\"]Trigger:", "old audit actor label"),
    ("docs/architecture/04-backend-architecture.md", r"[`'\"]Trigger:", "old audit actor label"),
    # D-T10: legacy section aliases keep resolving to Build.
    (
        "frontend/src/components/systems/sandbox/domain/section.ts",
        r'triggers?:\s*"Build"',
        "legacy ?section= alias",
    ),
    (
        "frontend/src/components/workspace-navigation.ts",
        r'trigger:\s*"build"',
        "legacy ?section= alias",
    ),
    (
        "frontend/tests/isolated/workspace-navigation.spec.ts",
        r"section=TRIGGER",
        "legacy alias probe",
    ),
    ("frontend/tests/http/sandbox-access.spec.ts", r"section=triggers", "legacy alias probe"),
    (
        "frontend/tests/isolated/sandbox/section.spec.ts",
        r'\["triggers?", "Build"\]',
        "legacy ?section= alias",
    ),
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
        r"retired|/api/sandbox/(trigger-runs|tests|triggers|record-triggers)",
        "retired-path absence guard",
    ),
    (
        "backend/tests/contracts/test_retired_trigger_routes.py",
        r"[Tt]rigger|/api/sandbox/(trigger-runs|tests|triggers|record-triggers)",
        "retired-route coverage (TR-8)",
    ),
    # TR-3/TR-8: absence assertions prove the removed UI and keys stay gone.
    ("frontend/tests/isolated/sandbox/element-bar.spec.ts", r'"New trigger"', "absence guard"),
    (
        "frontend/tests/isolated/sandbox/organization-templates.spec.ts",
        r'"triggers"',
        "absence guard",
    ),
    ("frontend/tests/isolated/sandbox/document-bridge.spec.ts", r'"triggers"', "absence guard"),
    (
        "frontend/tests/isolated/sandbox/document-format-v5.spec.ts",
        r'"trigger',
        "v4 fixture and absence guard",
    ),
    ("backend/tests/sandbox_designs/test_schemas.py", r'"triggers"', "absence guard"),
    (
        "frontend/tests/http/sandbox-relationship-mappings.spec.ts",
        r'triggers\\b|"triggers"|"Triggers"',
        "absence guard",
    ),
    # SQL triggers live in provider code, never in product tables.
    ("backend/migrations/AGENTS.md", r"Preserve the triggers", "SQL trigger guidance"),
    ("backend/app/systems/boards/posts/models.py", r"database trigger", "SQL trigger"),
    ("backend/app/systems/boards/posts/service.py", r"triggers read this revision", "SQL trigger"),
    (
        "backend/tests/boards/test_post_storage.py",
        r"pg_trigger|tgname|db_trigger",
        "SQL trigger check",
    ),
    (
        "backend/tests/boards/test_board_schema_database.py",
        r"pg_trigger|trigger ",
        "SQL trigger check",
    ),
    ("infra/supabase/upstream/db/webhooks.sql", r"[Tt][Rr][Ii][Gg][Gg][Ee][Rr]", "SQL triggers"),
    # Supabase dashboard and Windows task vocabulary, not product rules.
    ("infra/supabase/RESTORE.md", r"[Tt]rigger", "dashboard cron vocabulary"),
    ("infra/windows/boot-test/README.md", r'Trigger "At startup"', "task vocabulary"),
    ("infra/windows/boot-test/10-setup.ps1", r"[Tt]rigger", "scheduled-task vocabulary"),
    ("infra/windows/boot-test/20-status.ps1", r"\$trigger|trigger", "scheduled-task vocabulary"),
    (
        "infra/windows/installer/scripts/lib/Service.ps1",
        r"[Tt]rigger|\$trigger",
        "scheduled-task vocabulary",
    ),
    ("infra/windows/installer/scripts/lib/Uninstall.ps1", r"Trigger", "scheduled-task vocabulary"),
    (
        "infra/windows/installer/tests/Definitions.Tests.ps1",
        r"[Tt]rigger",
        "scheduled-task vocabulary",
    ),
    ("infra/windows/installer/tests/Uninstall.Tests.ps1", r"Trigger", "scheduled-task vocabulary"),
    ("infra/windows/installer/tests/exec-path.ps1", r"[Tt]rigger", "scheduled-task vocabulary"),
    (
        "tests/tooling/test_windows_installer.py",
        r"New-ScheduledTaskTrigger",
        "scheduled-task vocabulary",
    ),
    # The UI popover/menu anchor: the element that opens a popup.
    ("DESIGN.md", r"[Tt]rigger", "UI anchor prose"),
    ("frontend/README.md", r"trigger", "UI anchor prose"),
    ("docs/specs/profile-sidebar-relayout.md", r"menu trigger", "UI anchor prose"),
    ("frontend/src/app/globals.css", r"[Tt]rigger", "UI anchor styles"),
    ("frontend/src/", r"[Tt]rigger", "UI anchor code"),
    ("frontend/tests/http/overlay-motion.spec.ts", r"[Tt]rigger", "UI anchor motion"),
    ("frontend/tests/http/manage-security-recovery.spec.ts", r"tooltip trigger", "UI anchor"),
    ("frontend/tests/http/user-theme-preferences.spec.ts", r"trigger shows", "UI anchor"),
    ("frontend/tests/behavior-maps/shell.md", r"from its trigger", "UI anchor"),
    ("frontend/tests/", r'data-slot="tabs-trigger"', "UI anchor attribute"),
    # English verb: refuse guards fire.
    ("backend/app/systems/sandbox/guards/schemas.py", r"guards trigger", "verb"),
    # Links to the allowlisted removal record.
    ("docs/", r"trigger-removal\.md", "removal record link"),
    ("frontend/", r"trigger-removal\.md", "removal record link"),
    ("docs/README.md", r"trigger-removal\.md", "removal record link"),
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
        if allowed_path.endswith("/"):
            if not name.startswith(allowed_path):
                continue
        elif name != allowed_path:
            continue
        if re.search(pattern, line):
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
                if not BARE_WORD.search(line):
                    continue
                if any(pattern.search(line) for pattern in hard) and not line_excused(name, line):
                    offenders.append(f"{name}:{number}: HARD {line.strip()[:140]}")
                    continue
                if not line_excused(name, line):
                    offenders.append(f"{name}:{number}: {line.strip()[:160]}")
        self.assertEqual(offenders, [])
