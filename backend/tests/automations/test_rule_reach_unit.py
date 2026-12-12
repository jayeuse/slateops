"""Department reach for linked values (D13): only the source's own department is readable."""

from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

from app.systems.sandbox.automations.reach import keep_same_department


def _record(module_id):
    return SimpleNamespace(id=uuid4(), module_id=module_id)


def test_keeps_same_department_and_the_source_and_drops_other_departments() -> None:
    own_module, sibling_module, foreign_module = uuid4(), uuid4(), uuid4()
    own_dept, foreign_dept = uuid4(), uuid4()
    source = _record(own_module)
    sibling = _record(sibling_module)
    foreign = _record(foreign_module)
    db = Mock()
    db.execute.return_value = [
        (own_module, own_dept),
        (sibling_module, own_dept),
        (foreign_module, foreign_dept),
    ]
    targets = {sibling.id: sibling, foreign.id: foreign, source.id: source}

    kept = keep_same_department(db, source, targets)

    assert set(kept) == {sibling.id, source.id}


def test_empty_targets_skip_the_query() -> None:
    db = Mock()
    assert keep_same_department(db, _record(uuid4()), {}) == {}
    db.execute.assert_not_called()


def test_source_without_a_module_row_keeps_only_itself() -> None:
    source = _record(uuid4())
    other = _record(uuid4())
    db = Mock()
    db.execute.return_value = []

    assert set(keep_same_department(db, source, {other.id: other, source.id: source})) == {
        source.id
    }
