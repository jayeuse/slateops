"""Department reach for values a rule reads through a link (spec 4.8, D13)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record


def keep_same_department(
    db: Session, source: Record, targets: dict[UUID, Record]
) -> dict[UUID, Record]:
    """Drop linked records whose module belongs to another department than the source's.

    A rule reads only values its own department could read: a link into another department
    gives no template or condition value, even when an administrator created the link.
    """

    if not targets:
        return targets
    module_ids = {source.module_id, *(rec.module_id for rec in targets.values())}
    departments = {
        module_id: department_id
        for module_id, department_id in db.execute(
            select(Module.id, Module.department_id).where(Module.id.in_(module_ids))
        )
    }
    own = departments.get(source.module_id)
    return {
        record_id: rec
        for record_id, rec in targets.items()
        if rec.id == source.id or (own is not None and departments.get(rec.module_id) == own)
    }
