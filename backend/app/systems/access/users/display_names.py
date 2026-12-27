"""The name that a person shows: the display name, else the username."""

from typing import cast

from sqlalchemy import ColumnElement, func

from app.systems.access.users.models import User


def user_display_name_sql() -> ColumnElement[str]:
    """The name inside a query on ``User``; keep it equal to ``user_display_name``."""

    return cast(
        ColumnElement[str],
        func.coalesce(func.nullif(func.trim(User.display_name), ""), User.username),
    )


def user_display_name(display_name: str | None, username: str) -> str:
    """The name of a loaded person; PostgreSQL ``trim`` removes only the space character."""

    return (display_name or "").strip(" ") or username
