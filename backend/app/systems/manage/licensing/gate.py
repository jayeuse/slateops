"""The gate of a whole router of an Office feature (spec editions.md, ED-7)."""

from collections.abc import Callable
from typing import Annotated, Any

from fastapi import Depends
from sqlalchemy.orm import Session

from app.common.dependencies.auth import get_current_user
from app.core.database import get_db
from app.systems.manage.licensing import limits
from app.systems.manage.licensing.editions import Feature


def feature_gate(
    feature: Feature, signed_in: Callable[..., Any] = get_current_user
) -> Callable[..., Any]:
    """A router dependency: every route of the feature answers 403 when the plan lacks it.

    A router's dependencies run before those of its routes. In the cloud the plan belongs to
    the bound organization, so the gate first asks for the sign-in, which binds it. Give
    ``signed_in`` the dependency that the routes use: FastAPI then runs it once.
    """

    def gate(
        _signed_in: Annotated[Any, Depends(signed_in)],
        db: Annotated[Session, Depends(get_db)],
    ) -> None:
        limits.require_feature(db, feature)

    return gate
