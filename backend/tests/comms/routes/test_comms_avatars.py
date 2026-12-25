"""Photo addresses on OpenComms member and message-author answers."""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import UUID

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.systems.access.users.models import Membership, User
from app.systems.comms.conversations.models import CommsConversation, CommsMember
from app.systems.comms.messages.models import CommsConversationCounter, CommsMessage
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.platform.files.models import File
from tests.comms.conftest import NOW
from tests.comms.routes.structure_support import ROOT, _ok, _read, _tag
from tests.conftest import create_member

pytestmark = pytest.mark.integration


def _photo_url(user_id: UUID) -> str:
    return f"/api/users/{user_id}/avatar"


@pytest.fixture
def avatar_photo(structure_routes) -> Iterator[Callable[[UUID], str]]:
    """Give an owned account a ready avatar file, cleaned up after its test."""
    created: list[tuple[UUID, UUID]] = []

    def give(user_id: UUID) -> str:
        content = b"\x89PNG\r\n\x1a\navatar"
        with Session(structure_routes.world.owner) as db:
            file = File(
                org_id=None,
                purpose="user_avatar",
                creator_id=user_id,
                filename="avatar.png",
                media_type="image/png",
                expected_size=len(content),
                actual_size=len(content),
                digest=sha256(content).hexdigest(),
                object_key=f"user/{user_id}/{uuid7().hex}",
                state="ready",
            )
            db.add(file)
            db.flush()
            user = db.get(User, user_id)
            assert user is not None
            user.avatar_file_id = file.id
            db.commit()
            created.append((user_id, file.id))
        return _photo_url(user_id)

    try:
        yield give
    finally:
        with Session(structure_routes.world.owner) as db:
            for user_id, file_id in created:
                user = db.get(User, user_id)
                if user is not None and user.avatar_file_id == file_id:
                    user.avatar_file_id = None
                row = db.get(File, file_id)
                if row is not None:
                    db.delete(row)
            db.commit()


def _new_member(case, org, name: str, *, role: str = "member", **values) -> UUID:
    organization = None
    with case.world.session(org) as db:
        organization = db.get(WorkspaceProfile, org.id)
        assert organization is not None
        user, _ = create_member(
            db,
            organization,
            role,
            display_name=name,
            supabase_user_id=uuid7(),
            **values,
        )
        identity = user.id
        db.commit()
    case.world.additional_users.append(identity)
    return identity


def _message(
    db: Session,
    *,
    org_id: UUID,
    conversation_id: UUID,
    author_id: UUID,
    seq: int,
    body: str,
) -> CommsMessage:
    message = CommsMessage(
        org_id=org_id,
        conversation_id=conversation_id,
        author_id=author_id,
        client_key=uuid7(),
        seq=seq,
        body=body,
        send_fingerprint="a" * 64,
        created_at=NOW,
    )
    db.add(message)
    return message


def test_member_and_message_author_answers_carry_only_openable_photo_addresses(
    structure_routes, avatar_photo
):
    case, org = structure_routes, structure_routes.world.first
    author_photo = avatar_photo(org.author)
    peer_photo = avatar_photo(org.peer)
    no_photo = _new_member(case, org, "No Photo")
    with case.world.session(org) as db:
        counter = db.scalars(
            select(CommsConversationCounter).where(
                CommsConversationCounter.org_id == org.id,
                CommsConversationCounter.conversation_id == org.conversation,
            )
        ).one()
        _message(
            db,
            org_id=org.id,
            conversation_id=org.conversation,
            author_id=org.author,
            seq=1,
            body="needlephoto by author",
        )
        _message(
            db,
            org_id=org.id,
            conversation_id=org.conversation,
            author_id=no_photo,
            seq=2,
            body="needlephoto by nobody",
        )
        counter.last_seq = 2
        db.commit()

    viewer = case.client(org.peer, org.id)
    members = _ok(
        viewer.get(
            f"{ROOT}/conversations/{org.conversation}/members",
            params={"limit": 100, "sort_by": "display_name"},
        )
    )["items"]
    photos = {row["user_id"]: row["avatar_url"] for row in members}
    assert photos[str(org.author)] == author_photo
    assert photos[str(org.peer)] == peer_photo
    assert photos[str(no_photo)] is None

    admin = case.client(org.author, org.id)
    current = _read(admin, f"{ROOT}/conversations/{org.conversation}")
    promoted = _ok(
        admin.put(
            f"{ROOT}/conversations/{org.conversation}/members/{org.peer}",
            headers={"If-Match": _tag(current)},
            json={"role": "manager"},
        )
    )
    assert promoted["avatar_url"] == peer_photo

    hits = _ok(
        viewer.get(
            f"{ROOT}/search",
            params={"q": "needlephoto", "sort_by": "created_at", "sort_order": "asc"},
        )
    )["items"]
    by_author = {hit["author_id"]: hit for hit in hits}
    assert by_author[str(org.author)]["avatar_url"] == author_photo
    assert by_author[str(no_photo)]["avatar_url"] is None


def test_photo_addresses_withhold_a_person_the_viewer_may_not_open(
    structure_routes, avatar_photo
):
    case, org = structure_routes, structure_routes.world.first
    photo = avatar_photo(org.author)
    with case.world.session(org) as db:
        counter = db.scalars(
            select(CommsConversationCounter).where(
                CommsConversationCounter.org_id == org.id,
                CommsConversationCounter.conversation_id == org.conversation,
            )
        ).one()
        _message(
            db,
            org_id=org.id,
            conversation_id=org.conversation,
            author_id=org.author,
            seq=1,
            body="withheldphoto message",
        )
        counter.last_seq = 1
        membership = db.scalars(
            select(Membership).where(
                Membership.org_id == org.id,
                Membership.user_id == org.author,
            )
        ).one()
        membership.status = "disabled"
        db.commit()

    viewer = case.client(org.peer, org.id)
    hits = _ok(viewer.get(f"{ROOT}/search", params={"q": "withheldphoto"}))["items"]
    assert len(hits) == 1
    assert hits[0]["author_name"]
    assert hits[0]["avatar_url"] is None
    assert photo == _photo_url(org.author)


def test_guest_photo_addresses_follow_guest_person_visibility(structure_routes, avatar_photo):
    case, org = structure_routes, structure_routes.world.first
    author_photo = avatar_photo(org.author)
    peer_photo = avatar_photo(org.peer)
    guest = _new_member(
        case,
        org,
        "Guest Viewer",
        role="guest",
        sponsor_user_id=org.author,
        expires_at=datetime.now(UTC) + timedelta(days=1),
    )
    group = CommsConversation(
        org_id=org.id,
        kind="group",
        scope="members",
        name="Private photo group",
        created_by=org.author,
    )
    with case.world.session(org) as db:
        # No organization channel is visible to the guest; only the hand-picked group is.
        for room in db.scalars(
            select(CommsConversation).where(
                CommsConversation.org_id == org.id,
                CommsConversation.kind == "channel",
            )
        ):
            room.scope, room.department_id = "department", org.department
        db.add(group)
        db.flush()
        for person in (guest, org.peer, org.author):
            db.add(
                CommsMember(
                    org_id=org.id,
                    conversation_id=group.id,
                    user_id=person,
                    role="member",
                    joined_at=NOW,
                )
            )
        db.flush()
        _message(
            db,
            org_id=org.id,
            conversation_id=group.id,
            author_id=org.author,
            seq=1,
            body="guestphoto author",
        )
        _message(
            db,
            org_id=org.id,
            conversation_id=group.id,
            author_id=org.peer,
            seq=2,
            body="guestphoto peer",
        )
        db.flush()
        author_row = db.scalars(
            select(CommsMember).where(
                CommsMember.org_id == org.id,
                CommsMember.conversation_id == group.id,
                CommsMember.user_id == org.author,
            )
        ).one()
        author_row.is_deleted, author_row.deleted_at = True, NOW
        db.commit()

    viewer = case.client(guest, org.id)
    hits = _ok(
        viewer.get(
            f"{ROOT}/search",
            params={"q": "guestphoto", "sort_by": "created_at", "sort_order": "asc"},
        )
    )["items"]
    by_author = {hit["author_id"]: hit for hit in hits}
    # The author left the only conversation the guest reads: no photo address.
    assert by_author[str(org.author)]["author_name"]
    assert by_author[str(org.author)]["avatar_url"] is None
    # A current conversation member stays visible to the guest.
    assert by_author[str(org.peer)]["avatar_url"] == peer_photo
    assert author_photo == _photo_url(org.author)


def test_search_page_reads_do_not_grow_with_author_count(structure_routes, avatar_photo):
    case, org = structure_routes, structure_routes.world.first
    photo = avatar_photo(org.author)
    with case.world.session(org) as db:
        counter = db.scalars(
            select(CommsConversationCounter).where(
                CommsConversationCounter.org_id == org.id,
                CommsConversationCounter.conversation_id == org.conversation,
            )
        ).one()
        for seq in range(1, 51):
            _message(
                db,
                org_id=org.id,
                conversation_id=org.conversation,
                author_id=org.author,
                seq=seq,
                body=f"authorpage message {seq}",
            )
        counter.last_seq = 50
        db.commit()

    viewer = case.client(org.peer, org.id)
    statements: list[str] = []

    def capture(_connection, _cursor, statement, _parameters, _context, _many):
        if statement.lstrip().upper().startswith(("SELECT", "WITH")):
            statements.append(statement)

    params = {
        "q": "authorpage",
        "limit": 50,
        "sort_by": "created_at",
        "sort_order": "asc",
    }
    event.listen(case.world.runtime, "before_cursor_execute", capture)
    try:
        statements.clear()
        single = _ok(viewer.get(f"{ROOT}/search", params=params))
        single_reads = len(statements)
        assert single["pagination"]["count"] == 50
        assert {hit["avatar_url"] for hit in single["items"]} == {photo}

        others = [_new_member(case, org, f"Author {index}") for index in range(49)]
        for person in others:
            avatar_photo(person)
        with case.world.session(org) as db:
            messages = list(
                db.scalars(
                    select(CommsMessage)
                    .where(
                        CommsMessage.org_id == org.id,
                        CommsMessage.conversation_id == org.conversation,
                        CommsMessage.seq <= 50,
                    )
                    .order_by(CommsMessage.seq)
                )
            )
            for index, message in enumerate(messages):
                message.author_id = org.author if index == 0 else others[index - 1]
            db.commit()

        statements.clear()
        many = _ok(viewer.get(f"{ROOT}/search", params=params))
        many_reads = len(statements)
    finally:
        event.remove(case.world.runtime, "before_cursor_execute", capture)
    assert many["pagination"]["count"] == 50
    assert len({hit["author_id"] for hit in many["items"]}) == 50
    assert {hit["avatar_url"] for hit in many["items"]} == {
        _photo_url(hit_author)
        for hit_author in (org.author, *others)
    }
    assert single_reads > 0
    assert many_reads == single_reads
