"use client";

import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, MoreHorizontal } from "lucide-react";
import type { WorkspaceRegion } from "@/lib/date-time";
import { shouldUseNativeContextMenu } from "@/lib/context-menu-guard";
import { reportDone, reportError } from "@/lib/feedback";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { boardPeopleOptions } from "../adapters/board-kanban-queries";
import type {
  ChartColor,
  KanbanCard,
  KanbanLabel,
  KanbanStage,
} from "../adapters/board-kanban-schemas";
import {
  barColor,
  barLabel,
  barPlacement,
  cardProgress,
  cardSpan,
  clampShift,
  datesWords,
  dayWidth,
  moveDates,
  outOfView,
  resizeDue,
  type CardDates,
  type GanttGroupRows,
  type GanttWindow,
  type GanttZoom,
  type StagedDates,
} from "../domain/gantt";
import { cardMenu, shortMenuTitle } from "../domain/card-menu";
import {
  EVENT_EDIT_REFUSAL,
  cardLink,
  eventCardEditable,
} from "../domain/card-sheet";
import { cardName, cardTabs, type CardTab } from "../domain/kanban";
import {
  CardMenuItems,
  chartVar,
  type CardMenuHandlers,
} from "./board-kanban-card";

/** The axis: a month row over a week row, and a day row at Week zoom. */
const AXIS = 52;
const MONTH_ROW = 28;
const DAY_ROW = 20;
/** A month's name needs this much room, or it keeps only its line. */
const MONTH_NAME_MIN = 36;

export type GanttAxis = {
  weeks: { offset: number; label: string }[];
  months: { offset: number; label: string | null }[];
  days: { offset: number; label: string }[];
  lines: { offset: number; kind: "day" | "week" | "month" }[];
  today: number | null;
};

/**
 * A bar's 1px edge carries its 3:1 against the card (WCAG 1.4.11; BR74).
 * `--chart-2` is under 3:1 on light cards, so only its edge takes some ink.
 */
const barEdge = (color: ChartColor | null) =>
  color === null
    ? "var(--ink-muted)"
    : color === "chart-2"
      ? "color-mix(in oklab, var(--chart-2) 80%, var(--ink))"
      : `var(--${color})`;

type Drag = {
  cardId: string;
  mode: "move" | "resize";
  x: number;
  days: number;
  moved: boolean;
};

/**
 * The Gantt panel (BR72–BR76): a sticky date axis over sticky names and
 * bars. Each row has one control: on desktop the bar (writers drag it, or
 * its end, and move it by keyboard; everyone opens the card with it), or
 * the name when the bar is out of view; on phones the 44px row. A locked
 * card has none (BR63).
 */
/** How a writer moves a focused bar: its description and tooltip (C9). */
export const GANTT_KEYS_HINT =
  "Arrow keys move the bar a day. Shift with an arrow key changes the due date.";

export function GanttChart({
  boardId,
  stages,
  today: workspaceToday,
  pending,
  window,
  zoom,
  axis,
  todayTick,
  groups,
  unscheduled,
  labels,
  staged,
  region,
  phone,
  viewerId,
  canManage,
  canWrite,
  canMove,
  describedBy,
  facts,
  legend,
  onStage,
  onEdge,
  onOpen,
  onAddDates,
  onDragging,
  onMoveTo,
  onAssign,
  onDue,
  onToggleLabel,
  onSync,
  onArchive,
}: {
  boardId: string;
  stages: readonly KanbanStage[];
  /** The workspace day, YYYY-MM-DD. */
  today: string;
  /** Cards with a change still saving. */
  pending: ReadonlySet<string>;
  window: GanttWindow;
  zoom: GanttZoom;
  axis: GanttAxis;
  /** Counts presses of Today, which scrolls today into view again. */
  todayTick: number;
  groups: GanttGroupRows[];
  unscheduled: KanbanCard[];
  labels: readonly KanbanLabel[];
  staged: StagedDates;
  region: WorkspaceRegion;
  phone: boolean;
  viewerId: string;
  canManage: boolean;
  canWrite: boolean;
  /** Drag and keys are on: a writer on a tablet or desktop, not mid-save. */
  canMove: boolean;
  describedBy: string;
  facts: string;
  legend: ReactNode;
  onStage: (card: KanbanCard, to: CardDates) => void;
  /** An arrow key met the window's edge; the bar stays (BR75). */
  onEdge: (card: KanbanCard, side: "start" | "end") => void;
  onOpen: (card: KanbanCard) => void;
  onAddDates: (card: KanbanCard) => void;
  onDragging: (held: boolean) => void;
  onMoveTo: (card: KanbanCard, stageId: string) => Promise<unknown> | void;
  onAssign: (
    card: KanbanCard,
    assigneeId: string | null,
  ) => Promise<unknown> | void;
  onDue: (card: KanbanCard, dueOn: string | null) => Promise<unknown> | void;
  onToggleLabel: (card: KanbanCard, labelId: string) => void;
  onSync: (
    card: KanbanCard,
    changes: Partial<{
      inKanban: boolean;
      inGantt: boolean;
      inCalendar: boolean;
    }>,
  ) => void;
  onArchive: (card: KanbanCard) => Promise<boolean> | void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    setWidth(node.clientWidth);
    return () => observer.disconnect();
  }, []);
  const names = phone ? 120 : 248;
  const day = dayWidth(zoom, Math.max(0, width - names), window.days);
  const track = Math.round(day * window.days);
  const x = (offset: number) => offset * day;
  const axisHeight = axis.days.length > 0 ? AXIS + DAY_ROW : AXIS;

  // Today in view on the first paint of a period and on each Today (BR76:
  // phones scroll); a drag or a live refresh never moves the view. The view
  // starts at a week line, so the first week's label is whole, unless that
  // would leave today out (a phone at Week zoom); then at a day line.
  const today = axis.today;
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    const node = scroller.current;
    const key = `${zoom}:${window.start}:${todayTick}`;
    if (!node || width === 0 || scrolledFor.current === key) return;
    scrolledFor.current = key;
    if (today === null) return;
    const view = node.clientWidth - names;
    const at = today * day;
    if (at >= node.scrollLeft && at <= node.scrollLeft + view - day) return;
    const target = Math.max(0, at - view / 3);
    const week = Math.floor(target / (7 * day)) * 7 * day;
    node.scrollLeft =
      at + day <= week + view ? week : Math.floor(target / day) * day;
  });

  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const clickAfterDrag = useRef(false);
  const setDragState = (next: Drag | null) => {
    dragRef.current = next;
    setDrag(next);
  };
  const preview = (card: KanbanCard): CardDates => {
    if (!drag || drag.cardId !== card.id || drag.days === 0) return card;
    return drag.mode === "move"
      ? moveDates(card, drag.days)
      : resizeDue(card, drag.days);
  };

  // ---- One card menu for the whole chart (N17 menu 3) ----
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState<{
    cardId: string;
    anchor: HTMLElement | null;
  } | null>(null);
  const [assignOpen, setAssignOpen] = useState(false);
  const menuCandidate = useRef<{
    cardId: string;
    opener: HTMLElement | null;
  } | null>(null);
  const menuOpener = useRef<HTMLElement | null>(null);
  const menuPreferButton = useRef(false);
  const menuLeavesFocus = useRef(false);
  const lastMenuCard = useRef<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<{
    goneId: string;
    nextId: string | null;
    fallback: HTMLElement | null;
    preferButton: boolean;
  } | null>(null);

  const cardsById = new Map<string, KanbanCard>();
  for (const group of groups)
    for (const card of group.cards) cardsById.set(card.id, card);
  for (const card of unscheduled) cardsById.set(card.id, card);
  const menuCard = menu ? (cardsById.get(menu.cardId) ?? null) : null;
  const assigneesRead = useQuery({
    ...boardPeopleOptions(boardId, ""),
    enabled:
      assignOpen &&
      menuCard !== null &&
      canWrite &&
      menuCard.record?.locked !== true,
  });
  const assignees =
    assigneesRead.data?.items.map((person) => ({
      id: person.id,
      name: person.name,
    })) ?? [];
  const assigneesState =
    assigneesRead.isError && !assigneesRead.isFetching
      ? "error"
      : !assigneesRead.data
        ? "loading"
        : "ready";
  const assigneesHasMore = assigneesRead.data?.pagination.hasMore ?? false;
  const cardMenuItems = menuCard
    ? cardMenu({
        card: menuCard,
        canWrite,
        canManage,
        viewerId,
        stages,
        labels,
        assignees,
        today: workspaceToday,
        pending: pending.has(menuCard.id),
        stagedDates: staged.has(menuCard.id),
        assigneesState,
        assigneesHasMore,
      })
    : [];
  const menuOpen =
    menu !== null && menuCard !== null && cardMenuItems.length > 0;

  const focusForCard = (cardId: string, preferButton: boolean) => {
    const scope = containerRef.current;
    if (!scope) return null;
    const id = CSS.escape(cardId);
    const button = scope.querySelector<HTMLElement>(
      `[data-gantt-menu-opener="${id}"]`,
    );
    const control = scope.querySelector<HTMLElement>(
      `[data-kanban-focus="${id}"]`,
    );
    return preferButton ? (button ?? control) : (control ?? button);
  };
  const firstCardFocus = () =>
    containerRef.current?.querySelector<HTMLElement>(
      "[data-kanban-focus], [data-gantt-menu-opener]",
    ) ?? null;
  const neighborCardId = (cardId: string) => {
    const elements = [
      ...(containerRef.current?.querySelectorAll<HTMLElement>(
        "[data-gantt-card]",
      ) ?? []),
    ];
    const ids: string[] = [];
    for (const element of elements) {
      const id = element.dataset.ganttCard;
      if (id && !ids.includes(id)) ids.push(id);
    }
    const index = ids.indexOf(cardId);
    if (index < 0) return null;
    return ids[index + 1] ?? ids[index - 1] ?? null;
  };

  useEffect(() => {
    if (menu === null || menuOpen) return;
    setMenu(null);
    setAssignOpen(false);
    menuCandidate.current = null;
    const opener = menuOpener.current;
    if (opener?.isConnected) return;
    const target =
      focusForCard(menu.cardId, menuPreferButton.current) ?? firstCardFocus();
    target?.focus();
  });

  useEffect(() => {
    if (!pendingRemove) return;
    if (
      containerRef.current?.querySelector(
        `[data-gantt-card="${CSS.escape(pendingRemove.goneId)}"]`,
      )
    )
      return;
    setPendingRemove(null);
    const target =
      (pendingRemove.nextId
        ? focusForCard(pendingRemove.nextId, pendingRemove.preferButton)
        : null) ??
      (pendingRemove.fallback?.isConnected ? pendingRemove.fallback : null) ??
      firstCardFocus();
    target?.focus();
  });

  const openCardMenu = (
    card: KanbanCard,
    opener: HTMLElement | null,
    anchor: HTMLElement | null,
    preferButton: boolean,
  ) => {
    menuCandidate.current = null;
    menuOpener.current = opener;
    menuPreferButton.current = preferButton;
    menuLeavesFocus.current = false;
    lastMenuCard.current = card.id;
    setAssignOpen(false);
    setMenu({ cardId: card.id, anchor });
  };

  const onContextMenuCapture = (event: ReactMouseEvent<HTMLElement>) => {
    const native = event.nativeEvent;
    const touch = "pointerType" in native && native.pointerType === "touch";
    if (touch || shouldUseNativeContextMenu(event)) {
      event.stopPropagation();
      menuCandidate.current = null;
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const cardElement = target?.closest<HTMLElement>("[data-gantt-card]");
    const cardId = cardElement?.dataset.ganttCard ?? null;
    const card = cardId ? (cardsById.get(cardId) ?? null) : null;
    if (!cardElement || !card) {
      menuCandidate.current = null;
      event.stopPropagation();
      return;
    }
    const items = cardMenu({
      card,
      canWrite,
      canManage,
      viewerId,
      stages,
      labels,
      assignees,
      today: workspaceToday,
      pending: pending.has(card.id),
      stagedDates: staged.has(card.id),
      assigneesState,
      assigneesHasMore,
    });
    if (items.length === 0) {
      menuCandidate.current = null;
      event.stopPropagation();
      return;
    }
    const cardButton = cardElement.matches("[data-gantt-card]")
      ? containerRef.current?.querySelector<HTMLElement>(
          `[data-gantt-menu-opener="${CSS.escape(card.id)}"]`,
        )
      : null;
    const opener =
      target?.closest<HTMLElement>("[data-gantt-menu-opener]") ??
      target?.closest<HTMLElement>("button") ??
      cardButton ??
      containerRef.current?.querySelector<HTMLElement>(
        `[data-kanban-focus="${CSS.escape(card.id)}"]`,
      ) ??
      null;
    const preferButton =
      opener?.hasAttribute("data-gantt-menu-opener") ?? false;
    menuCandidate.current = { cardId: card.id, opener };
    menuOpener.current = opener;
    menuPreferButton.current = preferButton;
    menuLeavesFocus.current = false;
    lastMenuCard.current = card.id;
  };

  const onKeyDownCapture = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
      return;
    const target = event.target instanceof Element ? event.target : null;
    const cardElement = target?.closest<HTMLElement>("[data-gantt-card]");
    const cardId = cardElement?.dataset.ganttCard ?? null;
    const card = cardId ? (cardsById.get(cardId) ?? null) : null;
    if (!cardElement || !card) return;
    const items = cardMenu({
      card,
      canWrite,
      canManage,
      viewerId,
      stages,
      labels,
      assignees,
      today: workspaceToday,
      pending: pending.has(card.id),
      stagedDates: staged.has(card.id),
      assigneesState,
      assigneesHasMore,
    });
    if (items.length === 0) return;
    event.preventDefault();
    const opener =
      target?.closest<HTMLElement>("[data-gantt-menu-opener]") ??
      (target instanceof HTMLElement ? target : null) ??
      containerRef.current?.querySelector<HTMLElement>(
        `[data-kanban-focus="${CSS.escape(card.id)}"]`,
      ) ??
      null;
    openCardMenu(
      card,
      opener,
      opener,
      opener?.hasAttribute("data-gantt-menu-opener") ?? false,
    );
  };

  const keepCardFocus = (card: KanbanCard, opener: HTMLElement | null) => {
    const preferButton =
      opener?.hasAttribute("data-gantt-menu-opener") ??
      menuPreferButton.current;
    globalThis.window.requestAnimationFrame(() => {
      const target = focusForCard(card.id, preferButton);
      if (!target) return;
      const active = document.activeElement;
      const inMenu =
        active instanceof Element && active.closest('[role="menu"]') !== null;
      if (active !== document.body && !inMenu) return;
      target.focus();
    });
  };

  const menuHandlers: CardMenuHandlers = {
    onOpen: () => {
      if (!menuCard) return;
      const card = menuCard;
      menuLeavesFocus.current = false;
      globalThis.window.requestAnimationFrame(() => onOpen(card));
    },
    onMove: (stageId) => {
      if (!menuCard || stageId === menuCard.stageId) return;
      menuLeavesFocus.current = true;
      const card = menuCard;
      const opener = menuOpener.current;
      const result = onMoveTo(card, stageId);
      keepCardFocus(card, opener);
      void Promise.resolve(result).then(() => keepCardFocus(card, opener));
    },
    onAssign: (assigneeId) => {
      if (!menuCard || assigneeId === menuCard.assigneeId) return;
      const card = menuCard;
      const opener = menuOpener.current;
      const result = onAssign(card, assigneeId);
      void Promise.resolve(result).then(() => keepCardFocus(card, opener));
    },
    onDue: (option) => {
      if (!menuCard) return;
      const card = menuCard;
      if (option.id === "pick") {
        menuLeavesFocus.current = false;
        globalThis.window.requestAnimationFrame(() => onAddDates(card));
        return;
      }
      const date = option.id === "clear" ? null : option.date;
      if (option.id !== "clear" && date === null) return;
      if (date === card.dueOn) return;
      const opener = menuOpener.current;
      const result = onDue(card, date);
      void Promise.resolve(result).then(() => keepCardFocus(card, opener));
    },
    onToggleLabel: (labelId) => {
      if (!menuCard) return;
      onToggleLabel(menuCard, labelId);
    },
    onSync: (target: CardTab) => {
      if (!menuCard) return;
      onSync(
        menuCard,
        target === "kanban"
          ? { inKanban: true }
          : target === "gantt"
            ? { inGantt: true }
            : { inCalendar: true },
      );
    },
    onCopyLink: () => {
      if (!menuCard) return;
      const card = menuCard;
      void navigator.clipboard
        .writeText(
          cardLink(
            globalThis.window.location.origin,
            boardId,
            card.id,
            card.inKanban,
            card.inGantt,
          ),
        )
        .then(
          () => reportDone("Link copied"),
          () => reportError("Could not copy the link"),
        );
    },
    onArchive: () => {
      if (!menuCard) return;
      const card = menuCard;
      const multi = cardTabs(card).length > 1;
      const nextId = multi ? null : neighborCardId(card.id);
      const fallback = multi
        ? null
        : (document.querySelector<HTMLElement>("[data-gantt-new-item]") ??
          null);
      const preferButton = menuPreferButton.current;
      const result = onArchive(card);
      if (!multi)
        void Promise.resolve(result).then((done) => {
          if (done === true)
            setPendingRemove({
              goneId: card.id,
              nextId,
              fallback,
              preferButton,
            });
        });
    },
  };

  const cardMenuButton = (
    card: KanbanCard,
    name: string,
    focusFallback: boolean,
  ) => {
    const locked = card.record?.locked === true;
    if (locked && !canWrite) return null;
    const open = menu?.cardId === card.id;
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Card actions for ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-gantt-menu-opener={card.id}
        data-kanban-focus={focusFallback ? card.id : undefined}
        data-menu-open={open ? "" : undefined}
        className={cn(
          "absolute top-1/2 right-0 z-[1] -translate-y-1/2 group-focus-within/gantt-row:opacity-100 group-hover/gantt-row:opacity-100 pointer-coarse:opacity-100",
          !open && "xl:[@media(hover:hover)]:opacity-0",
        )}
        onClick={(event) =>
          openCardMenu(card, event.currentTarget, event.currentTarget, true)
        }
      >
        <MoreHorizontal aria-hidden="true" />
      </Button>
    );
  };

  function barEvents(card: KanbanCard, movable: boolean) {
    return {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (!movable || event.button !== 0 || event.ctrlKey) return;
        const mode = (event.target as HTMLElement).closest(
          "[data-gantt-resize]",
        )
          ? "resize"
          : "move";
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragState({
          cardId: card.id,
          mode,
          x: event.clientX,
          days: 0,
          moved: false,
        });
        onDragging(true);
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        const now = dragRef.current;
        if (!now || now.cardId !== card.id) return;
        const dx = event.clientX - now.x;
        const moved = now.moved || Math.abs(dx) > 4;
        // Past the window's edge the bar would unmount mid-drag.
        const days = moved
          ? clampShift(card, now.mode, Math.round(dx / day), window)
          : 0;
        if (days !== now.days || moved !== now.moved)
          setDragState({ ...now, days, moved });
      },
      onPointerUp() {
        const now = dragRef.current;
        if (!now || now.cardId !== card.id) return;
        setDragState(null);
        onDragging(false);
        if (!now.moved) return;
        clickAfterDrag.current = true;
        if (now.days !== 0)
          onStage(
            card,
            now.mode === "move"
              ? moveDates(card, now.days)
              : resizeDue(card, now.days),
          );
      },
      onPointerCancel() {
        if (!dragRef.current) return;
        setDragState(null);
        onDragging(false);
      },
      // Fires after pointerup too, which has already ended the drag.
      onLostPointerCapture() {
        if (!dragRef.current) return;
        setDragState(null);
        onDragging(false);
      },
      onClick() {
        // A drag ends in a click; only a click without one opens the card.
        if (clickAfterDrag.current) {
          clickAfterDrag.current = false;
          return;
        }
        onOpen(card);
      },
      onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
        if (!movable) return;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = event.key === "ArrowRight" ? 1 : -1;
        const mode = event.shiftKey ? "resize" : "move";
        const days = clampShift(card, mode, step, window);
        // At the edge the bar and its focus stay; the live region says why.
        if (days === 0) {
          onEdge(card, step > 0 ? "end" : "start");
          return;
        }
        onStage(
          card,
          mode === "resize" ? resizeDue(card, days) : moveDates(card, days),
        );
      },
    };
  }

  const rowHeight = phone ? "h-11" : "h-11 xl:h-10";
  const nameCell =
    "sticky left-0 z-[3] flex min-w-0 items-center gap-2 border-b border-dotted bg-card pr-3 pl-3 text-sm text-muted-foreground focus-within:z-[4] md:pl-5";

  function cardRow(card: KanbanCard) {
    const locked = card.record?.locked === true;
    const eventCard = card.kind === "event";
    const eventEditable = eventCardEditable(card, viewerId, canManage);
    const movable = canMove && (!eventCard || eventEditable);
    const eventRule =
      canWrite && eventCard && !eventEditable ? EVENT_EDIT_REFUSAL : null;
    const dates = preview(card);
    const span = cardSpan(dates);
    const place = span ? barPlacement(span, window) : null;
    const change = staged.get(card.id);
    const color = barColor(card, labels);
    const progress = cardProgress(card);
    const name = cardName(card);
    // The row's one control (see the component's note).
    const barIsControl = !phone && !locked && place !== null;
    const nameIsControl = !locked && (phone || place === null);
    const was =
      change || (drag?.cardId === card.id && drag.days !== 0)
        ? cardSpan(change ? change.from : card)
        : null;
    const wasPlace = was ? barPlacement(was, window) : null;
    const away = span && !place ? outOfView(span, window, region) : null;
    const label = barLabel(
      { ...card, ...dates },
      labels,
      region,
      change ? change.from : null,
    );
    // Less ink reads lighter in every look (BR74): a label bar is its
    // series at 52%, a bar with no label ink-muted at 14%.
    const fill: CSSProperties = {
      background: color
        ? `color-mix(in oklab, ${chartVar(color)} 52%, var(--card))`
        : "color-mix(in oklab, var(--ink-muted) 14%, var(--card))",
      borderColor: barEdge(color),
    };
    const barStyle: CSSProperties = place
      ? {
          ...fill,
          left: x(place.from),
          width: Math.max(4, x(place.length)),
        }
      : fill;
    const inner = (
      <>
        {progress ? (
          <span
            aria-hidden="true"
            className="absolute inset-y-0 left-0"
            style={{
              width: `${Math.round(progress * 100)}%`,
              background: chartVar(color),
            }}
          />
        ) : null}
        {movable && place && x(place.length) >= 16 ? (
          <span
            aria-hidden="true"
            data-gantt-resize=""
            className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize rounded-r-sm bg-[color-mix(in_oklab,var(--ink)_70%,transparent)] opacity-0 group-hover/bar:opacity-100 group-focus-visible/bar:opacity-100 data-[staged]:opacity-100"
            data-staged={change ? "" : undefined}
          />
        ) : null}
      </>
    );
    const barClass = cn(
      "group/bar shadow-xs rounded-sm absolute top-1/2 z-[1] h-6 -translate-y-1/2 overflow-hidden border",
      change !== undefined && "ring-2 ring-[var(--warn)]",
      drag?.cardId === card.id && "shadow-lg",
      place?.clippedStart && "rounded-l-none",
      place?.clippedEnd && "rounded-r-none",
    );
    const showMenu = !locked || canWrite;
    return (
      <div key={card.id} className="group/gantt-row contents">
        <div
          className={cn(nameCell, rowHeight, showMenu && "pr-11 xl:pr-9")}
          title={name}
          data-gantt-card={card.id}
        >
          {nameIsControl ? (
            <button
              type="button"
              data-kanban-focus={card.id}
              className="flex h-full min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--focus)]"
              aria-label={label}
              onClick={() => onOpen(card)}
            >
              <RowName card={card} name={name} />
            </button>
          ) : (
            <RowName card={card} name={name} />
          )}
          {cardMenuButton(card, name, !barIsControl && !nameIsControl)}
        </div>
        <div
          data-gantt-card={card.id}
          className={cn(
            "relative border-b border-dotted",
            rowHeight,
            phone && !locked && "cursor-pointer",
          )}
          // The 44px row opens the card on a phone (BR76); the name is its
          // keyboard control.
          onClick={phone && !locked ? () => onOpen(card) : undefined}
        >
          {wasPlace ? (
            <span
              aria-hidden="true"
              data-testid="gantt-was"
              className="pointer-events-none absolute top-1/2 z-[1] h-6 -translate-y-1/2 rounded-sm border border-dashed border-[var(--ink-muted)]"
              style={{ left: x(wasPlace.from), width: x(wasPlace.length) }}
            />
          ) : null}
          {away ? (
            // The bar is out of view: its dates point the way (the name
            // button says them).
            <div
              aria-hidden="true"
              className={cn(
                "flex h-full items-center",
                away.side === "end" ? "justify-end" : "justify-start",
              )}
            >
              <span
                className="text-muted-foreground bg-muted sticky z-[1] px-2 text-xs whitespace-nowrap tabular-nums"
                style={away.side === "end" ? { right: 0 } : { left: names }}
              >
                {away.text}
              </span>
            </div>
          ) : null}
          {place && barIsControl ? (
            // The shared tooltip opens on hover and on focus, so a sighted
            // keyboard user reads the arrow keys too (C9).
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-kanban-focus={card.id}
                    aria-label={label}
                    aria-describedby={movable ? describedBy : undefined}
                    className={cn(
                      barClass,
                      "outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus)]",
                      movable
                        ? "cursor-grab touch-none active:cursor-grabbing"
                        : "cursor-pointer",
                    )}
                    style={barStyle}
                    {...barEvents(card, movable && !pending.has(card.id))}
                  />
                }
              >
                {inner}
              </TooltipTrigger>
              <TooltipContent className="flex-col items-start gap-1">
                <span>{label}</span>
                {eventRule ? (
                  <span className="opacity-80">{eventRule}</span>
                ) : movable ? (
                  <span className="opacity-80">{GANTT_KEYS_HINT}</span>
                ) : null}
              </TooltipContent>
            </Tooltip>
          ) : place ? (
            <span
              aria-hidden="true"
              title={label}
              className={cn(barClass, "pointer-events-none")}
              style={barStyle}
            >
              {inner}
            </span>
          ) : null}
        </div>
      </div>
    );
  }

  function groupRows(group: GanttGroupRows, index: number) {
    const place = barPlacement(group.span, window);
    return (
      <Fragment key={group.id}>
        {index > 0 ? <Gap /> : null}
        <div
          className={cn(
            nameCell,
            rowHeight,
            "text-foreground border-b border-solid border-[var(--rule-strong)] pl-3 md:pl-3",
          )}
        >
          <h3 className="flex min-w-0 items-baseline gap-2 font-semibold">
            <span className="truncate">{group.name}</span>{" "}
            <span className="text-muted-foreground text-xs font-medium tabular-nums">
              {group.cards.length}
            </span>
          </h3>
        </div>
        <div
          className={cn(
            "relative border-b border-solid border-[var(--rule-strong)]",
            rowHeight,
          )}
        >
          {place ? (
            <span
              role="img"
              aria-label={`${group.name}, ${datesWords(
                { startOn: group.span.start, dueOn: group.span.end },
                region,
              )}${
                group.progress === null
                  ? ""
                  : `, ${Math.round(group.progress * 100)}% of the checklist done`
              }`}
              className="absolute top-1/2 z-[2] flex h-[26px] -translate-y-1/2 items-center overflow-hidden rounded-sm border border-[var(--ink-muted)] bg-[color-mix(in_oklab,var(--ink-muted)_28%,var(--card))] shadow-xs"
              style={{
                left: x(place.from),
                width: Math.max(4, x(place.length)),
              }}
            >
              {group.progress ? (
                <span
                  className="absolute inset-y-0 left-0 bg-[color-mix(in_oklab,var(--ink-muted)_60%,var(--card))]"
                  style={{
                    width: `${Math.round(group.progress * 100)}%`,
                  }}
                />
              ) : null}
              {/* The name keeps the body's 28% behind it: ink on the 60%
                  segment is under 4.5:1 in three dark looks. */}
              <span className="text-foreground relative mx-1 rounded-sm bg-[color-mix(in_oklab,var(--ink-muted)_28%,var(--card))] px-2 text-xs font-semibold whitespace-nowrap">
                {group.name}
              </span>
            </span>
          ) : null}
        </div>
        {group.cards.map(cardRow)}
      </Fragment>
    );
  }

  return (
    <ContextMenu
      open={menuOpen}
      onOpenChange={(open) => {
        if (!open) {
          menuCandidate.current = null;
          setAssignOpen(false);
          setMenu(null);
          return;
        }
        const candidate = menuCandidate.current;
        menuCandidate.current = null;
        if (!candidate) return;
        menuLeavesFocus.current = false;
        setAssignOpen(false);
        setMenu({ cardId: candidate.cardId, anchor: null });
      }}
    >
      <ContextMenuTrigger
        ref={containerRef}
        render={<section aria-label="Gantt" />}
        className="bg-card shadow-card rounded-container flex min-w-0 flex-col overflow-hidden border select-text max-md:max-h-[calc(100dvh-var(--app-top-height,3.5rem))] xl:min-h-0 xl:flex-1"
        onContextMenuCapture={onContextMenuCapture}
        onKeyDownCapture={onKeyDownCapture}
        onTouchStartCapture={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3">
          <span className="text-muted-foreground text-xs tabular-nums">
            {facts}
          </span>
          {legend}
        </div>
        {/* Phones: the panel is at most the screen under the header and
          scrolls inside, so the date axis stays on top (BR76). */}
        <div
          ref={scroller}
          data-testid="gantt-scroller"
          className="relative min-h-0 overflow-auto overscroll-x-contain md:max-xl:h-[38rem] xl:flex-1"
        >
          <div
            className="relative grid"
            style={{ gridTemplateColumns: `${names}px ${track}px` }}
          >
            <div
              aria-hidden="true"
              className="bg-card sticky top-0 left-0 z-[6] border-b"
              style={{ height: axisHeight }}
            />
            <div
              aria-hidden="true"
              className="bg-card sticky top-0 z-[5] border-b"
              style={{ height: axisHeight }}
            >
              {/* A month's name stays at the panel's left edge while any of
                its days are in view (phones scroll the panel sideways). A
                month too narrow for its name keeps only its line. */}
              {axis.months.map((month, index) => {
                const width = x(
                  (axis.months[index + 1]?.offset ?? window.days) -
                    month.offset,
                );
                return month.label && width >= MONTH_NAME_MIN ? (
                  <span
                    key={month.offset}
                    className="absolute top-0 flex"
                    style={{
                      left: x(month.offset),
                      width,
                      height: MONTH_ROW,
                    }}
                  >
                    <span
                      className="sticky flex items-end pb-1 pl-2 text-xs font-semibold whitespace-nowrap"
                      style={{ left: names }}
                    >
                      {month.label}
                    </span>
                  </span>
                ) : null;
              })}
              {/* W labels center in their week; a start date reads from its
                week line (BR72). */}
              {axis.weeks.map((week) => (
                <span
                  key={week.offset}
                  className={cn(
                    "text-muted-foreground absolute grid text-xs whitespace-nowrap tabular-nums",
                    zoom === "quarter"
                      ? "place-items-center"
                      : "items-center justify-items-start pl-2",
                  )}
                  style={{
                    left: x(week.offset),
                    width: x(7),
                    top: MONTH_ROW,
                    height: AXIS - MONTH_ROW,
                  }}
                >
                  {week.label}
                </span>
              ))}
              {axis.days.map((date) => (
                <span
                  key={date.offset}
                  className="text-muted-foreground absolute grid place-items-center text-xs tabular-nums"
                  style={{
                    left: x(date.offset),
                    width: day,
                    top: AXIS,
                    height: DAY_ROW,
                  }}
                >
                  {date.label}
                </span>
              ))}
              {/* Today sits in the month row, over its line, so it never
                covers a week label. */}
              {today !== null ? (
                <span
                  className="absolute z-[1] -translate-x-1/2 rounded-sm bg-[var(--ink)] px-1 py-px text-xs font-semibold whitespace-nowrap text-[var(--background)]"
                  style={{ left: x(today) + day / 2, top: 5 }}
                >
                  Today
                </span>
              ) : null}
            </div>
            {/* Recessed timeline track behind rows and lines. */}
            <div
              aria-hidden="true"
              className="bg-muted shadow-well pointer-events-none absolute bottom-0 border-l"
              style={{ top: axisHeight, left: names, width: track }}
            />
            {/* The today line runs under the rows: bars and summaries cover
              it, so it never crosses a summary's name. */}
            {today !== null ? (
              <div
                aria-hidden="true"
                data-testid="gantt-today"
                className="pointer-events-none absolute bottom-0 z-[1] w-0 border-l-2 border-[var(--ink)]"
                style={{ top: axisHeight, left: names + x(today) + day / 2 }}
              />
            ) : null}
            {groups.map(groupRows)}
            {/* Cards, but none dated: one line in the grid says so. Each
              card's row below holds its own Add dates (C10). */}
            {groups.length === 0 && unscheduled.length > 0 ? (
              <>
                <div
                  className={cn(
                    nameCell,
                    rowHeight,
                    "text-muted-foreground border-b border-dotted text-sm",
                  )}
                >
                  No dated cards
                </div>
                <div
                  className={cn("relative border-b border-dotted", rowHeight)}
                />
                <Gap />
              </>
            ) : null}
            {unscheduled.length > 0 ? (
              <>
                {groups.length > 0 ? <Gap /> : null}
                <div
                  className={cn(
                    nameCell,
                    rowHeight,
                    "text-foreground border-b border-solid border-[var(--rule-strong)] pl-3 md:pl-3",
                  )}
                >
                  <h3 className="flex items-baseline gap-2 font-semibold">
                    Unscheduled{" "}
                    <span className="text-muted-foreground text-xs font-medium tabular-nums">
                      {unscheduled.length}
                    </span>
                  </h3>
                </div>
                <div
                  className={cn(
                    "relative border-b border-solid border-[var(--rule-strong)]",
                    rowHeight,
                  )}
                />
                {unscheduled.map((card) => {
                  const locked = card.record?.locked === true;
                  const eventCard = card.kind === "event";
                  const eventEditable = eventCardEditable(
                    card,
                    viewerId,
                    canManage,
                  );
                  const name = cardName(card);
                  // Readers open the card by its name; on a phone writers
                  // do too, and a tap on the row opens it (BR76).
                  const opens = !locked && (phone || !canWrite);
                  const showMenu = !locked || canWrite;
                  return (
                    <div key={card.id} className="group/gantt-row contents">
                      <div
                        className={cn(
                          nameCell,
                          rowHeight,
                          showMenu && "pr-11 xl:pr-9",
                        )}
                        title={name}
                        data-gantt-card={card.id}
                      >
                        {opens ? (
                          <button
                            type="button"
                            data-kanban-focus={card.id}
                            className="flex h-full min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--focus)]"
                            aria-label={`${name}, no dates`}
                            onClick={() => onOpen(card)}
                          >
                            <RowName card={card} name={name} />
                          </button>
                        ) : (
                          <RowName card={card} name={name} />
                        )}
                        {cardMenuButton(card, name, !opens)}
                      </div>
                      <div
                        data-gantt-card={card.id}
                        className={cn(
                          "relative border-b border-dotted",
                          rowHeight,
                          phone && opens && "cursor-pointer",
                        )}
                        onClick={
                          phone && opens
                            ? (event) => {
                                // Add dates is its own target.
                                if (
                                  (event.target as HTMLElement).closest(
                                    "button",
                                  )
                                )
                                  return;
                                onOpen(card);
                              }
                            : undefined
                        }
                      >
                        <span
                          className="text-muted-foreground bg-muted sticky z-[1] flex h-full w-max items-center gap-3 pr-2 pl-3 text-xs"
                          style={{ left: names }}
                        >
                          <span>No dates</span>
                          {canWrite &&
                          !locked &&
                          (!eventCard || eventEditable) ? (
                            <button
                              type="button"
                              aria-label={`Add dates to ${name}`}
                              className="text-action-text focus-visible:outline-ring inline-flex h-11 items-center rounded-sm px-1 font-medium outline-none hover:underline focus-visible:outline-2 xl:h-8"
                              onClick={() => onAddDates(card)}
                            >
                              Add dates
                            </button>
                          ) : null}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </>
            ) : null}
            {/* Week lines dotted, month lines solid; Week zoom adds faint day
              lines (BR72). */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0"
              style={{ top: axisHeight, left: names, width: track }}
            >
              {axis.lines.map((line) => (
                <i
                  key={line.offset}
                  className={cn(
                    "absolute inset-y-0 border-l",
                    line.kind === "day"
                      ? "border-dotted border-[var(--rule)]"
                      : line.kind === "week"
                        ? "border-dotted border-[var(--rule-strong)]"
                        : "border-solid border-[var(--rule-strong)]",
                  )}
                  style={{ left: x(line.offset) }}
                />
              ))}
            </div>
          </div>
        </div>
      </ContextMenuTrigger>
      {menuOpen && menuCard ? (
        <ContextMenuContent
          anchor={menu?.anchor ?? undefined}
          aria-label={`Card actions for ${shortMenuTitle(cardName(menuCard))}`}
          className="slim-ui min-w-52"
          data-card-menu={menu?.cardId}
          finalFocus={() => {
            if (menuLeavesFocus.current) return false;
            const opener = menuOpener.current;
            if (opener?.isConnected) return opener;
            const cardId = lastMenuCard.current;
            if (cardId) {
              const target = focusForCard(cardId, menuPreferButton.current);
              if (target) return target;
            }
            return false;
          }}
        >
          <CardMenuItems
            items={cardMenuItems}
            handlers={menuHandlers}
            menuCardId={menu?.cardId}
            onAssignOpen={(open) => setAssignOpen(open)}
          />
        </ContextMenuContent>
      ) : null}
    </ContextMenu>
  );
}

function RowName({ card, name }: { card: KanbanCard; name: string }) {
  return (
    <>
      {card.kind === "record" ? (
        <FileText aria-hidden="true" className="size-[13px] shrink-0" />
      ) : null}
      <span className="truncate">{name}</span>
    </>
  );
}

function Gap() {
  return (
    <>
      <div aria-hidden="true" className="bg-card sticky left-0 z-[3] h-3" />
      <div aria-hidden="true" className="h-3" />
    </>
  );
}
