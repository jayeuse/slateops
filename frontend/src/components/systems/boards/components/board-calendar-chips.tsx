"use client";

import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { MoreHorizontal, Repeat } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { shouldUseNativeContextMenu } from "@/lib/context-menu-guard";
import { formatWorkspaceDate, type WorkspaceRegion } from "@/lib/date-time";
import type { BoardEvent } from "../adapters/board-events-api";
import { compactTime, type CalendarItem } from "../domain/calendar-items";
import { shortMenuTitle } from "../domain/card-menu";
import {
  emptyDayMenu,
  eventMenu,
  type EventMenuItem,
} from "../domain/event-menu";
import type { CardTab } from "../domain/kanban";
import { SKELETON_CALENDAR_ID } from "./board-loading-skeletons";

/**
 * The calendar's marks (BR53, BR54): a timed event is ink on a 3px rule in
 * its calendar's color; an all-day event is a tinted pill; a record source is
 * outlined; a due card is dashed with "Due" first. Titles stay in ink. The
 * calendar's name is in every item's accessible name and tooltip (the Name
 * Beside Color exception for month cells, DESIGN.md).
 */

export type CalendarInfo = {
  id: string;
  name: string;
  color: string;
};

export type OpenCalendarItem = (
  item: CalendarItem,
  anchor: HTMLElement,
) => void;

export type ResolvedCalendarEvent = {
  item: CalendarItem;
  event: BoardEvent;
  boardActive: boolean;
  canWrite: boolean;
  canManage: boolean;
  viewerId: string | null;
  hasKanbanStages: boolean | null;
  pending: boolean;
  hasDraft: boolean;
};

type CalendarEventMenuState = {
  openKey: string | null;
  isOpen: boolean;
  canShow: (item: CalendarItem) => boolean;
  onOpen: (item: CalendarItem, opener: HTMLElement) => void;
  registerPopover: (close: () => HTMLElement | null) => () => void;
};

const CalendarEventMenuContext = createContext<CalendarEventMenuState | null>(
  null,
);

export function useCalendarEventMenu() {
  return useContext(CalendarEventMenuContext);
}

function EventOptionText({
  label,
  reason,
  reasonId,
}: {
  label: string;
  reason: string | null;
  reasonId?: string;
}) {
  return (
    <span className="flex min-w-0 flex-col">
      <span>{label}</span>
      {reason ? (
        <span
          id={reasonId}
          className="text-muted-foreground text-xs font-normal"
        >
          {reason}
        </span>
      ) : null}
    </span>
  );
}

function EventMenuItems({
  items,
  onOpen,
  onEdit,
  onSync,
  onCopyLink,
  onArchive,
}: {
  items: readonly EventMenuItem[];
  onOpen: () => void;
  onEdit: () => void;
  onSync: (target: CardTab) => void;
  onCopyLink: () => void;
  onArchive: () => void;
}) {
  const baseId = useId();
  const listReason = items.find((item) => item.reason)?.reason ?? null;
  const listReasonId = listReason ? `${baseId}-list-reason` : undefined;
  return (
    <>
      {items.map((item) => (
        <Fragment key={item.id}>
          {item.separated ? <ContextMenuSeparator /> : null}
          {item.submenu ? (
            <ContextMenuSub>
              <ContextMenuSubTrigger
                disabled={item.reason !== null}
                aria-label={item.reason ? item.label : undefined}
                aria-describedby={item.reason ? listReasonId : undefined}
                className={
                  item.reason ? "data-disabled:opacity-100" : undefined
                }
              >
                {item.label}
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className="slim-ui min-w-44">
                <ContextMenuGroup>
                  {item.submenu.options.map((option, index) => {
                    const reasonId = option.reason
                      ? `${baseId}-sync-${index}-reason`
                      : undefined;
                    return (
                      <ContextMenuItem
                        key={option.id}
                        disabled={option.reason !== null}
                        aria-label={option.label}
                        aria-describedby={reasonId}
                        className={
                          option.reason
                            ? "data-disabled:opacity-100"
                            : undefined
                        }
                        onClick={() => onSync(option.id)}
                      >
                        <EventOptionText
                          label={option.label}
                          reason={option.reason}
                          reasonId={reasonId}
                        />
                      </ContextMenuItem>
                    );
                  })}
                </ContextMenuGroup>
              </ContextMenuSubContent>
            </ContextMenuSub>
          ) : (
            <ContextMenuItem
              disabled={item.reason !== null}
              aria-label={item.reason ? item.label : undefined}
              aria-describedby={item.reason ? listReasonId : undefined}
              className={item.reason ? "data-disabled:opacity-100" : undefined}
              onClick={() => {
                if (item.id === "open") onOpen();
                else if (item.id === "edit") onEdit();
                else if (item.id === "copy-link") onCopyLink();
                else if (item.id === "archive") onArchive();
              }}
            >
              {item.label}
            </ContextMenuItem>
          )}
        </Fragment>
      ))}
      {listReason ? (
        <p
          id={listReasonId}
          className="text-muted-foreground px-2 py-1 text-xs font-normal"
        >
          {listReason}
        </p>
      ) : null}
    </>
  );
}

/**
 * One menu container for a calendar's events and empty days (N17 menus 4 and 7).
 * Looks up the live event on each render so a live change updates or closes
 * the menu and never acts on a different item.
 */
export function CalendarMenuFrame({
  resolveByKey,
  canCreateOnDay,
  fallbackFocusRef,
  removedKey,
  removalDialogOpen = false,
  eventsReady = true,
  onRemovedHandled,
  onMenuBoardChange,
  onOpenEvent,
  onEditEvent,
  onSyncEvent,
  onCopyEventLink,
  onArchiveEvent,
  onNewEventOnDay,
  children,
}: {
  resolveByKey: (key: string) => ResolvedCalendarEvent | null;
  canCreateOnDay: boolean;
  fallbackFocusRef: RefObject<HTMLElement | null>;
  removedKey: string | null;
  removalDialogOpen?: boolean;
  eventsReady?: boolean;
  onRemovedHandled: () => void;
  onMenuBoardChange: (boardId: string | null) => void;
  onOpenEvent: (item: CalendarItem, opener: HTMLElement) => void;
  onEditEvent: (event: BoardEvent) => void;
  onSyncEvent: (event: BoardEvent, target: CardTab) => void;
  onCopyEventLink: (event: BoardEvent) => void;
  onArchiveEvent: (event: BoardEvent) => void;
  onNewEventOnDay: (date: string) => void;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState<
    | {
        kind: "event";
        key: string;
        boardId: string;
        anchor: HTMLElement | null;
      }
    | { kind: "day"; date: string; anchor: HTMLElement | null }
    | null
  >(null);
  const menuCandidate = useRef<
    | {
        kind: "event";
        key: string;
        boardId: string;
        opener: HTMLElement | null;
      }
    | { kind: "day"; date: string; opener: HTMLElement | null }
    | null
  >(null);
  const menuOpener = useRef<HTMLElement | null>(null);
  const menuPreferButton = useRef(false);
  const menuLeavesFocus = useRef(false);
  const menuNeighbors = useRef<{
    nextKey: string | null;
    prevKey: string | null;
  }>({
    nextKey: null,
    prevKey: null,
  });
  const lastMenuKey = useRef<string | null>(null);
  const closePopoverRef = useRef<(() => HTMLElement | null) | null>(null);

  const resolved = menu?.kind === "event" ? resolveByKey(menu.key) : null;
  const eventItems = resolved
    ? eventMenu({
        event: resolved.event,
        boardActive: resolved.boardActive,
        canWrite: resolved.canWrite,
        canManage: resolved.canManage,
        viewerId: resolved.viewerId,
        hasKanbanStages: resolved.hasKanbanStages,
        pending: resolved.pending,
        hasDraft: resolved.hasDraft,
        surface: "calendar",
      })
    : [];
  const dayItem =
    menu?.kind === "day" && canCreateOnDay
      ? (emptyDayMenu(true)[0] ?? null)
      : null;
  const menuOpen =
    menu !== null &&
    (menu.kind === "event"
      ? resolved !== null && eventItems.length > 0
      : dayItem !== null);

  useEffect(() => {
    onMenuBoardChange(menuOpen && menu?.kind === "event" ? menu.boardId : null);
  }, [menu, menuOpen, onMenuBoardChange]);

  const captureNeighbors = (key: string) => {
    const scope = containerRef.current;
    if (!scope) return { nextKey: null, prevKey: null };
    const seen: string[] = [];
    for (const node of scope.querySelectorAll<HTMLElement>(
      '[data-calendar-item="event"][data-calendar-key]',
    )) {
      const value = node.dataset.calendarKey;
      if (value && !seen.includes(value)) seen.push(value);
    }
    const index = seen.indexOf(key);
    if (index < 0) return { nextKey: null, prevKey: null };
    return {
      nextKey: seen[index + 1] ?? null,
      prevKey: seen[index - 1] ?? null,
    };
  };

  const focusForKey = (key: string, preferButton: boolean) => {
    const scope = containerRef.current;
    if (!scope) return null;
    const escaped = CSS.escape(key);
    const opener = scope.querySelector<HTMLElement>(
      `[data-event-menu-opener="${escaped}"]`,
    );
    const item = scope.querySelector<HTMLElement>(
      `button[data-calendar-key="${escaped}"]`,
    );
    return preferButton ? (opener ?? item) : (item ?? opener);
  };

  const moveFocusAfterRemoval = () => {
    const active = document.activeElement;
    const inMenu =
      active instanceof Element && active.closest('[role="menu"]') !== null;
    const inAlertDialog =
      active instanceof Element &&
      active.closest('[role="alertdialog"]') !== null;
    if (active !== document.body && !inMenu && !inAlertDialog) return;
    const { nextKey, prevKey } = menuNeighbors.current;
    const target =
      (nextKey ? focusForKey(nextKey, menuPreferButton.current) : null) ??
      (prevKey ? focusForKey(prevKey, menuPreferButton.current) : null) ??
      containerRef.current?.querySelector<HTMLElement>(
        '[data-event-menu-opener], button[data-calendar-item="event"][data-calendar-key], button[data-calendar-key]',
      ) ??
      (fallbackFocusRef.current?.isConnected ? fallbackFocusRef.current : null);
    target?.focus();
  };

  // A live update that removes the event or drops its actions closes the menu
  // and keeps focus off document.body once React has drawn the new grid.
  useEffect(() => {
    if (menu === null || menuOpen) return;
    setMenu(null);
    menuCandidate.current = null;
    if (menu.kind === "event") {
      const active = document.activeElement;
      const inMenu =
        active instanceof Element && active.closest('[role="menu"]') !== null;
      if (active !== document.body && !inMenu) return;
      const opener = menuOpener.current;
      if (opener?.isConnected) {
        opener.focus();
        return;
      }
      moveFocusAfterRemoval();
    }
  });

  useEffect(() => {
    if (!removedKey || removalDialogOpen || !eventsReady) return;
    if (
      containerRef.current?.querySelector(
        `[data-calendar-key="${CSS.escape(removedKey)}"]`,
      )
    )
      return;
    onRemovedHandled();
    moveFocusAfterRemoval();
  });

  const openEventMenu = (
    item: CalendarItem,
    opener: HTMLElement | null,
    anchor: HTMLElement | null,
    preferButton: boolean,
  ) => {
    const hit = resolveByKey(item.key);
    if (!hit) return;
    menuCandidate.current = null;
    menuOpener.current = opener;
    menuPreferButton.current = preferButton;
    menuLeavesFocus.current = false;
    menuNeighbors.current = captureNeighbors(item.key);
    lastMenuKey.current = item.key;
    setMenu({
      kind: "event",
      key: item.key,
      boardId: hit.event.boardId,
      anchor,
    });
  };

  const onContextMenuCapture = (event: MouseEvent<HTMLDivElement>) => {
    const native = event.nativeEvent;
    const touch = "pointerType" in native && native.pointerType === "touch";
    if (touch || shouldUseNativeContextMenu(event)) {
      event.stopPropagation();
      menuCandidate.current = null;
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    // Check calendar items before empty days so a chip never opens New event.
    const itemElement = target?.closest<HTMLElement>("[data-calendar-item]");
    if (itemElement) {
      const key = itemElement.dataset.calendarKey ?? null;
      const hit =
        itemElement.dataset.calendarItem === "event" && key
          ? resolveByKey(key)
          : null;
      if (!hit || !key) {
        menuCandidate.current = null;
        event.stopPropagation();
        return;
      }
      const opener =
        target?.closest<HTMLElement>("[data-event-menu-opener]") ??
        (itemElement instanceof HTMLButtonElement
          ? itemElement
          : itemElement.querySelector<HTMLElement>(
              `button[data-calendar-key="${CSS.escape(key)}"]`,
            ));
      const preferButton =
        opener?.hasAttribute("data-event-menu-opener") ?? false;
      menuCandidate.current = {
        kind: "event",
        key,
        boardId: hit.event.boardId,
        opener,
      };
      menuOpener.current = opener;
      menuPreferButton.current = preferButton;
      menuLeavesFocus.current = false;
      menuNeighbors.current = captureNeighbors(key);
      lastMenuKey.current = key;
      return;
    }
    const dayElement = target?.closest<HTMLElement>(
      "[data-calendar-day], [data-month-day]",
    );
    const date =
      dayElement?.dataset.calendarDay ?? dayElement?.dataset.monthDay ?? null;
    if (date && canCreateOnDay) {
      const opener = dayElement ?? null;
      menuCandidate.current = {
        kind: "day",
        date,
        opener,
      };
      menuOpener.current = opener;
      menuPreferButton.current = false;
      menuLeavesFocus.current = false;
      lastMenuKey.current = null;
      return;
    }
    menuCandidate.current = null;
    event.stopPropagation();
  };

  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
      return;
    const target = event.target instanceof Element ? event.target : null;
    const itemElement = target?.closest<HTMLElement>("[data-calendar-item]");
    if (itemElement) {
      const key = itemElement.dataset.calendarKey ?? null;
      const hit =
        itemElement.dataset.calendarItem === "event" && key
          ? resolveByKey(key)
          : null;
      if (!hit || !key) return;
      event.preventDefault();
      const opener =
        target?.closest<HTMLElement>("[data-event-menu-opener]") ??
        (target instanceof HTMLElement ? target : null) ??
        itemElement;
      openEventMenu(
        hit.item,
        opener,
        opener,
        opener.hasAttribute("data-event-menu-opener"),
      );
      return;
    }
    const dayElement = target?.closest<HTMLElement>("[data-month-day]");
    const date = dayElement?.dataset.monthDay ?? null;
    if (date && canCreateOnDay) {
      event.preventDefault();
      const opener = dayElement ?? null;
      menuCandidate.current = null;
      menuOpener.current = opener;
      menuPreferButton.current = false;
      menuLeavesFocus.current = false;
      lastMenuKey.current = null;
      setMenu({ kind: "day", date, anchor: opener });
    }
  };

  const dismissPopover = () => {
    const opener = closePopoverRef.current?.() ?? null;
    if (opener) menuOpener.current = opener;
    return opener;
  };

  const contextValue: CalendarEventMenuState = {
    openKey: menu?.kind === "event" ? menu.key : null,
    isOpen: menuOpen,
    canShow: (item) => resolveByKey(item.key) !== null,
    onOpen: (item, opener) => openEventMenu(item, opener, opener, true),
    registerPopover: (close) => {
      closePopoverRef.current = close;
      return () => {
        if (closePopoverRef.current === close) closePopoverRef.current = null;
      };
    },
  };

  return (
    <CalendarEventMenuContext.Provider value={contextValue}>
      <ContextMenu
        open={menuOpen}
        onOpenChange={(open) => {
          if (!open) {
            menuCandidate.current = null;
            setMenu(null);
            return;
          }
          const candidate = menuCandidate.current;
          menuCandidate.current = null;
          if (!candidate) return;
          menuLeavesFocus.current = false;
          if (candidate.kind === "event")
            setMenu({
              kind: "event",
              key: candidate.key,
              boardId: candidate.boardId,
              anchor: null,
            });
          else
            setMenu({
              kind: "day",
              date: candidate.date,
              anchor: null,
            });
        }}
      >
        <ContextMenuTrigger
          ref={containerRef}
          render={<div />}
          className="flex min-w-0 flex-col gap-3 select-text xl:min-h-0 xl:flex-1"
          onPointerDownCapture={(event) => {
            if (event.ctrlKey) event.stopPropagation();
          }}
          onContextMenuCapture={onContextMenuCapture}
          onKeyDownCapture={onKeyDownCapture}
          onTouchStartCapture={(event) => event.stopPropagation()}
        >
          {children}
        </ContextMenuTrigger>
        {menuOpen ? (
          <ContextMenuContent
            anchor={menu?.anchor ?? undefined}
            aria-label={
              resolved
                ? `Event actions for ${shortMenuTitle(resolved.event.title)}`
                : menu?.kind === "day"
                  ? "Day actions"
                  : undefined
            }
            className="slim-ui min-w-52"
            finalFocus={() => {
              if (menuLeavesFocus.current) return false;
              const opener = menuOpener.current;
              if (opener?.isConnected) return opener;
              const key = lastMenuKey.current;
              if (key) {
                const target = focusForKey(key, menuPreferButton.current);
                if (target) return target;
              }
              return fallbackFocusRef.current?.isConnected
                ? fallbackFocusRef.current
                : false;
            }}
          >
            {resolved ? (
              <EventMenuItems
                items={eventItems}
                onOpen={() => {
                  const popoverOpener = dismissPopover();
                  const opener =
                    popoverOpener ??
                    (menuOpener.current?.isConnected
                      ? menuOpener.current
                      : (fallbackFocusRef.current ?? document.body));
                  menuLeavesFocus.current = true;
                  onOpenEvent(resolved.item, opener);
                }}
                onEdit={() => {
                  dismissPopover();
                  menuLeavesFocus.current = true;
                  onEditEvent(resolved.event);
                }}
                onSync={(target) => {
                  onSyncEvent(resolved.event, target);
                }}
                onCopyLink={() => {
                  onCopyEventLink(resolved.event);
                }}
                onArchive={() => {
                  dismissPopover();
                  menuLeavesFocus.current = true;
                  menuNeighbors.current = captureNeighbors(resolved.item.key);
                  onArchiveEvent(resolved.event);
                }}
              />
            ) : dayItem && menu?.kind === "day" ? (
              <ContextMenuItem
                onClick={() => {
                  menuLeavesFocus.current = true;
                  onNewEventOnDay(menu.date);
                }}
              >
                {dayItem.label}
              </ContextMenuItem>
            ) : null}
          </ContextMenuContent>
        ) : null}
      </ContextMenu>
    </CalendarEventMenuContext.Provider>
  );
}

export function colorStyle(color: string): CSSProperties {
  return { "--cal": color } as CSSProperties;
}

export function dayLabel(date: string, region: WorkspaceRegion): string {
  return formatWorkspaceDate(date, region, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** "9am–10am", "All day", "All day · to Nov 20", or "Due". */
export function itemWhen(
  item: CalendarItem,
  region: WorkspaceRegion,
  date?: string,
): string {
  if (item.kind === "due") return "Due";
  if (item.allDay)
    return item.endDate > item.startDate && item.endDate !== date
      ? `All day · to ${formatWorkspaceDate(item.endDate, region, { month: "short", day: "numeric" })}`
      : "All day";
  const start = compactTime(item.startMinute ?? 0, region);
  if (item.kind === "source") return start;
  return `${start}–${compactTime(item.endMinute ?? 0, region)}`;
}

export function itemAccessibleName(
  item: CalendarItem,
  calendar: CalendarInfo | undefined,
  region: WorkspaceRegion,
): string {
  const when =
    item.kind === "due"
      ? "due"
      : item.allDay
        ? "all day"
        : compactTime(item.startMinute ?? 0, region);
  return [
    item.kind === "due" ? `Due: ${item.title}` : item.title,
    calendar?.name ?? "Calendar",
    dayLabel(item.startDate, region),
    when,
  ].join(", ");
}

const chipBase =
  "relative flex min-w-0 cursor-pointer items-start gap-1 overflow-hidden rounded-sm text-left text-xs leading-4 text-foreground outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus)]";

/**
 * A mark's look. Hover tints it: `hover:` on the control itself (Week
 * blocks), `group-hover:` on a chip's inner mark. Class names are written
 * out whole, so Tailwind finds them.
 */
const HOVER = {
  bar: {
    self: "hover:bg-[color-mix(in_oklab,var(--cal)_42%,var(--card))]",
    group: "group-hover:bg-[color-mix(in_oklab,var(--cal)_42%,var(--card))]",
  },
  outlined: {
    self: "hover:bg-[color-mix(in_oklab,var(--cal)_10%,var(--card))]",
    group: "group-hover:bg-[color-mix(in_oklab,var(--cal)_10%,var(--card))]",
  },
  ruled: { self: "hover:bg-tint-hover", group: "group-hover:bg-tint-hover" },
} as const;

function markClass(
  item: CalendarItem,
  bar: boolean,
  hover: "self" | "group",
  wraps = false,
): string {
  if (bar)
    return cn(
      "items-center bg-[color-mix(in_oklab,var(--cal)_32%,var(--card))] px-2 font-medium",
      // A pill that wraps to two lines keeps a softer corner.
      wraps ? "rounded-lg" : "rounded-full",
      HOVER.bar[hover],
    );
  if (item.kind === "source")
    return cn(
      "rounded-sm px-2 py-0 ring-1 ring-[var(--cal)] ring-inset",
      HOVER.outlined[hover],
    );
  if (item.kind === "due")
    return cn(
      "rounded-sm border border-dashed border-[var(--cal)] px-2 py-px",
      HOVER.outlined[hover],
    );
  return cn(
    "rounded-sm py-0 pr-1 pl-2 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-[var(--cal)]",
    HOVER.ruled[hover],
  );
}

export function chipClass(item: CalendarItem, bar: boolean): string {
  return cn(chipBase, markClass(item, bar, "self"));
}

/**
 * One item in a month cell, the week's all-day row, or a day popover. The
 * button is the 24px target per line (WCAG 2.5.8); the mark inside it is
 * drawn 2px in from top and bottom, so stacked chips keep a gap.
 */
export function CalendarChip({
  item,
  calendar,
  region,
  bar = false,
  lines = 1,
  showTime = true,
  continuesBefore = false,
  continuesAfter = false,
  className,
  style,
  onOpen,
}: {
  item: CalendarItem;
  calendar: CalendarInfo | undefined;
  region: WorkspaceRegion;
  bar?: boolean;
  lines?: 1 | 2;
  showTime?: boolean;
  /** A bar that runs on from the previous or into the next week. */
  continuesBefore?: boolean;
  continuesAfter?: boolean;
  className?: string;
  style?: CSSProperties;
  onOpen: OpenCalendarItem;
}) {
  const time =
    showTime && !item.allDay && item.startMinute !== null
      ? compactTime(item.startMinute, region)
      : null;
  return (
    <button
      type="button"
      data-calendar-item={item.kind}
      data-calendar-key={item.key}
      aria-label={itemAccessibleName(item, calendar, region)}
      title={`${item.kind === "due" ? "Due: " : ""}${item.title} · ${calendar?.name ?? ""}`}
      className={cn(
        "group text-foreground relative flex min-h-6 min-w-0 cursor-pointer rounded-sm py-1 text-left text-xs leading-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus)]",
        className,
      )}
      style={{ ...colorStyle(calendar?.color ?? "var(--ink-muted)"), ...style }}
      onClick={(event: MouseEvent<HTMLButtonElement>) =>
        onOpen(item, event.currentTarget)
      }
    >
      <span
        className={cn(
          "relative flex min-w-0 flex-1 items-start gap-1 overflow-hidden",
          markClass(item, bar, "group", lines === 2),
          continuesBefore && "rounded-l-none",
          continuesAfter && "rounded-r-none",
        )}
      >
        <span
          className={cn(
            "min-w-0 flex-1",
            lines === 2 ? "line-clamp-2 break-words" : "truncate",
          )}
        >
          {/* The time starts line 1 inside the title, so line 2 takes the
              chip's whole width (BR55). */}
          {time ? (
            <span className="text-muted-foreground tabular-nums">{time} </span>
          ) : null}
          {item.kind === "due" ? (
            <span className="text-muted-foreground">Due </span>
          ) : null}
          {item.title}
        </span>
      </span>
    </button>
  );
}

/**
 * A calendar loading bar: the chip's box with a bar where the title goes.
 * Non-interactive (a span, never a button): skeleton items open nothing.
 */
export function SkeletonCalendarChip({
  bar = false,
  lines = 1,
  continuesBefore = false,
  continuesAfter = false,
  className,
  style,
}: {
  bar?: boolean;
  lines?: 1 | 2;
  /** A bar that runs on from the previous or into the next week. */
  continuesBefore?: boolean;
  continuesAfter?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <span
      aria-hidden="true"
      style={style}
      className={cn(
        "relative flex min-h-6 min-w-0 items-start gap-1 overflow-hidden rounded-sm py-1 text-xs leading-4",
        className,
      )}
    >
      <span
        className={cn(
          "relative flex min-w-0 flex-1 items-start gap-1 overflow-hidden",
          bar ? "items-center rounded-full px-2" : "rounded-sm py-0 pr-1 pl-2",
          lines === 2 && "min-h-10",
          continuesBefore && "rounded-l-none",
          continuesAfter && "rounded-r-none",
        )}
      >
        <Skeleton className="h-4 w-full" />
      </span>
    </span>
  );
}

/** A square swatch in the calendar's color; outlined for record sources. */
export function CalendarSwatch({
  color,
  outlined = false,
  className,
}: {
  color: string;
  outlined?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      style={colorStyle(color)}
      className={cn(
        "inline-block size-2.5 shrink-0 rounded-xs",
        outlined
          ? "ring-[1.5px] ring-[var(--cal)] ring-inset"
          : "bg-[var(--cal)]",
        className,
      )}
    />
  );
}

/**
 * A 40px row (56px on phones) for Upcoming and a day's list: the time, the
 * title beside its calendar's swatch, then the calendar, location and repeat.
 */
export function CalendarRow({
  item,
  calendar,
  region,
  date,
  onOpen,
}: {
  item: CalendarItem;
  calendar: CalendarInfo | undefined;
  region: WorkspaceRegion;
  date: string;
  onOpen: OpenCalendarItem;
}) {
  const menu = useContext(CalendarEventMenuContext);
  if (item.calendarId === SKELETON_CALENDAR_ID)
    return (
      <li aria-hidden="true">
        <div className="grid min-h-14 w-full grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 border-b px-4 py-2 outline-none md:min-h-10 md:grid-cols-[8rem_minmax(0,1fr)_minmax(0,15rem)] md:py-2">
          <span className="text-muted-foreground text-xs tabular-nums">
            <Skeleton className="h-4 w-14" />
          </span>
          <span className="flex min-w-0 items-center gap-2 font-medium">
            <Skeleton className="size-2.5 shrink-0 rounded-xs" />
            <Skeleton className="h-4 w-2/3 min-w-0 flex-1" />
          </span>
          <span className="col-start-2 flex min-w-0 items-center gap-2 text-xs md:col-start-auto">
            <Skeleton className="h-4 w-1/2" />
          </span>
        </div>
      </li>
    );
  const facts: ReactNode[] = [calendar?.name ?? "Calendar"];
  if (item.location) facts.push(item.location);
  const showMenu = menu !== null && menu.canShow(item);
  const menuOpen = menu?.openKey === item.key;
  return (
    <li
      data-cal-row=""
      data-calendar-item={item.kind}
      data-calendar-key={item.key}
      className="flex items-center border-b"
    >
      <button
        type="button"
        data-calendar-item={item.kind}
        data-calendar-key={item.key}
        aria-label={itemAccessibleName(item, calendar, region)}
        onClick={(event) => onOpen(item, event.currentTarget)}
        className="hover:bg-tint-hover focus-visible:outline-ring grid min-h-14 min-w-0 flex-1 grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-4 py-2 text-left outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 md:min-h-10 md:grid-cols-[8rem_minmax(0,1fr)_minmax(0,15rem)] md:py-2"
      >
        <span className="text-muted-foreground text-xs tabular-nums">
          {itemWhen(item, region, date)}
        </span>
        <span className="flex min-w-0 items-center gap-2 font-medium">
          <CalendarSwatch
            color={calendar?.color ?? "var(--ink-muted)"}
            outlined={item.kind !== "event"}
          />
          <span className="truncate">{item.title}</span>
        </span>
        <span className="text-muted-foreground col-start-2 flex min-w-0 items-center gap-2 text-xs md:col-start-auto">
          {facts.map((fact, index) => (
            <span key={index} className="flex min-w-0 items-center gap-2">
              {index > 0 ? <span aria-hidden="true">·</span> : null}
              <span className="truncate">{fact}</span>
            </span>
          ))}
          {item.repeat !== "none" ? (
            <span className="flex shrink-0 items-center gap-1">
              <span aria-hidden="true">·</span>
              <Repeat aria-hidden="true" className="size-3.5" />
              {REPEAT_WORDS[item.repeat]}
            </span>
          ) : null}
        </span>
      </button>
      {showMenu ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Event actions for ${item.title}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          data-event-menu-opener={item.key}
          data-menu-open={menuOpen ? "" : undefined}
          className="mr-2 shrink-0 pointer-coarse:opacity-100 xl:[@media(hover:hover)]:[[data-cal-row]:not(:hover)_&:not(:focus-visible):not([data-menu-open])]:opacity-0"
          onClick={(event) => menu.onOpen(item, event.currentTarget)}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      ) : null}
    </li>
  );
}

export const REPEAT_WORDS = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
} as const;
