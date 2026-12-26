import type { BoardEvent } from "../adapters/board-events-api";
import { CARD_SYNC_NO_STAGES_REASON } from "./card-menu";
import { EVENT_EDIT_REFUSAL } from "./card-sheet";
import { CARD_TAB_NAMES, type CardTab } from "./kanban";

// A calendar event's menu (N17 menu 4) and an empty day's menu (menu 7):
// one list for right-click, Shift+F10, Menu, the ... button, and the sheet.

export type EventMenuId = "open" | "edit" | "sync" | "copy-link" | "archive";

export type EventMenuSyncOption = {
  id: CardTab;
  label: string;
  reason: string | null;
};

export type EventMenuItem = {
  id: EventMenuId;
  label: string;
  /** The item starts a new group after a line. */
  separated: boolean;
  /** Why the action cannot run now, or null when it can. */
  reason: string | null;
  submenu?: { kind: "sync"; options: EventMenuSyncOption[] };
};

export type EventMenuContext = {
  event: Pick<
    BoardEvent,
    | "authorId"
    | "archived"
    | "inCalendar"
    | "inKanban"
    | "inGantt"
    | "recurrence"
  >;
  boardActive: boolean;
  canWrite: boolean;
  canManage: boolean;
  viewerId: string | null;
  /** Whether the board has an active Kanban stage; null while loading. */
  hasKanbanStages: boolean | null;
  /** Another change to this event is still saving. */
  pending?: boolean;
  /** An event draft is open. */
  hasDraft?: boolean;
  /** The open event sheet already renders Open, Edit, and Sync directly. */
  surface?: "calendar" | "sheet";
};

export type EmptyDayMenuItem = { id: "new-event"; label: string };

export const EVENT_RECURRING_SYNC_REFUSAL =
  "Repeating events stay in Calendar. Turn off Repeat to sync to Kanban or Gantt.";
export const EVENT_SYNCED_REPEAT_REFUSAL =
  "Remove this event from Kanban and Gantt before making it repeat.";
export const EVENT_CHECKING_STAGES_REASON = "Checking Kanban stages…";
export const EVENT_SAVING_REASON = "Wait for the event to finish saving.";
export const EVENT_DRAFT_OPEN_REASON =
  "Finish or close the open event draft first.";

function eventTabCount(
  event: Pick<BoardEvent, "inCalendar" | "inKanban" | "inGantt">,
): number {
  return (
    Number(event.inCalendar) + Number(event.inKanban) + Number(event.inGantt)
  );
}

function eventMissingTabs(
  event: Pick<BoardEvent, "inCalendar" | "inKanban" | "inGantt">,
): CardTab[] {
  return [
    ...(event.inKanban ? [] : (["kanban"] as const)),
    ...(event.inGantt ? [] : (["gantt"] as const)),
    ...(event.inCalendar ? [] : (["calendar"] as const)),
  ];
}

function eventArchiveLabel(
  event: Pick<BoardEvent, "inCalendar" | "inKanban" | "inGantt">,
): string {
  return eventTabCount(event) > 1 ? "Remove or delete…" : "Archive event";
}

/** An event's canonical board address, without transient view params. */
export function eventLink(
  origin: string,
  boardId: string,
  eventId: string,
): string {
  const query = new URLSearchParams({
    board: boardId,
    section: "calendar",
    event: eventId,
  });
  return `${origin}/boards?${query.toString()}`;
}

/** An event's menu in order; items the viewer may not use are left out. */
export function eventMenu(context: EventMenuContext): EventMenuItem[] {
  const { event, boardActive, canWrite, canManage, viewerId } = context;
  const active = boardActive && !event.archived;
  const canEdit =
    active &&
    canWrite &&
    (canManage || (viewerId !== null && event.authorId === viewerId));
  const writeReason = context.pending
    ? EVENT_SAVING_REASON
    : context.hasDraft
      ? EVENT_DRAFT_OPEN_REASON
      : null;
  const surface = context.surface ?? "calendar";
  const items: EventMenuItem[] = [];

  if (surface === "calendar") {
    items.push({
      id: "open",
      label: "Open",
      separated: false,
      reason: null,
    });
    if (canEdit)
      items.push({
        id: "edit",
        label: "Edit",
        separated: false,
        reason: writeReason,
      });
    const missing = eventMissingTabs(event);
    if (active && canWrite && missing.length > 0)
      items.push({
        id: "sync",
        label: "Sync to",
        separated: false,
        reason: writeReason,
        submenu: {
          kind: "sync",
          options: missing.map((target) => {
            let reason: string | null = writeReason;
            if (!writeReason) {
              if (target === "calendar" && !canEdit)
                reason = EVENT_EDIT_REFUSAL;
              else if (
                event.recurrence !== "none" &&
                (target === "kanban" || target === "gantt")
              )
                reason = EVENT_RECURRING_SYNC_REFUSAL;
              else if (target === "kanban" && context.hasKanbanStages === false)
                reason = CARD_SYNC_NO_STAGES_REASON;
              else if (target === "kanban" && context.hasKanbanStages === null)
                reason = EVENT_CHECKING_STAGES_REASON;
            }
            return { id: target, label: CARD_TAB_NAMES[target], reason };
          }),
        },
      });
  }

  items.push({
    id: "copy-link",
    label: "Copy link",
    separated: false,
    reason: null,
  });

  if (canEdit)
    items.push({
      id: "archive",
      label: eventArchiveLabel(event),
      separated: surface === "calendar",
      reason: writeReason,
    });

  return items;
}

/** An empty calendar day's menu: one item, and only writers may use it. */
export function emptyDayMenu(canWrite: boolean): EmptyDayMenuItem[] {
  return canWrite ? [{ id: "new-event", label: "New event on this day" }] : [];
}
