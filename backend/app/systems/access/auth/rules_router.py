"""The password and session rules that each person of a cloud server can read (R16)."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.common.dependencies.auth import get_account_identity
from app.core.config import get_settings
from app.core.database import get_db
from app.core.integrations.supabase_auth import SupabaseAuthUnavailable
from app.systems.manage.workspace.models import PlatformSettings
from app.systems.manage.workspace.security_policy import load_platform_policy

PASSWORD_MAX_LENGTH = 128


def only_in_the_cloud() -> None:
    """On premise the installation owner reads and edits these rules in Access."""
    if get_settings().deployment_mode != "cloud":
        raise HTTPException(404, detail="Not Found")


router = APIRouter(prefix="/auth", tags=["auth"], dependencies=[Depends(only_in_the_cloud)])
Database = Annotated[Session, Depends(get_db)]


class PasswordRules(BaseModel):
    min_length: int
    max_length: int
    mixed_case: bool
    number: bool


class SessionRules(BaseModel):
    quiet_minutes: int
    longest_minutes: int | None
    most_sessions: int | None


def _policy(db: Session, response: Response) -> PlatformSettings:
    response.headers["Cache-Control"] = "no-store"
    try:
        return load_platform_policy(db)
    except (SQLAlchemyError, SupabaseAuthUnavailable) as error:
        db.rollback()
        raise HTTPException(503, detail="The rules are unavailable") from error


@router.get("/password-rules", response_model=PasswordRules)
def get_password_rules(db: Database, response: Response) -> PasswordRules:
    """Public: a person reads these rules before the account exists."""
    policy = _policy(db, response)
    return PasswordRules(
        min_length=max(12, policy.password_min_length),
        max_length=PASSWORD_MAX_LENGTH,
        mixed_case=policy.password_require_mixed_case,
        number=policy.password_require_number,
    )


@router.get(
    "/session-rules",
    response_model=SessionRules,
    dependencies=[Depends(get_account_identity)],
)
def get_session_rules(db: Database, response: Response) -> SessionRules:
    policy = _policy(db, response)
    return SessionRules(
        quiet_minutes=policy.session_timeout_minutes,
        longest_minutes=policy.session_absolute_lifetime_minutes,
        most_sessions=policy.session_concurrent_limit,
    )
