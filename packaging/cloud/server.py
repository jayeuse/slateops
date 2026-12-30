"""``slateops-cloud``: install and run Slate Operations on one Linux cloud server.

Plan: docs/plans/cloud-one-server.md (slice S3). The server runs the same release images, Compose
files, secrets and backup runner as an on-premise installation, so this module calls the steps
of ``packaging/engine`` and changes only what a cloud server needs:

- the release is the Git tag of this checkout, and its images come from the registry;
- the certificate comes from Let's Encrypt, so there is no local authority;
- the database memory settings follow the server's memory;
- the backup repository is a folder on the server's disk, not a Windows drive.

Commands: ``install`` (run it again to continue after a stop), ``email``, ``recovery-key``,
``separate``, ``recover-admin``, ``status`` and ``tick`` (the backup runner; systemd starts it
every 4 minutes).

Secrets come only from a hidden prompt or the generator. They never become an argument, and every
log line passes the engine's redactor.
"""

from __future__ import annotations

import argparse
import getpass
import importlib.util
import json
import os
import re
import secrets
import shutil
import socket
import stat
import subprocess
import traceback
import urllib.error
import urllib.request
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from datetime import timedelta
from pathlib import Path
from types import ModuleType
from typing import Any

from engine import (
    answers,
    backups,
    compose,
    drive,
    install,
    invitation,
    journal,
    maintenance,
    smtp,
    snapshot,
    subnet,
)
from engine.context import Context, Dependencies, make_folder
from engine.core import (
    FAILED,
    REFUSED,
    VERSION,
    JobError,
    Paths,
    failed,
    held_lock,
    json_tail,
    refused,
    write_private,
)
from engine.held import load_held
from engine.logs import NullLog, RunLog, escape_controls
from engine.redaction import Redactor

ROOT = Path(__file__).resolve().parents[2]
COMMAND = ROOT / "packaging/cloud/slateops-cloud"
REGISTRY = "ghcr.io/jayeuse/slateops"
SYSTEM_ROOTS = Path("/etc/ssl/certs/ca-certificates.crt")
METADATA = "http://169.254.169.254/latest"  # the EC2 instance metadata service, version 2
PULL_SECONDS = 1800
PROVIDER_IMAGES = (*compose.PROVIDER_SERVICES, "provider-volume-init")

# (below this many GiB, provider.env, app.env). The Compose defaults expect about 16 GB.
_SMALL_FILES = {"FILE_PROCESSING_SLOTS": "2", "FILE_MEMORY_BUDGET_MIB": "128"}
MEMORY_PROFILES: tuple[tuple[float, dict[str, str], dict[str, str]], ...] = (
    (
        3,
        {
            "POSTGRES_SHARED_BUFFERS": "256MB",
            "POSTGRES_EFFECTIVE_CACHE_SIZE": "768MB",
            "POSTGRES_WORK_MEM": "4MB",
            "POSTGRES_MAINTENANCE_WORK_MEM": "64MB",
        },
        _SMALL_FILES,
    ),
    (
        12,
        {
            "POSTGRES_SHARED_BUFFERS": "512MB",
            "POSTGRES_EFFECTIVE_CACHE_SIZE": "2GB",
            "POSTGRES_WORK_MEM": "8MB",
            "POSTGRES_MAINTENANCE_WORK_MEM": "128MB",
        },
        _SMALL_FILES,
    ),
)

DEFAULT_SENDER_NAME = "Slate Operations"
HINTS = {
    "image_pull_failed": "Sign in to the registry, then run the command again: "
    "sudo docker login ghcr.io -u <your GitHub user name>",
    "https_not_ready": "Check that the server accepts ports 80 and 443 from the internet, then "
    "run the command again.",
    "engine_busy": "Another command or a backup is running. Wait, then run the command again.",
    "runner_busy": "A backup is running. Wait, then run the command again.",
    "invalid_input": "Check the values, then run the command again.",
    "smtp_auth_refused": "Check the email address and the app password.",
    "version_mismatch": "This installation started with another release. Check out that release.",
    "not_installed": "Run this first: sudo slateops-cloud install",
    "server_admin_count": "Expected exactly one server admin account.",
    "new_owner_not_found": "Check that the new owner account exists and is active.",
    "new_owner_not_administrator": "Make the new owner an active administrator in each owned "
    "organization first.",
    "new_owner_is_server_admin": "Use an email address that belongs to another account.",
    "last_administrator": "Add another active administrator without an end date to each "
    "organization that is not transferred first.",
    "cloud_start_failed": "Check the log folder and fix the error before running separate again.",
    "cancelled": "No changes were made.",
    "recover_failed": "Check the log folder and email setup, then run recover-admin again.",
}
USAGE = (
    "Usage: sudo slateops-cloud install | email | recovery-key | separate | "
    "recover-admin | status | tick"
)


@dataclass(frozen=True)
class CloudPaths(Paths):
    """The engine's folders, with the Git checkout in place of the unpacked bundle."""

    @property
    def bundle_root(self) -> Path:
        return ROOT


@dataclass(frozen=True)
class Terminal:
    ask: Callable[[str], str]
    secret: Callable[[str], str]
    show: Callable[[str], None]


# The release and the address -----------------------------------------------------------------


def checkout_version() -> str:
    """The version of the release tag that this checkout is on."""
    found = subprocess.run(
        ["git", "-C", str(ROOT), "describe", "--tags", "--exact-match"],
        capture_output=True, text=True, check=False,
    )  # fmt: skip
    version = found.stdout.strip().removeprefix("v")
    if found.returncode != 0 or not VERSION.match(version):
        raise refused("not_a_release_checkout")
    return version


def public_address() -> str | None:
    """The public IPv4 address that EC2 gives this server; None outside EC2."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    lifetime = {"X-aws-ec2-metadata-token-ttl-seconds": "60"}
    ask = urllib.request.Request(f"{METADATA}/api/token", method="PUT", headers=lifetime)
    try:
        with opener.open(ask, timeout=2) as answer:
            token = answer.read(1024).decode("ascii")
        read = urllib.request.Request(
            f"{METADATA}/meta-data/public-ipv4", headers={"X-aws-ec2-metadata-token": token}
        )
        with opener.open(read, timeout=2) as answer:
            return str(answer.read(64).decode("ascii")).strip()
    except (OSError, ValueError, urllib.error.URLError):
        return None


def address_problem(host: str) -> str | None:
    """Why Let's Encrypt could not reach this server at ``host``; None when nothing is wrong.
    Failed certificate requests count against a limit, so the check runs before the first one."""
    here = public_address()
    if here is None:
        return None
    try:
        found = {item[4][0] for item in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)}
    except OSError:
        return f"{host} has no IP address. Set it to {here} first."
    if found != {here}:
        return f"{host} points to {', '.join(sorted(map(str, found)))}, this server is {here}."
    return None


# Questions -----------------------------------------------------------------------------------

# Each answer is checked by the engine's own rule for a whole set of answers. The first set has
# valid stand-ins; the last three keys exist only on a Windows installation.
_STAND_INS: dict[str, Any] = {
    "business_name": "Business",
    "slug": "business",
    "time_zone": "UTC",
    "admin_email": "owner@example.com",
    "admin_username": "owner",
    "public_host": "cloud.local",
    "backup_target": "C:\\Backups",
    "data_vhd_max_gb": answers.VHD_MIN_GB,
}


def _valid(name: str, value: str) -> bool:
    if name == "public_host":
        try:
            _caddyfile(value)
        except (ValueError, argparse.ArgumentTypeError):
            return False
        return value == value.lower()
    return answers.parse({**_STAND_INS, name: value}) is not None


def _question(terminal: Terminal, name: str, text: str, wrong: str, default: str = "") -> str:
    while True:
        value = terminal.ask(f"{text}{f' [{default}]' if default else ''}: ").strip() or default
        if _valid(name, value):
            return value
        terminal.show(wrong)


def _ask_answers(terminal: Terminal) -> dict[str, str]:
    given = {
        "public_host": _question(
            terminal, "public_host", "Web address, for example pilot.duckdns.org",
            "Use a public name in lowercase, without https://.",
        )
    }  # fmt: skip
    _check_address(given["public_host"], terminal)
    given["admin_email"] = _question(
        terminal, "admin_email", "Server admin email", "This is not an email address."
    )
    given["admin_username"] = _question(
        terminal, "admin_username", "Server admin user name",
        "Use 3 to 100 letters, digits, hyphens or underscores.",
    )  # fmt: skip
    return given


def _ask_password(terminal: Terminal) -> str:
    while True:
        password = terminal.secret("Server admin password (hidden): ")
        if not invitation.valid_password(password):
            terminal.show("Use at least 12 characters (72 bytes at most).")
        elif terminal.secret("The same password again: ") != password:
            terminal.show("The passwords are different.")
        else:
            return password


def _check_address(host: str, terminal: Terminal) -> None:
    if problem := address_problem(host):
        terminal.show(problem)
        raise refused("address_not_here")


# The install steps ---------------------------------------------------------------------------


def _step_release(ctx: Context, step: str, state: dict[str, Any], given: dict[str, Any]) -> None:
    for role in ("server", "caddy"):
        state[f"{role}_image"] = f"{REGISTRY}-{role}:{state['version']}"
    state["subnet"] = subnet.choose(ctx, step)


def _step_images(ctx: Context, step: str, state: dict[str, Any], given: dict[str, Any]) -> None:
    for role in ("server", "caddy"):
        argv = ["docker", "pull", "--quiet", str(state[f"{role}_image"])]
        if not ctx.runner.run(step, argv, timeout=PULL_SECONDS).ok:
            raise failed("image_pull_failed", part=role)


def memory_profile(paths: Paths) -> tuple[dict[str, str], dict[str, str]]:
    match = re.search(r"^MemTotal:\s+(\d+) kB", (paths.proc / "meminfo").read_text(), re.M)
    if match is None:
        raise failed("memory_unknown")
    size = int(match.group(1)) / 1024**2
    for limit, provider, app in MEMORY_PROFILES:
        if size < limit:
            return provider, app
    return {}, {}


def _step_env(ctx: Context, step: str, state: dict[str, Any], given: dict[str, Any]) -> None:
    etc = ctx.paths.etc
    # The engine refuses to replace a different env file. A stopped earlier run can leave one with
    # the memory lines, and the generated secrets are still in ``new/`` until this step is done.
    for name in install.ENV_FILES:
        (etc / name).unlink(missing_ok=True)
    install.step_env(ctx, step, state, given, {})
    provider_profile, app_profile = memory_profile(ctx.paths)
    for name, values in (
        ("provider.env", provider_profile),
        ("app.env", {"DEPLOYMENT_MODE": "cloud", **app_profile}),
    ):
        if values:
            lines = "".join(f"{key}={value}\n" for key, value in values.items())
            write_private(etc / name, (etc / name).read_bytes() + lines.encode())
            ctx.log.line(step, "INFO", f"{name}: {', '.join(lines.split())}")


def _caddyfile(host: str) -> str:
    """The Caddyfile for ``host``; ValueError when no public authority certifies the name."""
    path = ROOT / "infra/caddy/generate_config.py"
    spec = importlib.util.spec_from_file_location("slateops_caddy_config", path)
    if spec is None or spec.loader is None:
        raise failed("bundle_incomplete")
    module: ModuleType = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    text: str = module.render_config(
        public_host=host,
        listen_address="0.0.0.0",
        https_port=443,
        health_port=3449,
        backend_port=8000,
        tls_mode="public",
        upstream_host="api",
    )
    return text


def _step_tls(ctx: Context, step: str, state: dict[str, Any], given: dict[str, Any]) -> None:
    text = _caddyfile(given["public_host"]).encode()
    owner = (install.CADDY_UID, install.CADDY_UID)
    install.commit_new(ctx, ctx.paths.etc / install.CADDYFILE, text, owner=owner)


def _step_providers(ctx: Context, step: str, state: dict[str, Any], given: dict[str, Any]) -> None:
    argv = compose.argv(ctx.paths, str(state["project"]), "pull", "--quiet", *PROVIDER_IMAGES)
    if not ctx.runner.run(step, argv, timeout=PULL_SECONDS).ok:
        raise failed("provider_pull_failed")
    install.step_providers(ctx, step, state, given, {})


def _step_backup(
    ctx: Context, step: str, state: dict[str, Any], given: dict[str, Any], terminal: Terminal
) -> None:
    """The engine's step 12 with a local repository folder; each part is safe to repeat."""
    project, image = str(state["project"]), str(state["server_image"])

    def start_providers() -> None:
        compose.up(ctx, step, project, compose.PROVIDER_SERVICES, deps=True)
        compose.wait_healthy(ctx, step, project, compose.PROVIDER_SERVICES)

    def restart() -> None:
        start_providers()
        install.step_api(ctx, step, state, given, {})
        install.step_caddy(ctx, step, state, given, {})

    backups._folders(ctx)
    drive.open_or_init(ctx, step)
    backups.write_config(ctx, step, project)
    start_providers()  # a stop during the first backup leaves the services stopped
    backups._policy_default(ctx, step, project, image)
    backups._first_backup(ctx, step, image, project, restart)
    _show_recovery_key(ctx, step, terminal)
    _timer(ctx, step)


def _timer(ctx: Context, step: str) -> None:
    """The engine's units, with two drop-ins: this checkout's ``tick`` in place of the engine's
    command, and a pass every 4 minutes. One pass costs about 7 seconds of CPU time, too much for
    each minute on a server with a small CPU allowance. The app reports the runner as stale after
    5 minutes."""
    ctx.paths.systemd.mkdir(mode=0o755, parents=True, exist_ok=True)
    for unit, text in (
        ("service", f"[Service]\nExecStart=\nExecStart={COMMAND} tick\n"),
        ("timer", "[Timer]\nOnCalendar=\nOnCalendar=*-*-* *:00/4:00\n"),
    ):
        folder = ctx.paths.systemd / f"slateops-runner.{unit}.d"
        make_folder(ctx, folder, 0o755)
        write_private(folder / "cloud.conf", text.encode())
    backups._install_units(ctx, step)


def _show_recovery_key(ctx: Context, step: str, terminal: Terminal) -> None:
    key = drive.new_recovery_key(ctx, step)
    terminal.show(
        "\nBackup recovery key. Save it in your password manager now. It is shown only once:\n\n"
        f"    {key}\n"
    )


def _step_admin(
    ctx: Context, step: str, state: dict[str, Any], given: dict[str, Any], password: str
) -> None:
    state["admin"] = invitation.create_admin(
        ctx,
        step,
        str(state["project"]),
        str(state["server_image"]),
        given,
        password,
        include_organization=False,
    )


def _engine(step: install.Step) -> Callable[..., None]:
    return lambda ctx, name, state, given: step(ctx, name, state, given, {})


STEPS: dict[int, Callable[..., None]] = {
    1: _step_release,
    2: _engine(install.step_folders),
    3: _step_images,
    4: _engine(install.step_secrets),
    5: _step_env,
    6: _step_tls,
    7: _step_providers,
    8: _engine(install.step_provision),
    9: _engine(install.step_api),
    10: _engine(install.step_caddy),
    11: _step_admin,
    12: _step_backup,
    13: _engine(install.step_finish),
}


# Jobs ----------------------------------------------------------------------------------------


def _run(
    deps: Dependencies,
    terminal: Terminal,
    kind: str,
    name: str,
    work: Callable[[Context], None],
    held: Sequence[str] = (),
) -> int:
    """Run ``work`` with a run log under the engine's lock; return the exit code."""
    now = deps.clock()
    run_id = f"{kind}-{now:%Y%m%dT%H%M%SZ}-{secrets.token_hex(3)}"
    redactor = Redactor(*load_held(deps.paths)).with_values(held, [], words=held)
    log = RunLog(deps.paths, run_id, name, redactor, deps.clock)
    ctx = Context(deps, name, run_id, log, deps.make_runner(log), redactor, now)
    try:
        with held_lock(deps.paths.engine_lock, "engine_busy"):
            work(ctx)
    except Exception as error:
        known = error if isinstance(error, JobError) else failed("unexpected_error")
        text = known.code if known is error else traceback.format_exc()
        log.line(ctx.step(0, "result"), "ERROR", text)
        if known.exit_code == FAILED:
            _snapshot(ctx)
        _show_error(terminal, known)
        terminal.show(f"Log: {log.folder}")
        return known.exit_code
    if not ctx.keep_log:
        shutil.rmtree(log.folder, ignore_errors=True)
    return 0


def _snapshot(ctx: Context) -> None:
    try:
        snapshot.take(ctx, ctx.started)
    except Exception:
        ctx.log.line(ctx.step(99, "snapshot"), "WARN", "snapshot incomplete")


def _show_error(terminal: Terminal, error: JobError) -> None:
    details = "".join(f" {key}={value}" for key, value in error.fields.items())
    terminal.show(f"Stopped: {error.code}{details}")
    if hint := HINTS.get(error.code):
        terminal.show(hint)


def _stored(paths: Paths) -> dict[str, Any]:
    """The answers of this server. They miss the Windows keys, so ``answers.load`` skips them."""
    found: dict[str, Any] = json.loads(paths.answers.read_text())
    return found


def _install(deps: Dependencies, terminal: Terminal) -> int:
    paths, version, state = deps.paths, checkout_version(), journal.load(deps.paths)
    if state is None:
        given: dict[str, Any] = _ask_answers(terminal)
    else:
        if state.get("version") != version:
            raise refused("version_mismatch", installed=str(state.get("version")))
        given = _stored(paths)
        if journal.done(state, 13):
            terminal.show(f"Already installed: https://{given['public_host']}")
            return 0
        if not journal.done(state, 10):
            _check_address(given["public_host"], terminal)
        terminal.show("Continuing the stopped install.")
    password = "" if state and journal.done(state, 11) else _ask_password(terminal)

    def work(ctx: Context) -> None:
        current = state
        if current is None:
            install.check_state(ctx, None)
            answers.store(paths, given)
            install.hold_new_values(ctx)
            current = journal.new(version, ctx.run_id, deps.clock().isoformat())
        else:
            current.setdefault("runs", []).append(ctx.run_id)
        journal.save(paths, current)
        extra: dict[int, list[Any]] = {11: [password], 12: [terminal]}
        for number, name in install.STEPS:
            if journal.done(current, number):
                continue
            terminal.show(f"[{number}/{len(install.STEPS)}] {name}")
            STEPS[number](ctx, ctx.step(number, name), current, given, *extra.get(number, []))
            if number in (4, 5):
                install.hold_new_values(ctx)
            journal.mark(paths, current, number, name, deps.clock().isoformat())
            if number >= 5:  # the env files hold the new secrets now
                install.cleanup_generator_output(ctx)

    code = _run(deps, terminal, "install", "install", work, held=[password] if password else [])
    if code == 0:
        terminal.show(
            f"Installed: https://{given['public_host']}\nNext: sudo slateops-cloud email"
        )
    return code


def _email(deps: Dependencies, terminal: Terminal) -> int:
    if backups.installed_instance(deps.paths) is None:
        raise refused("not_installed")
    given = _stored(deps.paths)
    host = terminal.ask("Mail server [smtp.gmail.com]: ").strip() or "smtp.gmail.com"
    port = terminal.ask("Port [587]: ").strip() or "587"
    user = terminal.ask("Email address that sends the messages: ").strip()
    sender = terminal.ask(f"Sender name [{DEFAULT_SENDER_NAME}]: ").strip()
    password = terminal.secret("App password (hidden): ")
    if host == "smtp.gmail.com":
        password = "".join(password.split())  # Google shows it in four groups
    request = {
        "host": host,
        "port": int(port) if port.isdecimal() else 0,
        "user": user,
        "password": password,
        "sender_email": user,
        "sender_name": sender or DEFAULT_SENDER_NAME,
        "admin_email": given["admin_email"],
    }
    if not all(smtp.KEYS[key](value) for key, value in request.items()):
        raise refused("invalid_input")

    def work(ctx: Context) -> None:
        terminal.show("Sending a test message to the administrator.")
        smtp.handle(replace(ctx, job="smtp-test"), {**request, "run_id": ctx.run_id})
        install.hold_new_values(ctx)
        terminal.show("The test message was sent. Applying the settings.")
        maintenance.set_email(replace(ctx, job="set-email"), {})
        terminal.show("Email works.")

    return _run(deps, terminal, "maintenance", "email", work, held=[password])


def _recovery_key(deps: Dependencies, terminal: Terminal) -> int:
    instance = backups.installed_instance(deps.paths)
    if instance is None:
        raise refused("not_installed")

    def work(ctx: Context) -> None:
        step = ctx.step(1, "key")
        with backups.runner_idle(ctx, step, instance):
            _show_recovery_key(ctx, step, terminal)
        terminal.show("The earlier recovery key does not work any more.")

    return _run(deps, terminal, "maintenance", "recovery-key", work)


def _tick(deps: Dependencies, terminal: Terminal) -> int:
    """One pass of the backup runner; it backs up only when the schedule in the app says so."""
    if backups.installed_instance(deps.paths) is None:
        return 0

    def work(ctx: Context) -> None:
        paths, step = ctx.paths, ctx.step(1, "runner")
        created = backups.container_created(ctx, step)
        if created is not None:
            if deps.clock() - created <= timedelta(seconds=backups.RUNNER_SECONDS):
                raise refused("runner_busy")
            backups.remove_container(ctx, step)
        tail = [
            str(paths.bundle_root / "backend/operations/backup_runner.py"), "run",
            "--backup-config", str(backups.config_path(paths)),
            "--state-directory", str(backups.runner_state(paths)),
        ]  # fmt: skip
        image = str((journal.load(paths) or {})["server_image"])
        argv = backups.container_argv(ctx, image, tail)
        result = ctx.runner.run(step, argv, timeout=backups.RUNNER_SECONDS)
        if result.returncode is None:
            backups.remove_container(ctx, step)
        output = json_tail(result.text())
        found = str(output.get("state") or output.get("code") or "unknown")
        if not result.ok:
            raise failed("backup_runner_failed", runner=found)
        ctx.keep_log = found != "idle"

    return _run(deps, terminal, "backup", "tick", work)


def _status(deps: Dependencies, terminal: Terminal) -> int:
    paths, log = deps.paths, NullLog(Redactor(*load_held(deps.paths)))
    project = str((journal.load(paths) or {}).get("project") or "")
    if not project or not (paths.etc / "provider.env").is_file():
        raise refused("not_installed")
    ctx = Context(deps, "status", "", log, deps.make_runner(log), log.redact, deps.clock())
    found = compose.states(ctx, "status", project) or {}
    services = (*compose.PROVIDER_SERVICES, *compose.APP_SERVICES)
    for name in services:
        state, health, _ = found.get(name, ("absent", "", 0))
        terminal.show(f"{name:10} {state} {health}".rstrip())
    usage = ["docker", "stats", "--no-stream", "--format", "{{.Name}}  {{.MemUsage}}  {{.CPUPerc}}"]
    terminal.show(ctx.runner.run("status", usage, timeout=60).text().rstrip())
    memory = (paths.proc / "meminfo").read_text()
    for name in ("MemTotal", "MemAvailable", "SwapTotal", "SwapFree"):
        if match := re.search(rf"^{name}:\s+(\d+) kB", memory, re.M):
            terminal.show(f"{name:13} {int(match.group(1)) // 1024} MiB")
    terminal.show(f"Free disk     {deps.disk_free(paths.state) // 1024**3} GiB")
    ready = all(compose._ready(found.get(name, ("", "", 0))) for name in services)
    terminal.show("Status: ready" if ready else "Status: NOT READY")
    return 0 if ready else FAILED


def _installed_state(paths: Paths) -> tuple[str, str]:
    state = journal.load(paths)
    project = str((state or {}).get("project") or "")
    image = str((state or {}).get("server_image") or "")
    if state is None or not journal.done(state, 13) or not project or not image:
        raise refused("not_installed")
    if not (paths.etc / "app.env").is_file():
        raise refused("not_installed")
    return project, image


def _safe_code(value: Any, fallback: str) -> str:
    return value if isinstance(value, str) and re.fullmatch(r"[a-z0-9_]{1,64}", value) else fallback


def _container_argv(
    ctx: Context,
    project: str,
    image: str,
    *tail: str,
    root: bool = False,
    env_names: Sequence[str] = (),
) -> list[str]:
    profile = install.ONE_SHOT_ROOT if root else invitation.ONE_SHOT
    forwarded = [item for name in env_names for item in ("--env", name)]
    return [
        "docker", "run", "--rm", "--pull", "never",
        "--network", f"{project}_provider",
        "--env-file", str(ctx.paths.etc / "app.env"),
        *forwarded,
        "--env", f"SLATEOPS_RUN_ID={ctx.run_id}",
        *profile,
        "--entrypoint", "python", image, *tail,
    ]  # fmt: skip


def _has_deployment_mode(path: Path, mode: str) -> bool:
    return install.literal_lines(path).get("DEPLOYMENT_MODE") == mode


def _with_deployment_mode(data: bytes, mode: str) -> bytes:
    lines = data.decode("utf-8").splitlines()
    out: list[str] = []
    replaced = False
    for line in lines:
        if line.startswith("DEPLOYMENT_MODE="):
            if not replaced:
                out.append(f"DEPLOYMENT_MODE={mode}")
                replaced = True
        else:
            out.append(line)
    if not replaced:
        out.append(f"DEPLOYMENT_MODE={mode}")
    return ("\n".join(out) + "\n").encode("utf-8")


def _write_preserving(
    ctx: Context, path: Path, data: bytes, *, meta: os.stat_result | None = None
) -> None:
    if path.is_symlink():
        raise failed("unsafe_path")
    target_meta = meta if meta is not None else path.lstat()
    if not stat.S_ISREG(target_meta.st_mode):
        raise failed("unsafe_path")
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temporary.unlink(missing_ok=True)
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(descriptor, "wb") as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        os.chmod(temporary, stat.S_IMODE(target_meta.st_mode))
        ctx.deps.chown(temporary, target_meta.st_uid, target_meta.st_gid)
        os.replace(temporary, path)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    directory = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def _api_ready(ctx: Context, step: str, project: str) -> bool:
    found = compose.states(ctx, step, project) or {}
    return compose._ready(found.get("api", ("", "", 0))) and (
        compose.api_read(ctx, step, project, "/api/ready")[0] == 200
    )


def _restart_api(ctx: Context, step: str, project: str) -> None:
    compose.up(ctx, step, project, ("api",), deps=False, recreate=True)
    compose.wait_healthy(ctx, step, project, ("api",))
    compose.wait_api_ready(ctx, step, project)


def _separate(deps: Dependencies, terminal: Terminal) -> int:
    project, image = _installed_state(deps.paths)
    email = terminal.ask("New owner email: ").strip()
    if not _valid("admin_email", email):
        raise refused("invalid_input")
    app_env = deps.paths.etc / "app.env"
    backup = app_env.with_name("app.env.before-cloud")

    def run_backend(
        ctx: Context, step: str, mode_flag: str
    ) -> tuple[bool, int | None, dict[str, Any]]:
        argv = _container_argv(
            ctx,
            project,
            image,
            "operations/separate_server_admin.py",
            mode_flag,
            "--json",
            env_names=("NEW_OWNER_EMAIL",),
        )
        result = ctx.runner.run(
            step,
            argv,
            timeout=invitation.TIMEOUT_SECONDS,
            extra_env={"NEW_OWNER_EMAIL": email},
        )
        return result.ok, result.returncode, json_tail(result.text())

    def work(ctx: Context) -> None:
        ok, returncode, output = run_backend(ctx, ctx.step(1, "check"), "--check")
        if returncode == REFUSED:
            raise refused(_safe_code(output.get("code"), "separation_refused"))
        if not ok:
            raise failed(_safe_code(output.get("code"), "separation_failed"))
        status = output.get("result")
        if status == "already_separated":
            if _has_deployment_mode(app_env, "cloud") and not backup.exists():
                if _api_ready(ctx, ctx.step(1, "check"), project):
                    terminal.show("Already separated and in cloud mode.")
                    return
                terminal.show("Already separated. Finishing the cloud mode restart.")
            elif not _has_deployment_mode(app_env, "cloud"):
                terminal.show("Already separated.")
                if terminal.ask("Type yes to switch to cloud mode: ").strip() != "yes":
                    raise refused("cancelled")
            else:
                terminal.show("Already separated. Finishing the cloud mode restart.")
        elif status == "ready":
            orgs = output.get("organizations")
            org_text = (
                ", ".join(escape_controls(str(item)) for item in orgs)
                if isinstance(orgs, list) and orgs
                else "none"
            )
            admin_name = escape_controls(str(output.get("server_admin_username", "")))
            owner_name = escape_controls(str(output.get("new_owner_username", "")))
            terminal.show(f"Server admin: {admin_name}")
            terminal.show(f"New owner: {owner_name}")
            terminal.show(f"Organizations: {org_text}")
            terminal.show(
                f"Transfers: {output.get('transferred_organizations', 0)}, "
                f"memberships removed: {output.get('removed_memberships', 0)}, "
                f"active sessions ended: {output.get('active_sessions', 0)}"
            )
            if terminal.ask("Type yes to separate and switch to cloud mode: ").strip() != "yes":
                raise refused("cancelled")
        else:
            raise failed("separation_failed")

        with backups.runner_idle(ctx, ctx.step(2, "runner"), project):
            if status == "ready":
                ok, returncode, confirmed = run_backend(ctx, ctx.step(2, "separate"), "--confirm")
                if returncode == REFUSED:
                    raise refused(_safe_code(confirmed.get("code"), "separation_refused"))
                if not ok or confirmed.get("result") not in ("separated", "already_separated"):
                    raise failed(_safe_code(confirmed.get("code"), "separation_failed"))
                terminal.show("Separated.")

            original: bytes | None = None
            if not _has_deployment_mode(app_env, "cloud"):
                meta = app_env.lstat()
                if app_env.is_symlink() or not stat.S_ISREG(meta.st_mode):
                    raise failed("unsafe_path")
                original = app_env.read_bytes()
                _write_preserving(ctx, backup, original, meta=meta)
                _write_preserving(
                    ctx, app_env, _with_deployment_mode(original, "cloud"), meta=meta
                )
            elif backup.exists():
                original = backup.read_bytes()

            try:
                _restart_api(ctx, ctx.step(3, "api"), project)
            except JobError:
                if original is not None:
                    _write_preserving(ctx, app_env, original)
                    backup.unlink(missing_ok=True)
                    terminal.show("API did not become ready. Restored the previous app.env.")
                    try:
                        _restart_api(ctx, ctx.step(4, "rollback"), project)
                    except JobError:
                        terminal.show("Warning: API did not become ready after restoring app.env.")
                raise failed("cloud_start_failed") from None
            backup.unlink(missing_ok=True)
            terminal.show("Switched to cloud mode. API is ready.")

    return _run(deps, terminal, "maintenance", "separate", work, held=[email])


def _recover_admin(deps: Dependencies, terminal: Terminal) -> int:
    project, image = _installed_state(deps.paths)

    def work(ctx: Context) -> None:
        argv = _container_argv(
            ctx, project, image, "operations/recover_server_admin.py", root=True
        )
        result = ctx.runner.run(ctx.step(1, "recover"), argv, timeout=invitation.TIMEOUT_SECONDS)
        if not result.ok:
            raise failed("recover_failed")
        terminal.show(
            "Recovery email requested. All sessions were ended and two-step devices were removed.\n"
            "Open the recovery email, choose a new password, then turn on two-step sign-in."
        )

    return _run(deps, terminal, "maintenance", "recover-admin", work)


COMMANDS: dict[str, Callable[[Dependencies, Terminal], int]] = {
    "install": _install,
    "email": _email,
    "recovery-key": _recovery_key,
    "separate": _separate,
    "recover-admin": _recover_admin,
    "status": _status,
    "tick": _tick,
}


def _public_https(deps: Dependencies) -> Dependencies:
    """The engine checks HTTPS against its local authority; this server uses public ones."""
    get = deps.https_get
    return replace(
        deps, https_get=lambda host, path, _root, timeout: get(host, path, SYSTEM_ROOTS, timeout)
    )


def main(
    argv: Sequence[str],
    *,
    deps: Dependencies | None = None,
    ask: Callable[[str], str] = input,
    secret: Callable[[str], str] = getpass.getpass,
    show: Callable[[str], None] = print,
) -> int:
    command = COMMANDS.get(argv[0]) if len(argv) == 1 else None
    if command is None:
        show(USAGE)
        return REFUSED
    if deps is None:
        if os.geteuid() != 0:
            show(f"Run this command with sudo.\n{USAGE}")
            return REFUSED
        deps = Dependencies(paths=CloudPaths())
    terminal = Terminal(ask, secret, show)
    try:
        return command(_public_https(deps), terminal)
    except JobError as error:
        _show_error(terminal, error)
        return error.exit_code
    except (KeyboardInterrupt, EOFError):
        show("\nStopped. Run the same command again to continue.")
        return FAILED
