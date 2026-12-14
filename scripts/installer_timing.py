#!/usr/bin/env python3
"""Per-phase installer timing table (A-SPEED-2). Standard library only.

Reads one engine ``report.json`` (``step_timings`` and ``phases`` recorded by
``packaging/engine/report.py``) and optional installer log files, then prints
a Markdown table of the owner's ten install phases with seconds.

Windows log lines come in two shapes (plan 10.1 item 3; ``Common.ps1``)::

    <time> <run-id> <step> <LEVEL> exit 0 after 12.3 s (docker)
    <time> <run-id> <step> <LEVEL>   exit code 0, 456 ms, 3 output lines

Only the ``exit code ..., N ms`` lines feed the Windows-side phases
(1, 2, 3, 10); the engine report is authoritative for phases 4-9 so that no
command is counted twice.

Usage::

    python3 scripts/installer_timing.py report.json [--log windows.log ...]
    python3 scripts/installer_timing.py --before before.json --after after.json
        [--before-log a.log ...] [--after-log b.log ...]

Exit code 0 on success, 2 on bad input. Times print with one decimal.
``n/a`` marks a phase with no data; it is left out of the measurable total.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

PHASES = (
    (1, "exe extraction / payload decompression"),
    (2, "prereq checks + WSL setup"),
    (3, "WSL distro import + systemd/Docker boot"),
    (4, "receive streaming + SHA-256 verify"),
    (5, "prefetch + provider pulls"),
    (6, "secrets, TLS/CA, Compose start"),
    (7, "provisioning"),
    (8, "api-ready + Caddy HTTPS"),
    (9, "first admin + first backup + restic check"),
    (10, "Windows finalization"),
)

_STEP_AFTER_RE = re.compile(
    r"(?:exit \d+|time limit) after (\d+(?:\.\d+)?) s \((\S+)\)"
)
_MS_RE = re.compile(r"exit code (\d+),\s*(\d+)\s*ms,\s*\d+ output lines")

# Step-name fragments for the Windows-side phases (best effort, shown as detail).
_WINDOWS_KEYWORDS = {
    1: ("extract", "unpack", "data-unpack", "payload"),
    2: ("check", "prepare-pc", "msi", "wsl-back", "wsl-setup", "prereq", "recheck"),
    3: (
        "import", "boot", "start-boot", "service", "wslconfig", "prepare-data",
        "kept", "restore-kept", "import-kept", "start-boot",
    ),
    10: (
        "windows-steps", "https-check", "hosts", "firewall", "task", "sleep",
        "trust", "prepare-backup", "save-progress", "channel", "pipe-test",
        "r7", "account-sid",
    ),
}


def _load_report(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ValueError(f"cannot read report {path}: {error}") from error
    if not isinstance(data, dict):
        raise ValueError(f"report {path} is not a JSON object")
    return data


def _step_durations(data: dict[str, Any]) -> dict[str, float]:
    """Install step name -> duration of its latest timing entry."""
    found: dict[str, float] = {}
    steps = data.get("step_timings")
    if not isinstance(steps, list):
        return found
    for entry in steps:
        if not isinstance(entry, dict):
            continue
        name = entry.get("name")
        duration = entry.get("duration_seconds")
        if (
            isinstance(name, str)
            and isinstance(duration, (int, float))
            and not isinstance(duration, bool)
            and duration >= 0
        ):
            found[name] = float(duration)
    return found


def _phase_entries(data: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Phase name -> latest phase timing entry."""
    found: dict[str, dict[str, Any]] = {}
    phases = data.get("phases")
    if not isinstance(phases, list):
        return found
    for entry in phases:
        if not isinstance(entry, dict):
            continue
        name = entry.get("phase")
        duration = entry.get("duration_seconds")
        if (
            isinstance(name, str)
            and isinstance(duration, (int, float))
            and not isinstance(duration, bool)
            and duration >= 0
        ):
            found[name] = entry
    return found


def _step_of_line(line: str) -> str:
    parts = line.split()
    return parts[2] if len(parts) >= 4 else ""


def _windows_seconds(log_paths: list[Path]) -> tuple[dict[int, float], dict[int, int]]:
    """Sum Invoke-Logged ms durations per Windows-side phase (best effort)."""
    totals: dict[int, float] = {1: 0.0, 2: 0.0, 3: 0.0, 10: 0.0}
    counts: dict[int, int] = {1: 0, 2: 0, 3: 0, 10: 0}
    for path in log_paths:
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for line in text.splitlines():
            match = _MS_RE.search(line)
            if match is None:
                continue
            seconds = int(match.group(2)) / 1000.0
            step = _step_of_line(line).lower()
            for phase, keywords in _WINDOWS_KEYWORDS.items():
                if any(word in step for word in keywords):
                    totals[phase] += seconds
                    counts[phase] += 1
                    break
    return totals, counts


def _engine_after_lines(log_paths: list[Path]) -> int:
    """Count engine `{status} after {s} s` lines (cross-check only, not summed)."""
    count = 0
    for path in log_paths:
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for line in text.splitlines():
            if _STEP_AFTER_RE.search(line):
                count += 1
    return count


def _format_mb(bytes_total: int) -> str:
    return f"{bytes_total / (1024 * 1024):.0f} MiB"


def measure(
    data: dict[str, Any], log_paths: list[Path]
) -> dict[int, tuple[float | None, str]]:
    """Phase number -> (seconds or None, detail text). No secrets are read."""
    steps = _step_durations(data)
    phases = _phase_entries(data)

    def get(*names: str) -> float | None:
        values = [steps[name] for name in names if name in steps]
        return sum(values) if values else None

    def detail(*names: str) -> str:
        return " + ".join(f"{name} {steps[name]:.1f}s" for name in names if name in steps)

    windows, counts = _windows_seconds(log_paths)
    after_lines = _engine_after_lines(log_paths)

    result: dict[int, tuple[float | None, str]] = {}

    for phase in (1, 2, 3, 10):
        if counts[phase]:
            result[phase] = (windows[phase], f"{counts[phase]} logged steps")
        else:
            result[phase] = (None, "no log data" if not log_paths else "no matching steps")

    receive = phases.get("receive")
    if receive is not None:
        seconds = float(receive["duration_seconds"])
        raw_bytes = receive.get("bytes_total")
        if isinstance(raw_bytes, int) and not isinstance(raw_bytes, bool) and raw_bytes >= 0:
            result[4] = (seconds, f"{_format_mb(raw_bytes)} staged")
        else:
            result[4] = (seconds, "engine report")
    else:
        result[4] = (None, "no receive timing in report")

    prefetch = phases.get("prefetch")
    if prefetch is not None:
        seconds = float(prefetch["duration_seconds"])
        code = prefetch.get("code")
        result[5] = (seconds, f"worker {code}" if isinstance(code, str) else "engine report")
    else:
        result[5] = (None, "no prefetch timing in report")

    seconds_6 = get("secrets", "env", "tls", "providers")
    result[6] = (
        (seconds_6, detail("secrets", "env", "tls", "providers"))
        if seconds_6 is not None
        else (None, "no install step timings in report")
    )

    provision = steps.get("provision")
    result[7] = (
        (provision, f"provision {provision:.1f}s")
        if provision is not None
        else (None, "no install step timings in report")
    )

    seconds_8 = get("api", "caddy")
    if seconds_8 is not None:
        parts = [detail("api", "caddy")]
        waits = []
        for key in ("api_ready_wait", "https_wait"):
            entry = phases.get(key)
            if entry is not None:
                waits.append(f"{key} {float(entry['duration_seconds']):.1f}s")
        if waits:
            parts.append("incl. " + " + ".join(waits))
        result[8] = (seconds_8, "; ".join(parts))
    else:
        result[8] = (None, "no install step timings in report")

    seconds_9 = get("admin", "backup")
    if seconds_9 is not None:
        parts = [detail("admin", "backup")]
        first = phases.get("first_backup")
        if first is not None:
            parts.append(
                f"first_backup container {float(first['duration_seconds']):.1f}s"
                " (backup + restic check)"
            )
        result[9] = (seconds_9, "; ".join(parts))
    else:
        result[9] = (None, "no install step timings in report")

    if after_lines and all(value is None for value, _ in result.values()):
        pass
    return result


def _seconds(value: float | None) -> str:
    return f"{value:.1f}" if value is not None else "n/a"


def single_table(data: dict[str, Any], log_paths: list[Path]) -> str:
    measured = measure(data, log_paths)
    lines = ["| # | Phase | Seconds | Detail |", "|---|---|---|---|"]
    total = 0.0
    known: list[str] = []
    for number, title in PHASES:
        seconds, detail_text = measured[number]
        lines.append(f"| {number} | {title} | {_seconds(seconds)} | {detail_text} |")
        if seconds is not None:
            total += seconds
            known.append(str(number))
    lines.append(
        f"|  | Measurable total | {total:.1f} | phases with data: {', '.join(known) or 'none'} |"
    )
    return "\n".join(lines) + "\n"


def diff_table(
    before: dict[str, Any], after: dict[str, Any], before_logs: list[Path], after_logs: list[Path]
) -> str:
    first = measure(before, before_logs)
    second = measure(after, after_logs)
    lines = [
        "| # | Phase | Before (s) | After (s) | Delta (s) | Change |",
        "|---|---|---|---|---|---|",
    ]
    total_before = 0.0
    total_after = 0.0
    for number, title in PHASES:
        before_s, _ = first[number]
        after_s, _ = second[number]
        if before_s is not None:
            total_before += before_s
        if after_s is not None:
            total_after += after_s
        if before_s is None or after_s is None:
            lines.append(
                f"| {number} | {title} | {_seconds(before_s)} | {_seconds(after_s)} | n/a | n/a |"
            )
            continue
        delta = after_s - before_s
        if before_s > 0:
            change = f"{delta / before_s * 100:+.1f}%"
        else:
            change = "n/a"
        lines.append(
            f"| {number} | {title} | {before_s:.1f} | {after_s:.1f} | {delta:+.1f} | {change} |"
        )
    delta_total = total_after - total_before
    if total_before > 0:
        change_total = f"{delta_total / total_before * 100:+.1f}%"
    else:
        change_total = "n/a"
    lines.append(
        f"|  | Measurable total | {total_before:.1f} | {total_after:.1f} |"
        f" {delta_total:+.1f} | {change_total} |"
    )
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", nargs="?", help="engine report.json for a single run")
    parser.add_argument("--log", action="append", default=[], help="installer log file")
    parser.add_argument("--before", help="report.json of the before run")
    parser.add_argument("--after", help="report.json of the after run")
    parser.add_argument("--before-log", action="append", default=[], help="before-run log")
    parser.add_argument("--after-log", action="append", default=[], help="after-run log")
    args = parser.parse_args(argv)

    try:
        if args.before is not None or args.after is not None:
            if not args.before or not args.after:
                print("error: --before and --after go together", file=sys.stderr)
                return 2
            before = _load_report(Path(args.before))
            after = _load_report(Path(args.after))
            sys.stdout.write(
                diff_table(
                    before,
                    after,
                    [Path(p) for p in args.before_log],
                    [Path(p) for p in args.after_log],
                )
            )
            return 0
        if not args.report:
            print("error: give report.json or --before/--after", file=sys.stderr)
            return 2
        data = _load_report(Path(args.report))
        sys.stdout.write(single_table(data, [Path(p) for p in args.log]))
        return 0
    except ValueError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
