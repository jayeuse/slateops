import { z } from "zod";
import {
  ApiContractError,
  ApiError,
  apiFetch,
  keepRequestId,
  apiContractError,
} from "@/lib/api";
import { collectAllPages } from "@/lib/list-pagination";
import { occurrenceBoardWire } from "./board-events-schemas";
import { listBoardCards, listKanbanStages } from "./board-kanban-api";
import {
  cardPageWire,
  cardShape,
  toCard,
  type KanbanCard,
} from "./board-kanban-schemas";

type OccurrenceBoard = z.output<typeof occurrenceBoardWire>;

/**
 * "Cards · Due" on a board calendar (BR58): the board's cards whose due date
 * falls in the visible window, and the stage names its summary popover
 * shows. A record card the viewer cannot read arrives locked, with no name.
 * The Kanban (P4) owns the rest of the card contract.
 */

const date = z.iso.date();
const PAGE = 100;
/** A runaway guard: 50 pages is 5,000 due cards in one window. */
const MAX_PAGES = 50;

export type DueCard = {
  id: string;
  kind: "objective" | "record" | "event";
  title: string | null;
  dueOn: string;
  startOn: string | null;
  stageId: string | null;
  inKanban: boolean;
  inGantt: boolean;
  inCalendar: boolean;
  assigneeId: string | null;
  record:
    | { locked: true }
    | {
        locked: false;
        recordId: string;
        moduleId: string;
        moduleName: string;
        title: string;
      }
    | null;
};

function safe(error: unknown): unknown {
  return error instanceof ApiError
    ? keepRequestId(
        new ApiError(error.status, "Request could not be completed"),
        error,
      )
    : error;
}

/** A due card's record, as the calendars name it. */
function dueRecord(record: KanbanCard["record"]): DueCard["record"] {
  if (record === null || record.locked) return record;
  return {
    locked: false,
    recordId: record.recordId,
    moduleId: record.moduleId,
    moduleName: record.moduleName,
    title: record.title,
  };
}

function dueCard(card: KanbanCard): DueCard {
  if (card.dueOn === null) throw new ApiContractError();
  return {
    id: card.id,
    kind: card.kind,
    title: card.title,
    dueOn: card.dueOn,
    startOn: card.startOn,
    stageId: card.stageId,
    inKanban: card.inKanban,
    inGantt: card.inGantt,
    inCalendar: card.inCalendar,
    assigneeId: card.assigneeId,
    record: dueRecord(card.record),
  };
}

/** Every card due in the window (excluding cards synced to Calendar), read page by page. */
export async function listDueBoardCards(
  boardId: string,
  window: { from: string; to: string },
): Promise<DueCard[]> {
  const filter = {
    dueFrom: date.parse(window.from),
    dueTo: date.parse(window.to),
    excludeInCalendar: true,
  };
  try {
    return (await listBoardCards(boardId, filter)).map(dueCard);
  } catch (error) {
    throw safe(error);
  }
}

/** Every card synced to Calendar overlapping the window, read page by page. */
export async function listCalendarBoardCards(
  boardId: string,
  window: { from: string; to: string },
): Promise<KanbanCard[]> {
  const filter = {
    tab: "calendar" as const,
    windowStart: date.parse(window.from),
    windowEnd: date.parse(window.to),
  };
  try {
    return await listBoardCards(boardId, filter);
  } catch (error) {
    throw safe(error);
  }
}

/** The board's stage names, for a due card's summary. */
export async function listBoardStageNames(
  boardId: string,
): Promise<{ id: string; name: string }[]> {
  try {
    return (await listKanbanStages(boardId)).map(({ id, name }) => ({
      id,
      name,
    }));
  } catch (error) {
    throw safe(error);
  }
}

export type MyDueCard = DueCard & { board: OccurrenceBoard };
export type MyCalendarCard = KanbanCard & { board: OccurrenceBoard };

const myCardPageWire = cardPageWire(
  z
    .object({ ...cardShape, board: occurrenceBoardWire })
    .strict()
    .transform(({ board, ...card }) => ({ ...toCard(card), board })),
);

/** Every page of one merged card list over the boards the person reads. */
function readMyCards(
  list: "calendar" | "due",
  filter: Record<string, string>,
): Promise<MyCalendarCard[]> {
  return collectAllPages(
    async (offset) => {
      const query = new URLSearchParams({
        ...filter,
        limit: String(PAGE),
        offset: String(offset),
      });
      let result: z.output<typeof myCardPageWire>;
      try {
        result = await apiFetch(
          `/boards/cards/${list}?${query.toString()}`,
          myCardPageWire,
          { cache: "no-store" },
        );
      } catch (error) {
        throw safe(error);
      }
      if (
        result.pagination.offset !== offset ||
        result.items.some((card) => card.boardId !== card.board.id)
      )
        throw apiContractError(result);
      return result;
    },
    { maxPages: MAX_PAGES, onOverflow: () => new ApiContractError() },
  );
}

/**
 * Synced Calendar cards overlapping the window on every board the person reads,
 * read page by page to the end.
 */
export async function listMyCalendarCards(window: {
  from: string;
  to: string;
  search?: string;
}): Promise<MyCalendarCard[]> {
  const from = date.parse(window.from);
  const to = date.parse(window.to);
  const search = window.search?.trim() || "";
  return readMyCards("calendar", { from, to, ...(search ? { search } : {}) });
}

/**
 * "My cards · Due" (BR58): the person's cards due in the window on every
 * board they read, in one merged list read page by page to the end.
 */
export async function listMyDueCards(window: {
  from: string;
  to: string;
}): Promise<MyDueCard[]> {
  const from = date.parse(window.from);
  const to = date.parse(window.to);
  const cards = await readMyCards("due", { from, to });
  return cards.map((card) => ({ ...dueCard(card), board: card.board }));
}
