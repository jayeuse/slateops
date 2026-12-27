"""One time match for records, calculated fields, checks and rules, with the words of each."""

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException

from app.systems.openview.automations import service as calculated
from app.systems.sandbox.automations import service as rules
from app.systems.sandbox.guards import service as guards
from app.systems.sandbox.records import router as records

READ_AT = datetime(2026, 12, 6, 14, 0, 0, 123456, tzinfo=UTC)
NO_STORE = {"Cache-Control": "private, no-store"}


@pytest.mark.parametrize(
    ("match", "changed", "headers"),
    [
        pytest.param(records._require_current_revision, "Record changed", None, id="record"),
        pytest.param(calculated.require_current_revision, "Field changed", NO_STORE, id="field"),
        pytest.param(guards.require_current_guard_revision, "Guard changed", NO_STORE, id="guard"),
        pytest.param(
            rules.require_current_automation_revision, "Automation changed", NO_STORE, id="rule"
        ),
    ],
)
def test_a_save_must_name_the_time_the_caller_read(
    match: Any, changed: str, headers: dict[str, str] | None
) -> None:
    row = SimpleNamespace(updated_at=READ_AT)
    current = "2026-12-06T14:00:00.123456+00:00"
    for token in (current, f'"{current}"', f' W/"{current}" ', "2026-12-06T22:00:00.123456+08:00"):
        match(row, token)

    with pytest.raises(HTTPException) as missing:
        match(row, None)
    assert (missing.value.status_code, missing.value.detail) == (428, "If-Match required")
    assert missing.value.headers == headers

    for token in ("", '"not-a-date"', '"2026-12-06T14:00:00.123456"', '"2026-12-06T14:00:00Z"'):
        with pytest.raises(HTTPException) as refused:
            match(row, token)
        assert (refused.value.status_code, refused.value.detail) == (412, changed)
        assert refused.value.headers == headers
