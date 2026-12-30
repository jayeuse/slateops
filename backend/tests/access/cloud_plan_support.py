"""A plan with room for the people of a cloud test: Free holds two."""

from datetime import timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.base_model import utc_now
from app.systems.manage.licensing.models import AccountLicense


def give_office(db: Session, *user_ids: UUID) -> None:
    """Give each account an Office license; it counts in the organization the account owns."""
    today = utc_now().date()
    for user_id in user_ids:
        db.add(AccountLicense(
            user_id=user_id, level="office", starts=today, ends=today + timedelta(days=30),
            own_limits={}, revision=1,
        ))
    db.flush()


def remove_licenses(db: Session, *user_ids: UUID) -> None:
    for row in db.scalars(select(AccountLicense).where(AccountLicense.user_id.in_(user_ids))):
        db.delete(row)
    db.flush()
