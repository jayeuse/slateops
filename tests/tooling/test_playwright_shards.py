"""Focused CLI contracts for duration-weighted CI assignment."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ARTIFACTS = ROOT / ".agent-runtime/tier25-opencode/item12/balancing"


class PlaywrightShardTests(unittest.TestCase):
    def setUp(self):
        ARTIFACTS.mkdir(parents=True, exist_ok=True)
        temporary = tempfile.TemporaryDirectory(dir=ARTIFACTS)
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.files = [f"http/{name}.spec.ts" for name in "abcdefgh"]
        self.weights = {file: 100 for file in self.files[:-1]}
        self.weights.update({self.files[0]: 900, self.files[1]: 800, "http/deleted.spec.ts": 1000})

    def suite(self, file, titles=("test",), grouped=()):
        def specs(names):
            return [
                {"file": file, "title": name, "tests": [{"projectName": "http"}]} for name in names
            ]

        group = {"title": "group", "file": file, "specs": specs(grouped)}
        return {
            "title": file,
            "file": file,
            "specs": specs(titles),
            "suites": [group] if grouped else [],
        }

    def plan(self, shard=1, files=None, suites=None):
        if suites is None:
            suites = [self.suite(file) for file in (self.files if files is None else files)]
        collection = {
            "config": {"rootDir": str(self.root / "tests")},
            "errors": [],
            "suites": suites,
        }
        (self.root / "collection.json").write_text(json.dumps(collection))
        (self.root / "weights.json").write_text(
            json.dumps(
                {
                    "provenance": {
                        "run_id": "test",
                        "revision": "test",
                        "tree": "test",
                        "units": "ms",
                    },
                    "files": self.weights,
                }
            )
        )
        result = subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts/playwright_shards.py"),
                "plan",
                "--collection",
                str(self.root / "collection.json"),
                "--weights",
                str(self.root / "weights.json"),
                "--shard",
                str(shard),
                "--shards",
                "6",
                "--test-list",
                str(self.root / "selected.txt"),
                "--receipt",
                str(self.root / "receipt.json"),
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return (self.root / "selected.txt").read_text(), json.loads(
            (self.root / "receipt.json").read_text()
        )

    def test_six_native_lists_cover_current_files_once_without_deleted_history(self):
        selections = [self.plan(shard)[0].splitlines() for shard in range(1, 7)]
        union = [line for selection in selections for line in selection]
        self.assertEqual(sorted(union), [f"[http] › {file}" for file in self.files])
        self.assertEqual(len(union), len(set(union)))
        self.assertTrue(all(selections))
        _, receipt = self.plan()
        owners = {file: bin_["shard"] for bin_ in receipt["assignments"] for file in bin_["files"]}
        self.assertNotEqual(owners[self.files[0]], owners[self.files[1]])

    def test_assignment_is_deterministic_when_native_collection_order_changes(self):
        selection, receipt = self.plan(6)
        reordered_selection, reordered_receipt = self.plan(6, list(reversed(self.files)))
        self.assertEqual(reordered_selection, selection)
        self.assertEqual(reordered_receipt["assignments"], receipt["assignments"])

    def test_unmeasured_file_receives_positive_median_weight(self):
        _, receipt = self.plan()
        self.assertEqual(receipt["fallback_weight_ms"], 100)
        self.assertEqual(sum(bin_["weight_ms"] for bin_ in receipt["assignments"]), 2300)
        self.assertIn(
            self.files[-1], [file for bin_ in receipt["assignments"] for file in bin_["files"]]
        )

    def test_empty_history_assigns_current_files_once_with_uniform_positive_weight(self):
        self.weights = {}
        collection = list(reversed(self.files)) + [self.files[0]]
        plans = [self.plan(shard, collection) for shard in range(1, 7)]
        union = [line for selection, _ in plans for line in selection.splitlines()]
        self.assertEqual(
            sorted(union),
            [
                "[http] › http/a.spec.ts",
                "[http] › http/b.spec.ts",
                "[http] › http/c.spec.ts",
                "[http] › http/d.spec.ts",
                "[http] › http/e.spec.ts",
                "[http] › http/f.spec.ts",
                "[http] › http/g.spec.ts",
                "[http] › http/h.spec.ts",
            ],
        )
        self.assertEqual(len(union), len(set(union)))
        _, receipt = plans[0]
        fallback = receipt["fallback_weight_ms"]
        self.assertGreater(fallback, 0)
        self.assertEqual(
            [bin_["files"] for bin_ in receipt["assignments"]],
            [
                ["http/a.spec.ts", "http/g.spec.ts"],
                ["http/b.spec.ts", "http/h.spec.ts"],
                ["http/c.spec.ts"],
                ["http/d.spec.ts"],
                ["http/e.spec.ts"],
                ["http/f.spec.ts"],
            ],
        )
        self.assertEqual(
            [bin_["weight_ms"] for bin_ in receipt["assignments"]],
            [2 * fallback, 2 * fallback, fallback, fallback, fallback, fallback],
        )
        reordered_selection, reordered_receipt = self.plan()
        self.assertEqual(reordered_selection, plans[0][0])
        self.assertEqual(reordered_receipt["assignments"], receipt["assignments"])

    def heavy_suites(self, titles=("one", "two", "three", "four"), grouped=("one", "five")):
        """File a weighs more than a sixth of the total, so one shard cannot hold it well."""

        spec = self.root / "tests" / self.files[0]
        spec.parent.mkdir(parents=True, exist_ok=True)
        spec.write_text("test('one', () => {});\n")
        return [self.suite(self.files[0], titles, grouped)] + [
            self.suite(file) for file in self.files[1:]
        ]

    def test_a_file_above_the_fair_share_of_one_shard_is_divided_by_test(self):
        # Total 2300 for six shards: the fair share is 383, and a (900) goes in five parts.
        suites = self.heavy_suites()
        plans = [self.plan(shard, suites=suites) for shard in range(1, 7)]
        lists = [selection.splitlines() for selection, _ in plans]
        union = [line for selection in lists for line in selection]
        heavy = f"[http] › {self.files[0]}"
        # File b (800) has one test only, so it stays whole.
        self.assertEqual(
            sorted(union),
            sorted(
                [f"[http] › {file}" for file in self.files[1:]]
                + [f"{heavy} › {title}" for title in ("one", "two", "three", "four")]
                + [f"{heavy} › group › {title}" for title in ("one", "five")]
            ),
        )
        self.assertGreater(sum(any(heavy in line for line in lines) for lines in lists), 1)
        self.assertEqual(sum(bin_["weight_ms"] for bin_ in plans[0][1]["assignments"]), 2300)
        self.assertEqual(
            [plan[1]["assignments"] for plan in plans], [plans[0][1]["assignments"]] * 6
        )

    def test_a_divided_file_gets_the_same_parts_when_the_collection_order_changes(self):
        suites = self.heavy_suites()
        expected = self.plan(1, suites=suites)
        reordered = self.heavy_suites(("four", "three", "two", "one"), ("five", "one"))
        self.assertEqual(self.plan(1, suites=list(reversed(reordered))), expected)

    def test_a_file_that_a_test_list_cannot_divide_safely_stays_whole(self):
        for case, titles, source in (
            ("separator in a title", ("a › b", "two", "three"), ""),
            ("space at the end of a title", ("one ", "two", "three"), ""),
            ("line break in a title", ("one\ntwo", "three"), ""),
            ("a test without a title", ("", "two", "three"), ""),
            ("a title that is also a group", ("group", "two", "three"), ""),
            (
                "tests that run in series",
                ("one", "two"),
                'test.describe.configure({ mode: "serial" });',
            ),
            ("the older form of series", ("one", "two"), "test.describe.serial('x', () => {});"),
        ):
            with self.subTest(case=case):
                suites = self.heavy_suites(titles)
                (self.root / "tests" / self.files[0]).write_text(source)
                union = [
                    line
                    for shard in range(1, 7)
                    for line in self.plan(shard, suites=suites)[0].splitlines()
                ]
                self.assertEqual(sorted(union), [f"[http] › {file}" for file in self.files])

    def ran(self, suites):
        (self.root / "report.json").write_text(json.dumps({"suites": suites}))
        return subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts/playwright_shards.py"),
                "ran",
                "--collection",
                str(self.root / "collection.json"),
                "--test-list",
                str(self.root / "selected.txt"),
                "--report",
                str(self.root / "report.json"),
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

    def test_a_shard_fails_when_its_report_does_not_hold_exactly_its_tests(self):
        suites = self.heavy_suites()
        shard = next(
            shard
            for shard in range(1, 7)
            if f"{self.files[0]} › one\n" in self.plan(shard, suites=suites)[0]
        )
        selection, _ = self.plan(shard, suites=suites)
        prefix = f"[http] › {self.files[0]} › "
        titles = [line.removeprefix(prefix) for line in selection.splitlines() if prefix in line]
        plain = [title for title in titles if not title.startswith("group › ")]
        grouped = [title.removeprefix("group › ") for title in titles if title not in plain]
        whole = [self.suite(file) for file in self.files[1:] if f"[http] › {file}\n" in selection]

        exact = self.ran([self.suite(self.files[0], plain, grouped), *whole])
        self.assertEqual(exact.returncode, 0, exact.stderr)
        missing = self.ran([self.suite(self.files[0], plain[1:], grouped), *whole])
        self.assertNotEqual(missing.returncode, 0)
        self.assertIn(plain[0], missing.stderr)
        extra = self.ran([self.suite(self.files[0], [*plain, "stranger"], grouped), *whole])
        self.assertNotEqual(extra.returncode, 0)
        self.assertIn("stranger", extra.stderr)

    def write_shard_report(self, index, specs, revision="r1", unexpected=0, run="42"):
        folder = self.root / f"reports/{run}/frontend-playwright-http-{index}"
        folder.mkdir(parents=True)
        report = {
            "stats": {"unexpected": unexpected},
            "suites": [
                {
                    "file": file,
                    "specs": [
                        {
                            "file": file,
                            "tests": [{"results": [{"duration": ms} for ms in durations]}],
                        }
                    ],
                    "suites": [],
                }
                for file, durations in specs.items()
            ],
        }
        (folder / f"http-{index}.json").write_text(json.dumps(report))
        (folder / f"http-{index}.metadata.txt").write_text(
            f"revision={revision}\ntree=t1\nrun_id={run}\nrun_attempt=1\n"
        )

    def refresh(self, shards=2):
        return subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts/playwright_shards.py"),
                "weights",
                "--reports",
                str(self.root / "reports"),
                "--shards",
                str(shards),
                "--output",
                str(self.root / "weights.json"),
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

    def test_weights_sum_every_attempt_per_file_from_one_green_run(self):
        self.write_shard_report(0, {"http/a.spec.ts": [100.4, 50.2]})
        self.write_shard_report(1, {"http/b.spec.ts": [300.0]})

        result = self.refresh()

        self.assertEqual(result.returncode, 0, result.stderr)
        seed = json.loads((self.root / "weights.json").read_text())
        self.assertEqual(
            seed["provenance"], {"run_id": "42", "revision": "r1", "tree": "t1", "units": "ms"}
        )
        self.assertEqual(seed["files"], {"http/a.spec.ts": 151, "http/b.spec.ts": 300})

    def test_weights_refuse_a_red_run_mixed_revisions_or_a_missing_shard(self):
        for case, setup in (
            ("red", lambda: self.write_shard_report(1, {"http/b.spec.ts": [1]}, unexpected=1)),
            ("mixed", lambda: self.write_shard_report(1, {"http/b.spec.ts": [1]}, revision="r2")),
            ("missing", lambda: None),
        ):
            with self.subTest(case=case):
                shutil.rmtree(self.root / "reports", ignore_errors=True)
                self.write_shard_report(0, {"http/a.spec.ts": [1]})
                setup()
                self.assertNotEqual(self.refresh().returncode, 0)

    def test_weights_take_the_median_of_each_file_over_several_runs(self):
        for run, (a, b) in {"9": (100, 10), "10": (900, 30), "11": (200, 20)}.items():
            self.write_shard_report(0, {"http/a.spec.ts": [a]}, revision=f"r{run}", run=run)
            self.write_shard_report(1, {"http/b.spec.ts": [b]}, revision=f"r{run}", run=run)
        # The newest run owns the file list: a deleted spec goes, a new spec stays.
        self.write_shard_report(2, {"http/deleted.spec.ts": [50]}, revision="r9", run="9")
        self.write_shard_report(2, {"http/deleted.spec.ts": [50]}, revision="r10", run="10")
        self.write_shard_report(2, {"http/new.spec.ts": [70]}, revision="r11", run="11")

        result = self.refresh(shards=3)

        self.assertEqual(result.returncode, 0, result.stderr)
        seed = json.loads((self.root / "weights.json").read_text())
        self.assertEqual(
            seed["files"],
            {"http/a.spec.ts": 200, "http/b.spec.ts": 20, "http/new.spec.ts": 70},
        )
        self.assertEqual(
            seed["provenance"],
            {
                "run_id": "11",
                "revision": "r11",
                "tree": "t1",
                "units": "ms",
                "median_of_runs": "9, 10, 11",
            },
        )

    def test_weights_refuse_several_runs_when_one_misses_a_shard(self):
        self.write_shard_report(0, {"http/a.spec.ts": [1]}, run="9")
        self.write_shard_report(1, {"http/b.spec.ts": [1]}, run="9")
        self.write_shard_report(0, {"http/a.spec.ts": [1]}, run="10")

        result = self.refresh()

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("run 10: expected 2 shard reports, found 1", result.stderr)


if __name__ == "__main__":
    unittest.main()
