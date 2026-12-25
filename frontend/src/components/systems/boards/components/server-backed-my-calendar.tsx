"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  authMeOptions,
  invalidatesRecords,
} from "../../openview/adapters/openview-queries";
import { personCardOptions } from "@/components/profile/adapters/profile-queries";
import { encodeTemporaryDefinition } from "../../openview/domain/temporary-view";
import { moduleHref } from "@/components/department-navigation-model";
import { boardsNavigationKey } from "@/components/boards-navigation-model";
import { departmentTone } from "@/lib/sandbox/department-tone";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { PageHeader } from "@/components/page-header";
import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { reportDone, reportError } from "@/lib/feedback";
import { apiErrorMessage, apiErrorReference } from "@/lib/api-errors";
import { useWorkspaceNavigationRequest } from "@/components/workspace-navigation-guard";
import { useVerifiedWorkspaceUserId } from "@/components/systems/shared/runtime/workspace-identity";
import {
  updateBoardEvent,
  type BoardEvent,
  type BoardEventOccurrencePage,
} from "../adapters/board-events-api";
import {
  addMyCalendarSource,
  calendarSourceErrorMessage,
  removeMyCalendarSource,
  type CalendarSource,
} from "../adapters/board-calendar-sources-api";
import type { MyDueCard } from "../adapters/board-due-cards-api";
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
import type { BoardManagementBoard } from "../adapters/board-management-api";
import type { CrossBoardOccurrence } from "../adapters/board-my-calendar-api";
import type { WorkspaceCalendarSettings } from "../../manage/adapters/workspace-api";
import { parseCalendarShow, type CalendarShow } from "../domain/calendar-dates";
import {
  calendarColor,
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
  myCalendarHiddenKey,
  readHiddenCalendars,
  writeHiddenCalendars,
} from "../domain/hidden-calendars";
import {
  boardAccessFromLevel,
  postableBoards,
  type MyCalendarBoard,
} from "../domain/my-calendar";
import {
  boardCalendarKeys,
  boardSourceCalendarId,
} from "../hooks/use-board-calendar-data";
import {
  invalidateBoardEventReads,
  MY_DUE_CALENDAR,
  myCalendarKeys,
  myCalendarSourcesOptions,
  myDueCalendarId,
  useMyCalendarWindow,
} from "../hooks/use-my-calendar-data";
import { useMyCalendarSheet } from "../hooks/use-my-calendar-sheet";
import { useBoardEventEditor } from "../hooks/use-board-event-editor";
import { useBoardEventLifecycle } from "../hooks/use-board-event-lifecycle";
import { useKanbanCommands } from "../hooks/use-kanban-commands";
import { useCalendarPeriod } from "../hooks/use-calendar-period";
import { canonicalBoardUrl } from "../hooks/use-server-boards";
import {
  canEditBoardEvent,
  type BoardCalendarParams,
} from "./server-backed-board-calendar";
import { eventLink } from "../domain/event-menu";
import {
  CalendarMenuFrame,
  type CalendarInfo,
  type ResolvedCalendarEvent,
} from "./board-calendar-chips";
import { BoardCalendarToolbar } from "./board-calendar-toolbar";
import { CalendarViews, useCalendarEmpty } from "./board-calendar-views";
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
import { BoardEventSheet } from "./board-event-sheet";
import { BoardEventEditorDialog } from "./board-event-editor-dialog";
import { BoardEventLifecycleDialog } from "./board-event-lifecycle-dialogs";
import {
  BOARD_FIELD_ID,
  MyCalendarBoardField,
  MyLaterWindow,
  shownItems,
} from "./my-calendar-parts";
import { MonthGridSkeleton } from "./board-loading-skeletons";

/** A board's own address for one event: it opens from any month. */
function boardEventHref(board: MyCalendarBoard, eventId: string): string {
  const event = `event=${encodeURIComponent(eventId)}`;
  if (board.scope === null)
    return `/boards?board=${encodeURIComponent(board.id)}&section=calendar&${event}`;
  return canonicalBoardUrl(
    { id: board.id, scope: board.scope, departmentId: board.departmentId },
    "calendar",
    event,
  );
}

/** One board's slice of the window, for the event editor and lifecycle. */
function boardPage(
  board: MyCalendarBoard | null,
  occurrences: readonly BoardEventOccurrencePage["items"][number][],
): BoardEventOccurrencePage | null {
  if (!board || board.revision === null) return null;
  const items = occurrences.filter((item) => item.event.boardId === board.id);
  return {
    items,
    pagination: {
      limit: 100,
      offset: 0,
      count: items.length,
      total: items.length,
      hasMore: false,
      totalIsCapped: false,
    },
    boardRevision: board.revision,
    nextOccurrence: null,
  };
}

/**
 * My calendar (P3b, BR22): one calendar over every active board the person
 * reads, with their own record sources and "My cards · Due". It reuses a
 * board Calendar tab's period, views, rail, sheet, and editor; each board is
 * its own calendar, and editing follows that board's level in the board list.
 */
export function ServerBackedMyCalendar({
  listed,
  departmentIndexOf,
  workspaceCalendar,
  workspaceDateError,
  workspaceDateReference,
  onRetryWorkspaceDate,
  selectedEventId = null,
  selectedCardId = null,
  selectedCardBoardId = null,
  view: requestedView = null,
  show: requestedShow = null,
  onParams,
  onDraftStateChange,
  regionClassName,
}: {
  /** The active boards the person reads, with their level (the board list). */
  listed: readonly BoardManagementBoard[];
  /** A department's place in the sidebar: its mark and its list order. */
  departmentIndexOf: (departmentId: string) => number | null;
  workspaceCalendar: WorkspaceCalendarSettings | undefined;
  workspaceDateError: boolean;
  /** The failed date read's request ID (D1.4). */
  workspaceDateReference?: string;
  onRetryWorkspaceDate: () => void;
  selectedEventId?: string | null;
  selectedCardId?: string | null;
  /** The card's board in the address, so a reload or Back can read the card. */
  selectedCardBoardId?: string | null;
  view?: string | null;
  show?: string | null;
  onParams: (params: BoardCalendarParams) => void;
  onDraftStateChange: (dirty: boolean, pending: boolean) => void;
  /** The page's still region: from 1280px only its panel scrolls. */
  regionClassName: string;
}) {
  const viewerId = useVerifiedWorkspaceUserId();
  const queryClient = useQueryClient();
  const router = useRouter();
  const requestNavigation = useWorkspaceNavigationRequest();
  const [primarySlot, setPrimarySlot] = useState<HTMLElement | null>(null);
  // Closing the event sheet returns focus to the chip that opened it; a
  // sheet opened from an `?event=` link returns it to Today.
  const sheetOpener = useRef<HTMLElement | null>(null);
  const sheetReturn = useRef<HTMLElement | null>(null);
  const period = useCalendarPeriod({ workspaceCalendar, requestedView });
  const { today, region, view, wide, days, title, anchorDate } = period;
  const [search, setSearch] = useState("");
  const hiddenKey = viewerId ? myCalendarHiddenKey(viewerId) : null;
  const [hiddenState, setHiddenState] = useState<{
    key: string;
    ids: string[];
  } | null>(null);
  const hidden = new Set(
    hiddenState && hiddenState.key === hiddenKey
      ? hiddenState.ids
      : hiddenKey
        ? readHiddenCalendars(browserStorage, hiddenKey)
        : [],
  );
  const [dueCard, setDueCard] = useState<{
    card: MyDueCard;
    anchor: HTMLElement;
  } | null>(null);
  const [cardBoards, setCardBoards] = useState<Record<string, string>>({});
  const [removingCardId, setRemovingCardId] = useState<string | null>(null);
  const [removingEvent, setRemovingEvent] = useState<BoardEvent | null>(null);
  const [menuEventBoardId, setMenuEventBoardId] = useState<string | null>(null);
  const [actionBoardId, setActionBoardId] = useState<string | null>(null);
  const [pendingArchiveEvent, setPendingArchiveEvent] =
    useState<BoardEvent | null>(null);
  const [syncingEventId, setSyncingEventId] = useState<string | null>(null);
  const syncingEventRef = useRef(false);
  const [removedEventKey, setRemovedEventKey] = useState<string | null>(null);
  const [removalDialogClosing, setRemovalDialogClosing] = useState(false);
  const removalFocusHandledRef = useRef(false);
  const lastArchivedEventRef = useRef<{ eventId: string; key: string } | null>(
    null,
  );
  const [laterWindows, setLaterWindows] = useState<
    ReadonlyMap<string, readonly CrossBoardOccurrence[]>
  >(() => new Map());
  const reportLaterWindow = useCallback(
    (key: string, occurrences: readonly CrossBoardOccurrence[] | null) => {
      setLaterWindows((current) => {
        if (occurrences === null) {
          if (!current.has(key)) return current;
          const next = new Map(current);
          next.delete(key);
          return next;
        }
        if (current.get(key) === occurrences) return current;
        const next = new Map(current);
        next.set(key, occurrences);
        return next;
      });
    },
    [],
  );
  const identityQuery = useQuery(authMeOptions());
  const [sourceDialogOpen, setSourceDialogOpen] = useState(false);
  const [sourceToRemove, setSourceToRemove] = useState<CalendarSource | null>(
    null,
  );
  // Remove source runs: its button reads "Removing…" (TASK-0061 rule 4).
  const [removingSource, setRemovingSource] = useState(false);
  const [editorBoardId, setEditorBoardId] = useState<string | null>(null);
  // The boards an event draft has belonged to, so a board change refreshes both.
  const editorBoards = useRef<string[]>([]);
  // Each board's live changes, so an open draft or sheet rechecks its own.
  const [liveKeys, setLiveKeys] = useState<Record<string, number>>({});

  const sourcesQuery = useQuery(myCalendarSourcesOptions());
  const sources = sourcesQuery.data ?? [];
  const data = useMyCalendarWindow({
    window: period.window,
    search,
    sources,
    hidden,
    listed,
    departmentOrder: departmentIndexOf,
  });
  const boards = data.boards;
  const boardById = new Map(boards.map((board) => [board.id, board]));
  const seenOccurrenceIds = new Set(data.occurrences.map((item) => item.id));
  const laterOccurrences: CrossBoardOccurrence[] = [];
  for (const windowOccurrences of laterWindows.values()) {
    for (const entry of windowOccurrences) {
      if (seenOccurrenceIds.has(entry.id)) continue;
      seenOccurrenceIds.add(entry.id);
      laterOccurrences.push(entry);
    }
  }
  const allOccurrences = [...data.occurrences, ...laterOccurrences];
  const postable = postableBoards(boards);
  const show = parseCalendarShow(requestedShow, {
    mine: postable.length > 0,
    archived: false,
  });
  const sheet = useMyCalendarSheet({
    viewerId,
    selectedEventId,
    occurrences: data.occurrences,
    eventsReady: data.eventsReady,
    boardById,
    region,
  });
  const sheetBoard = sheet.board;
  const sheetAccess = boardAccessFromLevel(sheetBoard?.level ?? null);
  const selectedCard = selectedCardId
    ? (data.calendarCards.find((card) => card.id === selectedCardId) ?? null)
    : null;
  const urlCardBoardId =
    selectedCardBoardId && uuid.safeParse(selectedCardBoardId).success
      ? selectedCardBoardId
      : null;
  const sheetCardBoardId = selectedCardId
    ? (selectedCard?.board.id ??
      urlCardBoardId ??
      cardBoards[selectedCardId] ??
      "")
    : removingCardId
      ? (data.calendarCards.find((card) => card.id === removingCardId)?.board
          .id ??
        urlCardBoardId ??
        cardBoards[removingCardId] ??
        "")
      : "";
  const sheetCardBoard = sheetCardBoardId
    ? boardById.get(sheetCardBoardId)
    : undefined;
  const sheetCardCanWrite =
    boardAccessFromLevel(sheetCardBoard?.level ?? null)?.edit === true;
  const sheetCardKanbanHref = (
    sheetCardBoard && sheetCardBoard.scope !== null
      ? canonicalBoardUrl(
          {
            id: sheetCardBoard.id,
            scope: sheetCardBoard.scope,
            departmentId: sheetCardBoard.departmentId,
          },
          "kanban",
        )
      : `/boards?board=${encodeURIComponent(sheetCardBoardId)}&section=kanban`
  ) as Route;
  const cardCommands = useKanbanCommands(sheetCardBoardId);
  const cardSheetOpen =
    (selectedCardId !== null || removingCardId !== null) &&
    sheetCardBoardId !== "";
  const cardStagesRead = useQuery({
    ...kanbanStagesOptions(sheetCardBoardId),
    enabled: cardSheetOpen,
  });
  const cardLabelsRead = useQuery({
    ...kanbanLabelsOptions(sheetCardBoardId),
    enabled: cardSheetOpen,
  });
  // An off-window card still gives its loaded sheet assignee to the people map;
  // an open removal also follows the loaded card as it changes.
  const cardReadId = selectedCardId ?? removingCardId;
  const cardRead = useQuery({
    queryKey: kanbanKeys.card(sheetCardBoardId, cardReadId ?? ""),
    queryFn: ({ signal }) =>
      readCardSheet(sheetCardBoardId, cardReadId ?? "", signal),
    enabled:
      sheetCardBoardId !== "" &&
      cardReadId !== null &&
      uuid.safeParse(cardReadId).success &&
      (selectedCard === null || removingCardId !== null),
    staleTime: 0,
  });
  const cardAssigneeId =
    selectedCard?.assigneeId ?? cardRead.data?.card.assigneeId ?? null;
  const viewer =
    identityQuery.data && identityQuery.data.role
      ? { id: identityQuery.data.id, role: identityQuery.data.role }
      : null;
  const cardAssigneeRead = useQuery({
    ...personCardOptions(
      viewer ?? { id: "", role: "member" },
      cardAssigneeId ?? "",
    ),
    enabled: viewer !== null && cardAssigneeId !== null,
  });
  const cardPeople = new Map<string, KanbanPerson>();
  if (
    cardAssigneeId &&
    cardAssigneeRead.data &&
    cardAssigneeRead.data.targetId === cardAssigneeId
  )
    cardPeople.set(cardAssigneeId, {
      name: cardAssigneeRead.data.data.display_name,
      avatarUrl: cardAssigneeRead.data.data.avatar_url,
    });
  const cardStages = cardStagesRead.data ?? [];
  const cardLabels = cardLabelsRead.data ?? [];
  const cardLabelMap = new Map(cardLabels.map((label) => [label.id, label]));
  const lifecycleBoard =
    (actionBoardId ? boardById.get(actionBoardId) : undefined) ??
    (removingEvent ? boardById.get(removingEvent.boardId) : undefined) ??
    sheetBoard;
  const lifecycleAccess = boardAccessFromLevel(lifecycleBoard?.level ?? null);
  const stagesBoardId = menuEventBoardId ?? sheetBoard?.id ?? "";
  const stagesBoardAccess = boardAccessFromLevel(
    (stagesBoardId ? boardById.get(stagesBoardId) : undefined)?.level ?? null,
  );
  const sheetEventStagesRead = useQuery({
    ...kanbanStagesOptions(stagesBoardId),
    enabled:
      stagesBoardId !== "" &&
      ((selectedEventId !== null && sheetAccess?.edit === true) ||
        (menuEventBoardId !== null && stagesBoardAccess?.edit === true)),
  });
  const sheetEventKanbanHref = (
    sheetBoard && sheetBoard.scope !== null
      ? canonicalBoardUrl(
          {
            id: sheetBoard.id,
            scope: sheetBoard.scope,
            departmentId: sheetBoard.departmentId,
          },
          "kanban",
        )
      : `/boards?board=${encodeURIComponent(sheetBoard?.id ?? "")}&section=kanban`
  ) as Route;
  const sheetCardCanManage =
    boardAccessFromLevel(sheetCardBoard?.level ?? null)?.manage === true;
  const cachedRemovingCard =
    removingCardId !== null && sheetCardBoardId !== ""
      ? (cardRead.data?.card ??
        queryClient.getQueryData<CardSheet>(
          kanbanKeys.card(sheetCardBoardId, removingCardId),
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
  const closeCardSheet = () => onParams({ card: null, board: null });
  useEffect(() => {
    if (removingCardId === null || removingCard !== null) return;
    setRemovingCardId(null);
    if (selectedCardId === removingCardId)
      onParams({ card: null, board: null });
  }, [removingCardId, removingCard, selectedCardId, onParams]);
  const requestCardArchive = (card: KanbanCard) => {
    if (cardTabs(card).length > 1) setRemovingCardId(card.id);
    else void cardCommands.archive(card, cardName(card));
  };

  const refetchWindow = () =>
    void queryClient.invalidateQueries({
      queryKey: myCalendarKeys.occurrences,
    });
  // A refused write means a level changed: read the list and window again.
  const refreshAccess = () => {
    refetchWindow();
    void queryClient.invalidateQueries({ queryKey: boardsNavigationKey() });
  };
  const editorBoard =
    (editorBoardId ? boardById.get(editorBoardId) : undefined) ??
    postable[0] ??
    null;
  function invalidateEventViews(targetBoardId?: string) {
    invalidateBoardEventReads(queryClient, [
      targetBoardId ?? "",
      lifecycleBoard?.id ?? "",
      sheetBoard?.id ?? "",
      editorBoard?.id ?? "",
    ]);
  }
  const editor = useBoardEventEditor({
    boardId: editorBoard?.id ?? "",
    viewerId,
    boardActive: editorBoard !== null,
    liveKey: editorBoard ? (liveKeys[editorBoard.id] ?? 0) : 0,
    canEdit: boardAccessFromLevel(editorBoard?.level ?? null)?.edit === true,
    calendarPage: boardPage(editorBoard, data.occurrences),
    // A board whose events could not be read drops its draft, as a board's
    // own unavailable calendar does.
    eventsState:
      editorBoard?.status === "error"
        ? {
            status: "error",
            error:
              "Calendar unavailable. This board's events could not be read.",
          }
        : { status: "ready", error: null },
    retry: refetchWindow,
    invalidate: refetchWindow,
    onSaved: (savedId) => {
      const boards = editorBoards.current.length
        ? editorBoards.current
        : editorBoard
          ? [editorBoard.id]
          : [];
      editorBoards.current = [];
      invalidateBoardEventReads(queryClient, boards);
      if (editorBoard) sheet.remember(savedId, editorBoard.id);
      onParams({ event: savedId });
    },
    onAccessDenied: refreshAccess,
  });
  const activeDraft = editor.activeDraft;
  const lifecycle = useBoardEventLifecycle({
    boardId: lifecycleBoard?.id ?? "",
    viewerId,
    boardActive: lifecycleBoard !== null,
    refreshKey: 0,
    liveKey: lifecycleBoard ? (liveKeys[lifecycleBoard.id] ?? 0) : 0,
    show: "all",
    isPurgeAdmin: false,
    accessDenied: false,
    currentAccess: lifecycleAccess,
    canManage: lifecycleAccess?.manage === true,
    canBrowseArchived: false,
    calendarPage: boardPage(lifecycleBoard, allOccurrences),
    hasDraft: activeDraft !== null,
    selectedEventId,
    onArchivedSelected: () => closeSheet(),
    invalidate: invalidateEventViews,
    onAccessChanged: refetchWindow,
    onAccessDenied: refreshAccess,
  });

  useEffect(() => {
    if (
      !pendingArchiveEvent ||
      lifecycleBoard?.id !== pendingArchiveEvent.boardId
    )
      return;
    lifecycle.beginLifecycle("archive", pendingArchiveEvent);
    setPendingArchiveEvent(null);
  }, [lifecycle, lifecycleBoard?.id, pendingArchiveEvent]);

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
    if (
      !lifecycle.target &&
      !lifecycle.error &&
      !pendingArchiveEvent &&
      !removingEvent
    ) {
      setActionBoardId(null);
    }
  }, [lifecycle.error, lifecycle.target, pendingArchiveEvent, removingEvent]);

  useEffect(() => {
    onDraftStateChange(
      editor.hasDraft,
      editor.pending ||
        lifecycle.pending ||
        editor.attachmentPending ||
        editor.recordLinkPending,
    );
  }, [
    editor.attachmentPending,
    editor.hasDraft,
    editor.pending,
    editor.recordLinkPending,
    lifecycle.pending,
    onDraftStateChange,
  ]);
  useEffect(() => () => onDraftStateChange(false, false), [onDraftStateChange]);

  // Live (H9): a listed board's events, or the boards themselves, refresh
  // the window; record changes refresh the source reads. Personal sources
  // publish no live event. This uses the one shared stream.
  const listedIds = boards.map((board) => board.id).join(",");
  useEffect(() => {
    const ids = new Set(listedIds.split(",").filter(Boolean));
    return subscribeWorkspaceInvalidations((event) => {
      if (event.type === "resync") {
        for (const queryKey of [
          myCalendarKeys.occurrences,
          myCalendarKeys.sources,
          myCalendarKeys.due,
          myCalendarKeys.calendarCards,
        ])
          void queryClient.invalidateQueries({ queryKey });
        if (sheetCardBoardId !== "")
          void queryClient.invalidateQueries({
            queryKey: kanbanKeys.board(sheetCardBoardId),
          });
        return;
      }
      if (event.entity === "board_events" || event.entity === "boards") {
        const boardId = event.boardId;
        if (boardId && ids.has(boardId)) {
          invalidateBoardEventReads(queryClient, boardId);
          setLiveKeys((current) => ({
            ...current,
            [boardId]: (current[boardId] ?? 0) + 1,
          }));
        } else if (event.entity === "boards" || !boardId) {
          void queryClient.invalidateQueries({
            queryKey: myCalendarKeys.occurrences,
          });
        }
      } else if (event.entity === "board_cards") {
        // Synced cards and "My cards · Due" span every board the person reads.
        if (!event.boardId || ids.has(event.boardId)) {
          void queryClient.invalidateQueries({ queryKey: myCalendarKeys.due });
          void queryClient.invalidateQueries({
            queryKey: myCalendarKeys.calendarCards,
          });
        }
        if (event.boardId && ids.has(event.boardId))
          void queryClient.invalidateQueries({
            queryKey: kanbanKeys.board(event.boardId),
          });
      } else if (event.entity === "board_stages" && event.boardId) {
        if (ids.has(event.boardId)) {
          void queryClient.invalidateQueries({
            queryKey: boardCalendarKeys.stageNames(event.boardId),
          });
          void queryClient.invalidateQueries({
            queryKey: kanbanKeys.stages(event.boardId),
          });
        }
      } else if (invalidatesRecords(event.entity)) {
        void queryClient.invalidateQueries({
          queryKey: boardCalendarKeys.sourceRecords,
        });
        // A record title change shows on synced and due record cards too.
        void queryClient.invalidateQueries({ queryKey: myCalendarKeys.due });
        void queryClient.invalidateQueries({
          queryKey: myCalendarKeys.calendarCards,
        });
        if (sheetCardBoardId !== "")
          void queryClient.invalidateQueries({
            queryKey: kanbanKeys.board(sheetCardBoardId),
          });
      }
    });
  }, [listedIds, queryClient, sheetCardBoardId]);

  // ---- Calendars: each board, My cards · Due, and the person's sources ----
  const toneOf = (index: number | null): CalendarTone =>
    index === null
      ? { kind: "neutral" }
      : { kind: "department", tone: departmentTone(index) as 1 | 2 | 3 | 4 };
  const boardColor = (board: MyCalendarBoard) =>
    calendarColor(
      toneOf(
        board.scope === "department" && board.departmentId
          ? departmentIndexOf(board.departmentId)
          : null,
      ),
    );
  const rows: CalendarListRow[] = [
    ...boards.map((board): CalendarListRow => ({
      id: board.calendarId,
      name: board.name,
      color: boardColor(board),
      kind: "events",
    })),
    {
      id: MY_DUE_CALENDAR,
      name: "My cards · Due",
      color: "var(--ink-muted)",
      kind: "due",
    },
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
  // A due card's chip takes its board's name and color (BR58), while the
  // list keeps one "My cards · Due" row.
  const calendars = new Map<string, CalendarInfo>(
    rows.map((row) => [row.id, row]),
  );
  for (const board of boards)
    calendars.set(myDueCalendarId(board.id), {
      id: myDueCalendarId(board.id),
      name: board.name,
      color: boardColor(board),
    });
  for (const card of data.dueCards)
    if (!calendars.has(myDueCalendarId(card.board.id)))
      calendars.set(myDueCalendarId(card.board.id), {
        id: myDueCalendarId(card.board.id),
        name:
          card.board.scope === "company"
            ? "Company announcements"
            : `${card.board.name} announcements`,
        color: "var(--ink-muted)",
      });
  for (const card of data.calendarCards)
    if (!calendars.has(`board:${card.board.id}`))
      calendars.set(`board:${card.board.id}`, {
        id: `board:${card.board.id}`,
        name: card.board.scope === "company" ? "Company" : card.board.name,
        color: "var(--ink-muted)",
      });
  const items = shownItems(data.items, { hidden, show, viewerId, search });
  const laterRawItems: CalendarItem[] = [];
  for (const board of boards) {
    laterRawItems.push(
      ...occurrenceItems(
        laterOccurrences.filter((entry) => entry.board.id === board.id),
        board.calendarId,
      ),
    );
  }
  const menuItems = [
    ...items,
    ...shownItems(laterRawItems, { hidden, show, viewerId, search }),
  ];

  function writeHidden(ids: string[]) {
    if (!hiddenKey) return;
    setHiddenState({ key: hiddenKey, ids });
    writeHiddenCalendars(browserStorage, hiddenKey, ids);
  }
  function refreshSources() {
    void queryClient.invalidateQueries({ queryKey: myCalendarKeys.sources });
  }
  async function confirmRemoveSource(source: CalendarSource) {
    setRemovingSource(true);
    try {
      await removeMyCalendarSource(source.id);
      reportDone("Record source removed");
    } catch (failure) {
      reportError(
        calendarSourceErrorMessage(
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
    // A person adds and removes their own sources.
    canManage: true,
    onToggle: (id) =>
      writeHidden(
        hidden.has(id)
          ? [...hidden].filter((entry) => entry !== id)
          : [...hidden, id],
      ),
    onRetry: data.retry,
    onAddSource: () => setSourceDialogOpen(true),
    onRemoveSource: setSourceToRemove,
  };

  function openItem(item: CalendarItem, anchorElement: HTMLElement) {
    const target = item.target;
    if (target.kind === "event") {
      sheetOpener.current = anchorElement;
      sheetReturn.current = anchorElement;
      sheet.remember(
        target.eventId,
        item.calendarId.slice("board:".length),
        item.key,
      );
      onParams({ card: null, board: null, event: target.eventId });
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
      // The item carries its own id, board and locked mark, so a later window opens too.
      if (target.kind !== "card" || target.locked) return;
      const boardId = target.boardId;
      if (!boardId) return;
      setCardBoards((current) =>
        current[target.cardId] === boardId
          ? current
          : { ...current, [target.cardId]: boardId },
      );
      onParams({
        event: null,
        card: target.cardId,
        board: boardId,
      });
      return;
    }
    const card = data.dueCards.find((entry) => entry.id === target.cardId);
    if (card) setDueCard({ card, anchor: anchorElement });
  }
  function closeSheet() {
    const opener = sheetOpener.current;
    sheetReturn.current = opener?.isConnected
      ? opener
      : period.todayRef.current;
    sheetOpener.current = null;
    onParams({ event: null });
  }
  const mayEdit = (event: BoardEvent) =>
    sheetBoard !== null &&
    canEditBoardEvent(event, sheetBoard.id, viewerId, sheetAccess, true);
  const sheetEvent = sheet.event;
  async function syncEvent(event: BoardEvent, target: CardTab): Promise<void> {
    await updateBoardEvent(event.boardId, event.id, {
      boardRevision: event.boardRevision,
      eventRevision: event.revision,
      ...(target === "kanban"
        ? { inKanban: true }
        : target === "gantt"
          ? { inGantt: true }
          : { inCalendar: true }),
    });
    reportDone(`Synced to ${CARD_TAB_NAMES[target]}.`);
    if (selectedEventId === event.id) sheet.retry();
    invalidateBoardEventReads(queryClient, [
      event.boardId,
      editorBoard?.id ?? "",
    ]);
  }
  async function syncEventFromMenu(event: BoardEvent, target: CardTab) {
    if (syncingEventRef.current) return;
    syncingEventRef.current = true;
    setSyncingEventId(event.id);
    try {
      await syncEvent(event, target);
    } catch (failure) {
      invalidateEventViews(event.boardId);
      reportError(
        apiErrorMessage(failure, "The change was not saved. Try again."),
        apiErrorReference(failure),
      );
    } finally {
      syncingEventRef.current = false;
      setSyncingEventId(null);
    }
  }
  async function removeEventFromCalendar(event: BoardEvent): Promise<void> {
    await updateBoardEvent(event.boardId, event.id, {
      boardRevision: event.boardRevision,
      eventRevision: event.revision,
      inCalendar: false,
    });
    if (selectedEventId === event.id) closeSheet();
    invalidateBoardEventReads(queryClient, [
      event.boardId,
      editorBoard?.id ?? "",
    ]);
  }
  function resolveMenuEventByKey(key: string): ResolvedCalendarEvent | null {
    const item = menuItems.find(
      (entry) => entry.key === key && entry.target.kind === "event",
    );
    if (!item || item.target.kind !== "event") return null;
    const eventId = item.target.eventId;
    const occurrence = allOccurrences.find(
      (entry) => entry.eventId === eventId,
    );
    if (!occurrence) return null;
    const board = boardById.get(occurrence.event.boardId);
    const access = boardAccessFromLevel(board?.level ?? null);
    return {
      item,
      event: occurrence.event,
      boardActive:
        board !== undefined &&
        board.status === "ready" &&
        board.revision !== null,
      canWrite: access?.edit === true,
      canManage: access?.manage === true,
      viewerId,
      hasKanbanStages:
        menuEventBoardId === occurrence.event.boardId &&
        sheetEventStagesRead.isSuccess
          ? (sheetEventStagesRead.data?.length ?? 0) > 0
          : null,
      pending: syncingEventId === occurrence.event.id || lifecycle.pending,
      hasDraft: activeDraft !== null,
    };
  }

  // ---- The period ----
  const empty = useCalendarEmpty({
    period,
    items,
    ready: data.eventsReady,
    search,
    hiddenCount: rows.filter((row) => hidden.has(row.id)).length,
    show,
    nextOccurrence: data.nextOccurrence,
    onClearSearch: () => setSearch(""),
    onShowAll: () => writeHidden([]),
  });
  const showOptions: CalendarShow[] = [
    "all",
    ...(postable.length > 0 ? (["mine"] as const) : []),
  ];

  const main =
    !period.window || !region || !today ? (
      workspaceDateError ? null : (
        <MonthGridSkeleton />
      )
    ) : (
      <CalendarMenuFrame
        resolveByKey={resolveMenuEventByKey}
        canCreateOnDay={
          postable.length > 0 && !activeDraft && postable[0].revision !== null
        }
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
        onEditEvent={(event) => {
          const board = boardById.get(event.boardId);
          const access = boardAccessFromLevel(board?.level ?? null);
          if (
            !board ||
            !canEditBoardEvent(event, board.id, viewerId, access, true)
          )
            return;
          editorBoards.current = [board.id];
          setEditorBoardId(board.id);
          editor.editEvent(event);
        }}
        onSyncEvent={(event, target) => void syncEventFromMenu(event, target)}
        onCopyEventLink={(event) => {
          const board = boardById.get(event.boardId);
          const href = board
            ? new URL(boardEventHref(board, event.id), window.location.origin)
                .href
            : eventLink(window.location.origin, event.boardId, event.id);
          void navigator.clipboard.writeText(href).then(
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
          setActionBoardId(event.boardId);
          if (event.inKanban || event.inGantt) setRemovingEvent(event);
          else setPendingArchiveEvent(event);
        }}
        onNewEventOnDay={(date) => {
          const board = postable[0];
          if (!board || board.revision === null) return;
          editorBoards.current = [board.id];
          setEditorBoardId(board.id);
          editor.newEvent(board.revision, date);
        }}
      >
        <CalendarViews
          period={{ ...period, region, today }}
          items={items}
          calendars={calendars}
          ready={data.eventsReady}
          nextOccurrence={data.nextOccurrence}
          empty={empty}
          onOpen={openItem}
          onShowDay={(date) => {
            period.jump(date);
            onParams({ view: "week" });
          }}
          renderLater={(window) => (
            <MyLaterWindow
              window={window}
              search={search}
              sources={sources}
              hidden={hidden}
              show={show}
              viewerId={viewerId}
              listed={listed}
              departmentOrder={departmentIndexOf}
              today={today}
              calendars={calendars}
              region={region}
              onOpen={openItem}
              onWindowData={reportLaterWindow}
            />
          )}
        />
      </CalendarMenuFrame>
    );

  return (
    <>
      <div className="slim-ui shrink-0">
        <PageHeader
          className="mb-3"
          title="My calendar"
          description={
            <span className="max-sm:hidden">
              {data.eventsReady
                ? `${boards.length} ${boards.length === 1 ? "board" : "boards"}`
                : " "}
            </span>
          }
          actions={<div ref={setPrimarySlot} className="contents" />}
        />
      </div>
      <div className={regionClassName}>
        <div>
          <section
            aria-label="My calendar"
            className="slim-ui flex min-w-0 flex-col gap-3 xl:min-h-0 xl:flex-1"
          >
            {postable.length > 0 && !activeDraft && primarySlot && today
              ? createPortal(
                  <Button
                    type="button"
                    onClick={() => {
                      const board = postable[0];
                      if (board.revision === null) return;
                      editorBoards.current = [board.id];
                      setEditorBoardId(board.id);
                      editor.newEvent(board.revision, period.newEventDate);
                    }}
                  >
                    <Plus data-icon="inline-start" /> New event
                  </Button>,
                  primarySlot,
                )
              : null}
            {workspaceDateError ? (
              <ReadError
                message={
                  today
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
            {data.eventsError ? (
              <ReadError
                message={
                  <>
                    {data.occurrences.length
                      ? "Showing the last loaded events. "
                      : ""}
                    {data.eventsError}
                  </>
                }
                reference={data.eventsReference}
                onRetry={() => data.retry("events")}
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
                      today={today}
                      weekStart={period.weekStart}
                      highlight={view === "week" ? days : []}
                      region={region}
                      onPick={period.pick}
                    />
                  ) : null}
                  <CalendarList rows={rows} actions={listActions} personal />
                </aside>
              ) : null}
              <div className="flex min-w-0 flex-col gap-3 xl:min-h-0 xl:flex-1">
                <BoardCalendarToolbar
                  calendars={
                    wide ? null : (
                      <CalendarsPopover
                        rows={rows}
                        actions={listActions}
                        personal
                      />
                    )
                  }
                  title={title}
                  view={view}
                  show={show}
                  showOptions={showOptions}
                  search={search}
                  navigation={
                    view === "upcoming"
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
                    if (today) period.pick(today);
                  }}
                  onView={(next) => onParams({ view: next })}
                  onShow={(next) =>
                    onParams({ show: next === "all" ? null : next })
                  }
                  onSearch={setSearch}
                />
                <p role="status" className="sr-only">
                  {empty.message}
                </p>
                {main}
              </div>
            </div>
          </section>
        </div>
      </div>
      <BoardEventSheet
        open={viewerId !== null && selectedEventId !== null && !activeDraft}
        state={sheet.state}
        calendar={
          sheetBoard && selectedEventId
            ? {
                name: sheetBoard.name,
                color: boardColor(sheetBoard),
                href: boardEventHref(sheetBoard, selectedEventId),
              }
            : { name: "Board", color: "var(--ink-muted)" }
        }
        canEdit={sheetEvent !== null && mayEdit(sheetEvent)}
        canArchive={
          sheetEvent !== null && lifecycle.canArchiveEvent(sheetEvent)
        }
        canSync={sheetBoard !== null && sheetAccess?.edit === true}
        hasKanbanStages={
          sheetEventStagesRead.isSuccess
            ? (sheetEventStagesRead.data?.length ?? 0) > 0
            : null
        }
        kanbanHref={sheetEventKanbanHref}
        finalFocus={sheetReturn}
        onClose={closeSheet}
        onRetry={sheet.retry}
        onEdit={(event) => {
          if (!mayEdit(event) || !sheetBoard) return;
          editorBoards.current = [sheetBoard.id];
          setEditorBoardId(sheetBoard.id);
          editor.editEvent(event);
        }}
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
        leading={
          activeDraft && activeDraft.eventId === null && editorBoard ? (
            <MyCalendarBoardField
              boards={postable}
              value={editorBoard}
              disabled={editor.pending}
              onChange={(board) => {
                if (board.revision === null) return;
                editorBoards.current = [
                  ...new Set([
                    ...editorBoards.current,
                    editorBoard?.id ?? "",
                    board.id,
                  ]),
                ].filter(Boolean);
                setEditorBoardId(board.id);
                editor.change({
                  boardId: board.id,
                  boardRevision: board.revision,
                });
              }}
            />
          ) : undefined
        }
        leadingId={BOARD_FIELD_ID}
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
        open={sourceDialogOpen}
        existing={sources}
        onClose={() => setSourceDialogOpen(false)}
        onAdd={async (input) => {
          await addMyCalendarSource(input);
          reportDone("Record source added");
          refreshSources();
        }}
      />
      <ConfirmDialog
        open={sourceToRemove !== null}
        title="Remove record source?"
        description={
          sourceToRemove
            ? `${sourceToRemove.moduleName} records by “${sourceToRemove.fieldName}” leave My calendar. The records do not change.`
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
          boardId={dueCard?.card.board.id ?? ""}
          boardName={
            dueCard
              ? calendars.get(myDueCalendarId(dueCard.card.board.id))?.name
              : undefined
          }
          card={dueCard?.card ?? null}
          anchor={dueCard?.anchor ?? null}
          region={region}
          onClose={() => setDueCard(null)}
        />
      ) : null}
      {region && (selectedCardId !== null || removingCardId !== null) ? (
        <KanbanCardSheet
          boardId={sheetCardBoardId}
          cardId={selectedCardId}
          listed={selectedCard}
          canWrite={sheetCardCanWrite}
          canManage={sheetCardCanManage}
          stages={cardStages}
          labels={cardLabels}
          labelMap={cardLabelMap}
          people={cardPeople}
          region={region}
          today={today ?? ""}
          tab="calendar"
          kanbanHref={sheetCardKanbanHref}
          onMove={(card, target) =>
            cardCommands.move(card, target, null, { quiet: true })
          }
          onSync={cardCommands.setTabs}
          onArchive={requestCardArchive}
          onClose={closeCardSheet}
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
          !eventCardEditable(removingCard, viewerId, sheetCardCanManage)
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
          if (selectedCardId === card.id) closeCardSheet();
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
          !(
            lifecycleAccess?.manage === true ||
            removingEvent.authorId === viewerId
          )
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
          setActionBoardId(null);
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
          setActionBoardId(null);
        }}
      />
      <BoardEventLifecycleDialog
        open={
          lifecycle.target !== null &&
          lifecycle.target.boardId === lifecycleBoard?.id &&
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
    </>
  );
}
