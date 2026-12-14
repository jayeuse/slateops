"""Per-phase installer timing table (A-SPEED-2)."""

from __future__ import annotations

import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

from scripts import installer_timing


def _report(
    step_seconds: dict[str, float] | None = None,
    phases: dict[str, float] | None = None,
    bytes_total: int | None = None,
) -> dict:
    data: dict = {
        "step_timings": [
            {
                "job": "install",
                "step": number,
                "name": name,
                "started_at": "2026-11-17T10:15:01+00:00",
                "ended_at": "2026-11-17T10:15:02+00:00",
                "duration_seconds": seconds,
            }
            for number, (name, seconds) in enumerate((step_seconds or {}).items(), start=1)
        ],
        "phases": [
            {
                "phase": name,
                "started_at": "2026-11-17T10:15:01+00:00",
                "ended_at": "2026-11-17T10:15:02+00:00",
                "duration_seconds": seconds,
                **({"bytes_total": bytes_total} if name == "receive" and bytes_total else {}),
            }
            for name, seconds in (phases or {}).items()
        ],
    }
    return data


class InstallerTimingTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def write_report(self, name: str, data: dict) -> Path:
        path = self.root / name
        path.write_text(json.dumps(data))
        return path

    def run_single(self, report: Path, logs: list[Path] | None = None) -> str:
        output = io.StringIO()
        args = [str(report)] + [item for log in (logs or []) for item in ("--log", str(log))]
        with redirect_stdout(output):
            self.assertEqual(installer_timing.main(args), 0)
        return output.getvalue()

    def test_engine_phases_come_from_the_report_with_seconds(self):
        report = self.write_report(
            "report.json",
            _report(
                step_seconds={
                    "secrets": 1.0, "env": 2.0, "tls": 3.0, "providers": 4.0,
                    "provision": 5.0, "api": 6.0, "caddy": 7.0,
                    "admin": 8.0, "backup": 9.0,
                },
                phases={
                    "receive": 10.0, "prefetch": 11.0,
                    "api_ready_wait": 1.5, "https_wait": 2.5, "first_backup": 3.5,
                },
                bytes_total=408 * 1024 * 1024,
            ),
        )

        table = self.run_single(report)

        self.assertIn("| 4 | receive streaming + SHA-256 verify | 10.0 | 408 MiB staged |", table)
        self.assertIn("| 5 | prefetch + provider pulls | 11.0 |", table)
        self.assertIn("| 6 | secrets, TLS/CA, Compose start | 10.0 |", table)
        self.assertIn("| 7 | provisioning | 5.0 | provision 5.0s |", table)
        self.assertIn("api_ready_wait 1.5s + https_wait 2.5s", table)
        self.assertIn("first_backup container 3.5s (backup + restic check)", table)
        self.assertIn("| 1 | exe extraction / payload decompression | n/a |", table)
        self.assertIn("|  | Measurable total | 66.0 |", table)

    def test_windows_ms_lines_fill_phases_3_and_10(self):
        report = self.write_report("report.json", _report())
        log = self.root / "windows.log"
        log.write_text(
            "2026-11-17T10:15:01Z install-20261117T101500Z-ab12cd exec.02.import-distro INFO"
            "   exit code 0, 120000 ms, 4 output lines\n"
            "2026-11-17T10:16:01Z install-20261117T101500Z-ab12cd exec.windows-steps INFO"
            "   exit code 0, 30000 ms, 2 output lines\n"
            "2026-11-17T10:16:31Z install-20261117T101500Z-ab12cd install.09.api INFO"
            " exit 0 after 6.0 s (docker)\n",
            encoding="utf-8",
        )

        table = self.run_single(report, [log])

        self.assertIn("| 3 | WSL distro import + systemd/Docker boot | 120.0 |", table)
        self.assertIn("| 10 | Windows finalization | 30.0 |", table)

    def test_a_diff_shows_delta_seconds_and_percent(self):
        before = self.write_report(
            "before.json",
            _report(step_seconds={"provision": 10.0}, phases={"receive": 20.0}),
        )
        after = self.write_report(
            "after.json",
            _report(step_seconds={"provision": 5.0}, phases={"receive": 20.0}),
        )

        output = io.StringIO()
        with redirect_stdout(output):
            code = installer_timing.main(
                ["--before", str(before), "--after", str(after)]
            )
        self.assertEqual(code, 0)
        table = output.getvalue()

        self.assertIn(
            "| 7 | provisioning | 10.0 | 5.0 | -5.0 | -50.0% |", table
        )
        self.assertIn(
            "| 4 | receive streaming + SHA-256 verify | 20.0 | 20.0 | +0.0 | +0.0% |",
            table,
        )
        self.assertIn("|  | Measurable total | 30.0 | 25.0 | -5.0 | -16.7% |", table)

    def test_a_missing_report_is_an_error_not_a_crash(self):
        output = io.StringIO()
        with redirect_stdout(output):
            code = installer_timing.main([str(self.root / "absent.json")])
        self.assertEqual(code, 2)

    def test_no_secret_value_reaches_the_table(self):
        report = self.write_report(
            "report.json",
            {
                "admin": "created",
                "step_timings": [
                    {
                        "job": "install", "step": 12, "name": "backup",
                        "started_at": "2026-11-17T10:15:01+00:00",
                        "ended_at": "2026-11-17T10:15:02+00:00",
                        "duration_seconds": 9.0,
                    }
                ],
                "phases": [],
            },
        )

        table = self.run_single(report)

        self.assertIn("| 9 | first admin + first backup + restic check | 9.0 |", table)
        self.assertNotIn("created", table)


if __name__ == "__main__":
    unittest.main()
