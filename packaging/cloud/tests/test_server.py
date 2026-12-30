"""The cloud server commands (docs/plans/cloud-one-server.md S3), on the engine's fake host."""

from __future__ import annotations

import json
import socket
import threading
from collections.abc import Callable, Iterator
from dataclasses import fields
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import pytest
from engine import install, journal, smtp
from engine.core import Paths
from engine.runner import ENVIRONMENT, Result
from engine.tests.helpers import deps, log_text, make_paths
from engine.tests.test_install import Killed, World

from cloud import server

HOST = "pilot.example.com"
EMAIL = "owner" + "@example.com"
PASSWORD = "Pilot owner " + 'pa$$ "q" #x'
ANSWERS = [HOST, EMAIL, "pilotowner"]
LEGACY_ANSWERS = {
    "public_host": HOST,
    "business_name": "Pilot Company",
    "slug": "pilot-company",
    "time_zone": "Asia/Singapore",
    "admin_email": EMAIL,
    "admin_username": "pilotowner",
}
GIB = 1024**2  # /proc/meminfo counts in KiB


class Terminal:
    """The owner's terminal: scripted answers, and everything that was printed."""

    def __init__(self, answers: list[str], secrets: list[str]) -> None:
        self.answers, self.secrets, self.printed = list(answers), list(secrets), ""

    def ask(self, question: str) -> str:
        assert self.answers, f"unexpected question: {question}"
        return self.answers.pop(0)

    def secret(self, question: str) -> str:
        assert self.secrets, f"unexpected question: {question}"
        return self.secrets.pop(0)

    def show(self, text: str) -> None:
        self.printed += text + "\n"


class Server:
    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        base = make_paths(root)
        values = {item.name: getattr(base, item.name) for item in fields(Paths)}
        values["engine_home"] = server.ROOT / "packaging/engine"
        self.paths = server.CloudPaths(**values)
        self.world = World(self.paths)
        self.world.host.mounted = "server disk"  # the fake needs a repository place to back up
        self.version = "0.1.0-rc.9"
        self.here: str | None = None  # a refusal reason of the address check
        self.memory(1.9)
        bundle = root / "ca-certificates.crt"
        bundle.write_text("system roots")
        monkeypatch.setattr(server, "SYSTEM_ROOTS", bundle)
        monkeypatch.setattr(server, "checkout_version", lambda: self.version)
        monkeypatch.setattr(server, "address_problem", lambda host: self.here)

    def memory(self, gib: float) -> None:
        (self.paths.proc / "meminfo").write_text(f"MemTotal:       {int(gib * GIB)} kB\n")

    def run(self, command: str, terminal: Terminal | None = None) -> tuple[int, Terminal]:
        terminal = terminal or Terminal([], [])
        dependencies = deps(
            self.paths,
            make_runner=self.world.runner,
            docker_api=self.world.docker_api,
            https_get=self.world.https_get,
            chown=self.world.chown,
        )
        code = server.main(
            [command],
            deps=dependencies,
            ask=terminal.ask,
            secret=terminal.secret,
            show=terminal.show,
        )
        return code, terminal

    def install(self) -> tuple[int, Terminal]:
        return self.run("install", Terminal(ANSWERS, [PASSWORD, PASSWORD]))

    def env(self, name: str) -> dict[str, str]:
        lines = (self.paths.etc / name).read_text().splitlines()
        return dict(line.split("=", 1) for line in lines if line and not line.startswith("#"))


@pytest.fixture
def machine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Server:
    return Server(tmp_path, monkeypatch)


def test_install_starts_the_system_behind_a_public_certificate(machine: Server) -> None:
    code, terminal = machine.install()

    assert code == 0, terminal.printed
    assert machine.world.started == {"db", "auth", "storage", "realtime", "api-gw", "api", "caddy"}
    provider, app = machine.env("provider.env"), machine.env("app.env")
    assert provider["SLATEOPS_SERVER_IMAGE"] == "ghcr.io/jayeuse/slateops-server:0.1.0-rc.9"
    assert provider["SITE_URL"] == app["PUBLIC_ORIGIN"] == f"https://{HOST}"
    caddyfile = (machine.paths.etc / "Caddyfile").read_text()
    assert f"https://{HOST}:443 {{" in caddyfile
    assert "issuer acme" in caddyfile
    assert ("Caddyfile", 1000, 1000) in [
        (name.strip(".").removesuffix(".new"), uid, gid) for name, uid, gid in machine.world.chowns
    ]
    assert not list((machine.paths.etc / "tls").iterdir())  # no local authority
    assert f"https://{HOST}" in terminal.printed


def test_install_sets_up_a_working_backup_and_shows_the_recovery_key_once(machine: Server) -> None:
    _, terminal = machine.install()

    config = json.loads((machine.paths.etc / "backup.json").read_text())
    assert config["compose_root"] == str(server.ROOT / "infra/supabase")
    assert config["compose_layout"] == "installer"
    assert machine.world.host.snapshots == 1
    assert machine.world.host.enabled[-1] == "enable --now slateops-runner.timer"
    unit = (machine.paths.systemd / "slateops-runner.service.d/cloud.conf").read_text()
    # The empty line removes the engine's own command, which a drop-in would only add to.
    command = server.ROOT / "packaging/cloud/slateops-cloud"
    assert unit == f"[Service]\nExecStart=\nExecStart={command} tick\n"
    assert command.stat().st_mode & 0o111
    timer = (machine.paths.systemd / "slateops-runner.timer.d/cloud.conf").read_text()
    assert timer == "[Timer]\nOnCalendar=\nOnCalendar=*-*-* *:00/4:00\n"
    recovery = [key for key in machine.world.host.keys().values() if key in terminal.printed]
    assert len(recovery) == 1
    assert recovery[0] not in log_text(machine.paths)


def test_secrets_stay_out_of_arguments_logs_and_the_child_environment(machine: Server) -> None:
    _, terminal = machine.install()

    assert machine.world.admin_stdin == [PASSWORD.encode() + b"\n"]
    generated = [
        value for name, value in machine.env("app.env").items() if name.endswith(("_KEY", "_URL"))
    ]
    assert generated
    seen = "\n".join([
        log_text(machine.paths),
        *(" ".join(argv) for argv in machine.world.calls),
        *(str(set(env.items()) - set(ENVIRONMENT.items())) for env in machine.world.environments),
    ])  # fmt: skip
    for value in (PASSWORD, *generated):
        assert value not in seen
        assert value not in terminal.printed
    assert EMAIL not in log_text(machine.paths)


@pytest.mark.parametrize(
    ("gib", "shared_buffers", "slots"),
    [(1.9, "256MB", "2"), (3.8, "512MB", "2"), (15.5, None, None)],
)
def test_the_memory_settings_follow_the_server_size(
    machine: Server, gib: float, shared_buffers: str | None, slots: str | None
) -> None:
    machine.memory(gib)

    machine.install()

    assert machine.env("provider.env").get("POSTGRES_SHARED_BUFFERS") == shared_buffers
    assert machine.env("app.env").get("FILE_PROCESSING_SLOTS") == slots


def test_a_second_install_changes_nothing_and_asks_nothing(machine: Server) -> None:
    machine.install()
    before = (len(machine.world.calls), (machine.paths.etc / "provider.env").read_bytes())

    code, _ = machine.run("install")

    assert code == 0
    assert (len(machine.world.calls), (machine.paths.etc / "provider.env").read_bytes()) == before


@pytest.mark.parametrize("after", [False, True])
def test_an_install_stopped_at_any_command_completes_on_the_next_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, after: bool
) -> None:
    whole = Server(tmp_path / "whole", monkeypatch)
    whole.install()
    assert len(whole.world.calls) > 30
    for number in range(1, len(whole.world.calls) + 1):
        machine = Server(tmp_path / f"stop-{number}", monkeypatch)
        machine.world.kill_at, machine.world.kill_after = number, after
        with pytest.raises(Killed):
            machine.install()
        if journal.done(journal.load(machine.paths) or {}, 5):  # the secrets are in the env files
            for name in (install.GENERATED, install.RESTIC):
                assert not (machine.paths.new / name).exists(), number

        # A resumed run asks only for the password, and only before the account exists.
        code, terminal = machine.run("install", Terminal([], [PASSWORD, PASSWORD]))

        assert code == 0, (number, terminal.printed)
        provider, app = machine.env("provider.env"), machine.env("app.env")
        assert provider["SUPABASE_SECRET_KEY"] == app["SUPABASE_SECRET_KEY"], number
        assert provider["POSTGRES_SHARED_BUFFERS"] == "256MB", number
        assert len(machine.world.volume_creations) == 2, number  # one set of data volumes
        assert machine.world.started >= {"api", "caddy"}, number


def test_install_refuses_an_address_that_does_not_point_here(machine: Server) -> None:
    machine.here = "pilot.example.com points to 203.0.113.9, this server is 203.0.113.7"

    code, terminal = machine.run("install", Terminal(ANSWERS, []))

    assert code == 2
    assert "203.0.113.9" in terminal.printed
    assert not machine.paths.etc.exists()
    assert machine.world.calls == []


def test_install_asks_again_after_a_wrong_answer(machine: Server) -> None:
    answers = [
        "", f"https://{HOST}", "Pilot.Example.com", "frontdesk.local", HOST,
        "not-an-email", EMAIL, "no spaces", "pilotowner",
    ]  # fmt: skip

    passwords = ["short", "x", PASSWORD, "different", PASSWORD, PASSWORD]

    code, terminal = machine.run("install", Terminal(answers, passwords))

    assert code == 0
    assert terminal.printed.count("Use a public name in lowercase, without https://.") == 4


def test_a_resumed_install_refuses_another_release(machine: Server) -> None:
    machine.world.kill_at = 5
    with pytest.raises(Killed):
        machine.install()
    machine.version = "0.1.0-rc.10"

    code, terminal = machine.run("install")

    assert code == 2
    assert "version_mismatch" in terminal.printed


def test_a_failed_pull_names_the_registry_sign_in(
    machine: Server, monkeypatch: pytest.MonkeyPatch
) -> None:
    answer: Callable[..., Any] = machine.world.answer

    def refuse(argv: list[str], *rest: Any) -> Any:
        found = answer(argv, *rest)
        return Result(1, b"", b"denied") if argv[:2] == ["docker", "pull"] else found

    monkeypatch.setattr(machine.world, "answer", refuse)

    code, terminal = machine.install()

    assert code == 3
    assert "docker login ghcr.io" in terminal.printed


def test_email_is_tested_then_applied(machine: Server, monkeypatch: pytest.MonkeyPatch) -> None:
    machine.install()
    sent: list[dict[str, Any]] = []
    monkeypatch.setattr(smtp, "_send", lambda ctx, request: sent.append(request))

    code, terminal = machine.run(
        "email", Terminal(["", "", "slateops" + "@example.com", ""], ["abcd efgh ijkl mnop"])
    )

    assert code == 0, terminal.printed
    assert [(item["host"], item["port"], item["admin_email"]) for item in sent] == [
        ("smtp.gmail.com", 587, EMAIL)
    ]
    provider = machine.env("provider.env")
    # Google shows the app password in four groups; the spaces are not part of it.
    assert provider["SMTP_PASS"] == '"abcdefghijklmnop"'
    assert provider["SMTP_HOST"] == "smtp.gmail.com"
    assert "abcdefghijklmnop" not in log_text(machine.paths)


def test_a_tick_runs_the_backup_runner_and_keeps_no_log_when_idle(machine: Server) -> None:
    machine.install()
    logs = {path.name for path in (machine.paths.logs).rglob("*")}

    code, _ = machine.run("tick")

    assert code == 0
    runner = [argv for argv in machine.world.calls if "slateops-runner" in argv and "run" in argv]
    assert runner[-1][-6:] == [
        f"{server.ROOT}/backend/operations/backup_runner.py", "run",
        "--backup-config", str(machine.paths.etc / "backup.json"),
        "--state-directory", str(machine.paths.state / "runner"),
    ]  # fmt: skip
    assert {path.name for path in (machine.paths.logs).rglob("*")} - logs <= {"backup"}


def test_a_failed_backup_tick_fails_and_keeps_its_log(machine: Server) -> None:
    machine.install()
    machine.world.host.runner_result = Result(3, b'{"state": "failed"}\n', b"")

    code, terminal = machine.run("tick")

    assert code == 3
    assert "failed" in terminal.printed
    assert list((machine.paths.logs / "backup").glob("*/engine.log"))


def test_a_tick_before_the_install_does_nothing(machine: Server) -> None:
    code, _ = machine.run("tick")

    assert code == 0
    assert machine.world.calls == []


def test_a_tick_removes_a_runner_that_an_earlier_tick_left(machine: Server) -> None:
    machine.install()
    machine.world.host.container = machine.world.host.now
    young, _ = machine.run("tick")
    machine.world.host.age_container(3 * 3600)

    old, _ = machine.run("tick")

    assert (young, old) == (2, 0)
    assert machine.world.host.container is None


def test_a_new_recovery_key_replaces_the_first_one(machine: Server) -> None:
    _, first = machine.install()

    code, second = machine.run("recovery-key")

    assert code == 0
    keys = set(machine.world.host.keys().values())
    assert not any(key in first.printed for key in keys)
    assert sum(key in second.printed for key in keys) == 1


def test_status_reports_a_stopped_service(machine: Server) -> None:
    machine.install()
    ready, terminal = machine.run("status")
    assert (ready, "Status: ready" in terminal.printed) == (0, True)
    machine.world.started.discard("api")

    code, terminal = machine.run("status")

    assert code == 3
    assert "api        absent" in terminal.printed
    assert "Status: NOT READY" in terminal.printed


class Metadata(BaseHTTPRequestHandler):
    """The EC2 instance metadata service, version 2: no token, no answer."""

    def _answer(self, code: int, body: bytes = b"") -> None:
        self.send_response(code)
        self.end_headers()
        self.wfile.write(body)

    def do_PUT(self) -> None:
        known = self.path == "/latest/api/token" and self.headers[
            "X-aws-ec2-metadata-token-ttl-seconds"
        ]
        self._answer(200, b"token") if known else self._answer(400)

    def do_GET(self) -> None:
        known = self.headers["X-aws-ec2-metadata-token"] == "token"
        known = known and self.path == "/latest/meta-data/public-ipv4"
        self._answer(200, b"203.0.113.7") if known else self._answer(401)

    def log_message(self, format: str, *args: Any) -> None:
        pass


@pytest.fixture
def metadata(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    with HTTPServer(("127.0.0.1", 0), Metadata) as service:
        threading.Thread(target=service.serve_forever, daemon=True).start()
        monkeypatch.setattr(server, "METADATA", f"http://127.0.0.1:{service.server_port}/latest")
        yield
        service.shutdown()


@pytest.mark.parametrize(
    ("addresses", "problem"),
    [
        (["203.0.113.7"], None),
        (["203.0.113.9"], "points to 203.0.113.9, this server is 203.0.113.7"),
        # Let's Encrypt prefers IPv6, so a leftover record breaks the certificate.
        (["203.0.113.7", "2001:db8::1"], "points to 2001:db8::1, 203.0.113.7"),
        ([], "has no IP address"),
    ],
)
def test_the_address_must_point_only_to_this_server(
    metadata: None, monkeypatch: pytest.MonkeyPatch, addresses: list[str], problem: str | None
) -> None:
    real: Callable[..., list[Any]] = socket.getaddrinfo

    def resolve(host: str, *rest: Any, **options: Any) -> list[Any]:
        if host != HOST:
            return real(host, *rest, **options)
        if not addresses:
            raise socket.gaierror
        return [(0, 0, 0, "", (address, 443)) for address in addresses]

    monkeypatch.setattr(socket, "getaddrinfo", resolve)

    found = server.address_problem(HOST)

    assert found is None if problem is None else problem in (found or "")


def test_the_address_check_is_skipped_outside_ec2(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(server, "METADATA", "http://127.0.0.1:9/latest")

    assert server.address_problem("unknown.example.com") is None


def test_cloud_install_writes_cloud_mode_and_omits_org_arguments(machine: Server) -> None:
    # Catches installing a new cloud server in on-premise mode or passing org bootstrap flags.
    code, terminal = machine.install()

    assert code == 0, terminal.printed
    assert machine.env("app.env")["DEPLOYMENT_MODE"] == "cloud"
    stored = json.loads(machine.paths.answers.read_text())
    assert set(stored) == {"public_host", "admin_email", "admin_username"}
    [bootstrap_call] = [
        argv for argv in machine.world.calls if "operations/bootstrap_admin.py" in argv
    ]
    assert not any(arg.startswith(("--name", "--slug", "--time-zone")) for arg in bootstrap_call)


def test_email_defaults_sender_name_to_slate_operations_and_keeps_legacy_answers_working(
    machine: Server, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Catches failing on old pilot answers or defaulting sender name to a business name (R18).
    machine.install()
    machine.paths.answers.write_text(json.dumps(LEGACY_ANSWERS))
    sent: list[dict[str, Any]] = []
    monkeypatch.setattr(smtp, "_send", lambda ctx, request: sent.append(request))

    code, terminal = machine.run(
        "email", Terminal(["", "", "slateops" + "@example.com", ""], ["abcd efgh ijkl mnop"])
    )

    assert code == 0, terminal.printed
    assert sent[0]["sender_name"] == "Slate Operations"
    assert sent[0]["admin_email"] == EMAIL


def test_separate_checks_confirms_rewrites_mode_and_restarts_api(
    machine: Server, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Catches skipping confirmation, failing to preserve mode, or failing to recreate api.
    machine.install()
    app_env = machine.paths.etc / "app.env"
    original_text = app_env.read_text().replace("DEPLOYMENT_MODE=cloud\n", "")
    app_env.write_text(original_text)
    app_env.chmod(0o600)
    new_owner = "owner2" + "@example.com"
    seen: list[list[str]] = []
    real_answer = machine.world.answer

    def answer(argv: list[str], *rest: Any) -> Any:
        if "operations/separate_server_admin.py" in argv:
            seen.append(argv)
            if "--check" in argv:
                payload = {
                    "result": "ready",
                    "server_admin_username": "pilotowner",
                    "new_owner_username": "alice",
                    "organizations": ["Pilot Company"],
                    "transferred_organizations": 1,
                    "removed_memberships": 1,
                    "active_sessions": 2,
                }
                return Result(0, (json.dumps(payload) + "\n").encode(), b"")
            return Result(0, b'{"result":"separated"}\n', b"")
        return real_answer(argv, *rest)

    monkeypatch.setattr(machine.world, "answer", answer)

    code, terminal = machine.run("separate", Terminal([new_owner, "yes"], []))

    assert code == 0, terminal.printed
    assert any("--check" in argv for argv in seen)
    assert any("--confirm" in argv for argv in seen)
    assert "pilotowner" in terminal.printed
    assert "alice" in terminal.printed
    assert "Pilot Company" in terminal.printed
    assert new_owner not in log_text(machine.paths)
    assert machine.env("app.env")["DEPLOYMENT_MODE"] == "cloud"
    assert (app_env.stat().st_mode & 0o777) == 0o600
    assert not app_env.with_name("app.env.before-cloud").exists()
    recreates = [
        argv for argv in machine.world.calls
        if "--force-recreate" in argv and argv[-1] == "api"
    ]
    assert recreates


def test_separate_rolls_back_app_env_when_api_does_not_become_ready(
    machine: Server, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Catches leaving DEPLOYMENT_MODE=cloud in app.env after a failed api restart (S-5).
    machine.install()
    app_env = machine.paths.etc / "app.env"
    original_bytes = app_env.read_text().replace("DEPLOYMENT_MODE=cloud\n", "").encode()
    app_env.write_bytes(original_bytes)
    new_owner = "owner2" + "@example.com"
    real_answer = machine.world.answer
    first_recreate = True
    failed_recreates: list[list[str]] = []

    def answer(argv: list[str], *rest: Any) -> Any:
        nonlocal first_recreate
        if "operations/separate_server_admin.py" in argv:
            if "--check" in argv:
                payload = {
                    "result": "ready",
                    "server_admin_username": "pilotowner",
                    "new_owner_username": "alice",
                    "organizations": ["Pilot Company"],
                    "transferred_organizations": 1,
                    "removed_memberships": 1,
                    "active_sessions": 0,
                }
                return Result(0, (json.dumps(payload) + "\n").encode(), b"")
            return Result(0, b'{"result":"separated"}\n', b"")
        if "--force-recreate" in argv and argv[-1] == "api" and first_recreate:
            first_recreate = False
            failed_recreates.append(argv)
            return Result(1, b"", b"boom")
        return real_answer(argv, *rest)

    monkeypatch.setattr(machine.world, "answer", answer)

    code, terminal = machine.run("separate", Terminal([new_owner, "yes"], []))

    assert code == 3
    assert app_env.read_bytes() == original_bytes
    assert not app_env.with_name("app.env.before-cloud").exists()
    assert "Restored the previous app.env" in terminal.printed
    recreates = [
        argv for argv in machine.world.calls
        if "--force-recreate" in argv and argv[-1] == "api"
    ]
    assert len(failed_recreates) == 1
    assert len(recreates) == 1


def test_separate_cancelled_changes_nothing(
    machine: Server, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Catches mutating the database or app.env when the operator does not type yes.
    machine.install()
    app_env = machine.paths.etc / "app.env"
    original_bytes = app_env.read_text().replace("DEPLOYMENT_MODE=cloud\n", "").encode()
    app_env.write_bytes(original_bytes)
    real_answer = machine.world.answer

    def answer(argv: list[str], *rest: Any) -> Any:
        if "operations/separate_server_admin.py" in argv:
            assert "--confirm" not in argv
            payload = {
                "result": "ready",
                "server_admin_username": "pilotowner",
                "new_owner_username": "alice",
                "organizations": ["Pilot Company"],
                "transferred_organizations": 1,
                "removed_memberships": 1,
                "active_sessions": 0,
            }
            return Result(0, (json.dumps(payload) + "\n").encode(), b"")
        return real_answer(argv, *rest)

    monkeypatch.setattr(machine.world, "answer", answer)

    code, _ = machine.run("separate", Terminal(["owner2" + "@example.com", "no"], []))

    assert code == 2
    assert app_env.read_bytes() == original_bytes


def test_recover_admin_runs_as_root_in_container_and_prints_next_steps(machine: Server) -> None:
    # Catches running recover_server_admin.py non-root (refused by is_elevated()).
    machine.install()

    code, terminal = machine.run("recover-admin")

    assert code == 0, terminal.printed
    [recover_call] = [
        argv for argv in machine.world.calls if "operations/recover_server_admin.py" in argv
    ]
    assert recover_call[recover_call.index("--user") + 1] == "0:0"
    assert recover_call[recover_call.index("--env-file") + 1] == str(machine.paths.etc / "app.env")
    assert "two-step sign-in" in terminal.printed
    assert "recovery email" in terminal.printed.lower()


def test_separate_resumes_after_db_separated_and_no_ops_when_already_cloud(
    machine: Server, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Catches failing to finish app.env switch after a stopped run, or restarting unnecessarily.
    machine.install()
    app_env = machine.paths.etc / "app.env"
    new_owner = "owner2" + "@example.com"
    real_answer = machine.world.answer

    def answer(argv: list[str], *rest: Any) -> Any:
        if "operations/separate_server_admin.py" in argv:
            return Result(0, b'{"result":"already_separated"}\n', b"")
        return real_answer(argv, *rest)

    monkeypatch.setattr(machine.world, "answer", answer)

    code, terminal = machine.run("separate", Terminal([new_owner], []))
    assert code == 0, terminal.printed
    assert "Already separated and in cloud mode." in terminal.printed
    assert not any("--force-recreate" in argv for argv in machine.world.calls)

    app_env.write_text(app_env.read_text().replace("DEPLOYMENT_MODE=cloud\n", ""))
    code, terminal = machine.run("separate", Terminal([new_owner, "yes"], []))
    assert code == 0, terminal.printed
    assert machine.env("app.env")["DEPLOYMENT_MODE"] == "cloud"
    assert any("--force-recreate" in argv and argv[-1] == "api" for argv in machine.world.calls)


def test_separate_passes_email_via_env_and_escapes_database_names(
    machine: Server, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: email is passed as a process argument or DB control chars hit terminal (X6, X7).
    machine.install()
    app_env = machine.paths.etc / "app.env"
    app_env.write_text(app_env.read_text().replace("DEPLOYMENT_MODE=cloud\n", ""))
    new_owner = "owner2" + "@example.com"
    seen_calls: list[tuple[list[str], dict[str, str]]] = []
    real_answer = machine.world.answer

    def answer(argv: list[str], env: dict[str, str], *rest: Any) -> Any:
        if "operations/separate_server_admin.py" in argv:
            seen_calls.append((argv, dict(env)))
            if "--check" in argv:
                payload = {
                    "result": "ready",
                    "server_admin_username": "ops\x1b[2J",
                    "new_owner_username": "alice\r",
                    "organizations": ["Bad\nOrg\x7f"],
                    "transferred_organizations": 1,
                    "removed_memberships": 1,
                    "active_sessions": 0,
                }
                return Result(0, (json.dumps(payload) + "\n").encode(), b"")
            return Result(0, b'{"result":"separated"}\n', b"")
        return real_answer(argv, env, *rest)

    monkeypatch.setattr(machine.world, "answer", answer)

    code, terminal = machine.run("separate", Terminal([new_owner, "yes"], []))

    assert code == 0, terminal.printed
    assert len(seen_calls) == 2
    for argv, env in seen_calls:
        assert not any(new_owner in arg for arg in argv)
        assert not any(arg.startswith("--new-owner-email") for arg in argv)
        assert ["--env", "NEW_OWNER_EMAIL"] == [
            argv[idx : idx + 2][0:2]
            for idx in range(len(argv) - 1)
            if argv[idx] == "--env" and argv[idx + 1] == "NEW_OWNER_EMAIL"
        ][0]
        assert env.get("NEW_OWNER_EMAIL") == new_owner
    assert "\x1b" not in terminal.printed
    assert "\x7f" not in terminal.printed
    assert "\r" not in terminal.printed
    assert r"ops\x1b[2J" in terminal.printed
    assert r"alice\x0d" in terminal.printed
    assert r"Bad\x0aOrg\x7f" in terminal.printed


@pytest.mark.parametrize(
    ("lines", "expected"),
    [
        ("DEPLOYMENT_MODE=cloud\nDEPLOYMENT_MODE=on_premise\n", False),
        ("DEPLOYMENT_MODE=on_premise\nDEPLOYMENT_MODE=cloud\n", True),
        ("DEPLOYMENT_MODE=cloud\n", True),
    ],
)
def test_has_deployment_mode_uses_last_line(tmp_path: Path, lines: str, expected: bool) -> None:
    # Break: _has_deployment_mode reads the first line instead of the last like Docker (X8).
    env_file = tmp_path / "app.env"
    env_file.write_text(lines, encoding="utf-8")
    assert server._has_deployment_mode(env_file, "cloud") is expected


def test_separate_restarts_api_when_already_cloud_but_api_not_ready(
    machine: Server, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: rerun ends early when API is stopped or not ready even though app.env is cloud (X8).
    machine.install()
    machine.world.started.discard("api")
    new_owner = "owner2" + "@example.com"
    real_answer = machine.world.answer

    def answer(argv: list[str], *rest: Any) -> Any:
        if "operations/separate_server_admin.py" in argv:
            return Result(0, b'{"result":"already_separated"}\n', b"")
        return real_answer(argv, *rest)

    monkeypatch.setattr(machine.world, "answer", answer)

    code, terminal = machine.run("separate", Terminal([new_owner], []))

    assert code == 0, terminal.printed
    assert any("--force-recreate" in argv and argv[-1] == "api" for argv in machine.world.calls)
    assert "Switched to cloud mode. API is ready." in terminal.printed


def test_separate_refuses_when_backup_runner_is_busy(
    machine: Server, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Break: separate modifies data, app.env or API while a backup runner runs (X9).
    machine.install()
    app_env = machine.paths.etc / "app.env"
    original_bytes = app_env.read_text().replace("DEPLOYMENT_MODE=cloud\n", "").encode()
    app_env.write_bytes(original_bytes)
    machine.world.host.container = machine.world.host.now
    new_owner = "owner2" + "@example.com"
    confirmed = False
    real_answer = machine.world.answer

    def answer(argv: list[str], *rest: Any) -> Any:
        nonlocal confirmed
        if "operations/separate_server_admin.py" in argv:
            if "--confirm" in argv:
                confirmed = True
            payload = {
                "result": "ready",
                "server_admin_username": "pilotowner",
                "new_owner_username": "alice",
                "organizations": ["Pilot Company"],
                "transferred_organizations": 1,
                "removed_memberships": 1,
                "active_sessions": 0,
            }
            return Result(0, (json.dumps(payload) + "\n").encode(), b"")
        return real_answer(argv, *rest)

    monkeypatch.setattr(machine.world, "answer", answer)

    code, terminal = machine.run("separate", Terminal([new_owner, "yes"], []))

    assert code == 2
    assert "runner_busy" in terminal.printed
    assert not confirmed
    assert app_env.read_bytes() == original_bytes
    assert not any("--force-recreate" in argv and argv[-1] == "api" for argv in machine.world.calls)
