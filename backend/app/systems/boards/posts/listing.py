"""Board post list ordering and authoring visibility queries."""

from typing import Any, cast

from sqlalchemy import and_, literal, or_, select, tuple_
from sqlalchemy.sql import Select
from sqlalchemy.sql.elements import ColumnElement
from sqlalchemy.sql.selectable import ScalarSelect

from app.common.listing import ListQuerySpec
from app.systems.access.policy.readers import active_account_clause
from app.systems.access.users.display_names import user_display_name_sql
from app.systems.access.users.membership import bound_membership_join
from app.systems.access.users.models import Membership, User
from app.systems.boards.posts.models import BoardPost, BoardPostRevision
from app.systems.boards.posts.schemas import PostSort, PostView


def author_name(
    source: type[BoardPost] | type[BoardPostRevision],
) -> ScalarSelect[str]:
    """The name that readers see on the shown version, so a search finds it."""

    return (
        select(user_display_name_sql())
        .join(Membership, bound_membership_join())
        .where(User.id == source.author_id, active_account_clause())
        .correlate(source)
        .scalar_subquery()
    )


def list_spec(view: PostView, *, pinned_first: bool) -> ListQuerySpec[PostSort]:
    source = BoardPostRevision if view is PostView.PUBLISHED else BoardPost
    updated_order = (
        tuple_(BoardPost.pinned, source.updated_at) if pinned_first else source.updated_at
    )
    return ListQuerySpec(
        sort_fields={
            PostSort.CREATED_AT: cast(ColumnElement[Any], source.created_at),
            PostSort.UPDATED_AT: cast(ColumnElement[Any], updated_order),
            PostSort.TITLE: cast(ColumnElement[Any], source.title),
        },
        default_sort=PostSort.UPDATED_AT,
        tie_breaker=cast(ColumnElement[Any], BoardPost.id),
        search_fields=(
            cast(ColumnElement[str], source.title),
            cast(ColumnElement[str], source.body),
            cast(ColumnElement[str], author_name(source)),
        ),
        deleted_field=None,
    )


def display_join() -> ColumnElement[bool]:
    return and_(
        BoardPostRevision.post_id == BoardPost.id,
        BoardPostRevision.publication_number == BoardPost.displayed_publication_number,
        BoardPostRevision.is_deleted.is_(False),
        BoardPostRevision.deleted_at.is_(None),
    )


def editable_statement(
    base: Select[BoardPost], actor: User, manager: bool
) -> Select[BoardPost]:
    """Posts the actor can change: their own, or every live post for a manager."""

    return base.where(
        BoardPost.status.in_(("draft", "scheduled", "published")),
        or_(BoardPost.author_id == actor.id, literal(manager)),
    )
