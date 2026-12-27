"""Cross-department approval routes (S8, spec `automations-approval` API table)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
from app.common.dependencies.headers import private_no_store
from app.common.preconditions import private_conflict
from app.core.base_model import utc_now
from app.core.database import get_db
from app.systems.access.policy.checks import (
    require_department_manage,
    require_fresh_department_manage,
)
from app.systems.access.users.membership import organization_membership
from app.systems.access.users.models import User
from app.systems.manage.licensing.editions import Feature
from app.systems.manage.licensing.limits import feature_gate
from app.systems.openview.automations.router import _database_errors
from app.systems.openview.automations.service import CACHE
from app.systems.sandbox.automations import approvals
from app.systems.sandbox.automations.models import Automation, AutomationApproval
from app.systems.sandbox.automations.schemas import (
    AutomationApprovalItem,
    AutomationApprovalListResponse,
    AutomationApproveRequest,
)
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.relationships.locking import lock_row, wait_briefly_for_locks

router = APIRouter(
    tags=["automations"],
    dependencies=[Depends(private_no_store), Depends(feature_gate(Feature.AUTOMATIONS))],
)
Identity = Annotated[CurrentIdentity, Depends(get_current_identity)]
Database = Annotated[Session, Depends(get_db)]


def _managed_department(
    db: Session, identity: CurrentIdentity, department_id: UUID, *, fresh: bool = False
) -> tuple[Department, User]:
    user = get_current_user(identity)
    membership = organization_membership(db, user.id)
    if membership is None:
        raise HTTPException(404, detail="Department not found", headers=CACHE)
    department = db.scalar(
        select(Department).where(
            Department.id == department_id,
            Department.org_id == membership.org_id,
            Department.is_deleted.is_(False),
            Department.deleted_at.is_(None),
        )
    )
    if department is None:
        raise HTTPException(404, detail="Department not found", headers=CACHE)
    if fresh:
        # The output commits: recheck under the authority locks so a revocation wins (A7).
        require_fresh_department_manage(
            db,
            actor_id=user.id,
            session_id=identity.session_id,
            department_id=department.id,
        )
    else:
        # A7: a same-organization member without target-department manage gets 403, not 404.
        require_department_manage(db, user, department.id)
    return department, user


def _targeted_automation(
    db: Session, department: Department, automation_id: UUID, *, lock: bool
) -> tuple[Automation, Module, list[dict[str, object]]]:
    rule = (
        lock_row(db, Automation, automation_id)
        if lock
        else db.get(Automation, automation_id)
    )
    if rule is None or rule.is_deleted or rule.org_id != department.org_id:
        raise HTTPException(404, detail="Automation not found", headers=CACHE)
    module = db.get(Module, rule.module_id)
    if module is None or module.is_deleted:
        raise HTTPException(404, detail="Automation not found", headers=CACHE)
    crossed = approvals.cross_actions_by_department(db, module, rule.actions)
    actions = crossed.get(department.id)
    if not actions:
        raise HTTPException(
            404, detail="Automation does not target this department", headers=CACHE
        )
    return rule, module, actions


@router.get(
    "/departments/{department_id}/automation-approvals",
    response_model=AutomationApprovalListResponse,
    operation_id="list_department_automation_approvals",
)
def list_department_automation_approvals(
    department_id: UUID,
    identity: Identity,
    db: Database,
) -> AutomationApprovalListResponse:
    """List foreign automations that target this department (A9, AP-9)."""

    with _database_errors(db):
        department, _user = _managed_department(db, identity, department_id)
        return AutomationApprovalListResponse(
            items=approvals.department_approval_items(db, department)
        )


@router.post(
    "/departments/{department_id}/automation-approvals/{automation_id}/approve",
    response_model=AutomationApprovalItem,
    operation_id="approve_department_automation",
)
def approve_department_automation(
    department_id: UUID,
    automation_id: UUID,
    payload: AutomationApproveRequest,
    identity: Identity,
    db: Database,
) -> AutomationApprovalItem:
    """Approve the fingerprint the manager reviewed; a mismatch is 409 approval_stale (A7, A8)."""

    with _database_errors(db):
        department, user = _managed_department(db, identity, department_id, fresh=True)
        wait_briefly_for_locks(db)
        rule, _module, crossed = _targeted_automation(
            db, department, automation_id, lock=True
        )
        if rule.repair is not None:
            raise private_conflict(
                "automation_needs_repair",
                "Repair this automation before enabling it",
            )
        current = approvals.fingerprint(crossed)
        if payload.fingerprint != current:
            raise private_conflict(
                "approval_stale",
                "The automation changed after you reviewed it",
            )
        row = db.scalar(
            select(AutomationApproval)
            .where(
                AutomationApproval.automation_id == rule.id,
                AutomationApproval.department_id == department.id,
            )
            .with_for_update()
        )
        if row is None:
            row = AutomationApproval(
                org_id=rule.org_id,
                automation_id=rule.id,
                department_id=department.id,
                fingerprint=current,
                approved_by=user.id,
            )
            db.add(row)
        else:
            row.fingerprint = current
            row.approved_by = user.id
            row.approved_at = utc_now()
        db.commit()
        items = approvals.department_approval_items(db, department)
        item = next(
            (entry for entry in items if entry.automation_id == rule.id), None
        )
        if item is None:
            # A concurrent save removed the cross action after the review (A8).
            raise private_conflict(
                "approval_stale",
                "The automation changed after you reviewed it",
            )
        return item


@router.delete(
    "/departments/{department_id}/automation-approvals/{automation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="withdraw_department_automation",
)
def withdraw_department_automation(
    department_id: UUID,
    automation_id: UUID,
    identity: Identity,
    db: Database,
) -> Response:
    """Withdraw the approval; the automation switches off (A8, AP-4)."""

    with _database_errors(db):
        department, _user = _managed_department(db, identity, department_id, fresh=True)
        wait_briefly_for_locks(db)
        rule, _module, _crossed = _targeted_automation(
            db, department, automation_id, lock=True
        )
        row = db.scalar(
            select(AutomationApproval)
            .where(
                AutomationApproval.automation_id == rule.id,
                AutomationApproval.department_id == department.id,
            )
            .with_for_update()
        )
        if row is not None:
            db.delete(row)
        rule.enabled = False
        rule.enabled_by = None
        db.commit()
        return Response(status_code=204, headers=CACHE)


__all__ = ["router"]
