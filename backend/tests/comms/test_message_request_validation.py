"""Message send and history request shapes refuse invalid input before any database work."""

from typing import Any

import pytest
from fastapi import HTTPException
from pydantic import BaseModel, ValidationError

from app.systems.comms.messages.schemas import HistoryRequest, MessageContent, SendRequest

REFERENCE = "00000000-0000-4000-8000-000000000001"


def _send_payload(**changes: object) -> dict[str, object]:
    return {"client_key": REFERENCE, "body": "Initial route message", **changes}


def _assert_invalid(model: type[BaseModel], payload: dict[str, Any], loc: tuple, kind: str) -> None:
    with pytest.raises(ValidationError) as refused:
        model.model_validate(payload)
    errors = refused.value.errors()
    assert [(error["loc"], error["type"]) for error in errors] == [(loc, kind)]


@pytest.mark.parametrize(
    ("model", "payload", "loc", "kind"),
    [
        pytest.param(
            MessageContent, {"body": "🪁" * 4001}, ("body",), "string_too_long",
            id="body-over-4000-code-points",
        ),
        pytest.param(
            SendRequest, _send_payload(author_id=REFERENCE), ("author_id",), "extra_forbidden",
            id="author-id-forbidden",
        ),
        pytest.param(
            SendRequest, _send_payload(org_id=REFERENCE), ("org_id",), "extra_forbidden",
            id="org-id-forbidden",
        ),
        pytest.param(
            SendRequest, _send_payload(parent_id=REFERENCE), ("parent_id",), "extra_forbidden",
            id="parent-id-forbidden",
        ),
        pytest.param(
            SendRequest, _send_payload(mentions_channel="true"), ("mentions_channel",),
            "bool_type", id="mentions-channel-text",
        ),
        pytest.param(
            SendRequest, _send_payload(client_key="not-a-uuid"), ("client_key",),
            "uuid_parsing", id="client-key-not-uuid",
        ),
    ],
)
def test_message_schema_refuses_invalid_fields(
    model: type[BaseModel], payload: dict[str, Any], loc: tuple, kind: str,
) -> None:
    _assert_invalid(model, payload, loc, kind)


@pytest.mark.parametrize(
    ("model", "payload", "code"),
    [
        pytest.param(SendRequest, _send_payload(body=""), "comms_message_empty", id="empty-body"),
        pytest.param(
            SendRequest, _send_payload(body=" \n\t"), "comms_message_empty", id="blank-body",
        ),
        pytest.param(MessageContent, {"body": "\u0000"}, "comms_invalid_input", id="nul-body"),
    ],
)
def test_message_rules_refuse_invalid_text(
    model: type[BaseModel], payload: dict[str, Any], code: str,
) -> None:
    with pytest.raises(HTTPException) as refused:
        model.model_validate(payload)
    assert refused.value.status_code == 422
    assert refused.value.detail["code"] == code


def test_message_schema_accepts_valid_text_and_structural_links() -> None:
    maximum = SendRequest.model_validate(_send_payload(body="🪁" * 4000))
    assert len(maximum.body) == 4000
    attachments = SendRequest.model_validate(_send_payload(body="", attachment_ids=[REFERENCE]))
    assert (attachments.body, [str(value) for value in attachments.attachment_ids]) == (
        "", [REFERENCE],
    )
    records = SendRequest.model_validate(_send_payload(body=" \n\t", record_ids=[REFERENCE]))
    assert [str(value) for value in records.record_ids] == [REFERENCE]


@pytest.mark.parametrize(
    ("query", "loc", "kind"),
    [
        pytest.param({"limit": "0"}, ("limit",), "greater_than_equal", id="limit-below-one"),
        pytest.param(
            {"limit": "101"}, ("limit",), "less_than_equal", id="limit-above-one-hundred",
        ),
        pytest.param(
            {"after_seq": "-1"}, ("after_seq",), "greater_than_equal", id="after-seq-negative",
        ),
        pytest.param(
            {"before_seq": "0"}, ("before_seq",), "greater_than_equal", id="before-seq-zero",
        ),
        pytest.param(
            {"around_seq": "9007199254740992"}, ("around_seq",), "less_than_equal",
            id="around-seq-above-watermark",
        ),
        pytest.param({"offset": "1"}, ("offset",), "extra_forbidden", id="offset-forbidden"),
    ],
)
def test_history_request_refuses_out_of_contract_query(
    query: dict[str, str], loc: tuple, kind: str,
) -> None:
    _assert_invalid(HistoryRequest, query, loc, kind)


def test_history_request_accepts_default_and_boundary_values() -> None:
    for query, expected in (
        ({}, {"limit": 50}),
        ({"limit": "1"}, {"limit": 1}),
        ({"limit": "100"}, {"limit": 100}),
        ({"after_seq": "0"}, {"limit": 50, "after_seq": 0}),
        ({"before_seq": "1"}, {"limit": 50, "before_seq": 1}),
        ({"around_seq": "9007199254740991"}, {"limit": 50, "around_seq": 9007199254740991}),
    ):
        parsed = HistoryRequest.model_validate(query)
        assert {key: getattr(parsed, key) for key in expected} == expected
