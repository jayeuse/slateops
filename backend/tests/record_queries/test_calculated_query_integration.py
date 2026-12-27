"""U6: calculated values on every read path, against PostgreSQL (AC-9, D9, D6).

A calculated value is stored in ``calculated_values`` (D6) and read exactly like a
record field, denying or granting nothing of its own (D9). These tests write the value
rows directly: the read contract is U6's subject, and the recompute seam has its own
file. AC-9 covers filter, sort, group and chart by a stored value; D9 covers a reader
of the record who cannot read the source module; D6 covers the report snapshot that
freezes a stored value at run time.

Two paths read a projection through their own connection (CSV export and Report runs),
so those tests reuse ``export_world``, the owned committed world of this folder.

Run only on the runner-owned disposable stack. The focused command is:

    python3 scripts/run_tests.py backend section api --layer integration \\
        --match test_calculated_query_integration
"""

from __future__ import annotations

import csv
import io
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI, HTTPException
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User
from app.systems.openview.reports.models import Report
from app.systems.openview.reports.run_service import capture_report_snapshot
from app.systems.openview.worksheets.models import WorksheetRow, WorksheetRowLink
from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.aggregation import aggregate_records
from app.systems.sandbox.records.grouping import query_grouped_records
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.query import query_records
from app.systems.sandbox.records.query_schemas import (
    GroupedAggregateQuery,
    GroupedRecordQuery,
    QueryDefinition,
    RecordQuery,
)
from tests.rbac.support import _client, add_module, make_group_access, organization
from tests.record_queries.export_http_support import ExportWorld
from tests.record_queries.export_http_support import export_world as export_world
from tests.record_queries.export_http_support import fake_provider as fake_provider
from tests.record_queries.export_http_support import (
    fake_provider_account as fake_provider_account,
)
from tests.record_queries.support import READER, route_actor, route_client
from tests.route_app_support import route_app
from tests.worksheets.support import STRUCTURE, sheet_world

pytestmark = pytest.mark.integration

BAND_A = "band-a"
BAND_B = "band-b"
STATUS_PAID = "0190f3a0-0000-7000-8000-000000000001"
STATUS_PART_PAID = "0190f3a0-0000-7000-8000-000000000002"
STATUS_OPEN = "0190f3a0-0000-7000-8000-000000000003"


def calculated_config(result_type: str) -> dict[str, Any]:
    return {
        "expression": "{f:00000000-0000-7000-8000-000000000000} * 1",
        "kind": "formula",
        "result_type": result_type,
        "repair": None,
    }


def stored(db: Session, record: Record, field: Field, value: Any) -> None:
    """One value row, written per row: the table is unaudited (D6a)."""

    db.add(
        CalculatedValue(org_id=record.org_id, record_id=record.id, field_id=field.id, value=value)
    )
    db.flush()


def reference(field: Field, result_type: str) -> dict[str, Any]:
    return {"field_id": field.id, "expected_type": result_type}


@dataclass(frozen=True)
class Payable:
    db: Session
    department: Department
    module: Module
    source_module: Module
    name: Field
    team: Field
    budget: Field
    take_home: Field
    remaining: Field
    band: Field
    records: list[Record]

    def decimal_ref(self, field: Field) -> dict[str, Any]:
        return reference(field, "decimal")


def _module_field(
    module: Module,
    name: str,
    kind: FieldType | str,
    position: int,
    config: dict[str, Any] | None = None,
) -> Field:
    return Field(
        org_id=module.org_id,
        module_id=module.id,
        name=name,
        type=kind,
        position=position,
        required=False,
        config=config or {},
    )


@pytest.fixture
def payable(query_db: Session) -> Payable:
    """A readable Payable module and a Paylist module its rollups read."""

    db = query_db
    department = Department(org_id=organization(db).id, department_name=f"reads-{uuid7()}")
    db.add(department)
    db.flush()
    module = add_module(db, department, "Payable")
    source_module = add_module(db, department, "Paylist")

    name = _module_field(module, "Invoice", FieldType.TEXT, 0)
    team = _module_field(module, "Team", FieldType.TEXT, 1)
    budget = _module_field(module, "Budget", FieldType.NUMBER, 2)
    take_home = _module_field(
        module, "Take-home pay", FieldType.CALCULATED, 3, calculated_config("decimal")
    )
    remaining = _module_field(
        module,
        "Remaining",
        FieldType.CALCULATED,
        4,
        {**calculated_config("decimal"), "kind": "rollup"},
    )
    band = _module_field(module, "Band", FieldType.CALCULATED, 5, calculated_config("select"))
    salary = _module_field(source_module, "Salary", FieldType.NUMBER, 0)
    db.add_all([name, team, budget, take_home, remaining, band, salary])
    db.flush()

    records = [
        Record(
            org_id=module.org_id,
            module_id=module.id,
            data={str(name.id): label, str(team.id): team_name, str(budget.id): amount},
        )
        for label, team_name, amount in (
            ("Alpha", "North", 100000),
            ("Beta", "North", 50000),
            ("Gamma", "South", 20000),
            ("Delta", "South", 20000),
        )
    ]
    db.add_all(records)
    db.flush()
    for record, values in zip(
        records,
        (
            ("12750", "9000", BAND_A),
            ("8000", "15000", BAND_A),
            ("20000", None, BAND_B),
            (None, None, None),
        ),
        strict=True,
    ):
        for field, value in zip((take_home, remaining, band), values, strict=True):
            if value is not None:
                stored(db, record, field, value)
    return Payable(
        db,
        department,
        module,
        source_module,
        name,
        team,
        budget,
        take_home,
        remaining,
        band,
        records,
    )


@pytest.fixture(scope="module")
def application() -> Iterator[FastAPI]:
    built = route_app()
    yield built
    built.dependency_overrides.clear()


def test_a_view_filters_by_a_stored_value_ac9(payable: Payable) -> None:
    """AC-9: "Take-home pay > 12000" answers from the value table, ordered by Remaining."""

    definition = QueryDefinition(
        columns=[payable.decimal_ref(payable.take_home)],
        filters=[{**payable.decimal_ref(payable.take_home), "operator": "gt", "value": "12000"}],
        sort=[{**payable.decimal_ref(payable.remaining), "direction": "desc"}],
    )

    result = query_records(
        payable.db,
        RecordQuery(module_id=payable.module.id, definition=definition),
        reader=READER,
    )

    alpha, _beta, gamma, _delta = payable.records
    assert [item.id for item in result.items] == [alpha.id, gamma.id]
    assert result.pagination.total == 2


def test_a_query_page_carries_the_requested_calculated_column(payable: Payable) -> None:
    """Spec 3.5/1.3: one value per requested field, and no calculated key in ``data``."""

    definition = QueryDefinition(columns=[payable.decimal_ref(payable.take_home)])
    result = query_records(
        payable.db,
        RecordQuery(module_id=payable.module.id, definition=definition),
        reader=READER,
    )

    by_id = {item.id: item for item in result.items}
    alpha = by_id[payable.records[0].id]
    assert alpha.calculated == {str(payable.take_home.id): "12750"}
    assert str(payable.take_home.id) not in alpha.data
    # A record with no value row carries an empty object, not a missing key.
    assert by_id[payable.records[3].id].calculated == {}


def test_a_group_by_a_calculated_select_counts_stored_options(payable: Payable) -> None:
    """AC-9: a chart groups by a calculated select, then renders its members."""

    grouped = query_grouped_records(
        payable.db,
        GroupedRecordQuery(
            module_id=payable.module.id,
            definition=QueryDefinition(columns=[payable.decimal_ref(payable.take_home)]),
            group_by=reference(payable.band, "select"),
            selected_group={"kind": "value", "value": BAND_A},
        ),
        reader=READER,
    )

    assert [(group.value, group.count) for group in grouped.groups] == [
        (BAND_A, 2),
        (BAND_B, 1),
        (None, 1),
    ]
    assert [item.id for item in grouped.items] == [payable.records[0].id, payable.records[1].id]
    assert grouped.items[0].calculated == {str(payable.take_home.id): "12750"}


def test_a_chart_sums_a_calculated_decimal(payable: Payable) -> None:
    """AC-9: a chart sums a stored decimal through the same value table."""

    result = aggregate_records(
        payable.db,
        GroupedAggregateQuery(
            module_id=payable.module.id,
            definition=QueryDefinition(columns=[]),
            aggregation="sum",
            measure=payable.decimal_ref(payable.take_home),
            dimension=reference(payable.team, "text"),
        ),
        reader=READER,
    )

    assert [(item.key, item.value, item.record_count) for item in result.items] == [
        ("North", 20750, 2),
        ("South", 20000, 2),
    ]


def add_lookup(payable: Payable, source: Field, name: str, result_type: str) -> Field:
    """A calculated lookup on Payable that copies ``source``, a Paylist field."""

    field = _module_field(
        payable.module,
        name,
        FieldType.CALCULATED,
        6,
        {
            **calculated_config(result_type),
            "kind": "lookup",
            "source_field_id": str(source.id),
        },
    )
    payable.db.add(field)
    payable.db.flush()
    return field


@pytest.fixture
def status(payable: Payable) -> Field:
    """A lookup of a select in another module: only that module holds the options."""

    source = _module_field(
        payable.source_module,
        "Status",
        FieldType.SELECT,
        1,
        {
            "options": [
                {"id": STATUS_PAID, "label": "Paid"},
                {"id": STATUS_PART_PAID, "label": "Partly paid"},
                {"id": STATUS_OPEN, "label": "Open"},
            ]
        },
    )
    payable.db.add(source)
    payable.db.flush()
    field = add_lookup(payable, source, "Pay status", "select")
    for record, option in zip(
        payable.records, (STATUS_PAID, STATUS_PART_PAID, STATUS_OPEN), strict=False
    ):
        stored(payable.db, record, field, option)
    return field


def matching_names(payable: Payable, **definition: Any) -> list[str]:
    result = query_records(
        payable.db,
        RecordQuery(
            module_id=payable.module.id,
            definition=QueryDefinition(
                columns=[reference(payable.name, "text")],
                sort=[{**reference(payable.name, "text"), "direction": "asc"}],
                **definition,
            ),
        ),
        reader=READER,
    )
    return [item.data[str(payable.name.id)] for item in result.items]


@pytest.mark.parametrize(
    ("operator", "value", "expected"),
    [
        ("eq", STATUS_PAID, ["Alpha"]),
        ("neq", STATUS_PAID, ["Beta", "Gamma"]),
        ("in", [STATUS_PAID, STATUS_OPEN], ["Alpha", "Gamma"]),
        # "Contains" compares labels: "Paid" is also in "Partly paid".
        ("contains", STATUS_PAID, ["Alpha", "Beta"]),
    ],
)
def test_a_filter_on_a_looked_up_choice_uses_the_source_options(
    payable: Payable, status: Field, operator: str, value: Any, expected: list[str]
) -> None:
    predicate = {**reference(status, "select"), "operator": operator, "value": value}

    assert matching_names(payable, filters=[predicate]) == expected


def test_a_filter_refuses_an_option_the_source_does_not_have(
    payable: Payable, status: Field
) -> None:
    predicate = {**reference(status, "select"), "operator": "eq", "value": str(uuid7())}

    with pytest.raises(HTTPException) as refused:
        matching_names(payable, filters=[predicate])

    assert refused.value.status_code == 409


def test_search_reads_the_label_of_a_looked_up_choice(payable: Payable, status: Field) -> None:
    fields = [reference(status, "select")]

    assert matching_names(payable, search="paid", search_fields=fields) == ["Alpha", "Beta"]
    # The stored option ID is not text that a person can see.
    assert matching_names(payable, search=STATUS_OPEN, search_fields=fields) == []


def test_blank_checks_treat_calculated_text_like_stored_text(payable: Payable) -> None:
    source = _module_field(payable.source_module, "Note", FieldType.TEXT, 2)
    payable.db.add(source)
    payable.db.flush()
    note = add_lookup(payable, source, "Pay note", "text")
    for record, value in zip(payable.records, ("Checked", "", "   "), strict=False):
        stored(payable.db, record, note, value)
    ref = reference(note, "text")

    assert matching_names(payable, filters=[{**ref, "operator": "blank"}]) == [
        "Beta",
        "Delta",
        "Gamma",
    ]
    assert matching_names(payable, filters=[{**ref, "operator": "not_blank"}]) == ["Alpha"]


def test_the_field_catalog_gives_the_choices_of_a_lookup_to_readers_of_its_source(
    payable: Payable, status: Field
) -> None:
    """A screen can offer the choices, but a reader who cannot open the source module
    does not learn the choices that no record they read uses."""

    def options(actor: User) -> Any:
        with route_client(payable.db, actor) as client:
            response = client.get(f"/api/views/data-sources/{payable.module.id}/fields")
        assert response.status_code == 200, response.text
        found = {item["id"]: item for item in response.json()["items"]}
        return found[str(status.id)]["config"].get("options")

    outsider = route_actor(payable.db, records_read=False)
    make_group_access(
        payable.db, [outsider], payable.department, payable.module, level=AccessLevel.READ
    )

    assert options(READER) == [
        {"id": STATUS_PAID, "label": "Paid"},
        {"id": STATUS_PART_PAID, "label": "Partly paid"},
        {"id": STATUS_OPEN, "label": "Open"},
    ]
    assert options(outsider) is None
    # The answer is built for the reader; the stored configuration does not change.
    assert "options" not in status.config


def test_a_reader_of_the_record_sees_the_stored_value_d9(payable: Payable) -> None:
    """D9: no field-level hiding; the value follows read access on its record alone."""

    reader = route_actor(payable.db, records_read=False)
    make_group_access(
        payable.db, [reader], payable.department, payable.module, level=AccessLevel.READ
    )
    first = payable.records[0]
    with route_client(payable.db, reader) as client:
        record = client.get(f"/api/records/{first.id}")
        source = client.get(f"/api/records?module_id={payable.source_module.id}")

    assert record.status_code == 200, record.text
    body = record.json()
    assert body["calculated"] == {
        str(payable.take_home.id): "12750",
        str(payable.remaining.id): "9000",
        str(payable.band.id): BAND_A,
    }
    assert body["guard_warnings"] == []
    assert str(payable.take_home.id) not in body["data"]
    # The reader cannot read Paylist, which is where the rollup source lives.
    assert source.status_code == 200 and source.json()["items"] == []


def test_a_list_page_fills_calculated_for_every_record_d9(payable: Payable) -> None:
    """Spec 3.5: the plain record list fills every calculated field of the module."""

    with route_client(payable.db, READER) as client:
        response = client.get(f"/api/records?module_id={payable.module.id}&limit=10")

    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert [item["id"] for item in items] == [str(record.id) for record in payable.records]
    assert items[0]["calculated"] == {
        str(payable.take_home.id): "12750",
        str(payable.remaining.id): "9000",
        str(payable.band.id): BAND_A,
    }
    assert items[3]["calculated"] == {}
    for item in items:
        assert set(item["data"]) == {
            str(payable.name.id),
            str(payable.team.id),
            str(payable.budget.id),
        }


def add_calculated_field(world: ExportWorld) -> tuple[UUID, UUID, UUID]:
    """Commit one calculated decimal field and its value on the world's first record."""

    with Session(world.owner) as db:
        module = db.get(Module, world.module_id)
        assert module is not None
        field = _module_field(
            module, "Take-home pay", FieldType.CALCULATED, 2, calculated_config("decimal")
        )
        db.add(field)
        db.flush()
        db.add(
            CalculatedValue(
                org_id=module.org_id,
                record_id=world.record_ids[0],
                field_id=field.id,
                value="12750",
            )
        )
        db.commit()
        return module.org_id, module.id, field.id


def test_a_csv_export_contains_the_stored_value(export_world: ExportWorld) -> None:
    """Spec 7: CSV cells read ``projected_value``, so an export shows calculated columns."""

    _org_id, _module_id, field_id = add_calculated_field(export_world)

    response = export_world.client.post(
        "/api/records/export",
        json=export_world.payload(
            definition={
                "columns": [
                    {"field_id": str(export_world.label_id), "expected_type": "text"},
                    {"field_id": str(export_world.amount_id), "expected_type": "decimal"},
                    {"field_id": str(field_id), "expected_type": "decimal"},
                ],
                "sort": [
                    {
                        "field_id": str(export_world.amount_id),
                        "expected_type": "decimal",
                        "direction": "asc",
                    }
                ],
            },
        ),
    )

    assert response.status_code == 200, response.text
    assert list(csv.reader(io.StringIO(response.text))) == [
        ["Label", "Amount", "Take-home pay"],
        ["Alpha", "2", "12750"],
        ["Gamma", "3", ""],
        ["Beta", "10", ""],
    ]


def test_a_report_run_snapshot_freezes_the_stored_value(export_world: ExportWorld) -> None:
    """D6/D9: a report reads the stored value at run time and keeps it in its snapshot."""

    org_id, module_id, field_id = add_calculated_field(export_world)
    with Session(export_world.owner) as db:
        report = Report(
            org_id=org_id,
            module_id=module_id,
            name="Payroll",
            recipe={
                "version": 1,
                "fields": [{"field_id": str(field_id), "expected_type": "decimal"}],
            },
        )
        db.add(report)
        db.commit()
        report_id = report.id
    try:
        first = capture_report_snapshot(export_world.owner, report_id, None, org_id=org_id)
        assert [cells for _record_id, cells in first.rows] == [["12750"], [""], [""]]
        with Session(export_world.owner) as db:
            row = db.get(CalculatedValue, (org_id, export_world.record_ids[0], field_id))
            assert row is not None
            row.value = "999"
            db.commit()
        # The snapshot froze the value the run read; a later save cannot rewrite it.
        assert b"12750" in first.csv_bytes
        later = capture_report_snapshot(export_world.owner, report_id, None, org_id=org_id)
        assert b"999" in later.csv_bytes
    finally:
        with Session(export_world.owner) as db:
            report = db.get(Report, report_id)
            if report is not None:
                db.delete(report)
                db.commit()
            field = db.get(Field, field_id)
            if field is not None:
                db.delete(field)
                db.commit()


def test_a_sheet_lookup_reads_a_calculated_source(
    integration_db: Session, application: FastAPI
) -> None:
    """Spec 7: a lookup whose source field is calculated reads the value table."""

    db = integration_db
    world = sheet_world(db)
    module = add_module(db, world.department, "Paylist")
    make_group_access(db, [world.owner], world.department, module, level=AccessLevel.READ)
    salary = _module_field(module, "Salary", FieldType.NUMBER, 0)
    take_home = _module_field(
        module, "Take-home pay", FieldType.CALCULATED, 1, calculated_config("decimal")
    )
    db.add_all([salary, take_home])
    db.flush()
    record = Record(org_id=module.org_id, module_id=module.id, data={str(salary.id): 15000})
    db.add(record)
    db.flush()
    stored(db, record, take_home, "12750")
    world.sheet.structure = {
        **STRUCTURE,
        "nextColumnSeq": 3,
        "columns": [
            {"key": "c1", "name": "Paylist", "type": "link", "link": {"moduleId": str(module.id)}},
            {
                "key": "c2",
                "name": "Take-home pay",
                "type": "lookup",
                "lookup": {"linkKey": "c1", "fieldId": str(take_home.id)},
            },
        ],
    }
    row = WorksheetRow(
        org_id=world.sheet.org_id,
        worksheet_id=world.sheet.id,
        position=1024,
        data={},
        data_bytes=64,
    )
    db.add(row)
    db.flush()
    db.add(
        WorksheetRowLink(
            org_id=row.org_id,
            worksheet_id=row.worksheet_id,
            row_id=row.id,
            column_key="c1",
            target_record_id=record.id,
        )
    )
    db.flush()

    response = _client(application, world.owner, db).post(
        f"/api/worksheets/{world.sheet.id}/rows/query", json={}
    )

    assert response.status_code == 200, response.text
    assert response.json()["items"][0]["cells"]["c2"] == {"value": "12750"}
