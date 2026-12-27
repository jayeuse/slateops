"""Version tags of Comms rows, and the refusal of a save that names an old one."""

from hashlib import sha256
from typing import Any

from app.systems.comms.access import error

VERSIONED: dict[int | str, dict[str, Any]] = {
    200: {"headers": {"ETag": {"schema": {"type": "string"}}}}
}


def quoted_digest(data: bytes) -> str:
    return f'"{sha256(data).hexdigest()}"'


def require_if_match(value: str | None, expected: str, *, changed: str) -> None:
    if value is None:
        raise error("comms_precondition_required", "If-Match is required", 428)
    if value != expected:
        raise error("comms_precondition_failed", changed, 412)
