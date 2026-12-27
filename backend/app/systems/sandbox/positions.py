"""The order of the fields, checks and rules of one module."""

from collections.abc import Sequence
from datetime import datetime
from typing import Protocol
from uuid import UUID

from sqlalchemy.orm import Session

from app.core.base_model import utc_now

# A move goes past every real position first, so no two live rows share one.
POSITION_STAGE = 10_000_000


class Positioned(Protocol):
    id: UUID
    position: int
    is_deleted: bool
    deleted_at: datetime | None


def close_and_compact[ItemT: Positioned](
    db: Session, target: ItemT, items: Sequence[ItemT]
) -> None:
    """Soft-close and keep the module's active positions dense from 0."""

    target.is_deleted = True
    target.deleted_at = utc_now()
    later = [item for item in items if item.id != target.id and item.position > target.position]
    for item in later:
        item.position += POSITION_STAGE
    db.flush()
    for item in later:
        item.position -= POSITION_STAGE + 1
