"""Publication safety for manager-added (unbound) fields (plan D5, AC-5).

D5: a manager-added field or link is a normal ``fields`` row with no ``SandboxBinding``.
AC-5: the next Sandbox publish leaves it open. These integration tests publish on a module
that holds one such field and prove the position, name, config and liveness outcomes.

A publish on a module with no unbound field is unchanged by this unit; that behaviour is
already pinned by ``test_publication_safety.py`` (preview is read-only and creates only bound
structure) and by ``test_publication_application.py``
``test_removing_a_field_frees_its_position_and_restores_its_label_after_closure``.
"""

from __future__ import annotations

from hashlib import sha256
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.systems.access.users.models import User
from app.systems.sandbox.designs.schemas import DesignField, SandboxDocument
from app.systems.sandbox.designs.service import read_document, replace_document
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.publications.executor import PublicationError
from app.systems.sandbox.publications.models import SandboxPublication
from app.systems.sandbox.publications.planner import publication_plan
from tests.sandbox_publications.support import (
    bound_department,
    bound_field,
    bound_module,
    publish_saved,
    publish_structure,
)

pytestmark = pytest.mark.integration

FIELD_NAME_CONFLICT = "field_name_conflict"


def test_publish_that_adds_a_bound_field_keeps_the_unbound_field_last_and_live(
    integration_owner_db: Session,
) -> None:
    """AC-5, D5: adding a design field must not close, rename or reorder the unbound field."""

    publisher, document = publish_structure(integration_owner_db)
    manager_link = _add_manager_link(integration_owner_db, publisher)
    before = _snapshot(manager_link)
    baseline = _live_fields(integration_owner_db)
    assert baseline[-1].id == manager_link.id

    edited = document.model_copy(deep=True)
    _design_module(edited, "sample-requests").fields.append(
        DesignField.model_validate(
            {
                "id": "sample-field-requests-notes",
                "name": "Notes",
                "type": "Text",
                "required": False,
                "closed": False,
                "config": {"kind": "text", "defaultValue": ""},
            }
        )
    )

    _publish(integration_owner_db, publisher, edited, "unbound-add-bound-field")

    live = _live_fields(integration_owner_db)
    assert [field.position for field in live] == list(range(len(live)))
    assert len(live) == len(baseline) + 1
    assert live[-1].id == manager_link.id
    assert live[-2].name == "Uses equipment"
    notes = next(field for field in live if field.name == "Notes")
    assert notes.position == 4
    _assert_manager_link_unchanged(before, live[-1])


def test_publish_that_removes_a_bound_field_keeps_the_unbound_field_last_and_live(
    integration_owner_db: Session,
) -> None:
    """AC-5, D5: closing a bound field must not close or strand the unbound field."""

    publisher, document = publish_structure(integration_owner_db)
    manager_link = _add_manager_link(integration_owner_db, publisher)
    before = _snapshot(manager_link)

    edited = document.model_copy(deep=True)
    request_module = _design_module(edited, "sample-requests")
    assert request_module.fields[3].id == "sample-field-requests-priority"
    request_module.fields = request_module.fields[:3]

    _publish(integration_owner_db, publisher, edited, "unbound-remove-bound-field")

    live = _live_fields(integration_owner_db)
    assert [field.position for field in live] == list(range(len(live)))
    assert live[-1].id == manager_link.id
    assert live[-2].name == "Uses equipment"
    assert bound_field(
        integration_owner_db, "field", "sample-requests:sample-field-requests-priority"
    ).is_deleted
    _assert_manager_link_unchanged(before, live[-1])


def test_publish_refuses_a_design_field_that_takes_an_unbound_field_name(
    integration_owner_db: Session,
) -> None:
    """AC-5, D5: a name clash with an unbound field refuses the publish and writes nothing."""

    publisher, document = publish_structure(integration_owner_db)
    manager_link = _add_manager_link(integration_owner_db, publisher, name="Budget owner")
    live_before = [field.id for field in _live_fields(integration_owner_db)]

    edited = document.model_copy(deep=True)
    _design_module(edited, "sample-requests").fields.append(
        DesignField.model_validate(
            {
                "id": "sample-field-requests-budget-owner",
                "name": "Budget owner",
                "type": "Text",
                "required": False,
                "closed": False,
                "config": {"kind": "text", "defaultValue": ""},
            }
        )
    )
    current = read_document(integration_owner_db)
    saved = replace_document(
        integration_owner_db,
        actor_id=publisher.id,
        expected_revision=current.revision,
        document=edited,
    )
    preview = publication_plan(integration_owner_db, saved.document)

    assert FIELD_NAME_CONFLICT in {blocker.code for blocker in preview.blockers}

    with pytest.raises(PublicationError) as raised:
        publish_saved(
            integration_owner_db,
            publisher.id,
            saved,
            preview,
            token_digest=sha256(f"preview-name-conflict-{publisher.id}".encode()).hexdigest(),
            idempotency_key=f"publication-name-conflict-{publisher.id}",
        )

    assert raised.value.code == "publication_blocked"
    assert FIELD_NAME_CONFLICT in {blocker.code for blocker in raised.value.blockers}
    assert _publication_count(integration_owner_db) == 1
    live_after = _live_fields(integration_owner_db)
    assert [field.id for field in live_after] == live_before
    kept = next(field for field in live_after if field.id == manager_link.id)
    assert kept.is_deleted is False
    assert kept.name == "Budget owner"


def _add_manager_link(db: Session, publisher: User, *, name: str = "Budget owner") -> Field:
    """Add the link the OpenView route (D4, D5) creates: a field with provenance, no binding."""

    module = bound_module(db, "sample-requests")
    target = bound_module(db, "sample-equipment")
    department = bound_department(db, "sample-operations")
    position = int(
        db.scalar(
            select(func.count())
            .select_from(Field)
            .where(Field.module_id == module.id, Field.is_deleted.is_(False))
        )
        or 0
    )
    link = Field(
        org_id=module.org_id,
        module_id=module.id,
        name=name,
        type=FieldType.RELATIONSHIP,
        position=position,
        required=False,
        config={},
        relationship_target_module_id=target.id,
        relationship_multiple_targets=True,
        relationship_multiple_sources=True,
        added_by_department_id=department.id,
        performed_by=publisher.id,
    )
    db.add(link)
    db.flush()
    return link


def _publish(db: Session, publisher: User, document: SandboxDocument, suffix: str) -> None:
    current = read_document(db)
    saved = replace_document(
        db,
        actor_id=publisher.id,
        expected_revision=current.revision,
        document=document,
    )
    preview = publication_plan(db, saved.document)
    assert not preview.blockers, [blocker.code for blocker in preview.blockers]
    publish_saved(
        db,
        publisher.id,
        saved,
        preview,
        token_digest=sha256(f"preview-{suffix}-{publisher.id}".encode()).hexdigest(),
        idempotency_key=f"publication-{suffix}-{publisher.id}",
    )


def _design_module(document: SandboxDocument, sandbox_id: str) -> Any:
    return next(module for module in document.design.modules if module.id == sandbox_id)


def _live_fields(db: Session, sandbox_module_id: str = "sample-requests") -> list[Field]:
    module = bound_module(db, sandbox_module_id)
    return list(
        db.scalars(
            select(Field)
            .where(Field.module_id == module.id, Field.is_deleted.is_(False))
            .order_by(Field.position)
        )
    )


def _snapshot(field: Field) -> dict[str, object]:
    """The live values a publish must not change, read before the publish runs."""

    return {
        "id": field.id,
        "name": field.name,
        "type": field.type,
        "required": field.required,
        "config": dict(field.config),
        "target_module_id": field.relationship_target_module_id,
        "multiple_targets": field.relationship_multiple_targets,
        "multiple_sources": field.relationship_multiple_sources,
        "department_id": field.added_by_department_id,
    }


def _assert_manager_link_unchanged(before: dict[str, object], after: Field) -> None:
    assert _snapshot(after) == before
    assert after.is_deleted is False


def _publication_count(db: Session) -> int:
    return int(db.scalar(select(func.count()).select_from(SandboxPublication)) or 0)
