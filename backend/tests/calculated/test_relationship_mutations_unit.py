"""U9: relationship mutation commit/error mapping and loaded-link inspection (no DB).

Covers the deadlock re-raises, commit/flush error translation, loaded relationship
module inspection for calculated fields and guards, and the unlink repair path that
falls back to the organization's calculated fields and guard state.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy.exc import IntegrityError, OperationalError
from uuid6 import uuid7

from app.systems.sandbox.calculated import settle as settle_module
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.relationships import mutations
from app.systems.sandbox.relationships.errors import RelationshipConflict, RelationshipUnavailable

ORG_ID = UUID("018f0000-0000-7000-8000-0000000e7001")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000e7002")
TARGET_ID = UUID("018f0000-0000-7000-8000-0000000e7003")


def _deadlock() -> OperationalError:
    origin = Exception("deadlock")
    origin.pgcode = "40P01"
    return OperationalError("UPDATE edges", {}, origin)


def _timeout() -> OperationalError:
    origin = Exception("lock timeout")
    origin.pgcode = "55P03"
    return OperationalError("UPDATE edges", {}, origin)


class _MutationDB:
    def __init__(
        self,
        *,
        commit_error: Exception | None = None,
        flush_error: Exception | None = None,
        get_result: Any = None,
    ) -> None:
        self.commit_error = commit_error
        self.flush_error = flush_error
        self.get_result = get_result
        self.rollbacks = 0
        self.flushes = 0
        self.commits = 0

    def commit(self) -> None:
        if self.commit_error is not None:
            raise self.commit_error
        self.commits += 1

    def flush(self) -> None:
        if self.flush_error is not None:
            raise self.flush_error
        self.flushes += 1

    def rollback(self) -> None:
        self.rollbacks += 1

    def get(self, *_a: Any, **_kw: Any) -> Any:
        return self.get_result


def _module() -> Module:
    module = Module(
        id=uuid7(),
        org_id=ORG_ID,
        department_id=UUID(int=99),
        module_name="Loaded",
        is_deleted=False,
    )
    return module


def _calc_field(field_id: UUID | None = None) -> Any:
    return SimpleNamespace(
        id=field_id or UUID(int=1),
        type=mutations.FieldType.CALCULATED,
        is_deleted=False,
        config={"kind": "formula", "expression": "{f:x}", "repair": None},
    )


def _guard(*, enabled: bool = True, deleted: bool = False, repair: Any = None) -> Any:
    return SimpleNamespace(enabled=enabled, is_deleted=deleted, repair=repair)


def test_commit_and_flush_translate_integrity_and_lock_failures() -> None:
    """A unique/flush conflict is a relationship conflict; a lock timeout is unavailable."""

    conflict_db = _MutationDB(commit_error=IntegrityError("UPDATE", {}, Exception("dup")))
    with pytest.raises(RelationshipConflict):
        mutations._commit(conflict_db, "Unable to delete relationship")
    assert conflict_db.rollbacks == 1

    deadlock_db = _MutationDB(commit_error=_deadlock())
    with pytest.raises(OperationalError):
        mutations._commit(deadlock_db, "Unable to delete relationship")
    assert deadlock_db.rollbacks == 0

    timeout_db = _MutationDB(commit_error=_timeout())
    with pytest.raises(RelationshipUnavailable):
        mutations._commit(timeout_db, "Unable to delete relationship")
    assert timeout_db.rollbacks == 1

    for error, expected in (
        (IntegrityError("UPDATE", {}, Exception("dup")), RelationshipConflict),
        (_deadlock(), OperationalError),
        (_timeout(), RelationshipUnavailable),
    ):
        db = _MutationDB(flush_error=error)
        with pytest.raises(expected):
            mutations._flush_for_mutation(db, "Unable to delete relationship")
        assert db.rollbacks == (0 if expected is OperationalError else 1)


def test_locked_edge_and_commit_response_reraises_a_deadlock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A deadlock is left for the retry wrapper; other lock failures map to 503."""

    monkeypatch.setattr(mutations, "wait_briefly_for_locks", lambda _db: None)
    deadlock_db = _MutationDB(get_result=None)
    deadlock_db.get = lambda *_a, **_kw: (_ for _ in ()).throw(_deadlock())
    with pytest.raises(OperationalError):
        mutations._locked_edge(deadlock_db, UUID(int=1))

    timeout_db = _MutationDB(get_result=None)
    timeout_db.get = lambda *_a, **_kw: (_ for _ in ()).throw(_timeout())
    with pytest.raises(RelationshipUnavailable):
        mutations._locked_edge(timeout_db, UUID(int=1))
    assert timeout_db.rollbacks == 1

    response_db = _MutationDB(flush_error=_deadlock())
    with pytest.raises(OperationalError):
        mutations._commit_response(response_db, SimpleNamespace(), "Unable to assign")


def test_loaded_link_end_calc_fields_answers_only_fully_loaded_modules() -> None:
    """A missing field, module, or unloaded fields collection means "read the database"."""

    assert mutations._loaded_link_end_calc_fields(SimpleNamespace(field=None)) is None
    assert (
        mutations._loaded_link_end_calc_fields(
            SimpleNamespace(field=SimpleNamespace(module=None, relationship_target_module=None))
        )
        is None
    )

    source = _module()
    target = _module()
    field = SimpleNamespace(module=source, relationship_target_module=target)
    assert mutations._loaded_link_end_calc_fields(SimpleNamespace(field=field)) is None  # unloaded

    source.__dict__["fields"] = [
        _calc_field(),
        SimpleNamespace(type=mutations.FieldType.DECIMAL, is_deleted=False),
    ]
    assert mutations._loaded_link_end_calc_fields(SimpleNamespace(field=field)) is None
    target.__dict__["fields"] = [_calc_field(UUID(int=2))]
    found = mutations._loaded_link_end_calc_fields(SimpleNamespace(field=field))
    assert [item.id for item in found or []] == [UUID(int=1), UUID(int=2)]

    targetless = SimpleNamespace(
        field=SimpleNamespace(module=source, relationship_target_module=None)
    )
    assert [
        item.id
        for item in mutations._loaded_link_end_calc_fields(targetless) or []
    ] == [UUID(int=1)]


def test_loaded_link_end_has_guards_answers_only_fully_loaded_modules() -> None:
    """An active guard is True; missing or unloaded collections mean "read the database"."""

    assert mutations._loaded_link_end_has_guards(SimpleNamespace(field=None)) is None
    assert (
        mutations._loaded_link_end_has_guards(
            SimpleNamespace(field=SimpleNamespace(module=None, relationship_target_module=None))
        )
        is None
    )

    source = _module()
    target = _module()
    field = SimpleNamespace(module=source, relationship_target_module=target)
    assert mutations._loaded_link_end_has_guards(SimpleNamespace(field=field)) is None

    source.__dict__["guards"] = [_guard(enabled=False)]
    assert mutations._loaded_link_end_has_guards(SimpleNamespace(field=field)) is None
    target.__dict__["guards"] = [_guard()]
    assert mutations._loaded_link_end_has_guards(SimpleNamespace(field=field)) is True

    source.__dict__["guards"] = [_guard(deleted=True)]
    target.__dict__["guards"] = [_guard(repair={"reason": "x"})]
    assert mutations._loaded_link_end_has_guards(SimpleNamespace(field=field)) is False

    targetless = SimpleNamespace(
        field=SimpleNamespace(module=source, relationship_target_module=None)
    )
    assert mutations._loaded_link_end_has_guards(targetless) is False


def test_unlink_falls_back_to_org_calculated_fields_and_guards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An unloaded link end still recomputes when the org has rollups or guards."""

    source = SimpleNamespace(id=UUID(int=11), org_id=ORG_ID)
    edge = SimpleNamespace(
        field=None,
        source_record=source,
        target_record=SimpleNamespace(id=UUID(int=12)),
        is_deleted=False,
        source_record_id=UUID(int=11),
        target_record_id=UUID(int=12),
        deleted_at=None,
    )
    settled: list[Any] = []
    db = _MutationDB()
    monkeypatch.setattr(mutations, "get_relationship", lambda *_a, **_kw: edge)
    monkeypatch.setattr(
        mutations,
        "_lock_relationship_rows",
        lambda *_a, **_kw: (None, source, None),
    )
    monkeypatch.setattr(mutations, "_locked_edge", lambda *_a, **_kw: edge)
    monkeypatch.setattr(mutations, "_loaded_link_end_calc_fields", lambda _edge: None)
    monkeypatch.setattr(mutations, "_loaded_link_end_has_guards", lambda _edge: None)
    monkeypatch.setattr(mutations.rollups, "org_calculated_fields", lambda *_a: [_calc_field()])
    monkeypatch.setattr(mutations.rollups, "has_rollup_or_lookup", lambda _fields: True)
    monkeypatch.setattr(mutations, "has_org_guards", lambda *_a: True)

    def _settle(*_args: Any, **_kw: Any) -> Any:
        settled.append(True)
        return SimpleNamespace(warnings=[])

    monkeypatch.setattr(settle_module, "settle_records", _settle)
    monkeypatch.setattr(mutations, "settle_records", _settle)

    mutations.unlink_relationship(db, UUID(int=13))

    assert edge.is_deleted is True
    assert settled == [True]
    assert db.flushes == 1 and db.commits == 1
