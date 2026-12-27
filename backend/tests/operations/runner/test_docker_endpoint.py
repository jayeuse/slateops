"""The runners find the local Docker even when only its CLI context names the address."""

import subprocess

import pytest

from tests import fullstack_environment
from tests.fullstack_environment import docker_endpoint

DESKTOP = "unix:///Users/someone/.docker/run/docker.sock"


def _context(monkeypatch: pytest.MonkeyPatch, output: str, code: int = 0) -> None:
    def run(command: list[str], **_: object) -> subprocess.CompletedProcess[str]:
        assert command[:3] == ["docker", "context", "inspect"]
        return subprocess.CompletedProcess(command, code, output, "")

    monkeypatch.delenv("DOCKER_HOST", raising=False)
    monkeypatch.setattr(fullstack_environment.subprocess, "run", run)


def test_the_active_context_gives_the_address(monkeypatch: pytest.MonkeyPatch) -> None:
    _context(monkeypatch, DESKTOP + "\n")
    assert docker_endpoint() == {"DOCKER_HOST": DESKTOP}


def test_an_explicit_address_wins(monkeypatch: pytest.MonkeyPatch) -> None:
    _context(monkeypatch, DESKTOP)
    monkeypatch.setenv("DOCKER_HOST", "unix:///tmp/chosen.sock")
    assert docker_endpoint() == {"DOCKER_HOST": "unix:///tmp/chosen.sock"}


@pytest.mark.parametrize(
    ("output", "code"), [("", 1), ("", 0), ("tcp://elsewhere:2375", 0), ("ssh://elsewhere", 0)]
)
def test_a_missing_or_remote_context_keeps_the_docker_default(
    monkeypatch: pytest.MonkeyPatch, output: str, code: int
) -> None:
    _context(monkeypatch, output, code)
    assert docker_endpoint() == {}
