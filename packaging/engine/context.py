"""What a job gets: its paths, run log, runner, redactor, clock and the outside clients.

``Dependencies`` holds the parts that tests replace (paths, runner, clock, sleep, TLS
context, Docker API client); ``Context`` adds the run.
"""

from __future__ import annotations

import http.client
import os
import shutil
import socket
import ssl
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import BinaryIO, TextIO

from engine.core import Paths, failed
from engine.docker_api import DockerApi
from engine.logs import RunLog, utc_now
from engine.redaction import Redactor
from engine.runner import Runner
from engine.timing import Stopwatch

RESPONSE_LIMIT = 64 * 1024


def tls_client_context(cafile: Path | None = None) -> ssl.SSLContext:
    """A verifying client context that refuses TLS older than 1.2."""
    context = ssl.create_default_context(cafile=None if cafile is None else str(cafile))
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    return context


def https_get(host: str, path: str, cafile: Path, timeout: float) -> tuple[int, bytes]:
    """GET ``https://<host><path>`` through 127.0.0.1:443 with ``host`` as the TLS server
    name and the Host header, trusting only ``cafile`` (plan 6.2 step 10, F2)."""
    context = tls_client_context(cafile)
    raw = socket.create_connection(("127.0.0.1", 443), timeout=timeout)
    try:
        wrapped = context.wrap_socket(raw, server_hostname=host)
    except BaseException:
        raw.close()
        raise
    connection = http.client.HTTPConnection(host, 443, timeout=timeout)
    connection.sock = wrapped
    try:
        connection.request("GET", path, headers={"Host": host, "Connection": "close"})
        response = connection.getresponse()
        return response.status, response.read(RESPONSE_LIMIT)
    finally:
        connection.close()


def served_certificate(host: str, cafile: Path, timeout: float) -> bytes:
    """The DER of the leaf that 127.0.0.1:443 serves for ``host``, checked against ``cafile``
    (TASK-0089: a renewal reloads Caddy when it serves another leaf than ``server.crt``)."""
    context = tls_client_context(cafile)
    raw = socket.create_connection(("127.0.0.1", 443), timeout=timeout)
    with context.wrap_socket(raw, server_hostname=host) as connection:
        return connection.getpeercert(binary_form=True) or b""


def write_binfmt(path: Path, value: str) -> None:
    """One write to a ``binfmt_misc`` entry: ``-1`` removes it, ``0`` turns it off."""
    with open(path, "w", encoding="ascii") as entry:
        entry.write(value)


@dataclass
class Dependencies:
    paths: Paths = field(default_factory=Paths)
    make_runner: Callable[[RunLog], Runner] = Runner
    clock: Callable[[], datetime] = utc_now
    monotonic: Callable[[], float] = time.monotonic
    sleep: Callable[[float], None] = time.sleep
    tls_context: Callable[[], ssl.SSLContext] = tls_client_context
    docker_api: Callable[[Path], DockerApi] = DockerApi
    disk_free: Callable[[Path], int] = lambda path: shutil.disk_usage(path).free
    chown: Callable[[Path, int, int], None] = os.chown
    https_get: Callable[[str, str, Path, float], tuple[int, bytes]] = https_get
    served_certificate: Callable[[str, Path, float], bytes] = served_certificate
    write_binfmt: Callable[[Path, str], None] = write_binfmt


@dataclass
class Context:
    deps: Dependencies
    job: str
    run_id: str
    log: RunLog
    runner: Runner
    redactor: Redactor
    started: datetime
    stdin: BinaryIO | None = None
    # Values for this run's result only, never written to a file (the recovery key, 8.3).
    outputs: dict[str, str] = field(default_factory=dict)
    # False when the job did nothing worth a log (an idle tick): its run folder is removed.
    keep_log: bool = True
    # Where ``engine.progress`` writes its lines: the job's standard error (TASK-0097 W14-D5).
    progress: TextIO | None = None
    timer: Stopwatch = field(default_factory=Stopwatch)

    @property
    def paths(self) -> Paths:
        return self.deps.paths

    def step(self, number: int, name: str) -> str:
        return f"{self.job}.{number:02d}.{name}"


def make_folder(ctx: Context, path: Path, mode: int, owner: tuple[int, int] = (0, 0)) -> None:
    if path.is_symlink():
        raise failed("unsafe_path", part=path.name)
    path.mkdir(mode=0o700, exist_ok=True)
    os.chmod(path, mode)
    ctx.deps.chown(path, *owner)
