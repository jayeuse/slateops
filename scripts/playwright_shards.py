"""Generate HTTP shards from trusted native collection and CI weights.

Current collection owns membership; duration history supplies weights only. A shard gets
whole files. Only a file that weighs more than the fair share of one shard is divided by
test, because no assignment of whole files can balance it. The `ran` command proves after
the run that a shard ran exactly its tests: a test list that matches nothing is no error
in Playwright.
Refresh the seed with the `weights` command from the HTTP reports of complete, green CI
runs (the `frontend-playwright-http-*` artifacts, one folder for each run). Several runs
give each file its median, so one slow runner cannot skew a weight. Predicted weight balance is
not measured wall time. Run each generated native --test-list without
also passing --shard or positional file filters.
"""

from __future__ import annotations

import argparse
import json
import math
import re
from collections import Counter
from pathlib import Path
from statistics import median
from typing import Any


def file_durations(run_id: str, metadata: list[Path], shards: int) -> dict[str, Any]:
    """Sum each file's test durations (every attempt) across one run's shard reports."""

    if len(metadata) != shards:
        raise SystemExit(f"run {run_id}: expected {shards} shard reports, found {len(metadata)}")
    identities = set()
    files: dict[str, float] = {}
    for path in metadata:
        fields = metadata_fields(path)
        identities.add((fields["revision"], fields["tree"]))
        report = json.loads(path.with_name(path.name.replace(".metadata.txt", ".json")).read_text())
        if report["stats"]["unexpected"]:
            raise SystemExit(f"{path.name}: the run has failed tests; use a green run")

        def walk(suite: dict[str, Any]) -> None:
            for spec in suite.get("specs", []):
                for test in spec.get("tests", []):
                    files[spec["file"]] = files.get(spec["file"], 0) + sum(
                        result["duration"] for result in test.get("results", [])
                    )
            for child in suite.get("suites", []):
                walk(child)

        for suite in report["suites"]:
            walk(suite)
    if len(identities) != 1:
        raise SystemExit(f"run {run_id}: shard reports come from different revisions")
    revision, tree = identities.pop()
    return {"revision": revision, "tree": tree, "files": files}


def metadata_fields(path: Path) -> dict[str, str]:
    return dict(
        line.split("=", 1) for line in path.read_text(encoding="utf-8").splitlines() if "=" in line
    )


def weights_from_reports(reports: Path, shards: int) -> dict[str, object]:
    """Take each file's median over the runs in the folder; the newest run owns the file list."""

    by_run: dict[str, list[Path]] = {}
    for path in sorted(reports.rglob("http-*.metadata.txt")):
        by_run.setdefault(metadata_fields(path)["run_id"], []).append(path)
    if not by_run:
        raise SystemExit("no shard reports found")
    runs = {
        run_id: file_durations(run_id, by_run[run_id], shards) for run_id in sorted(by_run, key=int)
    }
    newest_id, newest = list(runs.items())[-1]
    provenance: dict[str, str] = {
        "run_id": newest_id,
        "revision": newest["revision"],
        "tree": newest["tree"],
        "units": "ms",
    }
    if len(runs) > 1:
        # One string, so the written file already has the Prettier format.
        provenance["median_of_runs"] = ", ".join(runs)
    return {
        "provenance": provenance,
        "files": {
            file: round(median(run["files"][file] for run in runs.values() if file in run["files"]))
            for file in sorted(newest["files"])
        },
    }


Test = tuple[str, tuple[str, ...]]
SERIES = re.compile(r"describe\s*\.\s*(?:serial|configure)\b")


def native_tests(report: dict[str, Any]) -> set[Test]:
    """Name every test of a native collection or report by its file and title path."""

    found: set[Test] = set()

    def walk(suite: dict[str, Any], titles: tuple[str, ...]) -> None:
        for spec in suite.get("specs", []):
            found.add((spec["file"], (*titles, spec["title"])))
        for child in suite.get("suites", []):
            walk(child, (*titles, child["title"]))

    for suite in report["suites"]:
        walk(suite, ())
    return found


def line(file: str, titles: tuple[str, ...] = ()) -> str:
    return " › ".join(["[http]", file, *titles])


def selected_tests(lines: list[str], tests: set[Test]) -> Counter[Test]:
    """Match as Playwright does: a line names a file, or the start of a title path in it."""

    wanted = set(lines)
    return Counter(
        (file, titles)
        for file, titles in tests
        for length in range(len(titles) + 1)
        if line(file, titles[:length]) in wanted
    )


def can_divide(titles: list[tuple[str, ...]], source: Path) -> bool:
    """Tell if a test list can name each test alone, and each test can run without the others."""

    paths = set(titles)
    for path in titles:
        if any(not title or title != " ".join(title.split()) or "›" in title for title in path):
            return False
        # A line for a test also selects a group with the same title.
        if any(path[:length] in paths for length in range(1, len(path))):
            return False
    return not SERIES.search(source.read_text(encoding="utf-8"))


def pieces(
    tests: set[Test], weights: dict[str, float], shards: int, root: Path
) -> list[tuple[str, float, list[str]]]:
    """Give each file, or each part of a file above the fair share, a name, weight and lines."""

    fair_share = sum(weights.values()) / shards
    found: list[tuple[str, float, list[str]]] = []
    for file, weight in weights.items():
        titles = sorted(path for owner, path in tests if owner == file)
        # Parts of half a fair share leave room to fill the shards evenly.
        parts = min(math.ceil(2 * weight / fair_share), len(titles)) if weight > fair_share else 1
        if parts == 1 or not can_divide(titles, root / file):
            found.append((file, weight, [line(file)]))
            continue
        for part in range(parts):
            own = titles[part::parts]
            lines = [line(file, path) for path in own]
            name = f"{file} (part {part + 1} of {parts})"
            found.append((name, weight * len(own) / len(titles), lines))
    return found


def ran(collection: Path, test_list: Path, report: Path) -> None:
    """Fail unless the report holds exactly the tests that the list selects."""

    tests = native_tests(json.loads(collection.read_text(encoding="utf-8")))
    lines = test_list.read_text(encoding="utf-8").splitlines()
    planned = set(selected_tests(lines, tests))
    reported = native_tests(json.loads(report.read_text(encoding="utf-8")))
    if planned != reported:
        missing = [f"missing: {line(*test)}" for test in sorted(planned - reported)]
        extra = [f"not planned: {line(*test)}" for test in sorted(reported - planned)]
        raise SystemExit("\n".join(["the shard did not run its own tests", *missing, *extra]))
    print(f"The shard ran its {len(planned)} tests.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    refresh = commands.add_parser("weights")
    refresh.add_argument("--reports", type=Path, required=True)
    refresh.add_argument("--shards", type=int, required=True)
    refresh.add_argument("--output", type=Path, required=True)
    plan = commands.add_parser("plan")
    plan.add_argument("--collection", type=Path, required=True)
    plan.add_argument("--weights", type=Path, required=True)
    plan.add_argument("--shard", type=int, required=True)
    plan.add_argument("--shards", type=int, required=True)
    plan.add_argument("--test-list", type=Path, required=True)
    plan.add_argument("--receipt", type=Path, required=True)
    check = commands.add_parser("ran")
    check.add_argument("--collection", type=Path, required=True)
    check.add_argument("--test-list", type=Path, required=True)
    check.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    if args.command == "ran":
        ran(args.collection, args.test_list, args.report)
        return
    if args.command == "weights":
        seed = weights_from_reports(args.reports, args.shards)
        args.output.write_text(json.dumps(seed, indent=2) + "\n", encoding="utf-8")
        return
    if not 1 <= args.shard <= args.shards:
        parser.error("shard must be in the range 1..shards")

    collection = json.loads(args.collection.read_text(encoding="utf-8"))
    seed = json.loads(args.weights.read_text(encoding="utf-8"))
    tests = native_tests(collection)
    files = sorted({file for file, _ in tests})
    weights = seed["files"]
    default = median(weights.values()) if weights else 1
    current_weights = {file: weights.get(file, default) for file in files}
    assignments: list[dict[str, Any]] = [
        {"shard": index + 1, "files": [], "weight_ms": 0} for index in range(args.shards)
    ]
    lists: list[list[str]] = [[] for _ in assignments]
    root = Path(collection["config"]["rootDir"])
    for name, weight, lines in sorted(
        pieces(tests, current_weights, args.shards, root), key=lambda piece: (-piece[1], piece[0])
    ):
        chosen = min(assignments, key=lambda bin_: (bin_["weight_ms"], bin_["shard"]))
        chosen["files"].append(name)
        chosen["weight_ms"] += weight
        lists[chosen["shard"] - 1] += lines
    for bin_ in assignments:
        bin_["weight_ms"] = round(bin_["weight_ms"])

    owners = selected_tests([entry for own in lists for entry in own], tests)
    if set(owners) != tests or set(owners.values()) != {1}:
        parser.error("assignment differs from current native collection")
    selected = assignments[args.shard - 1]
    receipt = {
        "duration_shard": f"{args.shard}/{args.shards}",
        "provenance": seed["provenance"],
        "fallback_weight_ms": default,
        "assignments": assignments,
    }
    args.test_list.write_text(
        "".join(f"{entry}\n" for entry in sorted(lists[args.shard - 1])), encoding="utf-8"
    )
    args.receipt.write_text(json.dumps(receipt, separators=(",", ":")) + "\n", encoding="utf-8")
    print(
        json.dumps(
            {
                "duration_shard": receipt["duration_shard"],
                "files": len(selected["files"]),
                "predicted_weight_ms": selected["weight_ms"],
            }
        )
    )


if __name__ == "__main__":
    main()
