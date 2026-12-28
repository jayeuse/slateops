"""Two stack shards share one CI runner: which shards start, and who owns the fixed ports."""

import fcntl
import socket
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from tests import caddy_runtime, parallel_coverage
from tests.backend_coverage import OUTPUT_OVERRIDE


@pytest.fixture
def started(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> list[str]:
    shards: list[str] = []
    monkeypatch.setattr(parallel_coverage, "SHARDS_ROOT", tmp_path / "shards")
    monkeypatch.setattr(parallel_coverage, "stop_on_signals", lambda: None)

    def popen(command, env, **_options):
        folder = Path(env[OUTPUT_OVERRIDE]).relative_to(tmp_path / "shards")
        shards.append(f"{command[-1]} in {folder}")
        return MagicMock(stdout=iter(()), wait=lambda: exits.pop(0), poll=lambda: 0)

    exits = [0, 0]
    monkeypatch.setattr(parallel_coverage.subprocess, "Popen", popen)
    monkeypatch.setattr(parallel_coverage, "exits", exits, raising=False)
    return shards


def test_a_runner_starts_only_its_groups_and_leaves_the_rest_to_the_gate(
    started: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    refuse = MagicMock(side_effect=AssertionError("not on a CI runner"))
    monkeypatch.setattr(parallel_coverage, "run_unit_lane", refuse)
    monkeypatch.setattr(parallel_coverage, "combine_backend_coverage", refuse)

    assert parallel_coverage.main(["--shards", "24", "--groups", "23", "24"]) == 0
    assert started == ["23/24 in shard-23", "24/24 in shard-24"]


@pytest.mark.parametrize("exits", [[0, 1], [1, 0]])
def test_one_failed_shard_fails_the_runner(started: list[str], exits: list[int]) -> None:
    parallel_coverage.exits[:] = exits

    assert parallel_coverage.main(["--shards", "24", "--groups", "1", "2"]) == 1


@pytest.mark.parametrize("groups", ["24 25", "0 1", "1 1", "1", "1 2 3 4 5 6", ""])
def test_a_wrong_set_of_shards_starts_nothing(started: list[str], groups: str) -> None:
    arguments = ["--groups", *groups.split()] if groups else []
    with pytest.raises(SystemExit):
        parallel_coverage.main(["--shards", "24", *arguments])
    assert started == []


@pytest.fixture
def free_ports(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """Port 0 asks for any free port, so the test needs none of the real ones."""
    for name in ("RUNNER_API_PORT", "GATEWAY_PORT", "HEALTH_PORT"):
        monkeypatch.setattr(caddy_runtime, name, 0)
    monkeypatch.setattr(caddy_runtime, "PORT_LOCK", tmp_path / "caddy-ports.lock")
    return tmp_path / "caddy-ports.lock"


def test_one_shard_at_a_time_owns_the_fixed_ports(free_ports: Path) -> None:
    with caddy_runtime.fixed_ports(), free_ports.open("w") as other_shard:
        with pytest.raises(BlockingIOError):
            fcntl.flock(other_shard, fcntl.LOCK_EX | fcntl.LOCK_NB)
    with free_ports.open("w") as other_shard:
        fcntl.flock(other_shard, fcntl.LOCK_EX | fcntl.LOCK_NB)


def test_a_fixed_port_that_another_program_uses_fails(
    free_ports: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with socket.create_server(("127.0.0.1", 0)) as program:
        monkeypatch.setattr(caddy_runtime, "HEALTH_PORT", program.getsockname()[1])
        with pytest.raises(OSError, match="in use"), caddy_runtime.fixed_ports():
            pass
