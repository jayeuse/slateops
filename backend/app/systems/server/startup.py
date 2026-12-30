"""Startup guard preventing cloud mode while the server admin owns an organization."""

from sqlalchemy import select
from sqlalchemy.engine import Engine

from app.core.config import get_settings
from app.systems.access.users.models import PlatformOperator
from app.systems.manage.workspace.models import WorkspaceProfile


class ServerAdminNotSeparatedError(RuntimeError):
    """Cloud mode cannot start while the server admin still owns an organization."""


def require_separated_server_admin(engine: Engine) -> None:
    """Refuse to start in cloud mode when a platform operator owns an active organization."""

    if get_settings().deployment_mode != "cloud":
        return
    statement = (
        select(WorkspaceProfile.id)
        .join(PlatformOperator, PlatformOperator.user_id == WorkspaceProfile.owner_user_id)
        .where(
            WorkspaceProfile.is_deleted.is_(False),
            PlatformOperator.is_deleted.is_(False),
        )
        .limit(1)
    )
    with engine.connect() as connection:
        owned = connection.scalar(statement)
    if owned is not None:
        raise ServerAdminNotSeparatedError(
            "The server admin still owns an organization. "
            "Run `sudo slateops-cloud separate` before starting in cloud mode."
        )
