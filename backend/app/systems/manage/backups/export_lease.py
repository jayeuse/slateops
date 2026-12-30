"""Bounded single-slot lease guarding backup export file descriptors."""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from threading import BoundedSemaphore, Lock
from typing import BinaryIO, TypeVar

from fastapi import HTTPException

_slots = BoundedSemaphore(1)
T = TypeVar("T")


def export_error(code: str, status: int) -> HTTPException:
    messages = {
        "export_not_found": "Export was not found",
        "export_not_ready": "Export is not ready",
        "export_expired": "Export has expired",
        "export_admission_required": "Confirm your password again",
        "export_navigation_required": "Use the explicit Download action",
        "export_range_unsupported": "Partial downloads are not supported",
        "export_transfer_busy": "An export download is already in progress",
        "export_preparation_timeout": "Export preparation timed out",
        "export_artifact_invalid": "Export archive is unavailable",
        "export_unavailable": "Export service is unavailable",
        "export_password_invalid": "The supplied password is invalid",
        "export_password_rate_limited": "Password verification is rate limited",
    }
    headers = {"Cache-Control": "no-store"}
    if code == "export_transfer_busy":
        headers["Retry-After"] = "5"
    return HTTPException(
        status,
        detail={"code": code, "message": messages.get(code, "Export is unavailable")},
        headers=headers,
    )


class ExportLease:
    """The one slot and descriptor remain owned until physical workers have stopped."""

    def __init__(self) -> None:
        if not _slots.acquire(blocking=False):
            raise export_error("export_transfer_busy", 503)
        self._lock, self._open, self._references = Lock(), True, 1
        self.file: BinaryIO | None = None

    @contextmanager
    def worker(self) -> Iterator[None]:
        with self._lock:
            if not self._open:
                raise OSError("Export request ended")
            self._references += 1
        try:
            yield
        finally:
            with self._lock:
                self._release()

    def _release(self) -> None:
        self._references -= 1
        if self._references == 0:
            try:
                if self.file is not None:
                    self.file.close()
            finally:
                _slots.release()

    def release(self) -> None:
        with self._lock:
            if self._open:
                self._open = False
                self._release()

    def alive(self) -> bool:
        with self._lock:
            return self._open

    def run(self, callback: Callable[[], T]) -> T:
        with self.worker():
            return callback()
