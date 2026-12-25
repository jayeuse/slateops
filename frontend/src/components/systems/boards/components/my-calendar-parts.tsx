"use client";

import { useEffect, useId } from "react";
import { ReadError } from "@/components/ui/read-error";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import type { CalendarSource } from "../adapters/board-calendar-sources-api";
import type { BoardManagementBoard } from "../adapters/board-management-api";
import type { CrossBoardOccurrence } from "../adapters/board-my-calendar-api";
import type { CalendarShow } from "../domain/calendar-dates";
import {
  filterCalendarItems,
  laterUpcomingGroups,
  type CalendarItem,
} from "../domain/calendar-items";
import { boardConsequence, type MyCalendarBoard } from "../domain/my-calendar";
import { useMyCalendarWindow } from "../hooks/use-my-calendar-data";
import type { CalendarInfo, OpenCalendarItem } from "./board-calendar-chips";
import { UpcomingGroupList } from "./board-calendar-upcoming";
import { UpcomingListSkeleton } from "./board-loading-skeletons";
import type { WorkspaceRegion } from "@/lib/date-time";

export const BOARD_FIELD_ID = "my-calendar-event-board";

/**
 * The calendar's items after hidden calendars and Created by me; the server
 * searches event titles, so the search applies here to records and cards.
 */
export function shownItems(
  items: readonly CalendarItem[],
  options: {
    hidden: ReadonlySet<string>;
    show: CalendarShow;
    viewerId: string | null;
    search: string;
  },
): CalendarItem[] {
  const query = options.search.trim().toLocaleLowerCase();
  return filterCalendarItems(items, { ...options, search: "" }).filter(
    (item) =>
      item.target.kind === "event" ||
      !query ||
      item.title.toLocaleLowerCase().includes(query),
  );
}

/** The editor's first field on My calendar (BR35): where the event goes. */
export function MyCalendarBoardField({
  boards,
  value,
  disabled,
  onChange,
}: {
  boards: readonly MyCalendarBoard[];
  value: MyCalendarBoard;
  disabled: boolean;
  onChange: (board: MyCalendarBoard) => void;
}) {
  const hintId = useId();
  return (
    <Field className="gap-2">
      <FieldLabel htmlFor={BOARD_FIELD_ID}>Board</FieldLabel>
      <NativeSelect
        id={BOARD_FIELD_ID}
        className="w-full"
        value={value.id}
        disabled={disabled}
        aria-describedby={hintId}
        onChange={(event) => {
          const next = boards.find((board) => board.id === event.target.value);
          if (next) onChange(next);
        }}
      >
        {boards.map((board) => (
          <option key={board.id} value={board.id}>
            {board.name}
          </option>
        ))}
      </NativeSelect>
      <FieldDescription id={hintId}>{boardConsequence(value)}</FieldDescription>
    </Field>
  );
}

/** A later Upcoming window on My calendar: its own reads, filtered alike. */
export function MyLaterWindow({
  window,
  search,
  sources,
  hidden,
  show,
  viewerId,
  listed,
  departmentOrder,
  today,
  calendars,
  region,
  onOpen,
  onWindowData,
}: {
  window: { start: string; end: string };
  search: string;
  sources: readonly CalendarSource[];
  hidden: ReadonlySet<string>;
  show: CalendarShow;
  viewerId: string | null;
  listed: readonly BoardManagementBoard[];
  departmentOrder: (departmentId: string) => number | null;
  today: string;
  calendars: ReadonlyMap<string, CalendarInfo>;
  region: WorkspaceRegion;
  onOpen: OpenCalendarItem;
  onWindowData?: (
    key: string,
    occurrences: readonly CrossBoardOccurrence[] | null,
  ) => void;
}) {
  const data = useMyCalendarWindow({
    window,
    search,
    sources,
    hidden,
    listed,
    departmentOrder,
  });
  const windowKey = `${window.start}:${window.end}`;
  const reported = data.eventsReady ? data.occurrences : null;
  useEffect(() => {
    if (!onWindowData) return;
    onWindowData(windowKey, reported);
    return () => onWindowData(windowKey, null);
  }, [onWindowData, windowKey, reported]);
  const items = shownItems(data.items, { hidden, show, viewerId, search });
  if (!data.eventsReady && data.eventsError)
    return (
      <ReadError
        message="Later events could not be loaded."
        reference={data.eventsReference}
        className="m-3"
        onRetry={() => data.retry("events")}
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
          onRetry={() => data.retry("events")}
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
