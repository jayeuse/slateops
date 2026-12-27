"""PowerShell and Python each hold some installer rules, because they run on different machines.
These tests compare the copies: change one, and its other copy must change too."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

from engine import answers, backups, cli, core, release, status
from engine.context import Context
from engine.runner import Result
from operations.backups.host import Host

from .helpers import make_paths

LIBRARY = Path(__file__).resolve().parents[3] / "infra/windows/installer/scripts/lib"


def _windows(file: str, found_by: str) -> str:
    """The one text in a Windows script that ``found_by`` captures."""
    found = re.findall(found_by, (LIBRARY / file).read_text(encoding="utf-8"))
    assert len(found) == 1, (file, found_by, found)
    return str(found[0])


def _same_form(pattern: str) -> str:
    """Python ends with \\Z and marks groups that capture nothing; PowerShell does not."""
    return pattern.removeprefix("^").removesuffix("$").removesuffix(r"\Z").replace("(?:", "(")


def test_run_ids_and_versions_have_one_form_on_windows_and_in_the_engine() -> None:
    run_id = _windows("Common.ps1", r"RunIdPattern = '([^']+)'")
    version = _windows("Common.ps1", r"VersionPattern = '([^']+)'")
    kinds = _windows("Common.ps1", r"RunKinds\s+= @\(([^)]+)\)")

    assert _same_form(run_id) == _same_form(core.RUN_ID.pattern)
    assert _same_form(version) == _same_form(core.VERSION.pattern)
    assert tuple(re.findall(r"'([^']+)'", kinds)) == core.RUN_KINDS


def test_checksums_and_wsl_versions_have_one_form_on_windows_and_in_the_engine() -> None:
    setup_checksum = _windows("Exec.ps1", r"\$value \$key\) -cnotmatch '([^']+)'")
    bundle_checksum = _windows("Exec.ps1", r"\$expectedSha -cnotmatch '([^']+)'")
    wsl_version = _windows("Exec.ps1", r"'wsl_version'\) -notmatch '([^']+)'")

    assert _same_form(setup_checksum) == _same_form(release.SHA256.pattern)
    assert _same_form(bundle_checksum) == _same_form(release.SHA256.pattern)
    assert _same_form(wsl_version) == _same_form(status.WSL_VERSION.pattern)


def test_windows_accepts_the_address_and_the_name_that_the_engine_makes() -> None:
    host = _windows("Uninstall.ps1", r"HostPattern = '([^']+)'")
    instance = _windows("Uninstall.ps1", r"InstancePattern = '([^']+)'")

    # The address is one engine label and ".local".
    assert _same_form(host) == _same_form(answers._LABEL.pattern) + r"\.local"
    # Windows only checks the shape of a kept record, so its rule for the name is wider on
    # purpose. A change of one of the two must keep each engine name acceptable to Windows.
    assert (instance, core.INSTANCE_ID.pattern) == (
        r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$",
        r"[a-z][a-z0-9-]{2,62}\Z",
    )


def test_windows_starts_only_jobs_that_the_engine_has() -> None:
    listed = _windows("Exec.ps1", r"EngineJobs\s+= @\(([^)]+)\)")
    windows = set(re.findall(r"'([^']+)'", listed))

    # Planned (docs/plans/windows-installer.md): the engine refuses it until it is built.
    assert windows - set(cli.JOBS) == {"export-trust"}
    # The timer and support start these. The Windows service account may not.
    assert set(cli.JOBS) - windows == {
        "package-night",
        "renew-certificate",
        "runner-adopt",
        "runner-recover",
        "tick",
    }


def test_the_engine_and_the_backup_runner_start_the_bridge_container_alike(
    tmp_path: Path,
) -> None:
    """The first default policy and each later backup use the same limits on the container."""
    calls: list[list[str]] = []

    def record(args: list[str], **_: Any) -> subprocess.CompletedProcess[bytes]:
        calls.append(args)
        return subprocess.CompletedProcess(args, 0, b'{"policy": {}, "written": true}', b"")

    class Runner:
        def run(self, _step: str, argv: list[str], **_: Any) -> Result:
            calls.append(argv)
            return Result(0, b'{"policy": {}, "written": true}', b"")

    paths = make_paths(tmp_path)
    host = Host(tmp_path / "backup.json", tmp_path, command_runner=record)
    host.image = "server@sha256:1"
    host.config = SimpleNamespace(
        installation_id="slateops-one",
        project_name="slateops-one",
        app_env_file=paths.etc / "app.env",
    )
    host.bridge({"op": "policy_default"})
    ctx = SimpleNamespace(
        paths=paths,
        runner=Runner(),
        log=SimpleNamespace(line=lambda *_: None),
    )
    backups._policy_default(cast(Context, ctx), "12", "slateops-one", "server@sha256:1")

    runner, engine = (
        ["<name>" if value.startswith("slateops-backup-") else value for value in call]
        for call in calls
    )
    assert runner == engine
