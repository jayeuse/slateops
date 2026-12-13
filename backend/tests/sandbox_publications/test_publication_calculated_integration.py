"""U7: Needs repair for calculated fields on a Sandbox publish (spec 1.6 and 6).

AC-26: an admin publishes a change that removes Tax from the Paylist module. The
review lists Take-home pay = {Salary} - {Tax} as needing repair; after the publish its
``config.repair`` names Tax with reason ``field_closed``, its ``calculated_values`` rows
are gone, and settling the record again writes no value for it. An unrelated formula
keeps its values. D16 requires the three reasons and the fixed point: a formula that
reads a repaired formula is repaired too, so nothing reads a stale value silently.

A publish cannot retype a published field (``field_type_change_blocked``), so the
``field_retyped`` branch is exercised through the same seam the publish hook calls.
``module_closed`` uses a live reader pointed at a field of a module the plan closes;
S1 formulas stay inside one module, and this pins the branch S2's links reach.

Run only on the runner-owned disposable stack:

    python3 scripts/run_tests.py backend section api --layer integration \\
        --match test_publication_calculated
"""

from __future__ import annotations

import importlib
from dataclasses import dataclass
from decimal import Decimal
from hashlib import sha256
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.designs.schemas import DesignField
from app.systems.sandbox.designs.service import read_document, replace_document
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import _canonical_decimal
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.publications.planner import PublicationPlan, publication_plan
from app.systems.sandbox.records.models import Record
from tests.sandbox_publications.support import (
    bound_department,
    bound_field,
    bound_module,
    publish_saved,
    publish_structure,
    publishable_document,
)

pytestmark = pytest.mark.integration

REPAIR_MODULE = "app.systems.sandbox.calculated.repair"
SETTLE_MODULE = "app.systems.sandbox.calculated.settle"

PAYLIST = "sample-requests"
SALARY_ID = "sample-field-requests-salary"
TAX_ID = "sample-field-requests-tax"

# ``_canonical_decimal`` is the exact stored shape of a decimal record value (spec 1.3).
def _stored(value: Decimal) -> str:
    return _canonical_decimal(str(value), "value")


def _number(field_id: str, name: str) -> dict[str, object]:
    return {
        "id": field_id,
        "name": name,
        "type": "Number",
        "required": False,
        "closed": False,
        "config": {"kind": "number", "defaultValue": None},
    }


def _ref(item: Field) -> str:
    return f"{{f:{item.id}}}"


def _next_position(db: Session, module_id: UUID) -> int:
    return int(
        db.scalar(
            select(func.count())
            .select_from(Field)
            .where(Field.module_id == module_id, Field.is_deleted.is_(False))
        )
        or 0
    )


def _calculated(
    db: Session,
    module: Module,
    department: Department,
    name: str,
    expression: str,
) -> Field:
    """A manager-added formula, as the OpenView route stores one (spec 1.1, D2)."""

    position = _next_position(db, module.id)
    item = Field(
        org_id=module.org_id,
        module_id=module.id,
        name=name,
        type=FieldType.CALCULATED,
        required=False,
        position=position,
        added_by_department_id=department.id,
        config={
            "expression": expression,
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    db.add(item)
    db.flush()
    return item


def _value(db: Session, org_id: UUID, record_id: UUID, field_id: UUID) -> Any:
    row = db.get(CalculatedValue, (org_id, record_id, field_id))
    return None if row is None else row.value


@dataclass(frozen=True)
class Paylist:
    """One published Paylist module with Salary and Tax bound and two live formulas."""

    db: Session
    publisher: Any
    module: Module
    department: Department
    salary: Field
    tax: Field
    take_home: Field
    gross: Field
    record: Record

    @property
    def org_id(self) -> UUID:
        return self.module.org_id

    def fresh(self, item: Field) -> Field:
        loaded = self.db.get(Field, item.id)
        assert loaded is not None
        return loaded

    def repair_of(self, item: Field) -> Any:
        return self.fresh(item).config.get("repair")


def _published_paylist(db: Session) -> Paylist:
    document = publishable_document()
    paylist = next(module for module in document.design.modules if module.id == PAYLIST)
    paylist.fields.extend(
        [
            DesignField.model_validate(_number(SALARY_ID, "Salary")),
            DesignField.model_validate(_number(TAX_ID, "Tax")),
        ]
    )
    publisher, published = publish_structure(db, document)
    module = bound_module(db, PAYLIST)
    department = bound_department(db, "sample-operations")
    salary = bound_field(db, "field", f"{PAYLIST}:{SALARY_ID}")
    tax = bound_field(db, "field", f"{PAYLIST}:{TAX_ID}")
    take_home = _calculated(
        db, module, department, "Take-home pay", f"{_ref(salary)} - {_ref(tax)}"
    )
    gross = _calculated(db, module, department, "Gross", f"{_ref(salary)} * 2")
    record = Record(
        org_id=module.org_id,
        module_id=module.id,
        # Tax carries no record data: a field with live data cannot be removed by a publish
        # (close_has_live_dependencies); it closes through lifecycle, which also repairs readers.
        data={str(salary.id): _stored(Decimal("15000"))},
    )
    db.add(record)
    db.flush()
    db.add_all(
        [
            CalculatedValue(
                org_id=module.org_id,
                record_id=record.id,
                field_id=take_home.id,
                value=_stored(Decimal("12750")),
            ),
            CalculatedValue(
                org_id=module.org_id,
                record_id=record.id,
                field_id=gross.id,
                value=_stored(Decimal("30000")),
            ),
        ]
    )
    db.flush()
    return Paylist(
        db=db,
        publisher=publisher,
        module=module,
        department=department,
        salary=salary,
        tax=tax,
        take_home=take_home,
        gross=gross,
        record=record,
    )


def _remove_tax(db: Session, world: Paylist) -> tuple[Any, PublicationPlan]:
    """Save the next draft without Tax and review it, as the publish route does."""

    current = read_document(db)
    document = current.document.model_copy(deep=True)
    paylist = next(module for module in document.design.modules if module.id == PAYLIST)
    paylist.fields = [item for item in paylist.fields if item.id != TAX_ID]
    saved = replace_document(
        db, actor_id=world.publisher.id, expected_revision=current.revision, document=document
    )
    return saved, publication_plan(db, saved.document)


def _publish(db: Session, world: Paylist, saved: Any, review: PublicationPlan) -> None:
    token = str(uuid7())
    publish_saved(
        db,
        world.publisher.id,
        saved,
        review,
        token_digest=sha256(f"preview-{token}".encode()).hexdigest(),
        idempotency_key=f"publication-{token}",
    )


def _needs_repair(review: PublicationPlan) -> list[tuple[str, str]]:
    return [
        (change.kind, change.label)
        for change in review.changes
        if change.action == "needs_repair"
    ]


def test_removing_tax_lists_then_repairs_take_home_pay(integration_owner_db: Session) -> None:
    """AC-26 and D16: the review lists it, the publish repairs it, and no value remains."""

    world = _published_paylist(integration_owner_db)
    saved, review = _remove_tax(integration_owner_db, world)

    assert review.blockers == ()
    assert _needs_repair(review) == [("calculated_field", "Take-home pay")]
    # The successful publish below proves the review digest covers the repair entry:
    # ``apply_publication`` recomputes the plan and refuses any digest difference.

    _publish(integration_owner_db, world, saved, review)

    assert world.fresh(world.tax).is_deleted is True
    assert world.repair_of(world.take_home) == {
        "reason": "field_closed",
        "field_id": str(world.tax.id),
    }
    assert world.repair_of(world.gross) is None
    assert _value(world.db, world.org_id, world.record.id, world.take_home.id) is None
    assert _value(world.db, world.org_id, world.record.id, world.gross.id) == _stored(
        Decimal("30000")
    )


def test_a_repaired_field_settles_to_no_value(integration_owner_db: Session) -> None:
    """AC-26: a later record write cannot revive a repaired value (spec 4.1 step 6)."""

    world = _published_paylist(integration_owner_db)
    saved, review = _remove_tax(integration_owner_db, world)
    _publish(integration_owner_db, world, saved, review)
    settle = importlib.import_module(SETTLE_MODULE)

    settle.settle_records(
        integration_owner_db,
        [settle.RecordChange(record=integration_owner_db.get(Record, world.record.id))],
        cause=settle.record_cause(),
    )
    integration_owner_db.flush()

    assert _value(world.db, world.org_id, world.record.id, world.take_home.id) is None
    assert _value(world.db, world.org_id, world.record.id, world.gross.id) == _stored(
        Decimal("30000")
    )


def test_a_retyped_operand_gives_field_retyped(integration_owner_db: Session) -> None:
    """D16: the retype branch of the seam, which a publish cannot reach today."""

    world = _published_paylist(integration_owner_db)
    repair = importlib.import_module(REPAIR_MODULE)
    impacts = repair.repair_impacts(
        integration_owner_db, set(), {world.salary.id}, set()
    )
    # Both formulas read Salary (Take-home pay = Salary - Tax, Gross = Salary * 2).
    assert {(item.id, item.reason, item.field_id) for item in impacts} == {
        (world.take_home.id, "field_retyped", world.salary.id),
        (world.gross.id, "field_retyped", world.salary.id),
    }

    repair.apply_repairs(integration_owner_db, impacts, world.publisher.id)
    integration_owner_db.flush()

    assert world.repair_of(world.take_home) == {
        "reason": "field_retyped",
        "field_id": str(world.salary.id),
    }
    assert _value(world.db, world.org_id, world.record.id, world.take_home.id) is None
    assert world.repair_of(world.gross) == {
        "reason": "field_retyped",
        "field_id": str(world.salary.id),
    }
    assert _value(world.db, world.org_id, world.record.id, world.gross.id) is None


def test_closing_a_module_repairs_a_live_reader_with_module_closed(
    integration_owner_db: Session,
) -> None:
    """D16: a closing module names ``module_closed`` and the referencing field id."""

    document = publishable_document()
    next(module for module in document.design.modules if module.id == PAYLIST).fields.append(
        DesignField.model_validate(_number(SALARY_ID, "Salary"))
    )
    publisher, _ = publish_structure(integration_owner_db, document)
    equipment = bound_module(integration_owner_db, "sample-equipment")
    department = bound_department(integration_owner_db, "sample-operations")
    paylist = bound_module(integration_owner_db, PAYLIST)
    salary = bound_field(integration_owner_db, "field", f"{PAYLIST}:{SALARY_ID}")
    reader = _calculated(
        integration_owner_db, equipment, department, "Cross module", f"{_ref(salary)} + 1"
    )
    record = Record(org_id=equipment.org_id, module_id=equipment.id, data={})
    integration_owner_db.add(record)
    integration_owner_db.flush()
    integration_owner_db.add(
        CalculatedValue(
            org_id=equipment.org_id,
            record_id=record.id,
            field_id=reader.id,
            value=_stored(Decimal("2")),
        )
    )
    integration_owner_db.flush()

    current = read_document(integration_owner_db)
    closing = current.document.model_copy(deep=True)
    next(module for module in closing.design.modules if module.id == PAYLIST).closed = True
    saved = replace_document(
        integration_owner_db,
        actor_id=publisher.id,
        expected_revision=current.revision,
        document=closing,
    )
    review = publication_plan(integration_owner_db, saved.document)
    assert review.blockers == ()
    assert _needs_repair(review) == [("calculated_field", "Cross module")]

    token = str(uuid7())
    publish_saved(
        integration_owner_db,
        publisher.id,
        saved,
        review,
        token_digest=sha256(f"preview-{token}".encode()).hexdigest(),
        idempotency_key=f"publication-{token}",
    )

    assert integration_owner_db.get(Module, paylist.id).is_deleted is True
    assert integration_owner_db.get(Field, reader.id).config["repair"] == {
        "reason": "module_closed",
        "field_id": str(salary.id),
    }
    assert (
        integration_owner_db.get(CalculatedValue, (equipment.org_id, record.id, reader.id))
        is None
    )


def test_a_formula_reading_a_repaired_formula_is_repaired_too(
    integration_owner_db: Session,
) -> None:
    """D16: Net = {Take-home pay} - {Salary} follows the fixed point through one publish."""

    world = _published_paylist(integration_owner_db)
    net = _calculated(
        world.db,
        world.module,
        world.department,
        "Net",
        f"{_ref(world.take_home)} - {_ref(world.salary)}",
    )
    world.db.add(
        CalculatedValue(
            org_id=world.org_id,
            record_id=world.record.id,
            field_id=net.id,
            value=_stored(Decimal("-2250")),
        )
    )
    world.db.flush()

    saved, review = _remove_tax(world.db, world)
    assert review.blockers == ()
    assert {label for _kind, label in _needs_repair(review)} == {"Take-home pay", "Net"}

    _publish(world.db, world, saved, review)

    assert world.repair_of(world.take_home) == {
        "reason": "field_closed",
        "field_id": str(world.tax.id),
    }
    assert world.repair_of(net) == {
        "reason": "field_closed",
        "field_id": str(world.take_home.id),
    }
    assert _value(world.db, world.org_id, world.record.id, world.take_home.id) is None
    assert _value(world.db, world.org_id, world.record.id, net.id) is None


def test_the_publish_still_applies_the_reviewed_structure(
    integration_owner_db: Session,
) -> None:
    """AC-26: the repair hook does not stop the reviewed removal from applying."""

    world = _published_paylist(integration_owner_db)
    saved, review = _remove_tax(integration_owner_db, world)

    _publish(integration_owner_db, world, saved, review)

    live_names = {
        item.name
        for item in integration_owner_db.scalars(
            select(Field).where(
                Field.module_id == world.module.id, Field.is_deleted.is_(False)
            )
        )
    }
    assert "Tax" not in live_names
    assert {"Salary", "Take-home pay", "Gross"}.issubset(live_names)
