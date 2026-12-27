from importlib import import_module
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.core.database import session as database_session
from app.core.database.organization_scope import (
    current_worker_organization,
    session_organization,
)
from app.core.middleware.request_context import RequestContext, get_request_context
from app.systems.manage.audit.context import AuditContext, get_audit_context, set_audit_actor


def test_audit_context_defaults_to_system() -> None:
    session = Session()

    context = get_audit_context(session)

    assert context.performed_by is None
    assert get_audit_context(session) is context


def test_audit_actor_can_be_updated_for_a_session() -> None:
    session = Session()
    session.info["audit_context"] = AuditContext(request_id=uuid7())

    actor = uuid7()
    set_audit_actor(session, actor)

    assert get_audit_context(session).performed_by == actor


def test_request_context_is_reused_on_request_state() -> None:
    request = SimpleNamespace(
        state=SimpleNamespace(),
        method="GET",
        url=SimpleNamespace(path="/api/test"),
    )

    first = get_request_context(request)
    second = get_request_context(request)

    assert first is second
    assert first.method == "GET"


def test_get_db_attaches_request_audit_context(monkeypatch) -> None:
    monkeypatch.setattr(database_session, "get_engine", lambda: create_engine("sqlite://"))
    request = SimpleNamespace(
        state=SimpleNamespace(
            request_context=RequestContext(method="POST", path="/api/test")
        )
    )
    generator = database_session.get_db(request)

    session = next(generator)

    assert session.info["audit_context"].request_method == "POST"
    generator.close()


def test_get_db_binds_the_engine_and_every_request_field(monkeypatch) -> None:
    engine = create_engine("sqlite://")
    monkeypatch.setattr(database_session, "get_engine", lambda: engine)
    actor = uuid7()
    request_context = RequestContext(method="PATCH", path="/api/records")
    request_context.performed_by = actor
    request = SimpleNamespace(state=SimpleNamespace(request_context=request_context))
    generator = database_session.get_db(request)

    session = next(generator)
    context = session.info["audit_context"]

    assert session.get_bind() is engine
    assert context.performed_by == actor
    assert context.request_id == request_context.request_id
    assert context.request_method == "PATCH"
    assert context.request_path == "/api/records"
    generator.close()


def test_audit_session_keeps_positional_and_keyword_arguments() -> None:
    engine = create_engine("sqlite://")

    positional = database_session.AuditSession(engine)
    keyword = database_session.AuditSession(engine, autoflush=False)

    assert positional.get_bind() is engine
    assert keyword.autoflush is False


ORG, PERSON = uuid7(), uuid7()


@pytest.mark.parametrize(
    ("module", "arguments", "person", "method", "path", "label"),
    [
        ("comms.jobs.export_worker", (ORG, PERSON), PERSON,
         "EXPORT", "/internal/comms/exports", None),
        ("comms.jobs.retention_worker", (ORG,), None,
         "RETENTION", "/internal/comms/retention", "Scheduled Comms retention"),
        ("comms.jobs.schedule_worker", (ORG, PERSON), PERSON,
         "SCHEDULE", "/internal/comms/schedules", None),
        ("comms.previews.jobs", (ORG,), None,
         "PREVIEW", "/internal/comms/link-previews", None),
        ("sandbox.automations.delivery", (ORG, PERSON), PERSON,
         "AUTOMATION", "/internal/automations/posts", None),
        ("platform.scheduling.execution", (), None,
         "SCHEDULE", "/internal/reports/scheduler", None),
        ("platform.scheduling.post_execution", (), None,
         "SCHEDULE", "/internal/boards/post-scheduler", None),
        ("platform.scheduling.reminder_execution", (), None,
         "SCHEDULE", "/internal/boards/event-reminders", None),
        ("platform.scheduling.retention", (), None,
         "RETENTION", "/internal/scheduling/retention", "Scheduled retention"),
    ],
)  # fmt: skip
def test_each_worker_session_names_its_work_in_the_audit_log(
    module, arguments, person, method, path, label
) -> None:
    open_session = import_module(f"app.systems.{module}")._session
    engine = create_engine("sqlite://")

    first, second = open_session(engine, *arguments), open_session(engine, *arguments)
    context = first.info["audit_context"]

    assert first.get_bind() is engine
    # A worker with no organization argument keeps the one its pass is bound to.
    assert session_organization(first) == (ORG if arguments else current_worker_organization())
    assert session_organization(first) is not None
    assert (context.performed_by, context.request_method, context.request_path) == (
        person, method, path,
    )  # fmt: skip
    assert context.actor_label == label
    assert context.request_id is not None
    assert context.request_id != second.info["audit_context"].request_id
