"""Comms search request shape refuses invalid filters and dates before any database query."""

from collections.abc import Mapping
from datetime import UTC, date, datetime
from typing import Any

import pytest
from pydantic import ValidationError

from app.systems.comms.search import CommsSearchRequest, _midnight

REFERENCE = "00000000-0000-4000-8000-000000000001"


def _assert_invalid(query: Mapping[str, str], loc: tuple, kind: str) -> None:
    with pytest.raises(ValidationError) as refused:
        CommsSearchRequest.model_validate(dict(query))
    errors = refused.value.errors()
    assert [(error["loc"], error["type"]) for error in errors] == [(loc, kind)]


@pytest.mark.parametrize(
    ("query", "loc", "kind"),
    [
        pytest.param(
            {"q": "comet", "limit": "0"}, ("limit",), "greater_than_equal",
            id="limit-below-one",
        ),
        pytest.param(
            {"q": "comet", "limit": "101"}, ("limit",), "less_than_equal",
            id="limit-above-one-hundred",
        ),
        pytest.param(
            {"q": "comet", "offset": "-1"}, ("offset",), "greater_than_equal",
            id="offset-negative",
        ),
        pytest.param(
            {"q": "comet", "offset": "9007199254740992"}, ("offset",), "less_than_equal",
            id="offset-above-watermark",
        ),
        pytest.param(
            {"q": "x" * 4001}, ("q",), "string_too_long", id="query-over-4000",
        ),
        pytest.param({"q": "\x00"}, ("q",), "value_error", id="query-nul"),
        pytest.param(
            {"q": "comet", "from": "not-a-uuid"}, ("from",), "uuid_parsing",
            id="sender-not-uuid",
        ),
        pytest.param(
            {"q": "comet", "in": "bad"}, ("in",), "uuid_parsing", id="conversation-not-uuid",
        ),
        pytest.param(
            {"q": "comet", "has": "anything"}, ("has",), "literal_error", id="has-not-literal",
        ),
        pytest.param(
            {"q": "comet", "is": "deleted"}, ("is",), "literal_error", id="state-not-literal",
        ),
        pytest.param(
            {"q": "comet", "sort_by": "body"}, ("sort_by",), "enum", id="sort-by-unknown",
        ),
        pytest.param(
            {"q": "comet", "on": "2026-02-30"}, ("on",), "date_from_datetime_parsing",
            id="on-impossible-date",
        ),
        pytest.param(
            {"q": "comet", "on": "2026-10-19T00:00:00Z"}, ("on",), "value_error",
            id="on-with-time",
        ),
        pytest.param(
            {"q": "comet", "after": "2026-10-20", "before": "2026-10-19"}, (),
            "value_error", id="after-not-before",
        ),
        pytest.param(
            {"q": "comet", "after": "2026-10-19", "before": "2026-10-19"}, (),
            "value_error", id="after-equals-before",
        ),
        pytest.param(
            {"q": "comet", "org_id": REFERENCE}, ("org_id",), "extra_forbidden",
            id="org-id-forbidden",
        ),
    ],
)
def test_search_request_refuses_invalid_query(
    query: Mapping[str, str], loc: tuple, kind: str,
) -> None:
    _assert_invalid(query, loc, kind)


def test_search_request_accepts_defaults_bounds_and_filter_values() -> None:
    default = CommsSearchRequest.model_validate({"q": "  comet  "})
    assert (default.q, default.limit, default.offset) == ("comet", 25, 0)
    lower = CommsSearchRequest.model_validate({"q": "comet", "limit": "1", "offset": "0"})
    assert (lower.limit, lower.offset) == (1, 0)
    upper = CommsSearchRequest.model_validate(
        {"q": "x" * 4000, "limit": "100", "offset": "9007199254740991"}
    )
    assert (len(upper.q), upper.limit, upper.offset) == (4000, 100, 9007199254740991)
    filters: dict[str, Any] = {
        "q": "comet",
        "from": REFERENCE,
        "in": REFERENCE,
        "has": "record",
        "is": "thread",
        "sort_by": "created_at",
        "sort_order": "desc",
        "after": "2026-10-19",
        "before": "2026-10-20",
        "on": "2026-10-19",
    }
    parsed = CommsSearchRequest.model_validate(filters)
    assert (
        str(parsed.sender_id),
        str(parsed.conversation_id),
        parsed.has,
        parsed.state,
        parsed.sort_by,
        parsed.sort_order,
    ) == (REFERENCE, REFERENCE, "record", "thread", "created_at", "desc")
    assert (str(parsed.after), str(parsed.before), str(parsed.on)) == (
        "2026-10-19", "2026-10-20", "2026-10-19",
    )
    for has, state, sort_by in (
        ("file", "pinned", "relevance"),
        ("link", "pinned", "relevance"),
        ("file", "thread", "created_at"),
        ("link", "thread", "created_at"),
        ("record", "pinned", "created_at"),
    ):
        assert CommsSearchRequest.model_validate(
            {"q": "comet", "has": has, "is": state, "sort_by": sort_by}
        ).has == has
    empty = CommsSearchRequest.model_validate({})
    assert (empty.q, empty.limit, empty.offset) == ("", 25, 0)


def test_search_date_boundary_starts_at_utc_midnight() -> None:
    assert _midnight(date(2026, 10, 19)) == datetime(2026, 10, 19, tzinfo=UTC)
