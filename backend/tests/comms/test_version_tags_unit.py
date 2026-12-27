"""A version tag may not change for the same row: an open screen holds the old one."""

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from fastapi import HTTPException, Response

from app.systems.comms.conversations import service as conversations
from app.systems.comms.messages import thread_state
from app.systems.comms.messages.mutations import message_version
from app.systems.comms.messages.schemas import Tombstone
from app.systems.comms.moderation import service as moderation
from app.systems.comms.settings import preferences
from app.systems.comms.settings import service as settings
from app.systems.comms.templates import router as templates

A, B, C = (UUID(int=value) for value in (1, 2, 3))
AT = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _thread() -> str:
    row: Any = SimpleNamespace(
        id=A, name="Plan", resolved=False, locked=True, archived=False, updated_at=AT
    )
    message: Any = SimpleNamespace(reply_count=2, last_reply_at=AT)
    return thread_state.version(row, message)


def _template() -> str:
    row: Any = SimpleNamespace(id=A, org_id=B, revision=3, document={"kind": "channel"})
    return templates.version(row)


def _message() -> str:
    return message_version(
        Tombstone(
            id=A,
            org_id=B,
            conversation_id=C,
            seq=4,
            author_id=A,
            client_key=B,
            created_at=AT,
            parent_id=None,
            reply_to_id=None,
            also_send_to_channel=False,
            thread=None,
            state="deleted",
            deleted_at=AT,
        )
    )


def _report() -> str:
    report: Any = SimpleNamespace(
        id=A,
        org_id=B,
        created_at=AT,
        updated_at=AT,
        conversation_id=C,
        message_id=A,
        reporter_id=B,
        reason="Spam",
        status="open",
    )
    message: Any = SimpleNamespace(mutation_generation=2, is_deleted=False, deleted_at=None)
    return moderation.report_version(report, message)


def _preferences() -> str:
    response = Response()
    value: Any = SimpleNamespace(model_dump_json=lambda exclude_unset: '{"notify":"all"}')
    preferences._version(response, value)
    return response.headers["ETag"]


@pytest.mark.parametrize(
    ("tag", "expected"),
    [
        pytest.param(
            _thread, "ad101aaa739f8d4c89cf2303fadbcd47a580d7f73e90bfd85130e9a50e8f7a40", id="thread"
        ),
        pytest.param(
            _template,
            "7d195adf918b20088814a8de8e749f39a6dfaa54ffe672b5a004ccd81861d188",
            id="template",
        ),
        pytest.param(
            _message,
            "47ab3d07ab0ec9cb4684795a252b6ff8e691b36bcdab85d0b125dd84b6c4139a",
            id="message",
        ),
        pytest.param(
            _report, "3b4d0831f39184aada6e6908041a34a35e6a08c09af834837e718f01bf0c8c79", id="report"
        ),
        pytest.param(
            _preferences,
            "54436784d15166be64da7b778f0a57aa266b62f6df78ff0e729ac175888eaec1",
            id="preferences",
        ),
    ],
)
def test_the_same_row_keeps_its_version_tag(tag: Any, expected: str) -> None:
    assert tag() == f'"{expected}"'


def test_an_old_or_missing_tag_is_refused_in_the_words_of_its_screen(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(conversations, "version", lambda *_a: '"now"')
    monkeypatch.setattr(settings, "version", lambda *_a: '"now"')
    row: Any = object()
    for match, changed in (
        (lambda value: conversations.match(row, row, value), "Resource changed"),
        (lambda value: settings.match(row, {"kind": "workspace"}, value), "Configuration changed"),
        (lambda value: moderation.match(value, '"now"'), "Resource changed"),
    ):
        match('"now"')
        for value, status, code, message in (
            (None, 428, "comms_precondition_required", "If-Match is required"),
            ('"old"', 412, "comms_precondition_failed", changed),
        ):
            with pytest.raises(HTTPException) as refused:
                match(value)
            assert refused.value.status_code == status
            assert refused.value.detail == {"code": code, "message": message}
