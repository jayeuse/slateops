"""The name of a person is one rule, in a query and in Python."""

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.access.users.display_names import user_display_name, user_display_name_sql
from app.systems.access.users.models import User

pytestmark = pytest.mark.integration


@pytest.mark.parametrize(
    ("display_name", "shown"),
    [
        ("Ana Cruz", "Ana Cruz"),
        (" Ana Cruz ", "Ana Cruz"),
        (None, "ana.cruz"),
        ("", "ana.cruz"),
        ("   ", "ana.cruz"),
        # PostgreSQL ``trim`` removes only the space, so Python must not remove more.
        ("\tAna\n", "\tAna\n"),
        ("\u00a0", "\u00a0"),
    ],
)
def test_a_query_and_python_show_the_same_name(
    integration_owner_db: Session, display_name: str | None, shown: str
) -> None:
    db = integration_owner_db
    person = User(
        id=uuid7(),
        username="ana.cruz",
        email="ana.cruz@example.test",
        status="active",
        display_name=display_name,
    )
    db.add(person)
    db.flush()

    in_a_query = db.scalar(select(user_display_name_sql()).where(User.id == person.id))
    in_python = user_display_name(person.display_name, person.username)

    assert (in_a_query, in_python) == (shown, shown)
