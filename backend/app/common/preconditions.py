"""If-Match checks for a row whose version is the time of its last change."""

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
