"""Per-phase install timing (A-SPEED-2): append-only, safe values only."""

from __future__ import annotations

import io
import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from engine import prefetch, progress, report
from engine.cli import main as engine_main

from .helpers import RUN_ID, VERSION, call, deps, make_paths
from .test_install import _setup
from .test_install import run as run_install
from .test_prefetch import DB, _events, _paths
from .test_receive import _parts, manifest_for, payload, script


def test_step_timing_is_append_only_and_keeps_existing_sections(tmp_path: Path) -> None:
    paths = make_paths(tmp_path)
    report.record(paths, "time_sync", {"offset_seconds": 0.5})

    report.record_step_timing(
        paths,
        job="install",
        number=9,
        name="api",
        started_at="2026-11-17T10:15:01+00:00",
        ended_at="2026-11-17T10:15:04+00:00",
        duration_seconds=3.0,
    )
    report.record_step_timing(
        paths,
        job="install",
        number=10,
        name="caddy",
        started_at="2026-11-17T10:15:04+00:00",
        ended_at="2026-11-17T10:15:06+00:00",
        duration_seconds=2.0,
    )

    data = report.load(paths)
    assert data["time_sync"] == {"offset_seconds": 0.5}
    assert data["step_timings"] == [
        {
            "job": "install",
            "step": 9,
            "name": "api",
            "started_at": "2026-11-17T10:15:01+00:00",
            "ended_at": "2026-11-17T10:15:04+00:00",
            "duration_seconds": 3.0,
        },
        {
            "job": "install",
            "step": 10,
            "name": "caddy",
            "started_at": "2026-11-17T10:15:04+00:00",
            "ended_at": "2026-11-17T10:15:06+00:00",
            "duration_seconds": 2.0,
        },
    ]
    assert "recovery_key" not in str(data)
    assert "password" not in str(data).lower()


def test_phase_timing_records_bytes_and_elapsed_without_secrets(tmp_path: Path) -> None:
    paths = make_paths(tmp_path)

    report.record_phase(
        paths,
        phase="receive",
        started_at="2026-11-17T10:15:01+00:00",
        ended_at="2026-11-17T10:15:11+00:00",
        duration_seconds=10.0,
        extra={"bytes_total": 408 * 1024 * 1024},
    )

    data = report.load(paths)
    assert data["phases"] == [
        {
            "phase": "receive",
            "started_at": "2026-11-17T10:15:01+00:00",
            "ended_at": "2026-11-17T10:15:11+00:00",
            "duration_seconds": 10.0,
            "bytes_total": 408 * 1024 * 1024,
        }
    ]


def test_a_speed_2_a_full_install_records_step_timings_and_phase_durations(
    tmp_path: Path,
) -> None:
    paths, fake = _setup(tmp_path)

    code, result = run_install(paths, fake)

    assert code == 0, result
    data = report.load(paths)
    steps = data.get("step_timings")
    assert isinstance(steps, list) and len(steps) == 13
    assert [entry["name"] for entry in steps] == list(progress.STEPS["install"])
    assert [entry["step"] for entry in steps] == list(range(1, 14))
    assert all(entry["job"] == "install" for entry in steps)
    assert all(entry["duration_seconds"] >= 0 for entry in steps)
    assert all(entry["ended_at"] >= entry["started_at"] for entry in steps)
    phases = {entry["phase"]: entry for entry in data.get("phases", [])}
    assert phases["api_ready_wait"]["duration_seconds"] >= 0
    assert phases["https_wait"]["duration_seconds"] >= 0
    assert phases["first_backup"]["duration_seconds"] >= 0
    assert "recovery_key" not in json.dumps(data)
    assert "password" not in json.dumps(data).lower()


def test_a_speed_2_receive_records_bytes_total_and_elapsed(tmp_path: Path) -> None:
    paths = make_paths(tmp_path)
    runs = script()

    code, result, _ = call(["receive"], payload(), deps(paths, runs))

    assert (code, result["code"]) == (0, "received")
    assert result["version"] == VERSION
    data = report.load(paths)
    [entry] = [item for item in data.get("phases", []) if item["phase"] == "receive"]
    assert entry["duration_seconds"] >= 0
    assert entry["ended_at"] >= entry["started_at"]
    parts = _parts()
    manifest_bytes = json.dumps(manifest_for(parts)).encode()
    expected = (
        len(manifest_bytes)
        + len(b'{"mediaType": "bundle"}')
        + sum(len(part) for part in parts.values())
    )
    assert entry["bytes_total"] == expected


def test_a_speed_2_prefetch_worker_records_start_and_end(tmp_path: Path) -> None:
    socket_dir = tmp_path / "sock"
    socket_dir.mkdir()
    paths = _paths(tmp_path, socket_dir, [DB])

    class _Api:
        def pull(self, name: str, digest: str) -> Iterator[dict[str, Any]]:
            yield from _events([100])

        def image_exists(self, reference: str) -> bool:
            return True

    out = io.StringIO()
    code = engine_main(
        [prefetch.WORKER, RUN_ID, VERSION],
        stdin=io.BytesIO(b""),
        stdout=out,
        deps=deps(paths, docker_api=lambda _socket: _Api()),
    )

    assert code == 0
    data = report.load(paths)
    [entry] = [item for item in data.get("phases", []) if item["phase"] == "prefetch"]
    assert entry["duration_seconds"] >= 0
    assert entry["ended_at"] >= entry["started_at"]
    assert entry["code"] == "prefetch_done"


def test_a_failing_timing_write_never_fails_the_job(
    tmp_path: Path, monkeypatch: Any
) -> None:
    paths = make_paths(tmp_path)

    def broken(_paths: Any, _mutate: Any) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(report, "update", broken)

    report.record_phase(
        paths,
        phase="receive",
        started_at="2026-11-17T10:15:01+00:00",
        ended_at="2026-11-17T10:15:04+00:00",
        duration_seconds=3.0,
    )
    report.record_step_timing(
        paths,
        job="install",
        number=9,
        name="api",
        started_at="2026-11-17T10:15:01+00:00",
        ended_at="2026-11-17T10:15:04+00:00",
        duration_seconds=3.0,
    )
