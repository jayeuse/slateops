"""Each signed-in person's own cloud plan and usage (spec cloud-accounts.md P8)."""

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.common.dependencies.auth import CurrentIdentity, get_account_identity
from app.core.base_model import utc_now
from app.core.database import get_db
from app.core.database.organization_scope import scope_session
from app.systems.access.auth.rules_router import only_in_the_cloud
from app.systems.manage.licensing import usage
from app.systems.manage.licensing.editions import Feature, Level, Limit, cloud_terms
from app.systems.manage.licensing.schemas import LimitUse
from app.systems.manage.licensing.state import (
    Phase,
    account_plan,
    evaluate_plan,
    level_numbers,
    plan_level,
)
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.server.level_records import restore_organization_scope

router = APIRouter(prefix="/auth/me", tags=["auth"], dependencies=[Depends(only_in_the_cloud)])
Database = Annotated[Session, Depends(get_db)]
ALL_LEVELS = (Level.FREE, Level.OFFICE, Level.HEADQUARTERS)


class OwnOrganizationPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    name: str


class CloudPlanPrice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    level: Level
    name: str
    monthly_usd: int
    yearly_usd: int
    seats: int | None
    guests: int | None


class AccountPlanResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    level: Level
    name: str
    phase: Phase
    starts: date | None
    ends: date | None
    grace_ends: date | None
    warning_ends: date | None
    features: list[Feature]
    limits: list[LimitUse]
    own_organization: OwnOrganizationPlan | None
    read_only: bool
    plans: list[CloudPlanPrice]


@router.get("/plan", response_model=AccountPlanResponse, operation_id="auth_get_my_plan")
def get_my_plan(
    identity: Annotated[CurrentIdentity, Depends(get_account_identity)],
    db: Database,
    response: Response,
) -> AccountPlanResponse:
    response.headers["Cache-Control"] = "no-store"
    today = utc_now().date()
    user_id = identity.user.id
    plan = account_plan(db, user_id)
    levels = level_numbers(db)
    state = evaluate_plan(plan, levels, today)
    own_org = db.scalar(
        select(WorkspaceProfile)
        .where(
            WorkspaceProfile.owner_user_id == user_id,
            WorkspaceProfile.is_deleted.is_(False),
        )
        .order_by(WorkspaceProfile.id)
        .limit(1)
    )
    counted: dict[Limit, int] = {}
    read_only = False
    if own_org is not None:
        shown = {limit for limit, allowed in state.terms.limits.items() if allowed is not None}
        with restore_organization_scope(db):
            scope_session(db, own_org.id)
            counted = usage.all_usage(db, shown | {Limit.SEATS, Limit.GUESTS})
        read_only = any(
            allowed is not None and counted[limit] > allowed
            for limit, allowed in state.terms.limits.items()
        )
    found = state.license
    plans = [
        CloudPlanPrice(
            level=lvl,
            name=terms.name,
            monthly_usd=terms.monthly_usd,
            yearly_usd=terms.yearly_usd,
            seats=terms.limits[Limit.SEATS],
            guests=terms.limits[Limit.GUESTS],
        )
        for lvl in ALL_LEVELS
        for terms in (cloud_terms(lvl, levels.get(lvl, {})),)
    ]
    return AccountPlanResponse(
        level=plan_level(state),
        name=state.terms.name,
        phase=state.phase,
        starts=found.starts if found else None,
        ends=found.ends if found else None,
        grace_ends=state.grace_ends,
        warning_ends=state.warning_ends,
        features=sorted(state.terms.features),
        limits=[
            LimitUse(
                limit=limit,
                allowed=allowed,
                used=counted.get(limit) if own_org is not None else None,
            )
            for limit, allowed in state.terms.limits.items()
        ],
        own_organization=(
            OwnOrganizationPlan(id=own_org.id, name=own_org.display_name)
            if own_org is not None
            else None
        ),
        read_only=read_only,
        plans=plans,
    )
