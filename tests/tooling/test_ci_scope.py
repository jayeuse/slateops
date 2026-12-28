"""Focused contract tests for CI change classification."""

from __future__ import annotations

import http.client
import io
import json
import os
import tempfile
import unittest
import urllib.error
from contextlib import contextmanager, redirect_stdout
from email.message import Message
from pathlib import Path
from unittest.mock import patch

from scripts import ci_scope

from tests.tooling.git_support import git


class CiScopeTests(unittest.TestCase):
    def test_changed_paths_include_committed_staged_unstaged_and_untracked(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            git(root, "init", "-q")
            self._write(root, "backend/base.py")
            git(root, "add", ".")
            git(root, "commit", "-qm", "base")
            base = git(root, "rev-parse", "HEAD")

            self._write(root, "frontend/committed.ts")
            git(root, "add", ".")
            git(root, "commit", "-qm", "committed")
            self._write(root, "backend/staged.py")
            git(root, "add", "backend/staged.py")
            self._write(root, "frontend/unstaged.ts")
            self._write(root, "frontend/untracked.ts")

            self.assertEqual(
                ci_scope.collect_changed_paths(root, base),
                (
                    "backend/staged.py",
                    "frontend/committed.ts",
                    "frontend/unstaged.ts",
                    "frontend/untracked.ts",
                ),
            )

    def test_frontend_changes_select_the_unified_server_image(self):
        for path in (
            "frontend/src/components/systems/manage/page.tsx",
            "frontend/tests/isolated/manage-state.spec.ts",
        ):
            with self.subTest(path=path):
                scope = ci_scope.classify_paths([path], base_ref="base")
                self.assertTrue(scope.decisions["frontend"].run)
                self.assertFalse(scope.decisions["backend"].run)
                self.assertTrue(scope.decisions["server_image"].run)

    def test_unified_server_image_inputs_are_explicit(self):
        for path in (
            "frontend/package-lock.json",
            "frontend/next.config.ts",
            "frontend/src/lib/environment.ts",
            "infra/docker/backend.Dockerfile",
            "compose.yaml",
        ):
            with self.subTest(path=path):
                scope = ci_scope.classify_paths([path], base_ref="base")
                self.assertTrue(scope.decisions["server_image"].run)

    def test_frontend_route_contracts_select_the_backend_guard(self):
        for path in (
            "frontend/api-route-manifest.json",
            "frontend/src/lib/api.ts",
            "frontend/src/lib/auth-api.ts",
            "frontend/src/components/systems/openview/adapters/records-api.ts",
            "frontend/src/components/systems/manage/adapters/workspace-api.ts",
            "frontend/src/components/systems/access/state/api.ts",
            "frontend/src/components/systems/sandbox/state/api.ts",
            "frontend/src/components/systems/boards/adapters/new-control-api.ts",
        ):
            with self.subTest(path=path):
                scope = ci_scope.classify_paths([path], base_ref="base")
                self.assertTrue(scope.decisions["frontend"].run)
                self.assertTrue(scope.decisions["backend"].run)

    def test_shared_contracts_select_the_frontend_gate(self):
        scope = ci_scope.classify_paths(["contracts/openapi.json"], base_ref="base")
        self.assertTrue(scope.decisions["frontend"].run)
        self.assertIn("contracts/openapi.json", scope.decisions["frontend"].reason)
        # A hand edit to the snapshot alone must still meet the backend drift test.
        self.assertTrue(scope.decisions["backend"].run)
        self.assertIn("contracts/openapi.json", scope.decisions["backend"].reason)
        self.assertTrue(scope.decisions["server_image"].run)

    def test_backend_changes_keep_backend_and_unified_server_image_gates(self):
        for path in (
            "backend/app/systems/users/service.py",
            "infra/supabase/compose.yaml",
            "infra/supabase/upstream/db/roles.sql",
            "infra/supabase/upstream/envoy/lds.template.yaml",
        ):
            with self.subTest(path=path):
                scope = ci_scope.classify_paths([path], base_ref="base")
                self.assertTrue(scope.decisions["backend"].run)
                self.assertTrue(scope.decisions["server_image"].run)
                self.assertFalse(scope.decisions["frontend"].run)

    def test_node_version_pin_selects_frontend_and_server_image_only(self):
        scope = ci_scope.classify_paths([".node-version"], base_ref="base")
        self.assertTrue(scope.decisions["frontend"].run)
        self.assertTrue(scope.decisions["server_image"].run)
        self.assertFalse(scope.decisions["backend"].run)
        self.assertIn(".node-version", scope.decisions["frontend"].reason)

    def test_static_export_server_changes_select_frontend_and_backend(self):
        for path in ("backend/app/core/static_site.py", "backend/tests/static_export_server.py"):
            with self.subTest(path=path):
                scope = ci_scope.classify_paths([path], base_ref="base")
                self.assertTrue(scope.decisions["frontend"].run)
                self.assertTrue(scope.decisions["backend"].run)
                self.assertIn(path, scope.decisions["frontend"].reason)

    def test_shared_docker_context_rebuilds_the_unified_server_image(self):
        scope = ci_scope.classify_paths([".dockerignore"], base_ref="base")
        self.assertTrue(scope.decisions["server_image"].run)

    def test_shared_tooling_remains_fail_closed(self):
        scope = ci_scope.classify_paths(["scripts/run_tests.py"], base_ref="base")
        for name in ci_scope.GATE_NAMES:
            if name != "docs":
                self.assertTrue(scope.decisions[name].run)

    def test_repository_tooling_tests_remain_known_and_fail_closed(self):
        for path in (
            "tests/tooling/test_environment.py",
            "tests/tooling/test_ci_workflows.py",
        ):
            with self.subTest(path=path):
                scope = ci_scope.classify_paths([path], base_ref="base")
                for name in ci_scope.GATE_NAMES:
                    if name != "docs":
                        self.assertTrue(scope.decisions[name].run)

    def test_documentation_only_skips_functional_gates(self):
        scope = ci_scope.classify_paths(["README.md"], base_ref="base")
        self.assertTrue(scope.decisions["docs"].run)
        self.assertTrue(
            all(not decision.run for name, decision in scope.decisions.items() if name != "docs")
        )

    def test_unknown_paths_fail_closed_to_every_decision(self):
        scope = ci_scope.classify_paths([".vscode/settings.json"], base_ref="base")
        self.assertTrue(all(decision.run for decision in scope.decisions.values()))
        self.assertIn("unclassified", scope.decisions["frontend"].reason.lower())

    def test_base_resolution_failure_fails_closed(self):
        scope = ci_scope.classify_changes(Path.cwd(), "definitely-not-a-revision")
        self.assertIsNotNone(scope.error)
        self.assertEqual(scope.paths, ())
        self.assertTrue(all(decision.run for decision in scope.decisions.values()))

    def test_cli_writes_only_the_lean_gate_outputs(self):
        scope = ci_scope.classify_paths(["README.md"], base_ref="verified-base")
        with tempfile.TemporaryDirectory() as directory:
            output_path = Path(directory) / "github-output"
            stdout = io.StringIO()
            with (
                patch.object(ci_scope, "classify_changes", return_value=scope),
                redirect_stdout(stdout),
            ):
                result = ci_scope.main(
                    ["--base", "requested-base", "--github-output", str(output_path)]
                )

            payload = json.loads(stdout.getvalue())
            keys = [line.split("=", 1)[0] for line in output_path.read_text().splitlines()]
            self.assertEqual(result, 0)
            self.assertEqual(payload["base"], "verified-base")
            self.assertEqual(
                keys,
                [
                    "base",
                    "run_frontend",
                    "reason_frontend",
                    "run_backend",
                    "reason_backend",
                    "run_server_image",
                    "reason_server_image",
                    "run_docs",
                    "reason_docs",
                    "heavy_frontend",
                    "heavy_backend",
                    "tested",
                ],
            )

    def test_a_merge_of_the_tree_that_a_green_pull_request_tested_skips_only_the_heavy_lanes(self):
        with self._merge() as (root, head):
            outputs, summary = self._outputs(root, self._api(head))

        self.assertEqual((outputs["run_backend"], outputs["heavy_backend"]), ("true", "false"))
        self.assertEqual((outputs["run_frontend"], outputs["heavy_frontend"]), ("true", "false"))
        self.assertEqual(outputs["run_server_image"], "true")
        for text in (outputs["tested"], summary):
            self.assertIn("pull request #7", text)
            self.assertIn("run 41", text)
            self.assertRegex(text, r"tree [0-9a-f]{40}")

    def test_every_doubt_about_the_tested_tree_runs_every_lane(self):
        green = {"conclusion": "success"}
        cases = {
            "no run": {"runs": []},
            "failed run": {"run": {"conclusion": "failure"}},
            "cancelled run": {"run": {"conclusion": "cancelled"}},
            "unfinished run": {"run": {"status": "in_progress", "conclusion": None}},
            "run of another commit": {"run": {"head_sha": "0" * 40}},
            "run of another event": {"run": {"event": "push"}},
            "run of another workflow": {"run": {"path": ".github/workflows/other.yml"}},
            "run of another repository": {"run": {"head_repository": {"full_name": "x/fork"}}},
            "skipped lane": {"jobs": [green, {"conclusion": "skipped"}]},
            "no jobs": {"jobs": []},
            "more jobs than the answer holds": {"jobs": [green], "total": 101},
            "API error": {"error": OSError("down")},
            "answer that ends early": {"error": http.client.IncompleteRead(b"{")},
            "Git error": {"error": ci_scope.ClassificationError("Git command failed")},
            "answer that is not JSON": {"error": ValueError("not JSON")},
            "answer without runs": {"answer": {}},
            "answer of another shape": {"answer": []},
        }
        with self._merge() as (root, head):
            for case, change in cases.items():
                with self.subTest(case=case):
                    outputs, summary = self._outputs(root, self._api(head, **change))
                    self.assertEqual(outputs["heavy_backend"], "true")
                    self.assertEqual(outputs["heavy_frontend"], "true")
                    self.assertIn("Every lane runs", summary)
            for case, change in {
                "pull request": {"GITHUB_EVENT_NAME": "pull_request"},
                "manual run": {"GITHUB_EVENT_NAME": "workflow_dispatch"},
                "other branch": {"GITHUB_REF": "refs/heads/other"},
                "no token": {"GH_TOKEN": ""},
                "no repository": {"GITHUB_REPOSITORY": ""},
            }.items():
                with self.subTest(case=case):
                    outputs, _ = self._outputs(root, self._api(head), **change)
                    self.assertEqual(outputs["heavy_backend"], "true")

    def test_the_newest_run_of_the_commit_decides(self):
        with self._merge() as (root, head):
            old = self._run(head) | {"id": 40, "run_number": 1}
            new = self._run(head) | {"run_number": 2, "conclusion": "failure"}
            for runs in ([old, new], [new, old]):
                outputs, _ = self._outputs(root, self._api(head, runs=runs))
                self.assertEqual(outputs["heavy_backend"], "true")

    def test_a_direct_commit_and_a_merge_with_another_tree_run_every_lane(self):
        with self._merge() as (root, head):
            self._write(root, "backend/app/direct.py")
            git(root, "add", ".")
            git(root, "commit", "-qm", "direct")
            outputs, _ = self._outputs(root, self._api(head))
            self.assertEqual(outputs["heavy_backend"], "true")
        with self._merge(behind=True) as (root, head):
            outputs, _ = self._outputs(root, self._api(head))
            self.assertEqual(outputs["heavy_backend"], "true")

    def test_a_change_outside_a_side_never_starts_its_heavy_lanes(self):
        with self._merge(change="docs/note.md") as (root, head):
            outputs, summary = self._outputs(root, self._api(head))
        self.assertEqual((summary, outputs["tested"]), ("", ""))
        self.assertEqual((outputs["run_backend"], outputs["heavy_backend"]), ("false", "false"))
        self.assertEqual((outputs["run_frontend"], outputs["heavy_frontend"]), ("false", "false"))

    def test_the_api_answer_is_read_again_only_when_another_try_can_help(self):
        def refused(code: int) -> urllib.error.HTTPError:
            return urllib.error.HTTPError("https://api.invalid/x", code, "no", Message(), None)

        def read(*answers: object) -> tuple[object, int]:
            with (
                patch.object(ci_scope.urllib.request, "urlopen", side_effect=answers) as opened,
                patch.object(ci_scope.time, "sleep"),
            ):
                try:
                    return ci_scope.read_api("https://api.invalid/x", "secret"), opened.call_count
                except (OSError, http.client.HTTPException) as error:
                    return type(error), opened.call_count

        for error in (OSError("down"), http.client.IncompleteRead(b"{"), refused(502)):
            with self.subTest(error=error):
                self.assertEqual(read(error, io.BytesIO(b'{"ok": 1}')), ({"ok": 1}, 2))
                self.assertEqual(read(error, error, error), (type(error), 3))
        self.assertEqual(read(refused(403)), (urllib.error.HTTPError, 1))

    @contextmanager
    def _merge(self, change: str = "scripts/tool.py", behind: bool = False):
        """A repository whose HEAD merges one pull request; `behind` gives it another tree."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            git(root, "init", "-qb", "main")
            self._write(root, "README.md")
            git(root, "add", ".")
            git(root, "commit", "-qm", "base")
            git(root, "checkout", "-qb", "work")
            self._write(root, change)
            git(root, "add", ".")
            git(root, "commit", "-qm", "work")
            head = git(root, "rev-parse", "HEAD")
            git(root, "checkout", "-q", "main")
            if behind:
                self._write(root, "backend/app/other.py")
                git(root, "add", ".")
                git(root, "commit", "-qm", "other")
            git(root, "merge", "-q", "--no-ff", "-m", "Merge pull request #7 from x/work", "work")
            yield root, head

    @staticmethod
    def _run(head: str) -> dict[str, object]:
        return {
            "id": 41,
            "run_number": 1,
            "event": "pull_request",
            "path": ".github/workflows/backend.yml",
            "status": "completed",
            "conclusion": "success",
            "head_sha": head,
            "head_repository": {"full_name": "owner/name"},
        }

    def _api(self, head: str, **change):
        runs = change.get("runs", [self._run(head) | change.get("run", {})])
        jobs = change.get("jobs", [{"conclusion": "success"}])

        def answer(url: str, token: str) -> object:
            self.assertEqual(token, "secret")
            self.assertTrue(url.startswith("https://api.github.com/repos/owner/name/actions/"))
            if "error" in change:
                raise change["error"]
            if "answer" in change:
                return change["answer"]
            if "/jobs?" in url:
                return {"total_count": change.get("total", len(jobs)), "jobs": jobs}
            self.assertIn(f"/workflows/backend.yml/runs?event=pull_request&head_sha={head}", url)
            return {"workflow_runs": runs}

        return answer

    def _outputs(self, root: Path, api, **change: str) -> tuple[dict[str, str], str]:
        """What the scope step of a push to `main` writes for the repository in `root`."""
        output, summary = root.parent / f"{root.name}.out", root.parent / f"{root.name}.md"
        environment = {
            "GITHUB_EVENT_NAME": "push",
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_REPOSITORY": "owner/name",
            "GITHUB_STEP_SUMMARY": str(summary),
            "GH_TOKEN": "secret",
        }
        try:
            with (
                patch.dict(os.environ, environment | change),
                patch.object(ci_scope, "read_api", side_effect=api),
                patch.object(ci_scope, "ROOT", root),
                redirect_stdout(io.StringIO()),
            ):
                base = git(root, "rev-parse", "HEAD^1")
                arguments = ["--base", base, "--workflow", "backend.yml"]
                self.assertEqual(ci_scope.main([*arguments, "--github-output", str(output)]), 0)
            lines = output.read_text().splitlines()
            return dict(
                line.split("=", 1) for line in lines
            ), summary.read_text() if summary.exists() else ""
        finally:
            output.unlink(missing_ok=True)
            summary.unlink(missing_ok=True)

    @staticmethod
    def _write(root: Path, relative: str) -> None:
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("# test\n")


if __name__ == "__main__":
    unittest.main()
