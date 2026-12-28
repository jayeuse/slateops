"""Direct candidate query shape refuses missing, unbounded, or extra input before the database."""

from collections.abc import Mapping
from typing import Any

import pytest
from pydantic import ValidationError

from app.systems.comms.direct_candidates import DirectCandidateQuery


def _assert_invalid(query: Mapping[str, str], loc: tuple, kind: str) -> None:
    with pytest.raises(ValidationError) as refused:
        DirectCandidateQuery.model_validate(dict(query))
    errors = refused.value.errors()
    assert [(error["loc"], error["type"]) for error in errors] == [(loc, kind)]


@pytest.mark.parametrize(
    ("query", "loc", "kind"),
    [
        pytest.param({}, ("q",), "missing", id="query-missing"),
        pytest.param({"q": " "}, ("q",), "string_too_short", id="query-blank"),
        pytest.param({"q": "x" * 101}, ("q",), "string_too_long", id="query-over-100"),
        pytest.param(
            {"q": "x", "limit": "0"}, ("limit",), "greater_than_equal", id="limit-below-one",
        ),
        pytest.param(
            {"q": "x", "limit": "21"}, ("limit",), "less_than_equal", id="limit-above-twenty",
        ),
        pytest.param(
            {"q": "x", "limit": "1.5"}, ("limit",), "int_parsing", id="limit-not-integer",
        ),
        pytest.param(
            {"q": "x", "unknown": "value"}, ("unknown",), "extra_forbidden", id="unknown-field",
        ),
    ],
)
def test_direct_candidate_query_refuses_invalid_input(
    query: Mapping[str, str], loc: tuple, kind: str,
) -> None:
    _assert_invalid(query, loc, kind)


def test_direct_candidate_query_accepts_trimmed_bounded_text_and_limit() -> None:
    default = DirectCandidateQuery.model_validate({"q": "x"})
    assert (default.q, default.limit) == ("x", 20)
    trimmed = DirectCandidateQuery.model_validate({"q": "  x  ", "limit": "1"})
    assert (trimmed.q, trimmed.limit) == ("x", 1)
    maximum = DirectCandidateQuery.model_validate({"q": "x" * 100, "limit": "20"})
    assert (maximum.q, maximum.limit) == ("x" * 100, 20)
    typed: dict[str, Any] = {"q": "x", "limit": "20"}
    parsed = DirectCandidateQuery.model_validate(typed)
    assert parsed.limit == 20
