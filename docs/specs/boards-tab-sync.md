# Boards: Kanban and Gantt stand alone, with sync

Status: approved build spec for PR 20 (N1). Replaces BR73 and BR80 in `docs/specs/boards-relayout.md`.

## Outcome

Kanban and Gantt hold their own items. A new item enters only the active tab unless "Sync to other" is checked. Any board writer can sync a card to Kanban or Gantt later, remove it from one tab, or archive it everywhere. Gantt works without stages.

Preserved: Board access (`backend/app/systems/boards/access.py`), author-or-manager edits on events, writer edits on cards, locked record cards, revision checks, `AuditSession` mutations, opaque SSE invalidations, existing cards in Kanban and Gantt, and automations adding cards to both tabs. Exclusions: moving rows between tables, syncing repeating events, clock times or reminders on Kanban/Gantt cards, and editing records by drag.

## Data design and migration

`board_cards` gains nullable `stage_id` and `rank`, `event_id` (composite FK to `board_events`, `ON DELETE RESTRICT`), and `in_kanban`, `in_gantt`, `in_calendar` (default `false`). Its checks are:

- `ck_board_cards_kind`: `kind IN ('objective', 'record', 'event')`.
- `ck_board_cards_kind_columns`: each kind's columns match; an `event` card has `event_id`, no title/description/module/record/dates, and `in_calendar IS FALSE`.
- `ck_board_cards_kanban_placement`: `in_kanban IS TRUE` requires stage and rank; `in_kanban IS FALSE` requires both null.
- `ck_board_cards_calendar_date`: `in_calendar IS FALSE` or a start/due date is set.
- `ck_board_cards_active_tab`: an active card is in at least one tab.

Its indexes are `uq_board_cards_stage_rank_active` rebuilt with `in_kanban IS TRUE AND archived_at IS NULL AND is_deleted IS FALSE`, `uq_board_cards_board_event_live` on `(board_id, event_id)` where `event_id IS NOT NULL AND is_deleted IS FALSE`, and `ix_board_cards_event_id`. `board_events` gains `in_calendar` (default `true`), `uq_board_events_board_key` on `(org_id, board_id, id)`, and `ck_board_events_recurring_in_calendar` (`recurrence = 'none' OR in_calendar IS TRUE`).

One revision after `7c1e5a90b2d4` adds the event columns, adds the card columns, backfills existing cards to `in_kanban = true, in_gantt = true` without touching `audit_logs`, makes `stage_id` and `rank` nullable, adds the FK and new indexes, replaces the two card checks, adds the three tab checks, and rebuilds the stage-rank index. RLS policies and grants stay intact. Downgrade refuses with `RuntimeError` once any card is an event card, has a null stage or rank, is out of Gantt, or is in Calendar, or any event is outside Calendar; otherwise it drops the new objects, restores `NOT NULL` stage and rank, and restores the old check definitions and index predicate.

## API (PR 20)

- `GET /api/boards/{board_id}/cards` accepts `tab=kanban|gantt|calendar` and `sort_by=title`. `CardResponse` has nullable `stage_id`/`rank` and `in_kanban`, `in_gantt`, `in_calendar`.
- `POST /api/boards/{board_id}/cards` accepts nullable `stage_id` and tab flags (defaults `in_kanban=true, in_gantt=true, in_calendar=false`). A null `stage_id` in Kanban picks the first active stage; zero active stages returns `409 no_active_stage`. At least one tab is required; a stage/position with `in_kanban=false` or Calendar without a date is refused with `422`.
- `PATCH /api/boards/{board_id}/cards/{card_id}` accepts `in_kanban`, `in_gantt`, `in_calendar`. Turning Kanban on picks the first active stage when none is named. Turning Kanban off clears stage and rank. Removing the last tab returns `409 last_tab`; stage/position without Kanban returns `409 card_not_in_kanban`; Calendar without a date returns `409 calendar_date_required`; adding a tab to a locked record card returns `403 record_locked`.
- `POST /api/boards/{board_id}/cards/{card_id}/restore` restores the tabs held before archive. A stage is required only when `in_kanban` is true; a stage on a non-Kanban card returns `422`.
- `POST /api/boards/{board_id}/stages/{stage_id}/archive` with `cards="archive"` archives Kanban-only cards and clears `in_kanban`, `stage_id` and `rank` on cards also in Gantt or Calendar, keeping them active.
- `GET /api/boards/cards/due` outer-joins `BoardStage` and `BoardEvent` and excludes cards in Calendar and event cards whose event is in Calendar.
- Automations set `in_kanban=true, in_gantt=true, in_calendar=false`.

## Screens and words

- Kanban composer creates Kanban-only by default and has a "Sync to other" row with Gantt (44px rows on phones).
- Gantt has a primary "+ New item" button in the title row and an empty state "No items yet" with "+ New item", even with zero stages. Its dialog accepts Title or Find a record, optional Start and Due dates, and "Sync to other: Kanban".
- The card menu and both card sheets list missing tabs under "Sync"; sheets show "Also in …" in their meta line and hide "Move to stage" when the card is not in Kanban.
- A card in two or more tabs reads "Remove or delete…" and opens one alert dialog: "Remove from <This tab>, or delete everywhere?" with "Remove from <This tab> only" (default), "Delete everywhere", and "Cancel" / "Remove" or "Delete everywhere".
- Stage archive with multi-tab cards says: "Cards only in Kanban are archived. Cards also in Gantt or Calendar stay in those tabs."
- Kanban sync with zero stages is disabled with: "No stages on Kanban yet. Add a stage on Kanban first." and an "Open Kanban" link.

## Acceptance criteria

- **AC20-1:** Migration backfills existing cards to `in_kanban=true, in_gantt=true, in_calendar=false` without moving rows; downgrade succeeds before N1 data exists and aborts safely once N1 data exists.
- **AC20-2:** PostgreSQL rejects an active Kanban card with `stage_id = NULL` (`ck_board_cards_kanban_placement`) and an active card in zero tabs (`ck_board_cards_active_tab`).
- **AC20-3:** On a board with zero stages, a writer creates a Gantt-only item (`in_gantt=true, in_kanban=false, stage_id=NULL`); it appears in Gantt and "My cards · Due" (if due and assigned), and not in Kanban.
- **AC20-4:** Checking "Sync to other: Kanban" (or "Sync to Kanban" later) puts the item in the first active stage; with zero stages, Kanban sync is disabled with the plain-word refusal and "Open Kanban" link.
- **AC20-5:** Deleting a card in both Kanban and Gantt asks "Remove from <tab> only" vs "Delete everywhere". Removing leaves it active in the other tab; deleting everywhere archives it in both.
- **AC20-6:** Archiving a stage with `cards="archive"` archives Kanban-only cards and keeps Kanban+Gantt cards active in Gantt (`stage_id=NULL`).
- **AC20-7:** Automations (`_apply_board_card`) and sample packs keep creating cards in both Kanban and Gantt.
