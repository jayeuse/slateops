"""Publication application integration guarantees."""

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.sandbox.designs.schemas import SandboxDocument
from app.systems.sandbox.fields.models import Field
from app.systems.sandbox.publications.models import SandboxPublication
from app.systems.sandbox.publications.planner import publication_plan
from app.systems.sandbox.publications.rules import _field_key
from app.systems.sandbox.record_triggers.models import (
    RecordTrigger,
    RecordTriggerAction,
    RecordTriggerCondition,
)
from app.systems.sandbox.records.grouping import query_grouped_records
from app.systems.sandbox.records.query import query_records
from app.systems.sandbox.records.query_schemas import GroupedRecordQuery, RecordQuery
from app.systems.sandbox.records.router import create_record
from app.systems.sandbox.records.schemas import RecordCreate
from tests.sandbox_publications.support import (
    bound_field,
    bound_module,
    publish_revision,
    publish_structure,
    publishable_document,
)

pytestmark = pytest.mark.integration


def test_published_select_id_keeps_record_value_when_option_label_changes(
    integration_owner_db: Session,
) -> None:
    payload = publishable_document().model_dump(by_alias=True, mode="json")
    payload["schemaVersion"] = 5
    for module in payload["design"]["modules"]:
        for field in module["fields"]:
            if field["type"] == "Select":
                field["config"]["options"] = [
                    {
                        "id": str(uuid7()),
                        "label": option["label"] if isinstance(option, dict) else option,
                    }
                    for option in field["config"]["options"]
                ]
    request_module = next(
        module for module in payload["design"]["modules"] if module["id"] == "sample-requests"
    )
    request_module["titleFieldId"] = "sample-field-requests-status"
    status = next(field for field in request_module["fields"] if field["type"] == "Select")
    option_id = status["config"]["options"][0]["id"]
    publisher, document = publish_structure(
        integration_owner_db, SandboxDocument.model_validate(payload)
    )
    module = bound_module(integration_owner_db, "sample-requests")
    status_field = bound_field(
        integration_owner_db, "field", "sample-requests:sample-field-requests-status"
    )
    number_field = bound_field(
        integration_owner_db, "field", "sample-requests:sample-field-requests-request-number"
    )
    assert module.title_field_id == status_field.id
    record = create_record(
        RecordCreate(
            module_id=module.id,
            data={str(number_field.id): "REQ-SELECT", str(status_field.id): option_id},
        ),
        publisher,
        integration_owner_db,
    )

    renamed_payload = document.model_dump(by_alias=True, mode="json")
    renamed_module = next(
        item for item in renamed_payload["design"]["modules"] if item["id"] == "sample-requests"
    )
    renamed_status = next(item for item in renamed_module["fields"] if item["type"] == "Select")
    renamed_status["config"]["options"][0]["label"] = "Awaiting review"
    publish_revision(
        integration_owner_db,
        publisher,
        SandboxDocument.model_validate(renamed_payload),
        "rename-select-option",
    )

    reference = {"field_id": status_field.id, "expected_type": "select"}
    query = RecordQuery(
        module_id=module.id,
        definition={
            "columns": [reference],
            "filters": [{**reference, "operator": "eq", "value": option_id}],
        },
    )
    result = query_records(integration_owner_db, query, reader=publisher)
    assert [item.id for item in result.items] == [record.id]
    assert result.items[0].data[str(status_field.id)] == option_id
    assert result.items[0].display_values[str(status_field.id)] == "Awaiting review"
    grouped = query_grouped_records(
        integration_owner_db,
        GroupedRecordQuery(
            module_id=module.id,
            definition={"columns": [reference]},
            group_by=reference,
            selected_group={"kind": "value", "value": option_id},
        ),
        reader=publisher,
    )
    assert [(item.value, item.label, item.count) for item in grouped.groups] == [
        (option_id, "Awaiting review", 1)
    ]
    assert [item.id for item in grouped.items] == [record.id]


def test_initial_relationship_is_closed_when_its_target_module_is_closed(
    integration_owner_db: Session,
) -> None:
    document = publishable_document()
    target = next(module for module in document.design.modules if module.id == "sample-equipment")
    target.closed = True
    for field in target.fields:
        field.closed = True

    _publisher, _published = publish_structure(integration_owner_db, document)

    relationship = bound_field(integration_owner_db, "relationship", "sample-uses")
    assert relationship.is_deleted
    assert relationship.deleted_at is not None


def test_closing_a_published_relationship_endpoint_is_stable_on_repreview(
    integration_owner_db: Session,
) -> None:
    publisher, published = publish_structure(integration_owner_db)
    closing = published.model_copy(deep=True)
    target = next(module for module in closing.design.modules if module.id == "sample-equipment")
    target.closed = True

    first_plan = publication_plan(integration_owner_db, closing)

    assert not first_plan.blockers
    publish_revision(integration_owner_db, publisher, closing, "close-relationship-endpoint")
    relationship = bound_field(integration_owner_db, "relationship", "sample-uses")
    target_module = bound_module(integration_owner_db, "sample-equipment")
    assert relationship.is_deleted
    assert all(
        field.is_deleted
        for field in integration_owner_db.scalars(
            select(Field).where(Field.module_id == target_module.id)
        )
    )

    unchanged_plan = publication_plan(integration_owner_db, closing)
    assert not unchanged_plan.blockers
    assert unchanged_plan.changes == ()


def test_published_integer_default_creates_a_valid_operational_record(
    integration_owner_db: Session,
) -> None:
    payload = publishable_document().model_dump(by_alias=True, mode="json")
    request_module = payload["design"]["modules"][0]
    priority = request_module["fields"][3]
    priority["type"] = "Integer"
    priority["config"] = {
        "kind": "integer",
        "defaultValue": 4.0,
        "min": 0.0,
        "max": 10.0,
        "step": 2.0,
    }
    publisher, _document = publish_structure(
        integration_owner_db,
        SandboxDocument.model_validate(payload),
    )
    module = bound_module(integration_owner_db, "sample-requests")
    priority_field = bound_field(
        integration_owner_db,
        "field",
        "sample-requests:sample-field-requests-priority",
    )
    request_number = bound_field(
        integration_owner_db,
        "field",
        "sample-requests:sample-field-requests-request-number",
    )

    record = create_record(
        RecordCreate(module_id=module.id, data={str(request_number.id): "REQ-001"}),
        publisher,
        integration_owner_db,
    )

    default = record.data[str(priority_field.id)]
    assert default == 4
    assert type(default) is int


def test_live_trigger_rows_do_not_block_field_closure(
    integration_owner_db: Session,
) -> None:
    publisher, document = publish_structure(integration_owner_db)
    legacy_field_key = "sample-requests:sample-field-requests-priority"
    field_key = _field_key("sample-requests", "sample-field-requests-priority")
    field = bound_field(integration_owner_db, "field", legacy_field_key)
    publication = integration_owner_db.scalar(
        select(SandboxPublication).order_by(SandboxPublication.created_at.desc())
    )
    assert publication is not None
    record_trigger = RecordTrigger(
        org_id=publication.org_id,
        publication_id=publication.id,
        published_version_id=publication.version_id,
        publisher_id=publisher.id,
        module_id=field.module_id,
        name="Dependency check",
        enabled=True,
        priority=0,
        event_kind="field-changed",
        trigger_field_id=field.id,
        workspace_timezone="UTC",
        condition_operator="all",
    )
    integration_owner_db.add(record_trigger)
    integration_owner_db.flush()
    integration_owner_db.add_all(
        [
            RecordTriggerCondition(
                org_id=record_trigger.org_id,
                trigger_id=record_trigger.id,
                field_id=field.id,
                position=0,
                operator="=",
                value_kind="literal",
                literal_value={"value": "High"},
            ),
            RecordTriggerAction(
                org_id=record_trigger.org_id,
                trigger_id=record_trigger.id,
                target_field_id=field.id,
                position=0,
                kind="set-field",
                value_kind="literal",
                literal_value={"value": "High"},
            ),
        ]
    )
    integration_owner_db.flush()
    closing = document.model_copy(deep=True)
    next(
        item
        for item in next(
            module for module in closing.design.modules if module.id == "sample-requests"
        ).fields
        if item.id == "sample-field-requests-priority"
    ).closed = True

    active_plan = publication_plan(integration_owner_db, closing)

    assert ("close_has_live_dependencies", field_key) not in {
        (item.code, item.target_id) for item in active_plan.blockers
    }


def test_preview_lists_removed_structure_and_preserves_retired_labels(
    integration_owner_db: Session,
) -> None:
    publisher, document = publish_structure(integration_owner_db)
    original_module = bound_module(integration_owner_db, "sample-customers")
    original_name = original_module.module_name
    updated = document.model_copy(deep=True)
    updated.design.modules = [
        module for module in updated.design.modules if module.id != "sample-customers"
    ]
    updated.design.departments = [
        department
        for department in updated.design.departments
        if department.id != "sample-commercial"
    ]
    updated.design.layout = {
        item_id: box
        for item_id, box in updated.design.layout.items()
        if item_id not in {"sample-commercial", "sample-customers"}
    }

    preview = publication_plan(integration_owner_db, updated)

    assert ("department", "close", "sample-commercial") in {
        (change.kind, change.action, change.sandbox_id) for change in preview.changes
    }
    assert ("module", "close", "sample-customers") in {
        (change.kind, change.action, change.sandbox_id) for change in preview.changes
    }
    publish_revision(integration_owner_db, publisher, updated, "remove-commercial")
    retired = bound_module(integration_owner_db, "sample-customers")
    assert retired.is_deleted is True
    assert retired.module_name == original_name


def test_removing_a_field_frees_its_position_and_restores_its_label_after_closure(
    integration_owner_db: Session,
) -> None:
    publisher, document = publish_structure(integration_owner_db)
    retired = bound_field(
        integration_owner_db,
        "field",
        "sample-requests:sample-field-requests-request-number",
    )
    original_name = retired.name
    updated = document.model_copy(deep=True)
    request_module = next(
        module for module in updated.design.modules if module.id == "sample-requests"
    )
    request_module.fields = request_module.fields[1:]

    publish_revision(integration_owner_db, publisher, updated, "remove-leading-field")

    retired_after = bound_field(
        integration_owner_db,
        "field",
        "sample-requests:sample-field-requests-request-number",
    )
    assert retired_after.is_deleted is True
    assert retired_after.name == original_name
    active = list(
        integration_owner_db.scalars(
            select(Field)
            .where(Field.module_id == bound_module(integration_owner_db, "sample-requests").id)
            .where(Field.is_deleted.is_(False))
            .order_by(Field.position)
        )
    )
    assert [field.position for field in active] == list(range(len(active)))


def test_live_trigger_rows_do_not_block_module_closure(
    integration_owner_db: Session,
) -> None:
    publisher, published = publish_structure(integration_owner_db)
    module = bound_module(integration_owner_db, "sample-requests")
    publication = integration_owner_db.scalar(
        select(SandboxPublication).order_by(SandboxPublication.created_at.desc())
    )
    assert publication is not None
    integration_owner_db.add(
        RecordTrigger(
            org_id=publication.org_id,
            publication_id=publication.id,
            published_version_id=publication.version_id,
            publisher_id=publisher.id,
            module_id=module.id,
            name="Triage requests",
            enabled=True,
            priority=0,
            event_kind="record-created",
            workspace_timezone="UTC",
            condition_operator="all",
        )
    )
    integration_owner_db.flush()
    closing = published.model_copy(deep=True)
    target = next(module for module in closing.design.modules if module.id == "sample-requests")
    target.closed = True
    for field in target.fields:
        field.closed = True

    blockers = {
        (item.code, item.target_id)
        for item in publication_plan(integration_owner_db, closing).blockers
    }

    assert ("close_has_live_dependencies", "sample-requests") not in blockers
