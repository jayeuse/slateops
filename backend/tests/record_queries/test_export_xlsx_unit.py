"""XLSX header colors match the light theme CSS without PostgreSQL."""

import io
import re
from datetime import UTC, datetime
from zipfile import ZipFile

import pytest
from defusedxml import ElementTree
from uuid6 import uuid7

from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.records.export import ExportContext
from app.systems.sandbox.records.export_xlsx import THEME_ACCENTS, encode_xlsx
from app.systems.sandbox.records.query_schemas import ExportRequest
from tests.repository import REPOSITORY_ROOT

NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


@pytest.mark.parametrize("theme", ["slate", "whiteboard", "stockroom"])
def test_xlsx_theme_header_matches_the_light_css(theme: str) -> None:
    css_root = REPOSITORY_ROOT / "frontend/src/app"
    css = css_root / ("globals.css" if theme == "slate" else f"themes/{theme}.css")
    action = re.search(r"--action:\s*(#[a-fA-F0-9]{6})", css.read_text())
    assert action is not None
    accent = action.group(1)
    assert THEME_ACCENTS[theme] == accent

    field = Field(id=uuid7(), name="Amount", type=FieldType.TEXT, position=0, config={})
    payload = ExportRequest.model_validate(
        {
            "module_id": str(uuid7()),
            "definition": {"columns": [{"field_id": str(field.id), "expected_type": "text"}]},
            "format": "xlsx",
            "include_details": False,
            "accent": "theme",
        }
    )
    context = ExportContext(
        module_name="Records",
        view_name=None,
        actor_name="Reader",
        generated_at=datetime(2026, 10, 8, 16, 30, tzinfo=UTC),
        timezone="UTC",
        theme=theme,
        filter_summary="",
    )
    content, count = encode_xlsx([], [field], payload, context)
    assert count == 0

    with ZipFile(io.BytesIO(content)) as archive:
        sheet = ElementTree.fromstring(archive.read("xl/worksheets/sheet1.xml"))
        styles = ElementTree.fromstring(archive.read("xl/styles.xml"))
    header = sheet.find(".//s:c[@r='A1']", NS)
    style = styles.find("s:cellXfs", NS)[int(header.get("s"))]
    fill = styles.find("s:fills", NS)[int(style.get("fillId"))]
    font = styles.find("s:fonts", NS)[int(style.get("fontId"))]
    assert fill.find("s:patternFill/s:fgColor", NS).get("rgb") == (
        "FF" + accent[1:].upper()
    )
    assert font.find("s:color", NS).get("rgb") == "FFFFFFFF"
