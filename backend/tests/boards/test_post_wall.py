"""What the announcement wall reads of each post: Important, its files, and its author."""

from datetime import UTC, datetime

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import Membership, User, UserStatus
from app.systems.boards.attachments.models import BoardAttachment
from app.systems.boards.models import Board
from app.systems.boards.posts.author_router import router as author_router
from app.systems.boards.posts.models import BoardPost
from app.systems.boards.posts.router import router
from app.systems.platform.files.models import File
from tests.boards.support import client, grant, member, project_board

pytestmark = pytest.mark.integration


def _world(db: Session) -> tuple[Board, User, User, str]:
    board = project_board(db, f"Wall {uuid7().hex[:8]}")
    author, reader = member(db), member(db)
    grant(db, board, [author], AccessLevel.WRITE)
    grant(db, board, [reader], AccessLevel.READ)
    db.commit()
    return board, author, reader, f"/api/boards/{board.id}/posts"


def _create(db: Session, board: Board, author: User, root: str, **changes: object) -> str:
    db.refresh(board)
    created = client(db, author, router).post(
        root,
        json={"board_revision": board.revision, "title": "Notice", "body": "Text", **changes},
    )
    assert created.status_code == 201, created.text
    return str(created.json()["id"])


def _publish(db: Session, board: Board, author: User, root: str, post_id: str) -> None:
    db.expire_all()
    item = db.scalar(select(BoardPost).where(BoardPost.id == post_id))
    assert item is not None
    published = client(db, author, router).post(
        f"{root}/{post_id}/publish",
        json={
            "board_revision": board.revision,
            "post_revision": item.revision,
            "publication_key": str(uuid7()),
        },
    )
    assert published.status_code == 200, published.text


def _attach(
    db: Session, board: Board, author: User, post_id: str, media_type: str | None, state: str
) -> BoardAttachment:
    file = File(
        org_id=board.org_id, purpose="board_attachment", board_id=board.id, record_id=None,
        creator_id=author.id, filename="file", object_key=uuid7().hex, expected_size=3,
        actual_size=3, digest="a" * 64, state=state, media_type=media_type,
    )
    db.add(file)
    db.flush()
    link = BoardAttachment(
        org_id=board.org_id, board_id=board.id, file_id=file.id, post_id=post_id
    )
    db.add(link)
    db.commit()
    return link


def test_any_writer_marks_their_own_post_as_important_and_removes_the_mark(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, author, reader, root = _world(db)
    plain = _create(db, board, author, root)
    marked = _create(db, board, author, root, important=True)
    writer = client(db, author, router)
    shown = {
        item["id"]: item["important"]
        for item in writer.get(f"{root}?view=draft").json()["items"]
    }
    assert shown == {plain: False, marked: True}

    _publish(db, board, author, root, marked)
    assert client(db, reader, router).get(f"{root}/{marked}").json()["important"] is True
    db.refresh(board)
    item = db.scalar(select(BoardPost).where(BoardPost.id == marked))
    assert item is not None
    change = {"board_revision": board.revision, "post_revision": item.revision}
    refused = client(db, reader, router).patch(
        f"{root}/{marked}", json={**change, "important": False}
    )
    assert refused.status_code in {403, 404}
    changed = writer.patch(f"{root}/{marked}", json={**change, "important": False})
    assert changed.status_code == 200
    assert client(db, reader, router).get(f"{root}/{marked}").json()["important"] is False


@pytest.mark.parametrize(
    ("media_types", "state", "has_file", "has_image"),
    [
        ([], "ready", False, False),
        (["image/png"], "ready", False, True),
        (["application/pdf"], "ready", True, False),
        ([None], "ready", True, False),
        (["image/png", "application/pdf"], "ready", True, True),
        (["application/pdf"], "awaiting_upload", False, False),
    ],
)
def test_a_draft_says_which_kinds_of_file_it_holds(
    integration_owner_db: Session,
    media_types: list[str | None],
    state: str,
    has_file: bool,
    has_image: bool,
) -> None:
    db = integration_owner_db
    board, author, _, root = _world(db)
    post_id = _create(db, board, author, root)
    for media_type in media_types:
        _attach(db, board, author, post_id, media_type, state)
    writer = client(db, author, router)
    listed = writer.get(f"{root}?view=editable").json()["items"][0]
    opened = writer.get(f"{root}/{post_id}?view=editable").json()
    for item in (listed, opened):
        assert (item["has_file"], item["has_image"]) == (has_file, has_image)


def test_readers_see_the_files_of_the_published_version_only(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, author, reader, root = _world(db)
    post_id = _create(db, board, author, root)
    picture = _attach(db, board, author, post_id, "image/png", "ready")
    _publish(db, board, author, root, post_id)
    picture.is_linked = False
    db.commit()
    _attach(db, board, author, post_id, "application/pdf", "ready")

    readable = client(db, reader, router)
    listed = readable.get(root).json()["items"][0]
    opened = readable.get(f"{root}/{post_id}").json()
    for item in (listed, opened):
        assert (item["has_file"], item["has_image"]) == (False, True)
    draft = client(db, author, router).get(f"{root}/{post_id}?view=editable").json()
    assert (draft["has_file"], draft["has_image"]) == (True, False)


@pytest.mark.parametrize("view", ["published", "editable"])
def test_a_search_finds_posts_by_the_name_that_the_wall_shows(
    integration_owner_db: Session, view: str
) -> None:
    db = integration_owner_db
    board, author, _, root = _world(db)
    author.display_name = "Marisol Quintana"
    db.commit()
    post_id = _create(db, board, author, root)
    _publish(db, board, author, root, post_id)
    writer = client(db, author, router)

    def found(term: str) -> list[str]:
        answer = writer.get(root, params={"view": view, "search": term})
        assert answer.status_code == 200, answer.text
        return [item["id"] for item in answer.json()["items"]]

    assert found("quintana") == [post_id]
    # The wall shows the display name, so the hidden username finds nothing.
    assert found(author.username) == []
    author.display_name = ""
    db.commit()
    assert found(author.username) == [post_id]


@pytest.mark.parametrize("change", ["disabled_account", "left_the_organization"])
def test_a_search_never_finds_the_hidden_name_of_a_former_author(
    integration_owner_db: Session, change: str
) -> None:
    db = integration_owner_db
    board, author, reader, root = _world(db)
    author.display_name = "Marisol Quintana"
    db.commit()
    post_id = _create(db, board, author, root)
    _publish(db, board, author, root, post_id)
    searcher = client(db, reader, router, author_router)

    def found(term: str) -> list[str]:
        answer = searcher.get(root, params={"view": "published", "search": term})
        assert answer.status_code == 200, answer.text
        return [item["id"] for item in answer.json()["items"]]

    assert found("quintana") == [post_id]
    if change == "disabled_account":
        author.status = UserStatus.DISABLED.value
    else:
        membership = db.scalar(
            select(Membership).where(
                Membership.user_id == author.id, Membership.org_id == board.org_id
            )
        )
        assert membership is not None
        membership.is_deleted = True
        membership.deleted_at = datetime.now(UTC)
    db.commit()
    # The wall names this author "Author unavailable", so a search must not confirm the name.
    names = searcher.get(f"/api/boards/{board.id}/post-authors").json()
    assert names["items"] == []
    assert found("quintana") == []
    assert found(author.username) == []
    assert found("notice") == [post_id]
