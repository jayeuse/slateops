"""Manager-added module automations under department manage and Office edition (spec 6)."""

from collections.abc import Mapping, Sequence
from functools import partial
from typing import Annotated, Any, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
from app.common.dependencies.headers import private_no_store
from app.common.listing import ListQuerySpec, execute_standard_list
from app.core.database import get_db
from app.systems.access.policy.checks import (
    department_filter,
    require_department_manage,
)
from app.systems.manage.licensing.editions import Feature
from app.systems.manage.licensing.limits import feature_gate
from app.systems.openview.automations import service as calc_service
from app.systems.openview.automations._routing import (
    database_errors,
    lock_department_module,
    managed_module,
)
from app.systems.sandbox.automations import approvals, service, trials, validate
from app.systems.sandbox.automations.models import Automation, AutomationRun
from app.systems.sandbox.automations.schemas import (
    AUTOMATION_LIMIT,
    AutomationCreateRequest,
    AutomationListRequest,
    AutomationListResponse,
    AutomationResponse,
    AutomationRunListRequest,
    AutomationRunListResponse,
    AutomationRunSortField,
    AutomationSortField,
    AutomationTargetsResponse,
    AutomationUpdateRequest,
    DepartmentAutomationListRequest,
    DepartmentAutomationSortField,
)
from app.systems.sandbox.automations.trial_schemas import (
    AutomationTrialRequest,
    AutomationTrialResponse,
)
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.positions import close_and_compact
from app.systems.sandbox.relationships.locking import (
    lock_row,
)

router = APIRouter(
    tags=["automations"],
    dependencies=[Depends(private_no_store), Depends(feature_gate(Feature.AUTOMATIONS))],
)
Identity = Annotated[CurrentIdentity, Depends(get_current_identity)]
Database = Annotated[Session, Depends(get_db)]
IfMatch = Annotated[str | None, Header()]

AUTOMATION_LIST_SPEC = ListQuerySpec(
    sort_fields={
        AutomationSortField.POSITION: cast(ColumnElement[Any], Automation.position),
        AutomationSortField.NAME: cast(ColumnElement[Any], Automation.name),
    },
    default_sort=AutomationSortField.POSITION,
    tie_breaker=cast(ColumnElement[Any], Automation.id),
    search_fields=(cast(ColumnElement[str], Automation.name),),
    deleted_field=cast(ColumnElement[bool], Automation.is_deleted),
)

DEPARTMENT_AUTOMATION_LIST_SPEC = ListQuerySpec(
    sort_fields={
        DepartmentAutomationSortField.NAME: cast(ColumnElement[Any], Automation.name),
        DepartmentAutomationSortField.MODULE: cast(ColumnElement[Any], Module.module_name),
    },
    default_sort=DepartmentAutomationSortField.NAME,
    tie_breaker=cast(ColumnElement[Any], Automation.id),
    search_fields=(
        cast(ColumnElement[str], Automation.name),
        cast(ColumnElement[str], Module.module_name),
    ),
    deleted_field=cast(ColumnElement[bool], Automation.is_deleted),
)

AUTOMATION_RUN_LIST_SPEC = ListQuerySpec(
    sort_fields={
        AutomationRunSortField.CREATED_AT: cast(ColumnElement[Any], AutomationRun.created_at),
    },
    default_sort=AutomationRunSortField.CREATED_AT,
    tie_breaker=cast(ColumnElement[Any], AutomationRun.id),
)
_database_errors = partial(
    database_errors,
    save="Unable to save the automation",
    unavailable="Automations are temporarily unavailable",
)
_managed_module = managed_module
_lock_department_module = lock_department_module


def _automation(db: Session, automation_id: UUID) -> Automation:
    rule = db.get(Automation, automation_id)
    if rule is None or rule.is_deleted:
        raise HTTPException(404, detail="Automation not found", headers=service.CACHE)
    return rule


def _locked_automation(db: Session, automation_id: UUID) -> Automation:
    rule = lock_row(db, Automation, automation_id)
    if rule is None or rule.is_deleted:
        raise HTTPException(404, detail="Automation not found", headers=service.CACHE)
    return rule


def _last_runs_map(db: Session, automation_ids: Sequence[UUID]) -> Any:
    return service.last_runs_map(db, automation_ids)


def _module_names_map(db: Session, module_ids: Sequence[UUID]) -> Mapping[UUID, str]:
    return service.module_names_map(db, module_ids)


@router.get(
    "/modules/{module_id}/automations",
    response_model=AutomationListResponse,
    operation_id="list_module_automations",
)
def list_module_automations(
    module_id: UUID,
    identity: Identity,
    db: Database,
    params: Annotated[AutomationListRequest, Query()],
) -> AutomationListResponse:
    """List automations on a module; requires department manage (spec 6)."""

    with _database_errors(db):
        module, actor = _managed_module(db, identity, module_id)
        require_department_manage(db, actor, module.department_id)
        statement = select(Automation).where(
            Automation.org_id == module.org_id,
            Automation.module_id == module.id,
        )
        result = execute_standard_list(db, statement, params, AUTOMATION_LIST_SPEC)
        items = service.build_automation_responses(
            db,
            result.items,
            module_names={module.id: module.module_name},
            last_runs=_last_runs_map(db, [item.id for item in result.items]),
        )
        return AutomationListResponse(items=items, pagination=result.pagination)


@router.post(
    "/modules/{module_id}/automations",
    response_model=AutomationResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="create_module_automation",
)
def create_module_automation(
    module_id: UUID,
    payload: AutomationCreateRequest,
    identity: Identity,
    db: Database,
    response: Response,
) -> AutomationResponse:
    """Create a module automation owned by the module's department (starts off, D12)."""

    with _database_errors(db):
        module, actor = _managed_module(db, identity, module_id)
        _lock_department_module(db, module, actor)
        rules = service.active_automations(db, module.id)
        if service.automation_name_in_use(rules, payload.name):
            raise calc_service.conflict(
                "name_conflict", f"An automation named {payload.name} already exists"
            )
        if len(rules) >= AUTOMATION_LIMIT:
            raise calc_service.conflict(
                "limit_reached",
                f"The module already holds {AUTOMATION_LIMIT} automations",
            )
        validated = validate.validate_automation_definition(
            db=db, module=module, actor=actor, payload=payload
        )
        rule = Automation(
            org_id=module.org_id,
            module_id=module.id,
            added_by_department_id=module.department_id,
            name=payload.name,
            enabled=False,
            enabled_by=None,
            when_kind=validated["when_kind"],
            when_field_id=validated["when_field_id"],
            when_condition=validated["when_condition"],
            when_offset_days=validated.get("when_offset_days"),
            schedule=validated.get("schedule"),
            match=payload.match,
            conditions=validated["conditions"],
            actions=validated["actions"],
            repair=None,
            position=len(rules),
        )
        db.add(rule)
        db.commit()
        db.refresh(rule)
        response.headers["Location"] = f"/api/automations/{rule.id}"
        return service.build_automation_responses(
            db, [rule], module_names={module.id: module.module_name}, last_runs={}
        )[0]


@router.get(
    "/automations/{automation_id}",
    response_model=AutomationResponse,
    operation_id="read_automation",
)
def read_automation(
    automation_id: UUID,
    identity: Identity,
    db: Database,
) -> AutomationResponse:
    """Read one automation; requires department manage (spec 6)."""

    with _database_errors(db):
        rule = _automation(db, automation_id)
        module, actor = _managed_module(db, identity, rule.module_id)
        require_department_manage(db, actor, module.department_id)
        runs = _last_runs_map(db, [rule.id])
        return service.build_automation_responses(
            db, [rule], module_names={module.id: module.module_name}, last_runs=runs
        )[0]


@router.patch(
    "/automations/{automation_id}",
    response_model=AutomationResponse,
    responses={
        412: {"description": "If-Match does not match the automation's updated_at"},
        428: {"description": "If-Match header is missing"},
    },
    operation_id="update_automation",
)
def update_automation(
    automation_id: UUID,
    payload: AutomationUpdateRequest,
    identity: Identity,
    db: Database,
    if_match: IfMatch = None,
) -> AutomationResponse:
    """Update an automation definition or toggle enabled (If-Match required, spec 6)."""

    with _database_errors(db):
        rule = _automation(db, automation_id)
        module, actor = _managed_module(db, identity, rule.module_id)
        _lock_department_module(db, module, actor)
        rule = _locked_automation(db, automation_id)
        service.require_current_automation_revision(rule, if_match)
        rules = service.active_automations(db, module.id)

        service.apply_automation_update(
            db,
            module=module,
            actor=actor,
            rule=rule,
            payload=payload,
            rules=rules,
            validate_fn=validate.validate_automation_definition,
            authorize_send_fn=service.authorize_send,
        )
        db.commit()
        db.refresh(rule)
        runs = _last_runs_map(db, [rule.id])
        return service.build_automation_responses(
            db, [rule], module_names={module.id: module.module_name}, last_runs=runs
        )[0]


@router.delete(
    "/automations/{automation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="close_automation",
)
def close_automation(
    automation_id: UUID,
    identity: Identity,
    db: Database,
) -> Response:
    """Soft-close an automation and compact module automation positions."""

    with _database_errors(db):
        rule = _automation(db, automation_id)
        module, actor = _managed_module(db, identity, rule.module_id)
        _lock_department_module(db, module, actor)
        rule = _locked_automation(db, automation_id)
        rules = service.active_automations(db, module.id)
        close_and_compact(db, rule, rules)
        approvals.delete_approvals(db, rule.id)
        db.commit()
        return Response(status_code=204, headers=service.CACHE)


@router.get(
    "/automations/{automation_id}/runs",
    response_model=AutomationRunListResponse,
    operation_id="list_automation_runs",
)
def list_automation_runs(
    automation_id: UUID,
    identity: Identity,
    db: Database,
    params: Annotated[AutomationRunListRequest, Query()],
) -> AutomationRunListResponse:
    """List runs of one automation newest first; requires department manage (spec 6)."""

    with _database_errors(db):
        rule = _automation(db, automation_id)
        module, actor = _managed_module(db, identity, rule.module_id)
        require_department_manage(db, actor, module.department_id)
        statement = select(AutomationRun).where(
            AutomationRun.org_id == module.org_id,
            AutomationRun.automation_id == rule.id,
        )
        if params.state is not None:
            statement = statement.where(AutomationRun.state == params.state)
        result = execute_standard_list(db, statement, params, AUTOMATION_RUN_LIST_SPEC)
        items = service.build_run_responses(db, module, actor, result.items)
        return AutomationRunListResponse(items=items, pagination=result.pagination)


@router.post(
    "/modules/{module_id}/automation-trials",
    response_model=AutomationTrialResponse,
    operation_id="try_module_automation",
)
def try_module_automation(
    module_id: UUID,
    payload: AutomationTrialRequest,
    identity: Identity,
    db: Database,
) -> AutomationTrialResponse:
    """Evaluate conditions and plan actions on one record without writing anything (spec 5)."""

    with _database_errors(db):
        module, actor = _managed_module(db, identity, module_id)
        require_department_manage(db, actor, module.department_id)
        record = trials.resolve_trial_record(db, module, payload, headers=service.CACHE)
        validated = validate.validate_automation_definition(
            db=db, module=module, actor=actor, payload=payload.automation
        )
        result = trials.run_automation_trial(
            db,
            module=module,
            record=record,
            draft=payload.automation,
            validated=validated,
            actor=actor,
            automation_id=payload.automation_id,
        )
        db.rollback()
        return result


@router.get(
    "/modules/{module_id}/automation-targets",
    response_model=AutomationTargetsResponse,
    operation_id="list_automation_targets",
)
def list_automation_targets(
    module_id: UUID,
    identity: Identity,
    db: Database,
) -> AutomationTargetsResponse:
    """Return available target modules, channels, Board stages, groups, and people (spec 6)."""

    with _database_errors(db):
        module, actor = _managed_module(db, identity, module_id)
        require_department_manage(db, actor, module.department_id)
        return service.build_targets_response(db, module, actor)


@router.get(
    "/departments/{department_id}/automations",
    response_model=AutomationListResponse,
    operation_id="list_department_automations",
)
def list_department_automations(
    department_id: UUID,
    identity: Identity,
    db: Database,
    params: Annotated[DepartmentAutomationListRequest, Query()],
) -> AutomationListResponse:
    """List automations across all modules of a department (D3, AC-E12)."""

    with _database_errors(db):
        user = get_current_user(identity)
        department = db.scalar(
            select(Department).where(
                Department.id == department_id,
                Department.is_deleted.is_(False),
                department_filter(db, user, Department.id),
            )
        )
        if department is None:
            raise HTTPException(404, detail="Department not found", headers=service.CACHE)
        require_department_manage(db, user, department.id)
        statement = (
            select(Automation)
            .join(Module, Module.id == Automation.module_id)
            .where(
                Automation.org_id == department.org_id,
                Module.org_id == department.org_id,
                Module.department_id == department.id,
                Module.is_deleted.is_(False),
            )
        )
        result = execute_standard_list(db, statement, params, DEPARTMENT_AUTOMATION_LIST_SPEC)
        items = service.build_automation_responses(
            db,
            result.items,
            module_names=_module_names_map(db, [item.module_id for item in result.items]),
            last_runs=_last_runs_map(db, [item.id for item in result.items]),
        )
        return AutomationListResponse(items=items, pagination=result.pagination)
