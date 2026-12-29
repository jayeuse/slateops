"""Contracts for the required GitHub Actions checks and their comparison commands."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path

import yaml

from tests.tooling.git_support import git

ROOT = Path(__file__).resolve().parents[2]


class CiWorkflowContractTests(unittest.TestCase):
    def source(self, name: str) -> str:
        return (ROOT / ".github/workflows" / name).read_text()

    def jobs(self, source: str) -> list[str]:
        return re.findall(r"(?m)^  ([a-z][a-z0-9-]*):\n", source.split("jobs:\n", 1)[1])

    def backend_comparison_step(self, script: str) -> tuple[str, str]:
        changes = self.source("backend.yml").split("\n  changes:\n", 1)[1]
        changes = changes.split("\n  quality:\n", 1)[0]
        step = next(step for step in re.split(r"(?m)^      - ", changes) if script in step)
        run = step.split("        run: ", 1)[1]
        command = textwrap.dedent(run[2:]) if run.startswith("|\n") else run.strip()
        return step, command

    def test_required_workflows_drop_a_stalled_git_transfer(self) -> None:
        # Git stops a transfer below this speed, and actions/checkout then fetches again by
        # itself. The limit stays below 270 kB/s, the speed of the slow machines: 500 kB/s
        # failed all three tries of a checkout there (two gate runs of 2026-12-28).
        for name in ("backend.yml", "frontend.yml", "security.yml"):
            with self.subTest(workflow=name):
                env = yaml.safe_load(self.source(name)).get("env", {})
                self.assertEqual(env.get("GIT_HTTP_LOW_SPEED_LIMIT"), "100000")
                self.assertEqual(env.get("GIT_HTTP_LOW_SPEED_TIME"), "10")

    def test_every_change_runs_the_tooling_checks_that_read_the_frontend(self) -> None:
        # `quality` runs all tooling tests, but only for a backend change. A frontend change
        # broke this check on main (#374), and the next backend change found it.
        changes = yaml.safe_load(self.source("backend.yml"))["jobs"]["changes"]
        self.assertNotIn("if", changes)
        [step] = [
            step for step in changes["steps"] if "test_trigger_extinction" in step.get("run", "")
        ]
        self.assertEqual(
            step["run"],
            "python3 -m unittest tests.tooling.test_trigger_extinction "
            "tests.tooling.test_test_selection",
        )
        self.assertFalse({"if", "continue-on-error"} & set(step))

    def run_backend_comparison_step(
        self, root: Path, script: str, event: str, base: str, outputs: dict[str, str] | None = None
    ) -> subprocess.CompletedProcess[str]:
        step, command = self.backend_comparison_step(script)
        base_expression = re.search(r"(?m)^\s+BASE_SHA: (.+)$", step)[1]
        bindings = {
            "${{ github.event.pull_request.base.sha || github.event.before }}": base,
            "${{ steps.scope.outputs.base }}": (outputs or {}).get("base", ""),
        }
        self.assertIn(base_expression, bindings)
        self.assertNotRegex(step, r"(?m)^\s*(if|continue-on-error):")
        output = root.parent / "github-output"
        if script == "ci_scope.py":
            output.unlink(missing_ok=True)
        return subprocess.run(
            ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", "-c", command],
            cwd=root,
            env={
                "PATH": os.environ["PATH"],
                "GITHUB_EVENT_NAME": event,
                "BASE_SHA": bindings[base_expression],
                "GITHUB_OUTPUT": str(output),
            },
            check=False,
            capture_output=True,
            text=True,
        )

    @staticmethod
    def diverged_backend_checkout(root: Path) -> tuple[str, str]:
        root.mkdir()
        git(root, "init", "-q")
        (root / "scripts").mkdir()
        for script in ("ci_scope.py", "assertion_guard.py"):
            shutil.copyfile(ROOT / "scripts" / script, root / "scripts" / script)
        test = root / "backend/tests/test_comparison.py"
        test.parent.mkdir(parents=True)
        original = "def test_original():\n    assert value == 1\n"
        test.write_text(original)
        git(root, "add", ".")
        git(root, "commit", "-qm", "P: common ancestor")
        fork = git(root, "rev-parse", "HEAD")
        test.write_text(original + "\ndef test_target_only():\n    assert target_value == 2\n")
        git(root, "add", ".")
        git(root, "commit", "-qm", "B: target-only assertion")
        target = git(root, "rev-parse", "HEAD")
        git(root, "checkout", "-q", "--detach", fork)
        product = root / "backend/app/head.py"
        product.parent.mkdir()
        product.write_text("HEAD_VALUE = 3\n")
        git(root, "add", ".")
        git(root, "commit", "-qm", "H: head-only backend change")
        return fork, target

    def test_backend_pr_comparisons_use_the_fork_point_of_a_diverged_target(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "repo"
            fork, target = self.diverged_backend_checkout(root)
            scope = self.run_backend_comparison_step(root, "ci_scope.py", "pull_request", target)
            self.assertEqual(scope.returncode, 0, scope.stderr)
            outputs = dict(
                line.split("=", 1)
                for line in (root.parent / "github-output").read_text().splitlines()
            )
            guard = self.run_backend_comparison_step(
                root, "assertion_guard.py", "pull_request", target, outputs
            )
            self.assertEqual(outputs["base"], fork, guard.stderr)
            self.assertEqual(json.loads(scope.stdout)["paths"], ["backend/app/head.py"])
            self.assertEqual(guard.returncode, 0, guard.stderr)

    def test_backend_push_comparisons_preserve_the_previous_event_sha(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "repo"
            _, previous = self.diverged_backend_checkout(root)
            scope = self.run_backend_comparison_step(root, "ci_scope.py", "push", previous)
            self.assertEqual(scope.returncode, 0, scope.stderr)
            outputs = dict(
                line.split("=", 1)
                for line in (root.parent / "github-output").read_text().splitlines()
            )
            self.assertEqual(outputs["base"], previous)
            guard = self.run_backend_comparison_step(
                root, "assertion_guard.py", "push", previous, outputs
            )
            self.assertNotEqual(guard.returncode, 0)
            self.assertIn("1 assertion(s) removed, 0 recorded", guard.stderr)

    def test_backend_invalid_comparison_bases_cannot_bypass_the_guard(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "repo"
            self.diverged_backend_checkout(root)
            for event in ("pull_request", "push"):
                for base in ("missing-revision", "0" * 40, ""):
                    with self.subTest(event=event, base=base):
                        scope = self.run_backend_comparison_step(root, "ci_scope.py", event, base)
                        output = root.parent / "github-output"
                        if event == "pull_request":
                            self.assertNotEqual(scope.returncode, 0)
                            self.assertFalse(output.exists())
                        else:
                            self.assertEqual(scope.returncode, 0, scope.stderr)
                            outputs = dict(
                                line.split("=", 1) for line in output.read_text().splitlines()
                            )
                            self.assertEqual(outputs["base"], "")
                            for gate in ("frontend", "backend", "server_image", "docs"):
                                self.assertEqual(outputs[f"run_{gate}"], "true")
                            guard = self.run_backend_comparison_step(
                                root, "assertion_guard.py", event, base, outputs
                            )
                            self.assertNotEqual(guard.returncode, 0)

    def test_source_consuming_workflows_checkout_the_event_head_consistently(self):
        ref = "${{ github.event.pull_request.head.sha || github.sha }}"
        for workflow in ("frontend.yml", "backend.yml"):
            checkouts = [
                step
                for step in re.split(r"(?m)^      - ", self.source(workflow))[1:]
                if re.search(r"(?m)^\s*uses: actions/checkout@", step)
            ]
            with self.subTest(workflow=workflow):
                self.assertTrue(checkouts)
            for index, checkout in enumerate(checkouts, 1):
                with self.subTest(workflow=workflow, checkout=index):
                    self.assertEqual(re.findall(r"(?m)^          ref: (.+)$", checkout), [ref])

    def test_frontend_runs_check_build_and_sharded_tests_in_parallel(self):
        source = self.source("frontend.yml")

        self.assertEqual(
            self.jobs(source),
            ["changes", "check", "build", "isolated", "test", "verify", "measure"],
        )
        self.assertEqual(source.count("npm ci --prefer-offline --no-audit --no-fund"), 5)
        self.assertIn("npm run check", source)
        self.assertIn("npm run build", source)
        self.assertIn("npm test -- --project=http --workers=2 --test-list=", source)
        isolated = source.split("\n  isolated:\n", 1)[1].split("\n  test:\n", 1)[0]
        self.assertIn("run: npm test -- --project=isolated", isolated)
        # GitHub gives the account about 40 runners. This short job takes the runner of the
        # build, so that no browser shard waits for one.
        self.assertIn("\n    needs: [changes, build]\n", isolated)
        # One isolated test drives next dev in Chromium.
        self.assertIn("playwright install chromium", isolated)
        self.assertNotIn("download-artifact", isolated)
        # The matrix, the planner and the receipt must name the same number of shards: a
        # missing shard would leave out its test files without a failure.
        self.assertEqual(
            re.findall(r"- suite: (http \d+/\d+)\n +duration-shard: (\d+)\n", source),
            [(f"http {shard}/18", str(shard)) for shard in range(1, 19)],
        )
        self.assertNotIn("--shard=", source)
        self.assertIn("--shard ${{ matrix.duration-shard }} --shards 18 ", source)
        self.assertIn("--weights tests/http/.test-durations.json", source)
        self.assertIn("--project=http --list --reporter=json", source)
        self.assertIn("python3 ../scripts/playwright_shards.py plan", source)
        self.assertIn("--project=http --workers=2 --test-list=test-results/ci/selected.txt", source)
        # A test list that matches nothing is no error in Playwright, so each shard compares
        # its report with its list after the run.
        self.assertEqual(source.count("playwright_shards.py ran"), 1)
        shard = source.split("\n  test:\n", 1)[1].split("\n  verify:\n", 1)[0]
        afterwards = shard.split("--test-list=test-results/ci/selected.txt", 1)[1]
        self.assertIn("python3 ../scripts/playwright_shards.py ran", afterwards)
        self.assertIn("fail-fast: false", source)

    def test_frontend_browser_tests_use_the_built_static_export(self):
        source = self.source("frontend.yml")
        build = source.split("\n  build:\n", 1)[1].split("\n  isolated:\n", 1)[0]
        test = source.split("\n  test:\n", 1)[1].split("\n  verify:\n", 1)[0]

        self.assertIn("name: frontend-export", build)
        self.assertIn("            frontend/out/\n", build)
        self.assertIn("if-no-files-found: error", build)
        self.assertIn("uses: actions/download-artifact@", test)
        self.assertIn("pattern: frontend-export\n", test)
        # The asset budget test reads the client build manifests beside the export. One
        # artifact holds both, so they always come from the same build.
        self.assertEqual(build.count("uses: actions/upload-artifact@"), 1)
        self.assertIn("frontend/.next/server/app/**/page_client-reference-manifest.js", build)
        self.assertIn("frontend/.next/BUILD_ID", build)
        self.assertIn("path: frontend/\n", test)
        # The export server is the production StaticSite code from the backend.
        self.assertIn("run: uv sync --locked", test)
        self.assertIn('version: "0.12.x"', test)

    def test_frontend_shards_prepare_during_the_build_and_then_wait_for_it(self):
        source = self.source("frontend.yml")
        build = source.split("\n  build:\n", 1)[1].split("\n  isolated:\n", 1)[0]
        test = source.split("\n  test:\n", 1)[1].split("\n  verify:\n", 1)[0]

        # The build starts at once and reads the scope itself.
        self.assertNotIn("\n    needs:", build)
        # Both scope steps must read the same event and the full history.
        changes = source.split("\n  changes:\n", 1)[1].split("\n  check:\n", 1)[0]
        for job in (changes, build):
            self.assertIn("          fetch-depth: 0\n", job)
            self.assertIn(
                "BASE_SHA: ${{ github.event.pull_request.base.sha || github.event.before }}\n", job
            )
            self.assertIn(
                'run: python3 scripts/ci_scope.py --base "$BASE_SHA" '
                '--workflow frontend.yml --github-output "$GITHUB_OUTPUT"\n',
                job,
            )
        for step in re.split(r"(?m)^      - ", build.split("id: scope", 1)[1])[1:]:
            with self.subTest(step=step.split("\n", 1)[0]):
                self.assertIn("if: steps.scope.outputs.heavy_frontend == 'true'\n", step)
        self.assertIn("built: ${{ steps.export.outcome == 'success' }}", build)

        # A shard does all its preparation before the wait, and the wait comes before the tests.
        self.assertIn("\n    needs: changes\n", test)
        order = [
            test.index(marker)
            for marker in (
                "playwright install chromium",
                "scripts/playwright_shards.py plan",
                "- name: Start the wait for the build\n",
                "- &look-for-the-build\n",
                "- name: Stop when the build did not arrive\n",
                "- name: Run browser tests against the static export\n",
            )
        ]
        self.assertEqual(order, sorted(order))
        # The list is made before the export exists; the tests still run on the export.
        self.assertEqual(test.count("PLAYWRIGHT_HTTP_SERVER: dev"), 1)
        self.assertLess(test.index("PLAYWRIGHT_HTTP_SERVER: dev"), order[1])

        # The REST API limit is for the whole repository, so no shard asks it for the build.
        for forbidden in ("gh api", "gh run", "api.github.com", "github-token"):
            with self.subTest(forbidden=forbidden):
                self.assertNotIn(forbidden, test)
        # A build that never arrives ends the wait after 180 seconds, or after the last look.
        self.assertIn('echo "BUILD_DEADLINE=$(( $(date +%s) + 180 ))"', test)
        looks = test.count("*look-for-the-build\n")
        self.assertEqual(looks, test.count("*check-for-the-build\n"))
        self.assertGreaterEqual(looks, 80)
        # GitHub can list a new artifact and answer "not found" for it a moment later. That
        # look must not end the shard; the next look asks again until the deadline.
        look = test.split("- &look-for-the-build\n", 1)[1].split("\n      - ", 1)[0]
        self.assertIn("        continue-on-error: true\n", look)
        stop = test.split("- name: Stop when the build did not arrive\n", 1)[1]
        self.assertRegex(
            stop,
            r"\A        if: env\.BUILD_READY != 'true'\n        run: \|\n.+\n          exit 1\n",
        )

    def test_frontend_shard_check_reports_the_build_waits_or_stops(self):
        test = self.source("frontend.yml").split("\n  test:\n", 1)[1]
        check = test.split("- &check-for-the-build\n", 1)[1].split("\n      - *", 1)[0]
        self.assertIn("if: env.BUILD_READY != 'true'\n", check)
        script = textwrap.dedent(check.split("        run: |\n", 1)[1])

        for arrived, deadline, code, ready in (
            (True, 0, 0, "BUILD_READY=true\n"),
            (False, 9999999999, 0, ""),
            (False, 0, 1, ""),
        ):
            with self.subTest(arrived=arrived, deadline=deadline):
                with tempfile.TemporaryDirectory() as directory:
                    root = Path(directory)
                    (root / ".next").mkdir()
                    if arrived:
                        (root / ".next/BUILD_ID").write_text("id")
                    # A stand-in for the pause records that the step waited.
                    pause = 'sleep() { echo "$1" > paused; }\n'
                    environment = root / "environment"
                    environment.touch()
                    run = subprocess.run(
                        ["bash", "--noprofile", "--norc", "-e", "-c", pause + script],
                        cwd=root,
                        env={
                            "PATH": os.environ["PATH"],
                            "BUILD_DEADLINE": str(deadline),
                            "GITHUB_ENV": str(environment),
                        },
                        check=False,
                        capture_output=True,
                    )
                    self.assertEqual(run.returncode, code)
                    self.assertEqual(environment.read_text(), ready)
                    self.assertEqual((root / "paused").exists(), not arrived and code == 0)

    def test_frontend_verify_preserves_the_required_check(self):
        source = self.source("frontend.yml")
        verify = source.split("\n  verify:\n", 1)[1]

        # GitHub counts a skipped required check as passed, so this job must always run.
        self.assertIn(
            "    needs: [changes, check, build, isolated, test]\n    if: ${{ always() }}\n", verify
        )
        self.assertIn('test "$CHANGES" = "success"', verify)
        for binding in (
            "CHANGES: ${{ needs.changes.result }}",
            "RUN_FRONTEND: ${{ needs.changes.outputs.run_frontend }}",
            "HEAVY_FRONTEND: ${{ needs.changes.outputs.heavy_frontend }}",
            "CHECK: ${{ needs.check.result }}",
            "BUILD: ${{ needs.build.result }}",
            "BUILT: ${{ needs.build.outputs.built }}",
            "ISOLATED: ${{ needs.isolated.result }}",
            "TEST: ${{ needs.test.result }}",
        ):
            with self.subTest(binding=binding):
                self.assertIn(f"          {binding}\n", verify)
        # A change without frontend work starts none of these jobs.
        for job, scope in (("check", "run"), ("isolated", "heavy"), ("test", "heavy")):
            with self.subTest(job=job):
                head = source.split(f"\n  {job}:\n", 1)[1].split("\n    steps:\n", 1)[0]
                self.assertIn(f"    if: needs.changes.outputs.{scope}_frontend == 'true'\n", head)
        for result in ("CHECK", "BUILD", "ISOLATED", "TEST"):
            with self.subTest(result=result):
                self.assertIn(f'test "${result}" = "success"', verify)
        for result in ("CHECK", "ISOLATED", "TEST"):
            with self.subTest(result=result):
                self.assertIn(f'test "${result}" = "skipped"', verify)
        # The wall-clock measurement reports only (docs/plans/ci-stability.md D2).
        self.assertNotIn("MEASURE", verify.split("\n  measure:\n", 1)[0])

    def test_frontend_verify_fails_for_each_job_that_did_not_do_its_work(self):
        verify = self.source("frontend.yml").split("\n  verify:\n", 1)[1]
        verify = verify.split("\n  measure:\n", 1)[0]
        script = textwrap.dedent(verify.split("        run: |\n", 1)[1])
        jobs = ("CHECK", "BUILD", "ISOLATED", "TEST")
        full = {"CHANGES": "success", "RUN_FRONTEND": "true", "BUILT": "true", "REASON": "r"}
        full |= {"HEAVY_FRONTEND": "true", "TESTED": ""}
        full |= dict.fromkeys(jobs, "success")
        # The build job always runs; without a frontend change it builds nothing.
        none = full | dict.fromkeys(jobs, "skipped")
        none |= {"RUN_FRONTEND": "false", "BUILD": "success", "BUILT": "false"}
        none |= {"HEAVY_FRONTEND": "false"}
        # A push to `main` whose tree a green pull request run tested keeps the light check.
        tested = none | {"RUN_FRONTEND": "true", "CHECK": "success", "TESTED": "#7"}

        def passes(results: dict[str, str]) -> bool:
            run = subprocess.run(
                ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", "-c", script],
                env={"PATH": os.environ["PATH"], **results},
                check=False,
                capture_output=True,
            )
            return run.returncode == 0

        for case, results in (("full", full), ("none", none), ("tested", tested)):
            self.assertTrue(passes(results), case)
            # Heavy lanes stay off for this change only when a run is named that tested it.
            self.assertEqual(passes(results | {"TESTED": ""}), case != "tested")
            for output in ("RUN_FRONTEND", "HEAVY_FRONTEND"):
                with self.subTest(case=case, lost=output):
                    self.assertFalse(passes(results | {output: ""}))
            for job in ("CHANGES", *jobs):
                for result in {"success", "failure", "cancelled", "skipped"} - {results[job]}:
                    with self.subTest(case=case, job=job, result=result):
                        self.assertFalse(passes(results | {job: result}))
            # A build that skipped itself, or built when the other jobs did not run.
            other = "false" if results["BUILT"] == "true" else "true"
            for built in (other, ""):
                with self.subTest(case=case, built=built):
                    self.assertFalse(passes(results | {"BUILT": built}))

    def test_frontend_checks_retried_tests_against_the_flaky_ledger(self):
        # docs/plans/ci-stability.md D1: CI allows one retry, and a test that passes
        # only on it fails the job unless frontend/tests/flaky.json lists it.
        source = self.source("frontend.yml")
        isolated = source.split("\n  isolated:\n", 1)[1].split("\n  test:\n", 1)[0]
        http = source.split("\n  test:\n", 1)[1].split("\n  verify:\n", 1)[0]
        config = (ROOT / "frontend" / "playwright.config.ts").read_text(encoding="utf-8")

        self.assertIn("  retries: isCI ? 1 : 0,\n", config)
        measure = config.split('name: "measure"', 1)[1].split("dependencies:", 1)[0]
        self.assertIn("retries: 0,", measure)
        for job, report in (
            (isolated, "test-results/ci/isolated.json"),
            (http, "test-results/ci/http-${{ strategy.job-index }}.json"),
        ):
            with self.subTest(report=report):
                step = job.split("- name: Check retried tests against the flaky ledger\n", 1)[1]
                step = step.split("\n      - name:", 1)[0]
                self.assertIn("if: ${{ always() }}", step)
                self.assertNotIn("continue-on-error", step)
                command = (
                    f"python3 ../scripts/playwright_flaky.py {report} --ledger tests/flaky.json"
                )
                self.assertIn(f"run: {command}", step)

    def test_nightly_stress_repeats_recent_specs_with_zero_retries(self):
        # docs/plans/ci-stability.md S7: a race shows here before it reaches a PR.
        source = self.source("stress.yml")

        self.assertIn('cron: "41 18 * * *"', source)
        self.assertIn("workflow_dispatch:", source)
        self.assertNotIn("pull_request", source)
        self.assertIn("github.event.repository.default_branch", source)
        self.assertIn("python3 scripts/stress_selection.py", source)
        self.assertIn("--budget-minutes 75", source)
        self.assertIn(
            'npm test -- --project=http --repeat-each=20 --workers=4 --retries=0 "${specs[@]}"',
            source,
        )
        # docs/plans/ci-speed.md F5: the slowest run reached 40% in 30 minutes. The job
        # limit stays above the step limit, because a cancelled job skips the trace upload.
        self.assertIn(
            "name: Repeat the selected specs with zero retries\n        timeout-minutes: 110\n",
            source,
        )
        self.assertIn("\n    timeout-minutes: 120\n", source)
        self.assertIn("run: npm run build", source)
        # Not a required check: no verify job, and frontend-verify never needs it.
        self.assertEqual(self.jobs(source), ["stress"])
        self.assertNotIn("stress", self.source("frontend.yml"))

    def test_frontend_runs_wall_clock_measurements_alone(self):
        source = self.source("frontend.yml")
        measure = source.split("\n  measure:\n", 1)[1]
        config = (ROOT / "frontend" / "playwright.config.ts").read_text(encoding="utf-8")

        self.assertIn("needs: [changes, build]", measure)
        self.assertIn("name: frontend-export", measure)
        self.assertIn("run: npm test -- --project=measure --no-deps --reporter=line", measure)
        self.assertNotIn("--workers", measure)
        # The limit is report-only in CI: the step may fail, the summary always runs,
        # and `npm test` on a free machine keeps the limit blocking.
        run = measure.split("- name: Run the measurements alone against the static export\n", 1)[1]
        run = run.split("\n      - name:", 1)[0]
        self.assertIn("id: measurements", run)
        self.assertIn("continue-on-error: true", run)
        self.assertIn(
            'run: python3 ../scripts/measure_summary.py test-results/playwright "$OUTCOME"',
            measure,
        )
        self.assertIn("if: ${{ steps.measurements.outcome == 'failure' }}", measure)
        self.assertIn('name: "measure"', config)
        self.assertIn("workers: 1", config)
        self.assertIn("testIgnore: measuredSpecs", config)
        self.assertIn("testMatch: measuredSpecs", config)

    def test_frontend_installs_the_locked_playwright_chromium_browser(self):
        source = self.source("frontend.yml")

        self.assertIn("npm exec --no -- playwright install chromium", source)
        self.assertIn("path: ~/.cache/ms-playwright", source)

    def test_every_browser_install_stays_off_apt(self):
        # docs/plans/ci-speed.md F4: apt added only 9 font packages, and a slow mirror held
        # that download for up to 619 s. Each job installs Chromium alone.
        install = "run: npm exec --no -- playwright install chromium\n"

        self.assertEqual(self.source("frontend.yml").count(install), 4)
        self.assertEqual(self.source("stress.yml").count(install), 1)
        for workflow in sorted((ROOT / ".github/workflows").glob("*.yml")):
            with self.subTest(workflow=workflow.name):
                self.assertNotIn("--with-deps", workflow.read_text())

    def test_lane_limits_stay_hang_guards_with_each_step_below_its_job(self):
        source = self.source("frontend.yml")
        isolated = source.split("\n  isolated:\n", 1)[1].split("\n  test:\n", 1)[0]
        http = source.split("\n  test:\n", 1)[1].split("\n  verify:\n", 1)[0]
        measure = source.split("\n  measure:\n", 1)[1]
        backend = self.source("backend.yml")
        unit = backend.split("\n  unit:\n", 1)[1].split("\n  coverage:\n", 1)[0]
        coverage = backend.split("\n  coverage:\n", 1)[1].split("\n  reset-acceptance:\n", 1)[0]

        # docs/plans/ci-speed.md S4: a job limit is about twice the slowest measured job, on
        # the slow runner, with a floor of 5 minutes for setup on a cold cache. A step limit
        # stays below its job limit, because a cancelled job skips the evidence uploads. An
        # HTTP shard also has 3 minutes for its wait for the build.
        for job, limit, step in (
            (isolated, 5, "- name: Run isolated frontend tests\n        timeout-minutes: 3\n"),
            (
                http,
                16,
                "- name: Run browser tests against the static export\n        timeout-minutes: 9\n",
            ),
            (
                measure,
                5,
                "- name: Run the measurements alone against the static export\n"
                "        id: measurements\n"
                "        timeout-minutes: 3\n",
            ),
        ):
            with self.subTest(step=step.split("\n", 1)[0]):
                self.assertIn("playwright install chromium", job)
                self.assertIn(f"\n    timeout-minutes: {limit}\n", job)
                self.assertIn(step, job)
        self.assertIn("\n    timeout-minutes: 11\n", unit)
        self.assertIn("\n    timeout-minutes: 13\n", coverage)

    def test_frontend_uploads_the_export_reports_and_the_context_of_any_failed_attempt(self):
        source = self.source("frontend.yml")
        test = source.split("\n  test:\n", 1)[1].split("\n  verify:\n", 1)[0]
        upload = test.split("uses: actions/upload-artifact@", 1)
        config = (ROOT / "frontend" / "playwright.config.ts").read_text(encoding="utf-8")

        # The export with the client build manifests, two native reports and the
        # measurement failure context supplement the existing failure context.
        self.assertEqual(source.count("upload-artifact"), 5)
        self.assertEqual(test.count("upload-artifact"), 2)
        # docs/plans/ci-speed.md F3: a failed job, or a test that passed only on its
        # retry, keeps its context: a trace under retain-on-failure, or an error
        # context in a spec that sets trace off. Matching every file would upload
        # each clean shard, because .last-run.json is always in this folder.
        self.assertIn(
            "if: ${{ failure() || hashFiles("
            "'frontend/test-results/playwright/**/trace.zip', "
            "'frontend/test-results/playwright/**/error-context.md') != '' }}",
            upload[0].rsplit("- name:", 1)[1],
        )
        self.assertIn('outputDir: "test-results/playwright"', config)
        self.assertIn('trace: "retain-on-failure"', config)
        self.assertIn("path: frontend/test-results/playwright/", upload[1])

    def test_frontend_retains_native_reports_even_on_failure_and_requires_the_report(self):
        source = self.source("frontend.yml")
        isolated = source.split("\n  isolated:\n", 1)[1].split("\n  test:\n", 1)[0]
        http = source.split("\n  test:\n", 1)[1].split("\n  verify:\n", 1)[0]

        for job, suffix, artifact in (
            (isolated, "isolated", "frontend-playwright-isolated"),
            (
                http,
                "http-${{ strategy.job-index }}",
                "frontend-playwright-http-${{ strategy.job-index }}",
            ),
        ):
            with self.subTest(artifact=artifact):
                report = f"test-results/ci/{suffix}"
                identity, upload = job.split("- name: Keep the native Playwright report", 1)
                self.assertIn(f"PLAYWRIGHT_JSON_OUTPUT_NAME: {report}.json", job)
                self.assertIn("--reporter=line,json", job)
                # A metadata-only upload must not hide a missing native report.
                self.assertIn(f"test -s {report}.json", identity)
                self.assertIn('"$(git rev-parse HEAD)" "$(git rev-parse HEAD^{tree})"', identity)
                self.assertIn('"$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT" "$GITHUB_JOB"', identity)
                self.assertIn("if: ${{ always() }}", upload)
                self.assertIn(f"name: {artifact}", upload)
                self.assertIn(f"frontend/{report}.json", upload)
                self.assertIn(f"frontend/{report}.metadata.txt", upload)
                self.assertIn("retention-days: 14", upload)
                self.assertIn("if-no-files-found: error", upload)
        self.assertIn("duration-shard=%s/18", http)
        self.assertIn("frontend/test-results/ci/assignment.json", http)

    def test_frontend_has_no_production_container_or_runtime_contract(self):
        source = self.source("frontend.yml")

        for forbidden in (
            "run_frontend_container",
            "docker/build-push-action",
            "frontend.Dockerfile",
            "NEXT_PUBLIC_",
            "slateops-frontend",
        ):
            with self.subTest(forbidden=forbidden):
                self.assertNotIn(forbidden, source)

    def test_backend_parallel_gates_are_unchanged(self):
        source = self.source("backend.yml")

        for job in (
            "changes",
            "quality",
            "unit",
            "coverage",
            "reset-acceptance",
            "container",
            "verify",
        ):
            self.assertRegex(source, rf"(?m)^  {re.escape(job)}:\n")
        verify = source.split("\n  verify:\n", 1)[1]
        needs = re.findall(r"(?m)^      - ([a-z-]+)$", verify.split("    if:", 1)[0])
        self.assertEqual(
            needs,
            [
                "changes",
                "quality",
                "unit",
                "coverage",
                "reset-acceptance",
                "container",
            ],
        )
        self.assertIn("if: ${{ always() }}", source)
        self.assertIn("CHANGES: ${{ needs.changes.result }}", source)
        self.assertIn('test "$CHANGES" = "success"', source)
        for result in ("UNIT", "COVERAGE", "RESET"):
            with self.subTest(result=result):
                self.assertIn(f'test "${result}" = "success"', source)
        self.assertIn("run_server_image", source)
        self.assertIn("scope=slateops-server", source)
        self.assertIn("Build unified FastAPI server image", source)

    def test_backend_verify_fails_for_each_job_that_did_not_succeed(self):
        verify = self.source("backend.yml").split("\n  verify:\n", 1)[1]
        script = textwrap.dedent(verify.split("        run: |\n", 1)[1])
        heavy = {
            "QUALITY": "quality",
            "UNIT": "unit",
            "COVERAGE": "coverage",
            "RESET": "reset-acceptance",
        }
        for name, job in ({"CHANGES": "changes", "CONTAINER": "container"} | heavy).items():
            with self.subTest(binding=name):
                self.assertIn(f"          {name}: ${{{{ needs.{job}.result }}}}\n", verify)
        full = {"CHANGES": "success", "RUN_BACKEND": "true", "RUN_SERVER_IMAGE": "true"}
        full |= {"REASON": "r", "CONTAINER": "success"} | dict.fromkeys(heavy, "success")
        full |= {"HEAVY_BACKEND": "true", "TESTED": ""}
        none = full | {"RUN_BACKEND": "false", "RUN_SERVER_IMAGE": "false"}
        none |= {"CONTAINER": "skipped", "QUALITY": "skipped", "RESET": "skipped"}
        none |= {"HEAVY_BACKEND": "false"}
        # A push to `main` whose tree a green pull request run tested keeps the light jobs.
        tested = full | {"HEAVY_BACKEND": "false", "RESET": "skipped", "TESTED": "#7"}

        def passes(results: dict[str, str]) -> bool:
            run = subprocess.run(
                ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", "-c", script],
                env={"PATH": os.environ["PATH"], **results},
                check=False,
                capture_output=True,
            )
            return run.returncode == 0

        for case, results in (("full", full), ("none", none), ("tested", tested)):
            self.assertTrue(passes(results), case)
            for job in ("CHANGES", "CONTAINER", *heavy):
                for result in {"success", "failure", "cancelled", "skipped"} - {results[job]}:
                    with self.subTest(case=case, job=job, result=result):
                        self.assertFalse(passes(results | {job: result}))
            # Heavy lanes stay off for this change only when a run is named that tested it.
            self.assertEqual(passes(results | {"TESTED": ""}), case != "tested")
            # A scope output that got lost is not "the backend did not change".
            for output in ("RUN_BACKEND", "HEAVY_BACKEND", "RUN_SERVER_IMAGE"):
                with self.subTest(case=case, lost=output):
                    self.assertFalse(passes(results | {output: ""}))

    def test_backend_coverage_shards_combine_before_the_gate(self):
        source = self.source("backend.yml")
        coverage = source.split("\n  coverage:\n", 1)[1].split("\n  reset-acceptance:\n", 1)[0]
        gate = source.split("\n  verify:\n", 1)[1]

        self.assertIn("runner: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]", coverage)
        self.assertIn("fail-fast: false", coverage)
        self.assertIn("RUNNER: ${{ matrix.runner }}", coverage)
        self.assertIn("name: backend-coverage-shards-${{ matrix.runner }}", coverage)
        self.assertIn("backend/test-results/coverage-shards/*/coverage.data", coverage)
        unit = source.split("\n  unit:\n", 1)[1].split("\n  coverage:\n", 1)[0]
        # docs/plans/ci-speed.md S1: each part has its own evidence, and combine needs all.
        self.assertIn("part: [1, 2, 3, 4]", unit)
        self.assertIn("fail-fast: false", unit)
        self.assertIn(
            "tests/backend_coverage.py unit --workers 4 --part ${{ matrix.part }}/4", unit
        )
        self.assertIn("name: backend-coverage-unit-${{ matrix.part }}", unit)
        self.assertNotIn("fullstack_runner", unit)
        for job in (unit, coverage):
            self.assertIn("COVERAGE_BASE_REF: ${{ steps.scope.outputs.base }}", job)
        changes = source.split("\n  changes:\n", 1)[1].split("\n  quality:\n", 1)[0]
        self.assertIn("fetch-depth: 0", changes)
        self.assertIn("base: ${{ steps.scope.outputs.base }}", changes)
        self.assertIn("fetch-depth: 0", gate)
        self.assertIn("pattern: backend-coverage-*", gate)
        combine = next(
            step["run"]
            for step in yaml.safe_load(source)["jobs"]["verify"]["steps"]
            if step.get("name") == "Combine shards and apply the coverage gates"
        )
        self.assertEqual(
            combine,
            "uv run python tests/backend_coverage.py combine "
            '"$RUNNER_TEMP/coverage-shards" --shards 24 --unit-parts 4',
        )
        self.assertIn("backend/test-results/coverage/unit-durations.json", gate)
        self.assertIn("COVERAGE_BASE_REF: ${{ needs.changes.outputs.base }}", gate)

    def test_backend_lanes_read_the_scope_themselves_and_the_gate_reads_their_evidence(self):
        jobs = yaml.safe_load(self.source("backend.yml"))["jobs"]
        classify = next(step for step in jobs["changes"]["steps"] if step.get("id") == "scope")
        changed = "steps.scope.outputs.heavy_backend == 'true'"

        for name in ("unit", "coverage"):
            with self.subTest(job=name):
                job = jobs[name]
                self.assertNotIn("needs", job)
                self.assertNotIn("if", job)
                checkout, scope, *rest = job["steps"]
                self.assertEqual(checkout["with"]["fetch-depth"], 0)
                self.assertEqual(scope, classify)
                for step in rest:
                    self.assertIn(step["if"], (changed, f"always() && {changed}"))
        reset = jobs["reset-acceptance"]
        self.assertEqual(reset["needs"], ["changes", "quality"])
        self.assertEqual(reset["if"], "needs.changes.outputs.heavy_backend == 'true'")

        # A lane that skipped itself although the backend changed succeeds without evidence.
        # The gate asks its own scope result, so that the combine step runs and fails. When
        # the gate does not combine, the last step refuses the result that stopped it.
        verify = jobs["verify"]
        *gate, results = verify["steps"]
        combine = "env.COMBINE == 'true'"
        self.assertEqual(verify["if"], "${{ always() }}")
        self.assertEqual(
            verify["env"]["COMBINE"],
            "${{ needs.changes.outputs.heavy_backend == 'true' "
            "&& needs.unit.result == 'success' && needs.coverage.result == 'success' }}",
        )
        for step in gate:
            self.assertIn(step["if"], (combine, f"always() && {combine}"))
        self.assertEqual(results["if"], "always()")
        # No job or step of this workflow may hide its failure.
        self.assertNotIn("continue-on-error", self.source("backend.yml"))
        self.assertEqual(sum(" combine" in step.get("run", "") for step in gate), 1)

    def test_a_push_to_main_may_skip_only_the_heavy_lanes_of_a_tested_tree(self):
        token = "${{ github.event_name == 'push' && github.token || '' }}"
        for name, light in (
            ("backend.yml", {"quality": "run_backend", "container": "run_server_image"}),
            ("frontend.yml", {"check": "run_frontend"}),
        ):
            workflow = yaml.safe_load(self.source(name))
            jobs = workflow["jobs"]
            with self.subTest(workflow=name):
                self.assertEqual(workflow["permissions"], {"contents": "read", "actions": "read"})
                # Code of a pull request never gets the token.
                self.assertEqual(
                    self.source(name).count("github.token"), self.source(name).count(token)
                )
                scopes = [
                    step
                    for job in jobs.values()
                    for step in job["steps"]
                    if step.get("id") == "scope"
                ]
                self.assertGreaterEqual(len(scopes), 2)
                for step in scopes:
                    self.assertEqual(step["env"]["GH_TOKEN"], token)
                    self.assertIn(f"--workflow {name} ", step["run"])
                self.assertNotIn("if", jobs["changes"])
                # A crossed name would let one answer stand for another.
                for output, value in jobs["changes"]["outputs"].items():
                    self.assertEqual(value, f"${{{{ steps.scope.outputs.{output} }}}}")
                side = name.removesuffix(".yml")
                bindings = jobs["verify"]["steps"][-1]["env"]
                for binding, output in {
                    f"RUN_{side.upper()}": f"run_{side}",
                    f"HEAVY_{side.upper()}": f"heavy_{side}",
                    "TESTED": "tested",
                }.items():
                    self.assertIn(output, jobs["changes"]["outputs"])
                    self.assertEqual(
                        bindings[binding], f"${{{{ needs.changes.outputs.{output} }}}}"
                    )
                for job, scope in light.items():
                    self.assertEqual(jobs[job]["if"], f"needs.changes.outputs.{scope} == 'true'")
        # A step that skips itself in a green job would count as tested.
        backend = yaml.safe_load(self.source("backend.yml"))["jobs"]
        for job in ("quality", "reset-acceptance", "container"):
            for step in backend[job]["steps"]:
                with self.subTest(job=job, step=step):
                    evidence = "upload-artifact" in step.get("uses", "")
                    self.assertEqual(step.get("if"), "always()" if evidence else None)
        # Only the measurement, which no gate needs, may hide a failure. A failed look for the
        # build hides nothing: the shard stops when no look finds the build.
        frontend = yaml.safe_load(self.source("frontend.yml"))["jobs"]
        self.assertFalse([job for job in frontend.values() if "continue-on-error" in job])
        self.assertEqual(
            {
                (job, step.get("name"))
                for job, body in frontend.items()
                for step in body["steps"]
                if "continue-on-error" in step
            },
            {
                ("measure", "Run the measurements alone against the static export"),
                ("test", "Look for the build"),
            },
        )
        # Pull requests reuse the browser that `main` caches, and the lanes that fill that
        # cache do not run for a tested tree.
        check = jobs["check"]["steps"]
        keep = "github.event_name == 'push' && needs.changes.outputs.heavy_frontend == 'false'"
        kept = [step for step in check if step.get("if") == keep]
        restore = next(
            step for step in jobs["isolated"]["steps"] if "ms-playwright" in str(step.get("with"))
        )
        self.assertEqual([step.get("with") for step in kept], [restore["with"], None])
        self.assertEqual(kept[1]["run"], "npm exec --no -- playwright install chromium")

    def test_backend_runners_start_every_shard_that_the_gate_expects_once(self):
        source = self.source("backend.yml")
        coverage = source.split("\n  coverage:\n", 1)[1].split("\n  reset-acceptance:\n", 1)[0]
        runners = re.search(r"\n        runner: \[([\d, ]+)\]\n", coverage)[1].split(", ")
        step = coverage.split("- name: Run two test shards", 1)[1].split("\n      - name:", 1)[0]
        command = textwrap.dedent(step.split("run: >-\n", 1)[1]).replace("\n", " ")
        command = command.replace("uv run python -m tests.parallel_coverage", "printf '%s '")

        groups: list[int] = []
        for runner in runners:
            printed = subprocess.run(
                ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", "-c", command],
                env={"PATH": os.environ["PATH"], "RUNNER": runner},
                check=True,
                capture_output=True,
                text=True,
            ).stdout.split()
            self.assertEqual([*printed[:3], len(printed)], ["--shards", "24", "--groups", 5])
            groups += [int(group) for group in printed[3:]]

        self.assertEqual(groups, list(range(1, 25)))
        self.assertIn("--shards 24 ", source.split("backend_coverage.py combine", 1)[1])

    def test_backend_shards_pull_every_pinned_image_before_python_installs(self):
        coverage = self.source("backend.yml").split("\n  coverage:\n", 1)[1]
        before, step = coverage.split("- name: Pull the test images in the background\n", 1)
        self.assertNotIn("setup-python", before)
        script = textwrap.dedent(step.split("run: |\n", 1)[1].split("\n      - ", 1)[0])
        compose = (ROOT / "infra/supabase/compose.yaml").read_text(encoding="utf-8")
        caddy = (ROOT / "backend/tests/caddy_runtime.py").read_text(encoding="utf-8")
        expected = set(re.findall(r"^    image: (\S+)$", compose, re.MULTILINE))
        expected.add(re.search(r'^CADDY_IMAGE = "(\S+)"$', caddy, re.MULTILINE)[1])

        with tempfile.TemporaryDirectory() as folder:
            log = Path(folder, "pulls")
            docker = Path(folder, "docker")
            docker.write_text(f'#!/bin/sh\necho "$*" >> "{log}"\nexit 1\n')
            docker.chmod(0o755)
            limit = Path(folder, "timeout")
            limit.write_text('#!/bin/sh\nshift\nexec "$@"\n')
            limit.chmod(0o755)
            run = subprocess.run(
                ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", "-c", f"{script}\nwait"],
                cwd=ROOT / "backend",
                env={**os.environ, "PATH": f"{folder}:{os.environ['PATH']}"},
                capture_output=True,
                text=True,
                timeout=30,
            )
            pulls = log.read_text(encoding="utf-8").splitlines()

        # A failed pull does not fail the step: the runner pulls again and reports it.
        self.assertEqual((run.returncode, run.stderr), (0, ""))
        self.assertGreater(len(expected), 8)
        self.assertEqual(sorted(pulls), sorted(f"pull --quiet {image}" for image in expected))

        # Without this wait, 13 of 20 shards ran into the 30 s limit of `docker create`.
        caddy_step = step.split("- name: Provision pinned native Caddy\n", 1)[1]
        wait = "timeout 220 bash -c 'while pgrep -x docker >/dev/null; do sleep 1; done'\n"
        self.assertIn(wait, caddy_step.split("docker create", 1)[0])
        # A slow disk needed more than 30 s even after the pulls had ended (#382).
        self.assertIn("timeout 120 docker create", caddy_step)
        # A stalled pull ends before the wait does, so the runner can pull that image again.
        self.assertIn("nohup timeout 200 docker pull", script)

    def test_backend_requires_a_separate_destructive_reset_acceptance_run(self):
        source = self.source("backend.yml")
        command = "uv run python -m tests.fullstack_runner --reset-acceptance-only"
        reset = source.split("\n  reset-acceptance:\n", 1)[1].split("\n  container:\n", 1)[0]
        self.assertIn(command, reset)
        self.assertNotIn("--backend-coverage", reset)

    def test_backend_quality_covers_packaging_backup_contracts(self):
        source = self.source("backend.yml")

        self.assertIn("../packaging/backup", source)
        self.assertIn("../packaging/engine", source)
        self.assertIn("../packaging/backup/backup_installation.py", source)
        self.assertIn("../packaging/backup/restore_installation.py", source)
        self.assertIn("uv run pytest ../packaging/backup/tests\n", source)
        self.assertIn("--no-cov --basetemp .backup-contracts", source)
        self.assertIn("../tests/tooling", source)
        self.assertIn("../scripts/environment.py", source)
        self.assertIn("../scripts/dev.py", source)
        self.assertIn("../scripts/run_tests.py", source)

    def test_backend_quality_runs_the_install_engine_tests(self):
        # TASK-0085 AC-C1: the engine tests run in the quality job, without coverage.
        backend = self.source("backend.yml")
        quality = backend.split("\n  quality:\n", 1)[1].split("\n  unit:\n", 1)[0]

        self.assertIn("uv run pytest ../packaging/engine/tests\n", quality)
        self.assertIn("--no-cov --basetemp .engine-tests", quality)

    def test_the_caddy_image_is_built_as_the_release_builds_it_and_then_started(self):
        # docs/plans/installer-optimization.md, S5: only a release built caddy.Dockerfile, so a
        # defect showed there first.
        options = "oci-mediatypes=true,compression=zstd,compression-level=19,force-compression=true"
        job = (
            self.source("backend.yml").split("\n  container:\n", 1)[1].split("\n  verify:\n", 1)[0]
        )
        build, check = job.split("- name: Build the Caddy image", 1)[1].split("- name: ", 1)
        self.assertIn("file: infra/docker/caddy.Dockerfile", build)
        self.assertIn("push: false", build)
        self.assertIn(options, build)
        self.assertIn(options, self.source("release.yml"))
        self.assertIn("skopeo copy --preserve-digests", check)
        self.assertIn("size-cap --kind caddy", check)
        # A file capability on the program stops this start, as it does in the real stack.
        self.assertIn("(docker run --rm --cap-drop ALL --security-opt no-new-privileges)", check)

    def test_unified_server_image_uses_injected_process_configuration(self):
        source = (ROOT / "infra/docker/backend.Dockerfile").read_text()
        runtime_stage = source.rsplit("FROM python:3.14-slim", 1)[1]

        self.assertIn("SLATEOPS_ENV_SOURCE=process", runtime_stage)
        self.assertNotIn("COPY .env", runtime_stage)


if __name__ == "__main__":
    unittest.main()
