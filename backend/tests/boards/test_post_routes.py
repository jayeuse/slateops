"""Board post HTTP views, publication, lifecycle and revision contracts."""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session
from uuid6 import uuid7

import app.systems.boards.post_router as post_routes
from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User
from app.systems.boards.models import Board
from app.systems.boards.post_models import BoardPost, BoardPostRevision
from app.systems.boards.post_pin_router import router as pin_router
from app.systems.boards.post_router import router
from app.systems.boards.post_schemas import PostCreate, PostSchedule
from app.systems.manage.audit.models import AuditAction, AuditLog
from tests.boards.support import client, grant, member, project_board

_LEVELS = {"view": AccessLevel.READ, "edit": AccessLevel.WRITE, "manage": AccessLevel.MANAGE}


def _client(db: Session, actor: User) -> TestClient:
    return client(db, actor, router, pin_router)


def _actor(db: Session, label: str, *, write: bool = True) -> User:
    return member(db, label)


def _board(db: Session, owner: User) -> Board:
    """A project Board on which ``owner`` writes."""

    board = project_board(db, f"Post Board {uuid7().hex[:8]}")
    grant(db, board, [owner], AccessLevel.WRITE)
    return board


def _grant(db: Session, board: Board, actor: User, permission: str) -> None:
    grant(db, board, [actor], _LEVELS.get(permission, permission))


def _create_payload(board_revision: int, **changes: object) -> dict[str, object]:
    return {
        "board_revision": board_revision,
        "title": "Opening notice",
        "body": "The office is open.",
        **changes,
    }


def test_post_input_rejects_audiences_unknown_fields_and_non_utc_timing() -> None:
    valid = _create_payload(1)
    assert PostCreate.model_validate(valid).title == "Opening notice"
    for candidate in (
        {**valid, "audience": {"kind": "everyone"}},
        {**valid, "title": "  "},
        {**valid, "body": "x" * 2001},
        {**valid, "expires_at": "2026-09-24T10:00:00+08:00"},
        {**valid, "attachments": []},
    ):
        with pytest.raises(ValidationError):
            PostCreate.model_validate(candidate)
    with pytest.raises(ValidationError):
        PostSchedule.model_validate(
            {"board_revision": 1, "post_revision": 1, "publish_at": "2026-09-25T10:00:00"}
        )
    from app.systems.boards.post_schemas import PostPin

    assert PostPin.model_validate(
        {"board_revision": 1, "post_revision": 1, "pinned": True}
    ).replace_pinned is False
    for invalid_pin in (
        {"board_revision": 1, "post_revision": 1, "pinned": False, "replace_pinned": True},
        {"board_revision": 1, "post_revision": 1, "pinned": "yes"},
        {"board_revision": 0, "post_revision": 1, "pinned": True},
        {"board_revision": 1, "post_revision": 0, "pinned": True},
        {"board_revision": 1, "post_revision": 1, "pinned": True, "extra": 1},
    ):
        with pytest.raises(ValidationError):
            PostPin.model_validate(invalid_pin)


@pytest.mark.integration
def test_views_show_readers_the_published_version_and_writers_their_own_drafts(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    author = _actor(db, "views-author")
    other_writer = _actor(db, "views-other")
    manager = _actor(db, "views-manager")
    reader = _actor(db, "views-reader")
    board = _board(db, author)
    _grant(db, board, other_writer, "edit")
    _grant(db, board, manager, "manage")
    _grant(db, board, reader, "view")
    db.commit()
    root = f"/api/boards/{board.id}/posts"
    author_client = _client(db, author)
    created = author_client.post(root, json=_create_payload(1))
    item_id = created.json()["id"]
    author_client.post(
        f"{root}/{item_id}/publish",
        json={"board_revision": 2, "post_revision": 1, "publication_key": str(uuid7())},
    )
    author_client.patch(
        f"{root}/{item_id}",
        json={"board_revision": 3, "post_revision": 2, "title": "Unpublished edit"},
    )
    draft = author_client.post(root, json=_create_payload(4, title="Only a draft"))
    assert draft.status_code == 201

    shown = _client(db, reader).get(f"{root}?view=published").json()
    assert [item["title"] for item in shown["items"]] == ["Opening notice"]
    assert shown["items"][0]["post_revision"] is None
    assert _client(db, reader).get(f"{root}?view=draft").json()["pagination"]["total"] == 0
    assert _client(db, reader).get(f"{root}?view=editable").status_code == 403
    assert _client(db, reader).get(f"{root}?view=archive").status_code == 403
    assert _client(db, other_writer).get(f"{root}?view=editable").json()["pagination"]["total"] == 0
    assert _client(db, author).get(f"{root}?view=editable").json()["pagination"]["total"] == 2
    assert _client(db, manager).get(f"{root}?view=draft").json()["pagination"]["total"] == 2
    detail = _client(db, author).get(f"{root}/{item_id}?view=editable")
    assert detail.status_code == 200 and detail.json()["title"] == "Unpublished edit"
    assert _client(db, other_writer).get(f"{root}/{item_id}?view=editable").status_code == 404
    assert _client(db, reader).get(f"{root}/{item_id}").json()["title"] == "Opening notice"


@pytest.mark.integration
def test_post_publication_retry_archive_restore_and_delete(integration_owner_db: Session) -> None:
    db = integration_owner_db
    owner = _actor(db, "lifecycle-owner")
    manager = _actor(db, "lifecycle-manager")
    board = _board(db, owner)
    _grant(db, board, manager, "manage")
    db.commit()
    root = f"/api/boards/{board.id}/posts"
    owner_client, manager_client = _client(db, owner), _client(db, manager)

    created = owner_client.post(root, json=_create_payload(1))
    assert created.status_code == 201
    post_id = created.json()["id"]
    assert created.json() == {"id": post_id, "post_revision": 1, "board_revision": 2}
    assert created.headers["Location"] == f"{root}/{post_id}?view=draft"
    key = uuid7()
    publish_body = {"board_revision": 2, "post_revision": 1, "publication_key": str(key)}
    first = owner_client.post(f"{root}/{post_id}/publish", json=publish_body)
    assert first.status_code == 200
    assert owner_client.post(f"{root}/{post_id}/publish", json=publish_body).json() == first.json()
    replay = manager_client.post(f"{root}/{post_id}/publish", json=publish_body)
    assert replay.status_code == 409
    assert replay.json()["detail"]["code"] == "publication_key_conflict"

    changed = owner_client.patch(
        f"{root}/{post_id}",
        json={"board_revision": 3, "post_revision": 2, "title": "Replacement"},
    )
    assert changed.status_code == 200
    scheduled = manager_client.post(
        f"{root}/{post_id}/schedule",
        json={
            "board_revision": 4,
            "post_revision": 3,
            "publish_at": (datetime.now(UTC) + timedelta(days=2)).isoformat(),
        },
    )
    assert scheduled.status_code == 200
    assert manager_client.get(f"{root}/{post_id}").json()["title"] == "Opening notice"
    unpublished = owner_client.post(
        f"{root}/{post_id}/unpublish", json={"board_revision": 5, "post_revision": 4}
    )
    assert unpublished.status_code == 200
    assert manager_client.get(f"{root}/{post_id}").status_code == 404
    archived = owner_client.post(
        f"{root}/{post_id}/archive", json={"board_revision": 6, "post_revision": 5}
    )
    assert archived.status_code == 200
    assert manager_client.get(f"{root}?view=archive").json()["pagination"]["total"] == 1
    restored = owner_client.post(
        f"{root}/{post_id}/restore", json={"board_revision": 7, "post_revision": 6}
    )
    assert restored.status_code == 200
    kept = manager_client.request(
        "DELETE", f"{root}/{post_id}", json={"board_revision": 8, "post_revision": 7}
    )
    assert kept.status_code == 200
    assert kept.json()["outcome"] == "archived"
    assert kept.headers["Cache-Control"] == "private, no-store"
    assert db.get(BoardPost, post_id) is not None
    assert db.scalar(select(BoardPostRevision.id).where(BoardPostRevision.post_id == post_id))


@pytest.mark.integration
def test_post_rejects_stale_and_unmanaged_writes_without_partial_changes(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    owner, editor, other_editor, manager = (
        _actor(db, label) for label in ("owner", "editor", "other", "manager")
    )
    board = _board(db, owner)
    for actor, permission in ((editor, "edit"), (other_editor, "edit"), (manager, "manage")):
        _grant(db, board, actor, permission)
    db.commit()
    root = f"/api/boards/{board.id}/posts"
    api = _client(db, editor)
    created = api.post(root, json=_create_payload(1))
    assert created.status_code == 201
    item_id = created.json()["id"]

    not_mine = _client(db, other_editor).patch(
        f"{root}/{item_id}", json={"board_revision": 2, "post_revision": 1, "title": "Not mine"}
    )
    assert not_mine.status_code == 403
    assert (
        _client(db, other_editor)
        .post(f"{root}/{item_id}/archive", json={"board_revision": 2, "post_revision": 1})
        .status_code
        == 403
    )
    stale_board = api.patch(
        f"{root}/{item_id}", json={"board_revision": 1, "post_revision": 1, "title": "Stale"}
    )
    assert stale_board.json()["detail"]["code"] == "stale_board_revision"
    stale_post = api.patch(
        f"{root}/{item_id}", json={"board_revision": 2, "post_revision": 2, "title": "Stale"}
    )
    assert stale_post.json()["detail"]["code"] == "stale_post_revision"
    past = api.post(
        f"{root}/{item_id}/schedule",
        json={
            "board_revision": 2,
            "post_revision": 1,
            "publish_at": (datetime.now(UTC) - timedelta(days=1)).isoformat(),
        },
    )
    assert past.status_code == 422
    assert past.json()["detail"]["code"] == "post_schedule_invalid"
    stored = db.get(BoardPost, item_id)
    assert stored is not None and stored.title == "Opening notice" and stored.revision == 1
    assert db.get(Board, board.id).revision == 2
    managed = _client(db, manager).patch(
        f"{root}/{item_id}",
        json={"board_revision": 2, "post_revision": 1, "title": "Manager edit"},
    )
    assert managed.status_code == 200


@pytest.mark.integration
def test_published_list_orders_by_displayed_revision_not_unpublished_draft_timestamps(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    owner = _actor(db, "order-owner")
    reader = _actor(db, "order-reader")
    board = _board(db, owner)
    _grant(db, board, reader, "view")
    now = datetime.now(UTC)
    early_parent = BoardPost(
        org_id=board.org_id,
        board_id=board.id,
        author_id=owner.id,
        title="B visible",
        body="B body",
        status="published",
        displayed_publication_number=1,
        created_at=now - timedelta(days=6),
        updated_at=now - timedelta(days=2),
    )
    later_parent_with_draft = BoardPost(
        org_id=board.org_id,
        board_id=board.id,
        author_id=owner.id,
        title="Private unpublished edit",
        body="New private body",
        status="draft",
        displayed_publication_number=2,
        created_at=now - timedelta(days=4),
        updated_at=now - timedelta(days=1),
    )
    db.add_all([early_parent, later_parent_with_draft])
    db.flush()
    for parent, title, published_at in (
        (early_parent, "B visible", now - timedelta(days=2)),
        (later_parent_with_draft, "A visible", now - timedelta(days=3)),
    ):
        db.add(
            BoardPostRevision(
                org_id=parent.org_id,
                post_id=parent.id,
                publication_number=parent.displayed_publication_number,
                publication_key=uuid7(),
                content_fingerprint="a" * 64,
                author_id=owner.id,
                title=title,
                body="Public body",
                published_at=published_at,
                created_at=published_at,
                updated_at=published_at,
            )
        )
        db.add(
            BoardPostRevision(
                org_id=parent.org_id,
                post_id=parent.id,
                publication_number=parent.displayed_publication_number + 1,
                publication_key=uuid7(),
                content_fingerprint="b" * 64,
                author_id=owner.id,
                title="Newer retained publication",
                body="Not the displayed body",
                published_at=now,
            )
        )
    db.commit()
    api = _client(db, reader)
    for suffix, expected in (
        ("", early_parent.id),
        ("&sort_by=updated_at&sort_order=desc", early_parent.id),
        ("&sort_by=created_at&sort_order=asc", later_parent_with_draft.id),
    ):
        result = api.get(f"/api/boards/{board.id}/posts?view=published&limit=1{suffix}")
        assert result.status_code == 200 and result.json()["pagination"]["total"] == 2
        assert result.json()["items"][0]["id"] == str(expected)

    page = api.get(f"/api/boards/{board.id}/posts?view=published&limit=2")
    assert page.status_code == 200
    assert page.json()["items"] == [
        api.get(f"/api/boards/{board.id}/posts/{parent.id}").json()
        for parent in (early_parent, later_parent_with_draft)
    ]
    assert [item["publication_number"] for item in page.json()["items"]] == [1, 2]


@pytest.mark.integration
# A half-deleted revision (only one of the two columns set) cannot be stored any more:
# ck_board_post_revisions_deletion_state rejects it, so "deleted" sets both columns.
@pytest.mark.parametrize("unavailable", ("missing", "deleted"))
def test_published_page_refuses_a_displayed_revision_that_becomes_unavailable(
    integration_owner_db: Session, monkeypatch: pytest.MonkeyPatch, unavailable: str
) -> None:
    db = integration_owner_db
    author, reader = _actor(db, "unavailable-author"), _actor(db, "unavailable-reader")
    board = _board(db, author)
    _grant(db, board, reader, "view")
    item = BoardPost(
        org_id=board.org_id,
        board_id=board.id,
        author_id=author.id,
        title="Private draft title",
        body="Private draft body",
        status="draft",
        displayed_publication_number=1,
    )
    db.add(item)
    db.flush()
    values = {
        "org_id": item.org_id,
        "post_id": item.id,
        "publication_number": 1,
        "publication_key": uuid7(),
        "content_fingerprint": "a" * 64,
        "author_id": author.id,
        "title": "Displayed title",
        "body": "Displayed body",
        "published_at": datetime.now(UTC),
    }
    revision = BoardPostRevision(**values)
    db.add(revision)
    db.commit()
    execute_list = post_routes.execute_standard_list

    def make_revision_unavailable(*args, **kwargs):
        page = execute_list(*args, **kwargs)
        db.delete(revision)
        db.flush()
        if unavailable == "deleted":
            db.add(BoardPostRevision(**values, is_deleted=True, deleted_at=datetime.now(UTC)))
            db.flush()
        return page

    api = _client(db, reader)
    path = f"/api/boards/{board.id}/posts?view=published"
    with monkeypatch.context() as patch:
        patch.setattr(post_routes, "execute_standard_list", make_revision_unavailable)
        response = api.get(path)
    assert response.status_code == 409
    assert response.json() == {
        "detail": {
            "code": "publication_invalid",
            "message": "The displayed publication is unavailable",
        }
    }
    hidden = api.get(path)
    assert hidden.status_code == 200
    assert hidden.json()["items"] == []
    assert hidden.json()["pagination"]["total"] == 0


@pytest.mark.integration
@pytest.mark.parametrize("view", ("published", "editable", "draft", "archive"))
def test_default_post_order_is_pinned_first_before_paging(
    integration_owner_db: Session, view: str
) -> None:
    db = integration_owner_db
    owner = _actor(db, "pinned-order-owner")
    board = _board(db, owner)
    _grant(db, board, owner, "manage")
    now = datetime.now(UTC)
    items = []
    for index, (title, pinned, age) in enumerate(
        (("Z pinned", True, 3), ("B recent", False, 1), ("A recent", False, 1))
    ):
        timestamp = now - timedelta(days=age)
        item = BoardPost(
            org_id=board.org_id,
            board_id=board.id,
            author_id=owner.id,
            title=title,
            body="Private draft body",
            pinned=pinned,
            status="archived" if view == "archive" else "draft",
            displayed_publication_number=1,
            created_at=timestamp,
            # The private replacement must not choose the published order.
            updated_at=timestamp if view != "published" else now + timedelta(days=index),
        )
        db.add(item)
        db.flush()
        db.add(
            BoardPostRevision(
                org_id=item.org_id,
                post_id=item.id,
                publication_number=1,
                publication_key=uuid7(),
                content_fingerprint="a" * 64,
                author_id=owner.id,
                title=title,
                body="Displayed publication body",
                published_at=timestamp,
                created_at=timestamp,
                updated_at=timestamp,
            )
        )
        items.append(item)
    db.commit()
    api = _client(db, owner)
    root = f"/api/boards/{board.id}/posts"
    for suffix in ("", "&sort_by=updated_at&sort_order=desc"):
        returned = []
        for offset in range(3):
            result = api.get(f"{root}?view={view}&limit=1&offset={offset}{suffix}")
            assert result.status_code == 200, result.text
            page = result.json()
            assert page["pagination"] == {
                "limit": 1,
                "offset": offset,
                "count": 1,
                "total": 3,
                "total_is_capped": False,
                "has_more": offset < 2,
            }
            returned.append(page["items"][0]["id"])
        assert returned == [str(items[0].id), str(items[2].id), str(items[1].id)]
    for suffix, expected in (
        ("&sort_by=title&sort_order=asc", items[2].id),
        ("&sort_by=created_at&sort_order=desc", items[2].id),
        ("&sort_by=updated_at&sort_order=asc", items[0].id),
    ):
        result = api.get(f"{root}?view={view}&limit=1{suffix}")
        assert result.status_code == 200, result.text
        assert result.json()["items"][0]["id"] == str(expected)


@pytest.mark.integration
@pytest.mark.parametrize("with_unpublished_changes", (False, True))
def test_post_pin_keeps_wall_status_version_and_draft_and_audits(
    integration_owner_db: Session,
    with_unpublished_changes: bool,
) -> None:
    db = integration_owner_db
    author = _actor(db, "pin-author")
    manager = _actor(db, "pin-manager")
    board = _board(db, author)
    _grant(db, board, manager, "manage")
    db.commit()
    root = f"/api/boards/{board.id}/posts"
    author_api, manager_api = _client(db, author), _client(db, manager)

    created = author_api.post(root, json=_create_payload(1, title="Target post", body="Wall v1"))
    assert created.status_code == 201
    target_id = created.json()["id"]
    published = author_api.post(
        f"{root}/{target_id}/publish",
        json={"board_revision": 2, "post_revision": 1, "publication_key": str(uuid7())},
    )
    assert published.status_code == 200
    board_rev, post_rev = 3, 2
    if with_unpublished_changes:
        patched = author_api.patch(
            f"{root}/{target_id}",
            json={
                "board_revision": board_rev,
                "post_revision": post_rev,
                "title": "Unpublished draft title",
                "body": "Unpublished draft body",
            },
        )
        assert patched.status_code == 200
        board_rev, post_rev = patched.json()["board_revision"], patched.json()["post_revision"]
    newer = author_api.post(root, json=_create_payload(board_rev, title="Newer post"))
    assert newer.status_code == 201
    newer_id = newer.json()["id"]
    newer_pub = author_api.post(
        f"{root}/{newer_id}/publish",
        json={
            "board_revision": newer.json()["board_revision"],
            "post_revision": newer.json()["post_revision"],
            "publication_key": str(uuid7()),
        },
    )
    assert newer_pub.status_code == 200
    board_rev = newer.json()["board_revision"] + 1
    before = db.get(BoardPost, target_id)
    assert before is not None
    expected_status = "draft" if with_unpublished_changes else "published"
    assert before.status == expected_status
    expected_title = "Unpublished draft title" if with_unpublished_changes else "Target post"
    expected_body = "Unpublished draft body" if with_unpublished_changes else "Wall v1"

    pinned = manager_api.post(
        f"{root}/{target_id}/pin",
        json={"board_revision": board_rev, "post_revision": post_rev, "pinned": True},
    )
    assert pinned.status_code == 200, pinned.text
    assert pinned.headers["Cache-Control"] == "private, no-store"
    assert pinned.json() == {
        "id": target_id,
        "post_revision": post_rev + 1,
        "board_revision": board_rev + 1,
    }
    db.expire_all()
    stored = db.get(BoardPost, target_id)
    assert stored is not None
    assert stored.pinned is True
    assert stored.status == expected_status
    assert stored.displayed_publication_number == 1
    assert stored.title == expected_title
    assert stored.body == expected_body
    wall = manager_api.get(f"{root}?view=published&limit=2").json()["items"]
    assert wall[0]["id"] == target_id
    assert wall[0]["title"] == "Target post"
    assert wall[0]["body"] == "Wall v1"
    assert wall[0]["publication_number"] == 1
    assert wall[0]["pinned"] is True
    audit_rows = list(
        db.scalars(
            select(AuditLog)
            .where(
                AuditLog.entity_type == "board_posts",
                AuditLog.entity_id == target_id,
                AuditLog.action == AuditAction.UPDATE,
            )
            .order_by(AuditLog.created_at, AuditLog.id)
        )
    )
    assert any(
        row.before.get("pinned") is False and row.after.get("pinned") is True
        for row in audit_rows
    )

    unpinned = manager_api.post(
        f"{root}/{target_id}/pin",
        json={
            "board_revision": board_rev + 1,
            "post_revision": post_rev + 1,
            "pinned": False,
        },
    )
    assert unpinned.status_code == 200, unpinned.text
    wall_after = manager_api.get(f"{root}?view=published&limit=2").json()["items"]
    assert wall_after[0]["id"] == newer_id


@pytest.mark.integration
def test_post_pin_replace_keep_both_expired_and_refusals(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    author = _actor(db, "pin-replace-author")
    reader = _actor(db, "pin-replace-reader")
    outsider = _actor(db, "pin-replace-outsider")
    manager = _actor(db, "pin-replace-manager")
    board = _board(db, author)
    _grant(db, board, reader, "view")
    _grant(db, board, manager, "manage")
    now = datetime.now(UTC)

    def wall_post(title: str, *, pinned: bool, age_days: int, expires_at: datetime | None = None):
        ts = now - timedelta(days=age_days)
        item = BoardPost(
            org_id=board.org_id,
            board_id=board.id,
            author_id=author.id,
            title=title,
            body="Body",
            status="published",
            pinned=pinned,
            publish_at=ts,
            expires_at=expires_at,
            displayed_publication_number=1,
            created_at=ts,
            updated_at=ts,
        )
        db.add(item)
        db.flush()
        db.add(
            BoardPostRevision(
                org_id=item.org_id,
                post_id=item.id,
                publication_number=1,
                publication_key=uuid7(),
                content_fingerprint="a" * 64,
                author_id=author.id,
                title=title,
                body="Body",
                published_at=ts,
                expires_at=expires_at,
                created_at=ts,
                updated_at=ts,
            )
        )
        return item

    post_a = wall_post("Pinned A", pinned=True, age_days=5)
    post_b = wall_post("Unpinned B", pinned=False, age_days=3)
    post_c = wall_post("Pinned C", pinned=True, age_days=1)
    expired = wall_post(
        "Expired pinned", pinned=True, age_days=6, expires_at=now - timedelta(days=1)
    )
    draft = BoardPost(
        org_id=board.org_id,
        board_id=board.id,
        author_id=author.id,
        title="Pinned draft",
        body="Draft body",
        status="draft",
        pinned=True,
    )
    scheduled = BoardPost(
        org_id=board.org_id,
        board_id=board.id,
        author_id=author.id,
        title="Pinned scheduled",
        body="Scheduled body",
        status="scheduled",
        publish_at=now + timedelta(days=2),
        pinned=True,
    )
    archived = BoardPost(
        org_id=board.org_id,
        board_id=board.id,
        author_id=author.id,
        title="Archived",
        body="Archived body",
        status="archived",
    )
    db.add_all([draft, scheduled, archived])
    db.commit()
    root = f"/api/boards/{board.id}/posts"
    manager_api = _client(db, manager)

    # Non-managers (even the author with write), readers, and outsiders cannot pin.
    for actor, expected_status in ((author, 403), (reader, 403), (outsider, 404)):
        denied = _client(db, actor).post(
            f"{root}/{post_b.id}/pin",
            json={"board_revision": 1, "post_revision": 1, "pinned": True},
        )
        assert denied.status_code == expected_status

    assert (
        manager_api.post(
            f"{root}/{archived.id}/pin",
            json={"board_revision": 1, "post_revision": 1, "pinned": True},
        ).json()["detail"]["code"]
        == "post_archived"
    )
    assert (
        manager_api.post(
            f"{root}/{post_b.id}/pin",
            json={"board_revision": 99, "post_revision": 1, "pinned": True},
        ).json()["detail"]["code"]
        == "stale_board_revision"
    )
    assert (
        manager_api.post(
            f"{root}/{post_b.id}/pin",
            json={"board_revision": 1, "post_revision": 99, "pinned": True},
        ).json()["detail"]["code"]
        == "stale_post_revision"
    )
    assert (
        manager_api.post(
            f"{root}/{post_b.id}/pin",
            json={
                "board_revision": 1,
                "post_revision": 1,
                "pinned": False,
                "replace_pinned": True,
            },
        ).status_code
        == 422
    )
    db.expire_all()
    assert db.get(Board, board.id).revision == 1
    assert db.get(BoardPost, post_b.id).revision == 1

    # Replace unpins every other pinned post on the wall (A, C, expired), not draft/scheduled.
    replaced = manager_api.post(
        f"{root}/{post_b.id}/pin",
        json={
            "board_revision": 1,
            "post_revision": 1,
            "pinned": True,
            "replace_pinned": True,
        },
    )
    assert replaced.status_code == 200, replaced.text
    assert replaced.json() == {"id": str(post_b.id), "post_revision": 2, "board_revision": 2}
    db.expire_all()
    assert db.get(BoardPost, post_b.id).pinned is True
    for other in (post_a, post_c, expired):
        stored = db.get(BoardPost, other.id)
        assert stored is not None
        assert stored.pinned is False
        assert stored.status == "published"
        assert stored.revision == 2
        row = db.scalar(
            select(AuditLog).where(
                AuditLog.entity_type == "board_posts",
                AuditLog.entity_id == other.id,
                AuditLog.action == AuditAction.UPDATE,
            )
        )
        assert row is not None and row.before.get("pinned") is True
        assert row.after.get("pinned") is False
    assert db.get(BoardPost, draft.id).pinned is True
    assert db.get(BoardPost, scheduled.id).pinned is True
    assert manager_api.get(f"{root}?view=published&limit=1").json()["items"][0]["id"] == str(
        post_b.id
    )

    # Keep both: pin A and C again without replacing B; newest pinned (C) leads.
    assert (
        manager_api.post(
            f"{root}/{post_a.id}/pin",
            json={"board_revision": 2, "post_revision": 2, "pinned": True},
        ).status_code
        == 200
    )
    assert (
        manager_api.post(
            f"{root}/{post_c.id}/pin",
            json={"board_revision": 3, "post_revision": 2, "pinned": True},
        ).status_code
        == 200
    )
    db.expire_all()
    assert all(db.get(BoardPost, p.id).pinned for p in (post_a, post_b, post_c))
    assert manager_api.get(f"{root}?view=published&limit=1").json()["items"][0]["id"] == str(
        post_c.id
    )

    # Pinning an already-pinned post with replace_pinned=false makes no change.
    noop = manager_api.post(
        f"{root}/{post_c.id}/pin",
        json={"board_revision": 4, "post_revision": 3, "pinned": True},
    )
    assert noop.status_code == 200
    assert noop.json() == {"id": str(post_c.id), "post_revision": 3, "board_revision": 4}

    # Unpinning an expired post succeeds for a manager.
    assert (
        manager_api.post(
            f"{root}/{expired.id}/pin",
            json={"board_revision": 4, "post_revision": 2, "pinned": True},
        ).status_code
        == 200
    )
    unpin_expired = manager_api.post(
        f"{root}/{expired.id}/pin",
        json={"board_revision": 5, "post_revision": 3, "pinned": False},
    )
    assert unpin_expired.status_code == 200
    assert db.get(BoardPost, expired.id).pinned is False
