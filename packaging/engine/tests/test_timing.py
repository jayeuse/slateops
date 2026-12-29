"""How long each step took, in ``report.json`` (docs/plans/installer-optimization.md, S1)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from engine import report
from engine.progress import STEPS

from . import test_receive
from .helpers import VERSION, call, deps, fail, log_text, make_paths
from .test_install import PASSWORD, _setup, run
from .test_update import Installed

RERUN = {"run_id": "install-20261117T103000Z-cd34ef", "version": VERSION, **PASSWORD}


def assert_steps(entry: dict[str, Any], job: str) -> None:
    assert set(entry["steps"]) == set(STEPS[job])
    values = [*entry["steps"].values(), entry["total_ms"]]
    assert all(type(value) is int and value > 0 for value in values)
    assert entry["total_ms"] >= sum(entry["steps"].values())


def test_an_install_records_the_time_of_each_step_and_nothing_else(tmp_path: Path) -> None:
    paths, fake = _setup(tmp_path)

    assert run(paths, fake)[0] == 0

    entry = report.load(paths)["timing"]["install"]
    assert_steps(entry, "install")
    assert set(entry) == {"at", "steps", "total_ms"}


def test_a_failed_install_records_no_time_and_a_rerun_records_only_the_steps_it_runs(
    tmp_path: Path,
) -> None:
    paths, fake = _setup(tmp_path)
    fake.bootstrap_exit = (3, '{"code":"bootstrap_failed"}')
    assert run(paths, fake)[0] == 3
    assert "timing" not in report.load(paths)
    fake.bootstrap_exit = None

    assert run(paths, fake, RERUN)[0] == 0

    entry = report.load(paths)["timing"]["install"]
    assert set(entry["steps"]) == {"admin", "backup", "finish"}
    assert run(paths, fake, RERUN)[0] == 0  # complete: no step runs, so the times stay
    assert report.load(paths)["timing"]["install"] == entry


def test_an_update_records_its_steps_and_how_long_the_services_were_down(tmp_path: Path) -> None:
    machine = Installed(tmp_path)
    machine.stage()

    assert machine.update()[0] == 0

    entry = report.load(machine.paths)["timing"]["update"]
    assert set(entry["steps"]) == set(STEPS["update"])
    assert set(entry) == {"at", "steps", "total_ms", "downtime_ms"}
    values = [*entry["steps"].values(), entry["total_ms"], entry["downtime_ms"]]
    assert all(type(value) is int for value in values)
    # The timer of ``Installed`` counts commands and HTTPS answers, so the outage is exact:
    # from the stop of the services, through the HTTPS answer, to the switch.
    stopped = machine.index(" stop")
    switched = machine.index("{{.Label \"com.docker.compose.project.working_dir\"}}")
    assert machine.https_answers == 1
    assert entry["downtime_ms"] == (switched - stopped + machine.https_answers) * 1000
    assert entry["total_ms"] > entry["downtime_ms"]


def test_a_failed_job_keeps_the_times_of_the_last_complete_one(tmp_path: Path) -> None:
    paths, payload = make_paths(tmp_path), test_receive.payload()
    assert call(["receive"], payload, deps(paths, test_receive.script()))[0] == 0
    before = report.load(paths)["timing"]

    assert call(["receive"], payload, deps(paths, test_receive.script(cosign=fail())))[0] != 0

    assert report.load(paths)["timing"] == before


def test_receive_records_the_time_of_each_step(tmp_path: Path) -> None:
    paths = make_paths(tmp_path)

    assert call(["receive"], test_receive.payload(), deps(paths, test_receive.script()))[0] == 0

    assert_steps(report.load(paths)["timing"]["receive"], "receive")


def test_a_report_that_cannot_be_written_does_not_fail_the_job(tmp_path: Path) -> None:
    paths = make_paths(tmp_path)
    paths.report.mkdir(parents=True)

    code, result, _ = call(["receive"], test_receive.payload(), deps(paths, test_receive.script()))

    assert (code, result["code"]) == (0, "received")
    assert "timing not recorded" in log_text(paths)
