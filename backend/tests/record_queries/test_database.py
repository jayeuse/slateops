"""SQL behavior tests; run only on the guarded disposable full-stack database."""

from datetime import UTC, datetime

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.openview.reports.models import Report
from app.systems.openview.reports.run_service import capture_report_snapshot
from app.systems.sandbox.fields.models import Field
from app.systems.sandbox.records.aggregation import aggregate_records, aggregate_snapshot_records
from app.systems.sandbox.records.export import export_snapshot
from app.systems.sandbox.records.grouping import query_grouped_records
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.records.query import compile_query, query_records, validate_fields
from app.systems.sandbox.records.query_schemas import (
    ExportRequest,
    GroupedAggregateQuery,
    GroupedAggregateSnapshotQuery,
    GroupedRecordQuery,
    WindowRecordQuery,
)
from app.systems.sandbox.records.windowing import query_window_records
from tests.conftest import create_member
from tests.rbac.support import organization
from tests.record_queries.support import READER, reference, request_for, setup_rows
from tests.record_queries.support import option_id as _option_id

pytestmark = pytest.mark.integration


@pytest.mark.parametrize(
    ("kind", "values", "threshold", "expected"),
    [
        ("decimal", ["2", "10", "9007199254740993.123456789012345678", None], "2", [1, 2]),
        ("int", [2, 10, 11, None], 2, [1, 2]),
        ("number", [2.5, 10.5, 11, None], 2.5, [1, 2]),
        ("date", ["2026-09-08", "2026-09-09", "2026-09-10", None], "2026-09-08", [1, 2]),
        (
            "datetime",
            ["2026-09-09T08:00:00+08:00", "2026-09-09T01:00:00Z", None],
            "2026-09-09T00:00:00Z",
            [1],
        ),
    ],
)
def test_typed_filter_and_sort(query_db, kind, values, threshold, expected):
    module, field, rows = setup_rows(query_db, kind, values)
    reference = {"field_id": field.id, "expected_type": kind}
    payload = request_for(
        module,
        field,
        filters=[{**reference, "operator": "gt", "value": threshold}],
        sort=[{**reference, "direction": "asc"}],
    )
    result = query_records(query_db, payload, reader=READER)
    assert [item.id for item in result.items] == [rows[index].id for index in expected]


def test_decimal_equality_preserves_exact_filter_text(query_db) -> None:
    module, field, rows = setup_rows(
        query_db,
        "decimal",
        ["1.25", "9007199254740992", "9007199254740993", None],
    )
    reference = {"field_id": field.id, "expected_type": "decimal"}
    for value, expected in (("1.25", rows[0]), ("9007199254740993", rows[2])):
        request = request_for(
            module,
            field,
            filters=[{**reference, "operator": "eq", "value": value}],
        )
        result = query_records(query_db, request, reader=READER)
        assert [item.id for item in result.items] == [expected.id]


def test_local_datetime_filter_and_sort_are_independent_of_session_timezone(query_db) -> None:
    module, field, rows = setup_rows(
        query_db,
        "datetime",
        [
            "2026-09-09T12:00",
            "2026-09-09T13:00:00+01:00",
            "2026-09-09T13:00:00Z",
        ],
    )
    query_db.connection().exec_driver_sql("SET LOCAL TIME ZONE 'Asia/Manila'")
    reference = {"field_id": field.id, "expected_type": "datetime"}

    equal = request_for(
        module,
        field,
        filters=[{**reference, "operator": "eq", "value": "2026-09-09T12:00"}],
    )
    assert {item.id for item in query_records(query_db, equal, reader=READER).items} == {
        rows[0].id,
        rows[1].id,
    }

    ordered = request_for(module, field, sort=[{**reference, "direction": "asc"}])
    result = query_records(query_db, ordered, reader=READER)
    assert [item.id for item in result.items] == [
        *sorted((rows[0].id, rows[1].id)),
        rows[2].id,
    ]


def test_empty_missing_null_and_string_are_distinct(query_db):
    module, field, rows = setup_rows(query_db, "text", [..., None, "", "x"])
    reference = {"field_id": field.id, "expected_type": "text"}
    empty = request_for(module, field, filters=[{**reference, "operator": "empty"}])
    assert {item.id for item in query_records(query_db, empty, reader=READER).items} == {
        rows[0].id,
        rows[1].id,
    }
    nonempty = request_for(module, field, filters=[{**reference, "operator": "not_empty"}])
    assert {item.id for item in query_records(query_db, nonempty, reader=READER).items} == {
        rows[2].id,
        rows[3].id,
    }


def test_blank_not_blank_suffix_and_neq_preserve_legacy_empty_semantics(query_db):
    module, field, rows = setup_rows(
        query_db, "text", [..., None, "", "  ", "AlphaSuffix", "match"]
    )
    reference = {"field_id": field.id, "expected_type": "text"}

    empty = request_for(module, field, filters=[{**reference, "operator": "empty"}])
    assert {item.id for item in query_records(query_db, empty, reader=READER).items} == {
        rows[0].id,
        rows[1].id,
    }

    blank = request_for(module, field, filters=[{**reference, "operator": "blank"}])
    assert {item.id for item in query_records(query_db, blank, reader=READER).items} == {
        rows[0].id,
        rows[1].id,
        rows[2].id,
        rows[3].id,
    }

    not_blank = request_for(module, field, filters=[{**reference, "operator": "not_blank"}])
    assert {item.id for item in query_records(query_db, not_blank, reader=READER).items} == {
        rows[4].id,
        rows[5].id,
    }

    suffix = request_for(
        module, field, filters=[{**reference, "operator": "suffix", "value": "suffix"}]
    )
    assert [item.id for item in query_records(query_db, suffix, reader=READER).items] == [
        rows[4].id
    ]

    neq = request_for(module, field, filters=[{**reference, "operator": "neq", "value": "match"}])
    assert {item.id for item in query_records(query_db, neq, reader=READER).items} == {
        rows[2].id,
        rows[3].id,
        rows[4].id,
    }


def test_select_contains_and_or_logic_and_allowlisted_search(query_db):
    module, select_field, rows = setup_rows(query_db, "select", ["Pending", "Completed", "Blocked"])
    select_field.config = {
        "options": [*select_field.config["options"], {"id": _option_id("end"), "label": "end"}]
    }
    text_field = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Summary",
        type="text",
        position=1,
        required=False,
        config={},
    )
    query_db.add(text_field)
    query_db.flush()
    rows[0].data[str(text_field.id)] = "Build dashboard"
    rows[1].data[str(text_field.id)] = "Review report"
    rows[2].data[str(text_field.id)] = "Build report"
    query_db.flush()
    select_reference = {"field_id": select_field.id, "expected_type": "select"}
    text_reference = {"field_id": text_field.id, "expected_type": "text"}

    contains = request_for(
        module,
        select_field,
        filters=[{**select_reference, "operator": "contains", "value": _option_id("end")}],
    )
    assert [item.id for item in query_records(query_db, contains, reader=READER).items] == [
        rows[0].id
    ]

    either = request_for(
        module,
        select_field,
        logic="or",
        filters=[
            {**select_reference, "operator": "eq", "value": _option_id("Pending")},
            {**text_reference, "operator": "contains", "value": "report"},
        ],
    )
    assert {item.id for item in query_records(query_db, either, reader=READER).items} == {
        rows[0].id,
        rows[1].id,
        rows[2].id,
    }

    search = request_for(
        module,
        select_field,
        search="dashboard",
        search_fields=[text_reference],
    )
    assert [item.id for item in query_records(query_db, search, reader=READER).items] == [
        rows[0].id
    ]
    assert not query_records(
        query_db, request_for(module, select_field, search="dashboard"), reader=READER
    ).items
    select_search = request_for(
        module, select_field, search="pend", search_fields=[select_reference]
    )
    assert [item.id for item in query_records(query_db, select_search, reader=READER).items] == [
        rows[0].id
    ]
    raw_id_search = request_for(
        module, select_field, search=_option_id("Pending"), search_fields=[select_reference]
    )
    assert not query_records(query_db, raw_id_search, reader=READER).items
    assert [
        item.id
        for item in query_records(
            query_db, request_for(module, select_field, search=str(rows[2].id)), reader=READER
        ).items
    ] == [rows[2].id]


def test_search_fields_must_be_active_and_searchable(query_db):
    module, field, _ = setup_rows(query_db, "text", ["searchable"])
    reference = {"field_id": field.id, "expected_type": "text"}
    field.is_deleted = True
    field.deleted_at = utc_now()
    query_db.flush()

    with pytest.raises(HTTPException) as error:
        query_records(
            query_db,
            request_for(module, field, search="searchable", search_fields=[reference]),
            reader=READER,
        )

    assert error.value.status_code == 409
    assert error.value.detail["code"] == "view_invalid"


def test_contains_is_literal_case_insensitive_and_uuid_search_is_server_side(query_db):
    module, field, rows = setup_rows(query_db, "text", ["A%_\\z", "anything"])
    reference = {"field_id": field.id, "expected_type": "text"}
    payload = request_for(
        module, field, filters=[{**reference, "operator": "contains", "value": "%_"}]
    )
    assert [item.id for item in query_records(query_db, payload, reader=READER).items] == [
        rows[0].id
    ]
    payload = request_for(module, field, search=str(rows[1].id))
    assert [item.id for item in query_records(query_db, payload, reader=READER).items] == [
        rows[1].id
    ]
    assert not query_records(query_db, request_for(module, field, search="%"), reader=READER).items


def test_pagination_ties_nulls_last_and_projection(query_db):
    module, field, rows = setup_rows(query_db, "int", [1] * 101 + [None])
    reference = {"field_id": field.id, "expected_type": "int"}
    payload = request_for(module, field, sort=[reference])
    payload.offset = 100
    payload.limit = 1
    result = query_records(query_db, payload, reader=READER)
    assert result.pagination.total == 102 and result.pagination.has_more
    assert result.items[0].id == sorted(row.id for row in rows[:101])[100]
    payload.offset = 101
    assert query_records(query_db, payload, reader=READER).items[0].id == rows[-1].id
    payload.definition.columns = []
    assert query_records(query_db, payload, reader=READER).items[0].data == {}


def test_projection_preserves_record_metadata_json_values_and_unselected_sort_fields(
    query_db: Session,
) -> None:
    module, selected_field, _ = setup_rows(query_db, "text", [])
    filter_field = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Filter value",
        type="text",
        position=1,
        required=False,
        config={},
    )
    sort_field = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Sort value",
        type="text",
        position=2,
        required=False,
        config={},
    )
    hidden_field = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Unselected value",
        type="text",
        position=3,
        required=False,
        config={},
    )
    query_db.add_all([filter_field, sort_field, hidden_field])
    query_db.flush()

    selected_key = str(selected_field.id)
    filter_key = str(filter_field.id)
    sort_key = str(sort_field.id)
    hidden_key = str(hidden_field.id)
    explicit_null = Record(
        org_id=module.org_id,
        module_id=module.id,
        data={
            selected_key: None,
            filter_key: "include",
            sort_key: "b",
            hidden_key: "private",
        },
        performed_by=None,
    )
    missing_key = Record(
        org_id=module.org_id,
        module_id=module.id,
        data={filter_key: "include", sort_key: "a", hidden_key: "private"},
        is_deleted=True,
        deleted_at=datetime(2026, 1, 2, tzinfo=UTC),
    )
    nested_value = {"items": [1, {"value": None}]}
    nested_record = Record(
        org_id=module.org_id,
        module_id=module.id,
        data={
            selected_key: nested_value,
            filter_key: "include",
            sort_key: "c",
            hidden_key: "private",
        },
    )
    excluded = Record(
        org_id=module.org_id,
        module_id=module.id,
        data={selected_key: "excluded", filter_key: "exclude", sort_key: "0"},
    )
    query_db.add_all([explicit_null, missing_key, nested_record, excluded])
    query_db.flush()
    original_data = dict(explicit_null.data)

    payload = request_for(
        module,
        selected_field,
        filters=[
            {
                "field_id": filter_field.id,
                "expected_type": filter_field.type,
                "operator": "eq",
                "value": "include",
            }
        ],
        sort=[
            {
                "field_id": sort_field.id,
                "expected_type": sort_field.type,
                "direction": "asc",
            }
        ],
        deleted="include",
    )

    result = query_records(query_db, payload, reader=READER)

    assert [item.id for item in result.items] == [
        missing_key.id,
        explicit_null.id,
        nested_record.id,
    ]
    by_id = {item.id: item for item in result.items}
    assert by_id[missing_key.id].data == {}
    assert by_id[explicit_null.id].data == {selected_key: None}
    assert by_id[nested_record.id].data == {selected_key: nested_value}
    assert hidden_key not in by_id[explicit_null.id].data
    assert result.pagination.total == 3

    response = by_id[missing_key.id]
    assert response.module_id == missing_key.module_id
    assert response.created_at == missing_key.created_at
    assert response.updated_at == missing_key.updated_at
    assert response.deleted_at == missing_key.deleted_at
    assert response.is_deleted is True
    assert response.performed_by == missing_key.performed_by
    assert query_db.get(Record, explicit_null.id) is explicit_null
    assert explicit_null.data == original_data


def test_archived_field_renames_work_and_changed_type_fails(query_db):
    module, field, _ = setup_rows(query_db, "text", ["kept"])
    payload = request_for(module, field)
    field.is_deleted = True
    field.deleted_at = utc_now()
    field.name = "Renamed"
    query_db.flush()
    assert query_records(query_db, payload, reader=READER).items[0].data == {str(field.id): "kept"}
    field.type = "boolean"
    query_db.flush()
    with pytest.raises(HTTPException) as error:
        query_records(query_db, payload, reader=READER)
    assert error.value.status_code == 409


def test_cross_module_reference_fails_without_broadening(query_db):
    module, field, _ = setup_rows(query_db, "text", ["secret"])
    other, _, _ = setup_rows(query_db, "text", ["other"])
    with pytest.raises(HTTPException) as error:
        query_records(query_db, request_for(other, field), reader=READER)
    assert error.value.status_code == 409


@pytest.mark.parametrize(("value", "total"), [("a", 1), ("missing", 0)])
def test_filtered_empty_page_preserves_exact_total(query_db, value, total):
    module, field, _ = setup_rows(query_db, "text", ["a", "b"])
    payload = request_for(
        module,
        field,
        filters=[{"field_id": field.id, "expected_type": "text", "operator": "eq", "value": value}],
    ).model_copy(update={"offset": 25})
    result = query_records(query_db, payload, reader=READER)
    assert result.items == []
    assert result.pagination.total == total
    assert result.pagination.count == 0
    assert result.pagination.has_more is False


@pytest.mark.parametrize(
    ("kind", "values", "operator", "value", "expected"),
    [
        (
            "user",
            [
                "0192f0c4-0000-7000-8000-000000000001",
                "0192f0c4-0000-7000-8000-000000000002",
                "0192f0c4-0000-7000-8000-000000000003",
                None,
            ],
            "in",
            [
                "0192f0c4-0000-7000-8000-000000000001",
                "0192f0c4-0000-7000-8000-000000000003",
            ],
            [0, 2],
        ),
        ("text", ["Abc", "bcd", "abc"], "prefix", "a", [0, 2]),
        ("text", ["Abc", "bcd", "abc"], "eq", "abc", [2]),
        ("select", ["a", "b", None], "in", ["b"], [1]),
        ("boolean", [True, False, None], "eq", False, [1]),
        ("int", [1, 2, 3], "lt", 2, [0]),
        ("int", [1, 2, 3], "lte", 2, [0, 1]),
        ("int", [1, 2, 3], "gte", 2, [1, 2]),
    ],
)
def test_allowed_predicates_execute_in_postgres(query_db, kind, values, operator, value, expected):
    module, field, rows = setup_rows(query_db, kind, values)
    if kind == "select" and isinstance(value, list):
        value = [_option_id(item) for item in value]
    payload = request_for(
        module,
        field,
        filters=[
            {"field_id": field.id, "expected_type": kind, "operator": operator, "value": value}
        ],
    )
    assert [item.id for item in query_records(query_db, payload, reader=READER).items] == [
        rows[i].id for i in expected
    ]


def _set_org_calendar(db: Session, *, timezone_name: str | None, week_start: str | None) -> None:
    profile = db.get(WorkspaceProfile, organization(db).id)
    assert profile is not None
    if timezone_name is not None:
        profile.timezone = timezone_name
    if week_start is not None:
        profile.week_start = week_start
    db.flush()


def test_relative_date_this_week_uses_org_timezone_and_week_start(
    query_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    # N15-AC1: Sunday 2026-12-27 00:30+08:00 is Saturday 2026-12-26 16:30Z.
    _set_org_calendar(query_db, timezone_name="Asia/Manila", week_start="sunday")
    monkeypatch.setattr(
        "app.systems.sandbox.records.query.utc_now",
        lambda: datetime.fromisoformat("2026-12-27T00:30:00+08:00"),
    )
    module, field, rows = setup_rows(
        query_db,
        "datetime",
        [
            "2026-12-26T23:59:59+08:00",
            "2026-12-27T00:00:00+08:00",
            "2027-01-02T23:59:59+08:00",
            "2027-01-03T00:00:00+08:00",
        ],
    )
    payload = request_for(
        module,
        field,
        filters=[{**reference(field), "operator": "relative_date", "value": "this_week"}],
    )
    result = query_records(query_db, payload, reader=READER)
    assert {item.id for item in result.items} == {rows[1].id, rows[2].id}

    # Missing/invalid workspace calendar returns 503.
    _set_org_calendar(query_db, timezone_name="Not/AZone", week_start="sunday")
    with pytest.raises(HTTPException) as error:
        query_records(query_db, payload, reader=READER)
    assert error.value.status_code == 503

    from uuid6 import uuid7

    from app.systems.sandbox.records.query_filters import workspace_week_start

    with pytest.raises(HTTPException) as missing_week_start:
        workspace_week_start(query_db, uuid7())
    assert missing_week_start.value.status_code == 503


def test_between_is_atomic_inside_or_and_uses_one_filter_slot(query_db: Session) -> None:
    # N15-AC2: logic="or" with between [10, 50] and eq "open" must exclude 80 + "closed".
    module, amount_field, rows = setup_rows(query_db, "int", [5, 10, 50, 80, 80])
    status_field = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Status",
        type="select",
        position=1,
        required=False,
        config={
            "options": [
                {"id": _option_id("open"), "label": "open"},
                {"id": _option_id("closed"), "label": "closed"},
            ]
        },
    )
    query_db.add(status_field)
    query_db.flush()
    for row, label in zip(rows, ["closed", "closed", "closed", "open", "closed"], strict=True):
        row.data = {**row.data, str(status_field.id): _option_id(label)}
    query_db.flush()

    payload = request_for(
        module,
        amount_field,
        logic="or",
        filters=[
            {**reference(amount_field), "operator": "between", "value": {"min": 10, "max": 50}},
            {**reference(status_field), "operator": "eq", "value": _option_id("open")},
        ],
    )
    assert len(payload.definition.filters) == 2
    result = query_records(query_db, payload, reader=READER)
    assert {item.id for item in result.items} == {rows[1].id, rows[2].id, rows[3].id}


def test_me_and_new_operators_agree_across_every_query_path(
    query_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    # N15-AC4 + parity across list, groups, window, totals, aggregate snapshot,
    # export (CSV & XLSX), and report runs.
    import csv
    import io

    from sqlalchemy import select
    from uuid6 import uuid7

    from app.core.database.session import AuditSession
    from app.systems.access.users.models import Membership, User
    from app.systems.sandbox.departments.models import Department
    from app.systems.sandbox.modules.models import Module
    from app.systems.sandbox.records.aggregation import aggregate_snapshots
    from app.systems.sandbox.records.query_schemas import AggregateSnapshotsRequest

    engine = query_db.get_bind().engine
    monkeypatch.setattr(
        "app.systems.sandbox.records.query.utc_now",
        lambda: datetime.fromisoformat("2026-12-27T09:00:00+08:00"),
    )
    with AuditSession(engine) as setup:
        org = organization(setup)
        original_timezone = org.timezone
        original_week_start = org.week_start
        org.timezone = "Asia/Manila"
        org.week_start = "sunday"
        user_a, membership_a = create_member(
            setup,
            org,
            "admin",
            email=f"me-a-{uuid7().hex}@example.test",
            username=f"me_a_{uuid7().hex[:8]}",
        )
        user_b, membership_b = create_member(
            setup,
            org,
            "admin",
            email=f"me-b-{uuid7().hex}@example.test",
            username=f"me_b_{uuid7().hex[:8]}",
        )
        dept = Department(org_id=org.id, department_name=f"me-dept-{uuid7()}")
        setup.add(dept)
        setup.flush()
        module = Module(org_id=org.id, department_id=dept.id, module_name="Tasks")
        setup.add(module)
        setup.flush()
        owner_field = Field(
            org_id=org.id,
            module_id=module.id,
            name="Owner",
            type="user",
            position=0,
            required=False,
            config={},
        )
        due_field = Field(
            org_id=org.id,
            module_id=module.id,
            name="Due",
            type="date",
            position=1,
            required=False,
            config={},
        )
        amount_field = Field(
            org_id=org.id,
            module_id=module.id,
            name="Amount",
            type="int",
            position=2,
            required=False,
            config={},
        )
        status_field = Field(
            org_id=org.id,
            module_id=module.id,
            name="Status",
            type="select",
            position=3,
            required=False,
            config={"options": [{"id": _option_id("open"), "label": "Open"}]},
        )
        setup.add_all([owner_field, due_field, amount_field, status_field])
        setup.flush()
        rec_a = Record(
            org_id=org.id,
            module_id=module.id,
            data={
                str(owner_field.id): str(user_a.id),
                str(due_field.id): "2026-12-28",
                str(amount_field.id): 25,
                str(status_field.id): _option_id("open"),
            },
        )
        rec_b = Record(
            org_id=org.id,
            module_id=module.id,
            data={
                str(owner_field.id): str(user_b.id),
                str(due_field.id): "2026-12-28",
                str(amount_field.id): 25,
                str(status_field.id): _option_id("open"),
            },
        )
        rec_out = Record(
            org_id=org.id,
            module_id=module.id,
            data={
                str(owner_field.id): str(user_a.id),
                str(due_field.id): "2027-01-15",
                str(amount_field.id): 90,
                str(status_field.id): _option_id("open"),
            },
        )
        setup.add_all([rec_a, rec_b, rec_out])
        setup.flush()
        def json_ref(field: Field) -> dict[str, object]:
            return {"field_id": str(field.id), "expected_type": field.type}

        report = Report(
            org_id=org.id,
            module_id=module.id,
            name="Weekly Tasks",
            recipe={
                "version": 1,
                "fields": [json_ref(owner_field), json_ref(due_field), json_ref(amount_field)],
                "filters": [
                    {**json_ref(due_field), "operator": "relative_date", "value": "this_week"},
                    {
                        **json_ref(amount_field),
                        "operator": "between",
                        "value": {"min": 10, "max": 50},
                    },
                ],
                "logic": "and",
                "sorts": [],
                "group_by": None,
                "include_row_count": False,
            },
        )
        setup.add(report)
        setup.commit()
        ids = {
            "org": org.id,
            "dept": dept.id,
            "module": module.id,
            "owner": owner_field.id,
            "due": due_field.id,
            "amount": amount_field.id,
            "status": status_field.id,
            "rec_a": rec_a.id,
            "rec_b": rec_b.id,
            "rec_out": rec_out.id,
            "report": report.id,
            "user_a": user_a.id,
            "user_b": user_b.id,
            "mem_a": membership_a.id,
            "mem_b": membership_b.id,
        }
        setup.expunge(user_a)
        setup.expunge(user_b)

    try:
        from datetime import date

        owner_ref = {"field_id": ids["owner"], "expected_type": "user"}
        due_ref = {"field_id": ids["due"], "expected_type": "date"}
        amount_ref = {"field_id": ids["amount"], "expected_type": "int"}
        status_ref = {"field_id": ids["status"], "expected_type": "select"}

        def me_def():
            return {
                "columns": [owner_ref, due_ref, amount_ref],
                "filters": [{**owner_ref, "operator": "eq", "value": "me"}],
            }

        def op_def():
            return {
                "columns": [owner_ref, due_ref, amount_ref],
                "filters": [
                    {**due_ref, "operator": "relative_date", "value": "this_week"},
                    {**amount_ref, "operator": "between", "value": {"min": 10, "max": 50}},
                ],
            }

        with Session(engine) as read_db:
            from app.core.database.organization_scope import apply_connection_scope

            apply_connection_scope(read_db.connection(), ids["org"])
            reader_a = read_db.get(User, ids["user_a"])
            reader_b = read_db.get(User, ids["user_b"])
            assert reader_a is not None and reader_b is not None

            # "me" on list, groups, window, totals, aggregate snapshot, and export.
            for reader, expected_ids in (
                (reader_a, {ids["rec_a"], ids["rec_out"]}),
                (reader_b, {ids["rec_b"]}),
            ):
                listed = query_records(
                    read_db,
                    request_for(
                        Module(id=ids["module"]), Field(id=ids["owner"], type="user"), **me_def()
                    ),
                    reader=reader,
                )
                assert {item.id for item in listed.items} == expected_ids
                grouped = query_grouped_records(
                    read_db,
                    GroupedRecordQuery(
                        module_id=ids["module"], definition=me_def(), group_by=status_ref
                    ),
                    reader=reader,
                )
                assert grouped.groups[0].count == len(expected_ids)
                windowed = query_window_records(
                    read_db,
                    WindowRecordQuery(
                        module_id=ids["module"],
                        definition=me_def(),
                        mode="calendar",
                        scope="window",
                        date_field=due_ref,
                        from_date=date(2026, 12, 1),
                        to_date=date(2027, 1, 31),
                    ),
                    reader=reader,
                )
                assert {item.id for item in windowed.items} == expected_ids
                totals = aggregate_records(
                    read_db,
                    GroupedAggregateQuery(
                        module_id=ids["module"], definition=me_def(), dimension=status_ref
                    ),
                    reader=reader,
                )
                assert totals.items[0].record_count == len(expected_ids)
                chart = aggregate_snapshot_records(
                    read_db,
                    GroupedAggregateSnapshotQuery(
                        module_id=ids["module"], definition=me_def(), dimension=status_ref
                    ),
                    reader=reader,
                )
                assert chart.items[0].record_count == len(expected_ids)
                csv_bytes, count, _ = export_snapshot(
                    engine,
                    ExportRequest(
                        module_id=ids["module"], definition=me_def(), include_record_id=True
                    ),
                    reader_id=reader.id,
                    org_id=ids["org"],
                )
                parsed = list(csv.reader(io.StringIO(csv_bytes.decode())))
                assert count == len(expected_ids)
                assert {row[0] for row in parsed[1:]} == {str(item) for item in expected_ids}

            # relative_date + between agree across list, groups, window, totals, snapshot, export.
            expected_op = {ids["rec_a"], ids["rec_b"]}
            assert {
                item.id
                for item in query_records(
                    read_db,
                    request_for(
                        Module(id=ids["module"]), Field(id=ids["due"], type="date"), **op_def()
                    ),
                    reader=reader_a,
                ).items
            } == expected_op
            assert (
                query_grouped_records(
                    read_db,
                    GroupedRecordQuery(
                        module_id=ids["module"], definition=op_def(), group_by=status_ref
                    ),
                    reader=reader_a,
                ).groups[0].count
                == 2
            )
            assert {
                item.id
                for item in query_window_records(
                    read_db,
                    WindowRecordQuery(
                        module_id=ids["module"],
                        definition=op_def(),
                        mode="calendar",
                        scope="window",
                        date_field=due_ref,
                        from_date=date(2026, 12, 1),
                        to_date=date(2027, 1, 31),
                    ),
                    reader=reader_a,
                ).items
            } == expected_op
            assert (
                aggregate_records(
                    read_db,
                    GroupedAggregateQuery(
                        module_id=ids["module"], definition=op_def(), dimension=status_ref
                    ),
                    reader=reader_a,
                ).items[0].record_count
                == 2
            )
            assert (
                aggregate_snapshot_records(
                    read_db,
                    GroupedAggregateSnapshotQuery(
                        module_id=ids["module"], definition=op_def(), dimension=status_ref
                    ),
                    reader=reader_a,
                ).items[0].record_count
                == 2
            )
            xlsx_bytes, xlsx_count, _ = export_snapshot(
                engine,
                ExportRequest(
                    module_id=ids["module"],
                    definition=op_def(),
                    format="xlsx",
                    include_record_id=True,
                ),
                reader_id=reader_a.id,
                org_id=ids["org"],
            )
            assert xlsx_count == 2 and xlsx_bytes[:2] == b"PK"

            # Dashboards batch (aggregate_snapshots) matches single-query results for all operators.
            import json

            batch_bytes, batch_buckets = aggregate_snapshots(
                engine,
                AggregateSnapshotsRequest(
                    queries=[
                        GroupedAggregateSnapshotQuery(
                            module_id=ids["module"], definition=me_def(), dimension=status_ref
                        ),
                        GroupedAggregateSnapshotQuery(
                            module_id=ids["module"], definition=op_def(), dimension=status_ref
                        ),
                    ]
                ),
                reader_id=reader_b.id,
                org_id=ids["org"],
            )
            batch_items = json.loads(batch_bytes)["items"]
            assert batch_buckets == 2
            assert batch_items[0]["items"][0]["record_count"] == 1
            assert batch_items[1]["items"][0]["record_count"] == 2

            # Path with no person (reader=None) refuses "me" with 422, never "all records".
            from app.systems.sandbox.records.query_schemas import QueryDefinition

            me_query = QueryDefinition.model_validate(me_def())
            with pytest.raises(HTTPException) as missing_reader:
                validate_fields(read_db, ids["module"], me_query)
            assert missing_reader.value.status_code == 422
            fields_map = {
                f.id: f
                for f in read_db.scalars(select(Field).where(Field.module_id == ids["module"]))
            }
            with pytest.raises(HTTPException) as compile_missing_reader:
                compile_query(ids["module"], me_query, fields_map, db=read_db, reader=None)
            assert compile_missing_reader.value.status_code == 422

        # Both manual and scheduled report runs support relative_date and between.
        manual = capture_report_snapshot(engine, ids["report"], ids["user_a"], org_id=ids["org"])
        scheduled = capture_report_snapshot(engine, ids["report"], None, org_id=ids["org"])
        assert {row[0] for row in manual.rows} == expected_op
        assert {row[0] for row in scheduled.rows} == expected_op
    finally:
        with AuditSession(engine) as cleanup:
            org_row = cleanup.get(WorkspaceProfile, ids["org"])
            if org_row is not None:
                org_row.timezone = original_timezone
                org_row.week_start = original_week_start
            for model, model_ids in (
                (Report, [ids["report"]]),
                (Record, [ids["rec_a"], ids["rec_b"], ids["rec_out"]]),
                (Field, [ids["owner"], ids["due"], ids["amount"], ids["status"]]),
                (Module, [ids["module"]]),
                (Department, [ids["dept"]]),
                (Membership, [ids["mem_a"], ids["mem_b"]]),
                (User, [ids["user_a"], ids["user_b"]]),
            ):
                for identifier in model_ids:
                    row = cleanup.get(model, identifier)
                    if row is not None:
                        cleanup.delete(row)
                cleanup.flush()
            cleanup.commit()
        with engine.begin() as cleanup:
            from sqlalchemy import text

            cleanup.execute(
                text("DELETE FROM public.audit_logs WHERE org_id = :id"), {"id": ids["org"]}
            )
