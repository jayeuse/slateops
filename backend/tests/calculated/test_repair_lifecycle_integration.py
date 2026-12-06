"""U7: lifecycle close repairs calculated fields and a reopen clears it (spec 6, Q9).

Lifecycle close of a department, module or field calls ``repair_impacts`` and
``apply_repairs`` in the same transaction, so a live formula whose operand closes
switches to Needs repair and loses its value rows. A reopen clears repair on each
field whose references are live again and recomputes its values through
``settle.backfill_field``; a field that still reads a closed reference keeps its
repair. References AC-26 (Take-home pay shows no value after the close), D16 (nothing
fails silently) and Q9 (a reopen restores what it can).

The department case is not tested here: a department reopen is refused while an
independently closed field still has record data (lifecycle preflight), and in S1 a formula
lives in the same module as its operands, so a department close also closes the reader (D16).
Run only on the runner-owned disposable stack:

    python3 scripts/run_tests.py backend section api --layer integration \\
        --match test_repair_lifecycle
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.systems.sandbox.calculated.models import CalculatedValue
from app.systems.sandbox.calculated.repair import clear_repairs
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.designs.schemas import DesignField
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.fields.validation import _canonical_decimal
from app.systems.sandbox.lifecycle.schemas import LifecycleTargetType
from app.systems.sandbox.lifecycle.service import close_lifecycle, reopen_lifecycle
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.records.models import Record
from tests.sandbox_publications.support import (
    bound_department,
    bound_field,
    bound_module,
    publish_structure,
    publishable_document,
)

pytestmark = pytest.mark.integration

PAYLIST = "sample-requests"
SALARY_ID = "sample-field-requests-salary"
TAX_ID = "sample-field-requests-tax"
DEDUCTIONS_ID = "sample-field-requests-deductions"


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


@dataclass(frozen=True)
class Paylist:
    """A published Paylist with three operands and Take-home pay = Salary - Tax - Deductions."""

    db: Session
    module: Module
    department: Department
    salary: Field
    tax: Field
    deductions: Field
    take_home: Field
    record: Record

    @property
    def org_id(self) -> UUID:
        return self.module.org_id

    def fresh(self, item: Field) -> Field:
        loaded = self.db.get(Field, item.id)
        assert loaded is not None
        return loaded

    def repair(self) -> Any:
        return self.fresh(self.take_home).config.get("repair")

    def value(self) -> Any:
        row = self.db.get(
            CalculatedValue, (self.org_id, self.record.id, self.take_home.id)
        )
        return None if row is None else row.value


def _position(db: Session, module_id: UUID) -> int:
    return int(
        db.scalar(
            select(func.count())
            .select_from(Field)
            .where(Field.module_id == module_id, Field.is_deleted.is_(False))
        )
        or 0
    )


def _published_paylist(db: Session) -> Paylist:
    document = publishable_document()
    paylist = next(module for module in document.design.modules if module.id == PAYLIST)
    paylist.fields.extend(
        [
            DesignField.model_validate(_number(SALARY_ID, "Salary")),
            DesignField.model_validate(_number(TAX_ID, "Tax")),
            DesignField.model_validate(_number(DEDUCTIONS_ID, "Deductions")),
        ]
    )
    publish_structure(db, document)
    module = bound_module(db, PAYLIST)
    department = bound_department(db, "sample-operations")
    salary = bound_field(db, "field", f"{PAYLIST}:{SALARY_ID}")
    tax = bound_field(db, "field", f"{PAYLIST}:{TAX_ID}")
    deductions = bound_field(db, "field", f"{PAYLIST}:{DEDUCTIONS_ID}")
    take_home = Field(
        org_id=module.org_id,
        module_id=module.id,
        name="Take-home pay",
        type=FieldType.CALCULATED,
        required=False,
        position=_position(db, module.id),
        added_by_department_id=department.id,
        config={
            "expression": f"{_ref(salary)} - {_ref(tax)} - {_ref(deductions)}",
            "kind": "formula",
            "result_type": "decimal",
            "repair": None,
        },
    )
    db.add(take_home)
    db.flush()
    # The module's required text field must hold a value, or a lifecycle reopen refuses the
    # record data (preflight validates every record against the active schema).
    required = {
        str(item.id): "REQ-1"
        for item in db.scalars(
            select(Field).where(
                Field.module_id == module.id,
                Field.required.is_(True),
                Field.is_deleted.is_(False),
            )
        )
    }
    record = Record(
        org_id=module.org_id,
        module_id=module.id,
        data={
            **required,
            str(salary.id): 15000,
            str(tax.id): 2250,
            str(deductions.id): 2750,
        },
    )
    db.add(record)
    db.flush()
    db.add(
        CalculatedValue(
            org_id=module.org_id,
            record_id=record.id,
            field_id=take_home.id,
            value=_stored(Decimal("10000")),
        )
    )
    db.flush()
    return Paylist(
        db=db,
        module=module,
        department=department,
        salary=salary,
        tax=tax,
        deductions=deductions,
        take_home=take_home,
        record=record,
    )


def test_a_reference_that_is_still_closed_keeps_the_field_in_repair(
    integration_owner_db: Session,
) -> None:
    """Q9: clearing repair needs every reference live; a closed operand keeps it, and the
    field's own reopen of that operand clears it and restores the value.

    ``clear_repairs`` is called directly while Tax is closed: closing two data-carrying
    fields and reopening one is refused by the lifecycle preflight, which is not what this
    test is about."""

    world = _published_paylist(integration_owner_db)
    close_lifecycle(integration_owner_db, LifecycleTargetType.FIELD, world.tax.id, None)

    assert clear_repairs(integration_owner_db) == []
    assert world.repair() == {"reason": "field_closed", "field_id": str(world.tax.id)}
    assert world.value() is None

    reopen_lifecycle(integration_owner_db, LifecycleTargetType.FIELD, world.tax.id, None)

    assert world.fresh(world.tax).is_deleted is False
    assert world.repair() is None
    assert world.value() == _stored(Decimal("10000"))


def test_a_field_close_repairs_its_reader_in_the_same_transaction(
    integration_owner_db: Session,
) -> None:
    """D16: the close hook repairs before commit, so the reader never reads a stale value."""

    world = _published_paylist(integration_owner_db)

    close_lifecycle(integration_owner_db, LifecycleTargetType.FIELD, world.tax.id, None)

    assert world.fresh(world.tax).is_deleted is True
    assert world.fresh(world.take_home).config["repair"] == {
        "reason": "field_closed",
        "field_id": str(world.tax.id),
    }
    assert world.value() is None
