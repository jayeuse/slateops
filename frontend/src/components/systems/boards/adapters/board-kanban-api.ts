import { z } from "zod";
import {
  ApiContractError,
  ApiError,
  apiFetch,
  apiRequest,
  keepRequestId,
  apiContractError,
} from "@/lib/api";
import {
  cardDatesResultsWire,
  cardDetailWire,
  cardPageWire,
  cardWire,
  labelListWire,
  labelWire,
  stageItemsWire,
  stageListWire,
  stageWire,
  uuid,
  type CardSort,
  type ChartColor,
  type KanbanCard,
  type KanbanLabel,
  type KanbanStage,
} from "./board-kanban-schemas";
import { recordSchema } from "../../openview/adapters/views-schemas";
import type { CardDatesResult } from "../domain/gantt";

/**
 * The board Kanban's reads and commands (BE7). Managers change stages and
 * labels; writers add, move, label and archive cards; readers read. Every
 * change carries the revision it was made on, and a stale one is refused.
 */

const PAGE = 100;
/** A runaway guard: 50 pages is 5,000 active cards on one board. */
const MAX_PAGES = 50;

/** Plain sentences for the refusals the Kanban can meet (the Few Words Rule). */
const MESSAGES: Record<string, string> = {
  stale_card_revision: "Someone changed this card first.",
  stale_stage_revision: "Someone changed this stage first.",
  stale_label_revision: "Someone changed this label first.",
  card_conflict: "The board changed. Reload it and try again.",
  stage_unavailable: "That stage was archived. Reload the board.",
  no_active_stage: "No stages on Kanban yet. Add a stage on Kanban first.",
  last_tab: "This item stays in at least one tab. Archive it instead.",
  card_not_in_kanban: "This item is not on Kanban.",
  calendar_date_required: "Add a start or due date before syncing to Calendar.",
  stage_without_kanban: "Only a card in Kanban takes a stage.",
  record_card_exists: "This record already has a card on this board.",
  record_locked: "You can only move or archive this card.",
  card_archived: "This card is archived.",
  board_archived: "Archived boards are read-only.",
  stage_limit: "A board has at most 20 stages.",
  label_limit: "A board has at most 20 labels.",
  label_exists: "A label with this name already exists.",
  label_unavailable: "A label is no longer on this board.",
  assignee_unavailable: "That person cannot read this board.",
  card_dates_invalid: "The start must not be after the due date.",
  event_invalid: "The due date must not be before the event starts.",
  stale_checklist_revision: "Someone changed this checklist first.",
  checklist_order_stale: "Someone changed this checklist first.",
  checklist_conflict: "Someone changed this checklist first.",
  checklist_limit: "A card has at most 50 checklist items.",
  checklist_objectives_only: "Only objectives have a checklist.",
  card_objectives_only: "Only objectives have files and linked records.",
  event_edit_forbidden:
    "Only the event author or a board manager can edit event details and dates.",
  event_unavailable: "This event is no longer available.",
  card_not_synced: "This event is not in Kanban or Gantt.",
  recurring_event_sync_unsupported:
    "Repeating events stay in Calendar. Turn off Repeat to sync to Kanban or Gantt.",
};

const CALENDAR_CLEAR_REFUSAL =
  "Remove this item from Calendar before clearing its dates.";
const RECURRING_EVENT_REFUSALS = new Set([
  "Repeating events stay in Calendar. Turn off Repeat to sync to Kanban or Gantt.",
  "Remove this event from Kanban and Gantt before making it repeat.",
]);

/** What a failed Kanban request tells the person; never the server's words. */
export function kanbanErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const parsed = z
      .object({ code: z.string(), message: z.string().optional() })
      .passthrough()
      .safeParse(error.details).data;
    const code = typeof error.code === "string" ? error.code : parsed?.code;
    if (
      code === "calendar_date_required" &&
      parsed?.message === CALENDAR_CLEAR_REFUSAL
    )
      return CALENDAR_CLEAR_REFUSAL;
    if (
      code === "recurring_event_sync_unsupported" &&
      parsed?.message !== undefined &&
      RECURRING_EVENT_REFUSALS.has(parsed.message)
    )
      return parsed.message;
    if (code && Object.hasOwn(MESSAGES, code)) return MESSAGES[code];
    if (error.status === 403 || error.status === 404)
      return "You no longer have access to change this board.";
  }
  return "The change was not saved. Try again.";
}

/** A stale revision: the client reads the board again before anything else. */
export function isStaleKanbanWrite(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    kanbanErrorMessage(error).startsWith("Someone changed")
  );
}

function boardPath(boardId: string, rest = ""): string {
  return `/boards/${uuid.parse(boardId)}${rest}`;
}

/** Every active stage in board order, with its active card count. */
export async function listKanbanStages(
  boardId: string,
): Promise<KanbanStage[]> {
  const page = await apiFetch(
    boardPath(boardId, "/stages?limit=100&offset=0"),
    stageListWire,
    { cache: "no-store" },
  );
  if (page.items.some((stage) => stage.boardId !== boardId))
    throw apiContractError(page);
  return [...page.items].sort((left, right) => left.position - right.position);
}

/** The board's labels in board order. */
export async function listKanbanLabels(
  boardId: string,
): Promise<KanbanLabel[]> {
  const page = await apiFetch(
    boardPath(boardId, "/labels?limit=100&offset=0"),
    labelListWire,
    { cache: "no-store" },
  );
  if (page.items.some((label) => label.boardId !== boardId))
    throw apiContractError(page);
  return [...page.items].sort((left, right) => left.position - right.position);
}

const cardsPage = cardPageWire(cardWire);

export type BoardCardsFilter = {
  dueFrom?: string;
  dueTo?: string;
  tab?: "kanban" | "gantt" | "calendar";
  excludeInCalendar?: boolean;
  windowStart?: string;
  windowEnd?: string;
};

/**
 * The board's active cards, read page by page to the end. The Kanban needs
 * the whole order of every stage: a drop names its place in it.
 */
export async function listBoardCards(
  rawBoardId: string,
  filter: BoardCardsFilter | null = null,
): Promise<KanbanCard[]> {
  const boardId = uuid.parse(rawBoardId);
  const cards: KanbanCard[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = new URLSearchParams({
      ...(filter?.dueFrom ? { due_from: filter.dueFrom } : {}),
      ...(filter?.dueTo ? { due_to: filter.dueTo } : {}),
      ...(filter?.tab ? { tab: filter.tab } : {}),
      ...(filter?.excludeInCalendar ? { exclude_in_calendar: "true" } : {}),
      ...(filter?.windowStart ? { window_start: filter.windowStart } : {}),
      ...(filter?.windowEnd ? { window_end: filter.windowEnd } : {}),
      limit: String(PAGE),
      offset: String(cards.length),
    });
    const result = await apiFetch(
      boardPath(boardId, `/cards?${query.toString()}`),
      cardsPage,
      { cache: "no-store" },
    );
    if (result.pagination.offset !== cards.length)
      throw apiContractError(result);
    for (const card of result.items) {
      if (card.boardId !== boardId) throw apiContractError(result);
      cards.push(card);
    }
    if (!result.pagination.has_more) return cards;
  }
  throw new ApiContractError();
}

function checkCard(boardId: string, card: KanbanCard): KanbanCard {
  if (card.boardId !== boardId) throw apiContractError(card);
  return card;
}

export async function createKanbanStage(
  boardId: string,
  input: { name: string; color: ChartColor | null },
): Promise<KanbanStage> {
  return apiFetch(boardPath(boardId, "/stages"), stageWire, {
    method: "POST",
    cache: "no-store",
    body: JSON.stringify({ name: input.name, color: input.color }),
  });
}

export type StageChanges = Partial<{
  name: string;
  color: ChartColor | null;
  wipLimit: number | null;
  cardSort: CardSort;
}>;

export async function updateKanbanStage(
  boardId: string,
  stage: { id: string; revision: number },
  changes: StageChanges,
): Promise<KanbanStage> {
  const body: Record<string, unknown> = { revision: stage.revision };
  if (changes.name !== undefined) body.name = changes.name;
  if (changes.color !== undefined) body.color = changes.color;
  if (changes.wipLimit !== undefined) body.wip_limit = changes.wipLimit;
  if (changes.cardSort !== undefined) body.card_sort = changes.cardSort;
  return apiFetch(
    boardPath(boardId, `/stages/${uuid.parse(stage.id)}`),
    stageWire,
    {
      method: "PATCH",
      cache: "no-store",
      body: JSON.stringify(body),
    },
  );
}

export async function orderKanbanStages(
  boardId: string,
  stageIds: readonly string[],
): Promise<KanbanStage[]> {
  const { items } = await apiFetch(
    boardPath(boardId, "/stages/order"),
    stageItemsWire,
    {
      method: "PUT",
      cache: "no-store",
      body: JSON.stringify({ stage_ids: stageIds.map((id) => uuid.parse(id)) }),
    },
  );
  return [...items].sort((left, right) => left.position - right.position);
}

/** Archive a stage; its cards move to another stage or are archived with it. */
export async function archiveKanbanStage(
  boardId: string,
  input: {
    stageId: string;
    revision: number;
    cards: "move" | "archive";
    targetStageId: string | null;
  },
): Promise<KanbanStage> {
  return apiFetch(
    boardPath(boardId, `/stages/${uuid.parse(input.stageId)}/archive`),
    stageWire,
    {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify({
        revision: input.revision,
        cards: input.cards,
        ...(input.cards === "move"
          ? { target_stage_id: uuid.parse(input.targetStageId) }
          : {}),
      }),
    },
  );
}

export type CardTabs = {
  inKanban: boolean;
  inGantt: boolean;
  inCalendar: boolean;
};

function tabsBody(input: {
  stageId: string | null;
  inKanban: boolean;
  inGantt: boolean;
  inCalendar: boolean;
}): Record<string, unknown> {
  return {
    ...(input.stageId === null ? {} : { stage_id: uuid.parse(input.stageId) }),
    in_kanban: input.inKanban,
    in_gantt: input.inGantt,
    in_calendar: input.inCalendar,
  };
}

export async function createObjectiveCard(
  boardId: string,
  input: {
    stageId: string | null;
    title: string;
    inKanban: boolean;
    inGantt: boolean;
    inCalendar: boolean;
    startOn?: string | null;
    dueOn?: string | null;
  },
): Promise<KanbanCard> {
  const card = await apiFetch(boardPath(boardId, "/cards"), cardDetailWire, {
    method: "POST",
    cache: "no-store",
    body: JSON.stringify({
      kind: "objective",
      title: input.title,
      ...tabsBody(input),
      ...(input.startOn ? { start_on: input.startOn } : {}),
      ...(input.dueOn ? { due_on: input.dueOn } : {}),
    }),
  });
  return checkCard(boardId, card);
}

/** A record card; its start and due belong to the card (BR63, BR79). */
export async function createRecordCard(
  boardId: string,
  input: {
    stageId: string | null;
    recordId: string;
    startOn: string | null;
    dueOn: string | null;
    inKanban: boolean;
    inGantt: boolean;
    inCalendar: boolean;
  },
): Promise<KanbanCard> {
  const card = await apiFetch(boardPath(boardId, "/cards"), cardDetailWire, {
    method: "POST",
    cache: "no-store",
    body: JSON.stringify({
      kind: "record",
      record_id: uuid.parse(input.recordId),
      ...tabsBody(input),
      ...(input.startOn ? { start_on: input.startOn } : {}),
      ...(input.dueOn ? { due_on: input.dueOn } : {}),
    }),
  });
  return checkCard(boardId, card);
}

/** Add or remove a card's tabs; the server clears or picks its stage. */
export async function setKanbanCardTabs(
  boardId: string,
  card: { id: string; revision: number },
  changes: Partial<CardTabs>,
): Promise<KanbanCard> {
  const body: Record<string, unknown> = { revision: card.revision };
  if (changes.inKanban !== undefined) body.in_kanban = changes.inKanban;
  if (changes.inGantt !== undefined) body.in_gantt = changes.inGantt;
  if (changes.inCalendar !== undefined) body.in_calendar = changes.inCalendar;
  const saved = await apiFetch(
    boardPath(boardId, `/cards/${uuid.parse(card.id)}`),
    cardDetailWire,
    { method: "PATCH", cache: "no-store", body: JSON.stringify(body) },
  );
  return checkCard(boardId, saved);
}

/**
 * The Gantt's Save changes (BR65, BR75): every staged card's dates with the
 * revision its change began on, in one request. Each card gets its own
 * result; one result per card sent is the contract.
 */
export async function saveCardDates(
  boardId: string,
  payload: {
    items: {
      card_id: string;
      revision: number;
      start_on: string | null;
      due_on: string | null;
    }[];
  },
): Promise<CardDatesResult[]> {
  const answer = await apiFetch(
    boardPath(boardId, "/cards/batch-dates"),
    cardDatesResultsWire,
    {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify({
        items: payload.items.map((item) => ({
          ...item,
          card_id: uuid.parse(item.card_id),
        })),
      }),
    },
  );
  const sent = payload.items.map((item) => item.card_id).sort();
  const answered = answer.results.map((result) => result.cardId).sort();
  if (sent.join() !== answered.join()) throw apiContractError(answer);
  return answer.results;
}

/**
 * One move (BR65): the stage, the place among its other cards, and the
 * revision. A null place appends the card.
 */
export async function moveKanbanCard(
  boardId: string,
  move: {
    cardId: string;
    revision: number;
    stageId: string;
    position: number | null;
  },
): Promise<KanbanCard> {
  const card = await apiFetch(
    boardPath(boardId, `/cards/${uuid.parse(move.cardId)}`),
    cardDetailWire,
    {
      method: "PATCH",
      cache: "no-store",
      body: JSON.stringify({
        revision: move.revision,
        stage_id: uuid.parse(move.stageId),
        ...(move.position === null ? {} : { position: move.position }),
      }),
    },
  );
  return checkCard(boardId, card);
}

/** A writer applies the board's labels to a card (BR70). */
export async function setKanbanCardLabels(
  boardId: string,
  card: { id: string; revision: number },
  labelIds: readonly string[],
): Promise<KanbanCard> {
  const saved = await apiFetch(
    boardPath(boardId, `/cards/${uuid.parse(card.id)}`),
    cardDetailWire,
    {
      method: "PATCH",
      cache: "no-store",
      body: JSON.stringify({
        revision: card.revision,
        label_ids: labelIds.map((id) => uuid.parse(id)),
      }),
    },
  );
  return checkCard(boardId, saved);
}

export async function archiveKanbanCard(
  boardId: string,
  card: { id: string; revision: number },
): Promise<KanbanCard> {
  const saved = await apiFetch(
    boardPath(boardId, `/cards/${uuid.parse(card.id)}/archive`),
    cardDetailWire,
    {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify({ revision: card.revision }),
    },
  );
  return checkCard(boardId, saved);
}

/** Restore an archived card into its stage (the Undo of Archive card). */
export async function restoreKanbanCard(
  boardId: string,
  card: { id: string; revision: number; stageId?: string | null },
): Promise<KanbanCard> {
  const saved = await apiFetch(
    boardPath(boardId, `/cards/${uuid.parse(card.id)}/restore`),
    cardDetailWire,
    {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify({
        revision: card.revision,
        ...(card.stageId ? { stage_id: uuid.parse(card.stageId) } : {}),
      }),
    },
  );
  return checkCard(boardId, saved);
}

export async function createKanbanLabel(
  boardId: string,
  input: { name: string; color: ChartColor },
): Promise<KanbanLabel> {
  return apiFetch(boardPath(boardId, "/labels"), labelWire, {
    method: "POST",
    cache: "no-store",
    body: JSON.stringify(input),
  });
}

export async function updateKanbanLabel(
  boardId: string,
  label: { id: string; revision: number },
  changes: Partial<{ name: string; color: ChartColor }>,
): Promise<KanbanLabel> {
  return apiFetch(
    boardPath(boardId, `/labels/${uuid.parse(label.id)}`),
    labelWire,
    {
      method: "PATCH",
      cache: "no-store",
      body: JSON.stringify({ revision: label.revision, ...changes }),
    },
  );
}

export async function deleteKanbanLabel(
  boardId: string,
  label: { id: string; revision: number },
): Promise<void> {
  const response = await apiRequest(
    boardPath(boardId, `/labels/${uuid.parse(label.id)}`),
    {
      method: "DELETE",
      cache: "no-store",
      body: JSON.stringify({ revision: label.revision }),
    },
  );
  if (response.status === 204) return;
  if (response.ok) throw apiContractError(response);
  const body: unknown = await response.json().catch(() => null);
  const detail =
    body && typeof body === "object" && "detail" in body ? body.detail : null;
  const code = z.object({ code: z.string() }).passthrough().safeParse(detail)
    .data?.code;
  throw keepRequestId(
    new ApiError(
      response.status,
      "Request could not be completed",
      detail,
      code as ApiError["code"],
    ),
    response,
  );
}

/**
 * A found record's values, for a new record card's dates (BR63). A plain
 * read: a refusal here must not set OpenView's access latch for the account.
 */
export async function readKanbanRecordValues(
  recordId: string,
): Promise<Record<string, unknown>> {
  const record = await apiFetch(
    `/records/${uuid.parse(recordId)}`,
    recordSchema,
    { cache: "no-store" },
  );
  if (record.id !== recordId) throw apiContractError(record);
  return record.data;
}
