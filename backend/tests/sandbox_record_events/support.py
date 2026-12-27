"""Shared publication fixtures for durable sandbox integration tests."""

from collections.abc import Sequence
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import Engine, and_, delete, or_, select, update
from sqlalchemy.orm import Session

from app.systems.access.policy.models import Group, GroupAccess, GroupMember
from app.systems.access.users.models import Membership, User
from app.systems.boards.models import Board
from app.systems.comms.conversations.models import CommsCategory, CommsConversation, CommsMember
from app.systems.comms.messages.models import CommsConversationCounter
from app.systems.manage.audit.models import AuditLog
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.openview.dashboards.models import Dashboard, DashboardWidget
from app.systems.platform.scheduling.models import InAppNotification
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.derived.models import SandboxDerivedObject
from app.systems.sandbox.designs.models import SandboxDocument as SandboxDocumentRow
from app.systems.sandbox.designs.models import SandboxVersion
from app.systems.sandbox.fields.models import Field
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.publications.models import SandboxBinding, SandboxPublication
from app.systems.sandbox.record_events.execution import claim_due_events
from app.systems.sandbox.record_events.models import RecordEvent
from app.systems.sandbox.record_events.runner import execute_claim
from tests.rbac.support import organization
from tests.sandbox_designs.fixtures import create_document


@dataclass(frozen=True)
class DocumentBaseline:
    id: UUID
    org_id: UUID
    revision: int
    document: dict[str, Any]
    content_hash: str
    byte_count: int
    performed_by: UUID | None
    updated_at: datetime


def document_option_id(field_name: str, label: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"record-event:{field_name}:{label}"))


def option_id(field: Field, label: str) -> str:
    return str(next(option["id"] for option in field.config["options"] if option["label"] == label))


def document_baseline(db: Session) -> DocumentBaseline:
    org = organization(db)
    row = db.scalar(select(SandboxDocumentRow).where(SandboxDocumentRow.org_id == org.id))
    if row is None:
        row = create_document(db, org)
    assert row is not None
    return DocumentBaseline(
        id=row.id,
        org_id=row.org_id,
        revision=row.revision,
        document=deepcopy(row.document),
        content_hash=row.content_hash,
        byte_count=row.byte_count,
        performed_by=row.performed_by,
        updated_at=row.updated_at,
    )


def _delete_derived_items(connection: Any, org_id: UUID) -> None:
    """Remove the groups, dashboards, Comms items, and links derived for the org's departments."""

    departments = list(
        connection.scalars(select(Department.id).where(Department.org_id == org_id))
    )
    if not departments:
        return
    group_ids = [
        identity
        for identity in connection.scalars(
            select(SandboxDerivedObject.group_id).where(
                SandboxDerivedObject.department_id.in_(departments)
            )
        )
        if identity is not None
    ]
    conversations = select(CommsConversation.id).where(
        CommsConversation.department_id.in_(departments)
    )
    dashboards = select(Dashboard.id).where(Dashboard.department_id.in_(departments))
    connection.execute(
        delete(SandboxDerivedObject).where(SandboxDerivedObject.department_id.in_(departments))
    )
    connection.execute(delete(GroupAccess).where(GroupAccess.group_id.in_(group_ids)))
    connection.execute(delete(GroupMember).where(GroupMember.group_id.in_(group_ids)))
    connection.execute(delete(Group).where(Group.id.in_(group_ids)))
    connection.execute(
        delete(CommsConversationCounter).where(
            CommsConversationCounter.conversation_id.in_(conversations)
        )
    )
    connection.execute(delete(CommsMember).where(CommsMember.conversation_id.in_(conversations)))
    connection.execute(
        delete(CommsConversation).where(CommsConversation.department_id.in_(departments))
    )
    connection.execute(delete(CommsCategory).where(CommsCategory.department_id.in_(departments)))
    connection.execute(delete(DashboardWidget).where(DashboardWidget.dashboard_id.in_(dashboards)))
    connection.execute(delete(Dashboard).where(Dashboard.department_id.in_(departments)))


def cleanup_committed_publication(
    engine: Engine,
    *,
    actor_id: UUID,
    baseline: DocumentBaseline,
    module_id: UUID | None = None,
) -> None:
    """Remove only rows committed by a direct multi-session publication test.

    Deletes scope to the test's organization, not the publishing actor: the
    audit listener stamps a null performer when the publishing session carries
    no audit actor, so performer-scoped deletes would miss those rows. A
    structure-only publish passes no module; a test that also wrote records
    passes the module so its queued events go with it.
    """

    with engine.begin() as connection:
        org_id = baseline.org_id
        version_ids = select(SandboxVersion.id).where(
            SandboxVersion.org_id == org_id, SandboxVersion.kind == "published"
        )
        connection.execute(
            delete(InAppNotification).where(
                or_(
                    InAppNotification.recipient_id == actor_id,
                    and_(
                        InAppNotification.kind == "sandbox-published",
                        InAppNotification.subject_type == "sandbox_version",
                        InAppNotification.subject_id.in_(version_ids),
                    ),
                )
            )
        )
        event_ids: Sequence[UUID] = (
            list(
                connection.scalars(
                    select(RecordEvent.id).where(RecordEvent.module_id == module_id)
                )
            )
            if module_id is not None
            else []
        )
        if module_id is not None:
            connection.execute(
                delete(RecordEvent).where(RecordEvent.module_id == module_id)
            )
        else:
            # A structure-only publish writes no records, so no module filter is
            # needed; a record-writing publish passes its module above.
            connection.execute(
                delete(RecordEvent).where(RecordEvent.org_id == org_id)
            )
        connection.execute(delete(SandboxBinding).where(SandboxBinding.org_id == org_id))
        connection.execute(
            delete(SandboxPublication).where(SandboxPublication.org_id == org_id)
        )
        connection.execute(delete(SandboxVersion).where(SandboxVersion.org_id == org_id))
        # Delete every module of the org: the document holds several modules and
        # their fields reference the departments removed below.
        connection.execute(delete(Field).where(Field.org_id == org_id))
        connection.execute(delete(Module).where(Module.org_id == org_id))
        # A publish gives each new open department its derived set (setup spec R2).
        _delete_derived_items(connection, org_id)
        # A publish gives each new department its Board.
        connection.execute(
            delete(Board).where(
                Board.department_id.in_(
                    select(Department.id).where(Department.org_id == org_id)
                )
            )
        )
        connection.execute(delete(Department).where(Department.org_id == org_id))
        connection.execute(
            update(SandboxDocumentRow)
            .where(SandboxDocumentRow.id == baseline.id)
            .values(
                revision=baseline.revision,
                document=baseline.document,
                content_hash=baseline.content_hash,
                byte_count=baseline.byte_count,
                performed_by=baseline.performed_by,
                updated_at=baseline.updated_at,
            )
        )
        audit_filter = or_(AuditLog.performed_by == actor_id, AuditLog.entity_id == actor_id,
                           AuditLog.org_id == baseline.org_id)
        if event_ids:
            audit_filter = or_(audit_filter, AuditLog.entity_id.in_(event_ids))
        connection.execute(delete(AuditLog).where(audit_filter))
        connection.execute(delete(Membership).where(Membership.user_id == actor_id))
        connection.execute(delete(User).where(User.id == actor_id))
        connection.execute(delete(SandboxDocumentRow).where(SandboxDocumentRow.id == baseline.id))
        connection.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id == baseline.org_id))


def drain_claims(db: Session, *, max_steps: int) -> int:
    """Claim and run the due events, at most `max_steps` rounds; every claim has to run."""

    ran = 0
    for _ in range(max_steps):
        claims = claim_due_events(db)
        db.commit()
        if not claims:
            break
        for claim in claims:
            assert execute_claim(db, claim), f"Event {claim.id} did not run"
            db.commit()
            ran += 1
    return ran
