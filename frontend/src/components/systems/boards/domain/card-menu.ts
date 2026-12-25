import type {
  ChartColor,
  KanbanCard,
  KanbanLabel,
} from "../adapters/board-kanban-schemas";
import { addDays } from "./calendar-dates";
import { EVENT_EDIT_REFUSAL, eventCardEditable } from "./card-sheet";
import {
  CARD_TAB_NAMES,
  cardTabs,
  missingCardTabs,
  type CardTab,
} from "./kanban";

// A card's menu (N17 menu 2 and 3): the same items in Kanban and Gantt,
// each submenu's choices, and the words an unavailable choice says.

export type CardDueChoiceId =
  "today" | "tomorrow" | "next-week" | "pick" | "clear";

export type CardMenuMoveOption = {
  id: string;
  label: string;
  current: boolean;
  reason?: string | null;
};
export type CardMenuAssignOption = {
  id: string | null;
  label: string;
  current: boolean;
  reason?: string | null;
  disabled?: boolean;
  action?: "open-card";
};
export type CardMenuDueOption = {
  id: CardDueChoiceId;
  label: string;
  date: string | null;
  reason?: string | null;
};
export type CardMenuLabelOption = {
  id: string;
  label: string;
  color: ChartColor;
  checked: boolean;
  reason?: string | null;
};
export type CardMenuSyncOption = {
  id: CardTab;
  label: string;
  reason: string | null;
};

export type CardMenuSubmenu =
  | { kind: "move"; options: CardMenuMoveOption[] }
  | { kind: "assign"; options: CardMenuAssignOption[] }
  | { kind: "due"; options: CardMenuDueOption[] }
  | { kind: "labels"; options: CardMenuLabelOption[] }
  | { kind: "sync"; options: CardMenuSyncOption[] };

export type CardMenuId =
  | "open"
  | "move"
  | "assign"
  | "due"
  | "labels"
  | "sync"
  | "copy-link"
  | "archive";

export type CardMenuItem = {
  id: CardMenuId;
  label: string;
  /** The item starts a new group after a line. */
  separated: boolean;
  /** Why the action cannot run now, or null when it can. */
  reason: string | null;
  submenu?: CardMenuSubmenu;
};

export type CardMenuContext = {
  card: KanbanCard;
  canWrite: boolean;
  canManage: boolean;
  viewerId: string | null;
  stages: readonly { id: string; name: string }[];
  labels: readonly KanbanLabel[];
  /** The board readers a writer can assign, in name order. */
  assignees: readonly { id: string; name: string }[];
  /** The workspace day, YYYY-MM-DD. */
  today: string;
  /** Another change to this card is still saving. */
  pending?: boolean;
  /** The card has moved dates waiting for Save changes. */
  stagedDates?: boolean;
  /** The people list's read, while its submenu is open. */
  assigneesState?: "loading" | "ready" | "error";
  /** The people read has another page. */
  assigneesHasMore?: boolean;
};

export type EmptyStageMenuItem = { id: "new-item"; label: string };

export const CARD_SYNC_UNDATED_REASON =
  "Add a start or due date before syncing to Calendar.";
export const CARD_SYNC_NO_STAGES_REASON =
  "No stages on Kanban yet. Add a stage on Kanban first.";
export const CARD_SAVING_REASON = "Wait for the card to finish saving.";
export const CARD_STAGED_DATES_REASON =
  "Save or discard the moved dates first.";

/** One menu line: long titles end by about 40 characters with an ellipsis. */
export function shortMenuTitle(title: string): string {
  const text = title.replace(/\s+/g, " ").trim();
  return text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text;
}

/** "Today", "Tomorrow", "Next week" (+7 days), "Pick a date" and "Clear". */
export function dueDateChoices(today: string): CardMenuDueOption[] {
  return [
    { id: "today", label: "Today", date: today || null },
    {
      id: "tomorrow",
      label: "Tomorrow",
      date: today ? addDays(today, 1) : null,
    },
    {
      id: "next-week",
      label: "Next week",
      date: today ? addDays(today, 7) : null,
    },
    { id: "pick", label: "Pick a date", date: null },
    { id: "clear", label: "Clear", date: null },
  ];
}

function archiveLabel(card: KanbanCard): string {
  if (cardTabs(card).length > 1) return "Remove or delete…";
  return card.kind === "event" ? "Archive event" : "Archive card";
}

/** A card's menu in order; items the viewer may not use are left out. */
export function cardMenu(context: CardMenuContext): CardMenuItem[] {
  const { card, canWrite, canManage, viewerId, stages, labels, assignees } =
    context;
  const locked = card.record?.locked === true;
  const eventEditable =
    card.kind !== "event" || eventCardEditable(card, viewerId, canManage);
  const saving = context.pending === true;
  const writeReason = context.stagedDates
    ? CARD_STAGED_DATES_REASON
    : saving
      ? CARD_SAVING_REASON
      : null;
  const optionBlocked = (): { reason?: string } =>
    writeReason ? { reason: writeReason } : {};
  const items: CardMenuItem[] = [];

  if (!locked)
    items.push({
      id: "open",
      label: "Open",
      separated: false,
      reason: null,
    });

  if (canWrite && card.inKanban)
    items.push({
      id: "move",
      label: "Move to",
      separated: false,
      reason: writeReason,
      submenu: {
        kind: "move",
        options: stages.map((stage) => ({
          id: stage.id,
          label: stage.name,
          current: stage.id === card.stageId,
          ...optionBlocked(),
        })),
      },
    });

  if (canWrite && !locked) {
    const assigneesState = context.assigneesState ?? "ready";
    let assignOptions: CardMenuAssignOption[];
    if (assigneesState === "loading")
      assignOptions = [
        {
          id: null,
          label: "Loading people…",
          current: false,
          disabled: true,
        },
      ];
    else if (assigneesState === "error")
      assignOptions = [
        {
          id: null,
          label: "People could not be loaded.",
          current: false,
          disabled: true,
        },
      ];
    else {
      assignOptions = [
        {
          id: null,
          label: "No one",
          current: card.assigneeId === null,
          ...optionBlocked(),
        },
        ...assignees.map((person) => ({
          id: person.id,
          label: person.name,
          current: person.id === card.assigneeId,
          ...optionBlocked(),
        })),
      ];
      if (context.assigneesHasMore)
        assignOptions.push({
          id: "more",
          label: "More people…",
          current: false,
          action: "open-card",
        });
    }
    items.push({
      id: "assign",
      label: "Assign to",
      separated: false,
      reason: writeReason,
      submenu: {
        kind: "assign",
        options: assignOptions,
      },
    });
  }

  if (canWrite && !locked && eventEditable)
    items.push({
      id: "due",
      label: "Due date",
      separated: false,
      reason: writeReason,
      submenu: {
        kind: "due",
        options: dueDateChoices(context.today)
          .filter((option) => card.kind !== "event" || option.id !== "clear")
          .map((option) => ({
            ...option,
            ...optionBlocked(),
          })),
      },
    });

  if (canWrite && !locked && labels.length > 0)
    items.push({
      id: "labels",
      label: "Labels",
      separated: false,
      reason: writeReason,
      submenu: {
        kind: "labels",
        options: [...labels]
          .sort((left, right) => left.position - right.position)
          .map((label) => ({
            id: label.id,
            label: label.name,
            color: label.color,
            checked: card.labelIds.includes(label.id),
            ...optionBlocked(),
          })),
      },
    });

  const missing = missingCardTabs(card);
  if (canWrite && !locked && missing.length > 0)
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
            if (target === "calendar") {
              if (card.kind === "event" && !eventEditable)
                reason = EVENT_EDIT_REFUSAL;
              else if (!card.startOn && !card.dueOn)
                reason = CARD_SYNC_UNDATED_REASON;
            } else if (target === "kanban" && stages.length === 0) {
              reason = CARD_SYNC_NO_STAGES_REASON;
            }
          }
          return { id: target, label: CARD_TAB_NAMES[target], reason };
        }),
      },
    });

  if (!locked)
    items.push({
      id: "copy-link",
      label: "Copy link",
      separated: false,
      reason: null,
    });

  if (canWrite) {
    const hideSingleTabArchive =
      card.kind === "event" && !eventEditable && cardTabs(card).length <= 1;
    if (!hideSingleTabArchive)
      items.push({
        id: "archive",
        label: archiveLabel(card),
        separated: true,
        reason: writeReason,
      });
  }

  return items;
}

/** An empty stage's menu: one item, and only writers may use it. */
export function emptyStageMenu(canWrite: boolean): EmptyStageMenuItem[] {
  return canWrite ? [{ id: "new-item", label: "New item in this stage" }] : [];
}
