"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  authMeOptions,
  invalidatesRecords,
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import { personCardOptions } from "@/components/profile/adapters/profile-queries";
import { encodeTemporaryDefinition } from "../../openview/domain/temporary-view";
import { moduleHref } from "@/components/department-navigation-model";
import { departmentTone } from "@/lib/sandbox/department-tone";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  DEFAULT_OVERLAP,
  PANEL_PAGE_SIZE,
  isAccessLossStatus,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ApiError } from "@/lib/api";
import { reportDone, reportError } from "@/lib/feedback";
import { apiErrorMessage, apiErrorReference } from "@/lib/api-errors";
import { useWorkspaceNavigationRequest } from "@/components/workspace-navigation-guard";
import {
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "@/components/systems/shared/runtime/workspace-identity";
import {
  eventReadRefused,
  listBoardEvents,
  readBoardEvent,
  updateBoardEvent,
  type BoardEvent,
  type BoardEventOccurrencePage,
  type BoardEventPage,
} from "../adapters/board-events-api";
import { boardsKeys } from "../adapters/boards-queries";
import {
  addBoardCalendarSource,
  addMyCalendarSource,
  calendarSourceErrorMessage,
  removeBoardCalendarSource,
  type CalendarSource,
} from "../adapters/board-calendar-sources-api";
import type { DueCard } from "../adapters/board-due-cards-api";
import { readCardSheet } from "../adapters/board-card-sheet-api";
import {
  kanbanKeys,
  kanbanLabelsOptions,
  kanbanStagesOptions,
} from "../adapters/board-kanban-queries";
import {
  uuid,
  type CardSheet,
  type KanbanCard,
} from "../adapters/board-kanban-schemas";
import type { WorkspaceCalendarSettings } from "../../manage/adapters/workspace-api";
import {
  getMyBoardAccess,
  type BoardMyAccess,
} from "../adapters/board-tools-api";
import {
  parseCalendarShow,
  type CalendarShow,
  type CalendarView,
} from "../domain/calendar-dates";
import {
  calendarColor,
  filterCalendarItems,
  occurrenceItems,
  type CalendarItem,
  type CalendarTone,
} from "../domain/calendar-items";
import {
  CARD_TAB_NAMES,
  cardName,
  cardTabs,
  type CardTab,
} from "../domain/kanban";
import { eventCardEditable } from "../domain/card-sheet";
import {
  browserStorage,
  hiddenCalendarsKey,
  readHiddenCalendars,
  writeHiddenCalendars,
} from "../domain/hidden-calendars";
import {
  boardCalendarKeys,
  boardDueCalendarId,
  boardEventsCalendarId,
  boardSourceCalendarId,
  useBoardCalendarSources,
  useBoardCalendarWindow,
} from "../hooks/use-board-calendar-data";
import { useBoardEventEditor } from "../hooks/use-board-event-editor";
import { invalidateBoardEventReads } from "../hooks/use-my-calendar-data";
import { useCalendarPeriod } from "../hooks/use-calendar-period";
import { useBoardEventLifecycle } from "../hooks/use-board-event-lifecycle";
import { useKanbanCommands } from "../hooks/use-kanban-commands";
import { BoardEmpty } from "./ui";
import {
  prepareBoardEventLifecycleAction,
  ServerArchivedBoardEventsDisplay,
} from "./server-backed-board-event-lifecycle";
import {
  boardEventTimeLabel,
  boardOccurrenceTimeLabel,
} from "./server-board-calendar-display";
import { eventLink } from "../domain/event-menu";
import {
  dayLabel,
  CalendarMenuFrame,
  type CalendarInfo,
  type ResolvedCalendarEvent,
} from "./board-calendar-chips";
import { BoardCalendarToolbar } from "./board-calendar-toolbar";
import { CalendarViews, useCalendarEmpty } from "./board-calendar-views";
import { UpcomingGroupList } from "./board-calendar-upcoming";
import {
  MonthGridSkeleton,
  UpcomingListSkeleton,
} from "./board-loading-skeletons";
import {
  CalendarList,
  CalendarsPopover,
  MiniMonth,
  type CalendarListActions,
  type CalendarListRow,
} from "./board-calendar-rail";
import { BoardCalendarSourceDialog } from "./board-calendar-source-dialog";
import { BoardCardDuePopover } from "./board-card-due-popover";
import { KanbanCardSheet } from "./board-card-sheet";
import type { KanbanPerson } from "./board-kanban-card";
import { BoardRemoveItemDialog } from "./board-remove-item-dialog";
import { BoardEventSheet, type EventSheetState } from "./board-event-sheet";
import { BoardEventEditorDialog } from "./board-event-editor-dialog";
import {
  BoardEventLifecycleDialog,
  BoardEventPurgeDialog,
} from "./board-event-lifecycle-dialogs";
import { laterUpcomingGroups } from "../domain/calendar-items";

const desktopQuery = "(min-width: 80rem)";
function subscribeDesktop(notify: () => void) {
  const query = window.matchMedia(desktopQuery);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}

export function canEditBoardEvent(
  event: BoardEvent,
  boardId: string,
  viewerId: string,
  access: BoardMyAccess | null,
  boardActive: boolean,
): boolean {
  return (
    boardActive &&
    access?.edit === true &&
    !event.archived &&
    event.boardId === boardId &&
    (event.authorId === viewerId || access.manage)
  );
}

export type BoardCalendarParams = {
  view?: CalendarView | null;
  show?: CalendarShow | null;
  event?: string | null;
  card?: string | null;
  /** My calendar's card twin: the card's board, so a reload can read it. */
  board?: string | null;
};

/**
 * A board's Calendar tab (P3a): Month, Week, and Upcoming over the board's
 * events, its record sources, and its due cards, with the calendar list, the
 * event sheet, and the event editor. This component owns the event drafts,
 * conflicts, lifecycle, and purge; the views only draw `CalendarItem`s.
 */
export function ServerBackedBoardCalendar({
  boardId,
  calendarName,
  departmentIndex,
  departmentIndexOf,
  refreshKey,
  liveKey,
  workspaceCalendar,
  workspaceDateError,
  workspaceDateReference,
  onRetryWorkspaceDate,
  boardActive = false,
  onDraftStateChange,
  selectedEventId = null,
  selectedCardId = null,
  kanbanHref,
  view: requestedView = null,
  show: requestedShow = null,
  onParams,
  primarySlot = null,
}: {
  /** The page header's place for the tab's one primary (BR6, BR50). */
  primarySlot?: HTMLElement | null;
  boardId: string;
  /** The board's page title, the name of its own calendar. */
  calendarName: string;
  /** The board's department mark; null for Company and project boards. */
  departmentIndex: number | null;
  /** A record source's department mark, from its module's department. */
  departmentIndexOf: (departmentId: string) => number | null;
  refreshKey: number;
  liveKey: number;
  workspaceCalendar: WorkspaceCalendarSettings | undefined;
  workspaceDateError: boolean;
  /** The failed date read's request ID (D1.4). */
  workspaceDateReference?: string;
  onRetryWorkspaceDate: () => void;
  boardActive?: boolean;
  selectedEventId?: string | null;
  selectedCardId?: string | null;
  kanbanHref?: Route;
  view?: string | null;
  show?: string | null;
  /** Calendar address changes: they keep drafts, so they skip the guard. */
  onParams: (params: BoardCalendarParams) => void;
  onDraftStateChange?: (
    boardId: string,
    dirty: boolean,
    pending: boolean,
  ) => void;
}) {
  const viewerId = useVerifiedWorkspaceUserId();
  const suspended = useWorkspaceInteractionSuspended();
  const queryClient = useQueryClient();
  const identityQuery = useQuery(authMeOptions());
  const isPurgeAdmin =
    identityQuery.isSuccess &&
    identityQuery.data.id === viewerId &&
    identityQuery.data.role === "admin" &&
    !suspended;
  // Closing the event sheet returns focus to the chip or row that opened
  // it; a sheet opened from an `?event=` link returns it to Today.
  const sheetOpener = useRef<HTMLElement | null>(null);
  const sheetReturn = useRef<HTMLElement | null>(null);
  const [selectedRetry, setSelectedRetry] = useState(0);
  const selectedKey = `${viewerId}:${boardId}:${selectedEventId}:${refreshKey}:${selectedRetry}`;
  const [selectedDetail, setSelectedDetail] = useState<{
    key: string;
    event: BoardEvent | null;
    error: string | null;
    refused: boolean;
    reference?: string;
  } | null>(null);
  const period = useCalendarPeriod({ workspaceCalendar, requestedView });
  const {
    today: workspaceToday,
    displayRegion,
    region,
    view,
    wide,
    days,
    title,
    anchorDate,
  } = period;
  const [search, setSearch] = useState("");
  const [hiddenState, setHiddenState] = useState<{
    key: string;
    ids: string[];
  } | null>(null);
  const [selectedOccurrence, setSelectedOccurrence] = useState<string | null>(
    null,
  );
  const [dueCard, setDueCard] = useState<{
    card: DueCard;
    anchor: HTMLElement;
  } | null>(null);
  const [removingCardId, setRemovingCardId] = useState<string | null>(null);
  const [removingEvent, setRemovingEvent] = useState<BoardEvent | null>(null);
  const [menuEventBoardId, setMenuEventBoardId] = useState<string | null>(null);
  const [syncingEventId, setSyncingEventId] = useState<string | null>(null);
  const syncingEventRef = useRef(false);
  const [removedEventKey, setRemovedEventKey] = useState<string | null>(null);
  const [removalDialogClosing, setRemovalDialogClosing] = useState(false);
  const removalFocusHandledRef = useRef(false);
  const lastArchivedEventRef = useRef<{ eventId: string; key: string } | null>(
    null,
  );
  const [laterVersion, setLaterVersion] = useState(0);
  const [laterWindows, setLaterWindows] = useState<
    ReadonlyMap<string, BoardEventOccurrencePage>
  >(() => new Map());
  const reportLaterWindow = useCallback(
    (key: string, page: BoardEventOccurrencePage | null) => {
      setLaterWindows((current) => {
        if (page === null) {
          if (!current.has(key)) return current;
          const next = new Map(current);
          next.delete(key);
          return next;
        }
        if (current.get(key) === page) return current;
        const next = new Map(current);
        next.set(key, page);
        return next;
      });
    },
    [],
  );
  const cardCommands = useKanbanCommands(boardId);
  const [sourceDialogOpen, setSourceDialogOpen] = useState(false);
  const [sourceToRemove, setSourceToRemove] = useState<CalendarSource | null>(
    null,
  );
  // Remove source runs: its button reads "Removing…" (TASK-0061 rule 4).
  const [removingSource, setRemovingSource] = useState(false);
  const [access, setAccess] = useState<{
    key: string;
    status: "loading" | "ready" | "denied" | "error";
    value: BoardMyAccess | null;
    reference?: string;
  } | null>(null);
  const [accessVersion, setAccessVersion] = useState(0);
  const [blockedBoardId, setBlockedBoardId] = useState<string | null>(null);
  const calendarWindow = period.window;
  const hiddenKey = viewerId ? hiddenCalendarsKey(viewerId, boardId) : null;
  const hidden = new Set(
    hiddenState && hiddenState.key === hiddenKey
      ? hiddenState.ids
      : hiddenKey
        ? readHiddenCalendars(browserStorage, hiddenKey)
        : [],
  );
  const sourcesQuery = useBoardCalendarSources(boardId);
  const sources = sourcesQuery.data ?? [];
  const data = useBoardCalendarWindow({
    boardId,
    window: calendarWindow,
    search,
    liveKey,
    sources,
    hidden,
    dueCards: true,
  });
  const { state, retry, invalidate } = data.events;
  const selectedCalendarDate = period.newEventDate;
  const invalidateRef = useRef(invalidate);
  function invalidateEventViews() {
    invalidateRef.current();
    setLaterVersion((value) => value + 1);
    invalidateBoardEventReads(queryClient, boardId);
  }
  const accessKey = `${boardId}:${refreshKey}:${boardActive}:${isPurgeAdmin}:${accessVersion}`;
  // A re-check keeps this Board's last confirmed access, so open menus and
  // editors stay mounted; a denial or failure still clears it.
  const currentAccess =
    access?.key.startsWith(`${boardId}:`) &&
    (access.status === "ready" || access.status === "loading")
      ? access.value
      : null;
  const accessDenied = blockedBoardId === boardId;
  const currentSelectedDetail =
    selectedDetail?.key === selectedKey && !accessDenied
      ? selectedDetail
      : null;
  const selectedEvent = currentSelectedDetail?.event ?? null;
  const accessFailed = access?.key === accessKey && access.status === "error";
  const calendarPage = accessDenied ? null : state.data;
  const seenOccurrenceIds = new Set(
    (calendarPage?.items ?? []).map((item) => item.id),
  );
  const laterOccurrences: BoardEventOccurrencePage["items"] = [];
  for (const page of laterWindows.values()) {
    for (const entry of page.items) {
      if (seenOccurrenceIds.has(entry.id)) continue;
      seenOccurrenceIds.add(entry.id);
      laterOccurrences.push(entry);
    }
  }
  const lifecycleCalendarPage: BoardEventOccurrencePage | null = calendarPage
    ? laterOccurrences.length > 0
      ? {
          ...calendarPage,
          items: [...calendarPage.items, ...laterOccurrences],
        }
      : calendarPage
    : null;
  const canEdit = boardActive && currentAccess?.edit === true;
  const canManage =
    boardActive && currentAccess?.manage === true && !accessDenied;
  const canBrowseArchived =
    !accessDenied &&
    currentAccess?.manage === true &&
    (boardActive || isPurgeAdmin);
  const show = parseCalendarShow(requestedShow, {
    mine: canEdit,
    archived: canBrowseArchived,
  });
  // The event draft and the event lifecycle each have one owner.
  const editor = useBoardEventEditor({
    boardId,
    viewerId,
    boardActive,
    liveKey,
    canEdit,
    calendarPage,
    eventsState: state,
    retry,
    invalidate,
    onSaved: (savedId) => {
      // After Create or Save, the event sheet opens on it (BR21).
      invalidateBoardEventReads(queryClient, boardId);
      setSelectedOccurrence(null);
      onParams({ event: savedId });
      setAccessVersion((value) => value + 1);
    },
    onAccessDenied: (recheck) => {
      setBlockedBoardId(boardId);
      setAccess({ key: accessKey, status: "denied", value: null });
      if (recheck) setAccessVersion((value) => value + 1);
    },
  });
  const [archivedDenied, setArchivedDenied] = useState<ApiError | null>(null);
  const [archivedFocusId, setArchivedFocusId] = useState<string | null>(null);
  const [archivedReset, setArchivedReset] = useState(0);
  const [archivedScrollElement, setArchivedScrollElement] =
    useState<HTMLDivElement | null>(null);
  const archivedDesktop = useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(desktopQuery).matches,
    () => true,
  );
  const archivedTopRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    setArchivedDenied(null);
    setArchivedFocusId(null);
    setArchivedReset((value) => value + 1);
  }, [boardId]);
  const archivedEnabled =
    show === "archived" &&
    canBrowseArchived &&
    !suspended &&
    archivedDenied === null;
  const archivedQuery = useQuery({
    queryKey: boardsKeys.archivedEvents(boardId),
    queryFn: ({ signal }) =>
      listBoardEvents(boardId, {
        archived: "archived",
        limit: PANEL_PAGE_SIZE,
        offset: 0,
        sortBy: "title",
        sortOrder: "asc",
        signal,
      }),
    enabled: archivedEnabled,
    staleTime: 0,
  });
  const archivedFirstPage = useMemo<InfinitePage<BoardEvent> | null>(() => {
    if (!archivedQuery.data) return null;
    const p = archivedQuery.data.pagination;
    return {
      items: archivedQuery.data.items,
      hasMore: p.hasMore,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.totalIsCapped,
    };
  }, [archivedQuery.data]);
  const loadArchivedPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<BoardEvent>> => {
      const next = await listBoardEvents(boardId, {
        archived: "archived",
        limit: PANEL_PAGE_SIZE,
        offset,
        sortBy: "title",
        sortOrder: "asc",
        signal,
      });
      const p = next.pagination;
      return {
        items: next.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    },
    [boardId],
  );
  const refreshArchived = useCallback(async () => {
    const result = await archivedQuery.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [archivedQuery]);
  const archivedAccessLost = (error: ApiError) => {
    setArchivedDenied(error);
    recordListDenial(
      queryClient,
      [
        error.status === 404
          ? boardsKeys.archivedEvents(boardId)
          : boardsKeys.archivedEventsAll,
      ],
      error,
    );
    setBlockedBoardId(boardId);
    editor.dropDraft();
    setAccessVersion((value) => value + 1);
    invalidateEventViews();
  };
  const archivedList = useInfiniteList<BoardEvent>({
    resetKey: `${boardId}:${archivedReset}`,
    firstPage: archivedFirstPage,
    firstPageError: archivedQuery.error ?? archivedDenied,
    readAt: readStamp(archivedQuery),
    getId: (event) => event.id,
    loadPage: loadArchivedPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "Could not load archived events. Try again.",
    onRefresh: refreshArchived,
    onAccessLost: archivedAccessLost,
    scrollElement: archivedDesktop ? archivedScrollElement : null,
    enabled: archivedEnabled,
    onFocusItem: (id) => setArchivedFocusId(id),
    focusTopRef: archivedTopRef,
  });
  const archivedNotifyRef = useRef(archivedList.notifyUpdate);
  const lastArchivedLiveKeyRef = useRef(liveKey);
  useEffect(() => {
    archivedNotifyRef.current = archivedList.notifyUpdate;
  });
  useEffect(() => {
    if (lastArchivedLiveKeyRef.current === liveKey) return;
    lastArchivedLiveKeyRef.current = liveKey;
    void archivedNotifyRef.current({ ownable: true });
  }, [liveKey]);
  const activeArchivedError =
    archivedDenied ?? archivedList.accessLost ?? archivedQuery.error;
  const archivedRefused =
    archivedDenied !== null ||
    archivedList.accessLost !== null ||
    (activeArchivedError instanceof ApiError &&
      isAccessLossStatus(activeArchivedError.status));
  const archivedPage: BoardEventPage | null =
    canBrowseArchived && !archivedRefused && archivedFirstPage
      ? {
          items: archivedList.items,
          boardRevision: archivedQuery.data?.boardRevision ?? 0,
          pagination: {
            limit: PANEL_PAGE_SIZE,
            offset: 0,
            count: archivedList.items.length,
            total: archivedList.total ?? archivedList.items.length,
            hasMore: archivedList.hasMore,
            totalIsCapped: archivedList.totalIsCapped,
          },
        }
      : null;
  const archivedError = archivedRefused
    ? "Archived events are unavailable. Ask a board manager to check your access."
    : !archivedFirstPage && archivedQuery.isError
      ? "Could not load archived events. Try again."
      : null;
  const archivedLoading =
    archivedEnabled && !archivedFirstPage && archivedQuery.isPending;
  const archivedRetry = () => {
    setArchivedDenied(null);
    void archivedQuery.refetch({ cancelRefetch: false });
  };
  const refreshArchivedOwn = () => {
    if (archivedEnabled) {
      void archivedList.refresh({ own: true });
      return;
    }
    setArchivedReset((value) => value + 1);
    void archivedQuery.refetch({ cancelRefetch: false });
  };
  const activeDraft = editor.activeDraft;
  const lifecycle = useBoardEventLifecycle({
    boardId,
    viewerId,
    boardActive,
    refreshKey,
    show,
    isPurgeAdmin,
    accessDenied,
    currentAccess,
    canManage,
    canBrowseArchived,
    calendarPage: lifecycleCalendarPage,
    archivedPage,
    refreshArchived: refreshArchivedOwn,
    hasDraft: activeDraft !== null,
    selectedEventId,
    // Archiving the open event closes its sheet, as Close does.
    onArchivedSelected: () => closeSheet(),
    invalidate: invalidateEventViews,
    onAccessChanged: () => setAccessVersion((value) => value + 1),
    onAccessDenied: () => {
      setBlockedBoardId(boardId);
      editor.dropDraft();
      setAccessVersion((value) => value + 1);
    },
  });

  useEffect(() => {
    if (!viewerId || selectedEventId === null || accessDenied) {
      setSelectedDetail(null);
      return;
    }
    let active = true;
    void readBoardEvent(boardId, selectedEventId)
      .then((event) => {
        if (active)
          setSelectedDetail({
            key: selectedKey,
            event,
            error: null,
            refused: false,
          });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const refused = eventReadRefused(error);
        setSelectedDetail({
          key: selectedKey,
          event: null,
          error: refused
            ? "It may have been removed, or you may not have access."
            : "Could not load the event. Try again.",
          refused,
          reference: apiErrorReference(error),
        });
      });
    return () => {
      active = false;
    };
  }, [accessDenied, boardId, selectedEventId, selectedKey, viewerId]);

  useEffect(() => {
    onDraftStateChange?.(
      boardId,
      editor.hasDraft,
      editor.pending ||
        lifecycle.pending ||
        editor.attachmentPending ||
        editor.recordLinkPending,
    );
  }, [
    editor.attachmentPending,
    editor.recordLinkPending,
    boardId,
    editor.hasDraft,
    lifecycle.pending,
    onDraftStateChange,
    editor.pending,
  ]);

  useEffect(
    () => () => onDraftStateChange?.(boardId, false, false),
    [boardId, onDraftStateChange],
  );

  useEffect(() => {
    invalidateRef.current = invalidate;
  }, [invalidate]);

  useEffect(() => {
    setBlockedBoardId(null);
  }, [boardId]);

  useEffect(() => {
    if (!boardActive && !isPurgeAdmin) return;
    let active = true;
    setAccess((current) => ({
      key: accessKey,
      status: "loading",
      value: current?.status === "ready" ? current.value : null,
    }));
    void getMyBoardAccess(boardId)
      .then((value) => {
        if (active) {
          setAccess({ key: accessKey, status: "ready", value });
          setBlockedBoardId(null);
        }
      })
      .catch((error: unknown) => {
        if (!active) return;
        const denied =
          error instanceof ApiError && [401, 403, 404].includes(error.status);
        setAccess({
          key: accessKey,
          status: denied ? "denied" : "error",
          value: null,
          reference: apiErrorReference(error),
        });
        if (denied) {
          setBlockedBoardId(boardId);
          editor.dropDraft();
          lifecycle.closeOnDenial();
          setArchivedDenied(null);
          setArchivedFocusId(null);
          setArchivedReset((value) => value + 1);
          queryClient.removeQueries({
            queryKey: boardsKeys.archivedEvents(boardId),
          });
          editor.setEditorError("Event editing is unavailable for this board.");
          invalidateRef.current();
        }
      });
    return () => {
      active = false;
    };
  }, [
    boardActive,
    isPurgeAdmin,
    boardId,
    refreshKey,
    accessVersion,
    accessKey,
  ]);

  function mayEditEvent(event: BoardEvent): boolean {
    return canEditBoardEvent(
      event,
      boardId,
      viewerId,
      currentAccess,
      boardActive,
    );
  }

  function editEvent(event: BoardEvent) {
    if (mayEditEvent(event)) editor.editEvent(event);
  }

  // ---- The calendars, their items, and what opens them ----
  const requestNavigation = useWorkspaceNavigationRequest();
  const router = useRouter();
  useEffect(() => {
    if (
      !selectedEvent ||
      selectedEvent.inCalendar ||
      selectedEvent.archived ||
      !selectedEvent.cardId ||
      (!selectedEvent.inKanban && !selectedEvent.inGantt)
    )
      return;
    const params = new URLSearchParams(window.location.search);
    params.set("section", selectedEvent.inKanban ? "kanban" : "gantt");
    params.set("card", selectedEvent.cardId);
    params.delete("event");
    router.replace(`/boards?${params.toString()}` as Route, { scroll: false });
  }, [router, selectedEvent]);
  async function syncEvent(event: BoardEvent, target: CardTab): Promise<void> {
    const result = await updateBoardEvent(boardId, event.id, {
      boardRevision: event.boardRevision,
      eventRevision: event.revision,
      ...(target === "kanban"
        ? { inKanban: true }
        : target === "gantt"
          ? { inGantt: true }
          : { inCalendar: true }),
    });
    setSelectedDetail((current) =>
      current && current.event?.id === event.id
        ? {
            ...current,
            event: {
              ...current.event,
              inKanban: target === "kanban" ? true : current.event.inKanban,
              inGantt: target === "gantt" ? true : current.event.inGantt,
              inCalendar:
                target === "calendar" ? true : current.event.inCalendar,
              cardId: result.cardId ?? current.event.cardId,
              revision: result.eventRevision,
              boardRevision: result.boardRevision,
            },
          }
        : current,
    );
    reportDone(`Synced to ${CARD_TAB_NAMES[target]}.`);
    invalidateEventViews();
  }
  async function removeEventFromCalendar(event: BoardEvent): Promise<void> {
    await updateBoardEvent(boardId, event.id, {
      boardRevision: event.boardRevision,
      eventRevision: event.revision,
      inCalendar: false,
    });
    if (selectedEventId === event.id) closeSheet();
    invalidateEventViews();
  }
  const toneOf = (index: number | null): CalendarTone =>
    index === null
      ? { kind: "neutral" }
      : { kind: "department", tone: departmentTone(index) as 1 | 2 | 3 | 4 };
  const boardColor = calendarColor(toneOf(departmentIndex));
  const eventsCalendar = boardEventsCalendarId(boardId);
  const dueCalendar = boardDueCalendarId(boardId);
  const rows: CalendarListRow[] = [
    {
      id: eventsCalendar,
      name: calendarName,
      color: boardColor,
      kind: "events",
    },
    { id: dueCalendar, name: "Cards · Due", color: boardColor, kind: "due" },
    ...sources.map((source): CalendarListRow => {
      const changes = encodeTemporaryDefinition({
        filters: [
          {
            fieldId: source.dateFieldId,
            expectedType: source.fieldType,
            operator: "empty",
            value: null,
          },
        ],
      });
      return {
        id: boardSourceCalendarId(source.id),
        name: `${source.moduleName} · ${source.fieldName}`,
        color: calendarColor(toneOf(departmentIndexOf(source.departmentId))),
        kind: "source",
        source,
        undatedHref: changes
          ? `${moduleHref(source.moduleId)}&changes=${changes}`
          : undefined,
      };
    }),
  ];
  const calendars = new Map<string, CalendarInfo>(
    rows.map((row) => [row.id, row]),
  );
  const query = search.trim().toLocaleLowerCase();
  // Events are searched by the server; record and card titles in the browser.
  const items = filterCalendarItems(data.items, {
    hidden,
    show,
    viewerId,
    search: "",
  }).filter(
    (item) =>
      item.target.kind === "event" ||
      !query ||
      item.title.toLocaleLowerCase().includes(query),
  );
  const menuItems = [
    ...items,
    ...filterCalendarItems(occurrenceItems(laterOccurrences, eventsCalendar), {
      hidden,
      show,
      viewerId,
      search: "",
    }),
  ];
  const canManageSources = boardActive && currentAccess?.manage === true;
  const cardSheetOpen = selectedCardId !== null || removingCardId !== null;
  const stagesRead = useQuery({
    ...kanbanStagesOptions(boardId),
    enabled:
      cardSheetOpen ||
      (selectedEventId !== null && canEdit) ||
      (menuEventBoardId !== null && canEdit),
  });
  const labelsRead = useQuery({
    ...kanbanLabelsOptions(boardId),
    enabled: cardSheetOpen,
  });
  const selectedCard = selectedCardId
    ? (data.calendarCards.find((card) => card.id === selectedCardId) ?? null)
    : null;
  // An off-window card still gives its loaded sheet assignee to the people map;
  // an open removal also follows the loaded card as it changes.
  const cardReadId = selectedCardId ?? removingCardId;
  const cardRead = useQuery({
    queryKey: kanbanKeys.card(boardId, cardReadId ?? ""),
    queryFn: ({ signal }) => readCardSheet(boardId, cardReadId ?? "", signal),
    enabled:
      cardReadId !== null &&
      uuid.safeParse(cardReadId).success &&
      (selectedCard === null || removingCardId !== null),
    staleTime: 0,
  });
  const assigneeId =
    selectedCard?.assigneeId ?? cardRead.data?.card.assigneeId ?? null;
  const viewer =
    identityQuery.data && identityQuery.data.role
      ? { id: identityQuery.data.id, role: identityQuery.data.role }
      : null;
  const assigneeRead = useQuery({
    ...personCardOptions(
      viewer ?? { id: "", role: "member" },
      assigneeId ?? "",
    ),
    enabled: viewer !== null && assigneeId !== null,
  });
  const cardPeople = new Map<string, KanbanPerson>();
  if (
    assigneeId &&
    assigneeRead.data &&
    assigneeRead.data.targetId === assigneeId
  )
    cardPeople.set(assigneeId, {
      name: assigneeRead.data.data.display_name,
      avatarUrl: assigneeRead.data.data.avatar_url,
    });
  const cardStages = stagesRead.data ?? [];
  const cardLabels = labelsRead.data ?? [];
  const cardLabelMap = new Map(cardLabels.map((label) => [label.id, label]));
  const cachedRemovingCard =
    removingCardId !== null
      ? (cardRead.data?.card ??
        queryClient.getQueryData<CardSheet>(
          kanbanKeys.card(boardId, removingCardId),
        )?.card ??
        null)
      : null;
  const removingCard =
    removingCardId !== null
      ? (data.calendarCards.find((card) => card.id === removingCardId) ??
        (cachedRemovingCard &&
        cachedRemovingCard.archivedAt === null &&
        cachedRemovingCard.inCalendar
          ? cachedRemovingCard
          : null))
      : null;
  useEffect(() => {
    if (removingCardId === null || removingCard !== null) return;
    setRemovingCardId(null);
    if (selectedCardId === removingCardId) onParams({ card: null });
  }, [removingCardId, removingCard, selectedCardId, onParams]);
  const requestCardArchive = (card: KanbanCard) => {
    if (cardTabs(card).length > 1) setRemovingCardId(card.id);
    else void cardCommands.archive(card, cardName(card));
  };

  useEffect(
    () =>
      subscribeWorkspaceInvalidations((event) => {
        if (event.type === "resync") {
          void queryClient.invalidateQueries({
            queryKey: boardCalendarKeys.all,
          });
          void queryClient.invalidateQueries({
            queryKey: kanbanKeys.board(boardId),
          });
          return;
        }
        if (
          event.entity === "board_calendar_sources" &&
          event.boardId === boardId
        )
          void queryClient.invalidateQueries({
            queryKey: boardCalendarKeys.sources(boardId),
          });
        else if (event.entity === "board_events" && event.boardId === boardId)
          invalidateBoardEventReads(queryClient, boardId);
        // Synced cards, "Cards · Due", and any open card sheet follow card and stage changes.
        else if (
          (event.entity === "board_cards" || event.entity === "board_stages") &&
          event.boardId === boardId
        ) {
          if (event.entity === "board_cards") {
            invalidateBoardEventReads(queryClient, boardId);
            void queryClient.invalidateQueries({
              queryKey: boardCalendarKeys.calendarCardsPrefix(boardId),
            });
          } else {
            void queryClient.invalidateQueries({
              queryKey: boardCalendarKeys.stageNames(boardId),
            });
            void queryClient.invalidateQueries({
              queryKey: kanbanKeys.stages(boardId),
            });
          }
        } else if (invalidatesRecords(event.entity)) {
          void queryClient.invalidateQueries({
            queryKey: boardCalendarKeys.sourceRecords,
          });
          // A record title change shows on synced and due record cards too.
          void queryClient.invalidateQueries({
            queryKey: boardCalendarKeys.dueCardsPrefix(boardId),
          });
          void queryClient.invalidateQueries({
            queryKey: boardCalendarKeys.calendarCardsPrefix(boardId),
          });
          void queryClient.invalidateQueries({
            queryKey: kanbanKeys.board(boardId),
          });
        }
      }),
    [boardId, queryClient],
  );

  function toggleCalendar(id: string) {
    if (!hiddenKey) return;
    const next = hidden.has(id)
      ? [...hidden].filter((entry) => entry !== id)
      : [...hidden, id];
    setHiddenState({ key: hiddenKey, ids: next });
    writeHiddenCalendars(browserStorage, hiddenKey, next);
  }

  function refreshSources() {
    void queryClient.invalidateQueries({
      queryKey: boardCalendarKeys.sources(boardId),
    });
  }

  async function confirmRemoveSource(source: CalendarSource) {
    setRemovingSource(true);
    try {
      await removeBoardCalendarSource(boardId, source.id);
      reportDone("Record source removed");
    } catch (failure) {
      // Authored words only (S1-C6), never the error's own message.
      reportError(
        apiErrorMessage(
          failure,
          "The record source was not removed. Try again.",
        ),
        apiErrorReference(failure),
      );
    } finally {
      setRemovingSource(false);
      setSourceToRemove(null);
      refreshSources();
    }
  }

  const listActions: CalendarListActions = {
    hidden,
    statuses: data.statuses,
    references: data.references,
    canManage: canManageSources,
    onToggle: toggleCalendar,
    onRetry: data.retry,
    onAddSource: () => setSourceDialogOpen(true),
    onRemoveSource: setSourceToRemove,
    onAddToMyCalendar: (source) => {
      void addMyCalendarSource({
        moduleId: source.moduleId,
        dateFieldId: source.dateFieldId,
      }).then(
        () => reportDone("Added to My calendar"),
        (failure: unknown) =>
          reportError(
            calendarSourceErrorMessage(
              failure,
              "Could not add it to My calendar. Try again.",
            ),
            apiErrorReference(failure),
          ),
      );
    },
  };

  function openItem(item: CalendarItem, anchorElement: HTMLElement) {
    const target = item.target;
    if (target.kind === "event") {
      sheetOpener.current = anchorElement;
      sheetReturn.current = anchorElement;
      setSelectedOccurrence(item.key);
      onParams({ card: null, event: target.eventId });
      return;
    }
    if (target.kind === "record") {
      // Until the shared record sheet (P4), a record opens on its module page.
      const href =
        `/openview?section=views&module=${encodeURIComponent(target.moduleId)}&record=${encodeURIComponent(target.recordId)}` as Route;
      const go = () => router.push(href);
      if (requestNavigation(href, go)) go();
      return;
    }
    if (item.kind === "event") {
      // The item carries its own id and locked mark, so a later window opens too.
      if (target.kind !== "card" || target.locked) return;
      onParams({ event: null, card: target.cardId });
      return;
    }
    const card = data.dueCards.find((entry) => entry.id === target.cardId);
    if (card) setDueCard({ card, anchor: anchorElement });
  }

  // ---- The event sheet ----
  const occurrence =
    calendarPage?.items.find(
      (item) =>
        item.id === selectedOccurrence && item.eventId === selectedEventId,
    ) ?? null;
  const listedEvent =
    calendarPage?.items.find((item) => item.eventId === selectedEventId)
      ?.event ?? null;
  const sheetEvent =
    selectedEvent ?? (currentSelectedDetail ? null : listedEvent);
  const sheetState: EventSheetState = accessDenied
    ? {
        status: "error",
        message: "It may have been removed, or you may not have access.",
        retryable: false,
      }
    : currentSelectedDetail?.error
      ? {
          status: "error",
          message: currentSelectedDetail.error,
          retryable: !currentSelectedDetail.refused,
          reference: currentSelectedDetail.reference,
        }
      : sheetEvent
        ? {
            status: "ready",
            event: sheetEvent,
            when: occurrence
              ? boardOccurrenceTimeLabel(
                  { ...occurrence, event: sheetEvent },
                  region,
                )
              : boardEventTimeLabel(sheetEvent, region),
          }
        : { status: "loading" };

  // ---- The period ----
  const nextEvent = data.nextOccurrence;
  const hiddenCount = rows.filter((row) => hidden.has(row.id)).length;
  // A search or hidden calendar that emptied the view says so first; the
  // words show on the grid, and one live region announces them.
  const empty = useCalendarEmpty({
    period,
    items,
    ready: data.eventsReady,
    search,
    hiddenCount,
    show,
    nextOccurrence: nextEvent,
    onClearSearch: () => setSearch(""),
    onShowAll: () => {
      if (!hiddenKey) return;
      setHiddenState({ key: hiddenKey, ids: [] });
      writeHiddenCalendars(browserStorage, hiddenKey, []);
    },
  });
  const showOptions: CalendarShow[] = [
    "all",
    ...(canEdit ? (["mine"] as const) : []),
    ...(canBrowseArchived ? (["archived"] as const) : []),
  ];
  function closeSheet() {
    const opener = sheetOpener.current;
    sheetReturn.current = opener?.isConnected
      ? opener
      : period.todayRef.current;
    sheetOpener.current = null;
    onParams({ event: null });
  }

  async function syncEventFromMenu(event: BoardEvent, target: CardTab) {
    if (syncingEventRef.current) return;
    syncingEventRef.current = true;
    setSyncingEventId(event.id);
    try {
      await syncEvent(event, target);
    } catch (failure) {
      invalidateEventViews();
      reportError(
        apiErrorMessage(failure, "The change was not saved. Try again."),
        apiErrorReference(failure),
      );
    } finally {
      syncingEventRef.current = false;
      setSyncingEventId(null);
    }
  }

  function resolveMenuEventByKey(key: string): ResolvedCalendarEvent | null {
    const item = menuItems.find(
      (entry) => entry.key === key && entry.target.kind === "event",
    );
    if (!item || item.target.kind !== "event") return null;
    const eventId = item.target.eventId;
    const event =
      lifecycleCalendarPage?.items.find((entry) => entry.eventId === eventId)
        ?.event ?? null;
    if (!event) return null;
    return {
      item,
      event,
      boardActive,
      canWrite: canEdit,
      canManage,
      viewerId,
      hasKanbanStages: stagesRead.isSuccess ? stagesRead.data.length > 0 : null,
      pending: syncingEventId === event.id || lifecycle.pending,
      hasDraft: activeDraft !== null,
    };
  }

  // Track single-tab archive completion so focus leaves body once the item exits.
  const prevLifecycleTargetRef = useRef(lifecycle.target);
  useEffect(() => {
    const previous = prevLifecycleTargetRef.current;
    prevLifecycleTargetRef.current = lifecycle.target;
    if (
      previous?.kind === "archive" &&
      lifecycle.target === null &&
      lastArchivedEventRef.current?.eventId === previous.eventId
    ) {
      if (!lifecycle.error) {
        removalFocusHandledRef.current = true;
        setRemovalDialogClosing(true);
        setRemovedEventKey(lastArchivedEventRef.current.key);
      }
      lastArchivedEventRef.current = null;
    }
  }, [lifecycle.error, lifecycle.target]);

  const calendarList = <CalendarList rows={rows} actions={listActions} />;

  let main: ReactNode;
  if (show === "archived") {
    main = (
      <div
        ref={setArchivedScrollElement}
        data-slot="archived-events-scroll"
        className="border-card-edge bg-card text-card-foreground shadow-card rounded-container flex min-w-0 flex-col gap-3 border p-4 xl:min-h-0 xl:flex-1 xl:overflow-y-auto"
      >
        <span
          ref={archivedTopRef}
          tabIndex={-1}
          className="sr-only outline-none"
        >
          Archived events
        </span>
        {canBrowseArchived && archivedPage ? (
          <>
            {archivedList.hasUpdates ? (
              <InfiniteListUpdates
                onRefresh={() => void archivedList.refresh()}
              />
            ) : null}
            <ServerArchivedBoardEventsDisplay
              page={archivedPage}
              focusId={archivedFocusId}
              canRestoreEvent={(event) =>
                prepareBoardEventLifecycleAction(
                  event,
                  boardId,
                  archivedPage.boardRevision,
                  currentAccess,
                  boardActive,
                  "restore",
                ) !== null
              }
              onRestoreEvent={(event) =>
                lifecycle.beginLifecycle("restore", event)
              }
              canPurgeEvent={lifecycle.purge.mayPurge}
              onPurgeEvent={(event) => void lifecycle.purge.review(event)}
            />
            {archivedPage.items.length > 0 ? (
              <>
                <InfiniteListEnd
                  hasMore={archivedList.hasMore}
                  loadingMore={archivedList.loadingMore}
                  error={archivedList.error}
                  loadedPages={archivedList.loadedPages}
                  itemCount={archivedPage.items.length}
                  stalled={archivedList.stalled}
                  hasUpdates={archivedList.hasUpdates}
                  sentinelRef={archivedList.sentinelRef}
                  loadMoreButtonRef={archivedList.loadMoreButtonRef}
                  containerRef={archivedList.endContainerRef}
                  statusRef={archivedList.statusRef}
                  endRef={archivedList.endRef}
                  retryTargetRef={archivedList.retryTargetRef}
                  onLoadMore={() => void archivedList.loadMore()}
                  onRetry={() => void archivedList.retry()}
                  onRefresh={() => void archivedList.refresh()}
                  className="px-0"
                />
                <InfiniteListFooter
                  total={archivedList.total}
                  totalIsCapped={archivedList.totalIsCapped}
                  one="event"
                  many="events"
                  showBackToTop={archivedList.showBackToTop}
                  onBackToTop={archivedList.backToTop}
                  className="sticky bottom-0 z-10 px-0"
                />
              </>
            ) : null}
          </>
        ) : null}
        {canBrowseArchived && archivedLoading ? (
          <p role="status" className="text-muted-foreground py-8 text-sm">
            Loading archived events…
          </p>
        ) : null}
        {canBrowseArchived && archivedError ? (
          <ReadError
            message={archivedError}
            reference={apiErrorReference(activeArchivedError)}
            onRetry={archivedRetry}
          />
        ) : null}
      </div>
    );
  } else if (!calendarWindow || !region || !workspaceToday) {
    main = workspaceDateError ? null : <MonthGridSkeleton />;
  } else if (
    !calendarPage &&
    (accessDenied ||
      (state.status === "error" &&
        state.error?.startsWith("Calendar unavailable.")))
  ) {
    main = (
      <BoardEmpty
        title="Calendar unavailable"
        description="No events are shown. Try again, or ask a board manager to check your access."
      />
    );
  } else {
    main = (
      <CalendarMenuFrame
        resolveByKey={resolveMenuEventByKey}
        canCreateOnDay={canEdit && calendarPage !== null && !activeDraft}
        fallbackFocusRef={period.todayRef}
        removedKey={removedEventKey}
        removalDialogOpen={
          lifecycle.target !== null ||
          removingEvent !== null ||
          removalDialogClosing
        }
        eventsReady={data.eventsReady}
        onRemovedHandled={() => setRemovedEventKey(null)}
        onMenuBoardChange={setMenuEventBoardId}
        onOpenEvent={openItem}
        onEditEvent={editEvent}
        onSyncEvent={(event, target) => void syncEventFromMenu(event, target)}
        onCopyEventLink={(event) => {
          void navigator.clipboard
            .writeText(
              eventLink(window.location.origin, event.boardId, event.id),
            )
            .then(
              () => reportDone("Link copied"),
              () => reportError("Could not copy the link"),
            );
        }}
        onArchiveEvent={(event) => {
          const hit = menuItems.find(
            (entry) =>
              entry.target.kind === "event" &&
              entry.target.eventId === event.id,
          );
          if (hit)
            lastArchivedEventRef.current = {
              eventId: event.id,
              key: hit.key,
            };
          if (event.inKanban || event.inGantt) setRemovingEvent(event);
          else lifecycle.beginLifecycle("archive", event);
        }}
        onNewEventOnDay={(date) => {
          if (!calendarPage) return;
          editor.newEvent(calendarPage.boardRevision, date);
        }}
      >
        <CalendarViews
          period={{ ...period, region, today: workspaceToday }}
          items={items}
          calendars={calendars}
          ready={data.eventsReady}
          nextOccurrence={nextEvent}
          empty={empty}
          onOpen={openItem}
          onShowDay={(date) => {
            period.jump(date);
            onParams({ view: "week" });
          }}
          renderLater={(window) => (
            <LaterWindow
              boardId={boardId}
              window={window}
              search={search}
              liveKey={liveKey + laterVersion}
              sources={sources}
              hidden={hidden}
              show={show}
              viewerId={viewerId}
              today={workspaceToday}
              calendars={calendars}
              region={region}
              onOpen={openItem}
              onWindowData={reportLaterWindow}
            />
          )}
        />
      </CalendarMenuFrame>
    );
  }

  return (
    <section
      aria-label="Board calendar"
      className="slim-ui flex min-w-0 flex-col gap-3 xl:min-h-0 xl:flex-1"
    >
      {show !== "archived" &&
        canEdit &&
        calendarPage &&
        !activeDraft &&
        primarySlot &&
        createPortal(
          <Button
            type="button"
            onClick={() =>
              editor.newEvent(calendarPage.boardRevision, selectedCalendarDate)
            }
          >
            <Plus data-icon="inline-start" /> New event
          </Button>,
          primarySlot,
        )}
      {workspaceDateError ? (
        <ReadError
          message={
            workspaceToday
              ? "Today’s date could not be refreshed. The last loaded date is still in use."
              : "Could not load today’s date."
          }
          reference={workspaceDateReference}
          onRetry={onRetryWorkspaceDate}
        />
      ) : null}
      {editor.editorError && !activeDraft ? (
        <Alert variant="destructive" reference={editor.editorReference}>
          {editor.editorError}
        </Alert>
      ) : null}
      {lifecycle.error && !lifecycle.target ? (
        <Alert variant="destructive" reference={lifecycle.reference}>
          {lifecycle.error}
        </Alert>
      ) : null}
      {accessFailed ? (
        <ReadError
          message="Could not check edit access. Your unsaved draft is retained."
          reference={access?.reference}
          onRetry={() => setAccessVersion((value) => value + 1)}
        />
      ) : null}
      {show !== "archived" && data.eventsError ? (
        <ReadError
          message={
            <>
              {calendarPage ? "Showing the last loaded events. " : ""}
              {data.eventsError}
            </>
          }
          reference={data.eventsReference}
          onRetry={() => data.retry(eventsCalendar)}
        />
      ) : null}
      <div className="flex min-w-0 flex-col gap-4 xl:min-h-0 xl:flex-1 min-[90rem]:grid min-[90rem]:grid-cols-[232px_minmax(0,1fr)] min-[90rem]:grid-rows-[minmax(0,1fr)]">
        {wide ? (
          <aside
            aria-label="Calendars"
            className="border-card-edge bg-card text-card-foreground shadow-card rounded-container flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain border p-3"
          >
            {region && anchorDate ? (
              <MiniMonth
                anchor={anchorDate}
                today={workspaceToday}
                weekStart={period.weekStart}
                highlight={view === "week" ? days : []}
                region={region}
                onPick={period.pick}
              />
            ) : null}
            {calendarList}
          </aside>
        ) : null}
        <div className="flex min-w-0 flex-col gap-3 xl:min-h-0 xl:flex-1">
          <BoardCalendarToolbar
            calendars={
              wide || show === "archived" ? null : (
                <CalendarsPopover rows={rows} actions={listActions} />
              )
            }
            title={show === "archived" ? "Archived events" : title}
            view={view}
            show={show}
            showOptions={showOptions}
            search={search}
            navigation={
              show === "archived" || view === "upcoming"
                ? null
                : view === "week"
                  ? { previous: "Previous week", next: "Next week" }
                  : { previous: "Previous month", next: "Next month" }
            }
            todayRef={period.todayRef}
            titleRef={period.titleRef}
            onPrevious={() => period.move(-1)}
            onNext={() => period.move(1)}
            onToday={() => {
              if (!workspaceToday) return;
              period.pick(workspaceToday);
              if (show === "archived") onParams({ show: null });
            }}
            onView={(next) =>
              onParams({
                view: next,
                show: show === "archived" ? null : undefined,
              })
            }
            onShow={(next) => onParams({ show: next === "all" ? null : next })}
            onSearch={setSearch}
          />
          <p role="status" className="sr-only">
            {empty.message}
          </p>
          {main}
        </div>
      </div>
      <BoardEventSheet
        open={viewerId !== null && selectedEventId !== null && !activeDraft}
        state={sheetState}
        calendar={{ name: calendarName, color: boardColor }}
        canEdit={sheetEvent !== null && mayEditEvent(sheetEvent)}
        canArchive={
          sheetEvent !== null && lifecycle.canArchiveEvent(sheetEvent)
        }
        canSync={canEdit && !accessDenied}
        hasKanbanStages={
          stagesRead.isSuccess ? stagesRead.data.length > 0 : null
        }
        kanbanHref={
          kanbanHref ?? (`/boards?board=${boardId}&section=kanban` as Route)
        }
        finalFocus={sheetReturn}
        onClose={closeSheet}
        onRetry={() => setSelectedRetry((current) => current + 1)}
        onEdit={editEvent}
        onArchive={(event) => lifecycle.beginLifecycle("archive", event)}
        onSync={syncEvent}
        onRemoveOrDelete={setRemovingEvent}
      />
      <BoardEventEditorDialog
        draft={activeDraft}
        dirty={editor.draftDirty}
        busy={
          editor.pending || editor.attachmentPending || editor.recordLinkPending
        }
        conflict={editor.conflict}
        error={editor.editorError}
        errorReference={editor.editorReference}
        onChange={editor.change}
        onClose={editor.close}
        onSave={() => {
          void editor.saveEvent();
        }}
        onCheckLatest={() => {
          void editor.checkLatestVersion();
        }}
        onUseLatest={editor.loadLatestEvent}
        onKeepMine={editor.retryWithLatestVersion}
        onAttachmentBusyChange={editor.changeAttachmentPending}
        onRecordLinkBusyChange={editor.changeRecordLinkPending}
        refreshAttachmentVersions={editor.refreshAttachmentVersions}
      />
      <BoardCalendarSourceDialog
        open={sourceDialogOpen && canManageSources}
        existing={sources}
        onClose={() => setSourceDialogOpen(false)}
        onAdd={async (input) => {
          await addBoardCalendarSource(boardId, input);
          reportDone("Record source added");
          refreshSources();
        }}
      />
      <ConfirmDialog
        open={sourceToRemove !== null}
        title="Remove record source?"
        description={
          sourceToRemove
            ? `${sourceToRemove.moduleName} records by “${sourceToRemove.fieldName}” leave this calendar for everyone who reads the board. The records do not change.`
            : ""
        }
        tone="destructive"
        confirmLabel="Remove source"
        pending={removingSource}
        pendingLabel="Removing…"
        onCancel={() => setSourceToRemove(null)}
        onConfirm={() => {
          if (sourceToRemove) void confirmRemoveSource(sourceToRemove);
        }}
      />
      {region ? (
        <BoardCardDuePopover
          boardId={boardId}
          card={dueCard?.card ?? null}
          anchor={dueCard?.anchor ?? null}
          region={region}
          onClose={() => setDueCard(null)}
        />
      ) : null}
      {region ? (
        <KanbanCardSheet
          boardId={boardId}
          cardId={selectedCardId}
          listed={selectedCard}
          canWrite={canEdit}
          canManage={canManage}
          stages={cardStages}
          labels={cardLabels}
          labelMap={cardLabelMap}
          people={cardPeople}
          region={region}
          today={workspaceToday ?? ""}
          tab="calendar"
          kanbanHref={
            kanbanHref ?? (`/boards?board=${boardId}&section=kanban` as Route)
          }
          onMove={(card, target) =>
            cardCommands.move(card, target, null, { quiet: true })
          }
          onSync={cardCommands.setTabs}
          onArchive={requestCardArchive}
          onClose={() => onParams({ card: null })}
        />
      ) : null}
      <BoardRemoveItemDialog
        open={removingCard !== null}
        tab="calendar"
        otherTabs={
          removingCard
            ? cardTabs(removingCard).filter((item) => item !== "calendar")
            : []
        }
        hideDelete={
          removingCard !== null &&
          removingCard.kind === "event" &&
          !eventCardEditable(removingCard, viewerId, canManage)
        }
        onCancel={() => setRemovingCardId(null)}
        onConfirm={async (choice) => {
          const card = removingCard;
          if (!card) return;
          if (choice === "remove")
            await cardCommands.removeFromTab(card, "calendar", {
              throwOnError: true,
            });
          else
            await cardCommands.archive(card, cardName(card), {
              throwOnError: true,
            });
          setRemovingCardId(null);
          if (selectedCardId === card.id) onParams({ card: null });
        }}
      />
      <BoardRemoveItemDialog
        open={removingEvent !== null}
        tab="calendar"
        otherTabs={
          removingEvent
            ? (["kanban", "gantt"].filter((tab): tab is CardTab =>
                tab === "kanban"
                  ? removingEvent.inKanban
                  : removingEvent.inGantt,
              ) as CardTab[])
            : []
        }
        remindersPause={(removingEvent?.reminders.length ?? 0) > 0}
        hideDelete={
          removingEvent !== null &&
          !(canManage || removingEvent.authorId === viewerId)
        }
        finalFocus={() =>
          removalFocusHandledRef.current ||
          lastArchivedEventRef.current !== null ||
          removedEventKey !== null
            ? false
            : undefined
        }
        onOpenChangeComplete={(open) => {
          if (!open) {
            setRemovalDialogClosing(false);
            removalFocusHandledRef.current = false;
          }
        }}
        onCancel={() => {
          lastArchivedEventRef.current = null;
          setRemovingEvent(null);
        }}
        onConfirm={async (choice) => {
          const event = removingEvent;
          if (!event) return;
          if (choice === "remove") await removeEventFromCalendar(event);
          else await lifecycle.deleteEvent(event);
          if (lastArchivedEventRef.current?.eventId === event.id) {
            removalFocusHandledRef.current = true;
            setRemovalDialogClosing(true);
            setRemovedEventKey(lastArchivedEventRef.current.key);
            lastArchivedEventRef.current = null;
          }
          setRemovingEvent(null);
        }}
      />
      <BoardEventPurgeDialog
        open={
          lifecycle.purge.event !== null &&
          lifecycle.purge.event.boardId === boardId &&
          lifecycle.purge.enabled
        }
        pending={lifecycle.pending}
        enabled={lifecycle.purge.enabled}
        preview={lifecycle.purge.preview}
        error={lifecycle.purge.error}
        reference={lifecycle.purge.reference}
        name={lifecycle.purge.name}
        password={lifecycle.purge.password}
        region={displayRegion}
        onName={lifecycle.purge.setName}
        onPassword={lifecycle.purge.setPassword}
        onConfirm={() => void lifecycle.purge.confirm()}
        onReviewAgain={() => {
          const event = lifecycle.purge.event;
          if (event) void lifecycle.purge.review(event);
        }}
        onClose={lifecycle.purge.close}
      />
      <BoardEventLifecycleDialog
        open={
          lifecycle.target?.boardId === boardId &&
          !accessDenied &&
          boardActive &&
          (lifecycle.canConfirmLifecycle(lifecycle.target) ||
            Boolean(lifecycle.error))
        }
        target={lifecycle.target}
        error={lifecycle.error}
        reference={lifecycle.reference}
        pending={lifecycle.pending}
        canConfirm={lifecycle.canConfirmLifecycle(lifecycle.target)}
        restoreStage={lifecycle.restoreStage}
        onRestoreStage={lifecycle.setRestoreStage}
        finalFocus={() =>
          removalFocusHandledRef.current ||
          lastArchivedEventRef.current !== null ||
          removedEventKey !== null
            ? false
            : undefined
        }
        onOpenChangeComplete={(open) => {
          if (!open) {
            setRemovalDialogClosing(false);
            removalFocusHandledRef.current = false;
          }
        }}
        onCancel={() => {
          lastArchivedEventRef.current = null;
          lifecycle.cancelLifecycle();
        }}
        onConfirm={() => void lifecycle.confirmLifecycle()}
      />
    </section>
  );
}

/** A later Upcoming window: its own reads, filtered like the first. */
function LaterWindow({
  boardId,
  window,
  search,
  liveKey,
  sources,
  hidden,
  show,
  viewerId,
  today,
  calendars,
  region,
  onOpen,
  onWindowData,
}: {
  boardId: string;
  window: { start: string; end: string };
  search: string;
  liveKey: number;
  sources: readonly CalendarSource[];
  hidden: ReadonlySet<string>;
  show: CalendarShow;
  viewerId: string | null;
  today: string;
  calendars: ReadonlyMap<string, CalendarInfo>;
  region: NonNullable<Parameters<typeof dayLabel>[1]>;
  onOpen: (item: CalendarItem, anchor: HTMLElement) => void;
  onWindowData?: (key: string, page: BoardEventOccurrencePage | null) => void;
}) {
  const data = useBoardCalendarWindow({
    boardId,
    window,
    search,
    liveKey,
    sources,
    hidden,
    dueCards: true,
  });
  const windowKey = `${window.start}:${window.end}`;
  const reported = data.events.state.data;
  useEffect(() => {
    if (!onWindowData) return;
    onWindowData(windowKey, reported);
    return () => onWindowData(windowKey, null);
  }, [onWindowData, windowKey, reported]);
  const query = search.trim().toLocaleLowerCase();
  const items = filterCalendarItems(data.items, {
    hidden,
    show,
    viewerId,
    search: "",
  }).filter(
    (item) =>
      item.target.kind === "event" ||
      !query ||
      item.title.toLocaleLowerCase().includes(query),
  );
  if (!data.eventsReady && data.eventsError)
    return (
      <ReadError
        message="Later events could not be loaded."
        reference={data.eventsReference}
        className="m-3"
        onRetry={() => data.retry(boardEventsCalendarId(boardId))}
      />
    );
  if (!data.eventsReady)
    return (
      <div className="px-4 py-3">
        <UpcomingListSkeleton groups={1} rowsPerGroup={2} />
      </div>
    );
  return (
    <>
      {data.eventsError ? (
        <ReadError
          message={data.eventsError}
          reference={data.eventsReference}
          className="m-3"
          onRetry={() => data.retry(boardEventsCalendarId(boardId))}
        />
      ) : null}
      <UpcomingGroupList
        groups={laterUpcomingGroups(items, window.start)}
        today={today}
        calendars={calendars}
        region={region}
        onOpen={onOpen}
      />
    </>
  );
}
