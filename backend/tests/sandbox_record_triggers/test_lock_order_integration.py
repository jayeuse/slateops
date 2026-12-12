"""An automation run and a link write take module, field and record locks in one order."""

import os
import threading
from uuid import UUID

import pytest
from sqlalchemy import Engine, create_engine, delete, select
from uuid6 import uuid7

from app.core.database.session import AuditSession
from app.systems.manage.audit.context import AUDIT_CONTEXT_KEY, AuditContext
from app.systems.manage.audit.models import AuditLog
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.sandbox.automations.models import Automation, AutomationRun
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.record_triggers.execution import claim_due_events
from app.systems.sandbox.record_triggers.models import RecordTriggerEvent
from app.systems.sandbox.record_triggers.outbox import enqueue_record_event
from app.systems.sandbox.record_triggers.runner import execute_claim
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.relationships.models import RelationshipEdge
from app.systems.sandbox.relationships.service import create_relationship
from tests.postgres_runtime import assert_runner_database_url
from tests.race_support import WAIT, StatementPause, wait_until_waiting
from tests.rbac.support import add_department, add_module
from tests.relationships_integration.relationships_integration_support import _set_request

pytestmark = pytest.mark.integration

def test_an_automation_run_and_a_link_to_its_record_both_commit() -> None:
    # School Standard 47ae8ca0 had 2 deadlocks. The worker locks the module's fields and
    # the record, then updates its event row a second time. That row version is its own,
    # so PostgreSQL rechecks the event's foreign keys and takes FOR KEY SHARE on the
    # module row. A link write holding that module FOR UPDATE and waiting for the record
    # closes the cycle.
    database_url = os.getenv("MIGRATION_DATABASE_URL")
    if database_url is None:
        pytest.skip("requires the disposable PostgreSQL integration database")
    assert_runner_database_url(database_url, allowed_roles=frozenset({"slateops_owner"}))
    engine = create_engine(database_url, pool_size=4, max_overflow=0)
    worker_engine = create_engine(database_url, pool_size=1, max_overflow=0)
    cleanup: tuple[UUID, UUID, UUID] | None = None
    link_ids: dict[str, UUID] = {}
    pause: StatementPause | None = None
    threads: list[threading.Thread] = []
    try:
        with AuditSession(bind=engine, expire_on_commit=False) as db:
            db.info[AUDIT_CONTEXT_KEY] = AuditContext(
                performed_by=None,
                request_id=uuid7(),
                request_method="TEST",
                request_path="/internal/test/lock-order",
            )
            dept = add_department(db, f"Lock order {uuid7()}")
            module = add_module(db, dept, f"Requests {uuid7()}")
            priority = Field(
                org_id=module.org_id,
                module_id=module.id,
                name="Priority",
                type=FieldType.TEXT,
                required=False,
                position=0,
                config={},
            )
            status = Field(
                org_id=module.org_id,
                module_id=module.id,
                name="Status",
                type=FieldType.TEXT,
                required=False,
                position=1,
                config={},
            )
            db.add_all([priority, status])
            db.flush()
            db.add(
                Automation(
                    org_id=module.org_id,
                    module_id=module.id,
                    added_by_department_id=dept.id,
                    name="Set in progress",
                    enabled=True,
                    when_kind="field-changed",
                    match="all",
                    conditions=[],
                    actions=[
                        {
                            "kind": "set_field",
                            "field_id": str(status.id),
                            "value": {"literal": "In progress"},
                        }
                    ],
                    position=0,
                )
            )
            source_module = add_module(db, dept, f"Lock order {uuid7()}")
            link_field = Field(
                org_id=source_module.org_id,
                module_id=source_module.id,
                name="Request",
                type=FieldType.RELATIONSHIP,
                required=False,
                position=0,
                config={},
                relationship_target_module_id=module.id,
                relationship_multiple_targets=True,
                relationship_multiple_sources=True,
            )
            source = Record(org_id=source_module.org_id, module_id=source_module.id, data={})
            db.add_all([link_field, source])
            db.flush()
            link_ids = {"module": source_module.id, "field": link_field.id, "source": source.id}
            cleanup = (module.org_id, module.id, source_module.id)
            target = Record(
                org_id=module.org_id,
                module_id=module.id,
                data={str(priority.id): "Low", str(status.id): "Open"},
            )
            db.add(target)
            db.flush()
            enqueue_record_event(db, target, previous=None)
            db.commit()
            # The record-created event matches no rule; run it so only the edit remains.
            created_claims = claim_due_events(db)
            db.commit()
            for claim in created_claims:
                execute_claim(db, claim)
                db.commit()
            previous = dict(target.data)
            target.data = {**target.data, str(priority.id): "High"}
            db.flush()
            enqueue_record_event(db, target, previous=previous)
            claims = claim_due_events(db)
            db.commit()
            assert len(claims) == 1
            link_ids["target"] = target.id
            link_ids["priority"] = priority.id
            link_ids["status"] = status.id

        link_pid: list[int] = []
        outcomes: dict[str, object] = {}

        pause = StatementPause(worker_engine, "UPDATE RECORD_TRIGGER_EVENTS SET VALUES")

        def run_worker() -> None:
            with AuditSession(bind=worker_engine) as session:
                try:
                    outcomes["worker"] = execute_claim(session, claims[0])
                    session.commit()
                except Exception as error:  # noqa: BLE001 - recorded for the assertion
                    outcomes["worker"] = error

        def write_link() -> None:
            with AuditSession(bind=engine, expire_on_commit=False) as session:
                _set_request(session, uuid7())
                # Read on the connection: the audited session refuses raw statements.
                pid = session.connection().exec_driver_sql("SELECT pg_backend_pid()").scalar()
                link_pid.append(int(pid or 0))
                try:
                    outcomes["link"] = create_relationship(
                        session, link_ids["field"], link_ids["source"], link_ids["target"]
                    )
                except Exception as error:  # noqa: BLE001 - recorded for the assertion
                    outcomes["link"] = error

        worker = threading.Thread(target=run_worker)
        threads.append(worker)
        worker.start()
        assert pause.paused.wait(WAIT), "the worker never finished its event"
        link = threading.Thread(target=write_link)
        threads.append(link)
        link.start()
        # Release the worker only once the link write is blocked behind one of its locks.
        assert wait_until_waiting(engine, link_pid), f"the link write never waited: {outcomes!r}"
        pause.release.set()
        for thread in threads:
            thread.join(WAIT)

        assert outcomes["worker"] is True, f"worker failed: {outcomes['worker']!r}"
        link_outcome = outcomes["link"]
        assert not isinstance(link_outcome, Exception), (
            f"link failed: {link_outcome!r} caused by {link_outcome.__cause__!r}"
        )
        with AuditSession(bind=engine) as db:
            record = db.get(Record, link_ids["target"])
            assert record is not None
            assert record.data[str(link_ids["status"])] == "In progress"
            assert db.scalar(
                select(RelationshipEdge.id).where(RelationshipEdge.field_id == link_ids["field"])
            )
    finally:
        if pause is not None:
            pause.release.set()
        for thread in threads:
            thread.join(WAIT)
        if pause is not None:
            pause.remove()
        worker_engine.dispose()
        if cleanup is not None:
            org_id, module_id, source_module_id = cleanup
            _remove_lock_rows(engine, org_id, module_id, source_module_id, link_ids)
        engine.dispose()


def _remove_lock_rows(
    engine: Engine, org_id: UUID, module_id: UUID, source_module_id: UUID, ids: dict[str, UUID]
) -> None:
    """Remove the rows this test added beside the automation, children first."""

    with engine.begin() as connection:
        module_events = select(RecordTriggerEvent.id).where(
            RecordTriggerEvent.module_id.in_([module_id, source_module_id])
        )
        connection.execute(
            delete(AutomationRun).where(AutomationRun.event_id.in_(module_events))
        )
        connection.execute(
            delete(RecordTriggerEvent).where(
                RecordTriggerEvent.module_id.in_([module_id, source_module_id])
            )
        )
        edge_ids = []
        if "field" in ids:
            edge_ids = list(
                connection.scalars(
                    select(RelationshipEdge.id).where(RelationshipEdge.field_id == ids["field"])
                )
            )
            connection.execute(
                delete(RelationshipEdge).where(RelationshipEdge.field_id == ids["field"])
            )
            connection.execute(delete(Field).where(Field.id == ids["field"]))
        record_ids = [ids[key] for key in ("source", "target") if key in ids]
        connection.execute(delete(Record).where(Record.id.in_(record_ids)))
        connection.execute(delete(Field).where(Field.module_id.in_([module_id, source_module_id])))
        connection.execute(
            delete(Automation).where(Automation.module_id.in_([module_id, source_module_id]))
        )
        connection.execute(delete(Module).where(Module.id.in_([module_id, source_module_id])))
        connection.execute(
            delete(AuditLog).where(AuditLog.entity_id.in_([*ids.values(), *edge_ids]))
        )
        connection.execute(delete(AuditLog).where(AuditLog.org_id == org_id))
        connection.execute(delete(Department).where(Department.org_id == org_id))
        connection.execute(delete(WorkspaceProfile).where(WorkspaceProfile.id == org_id))
