"""Public avatar addresses for people in Comms answers, when the viewer may open them."""

from collections.abc import Collection
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.access.users.display_names import avatar_url
from app.systems.access.users.models import User
from app.systems.access.users.person_visibility import visible_person_ids
from app.systems.comms.access import fresh_membership


def avatar_urls(db: Session, viewer: User, person_ids: Collection[UUID]) -> dict[UUID, str | None]:
    """The avatar address of each person the viewer may open today, or None.

    The address has the same public shape as ``direct_candidates``: only the API path
    when the account has an avatar file, never a Storage key. ``visible_person_ids``
    is the shared check: an active account in the bound organization that the viewer
    may see through a module, Board, group or conversation.
    """
    ids = set(person_ids)
    if not ids or fresh_membership(db, viewer) is None:
        return dict.fromkeys(ids)
    visible = visible_person_ids(db, viewer, ids)
    if not visible:
        return dict.fromkeys(ids)
    photos = dict(
        db.execute(
            select(User.id, User.avatar_file_id).where(User.id.in_(visible))
        ).all()
    )
    return {
        person_id: avatar_url(person_id, photos.get(person_id)) if person_id in visible else None
        for person_id in ids
    }
