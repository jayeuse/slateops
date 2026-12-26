import type { Route } from "@playwright/test";
import { wirePagination } from "../../helpers/pagination";

/**
 * The parts that the board calendar (`board-calendar-api.ts`) and My calendar
 * (`my-calendar-api.ts`) share: an event, a card, the server's rules for a
 * card change, and the board lists that neither journey changes.
 */

export const calendarStamp = "2026-10-01T00:00:00Z";

export function wireBoardEvent(shape: {
  id: string;
  boardId: string;
  boardRevision?: number;
  title: string;
  author: string;
  start: string;
  end: string;
  allDay?: boolean;
  location?: string;
  recurrence?: "none" | "weekly";
  repeatUntil?: string | null;
}) {
  const allDay = shape.allDay ?? false;
  return {
    id: shape.id,
    board_id: shape.boardId,
    author_id: shape.author,
    title: shape.title,
    details: "",
    location: shape.location ?? "",
    links: [],
    all_day: allDay,
    start_date: allDay ? shape.start : null,
    end_date: allDay ? shape.end : null,
    start_at: allDay ? null : shape.start,
    end_at: allDay ? null : shape.end,
    timezone_name: "UTC",
    recurrence: shape.recurrence ?? "none",
    repeat_until: shape.repeatUntil ?? null,
    in_calendar: true,
    in_kanban: false,
    in_gantt: false,
    card_id: null,
    reminders: [],
    archived: false,
    revision: 1,
    board_revision: shape.boardRevision ?? 1,
    created_at: calendarStamp,
    updated_at: calendarStamp,
  };
}

export function wireDueCard(shape: {
  id: string;
  boardId: string;
  stageId: string;
  title: string;
  dueOn: string | null;
  assigneeId?: string;
}) {
  return {
    id: shape.id,
    board_id: shape.boardId,
    stage_id: shape.stageId as string | null,
    kind: "objective" as "objective" | "record",
    title: shape.title as string | null,
    rank: 1 as number | null,
    in_kanban: true,
    in_gantt: true,
    in_calendar: false,
    assignee_id: shape.assigneeId ?? null,
    start_on: null as string | null,
    due_on: shape.dueOn,
    label_ids: [] as string[],
    checklist: { done: 0, total: 0 },
    archived_at: null as string | null,
    revision: 1,
    created_at: calendarStamp,
    updated_at: calendarStamp,
    record: null as unknown,
    event: null as unknown,
  };
}

export type WireDueCard = ReturnType<typeof wireDueCard>;

export function overlapsWindow(card: WireDueCard, from: string, to: string) {
  const start = card.start_on ?? card.due_on;
  const end = card.due_on ?? card.start_on;
  return start !== null && end !== null && start <= to && end >= from;
}

/** Changes the card as the server does, or returns the refusal it gives. */
function applyCardPatch(card: WireDueCard, body: Record<string, unknown>) {
  const flag = (name: "in_kanban" | "in_gantt" | "in_calendar") =>
    body[name] === undefined ? card[name] : Boolean(body[name]);
  const date = (name: "start_on" | "due_on") =>
    name in body ? (body[name] as string | null) : card[name];
  const next = {
    start_on: date("start_on"),
    due_on: date("due_on"),
    in_kanban: flag("in_kanban"),
    in_gantt: flag("in_gantt"),
    in_calendar: flag("in_calendar"),
  };
  if (!next.in_kanban && !next.in_gantt && !next.in_calendar)
    return { code: "last_tab", message: "Last tab" };
  if (next.in_calendar && next.start_on === null && next.due_on === null)
    return {
      code: "calendar_date_required",
      message: card.in_calendar
        ? "Remove this item from Calendar before clearing its dates."
        : "Add a start or due date before syncing to Calendar.",
    };
  Object.assign(card, next);
  if (!next.in_kanban) {
    card.stage_id = null;
    card.rank = null;
  }
  if (body.title !== undefined) card.title = String(body.title);
  return null;
}

/** Answers one card's read, change, archive, and restore; null for other paths. */
export function answerCard(
  route: Route,
  board: {
    prefix: string;
    level: "read" | "write" | "manage";
    cards: WireDueCard[];
    writes: { method: string; path: string; body: unknown }[];
  },
) {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const match = /^\/cards\/([0-9a-f-]{36})(\/archive|\/restore)?$/.exec(
    path.replace(board.prefix, ""),
  );
  if (!match) return null;
  const card = board.cards.find((entry) => entry.id === match[1]);
  if (!card)
    return route.fulfill({ status: 404, json: { detail: "Card not found" } });
  const detail = () => ({
    ...card,
    // My calendar lists name the card's board; the card itself does not.
    board: undefined,
    description: null,
    checklist_items: [],
  });
  if (request.method() === "GET") return route.fulfill({ json: detail() });
  const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
  board.writes.push({ method: request.method(), path, body });
  if (board.level === "read")
    return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
  if (body.revision !== card.revision)
    return route.fulfill({
      status: 409,
      json: {
        detail: {
          code: "stale_card_revision",
          message: "Changed by someone else; reload before saving",
          current_revision: card.revision,
        },
      },
    });
  if (match[2] === "/archive") card.archived_at = calendarStamp;
  else if (match[2] === "/restore") card.archived_at = null;
  else {
    const refusal = applyCardPatch(card, body);
    if (refusal)
      return route.fulfill({ status: 409, json: { detail: refusal } });
  }
  card.revision += 1;
  return route.fulfill({ json: detail() });
}

/** Answers the board's labels, people, one stage, and empty event extras. */
export function answerBoardLists(
  route: Route,
  board: {
    prefix: string;
    id: string;
    stageId: string;
    cardCount: number;
    onStageRead: () => void;
  },
) {
  const path = new URL(route.request().url()).pathname;
  if (path.endsWith("/attachments") || path.endsWith("/record-links"))
    return route.fulfill({
      json: { items: [], limit: 20, offset: 0, has_more: false },
    });
  if (path === `${board.prefix}/labels`)
    return route.fulfill({
      json: {
        items: [],
        pagination: wirePagination({ limit: 100, count: 0, total: 0 }),
      },
    });
  if (path === `${board.prefix}/people`)
    return route.fulfill({
      json: {
        items: [],
        pagination: wirePagination({ limit: 25, count: 0, total: 0 }),
      },
    });
  if (path !== `${board.prefix}/stages`) return null;
  board.onStageRead();
  return route.fulfill({
    json: {
      items: [
        {
          id: board.stageId,
          board_id: board.id,
          name: "Doing",
          color: null,
          wip_limit: null,
          card_sort: "manual",
          position: 0,
          revision: 1,
          archived_at: null,
          card_count: board.cardCount,
        },
      ],
      pagination: wirePagination({ limit: 100, count: 1, total: 1 }),
    },
  });
}
