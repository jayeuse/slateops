"""The refusals of a save that does not fit the current state of a row."""

from collections.abc import Mapping
from datetime import datetime

from fastapi import HTTPException


def require_updated_at_match(
    updated_at: datetime,
    if_match: str | None,
    *,
    changed: str,
    headers: Mapping[str, str] | None = None,
) -> None:
    """Refuse a save that does not name the ``updated_at`` the caller last read.

    No token gives 428; a token that is no time, has no time zone or is old gives 412.
    """

    extra = dict(headers) if headers else None
    if if_match is None:
        raise HTTPException(428, detail="If-Match required", headers=extra)
    token = if_match.strip().removeprefix("W/").strip('"')
    try:
        revision = datetime.fromisoformat(token)
    except ValueError:
        revision = None
    if revision is None or revision.tzinfo is None or revision != updated_at:
        raise HTTPException(412, detail=changed, headers=extra)


def conflict(code: str, message: str, **extra: object) -> HTTPException:
    """The 409 of a request that the current state refuses; ``extra`` goes into the detail."""

    return HTTPException(409, detail={"code": code, "message": message, **extra})


def private_conflict(code: str, message: str, **extra: object) -> HTTPException:
    """A ``conflict`` that no cache may keep."""

    error = conflict(code, message, **extra)
    error.headers = {"Cache-Control": "private, no-store"}
    return error


def stale_revision(
    label: str, current_revision: int, headers: Mapping[str, str] | None = None
) -> HTTPException:
    """The 409 of a save that names an old revision; it gives the current one."""

    return HTTPException(
        409,
        detail={
            "code": "stale_revision",
            "message": f"{label} changed; reload before saving",
            "current_revision": current_revision,
        },
        headers=dict(headers) if headers else None,
    )
