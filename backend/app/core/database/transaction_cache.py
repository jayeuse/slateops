"""One value of an organization, kept on the session while its transaction runs."""

from typing import Any, cast
from uuid import UUID

from sqlalchemy import event
from sqlalchemy.orm import Session


def info_dict(db: Session) -> dict[str, Any] | None:
    """The session's own store, or nothing for a test double without one."""

    info = getattr(db, "info", None)
    return info if isinstance(info, dict) else None


class TransactionCache[ValueT]:
    """Forgets the value at the end of the transaction and when a ``source`` row is written."""

    def __init__(self, key: str, source: type[Any]) -> None:
        self._key = key

        def after_commit(session: Session) -> None:
            if not session.in_nested_transaction():
                self.clear(session)

        def after_rollback(session: Session) -> None:
            self.clear(session)

        def before_flush(session: Session, _ctx: Any, _instances: Any) -> None:
            if any(
                isinstance(item, source)
                for item in (*session.new, *session.dirty, *session.deleted)
            ):
                self.clear(session)

        event.listen(Session, "after_commit", after_commit)
        event.listen(Session, "after_rollback", after_rollback)
        event.listen(Session, "before_flush", before_flush)

    def remember(self, db: Session, org_id: UUID, value: ValueT) -> None:
        info = info_dict(db)
        tx = db.get_transaction() if info is not None and isinstance(db, Session) else None
        if info is None or tx is None:
            return
        info[self._key] = (tx, org_id, value)

    def recall(self, db: Session, org_id: UUID) -> ValueT | None:
        info = info_dict(db)
        if info is None or not isinstance(db, Session):
            return None
        cached = info.get(self._key)
        if cached is None:
            return None
        tx, cached_org, value = cached
        if tx is not db.get_transaction() or cached_org != org_id:
            info.pop(self._key, None)
            return None
        return cast(ValueT, value)

    def clear(self, db: Session) -> None:
        info = info_dict(db)
        if info is not None:
            info.pop(self._key, None)
