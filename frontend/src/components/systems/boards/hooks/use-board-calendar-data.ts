"use client";

import { useEffect } from "react";
import { apiErrorReference } from "@/lib/api-errors";
import { collectAllPages } from "@/lib/list-pagination";
import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import {
  dataSourceOptions,
  fieldOptions,
} from "../../openview/adapters/openview-queries";
import { queryOpenViewWindowRecords } from "../../openview/adapters/window-api";
import type { OpenViewQueryFieldReference } from "../../openview/adapters/views-api";
import {
  listBoardCalendarSources,
  type CalendarSource,
} from "../adapters/board-calendar-sources-api";
import {
  listCalendarBoardCards,
  listDueBoardCards,
  type DueCard,
} from "../adapters/board-due-cards-api";
import type { KanbanCard } from "../adapters/board-kanban-schemas";
import {
  calendarCardItems,
  dueCardItems,
  occurrenceItems,
  recordItems,
  type CalendarItem,
  type SourceRecord,
} from "../domain/calendar-items";
import type { DateWindow } from "../domain/calendar-dates";
import { useServerBoardEvents } from "./use-server-board-events";

/**
 * The board calendar's reads for one window (P3a): the board's events, one
 * window read per visible record source, and the board's due cards. The
 * calendar list and views only see `CalendarItem`s, so My calendar (P3b) can
 * feed the same views from other reads.
 */

export const boardCalendarKeys = {
  all: ["boards", "calendar"] as const,
  sources: (boardId: string) =>
    ["boards", "calendar", "sources", boardId] as const,
  sourceRecords: ["boards", "calendar", "source-records"] as const,
  dueCardsPrefix: (boardId: string) =>
    ["boards", "calendar", "due-cards", boardId] as const,
  dueCards: (boardId: string, window: DateWindow) =>
    [
      ...boardCalendarKeys.dueCardsPrefix(boardId),
      window.start,
      window.end,
    ] as const,
  calendarCardsPrefix: (boardId: string) =>
    ["boards", "calendar", "calendar-cards", boardId] as const,
  calendarCards: (boardId: string, window: DateWindow) =>
    [
      ...boardCalendarKeys.calendarCardsPrefix(boardId),
      window.start,
      window.end,
    ] as const,
  stageNames: (boardId: string) =>
    ["boards", "calendar", "stage-names", boardId] as const,
};

export const boardCalendarSourcesOptions = (boardId: string) =>
  queryOptions({
    queryKey: boardCalendarKeys.sources(boardId),
    queryFn: () => listBoardCalendarSources(boardId),
  });

/** A window read's page size, and the most pages one source reads. */
const RECORD_PAGE = 100;
const RECORD_PAGES = 5;

export function boardSourceCalendarId(sourceId: string): string {
  return `source:${sourceId}`;
}
export function boardEventsCalendarId(boardId: string): string {
  return `board:${boardId}`;
}
export function boardDueCalendarId(boardId: string): string {
  return `due:${boardId}`;
}

const sourceRecordsOptions = (source: CalendarSource, window: DateWindow) =>
  queryOptions({
    queryKey: [
      ...boardCalendarKeys.sourceRecords,
      source.id,
      source.moduleId,
      source.dateFieldId,
      window.start,
      window.end,
    ] as const,
    queryFn: async ({ client }) => {
      const moduleInfo = await client.fetchQuery(
        dataSourceOptions(source.moduleId),
      );
      const titleField =
        moduleInfo.titleFieldId &&
        moduleInfo.titleFieldId !== source.dateFieldId
          ? await client.fetchQuery(
              fieldOptions(source.moduleId, moduleInfo.titleFieldId),
            )
          : null;
      const dateField: OpenViewQueryFieldReference = {
        fieldId: source.dateFieldId,
        expectedType: source.fieldType,
      };
      const columns: OpenViewQueryFieldReference[] = [dateField];
      if (titleField)
        columns.push({ fieldId: titleField.id, expectedType: titleField.type });
      let timezone: string | null = null;
      const records: SourceRecord[] = await collectAllPages(
        async (offset) => {
          const result = await queryOpenViewWindowRecords({
            moduleId: source.moduleId,
            mode: "calendar",
            scope: "window",
            dateField,
            fromDate: window.start,
            toDate: window.end,
            limit: RECORD_PAGE,
            offset,
            definition: {
              version: 1,
              logic: "and",
              columns,
              filters: [],
              sort: [],
              deleted: "exclude",
              search: null,
              searchFields: [],
            },
          });
          timezone = result.timezone;
          return result;
        },
        { maxPages: RECORD_PAGES, onOverflow: "stop" },
      );
      return { records, timezone, titleFieldId: moduleInfo.titleFieldId };
    },
  });

export function useBoardCalendarSources(boardId: string) {
  return useQuery(boardCalendarSourcesOptions(boardId));
}

/** "limited": the server capped the board's events for the window (not a failure). */
export type CalendarReadStatus = "loading" | "ready" | "error" | "limited";

/** The status of one read that the server never caps. */
export function readStatus(read: {
  isError: boolean;
  isSuccess: boolean;
}): CalendarReadStatus {
  return read.isError ? "error" : read.isSuccess ? "ready" : "loading";
}

/**
 * One window read per record source, for a board's calendar and My calendar.
 * A hidden source is not read.
 */
export function useCalendarSourceRecords({
  sources,
  hidden,
  window,
}: {
  sources: readonly CalendarSource[];
  hidden: ReadonlySet<string>;
  window: DateWindow | null;
}) {
  const visible = sources.filter(
    (source) => !hidden.has(boardSourceCalendarId(source.id)),
  );
  const results = useQueries({
    queries: visible.map((source) => ({
      ...sourceRecordsOptions(source, window ?? { start: "", end: "" }),
      enabled: window !== null,
    })),
  });
  const items: CalendarItem[] = [];
  const reads = visible.map((source, index) => {
    const read = results[index];
    const calendarId = boardSourceCalendarId(source.id);
    if (read.data)
      items.push(
        ...recordItems(
          read.data.records,
          {
            id: source.id,
            moduleId: source.moduleId,
            dateFieldId: source.dateFieldId,
            fieldType: source.fieldType,
            titleFieldId: read.data.titleFieldId,
          },
          read.data.timezone,
          calendarId,
        ),
      );
    return {
      calendarId,
      status: readStatus(read),
      reference: read.isError ? apiErrorReference(read.error) : undefined,
      refetch: read.refetch,
    };
  });
  return {
    items,
    reads,
    /** Reads one source again; false when the calendar is not a shown source. */
    retry: (calendarId: string): boolean => {
      const read = reads.find((entry) => entry.calendarId === calendarId);
      if (read) void read.refetch();
      return read !== undefined;
    },
  };
}

export type CalendarWindowData = {
  items: CalendarItem[];
  /** The first event after the window (BR43), when the events read it. */
  nextOccurrence: { date: string } | null;
  /** True once the board's events for the window are complete. */
  eventsReady: boolean;
  eventsError: string | null;
  /** The failed read's request ID, shown under `eventsError` (D1.6). */
  eventsReference: string | undefined;
  statuses: Map<string, CalendarReadStatus>;
  /** Each failed read's request ID, by calendar (D1.4). */
  references: Map<string, string>;
  /** The due cards behind the "Cards · Due" items, for their summary. */
  dueCards: readonly DueCard[];
  /** The board cards synced to Calendar (`in_calendar: true`). */
  calendarCards: readonly KanbanCard[];
  retry: (calendarId: string) => void;
  /** The events read, for the editor and lifecycle checks. */
  events: ReturnType<typeof useServerBoardEvents>;
};

export function useBoardCalendarWindow({
  boardId,
  window,
  search,
  liveKey,
  sources,
  hidden,
  dueCards,
}: {
  boardId: string;
  window: DateWindow | null;
  search: string;
  liveKey: number;
  sources: readonly CalendarSource[];
  hidden: ReadonlySet<string>;
  /** Whether the board has a "Cards · Due" calendar to read. */
  dueCards: boolean;
}): CalendarWindowData {
  const events = useServerBoardEvents(
    boardId,
    window ? { ...window, label: "" } : null,
    liveKey,
    search,
  );
  const { state, isLoadingMore, loadMoreError, loadMoreReference, loadMore } =
    events;
  // A busy window is read page by page to its end, so the grid is complete.
  useEffect(() => {
    if (
      state.status === "ready" &&
      state.data?.pagination.hasMore &&
      !isLoadingMore &&
      !loadMoreError
    )
      void loadMore();
  }, [isLoadingMore, loadMore, loadMoreError, state.data, state.status]);

  const sourceRecords = useCalendarSourceRecords({ sources, hidden, window });
  const dueCalendar = boardDueCalendarId(boardId);
  const dueRead = useQuery({
    queryKey: boardCalendarKeys.dueCards(
      boardId,
      window ?? { start: "", end: "" },
    ),
    queryFn: () =>
      listDueBoardCards(boardId, {
        from: window?.start ?? "",
        to: window?.end ?? "",
      }),
    enabled: dueCards && window !== null && !hidden.has(dueCalendar),
  });
  const eventCalendar = boardEventsCalendarId(boardId);
  const calendarCardsRead = useQuery({
    queryKey: boardCalendarKeys.calendarCards(
      boardId,
      window ?? { start: "", end: "" },
    ),
    queryFn: () =>
      listCalendarBoardCards(boardId, {
        from: window?.start ?? "",
        to: window?.end ?? "",
      }),
    enabled: window !== null && !hidden.has(eventCalendar),
  });

  const eventsPage = state.data;
  // Derived on each render: a few hundred items at most per window.
  const items: CalendarItem[] = eventsPage
    ? occurrenceItems(eventsPage.items, eventCalendar)
    : [];
  if (calendarCardsRead.data)
    items.push(...calendarCardItems(calendarCardsRead.data, eventCalendar));
  items.push(...sourceRecords.items);
  if (dueRead.data) items.push(...dueCardItems(dueRead.data, dueCalendar));

  const eventsFailed = Boolean(state.error || loadMoreError);
  const eventsComplete =
    !eventsFailed &&
    state.status === "ready" &&
    !state.data?.pagination.hasMore;
  const statuses = new Map<string, CalendarReadStatus>();
  statuses.set(
    eventCalendar,
    eventsFailed || calendarCardsRead.isError
      ? "error"
      : eventsComplete
        ? "ready"
        : "loading",
  );
  const references = new Map<string, string>();
  const keepReference = (calendarId: string, error: unknown) => {
    const reference = apiErrorReference(error);
    if (reference) references.set(calendarId, reference);
  };
  if (calendarCardsRead.isError)
    keepReference(eventCalendar, calendarCardsRead.error);
  // The events read's reference is in the calendar's own alert, once (D1.4).
  for (const read of sourceRecords.reads) {
    statuses.set(read.calendarId, read.status);
    if (read.reference) references.set(read.calendarId, read.reference);
  }
  if (dueCards && !hidden.has(dueCalendar)) {
    statuses.set(dueCalendar, readStatus(dueRead));
    if (dueRead.isError) keepReference(dueCalendar, dueRead.error);
  }

  return {
    items,
    nextOccurrence: eventsPage?.nextOccurrence ?? null,
    eventsReady: eventsComplete,
    eventsError:
      state.error ??
      loadMoreError ??
      (calendarCardsRead.isError
        ? "Synced cards could not be loaded. Try again."
        : null),
    eventsReference: state.error
      ? state.reference
      : loadMoreError
        ? loadMoreReference
        : calendarCardsRead.isError
          ? apiErrorReference(calendarCardsRead.error)
          : undefined,
    statuses,
    references,
    dueCards: dueRead.data ?? [],
    calendarCards: calendarCardsRead.data ?? [],
    retry: (calendarId) => {
      if (calendarId === eventCalendar) {
        if (loadMoreError) void loadMore();
        else events.retry();
        void calendarCardsRead.refetch();
        return;
      }
      if (calendarId === dueCalendar) {
        void dueRead.refetch();
        return;
      }
      sourceRecords.retry(calendarId);
    },
    events,
  };
}
