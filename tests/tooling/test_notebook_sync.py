"""Contracts for the notebook sync tool and its workflow (scripts/notebook-sync)."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import unittest
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
TOOL = ROOT / "scripts/notebook-sync/sync_notebook.py"

_spec = importlib.util.spec_from_file_location("sync_notebook", TOOL)
assert _spec is not None and _spec.loader is not None
sync = importlib.util.module_from_spec(_spec)
sys.modules["sync_notebook"] = sync
_spec.loader.exec_module(sync)

SECRET = "s3cret-value-for-tests"
DOC_ID = "doc-id-for-tests-0123456789"


def make_slice(**overrides: object) -> object:
    values: dict[str, object] = {
        "id": "04a-sample",
        "title": "Sample",
        "doc_id_env": "GDOC_ID_04A_SAMPLE",
        "compress": False,
        "include": ("backend/**",),
        "ignore": (),
        "watch_paths": ("backend/",),
    }
    values.update(overrides)
    return sync.Slice(**values)


def make_manifest(*slices: object) -> object:
    return sync.Manifest(common_ignore=("**/tests/**",), slices=slices or (make_slice(),))


def manifest_json(**changes: object) -> dict[str, object]:
    base: dict[str, object] = {
        "common_ignore": ["**/tests/**"],
        "slices": [
            {
                "id": "01a-map",
                "title": "Map",
                "doc_id_env": "GDOC_ID_01A_MAP",
                "compress": True,
                "include": ["backend/**"],
                "ignore": [],
                "watch_paths": ["backend/"],
            }
        ],
    }
    base.update(changes)
    return base


class ManifestTests(unittest.TestCase):
    def test_shipped_manifest_loads_with_unique_ids_and_variables(self):
        manifest = sync.load_manifest()

        self.assertTrue(manifest.slices)
        for item in manifest.slices:
            with self.subTest(slice=item.id):
                self.assertTrue(item.watch_paths)
                self.assertTrue(item.include)

    def test_every_slice_variable_reaches_the_sync_step_as_a_secret(self):
        workflow = (ROOT / ".github/workflows/sync-notebook.yml").read_text()

        for item in sync.load_manifest().slices:
            with self.subTest(variable=item.doc_id_env):
                self.assertIn(
                    f"{item.doc_id_env}: ${{{{ secrets.{item.doc_id_env} }}}}\n", workflow
                )

    def test_duplicate_ids_and_variables_are_refused(self):
        slice_json = manifest_json()["slices"][0]
        for key, other in (("id", "01a-map"), ("doc_id_env", "GDOC_ID_01A_MAP")):
            twin = dict(slice_json, **{"id": "01b-map", "doc_id_env": "GDOC_ID_01B_MAP"})
            twin[key] = other
            with self.subTest(key=key), self.assertRaises(sync.ManifestError):
                sync.parse_manifest(manifest_json(slices=[slice_json, twin]))

    def test_bad_fields_are_refused(self):
        good = manifest_json()["slices"][0]
        for change in (
            {"id": "map"},
            {"doc_id_env": "gdoc_lower"},
            {"doc_id_env": "GDRIVE_SYNC_URL"},
            {"compress": "yes"},
            {"include": []},
            {"include": ["a,b"]},
            {"watch_paths": []},
            {"repo_tree": "yes"},
        ):
            with self.subTest(change=change), self.assertRaises(sync.ManifestError):
                sync.parse_manifest(manifest_json(slices=[dict(good, **change)]))


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.source = (ROOT / ".github/workflows/sync-notebook.yml").read_text()

    def test_triggers_are_push_to_main_and_manual_only(self):
        on = self.source.split("\non:\n", 1)[1].split("\n# ", 1)[0].split("\nconcurrency:", 1)[0]

        self.assertIn("  push:\n    branches: [main]\n", on)
        self.assertIn("  workflow_dispatch:\n", on)
        self.assertIn("default: all", on)
        self.assertNotIn("pull_request", on)

    def test_permissions_are_read_only_and_runs_are_serialized(self):
        self.assertIn("\npermissions:\n  contents: read\n", self.source)
        self.assertIn(
            "\nconcurrency:\n  group: sync-notebook-main\n  cancel-in-progress: false\n",
            self.source,
        )

    def test_manual_runs_from_other_branches_cannot_overwrite_the_docs(self):
        self.assertIn("if: ${{ github.ref == 'refs/heads/main' }}", self.source)

    def test_actions_are_pinned_to_the_shas_the_other_workflows_use(self):
        used = re.findall(r"uses: (\S+@[0-9a-f]{40})", self.source)
        others = "".join(
            path.read_text()
            for path in (ROOT / ".github/workflows").glob("*.yml")
            if path.name != "sync-notebook.yml"
        )

        self.assertEqual(len(used), 2)
        for action in used:
            with self.subTest(action=action):
                self.assertIn(action, others)
        self.assertIn("persist-credentials: false", self.source)
        self.assertIn("fetch-depth: 0", self.source)
        self.assertIn("node-version-file: .node-version", self.source)

    def test_run_script_reads_event_data_from_the_environment_only(self):
        run = self.source.split("        run: |\n", 1)[1]

        self.assertNotIn("${{", run)


def git(root: Path, *arguments: str) -> str:
    environment = {
        **os.environ,
        "GIT_AUTHOR_NAME": "Test",
        "GIT_AUTHOR_EMAIL": "test@example.invalid",
        "GIT_COMMITTER_NAME": "Test",
        "GIT_COMMITTER_EMAIL": "test@example.invalid",
    }
    return subprocess.run(
        ["git", *arguments],
        cwd=root,
        env=environment,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()


class SelectionTests(unittest.TestCase):
    def setUp(self):
        self.backend = make_slice(id="04a-backend", watch_paths=("backend/", "compose.yaml"))
        self.docs = make_slice(
            id="02a-docs", doc_id_env="GDOC_ID_02A_DOCS", watch_paths=("docs/*.md", "docs/specs/")
        )
        self.slices = (self.backend, self.docs)

    def test_a_changed_path_selects_only_the_slices_that_watch_it(self):
        cases = {
            "backend/app/main.py": ["04a-backend"],
            "compose.yaml": ["04a-backend"],
            "docs/README.md": ["02a-docs"],
            "docs/specs/deep/file.md": ["02a-docs"],
            "docs/plans/x.md": [],
            "backendish/x.py": [],
            "docs/sub/x.md": [],
        }
        for path, expected in cases.items():
            with self.subTest(path=path):
                chosen = sync.slices_for_paths(self.slices, [path])
                self.assertEqual([item.id for item in chosen], expected)

    def test_a_change_to_the_sync_tool_selects_every_slice(self):
        for path in ("scripts/notebook-sync/slices.json", ".github/workflows/sync-notebook.yml"):
            with self.subTest(path=path):
                self.assertEqual(len(sync.slices_for_paths(self.slices, [path])), 2)

    def test_slice_names_select_in_order_and_unknown_names_fail(self):
        manifest = make_manifest(*self.slices)
        chosen = sync.select_slices(
            manifest,
            names="02a-docs,04a-backend,02a-docs",
            changed_only=False,
            base_ref="",
            root=ROOT,
        )

        self.assertEqual([item.id for item in chosen], ["02a-docs", "04a-backend"])
        with self.assertRaises(sync.SyncError):
            sync.select_slices(manifest, names="nope", changed_only=False, base_ref="", root=ROOT)


class BaseRefTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        git(self.root, "init", "-q", "-b", "main")
        (self.root / "a.txt").write_text("a")
        git(self.root, "add", ".")
        git(self.root, "commit", "-qm", "first")
        self.first = git(self.root, "rev-parse", "HEAD")
        (self.root / "b dir").mkdir()
        (self.root / "b dir/b.txt").write_text("b")
        git(self.root, "add", ".")
        git(self.root, "commit", "-qm", "second")

    def test_an_ancestor_gives_the_changed_paths(self):
        paths, reason = sync.changed_paths(self.root, self.first)

        self.assertEqual(paths, ["b dir/b.txt"])
        self.assertEqual(reason, "")

    def test_a_renamed_file_reports_both_its_old_and_new_path(self):
        (self.root / "old.txt").write_text("content that git can match as a rename\n" * 20)
        git(self.root, "add", ".")
        git(self.root, "commit", "-qm", "add old")
        before = git(self.root, "rev-parse", "HEAD")
        git(self.root, "mv", "old.txt", "b dir/new.txt")
        git(self.root, "commit", "-qm", "rename")

        paths, _ = sync.changed_paths(self.root, before)

        self.assertEqual(sorted(paths or []), ["b dir/new.txt", "old.txt"])

    def test_missing_zero_unknown_and_diverged_bases_fall_back_to_all(self):
        git(self.root, "switch", "-q", "-c", "side", self.first)
        (self.root / "c.txt").write_text("c")
        git(self.root, "add", ".")
        git(self.root, "commit", "-qm", "side")
        diverged = git(self.root, "rev-parse", "HEAD")
        git(self.root, "switch", "-q", "main")
        for label, base in (
            ("empty", ""),
            ("zeros", "0" * 40),
            ("unknown", "1" * 40),
            ("diverged", diverged),
            ("option", "--output=/tmp/x"),
        ):
            with self.subTest(base=label):
                paths, reason = sync.changed_paths(self.root, base)
                self.assertIsNone(paths)
                self.assertTrue(reason)

    def test_changed_only_with_a_bad_base_selects_every_slice(self):
        manifest = make_manifest(make_slice(), make_slice(id="05a-x", doc_id_env="GDOC_ID_05A_X"))
        with contextlib.redirect_stdout(io.StringIO()):
            chosen = sync.select_slices(
                manifest, names="all", changed_only=True, base_ref="0" * 40, root=self.root
            )

        self.assertEqual(len(chosen), 2)

    def test_changed_only_without_a_matching_change_selects_nothing(self):
        manifest = make_manifest(make_slice(watch_paths=("backend/",)))

        chosen = sync.select_slices(
            manifest, names="all", changed_only=True, base_ref=self.first, root=self.root
        )

        self.assertEqual(chosen, [])


class RenderTests(unittest.TestCase):
    def test_header_reports_its_own_character_count_and_headroom(self):
        info = sync.GitInfo(
            sha="a" * 40,
            commit_time="2026-01-02T03:04:05+00:00",
            recent=tuple(f"{index:07x} commit {index}" for index in range(10)),
        )
        text = sync.render_slice(
            make_slice(compress=True), "body\n" * 1000, info, datetime(2026, 1, 2, tzinfo=UTC)
        )

        self.assertIn(f"Characters: {len(text):,} of 900,000", text)
        self.assertIn(f"(headroom {(900_000 - len(text)) / 9000:.1f}%)", text)
        self.assertIn("Commit: " + "a" * 40 + " (short aaaaaaa)", text)
        self.assertIn("Commit time: 2026-01-02T03:04:05+00:00", text)
        self.assertIn("Synced (UTC): 2026-01-02T00:00:00Z", text)
        self.assertIn("04a-sample", text)
        self.assertEqual(text.count("\n- 000000"), 10)
        self.assertTrue(text.endswith("body\n"))

    def test_repomix_runs_a_pinned_version_with_the_slice_options(self):
        manifest = make_manifest()
        command = sync.repomix_command(
            make_slice(compress=True, ignore=("x/**",)), manifest, Path("out.md")
        )

        self.assertIn("repomix@1.19.0", command)
        self.assertNotIn("repomix@latest", command)
        self.assertIn("--compress", command)
        self.assertEqual(command[command.index("--ignore") + 1], "**/tests/**,x/**")
        self.assertEqual(command[command.index("--include") + 1], "backend/**")

    def test_a_tree_slice_starts_with_the_tree_of_the_whole_repository(self):
        manifest = make_manifest()
        item = make_slice(repo_tree=True)
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "04a-sample.raw.md"

            def fake_repomix(command: list[str], _manifest: object, _root: Path) -> None:
                target = Path(command[command.index("--output") + 1])
                if "--no-files" in command:
                    self.assertEqual(command[command.index("--include") + 1], "**")
                    self.assertEqual(command[command.index("--ignore") + 1], "**/tests/**")
                    target.write_text("TREE-OF-EVERYTHING", encoding="utf-8")
                else:
                    target.write_text("SLICE-BODY", encoding="utf-8")

            with mock.patch.object(sync, "run_repomix", side_effect=fake_repomix):
                sync.pack_slice(item, manifest, Path(directory), output)

            text = output.read_text(encoding="utf-8")
            self.assertLess(text.index("TREE-OF-EVERYTHING"), text.index("SLICE-BODY"))
            self.assertEqual(list(Path(directory).glob("*.tree.md")), [])

    def test_a_slice_without_the_tree_option_runs_repomix_once(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "x.raw.md"
            with mock.patch.object(sync, "run_repomix") as run:
                sync.pack_slice(make_slice(), make_manifest(), Path(directory), output)

        self.assertEqual(run.call_count, 1)

    def test_repomix_does_not_receive_the_sync_secrets(self):
        with mock.patch.dict(
            os.environ,
            {
                "GDRIVE_SYNC_URL": "u",
                "GDRIVE_SYNC_SECRET": "s",
                "GDOC_ID_04A_SAMPLE": "d",
                "KEEP": "1",
            },
        ):
            environment = sync.clean_environment(["GDOC_ID_04A_SAMPLE"])

        self.assertEqual(environment.get("KEEP"), "1")
        for name in ("GDRIVE_SYNC_URL", "GDRIVE_SYNC_SECRET", "GDOC_ID_04A_SAMPLE"):
            self.assertNotIn(name, environment)


class FakeReceiver:
    """A local stand-in for the Apps Script web app: POST answers 302, the redirect answers."""

    def __init__(self, answers: list[tuple[int, str]]):
        self.answers = answers
        self.posts: list[dict[str, object]] = []
        self.gets = 0
        receiver = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args: object) -> None:
                return

            def do_POST(self) -> None:
                length = int(self.headers["Content-Length"])
                receiver.posts.append(json.loads(self.rfile.read(length)))
                status, _ = receiver.answers[min(len(receiver.posts), len(receiver.answers)) - 1]
                if status == 200:
                    self.send_response(302)
                    self.send_header("Location", "/echo")
                    self.end_headers()
                else:
                    self.send_response(status)
                    self.end_headers()

            def do_GET(self) -> None:
                receiver.gets += 1
                _, body = receiver.answers[min(len(receiver.posts), len(receiver.answers)) - 1]
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body.encode())

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/exec"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


def ok_body(doc_id: str = DOC_ID) -> str:
    return json.dumps({"ok": True, "docId": doc_id, "charsWritten": 5, "updatedAt": "now"})


class PushTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        path = Path(self.directory.name) / "04a-sample.md"
        path.write_text("hello — world", encoding="utf-8")
        self.built = sync.Built(slice=make_slice(), path=path, chars=13)
        sleep = mock.patch.object(sync.time, "sleep")
        sleep.start()
        self.addCleanup(sleep.stop)

    def receiver(self, *answers: tuple[int, str]) -> FakeReceiver:
        fake = FakeReceiver(list(answers))
        self.addCleanup(fake.close)
        return fake

    def push(self, fake: FakeReceiver) -> None:
        config = sync.SyncConfig(url=fake.url, secret=SECRET, doc_ids={"04a-sample": DOC_ID})
        sync.push_slice(config, self.built)

    def test_a_good_response_after_the_redirect_is_accepted(self):
        fake = self.receiver((200, ok_body()))

        self.push(fake)

        self.assertEqual(
            fake.posts, [{"secret": SECRET, "docId": DOC_ID, "content": "hello — world"}]
        )
        self.assertEqual(fake.gets, 1)

    def test_http_200_with_an_html_page_is_a_failure_and_is_not_retried(self):
        fake = self.receiver((200, "<html><body>Sign in to continue</body></html>"))

        with self.assertRaisesRegex(sync.SyncError, "not JSON"):
            self.push(fake)

        self.assertEqual(len(fake.posts), 1)

    def test_ok_false_and_a_wrong_doc_id_are_failures(self):
        for body, message in (
            (json.dumps({"ok": False, "error": "unauthorized"}), "unauthorized"),
            (json.dumps({"ok": "true", "docId": DOC_ID}), "refused"),
            (ok_body("another-doc"), "different document"),
            ("[]", "not an object"),
        ):
            with self.subTest(body=body), self.assertRaisesRegex(sync.SyncError, message):
                self.push(self.receiver((200, body)))

    def test_server_errors_and_busy_retry_then_succeed(self):
        busy = json.dumps({"ok": False, "error": "busy"})
        fake = self.receiver((503, ""), (200, busy), (200, ok_body()))

        self.push(fake)

        self.assertEqual(len(fake.posts), 3)

    def test_client_errors_are_not_retried(self):
        fake = self.receiver((403, ""))

        with self.assertRaisesRegex(sync.SyncError, "HTTP 403"):
            self.push(fake)

        self.assertEqual(len(fake.posts), 1)

    def test_retries_stop_after_the_limit(self):
        fake = self.receiver((502, ""))

        with self.assertRaisesRegex(sync.SyncError, "gave up after 4 attempts"):
            self.push(fake)

        self.assertEqual(len(fake.posts), sync.MAX_ATTEMPTS)

    def test_a_network_error_that_names_the_url_does_not_reach_the_message(self):
        fake = self.receiver((200, ok_body()))
        config = sync.SyncConfig(url=fake.url, secret=SECRET, doc_ids={"04a-sample": DOC_ID})
        leaky = sync.urllib.error.URLError(f"boom {fake.url}")

        with (
            mock.patch.object(sync.urllib.request, "urlopen", side_effect=leaky),
            self.assertRaises(sync.SyncError) as caught,
        ):
            sync.push_slice(config, self.built)

        self.assertNotIn(fake.url, str(caught.exception))
        self.assertTrue(caught.exception.__suppress_context__)

    def test_a_refused_connection_is_a_transient_failure_without_the_url(self):
        fake = self.receiver((200, ok_body()))
        fake.close()
        config = sync.SyncConfig(url=fake.url, secret=SECRET, doc_ids={"04a-sample": DOC_ID})

        with self.assertRaises(sync.SyncError) as caught:
            sync.push_slice(config, self.built)

        self.assertNotIn(fake.url, str(caught.exception))
        self.assertTrue(caught.exception.__suppress_context__)


class RunTests(unittest.TestCase):
    """The command as a whole, with Repomix replaced by a function that writes a body."""

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.body_chars = 1000
        self.manifest = make_manifest()
        patches = [
            mock.patch.object(sync, "load_manifest", side_effect=lambda: self.manifest),
            mock.patch.object(
                sync,
                "git_info",
                return_value=sync.GitInfo("b" * 40, "2026-01-01T00:00:00Z", ("x y",)),
            ),
            mock.patch.object(sync, "pack_slice", side_effect=self.fake_pack),
            mock.patch.object(sync.time, "sleep"),
        ]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)

    def fake_pack(self, _item: object, _manifest: object, _root: Path, output: Path) -> None:
        output.write_text("x" * self.body_chars, encoding="utf-8")

    def command(self, *argv: str, environ: dict[str, str] | None = None) -> tuple[int, str, str]:
        args = sync.parse_arguments(argv)
        out, err = io.StringIO(), io.StringIO()
        with (
            mock.patch.dict(os.environ, environ or {}, clear=True),
            contextlib.redirect_stdout(out),
            contextlib.redirect_stderr(err),
        ):
            code = sync.run(args, self.root)
        return code, out.getvalue(), err.getvalue()

    def test_dry_run_writes_the_slice_prints_the_table_and_makes_no_network_call(self):
        with mock.patch.object(
            sync.urllib.request, "urlopen", side_effect=AssertionError("network")
        ):
            code, out, _ = self.command("--dry-run")

        self.assertEqual(code, 0)
        self.assertIn("04a-sample", out)
        self.assertIn("headroom", out)
        written = (self.root / ".ai-context/04a-sample.md").read_text()
        self.assertIn("Characters:", written)
        self.assertFalse(list((self.root / ".ai-context").glob("*.raw.md")))

    def test_dry_run_exits_non_zero_when_a_slice_passes_900k_characters(self):
        self.body_chars = 900_001

        code, out, err = self.command("--dry-run")

        self.assertEqual(code, 1)
        self.assertIn("FAIL over cap", out)
        self.assertIn("exceeds the 900,000 cap", err)

    def test_a_slice_between_750k_and_900k_warns_but_passes(self):
        self.body_chars = 800_000

        code, out, _ = self.command("--dry-run")

        self.assertEqual(code, 0)
        self.assertIn("warn", out)

    def test_an_oversize_slice_stops_every_push(self):
        small = make_slice(id="05a-small", doc_id_env="GDOC_ID_05A_SMALL")
        self.manifest = make_manifest(make_slice(), small)
        self.body_chars = 900_001
        with mock.patch.object(
            sync.urllib.request, "urlopen", side_effect=AssertionError("network")
        ):
            code, _, _ = self.command(
                "--slices",
                "all",
                environ={
                    "GDRIVE_SYNC_URL": "https://example.invalid/exec",
                    "GDRIVE_SYNC_SECRET": SECRET,
                    "GDOC_ID_04A_SAMPLE": DOC_ID,
                    "GDOC_ID_05A_SMALL": DOC_ID + "2",
                },
            )

        self.assertEqual(code, 1)

    def test_missing_variables_are_named_without_their_values(self):
        with self.assertRaises(sync.SyncError) as caught:
            self.command("--slices", "04a-sample", environ={"GDRIVE_SYNC_SECRET": SECRET})

        message = str(caught.exception)
        self.assertIn("GDRIVE_SYNC_URL", message)
        self.assertIn("GDOC_ID_04A_SAMPLE", message)
        self.assertNotIn(SECRET, message)

    def test_a_plain_http_url_is_refused_outside_the_local_machine(self):
        environ = {
            "GDRIVE_SYNC_URL": "http://example.invalid/exec",
            "GDRIVE_SYNC_SECRET": SECRET,
            "GDOC_ID_04A_SAMPLE": DOC_ID,
        }

        with self.assertRaisesRegex(sync.SyncError, "https"):
            self.command("--slices", "all", environ=environ)

    def test_a_full_run_pushes_and_never_prints_the_url_the_secret_or_the_doc_id(self):
        fake = FakeReceiver([(200, ok_body())])
        self.addCleanup(fake.close)
        environ = {
            "GDRIVE_SYNC_URL": fake.url,
            "GDRIVE_SYNC_SECRET": SECRET,
            "GDOC_ID_04A_SAMPLE": DOC_ID,
        }

        code, out, err = self.command("--slices", "04a-sample", environ=environ)

        self.assertEqual(code, 0)
        self.assertEqual(len(fake.posts), 1)
        self.assertIn("1 of 1 slices pushed", out)
        for text in (out, err):
            for hidden in (fake.url, SECRET, DOC_ID):
                self.assertNotIn(hidden, text)

    def test_a_failed_push_exits_non_zero_and_leaks_nothing_even_if_the_receiver_echoes_it(self):
        fake = FakeReceiver([(200, json.dumps({"ok": False, "error": f"bad {DOC_ID} {SECRET}"}))])
        self.addCleanup(fake.close)
        environ = {
            "GDRIVE_SYNC_URL": fake.url,
            "GDRIVE_SYNC_SECRET": SECRET,
            "GDOC_ID_04A_SAMPLE": DOC_ID,
        }

        code, out, err = self.command("--slices", "04a-sample", environ=environ)

        self.assertEqual(code, 1)
        self.assertIn("FAILED push 04a-sample", err)
        for text in (out, err):
            for hidden in (fake.url, SECRET, DOC_ID):
                self.assertNotIn(hidden, text)

    def test_main_prints_no_traceback_for_an_unexpected_error(self):
        err = io.StringIO()
        with (
            mock.patch.object(sync, "run", side_effect=RuntimeError(f"boom {SECRET}")),
            contextlib.redirect_stderr(err),
        ):
            code = sync.main(["--dry-run"])

        self.assertEqual(code, 1)
        self.assertEqual(err.getvalue().strip(), "FAILED unexpected RuntimeError")

    def test_changed_only_and_slices_cannot_be_combined(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            sync.parse_arguments(["--changed-only", "--slices", "x"])


class ReceiverTests(unittest.TestCase):
    def setUp(self):
        self.source = (ROOT / "scripts/notebook-sync/apps_script_receiver.gs").read_text()

    def test_receiver_reads_its_settings_from_script_properties_and_holds_no_ids(self):
        self.assertIn("PropertiesService.getScriptProperties()", self.source)
        self.assertIn("'SYNC_SECRET'", self.source)
        self.assertIn("'ALLOWED_DOC_IDS'", self.source)
        self.assertIsNone(re.search(r"[A-Za-z0-9_-]{30,}", self.source))

    def test_receiver_checks_the_secret_and_allowlist_before_opening_a_document(self):
        order = [
            self.source.index(marker)
            for marker in ("unauthorized", "doc_not_allowed", "Docs.Documents.get")
        ]

        self.assertEqual(order, sorted(order))
        self.assertIn("LockService.getScriptLock()", self.source)
        self.assertIn("Docs.Documents.batchUpdate", self.source)
        self.assertIn("insertText", self.source)
        self.assertIn("deleteContentRange", self.source)
        # setText on a 700k-character body exceeds the 6-minute Apps Script limit.
        self.assertNotIn("setText(", self.source)


if __name__ == "__main__":
    unittest.main()
