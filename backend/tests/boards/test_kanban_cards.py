"""Kanban cards: writers add, move, archive and date them; ranks stay strictly ordered."""

from datetime import UTC, date, datetime
from uuid import UUID

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.systems.access.policy.models import AccessLevel
from app.systems.boards.items.card_models import (
    BoardCard,
    BoardCardChecklistItem,
    BoardLabel,
)
from app.systems.boards.items.event_models import BoardEvent
from app.systems.boards.items.reminder_models import BoardEventReminder
from app.systems.platform.scheduling.models import ScheduledWork, WorkKind
from tests.boards.kanban_support import (
    add_event,
    add_event_card,
    add_objective,
    add_stage,
    kanban,
)
from tests.boards.support import foreign_member, grant, guest, member, project_board

pytestmark = pytest.mark.integration


def _world(db: Session):
    writer, reader, outsider, capped = member(db), member(db), member(db), guest(db)
    board = project_board(db)
    grant(db, board, [writer, capped], AccessLevel.WRITE)
    grant(db, board, [reader], AccessLevel.READ)
    todo, doing = add_stage(db, board, "To do", 0), add_stage(db, board, "Doing", 1)
    return board, todo, doing, writer, reader, outsider, capped


def _ranks(db: Session, stage_id: UUID) -> list[tuple[str | None, int]]:
    rows = db.scalars(
        select(BoardCard)
        .where(BoardCard.stage_id == stage_id, BoardCard.archived_at.is_(None))
        .order_by(BoardCard.rank)
    )
    return [(row.title, row.rank) for row in rows]


def test_writers_add_objectives_at_the_end_or_a_position_and_readers_only_read(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, _doing, writer, reader, outsider, capped = _world(db)
    db.commit()
    root = f"/api/boards/{board.id}/cards"
    body = {"kind": "objective", "stage_id": str(todo.id), "title": "Call the harbor"}
    for denied in (reader, capped):
        assert kanban(db, denied).post(root, json=body).status_code == 403
    assert kanban(db, outsider).post(root, json=body).status_code == 404
    api = kanban(db, writer)
    first = api.post(root, json={**body, "description": "Ask about cranes",
                                 "start_on": "2026-11-02", "due_on": "2026-11-06",
                                 "assignee_id": str(reader.id)})
    assert first.status_code == 201, first.text
    created = first.json()
    assert first.headers["Location"] == f"{root}/{created['id']}"
    assert {key: created[key] for key in (
        "kind", "title", "description", "rank", "assignee_id", "start_on", "due_on",
        "label_ids", "checklist", "checklist_items", "record", "revision", "archived_at",
    )} == {
        "kind": "objective", "title": "Call the harbor", "description": "Ask about cranes",
        "rank": 1024, "assignee_id": str(reader.id), "start_on": "2026-11-02",
        "due_on": "2026-11-06", "label_ids": [], "checklist": {"done": 0, "total": 0},
        "checklist_items": [], "record": None, "revision": 1, "archived_at": None,
    }
    assert (created["stage_id"], created["in_kanban"], created["in_gantt"],
            created["in_calendar"]) == (str(todo.id), True, True, False)
    api.post(root, json={**body, "title": "Second"})
    api.post(root, json={**body, "title": "Top", "position": 0})
    assert _ranks(db, todo.id) == [("Top", 512), ("Call the harbor", 1024), ("Second", 2048)]
    read = kanban(db, reader).get(f"{root}/{created['id']}")
    assert read.status_code == 200 and read.json()["description"] == "Ask about cranes"
    assert kanban(db, outsider).get(f"{root}/{created['id']}").status_code == 404


@pytest.mark.parametrize(
    ("change", "code"),
    [
        pytest.param({"stage": "archived"}, "stage_unavailable", id="archived-stage"),
        pytest.param({"stage": "foreign"}, "stage_unavailable", id="stage-of-another-board"),
        pytest.param({"label": "foreign"}, "label_unavailable", id="label-of-another-board"),
        pytest.param({"assignee": "outsider"}, "assignee_unavailable", id="assignee-cannot-read"),
    ],
)
def test_card_references_must_belong_to_the_board(
    integration_owner_db: Session, change: dict[str, str], code: str
) -> None:
    db = integration_owner_db
    board, todo, _doing, writer, _reader, outsider, _capped = _world(db)
    other = project_board(db)
    stage = todo
    if change.get("stage") == "archived":
        stage = add_stage(db, board, "Old", 5, archived_at=datetime.now(UTC))
    elif change.get("stage") == "foreign":
        stage = add_stage(db, other, "Elsewhere")
    body: dict[str, object] = {"kind": "objective", "stage_id": str(stage.id), "title": "x"}
    if change.get("label"):
        label = BoardLabel(org_id=other.org_id, board_id=other.id, name="Theirs",
                           color="chart-1", position=0)
        db.add(label)
        db.flush()
        body["label_ids"] = [str(label.id)]
    if change.get("assignee"):
        body["assignee_id"] = str(outsider.id)
    db.commit()
    refused = kanban(db, writer).post(f"/api/boards/{board.id}/cards", json=body)
    assert refused.status_code == 409, refused.text
    assert refused.json()["detail"]["code"] == code
    assert db.scalar(select(BoardCard.id).where(BoardCard.board_id == board.id)) is None


def test_one_request_moves_a_card_and_a_full_gap_renumbers_the_stage(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, doing, writer, *_ = _world(db)
    first = add_objective(db, board, doing, "First", 1)
    add_objective(db, board, doing, "Second", 2)
    moving = add_objective(db, board, todo, "Moving", 1024)
    db.commit()
    path = f"/api/boards/{board.id}/cards/{moving.id}"
    api = kanban(db, writer)
    moved = api.patch(path, json={"revision": 1, "stage_id": str(doing.id), "position": 1})
    assert moved.status_code == 200, moved.text
    assert (moved.json()["stage_id"], moved.json()["revision"]) == (str(doing.id), 2)
    # No integer fits between ranks 1 and 2, so the stage is renumbered in order.
    assert _ranks(db, doing.id) == [("First", 1024), ("Moving", 2048), ("Second", 3072)]
    assert _ranks(db, todo.id) == []
    assert db.get(BoardCard, first.id).revision == 1
    stale = api.patch(path, json={"revision": 1, "position": 0})
    assert stale.status_code == 409
    assert stale.json()["detail"]["code"] == "stale_card_revision"
    assert stale.json()["detail"]["current_revision"] == 2
    to_top = api.patch(path, json={"revision": 2, "position": 0})
    assert to_top.status_code == 200
    assert _ranks(db, doing.id) == [("Moving", 512), ("First", 1024), ("Second", 3072)]
    start_only = api.patch(path, json={"revision": 3, "start_on": "2026-12-01"})
    assert start_only.status_code == 200
    reversed_dates = api.patch(path, json={"revision": 4, "due_on": "2026-11-01"})
    assert reversed_dates.status_code == 422
    assert reversed_dates.json()["detail"]["code"] == "card_dates_invalid"


def test_card_lists_filter_by_stage_assignee_label_due_window_search_and_archive(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, doing, writer, reader, *_ = _world(db)
    label = BoardLabel(org_id=board.org_id, board_id=board.id, name="Urgent",
                       color="chart-1", position=0)
    db.add(label)
    mine = add_objective(db, board, todo, "Fix the gate", 1024, assignee_id=reader.id,
                         due_on=date(2026, 11, 2))
    add_objective(db, board, todo, "Paint the shed", 2048, due_on=date(2026, 11, 9))
    add_objective(db, board, doing, "Order fuel", 1024, due_on=date(2026, 11, 3))
    add_objective(db, board, doing, "Old task", 2048,
                  archived_at=datetime.now(UTC))
    db.commit()
    api = kanban(db, writer)
    labelled = api.patch(f"/api/boards/{board.id}/cards/{mine.id}",
                         json={"revision": 1, "label_ids": [str(label.id)]})
    assert labelled.status_code == 200, labelled.text
    root = f"/api/boards/{board.id}/cards"

    def titles(**params: object) -> list[str]:
        response = kanban(db, reader).get(root, params=params)
        assert response.status_code == 200, response.text
        return [item["title"] for item in response.json()["items"]]

    assert titles(stage_id=str(todo.id)) == ["Fix the gate", "Paint the shed"]
    assert titles(assignee="me") == ["Fix the gate"]
    assert titles(assignee=str(writer.id)) == []
    assert titles(label=[str(label.id)]) == ["Fix the gate"]
    assert titles(due_from="2026-11-03", due_to="2026-11-09", sort_by="due_on") == [
        "Order fuel", "Paint the shed",
    ]
    assert titles(search="fuel") == ["Order fuel"]
    assert titles(archived="true") == ["Old task"]
    assert titles(sort_by="title") == ["Fix the gate", "Order fuel", "Paint the shed"]
    assert sorted(titles(tab="kanban")) == ["Fix the gate", "Order fuel", "Paint the shed"]
    assert titles(tab="gantt") == []
    page = kanban(db, reader).get(root, params={"stage_id": str(todo.id), "limit": 1}).json()
    assert page["pagination"] == {"limit": 1, "offset": 0, "count": 1, "total": 2,
                                  "total_is_capped": False,
                                  "has_more": True}


def test_archived_cards_restore_to_the_end_of_an_active_stage(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, doing, writer, *_ = _world(db)
    card = add_objective(db, board, todo, "Seasonal", 1024)
    add_objective(db, board, doing, "Already here", 1024)
    db.commit()
    path = f"/api/boards/{board.id}/cards/{card.id}"
    api = kanban(db, writer)
    archived = api.post(f"{path}/archive", json={"revision": 1})
    assert archived.status_code == 200 and archived.json()["archived_at"] is not None
    assert api.patch(path, json={"revision": 2, "title": "Edit"}).json()["detail"]["code"] == (
        "card_archived"
    )
    todo.archived_at = datetime.now(UTC)
    db.commit()
    refused = api.post(f"{path}/restore", json={"revision": 2})
    assert refused.json()["detail"]["code"] == "stage_unavailable"
    restored = api.post(f"{path}/restore", json={"revision": 2, "stage_id": str(doing.id)})
    assert restored.status_code == 200, restored.text
    assert restored.json()["archived_at"] is None and restored.json()["revision"] == 3
    assert _ranks(db, doing.id) == [("Already here", 1024), ("Seasonal", 2048)]
    again = api.post(f"{path}/restore", json={"revision": 3})
    assert again.json()["detail"]["code"] == "card_not_archived"


def test_checklists_belong_to_objectives_and_report_progress(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, _doing, writer, reader, *_ = _world(db)
    card = add_objective(db, board, todo, "Prepare berth", 1024)
    db.commit()
    root = f"/api/boards/{board.id}"
    api = kanban(db, writer)
    added = [api.post(f"{root}/cards/{card.id}/checklist", json={"text": text}).json()
             for text in ("Ropes", "Fenders", "Lights")]
    assert [item["position"] for item in added] == [0, 1, 2]
    assert kanban(db, reader).post(f"{root}/cards/{card.id}/checklist",
                                   json={"text": "No"}).status_code == 403
    ticked = api.patch(f"{root}/checklist/{added[0]['id']}", json={"revision": 1, "done": True})
    assert ticked.json()["done"] is True and ticked.json()["revision"] == 2
    stale = api.patch(f"{root}/checklist/{added[0]['id']}", json={"revision": 1, "text": "x"})
    assert stale.json()["detail"]["code"] == "stale_checklist_revision"
    ordered = api.put(f"{root}/cards/{card.id}/checklist/order",
                      json={"item_ids": [added[2]["id"], added[0]["id"], added[1]["id"]]})
    assert [item["text"] for item in ordered.json()["items"]] == ["Lights", "Ropes", "Fenders"]
    partial = api.put(f"{root}/cards/{card.id}/checklist/order",
                      json={"item_ids": [added[0]["id"]]})
    assert partial.json()["detail"]["code"] == "checklist_order_stale"
    removed = api.request("DELETE", f"{root}/checklist/{added[1]['id']}", json={"revision": 1})
    assert removed.status_code == 204
    listed = kanban(db, reader).get(f"{root}/cards").json()["items"][0]
    assert listed["checklist"] == {"done": 1, "total": 2}
    detail = kanban(db, reader).get(f"{root}/cards/{card.id}").json()
    assert [item["text"] for item in detail["checklist_items"]] == ["Lights", "Ropes"]

    for position in range(48):
        db.add(BoardCardChecklistItem(org_id=board.org_id, board_id=board.id, card_id=card.id,
                                      text=f"Item {position}", position=10 + position))
    db.commit()
    over = api.post(f"{root}/cards/{card.id}/checklist", json={"text": "Fifty-one"})
    assert over.status_code == 409 and over.json()["detail"]["code"] == "checklist_limit"


def test_gantt_batch_dates_report_updated_stale_and_forbidden_per_card(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, _doing, writer, reader, *_ = _world(db)
    fresh = add_objective(db, board, todo, "Fresh", 1024)
    old = add_objective(db, board, todo, "Old", 2048, revision=3)
    gone = add_objective(db, board, todo, "Gone", 3072, archived_at=datetime.now(UTC))
    other_board = project_board(db)
    elsewhere = add_objective(db, other_board, add_stage(db, other_board), "Elsewhere", 1024)
    db.commit()
    path = f"/api/boards/{board.id}/cards/batch-dates"
    items = [
        {"card_id": str(fresh.id), "revision": 1, "start_on": "2026-11-02",
         "due_on": "2026-11-04"},
        {"card_id": str(old.id), "revision": 1, "start_on": None, "due_on": "2026-11-05"},
        {"card_id": str(gone.id), "revision": 1, "start_on": None, "due_on": None},
        {"card_id": str(elsewhere.id), "revision": 1, "start_on": None, "due_on": None},
    ]
    assert kanban(db, reader).post(path, json={"items": items}).status_code == 403
    response = kanban(db, writer).post(path, json={"items": items})
    assert response.status_code == 200, response.text
    assert response.json() == {"results": [
        {"status": "updated", "card_id": str(fresh.id), "revision": 2,
         "start_on": "2026-11-02", "due_on": "2026-11-04"},
        {"status": "stale", "card_id": str(old.id)},
        {"status": "forbidden", "card_id": str(gone.id)},
        {"status": "forbidden", "card_id": str(elsewhere.id)},
    ]}
    db.expire_all()
    assert (db.get(BoardCard, old.id).due_on, db.get(BoardCard, elsewhere.id).revision) == (
        None, 1,
    )


def test_a_gantt_only_item_syncs_to_the_first_active_stage_and_needs_a_tab(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    writer = member(db)
    board = project_board(db)
    grant(db, board, [writer], AccessLevel.WRITE)
    first = add_stage(db, board, "To do", 0)
    add_stage(db, board, "Doing", 1)
    db.commit()
    api = kanban(db, writer)
    root = f"/api/boards/{board.id}/cards"
    created = api.post(root, json={
        "kind": "objective", "title": "Ship the order",
        "in_kanban": False, "in_gantt": True,
    })
    assert created.status_code == 201, created.text
    card = created.json()
    assert (card["stage_id"], card["rank"], card["in_kanban"], card["in_gantt"],
            card["in_calendar"]) == (None, None, False, True, False)
    path = f"{root}/{card['id']}"
    assert [row["id"] for row in api.get(root, params={"tab": "gantt"}).json()["items"]] == [
        card["id"]
    ]
    assert api.get(root, params={"tab": "kanban"}).json()["items"] == []
    synced = api.patch(path, json={"revision": 1, "in_kanban": True})
    assert synced.status_code == 200, synced.text
    assert (synced.json()["stage_id"], synced.json()["rank"], synced.json()["in_kanban"],
            synced.json()["in_gantt"], synced.json()["revision"]) == (
        str(first.id), 1024, True, True, 2,
    )
    left = api.patch(path, json={"revision": 2, "in_kanban": False})
    assert left.status_code == 200, left.text
    assert (left.json()["stage_id"], left.json()["rank"], left.json()["in_kanban"],
            left.json()["in_gantt"]) == (None, None, False, True)
    last = api.patch(path, json={"revision": 3, "in_gantt": False})
    assert last.status_code == 409
    assert last.json()["detail"]["code"] == "last_tab"


def test_a_board_with_no_stages_creates_a_gantt_item_and_refuses_kanban_sync(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    writer = member(db)
    board = project_board(db)
    grant(db, board, [writer], AccessLevel.WRITE)
    db.commit()
    api = kanban(db, writer)
    root = f"/api/boards/{board.id}/cards"
    created = api.post(root, json={
        "kind": "objective", "title": "Plan the quarter",
        "in_kanban": False, "in_gantt": True,
    })
    assert created.status_code == 201, created.text
    path = f"{root}/{created.json()['id']}"
    refused = api.patch(path, json={"revision": 1, "in_kanban": True})
    assert refused.status_code == 409
    assert refused.json()["detail"]["code"] == "no_active_stage"
    add_stage(db, board, "To do", 0)
    db.commit()
    synced = api.patch(path, json={"revision": 1, "in_kanban": True})
    assert synced.status_code == 200, synced.text
    assert synced.json()["stage_id"] is not None and synced.json()["rank"] == 1024


def test_a_non_kanban_card_restores_without_a_stage_and_refuses_one(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    writer = member(db)
    board = project_board(db)
    grant(db, board, [writer], AccessLevel.WRITE)
    todo = add_stage(db, board, "To do", 0)
    db.commit()
    api = kanban(db, writer)
    root = f"/api/boards/{board.id}/cards"
    created = api.post(root, json={
        "kind": "objective", "title": "Plan the quarter",
        "in_kanban": False, "in_gantt": True,
    }).json()
    path = f"{root}/{created['id']}"
    archived = api.post(f"{path}/archive", json={"revision": 1})
    assert archived.status_code == 200 and archived.json()["archived_at"] is not None
    restored = api.post(f"{path}/restore", json={"revision": 2})
    assert restored.status_code == 200, restored.text
    assert (restored.json()["archived_at"], restored.json()["stage_id"],
            restored.json()["in_gantt"], restored.json()["revision"]) == (None, None, True, 3)
    again = api.post(f"{path}/archive", json={"revision": 3})
    assert again.status_code == 200
    refused = api.post(f"{path}/restore", json={"revision": 4, "stage_id": str(todo.id)})
    assert refused.status_code == 422


def test_patch_changes_tabs_dates_stage_and_labels_in_one_save(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, doing, writer, reader, *_ = _world(db)
    label = BoardLabel(org_id=board.org_id, board_id=board.id, name="Urgent",
                       color="chart-1", position=0)
    dated = add_objective(db, board, todo, "Dated", 1024, in_calendar=True,
                          due_on=date(2026, 11, 10))
    other = add_objective(db, board, doing, "Move off Kanban", 1024, in_gantt=True)
    assigned = add_objective(db, board, todo, "Reassign", 2048)
    db.add(label)
    db.commit()
    root = f"/api/boards/{board.id}/cards"
    api = kanban(db, writer)

    cleared = api.patch(f"{root}/{dated.id}", json={
        "revision": 1, "in_calendar": False, "due_on": None,
        "label_ids": [str(label.id)],
    })
    assert cleared.status_code == 200, cleared.text
    body = cleared.json()
    assert (body["in_calendar"], body["due_on"], body["label_ids"], body["revision"]) == (
        False, None, [str(label.id)], 2,
    )

    left = api.patch(f"{root}/{other.id}", json={
        "revision": 1, "in_kanban": False, "stage_id": None,
        "label_ids": [str(label.id)],
    })
    assert left.status_code == 200, left.text
    left_body = left.json()
    assert (left_body["in_kanban"], left_body["stage_id"], left_body["rank"],
            left_body["in_gantt"], left_body["label_ids"], left_body["revision"]) == (
        False, None, None, True, [str(label.id)], 2,
    )

    reassigned = api.patch(f"{root}/{assigned.id}", json={
        "revision": 1, "assignee_id": str(reader.id), "in_calendar": True,
        "due_on": "2026-11-20", "label_ids": [str(label.id)],
    })
    assert reassigned.status_code == 200, reassigned.text
    assert (reassigned.json()["assignee_id"], reassigned.json()["in_calendar"],
            reassigned.json()["label_ids"]) == (str(reader.id), True, [str(label.id)])


def test_calendar_sync_needs_a_date_and_leaving_the_last_date_is_refused(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, _doing, writer, *_ = _world(db)
    card = add_objective(db, board, todo, "Dated", 1024)
    db.commit()
    path = f"/api/boards/{board.id}/cards/{card.id}"
    api = kanban(db, writer)
    refused = api.patch(path, json={"revision": 1, "in_calendar": True})
    assert refused.status_code == 409
    assert refused.json()["detail"] == {
        "code": "calendar_date_required",
        "message": "Add a start or due date before syncing to Calendar.",
    }
    dated = api.patch(path, json={"revision": 1, "due_on": "2026-11-10"})
    assert dated.status_code == 200 and dated.json()["revision"] == 2
    synced = api.patch(path, json={"revision": 2, "in_calendar": True})
    assert synced.status_code == 200 and synced.json()["in_calendar"] is True
    cleared = api.patch(path, json={"revision": 3, "due_on": None})
    assert cleared.status_code == 409
    assert cleared.json()["detail"] == {
        "code": "calendar_date_required",
        "message": "Remove this item from Calendar before clearing its dates.",
    }
    removed = api.patch(path, json={"revision": 3, "in_calendar": False, "due_on": None})
    assert removed.status_code == 200, removed.text
    assert (removed.json()["in_calendar"], removed.json()["due_on"]) == (False, None)


def test_calendar_cards_window_filter_exclude_and_calendar_only_lifecycle(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, _doing, writer, reader, *_ = _world(db)
    add_objective(
        db, board, todo, "Start only in window", 1024,
        start_on=date(2026, 11, 5), in_calendar=True,
    )
    add_objective(
        db, board, todo, "Due only in window", 2048,
        due_on=date(2026, 11, 20), in_calendar=True,
    )
    add_objective(
        db, board, todo, "Spanning across window", 3072,
        start_on=date(2026, 10, 20), due_on=date(2026, 12, 5), in_calendar=True,
    )
    add_objective(
        db, board, todo, "Outside window", 4096,
        start_on=date(2026, 10, 1), due_on=date(2026, 10, 31), in_calendar=True,
    )
    add_objective(
        db, board, todo, "Due only not in calendar", 5120,
        due_on=date(2026, 11, 15), in_calendar=False,
    )
    db.commit()
    root = f"/api/boards/{board.id}/cards"
    api = kanban(db, writer)
    created = api.post(root, json={
        "kind": "objective", "title": "Created for calendar",
        "stage_id": str(todo.id), "due_on": "2026-11-12",
        "in_kanban": True, "in_gantt": False, "in_calendar": True,
    })
    assert created.status_code == 201, created.text
    card_id = created.json()["id"]
    left = api.patch(f"{root}/{card_id}", json={"revision": 1, "in_kanban": False})
    assert left.status_code == 200, left.text
    assert (left.json()["in_kanban"], left.json()["in_gantt"], left.json()["in_calendar"],
            left.json()["stage_id"], left.json()["rank"]) == (False, False, True, None, None)

    cal = kanban(db, reader).get(root, params={
        "tab": "calendar", "window_start": "2026-11-01", "window_end": "2026-11-30",
    })
    assert cal.status_code == 200, cal.text
    assert sorted(row["title"] for row in cal.json()["items"]) == [
        "Created for calendar", "Due only in window",
        "Spanning across window", "Start only in window",
    ]
    due = kanban(db, reader).get(root, params={
        "due_from": "2026-11-01", "due_to": "2026-11-30", "exclude_in_calendar": "true",
    })
    assert due.status_code == 200, due.text
    assert [row["title"] for row in due.json()["items"]] == ["Due only not in calendar"]


def test_batch_dates_refuses_clearing_both_dates_on_a_calendar_card_only(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, _doing, writer, *_ = _world(db)
    on_calendar = add_objective(
        db, board, todo, "On calendar", 1024,
        start_on=date(2026, 11, 2), due_on=date(2026, 11, 4), in_calendar=True,
    )
    movable = add_objective(db, board, todo, "Movable", 2048)
    db.commit()
    path = f"/api/boards/{board.id}/cards/batch-dates"
    response = kanban(db, writer).post(path, json={"items": [
        {"card_id": str(on_calendar.id), "revision": 1, "start_on": None, "due_on": None},
        {"card_id": str(movable.id), "revision": 1,
         "start_on": "2026-11-05", "due_on": "2026-11-06"},
    ]})
    assert response.status_code == 200, response.text
    assert response.json() == {"results": [
        {"status": "forbidden", "card_id": str(on_calendar.id)},
        {"status": "updated", "card_id": str(movable.id), "revision": 2,
         "start_on": "2026-11-05", "due_on": "2026-11-06"},
    ]}
    db.expire_all()
    kept = db.get(BoardCard, on_calendar.id)
    assert kept is not None
    assert (kept.start_on, kept.due_on, kept.revision) == (
        date(2026, 11, 2), date(2026, 11, 4), 1,
    )


def test_locked_record_card_refuses_adding_calendar_tab(
    integration_owner_db: Session,
) -> None:
    from tests.boards.kanban_support import add_record_card, record_source

    db = integration_owner_db
    board, todo, _doing, writer, *_ = _world(db)
    source = record_source(db)  # writer cannot read this module.
    locked = add_record_card(
        db, board, todo, source.record, 1024, due_on=date(2026, 11, 10),
    )
    db.commit()
    refused = kanban(db, writer).patch(
        f"/api/boards/{board.id}/cards/{locked.id}",
        json={"revision": 1, "in_calendar": True},
    )
    assert refused.status_code == 403
    assert refused.json()["detail"]["code"] == "record_locked"


def _event_world(db: Session, *, in_kanban: bool = True, in_gantt: bool = True):
    author, writer, manager, reader = member(db), member(db), member(db), member(db)
    board = project_board(db)
    grant(db, board, [author, writer], AccessLevel.WRITE)
    grant(db, board, [manager], AccessLevel.MANAGE)
    grant(db, board, [reader], AccessLevel.READ)
    todo, doing = add_stage(db, board, "To do", 0), add_stage(db, board, "Doing", 1)
    event = add_event(db, board, author, "Review")
    event.details = "Private event notes"
    card = add_event_card(
        db, board, event, todo, 1024, in_kanban=in_kanban, in_gantt=in_gantt
    )
    return board, todo, doing, event, card, author, writer, manager, reader


@pytest.mark.integration
def test_event_card_patch_permissions_for_author_manager_writer_reader_and_other_org(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, doing, event, card, author, writer, manager, reader = _event_world(db)
    label = BoardLabel(
        org_id=board.org_id, board_id=board.id, name="Urgent", color="chart-1", position=0
    )
    db.add(label)
    db.commit()
    root = f"/api/boards/{board.id}/cards/{card.id}"
    writer_api, author_api = kanban(db, writer), kanban(db, author)
    manager_api, reader_api = kanban(db, manager), kanban(db, reader)
    initial_board_revision = board.revision

    shown = reader_api.get(root)
    assert shown.status_code == 200, shown.text
    body = shown.json()
    assert body["kind"] == "event"
    assert (body["title"], body["description"]) == ("Review", "Private event notes")
    assert (body["start_on"], body["due_on"]) == ("2026-09-14", "2026-09-14")
    assert (body["in_kanban"], body["in_gantt"], body["in_calendar"]) == (True, True, True)
    assert body["event"] == {
        "event_id": str(event.id), "author_id": str(author.id), "all_day": True,
        "start_at": None, "end_at": None, "timezone_name": "UTC", "location": "",
        "revision": 1, "board_revision": board.revision,
    }

    moved = writer_api.patch(
        root, json={"revision": 1, "stage_id": str(doing.id), "position": 0}
    )
    assert moved.status_code == 200, moved.text
    db.expire_all()
    stored = db.get(BoardCard, card.id)
    assert stored is not None and (stored.stage_id, stored.revision) == (doing.id, 2)
    assert db.get(BoardEvent, event.id).revision == 1
    assert db.get(type(board), board.id).revision == board.revision

    assigned = writer_api.patch(
        root,
        json={
            "revision": 2, "assignee_id": str(reader.id), "label_ids": [str(label.id)],
        },
    )
    assert assigned.status_code == 200, assigned.text
    checklist = writer_api.post(f"{root}/checklist", json={"text": "Pack"})
    assert checklist.status_code == 201, checklist.text
    assert writer_api.get(root).json()["checklist"] == {"done": 0, "total": 1}

    for change in (
        {"title": "Not mine"},
        {"description": "Not mine"},
        {"start_on": "2026-09-15"},
        {"due_on": "2026-09-15"},
        {"in_calendar": False},
    ):
        refused = writer_api.patch(root, json={"revision": 3, **change})
        assert refused.status_code == 403, (change, refused.text)
        assert refused.json()["detail"]["code"] == "event_edit_forbidden"
    assert reader_api.patch(root, json={"revision": 3, "title": "No"}).status_code == 403
    assert reader_api.patch(
        root, json={"revision": 3, "stage_id": str(todo.id), "position": 0}
    ).status_code == 403
    foreign = foreign_member(db)
    assert kanban(db, foreign).patch(root, json={"revision": 3, "title": "No"}).status_code == 404
    assert kanban(db, foreign).get(root).status_code == 404

    edited = author_api.patch(
        root,
        json={
            "revision": 3, "title": "Renamed", "description": "New notes",
            "start_on": "2026-09-20", "due_on": "2026-09-21",
        },
    )
    assert edited.status_code == 200, edited.text
    data = edited.json()
    assert (data["title"], data["description"]) == ("Renamed", "New notes")
    assert (data["start_on"], data["due_on"]) == ("2026-09-20", "2026-09-21")
    assert data["event"]["revision"] == 2
    db.expire_all()
    stored_event = db.get(BoardEvent, event.id)
    stored_card = db.get(BoardCard, card.id)
    assert stored_event is not None and stored_card is not None
    assert (stored_event.title, stored_event.details) == ("Renamed", "New notes")
    assert (stored_event.start_date, stored_event.end_date) == (
        date(2026, 9, 20), date(2026, 9, 21),
    )
    assert stored_event.revision == 2 and stored_card.revision == 4
    assert db.get(type(board), board.id).revision == initial_board_revision + 1

    managed = manager_api.patch(root, json={"revision": 4, "title": "Managed"})
    assert managed.status_code == 200, managed.text
    assert manager_api.patch(
        root, json={"revision": 5, "title": "x" * 101}
    ).status_code == 422
    assert manager_api.patch(
        root, json={"revision": 5, "description": "x" * 4001}
    ).status_code == 422


@pytest.mark.integration
def test_event_card_timed_date_edits_preserve_the_event_zone_time(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    author = member(db)
    board = project_board(db)
    grant(db, board, [author], AccessLevel.WRITE)
    stage = add_stage(db, board)
    event = add_event(
        db, board, author, "Overnight",
        all_day=False, start_at=datetime(2026, 9, 14, 14, tzinfo=UTC),
        end_at=datetime(2026, 9, 14, 18, tzinfo=UTC),
        timezone_name="Asia/Manila",
    )
    card = add_event_card(db, board, event, stage, 1024, in_kanban=True)
    db.commit()
    root = f"/api/boards/{board.id}/cards/{card.id}"
    api = kanban(db, author)
    shown = api.get(root).json()
    assert (shown["start_on"], shown["due_on"]) == ("2026-09-14", "2026-09-15")

    moved = api.patch(root, json={"revision": 1, "start_on": "2026-09-21", "due_on": "2026-09-22"})
    assert moved.status_code == 200, moved.text
    db.expire_all()
    stored = db.get(BoardEvent, event.id)
    assert stored is not None
    assert stored.start_at == datetime(2026, 9, 21, 14, tzinfo=UTC)
    assert stored.end_at == datetime(2026, 9, 21, 18, tzinfo=UTC)
    assert (moved.json()["start_on"], moved.json()["due_on"]) == ("2026-09-21", "2026-09-22")

    invalid = api.patch(
        root, json={"revision": 2, "start_on": "2026-09-23", "due_on": "2026-09-22"}
    )
    assert invalid.status_code == 422
    assert invalid.json()["detail"]["code"] == "event_invalid"


@pytest.mark.integration
def test_event_card_tabs_leave_and_archive_the_card_but_keep_calendar(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, _doing, event, card, author, writer, _manager, _reader = _event_world(db)
    db.commit()
    root = f"/api/boards/{board.id}/cards/{card.id}"
    writer_api, author_api = kanban(db, writer), kanban(db, author)
    db.refresh(board)
    db.refresh(event)

    left = writer_api.patch(
        root, json={"revision": 1, "in_kanban": False, "in_gantt": False}
    )
    assert left.status_code == 200, left.text
    body = left.json()
    assert body["archived_at"] is not None
    assert (body["in_kanban"], body["in_gantt"], body["in_calendar"]) == (False, False, True)
    db.expire_all()
    event_row = db.get(BoardEvent, event.id)
    assert event_row is not None and not event_row.archived and event_row.in_calendar is True

    refused = writer_api.patch(root, json={"revision": 2, "title": "No"})
    assert refused.status_code == 409
    assert refused.json()["detail"]["code"] == "card_archived"

    resynced = author_api.patch(
        f"/api/boards/{board.id}/events/{event.id}",
        json={"board_revision": board.revision, "event_revision": event.revision,
              "in_kanban": True},
    )
    assert resynced.status_code == 200, resynced.text
    assert resynced.json()["card_id"] == str(card.id)
    db.expire_all()
    stored = db.get(BoardCard, card.id)
    assert stored is not None and stored.archived_at is None
    assert (stored.in_kanban, stored.in_gantt, stored.stage_id) == (True, False, todo.id)

    assert writer_api.patch(
        root, json={"revision": 3, "in_gantt": True}
    ).status_code == 200
    db.refresh(event)
    db.refresh(board)
    removed = author_api.patch(
        root,
        json={"revision": 4, "in_calendar": False},
    )
    assert removed.status_code == 200, removed.text
    db.expire_all()
    event_row = db.get(BoardEvent, event.id)
    assert event_row is not None and event_row.in_calendar is False
    assert writer_api.patch(root, json={"revision": 5, "in_kanban": False}).status_code == 200
    last = writer_api.patch(root, json={"revision": 6, "in_gantt": False})
    assert last.status_code == 409
    assert last.json()["detail"]["code"] == "last_tab"


@pytest.mark.integration
def test_event_card_refuses_wrong_dates_and_a_stage_outside_kanban(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, doing, event, card, author, writer, _manager, _reader = _event_world(db)
    db.commit()
    root = f"/api/boards/{board.id}/cards/{card.id}"
    api = kanban(db, author)

    reversed_dates = api.patch(
        root, json={"revision": 1, "start_on": "2026-09-20", "due_on": "2026-09-10"}
    )
    assert reversed_dates.status_code == 422
    assert api.patch(root, json={"revision": 1, "due_on": None}).status_code == 422
    assert api.patch(root, json={"revision": 1, "title": "x" * 101}).status_code == 422
    db.expire_all()
    stored_event, stored_card = db.get(BoardEvent, event.id), db.get(BoardCard, card.id)
    assert stored_event is not None and stored_card is not None
    assert (stored_event.revision, stored_card.revision) == (1, 1)

    edited = api.patch(root, json={"revision": 1, "description": "Bring the plan"})
    assert edited.status_code == 200, edited.text
    assert edited.json()["description"] == "Bring the plan"
    db.expire_all()
    stored_event = db.get(BoardEvent, event.id)
    assert stored_event is not None
    assert (stored_event.details, stored_event.revision) == ("Bring the plan", 2)

    left = api.patch(root, json={"revision": 2, "in_kanban": False, "in_gantt": True})
    assert left.status_code == 200, left.text
    outside = api.patch(root, json={"revision": 3, "stage_id": str(doing.id)})
    assert outside.status_code == 409
    assert outside.json()["detail"]["code"] == "card_not_in_kanban"
    back = kanban(db, writer).patch(
        root, json={"revision": 3, "in_kanban": True, "stage_id": str(doing.id)}
    )
    assert back.status_code == 200, back.text
    assert back.json()["stage_id"] == str(doing.id) != str(todo.id)

    archived = api.post(f"{root}/archive", json={"revision": 4})
    assert archived.status_code == 200, archived.text
    again = api.post(f"{root}/archive", json={"revision": 5})
    assert again.status_code == 409
    assert again.json()["detail"]["code"] == "card_archived"


@pytest.mark.integration
def test_an_event_card_outside_kanban_restores_without_a_stage(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, _doing, event, card, author, _writer, _manager, _reader = _event_world(db)
    db.commit()
    root = f"/api/boards/{board.id}/cards/{card.id}"
    event_root = f"/api/boards/{board.id}/events/{event.id}"
    api = kanban(db, author)
    assert api.patch(
        root, json={"revision": 1, "in_kanban": False, "in_gantt": True}
    ).status_code == 200
    assert api.post(f"{root}/archive", json={"revision": 2}).status_code == 200
    with_stage = api.post(
        f"{root}/restore", json={"revision": 3, "stage_id": str(todo.id)}
    )
    assert with_stage.status_code == 422
    assert with_stage.json()["detail"]["code"] == "stage_without_kanban"
    db.refresh(board)
    db.refresh(event)
    versions = {"board_revision": board.revision, "event_revision": event.revision}
    event_with_stage = api.post(
        f"{event_root}/restore", json={**versions, "stage_id": str(todo.id)}
    )
    assert event_with_stage.status_code == 422
    assert event_with_stage.json()["detail"]["code"] == "stage_without_kanban"
    restored = api.post(f"{event_root}/restore", json=versions)
    assert restored.status_code == 200, restored.text
    db.expire_all()
    stored = db.get(BoardCard, card.id)
    assert stored is not None
    assert (stored.in_kanban, stored.in_gantt, stored.stage_id, stored.archived_at) == (
        False, True, None, None,
    )

    # Out of both card tabs, the card has nothing to restore; the event stays in Calendar.
    out = api.patch(root, json={"revision": stored.revision, "in_gantt": False})
    assert out.status_code == 200, out.text
    unsynced = api.post(f"{root}/restore", json={"revision": out.json()["revision"]})
    assert unsynced.status_code == 409
    assert unsynced.json()["detail"]["code"] == "card_not_synced"


@pytest.mark.integration
def test_event_card_archive_and_restore_permissions_for_author_manager_writer_reader_and_other_org(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    board, todo, doing, event, card, author, writer, manager, reader = _event_world(db)
    reminder = BoardEventReminder(
        org_id=board.org_id, board_id=board.id, event_id=event.id, timing="start"
    )
    db.add(reminder)
    db.flush()
    work = ScheduledWork(
        org_id=board.org_id, kind=WorkKind.EVENT_REMINDER, reminder_id=reminder.id,
        occurrence_start_at=datetime(2026, 9, 14, tzinfo=UTC),
        scheduled_for=datetime(2026, 9, 14, tzinfo=UTC),
        next_attempt_at=datetime(2026, 9, 14, tzinfo=UTC),
    )
    db.add(work)
    db.commit()
    root = f"/api/boards/{board.id}/cards/{card.id}"
    writer_api, author_api = kanban(db, writer), kanban(db, author)
    metadata = {"revision": 1}
    foreign = foreign_member(db)
    assert writer_api.post(f"{root}/archive", json=metadata).status_code == 403
    assert writer_api.post(f"{root}/archive", json=metadata).json()["detail"]["code"] == (
        "event_edit_forbidden"
    )
    assert kanban(db, reader).post(f"{root}/archive", json=metadata).status_code == 403
    assert kanban(db, foreign).post(f"{root}/archive", json=metadata).status_code == 404

    archived = author_api.post(f"{root}/archive", json=metadata)
    assert archived.status_code == 200, archived.text
    assert archived.json()["archived_at"] is not None
    db.expire_all()
    event_row = db.get(BoardEvent, event.id)
    stored = db.get(BoardCard, card.id)
    assert event_row is not None and stored is not None
    assert event_row.archived is True
    assert (event_row.revision, stored.revision) == (2, 2)
    assert stored.archived_at is not None
    assert db.scalar(select(ScheduledWork.id).where(ScheduledWork.id == work.id)) is None
    assert db.scalar(select(BoardEventReminder.id).where(BoardEventReminder.id == reminder.id))

    db.refresh(board)
    db.refresh(event_row)
    todo.archived_at = datetime.now(UTC)
    db.commit()
    denied_restore = writer_api.post(f"{root}/restore", json={"revision": 2})
    assert denied_restore.status_code == 403
    assert denied_restore.json()["detail"]["code"] == "event_edit_forbidden"
    assert kanban(db, reader).post(f"{root}/restore", json={"revision": 2}).status_code == 403
    assert kanban(db, foreign).post(f"{root}/restore", json={"revision": 2}).status_code == 404
    unavailable = author_api.post(f"{root}/restore", json={"revision": 2})
    assert unavailable.status_code == 409
    assert unavailable.json()["detail"]["code"] == "stage_unavailable"
    restored = author_api.post(
        f"{root}/restore", json={"revision": 2, "stage_id": str(doing.id)}
    )
    assert restored.status_code == 200, restored.text
    db.expire_all()
    event_row = db.get(BoardEvent, event.id)
    stored = db.get(BoardCard, card.id)
    assert event_row is not None and stored is not None
    assert event_row.archived is False and stored.archived_at is None
    assert (stored.stage_id, stored.in_kanban, stored.in_gantt) == (doing.id, True, True)
    assert (event_row.revision, stored.revision) == (3, 3)

    # An event that stays only in Calendar archives its card with no card tabs;
    # that card is not restored on its own.
    author_api.patch(
        f"/api/boards/{board.id}/events/{event.id}",
        json={"board_revision": board.revision, "event_revision": event_row.revision,
              "in_kanban": False, "in_gantt": False},
    )
    db.expire_all()
    event_row = db.get(BoardEvent, event.id)
    stored = db.get(BoardCard, card.id)
    assert event_row is not None and stored is not None
    assert stored.archived_at is not None and not stored.in_kanban and not stored.in_gantt
    not_synced = author_api.post(
        f"{root}/restore", json={"revision": stored.revision}
    )
    assert not_synced.status_code == 409
    assert not_synced.json()["detail"]["code"] == "card_not_synced"


@pytest.mark.integration
def test_event_card_batch_dates_permissions_for_author_manager_writer_reader_and_other_org(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    author, writer, manager, reader = member(db), member(db), member(db), member(db)
    board = project_board(db)
    grant(db, board, [author, writer], AccessLevel.WRITE)
    grant(db, board, [manager], AccessLevel.MANAGE)
    grant(db, board, [reader], AccessLevel.READ)
    stage = add_stage(db, board)
    event = add_event(
        db, board, author, "Overnight",
        all_day=False, start_at=datetime(2026, 9, 14, 14, tzinfo=UTC),
        end_at=datetime(2026, 9, 14, 18, tzinfo=UTC),
        timezone_name="Asia/Manila",
    )
    card = add_event_card(db, board, event, stage, 1024, in_kanban=True, in_gantt=True)
    reminder = BoardEventReminder(
        org_id=board.org_id, board_id=board.id, event_id=event.id, timing="1d"
    )
    db.add(reminder)
    db.flush()
    work = ScheduledWork(
        org_id=board.org_id, kind=WorkKind.EVENT_REMINDER, reminder_id=reminder.id,
        occurrence_start_at=datetime(2026, 9, 14, 14, tzinfo=UTC),
        scheduled_for=datetime(2026, 9, 13, 14, tzinfo=UTC),
        next_attempt_at=datetime(2026, 9, 13, 14, tzinfo=UTC),
    )
    db.add(work)
    db.commit()
    path = f"/api/boards/{board.id}/cards/batch-dates"
    initial_board_revision = board.revision
    foreign = foreign_member(db)

    def batch(api, card_id, revision, start_on, due_on):
        return api.post(
            path,
            json={"items": [{"card_id": str(card_id), "revision": revision,
                             "start_on": start_on, "due_on": due_on}]},
        )

    assert batch(kanban(db, reader), card.id, 1, "2026-09-21", "2026-09-22").status_code == 403
    assert batch(kanban(db, foreign), card.id, 1, "2026-09-21", "2026-09-22").status_code == 404
    denied = batch(kanban(db, writer), card.id, 1, "2026-09-21", "2026-09-22")
    assert denied.status_code == 200
    assert denied.json()["results"] == [{"status": "forbidden", "card_id": str(card.id)}]
    cleared = batch(kanban(db, author), card.id, 1, None, None)
    assert cleared.json()["results"][0]["status"] == "forbidden"
    shrunk = batch(kanban(db, author), card.id, 1, "2026-09-14", "2026-09-14")
    assert shrunk.json()["results"][0]["status"] == "forbidden"
    stale = batch(kanban(db, manager), card.id, 99, "2026-09-21", "2026-09-22")
    assert stale.json()["results"][0] == {"status": "stale", "card_id": str(card.id)}

    updated = batch(kanban(db, author), card.id, 1, "2026-09-21", "2026-09-22")
    assert updated.status_code == 200, updated.text
    assert updated.json()["results"] == [{
        "status": "updated", "card_id": str(card.id), "revision": 2,
        "start_on": "2026-09-21", "due_on": "2026-09-22",
    }]
    db.expire_all()
    stored_event = db.get(BoardEvent, event.id)
    stored_card = db.get(BoardCard, card.id)
    assert stored_event is not None and stored_card is not None
    assert stored_event.start_at == datetime(2026, 9, 21, 14, tzinfo=UTC)
    assert stored_event.end_at == datetime(2026, 9, 21, 18, tzinfo=UTC)
    assert (stored_event.revision, stored_card.revision) == (2, 2)
    assert db.get(type(board), board.id).revision == initial_board_revision + 1
    assert db.scalar(select(ScheduledWork.id).where(ScheduledWork.id == work.id)) is None
    assert db.scalar(select(BoardEventReminder.id).where(BoardEventReminder.id == reminder.id))

    managed = batch(kanban(db, manager), card.id, 2, "2026-09-21", "2026-09-22")
    assert managed.json()["results"][0]["status"] == "updated"


@pytest.mark.integration
def test_event_card_lists_search_sort_due_and_calendar_filters(
    integration_owner_db: Session,
) -> None:
    db = integration_owner_db
    author = member(db)
    board = project_board(db)
    grant(db, board, [author], AccessLevel.WRITE)
    stage = add_stage(db, board)
    visible = add_event(db, board, author, "Visible event", start_date=date(2026, 9, 20))
    hidden = add_event(
        db, board, author, "Off calendar event", start_date=date(2026, 9, 21),
        in_calendar=False,
    )
    add_event_card(db, board, visible, stage, 1024, in_kanban=True, in_gantt=True)
    off = add_event_card(
        db, board, hidden, stage, 2048, in_kanban=True, in_gantt=True,
        assignee_id=author.id,
    )
    add_objective(db, board, stage, "Objective", 3072,
                  assignee_id=author.id, due_on=date(2026, 9, 22))
    db.commit()
    api = kanban(db, author)
    root = f"/api/boards/{board.id}/cards"

    assert [row["title"] for row in api.get(root, params={"search": "off calendar"}).json()[
        "items"
    ]] == ["Off calendar event"]
    title_sorted = api.get(root, params={"sort_by": "title"}).json()["items"]
    assert [row["title"] for row in title_sorted] == [
        "Objective", "Off calendar event", "Visible event",
    ]
    excluded = api.get(
        root, params={"exclude_in_calendar": "true", "due_from": "2026-09-21",
                      "due_to": "2026-09-21"}
    ).json()["items"]
    assert sorted(row["id"] for row in excluded) == sorted([str(off.id)])
    due = api.get(
        root, params={"due_from": "2026-09-21", "due_to": "2026-09-21",
                      "sort_by": "due_on"}
    ).json()["items"]
    assert [row["title"] for row in due] == ["Off calendar event"]
    window = api.get(
        root, params={"window_start": "2026-09-21", "window_end": "2026-09-21",
                      "exclude_in_calendar": "true"}
    ).json()["items"]
    assert [row["title"] for row in window] == ["Off calendar event"]
    tab_calendar = api.get(root, params={"tab": "calendar"}).json()["items"]
    assert tab_calendar == []
