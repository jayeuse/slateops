"""Every CSV export marks the same text, whichever page it came from."""

import csv
import io
from collections.abc import Callable
from datetime import UTC, datetime
from uuid import uuid4

import pytest

from app.common.spreadsheet_text import safe_text
from app.systems.manage.audit.export import encode_audit_csv
from app.systems.manage.audit.schemas import AuditLogResponse
from app.systems.openview.worksheets.export_files import csv_text


def audit_target(label: str) -> str:
    """The Target cell of an audit export for an entry with this label."""

    entry = AuditLogResponse(
        id=uuid4(),
        created_at=datetime(2026, 11, 24, tzinfo=UTC),
        performed_by=None,
        action="create",
        entity_type="modules",
        entity_id=None,
        target_label=label,
        department_id=None,
        before=None,
        after=None,
        request_id=None,
        request_method=None,
        request_path=None,
        actor_label=None,
        note=None,
    )
    return list(csv.reader(io.StringIO(encode_audit_csv([entry]).decode(), newline="")))[1][4]


@pytest.mark.parametrize("export", [safe_text, csv_text, audit_target])
@pytest.mark.parametrize(
    ("text", "written"),
    [
        ("=1+1", "'=1+1"),
        ("  -2", "'  -2"),
        ("\tcode", "'\tcode"),
        ("\rline", "'\rline"),
        ("\nline", "'\nline"),
        ("\ufeff=1+1", "'\ufeff=1+1"),
        (" \ufeff @here", "' \ufeff @here"),
        ("\ufeffplain", "\ufeffplain"),
        ("plain", "plain"),
    ],
)
def test_every_export_marks_the_same_text(
    export: Callable[[str], str], text: str, written: str
) -> None:
    assert export(text) == written
