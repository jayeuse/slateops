"""A sheet lookup whose source is a calculated field acts as the result type of that field.

The value rows are written by hand, as in ``record_queries/test_calculated_query_integration``.
"""

import csv
import io
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy.orm import Session

from app.systems.access.policy.models import AccessLevel
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.openview.worksheets.export import build_export
from app.systems.openview.worksheets.models import WorksheetRow, WorksheetRowLink
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.fields.models import Field, FieldType
from tests.rbac.support import _client, add_module, make_group_access
from tests.worksheets.support import SheetWorld, Students, add_students, sheet_world

pytestmark = pytest.mark.integration

PAID = "0190f3a0-0000-7000-8000-000000000001"
EXPRESSION = "{f:00000000-0000-7000-8000-000000000000} * 1"


@pytest.fixture(scope="module")
def application() -> Iterator[FastAPI]:
    from app.main import create_app

    built = create_app()
    yield built
    built.dependency_overrides.clear()


class World:
    """One row linked to Alice, with a lookup of her calculated average and fee status."""

    def __init__(self, application: FastAPI, db: Session) -> None:
        self.application, self.db = application, db
        self.sheets: SheetWorld = sheet_world(db)
        owner = self.sheets.owner
        self.students: Students = add_students(db, self.sheets, [owner])
        fees = add_module(db, self.sheets.department, "Fees")
        make_group_access(db, [owner], self.sheets.department, fees, level=AccessLevel.READ)
        status = Field(
            org_id=fees.org_id, module_id=fees.id, name="Status", type=FieldType.SELECT,
            position=0, config={"options": [{"id": PAID, "label": "Paid"}]},
        )
        db.add(status)
        db.flush()
        average = self._calculated("Average", 2, "formula", "decimal")
        fee_status = self._calculated(
            "Fee status", 3, "lookup", "select", source_field_id=str(status.id)
        )
        for field, value in ((average, "87.5"), (fee_status, PAID)):
            db.add(CalculatedValue(org_id=field.org_id, record_id=self.students.alice.id,
                                   field_id=field.id, value=value))
        self.columns: list[dict[str, Any]] = [
            {"key": "c1", "name": "Student", "type": "link",
             "link": {"moduleId": str(self.students.module.id)}},
            {"key": "c2", "name": "Average", "type": "lookup",
             "lookup": {"linkKey": "c1", "fieldId": str(average.id)}},
            {"key": "c3", "name": "Fee status", "type": "lookup",
             "lookup": {"linkKey": "c1", "fieldId": str(fee_status.id)}},
        ]
        sheet = self.sheets.sheet
        sheet.structure = {"structureVersion": 1, "nextColumnSeq": 4, "columns": self.columns,
                           "groups": [], "totals": {}}
        row = WorksheetRow(org_id=sheet.org_id, worksheet_id=sheet.id, position=1024, data={},
                           data_bytes=2)
        db.add(row)
        db.flush()
        db.add(WorksheetRowLink(org_id=row.org_id, worksheet_id=sheet.id, row_id=row.id,
                                column_key="c1", target_record_id=self.students.alice.id))
        sheet.live_row_count = 1
        db.flush()

    def _calculated(self, name: str, position: int, kind: str, result_type: str,
                    **config: str) -> Field:
        module = self.students.module
        field = Field(
            org_id=module.org_id, module_id=module.id, name=name, type=FieldType.CALCULATED,
            position=position,
            config={"expression": EXPRESSION, "kind": kind, "result_type": result_type,
                    "repair": None, **config},
        )
        self.db.add(field)
        self.db.flush()
        return field

    def request(self, method: str, path: str, body: dict[str, Any],
                headers: dict[str, str] | None = None) -> Any:
        client = _client(self.application, self.sheets.owner, self.db)
        return client.request(method, f"/api/worksheets{path}", json=body, headers=headers or {})

    def rows(self, **query: Any) -> list[dict[str, Any]]:
        response = self.request("POST", f"/{self.sheets.sheet.id}/rows/query", query)
        assert response.status_code == 200, response.text
        return list(response.json()["items"])

    def add_double(self) -> Any:
        """Save one more column that computes with the calculated average."""

        columns = [*self.columns, {"key": "c4", "name": "Double", "type": "computed",
                                   "computed": {"expression": "{Average} * 2"}}]
        return self.request("PUT", f"/{self.sheets.sheet.id}/structure",
                            {"columns": columns, "groups": [], "totals": {}},
                            {"If-Match": f'"{self.sheets.sheet.id}:1"'})


@pytest.fixture
def world(application: FastAPI, integration_db: Session) -> World:
    return World(application, integration_db)


def test_a_computed_column_reads_a_calculated_number(world: World) -> None:
    saved = world.add_double()

    assert saved.status_code == 200, saved.text
    assert world.rows()[0]["cells"]["c4"] == {"value": "175"}


def test_a_new_sheet_can_copy_a_computed_column_of_a_calculated_number(world: World) -> None:
    sheet = world.sheets.sheet
    sheet.structure = {
        **sheet.structure, "nextColumnSeq": 5,
        "columns": [*world.columns, {"key": "c4", "name": "Double", "type": "computed",
                                     "computed": {"expression": "{c2} * 2"}}],
    }
    world.db.flush()

    created = world.request("POST", "", {
        "record_id": str(world.sheets.record.id), "title": "Second",
        "source": {"kind": "structure", "worksheet_id": str(sheet.id)},
    })

    assert created.status_code == 201, created.text


def test_a_calculated_choice_shows_and_is_found_by_its_name(world: World) -> None:
    assert world.rows()[0]["cells"]["c3"] == {"value": "Paid"}
    assert len(world.rows(search="paid")) == 1


def test_an_export_writes_calculated_values_as_their_result_type(world: World) -> None:
    """A German workspace writes a decimal comma, and a choice as its name."""

    profile = world.db.get(WorkspaceProfile, world.sheets.sheet.org_id)
    assert profile is not None
    profile.locale = "de-DE"
    world.db.flush()

    exported = build_export(world.db, reader_id=world.sheets.owner.id,
                            worksheet_id=world.sheets.sheet.id, format="csv")

    assert list(csv.reader(io.StringIO(exported.content.decode("utf-8")))) == [
        ["Student", "Average", "Fee status"], ["Alice", "87,5", "Paid"],
    ]
