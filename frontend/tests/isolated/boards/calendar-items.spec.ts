import { expect, test } from "@playwright/test";
import type { BoardEventOccurrencePage } from "../../../src/components/systems/boards/adapters/board-events-api";
import {
  calendarCardItems,
  calendarEmptyStatus,
  calendarFilterEmpty,
  compactTime,
  dueCardItems,
  filterCalendarItems,
  laterUpcomingGroups,
  occurrenceItems,
  recordItems,
  upcomingGroups,
  type CalendarItem,
} from "../../../src/components/systems/boards/domain/calendar-items";
import { moveDayFocus } from "../../../src/components/systems/boards/domain/calendar-dates";
import {
  hiddenCalendarsKey,
  readHiddenCalendars,
  writeHiddenCalendars,
} from "../../../src/components/systems/boards/domain/hidden-calendars";
import { CARD_SYNC_NO_STAGES_REASON } from "../../../src/components/systems/boards/domain/card-menu";
import { EVENT_EDIT_REFUSAL } from "../../../src/components/systems/boards/domain/card-sheet";
import {
  EVENT_CHECKING_STAGES_REASON,
  EVENT_DRAFT_OPEN_REASON,
  EVENT_RECURRING_SYNC_REFUSAL,
  EVENT_SAVING_REASON,
  emptyDayMenu,
  eventLink,
  eventMenu,
} from "../../../src/components/systems/boards/domain/event-menu";

const boardId = "00000000-0000-4000-8000-000000000001";
const eventId = "00000000-0000-4000-8000-000000000002";
const authorId = "00000000-0000-4000-8000-000000000003";
const otherAuthor = "00000000-0000-4000-8000-000000000004";
const moduleId = "00000000-0000-4000-8000-000000000005";
const dateFieldId = "00000000-0000-4000-8000-000000000006";
const titleFieldId = "00000000-0000-4000-8000-000000000007";

type Occurrence = BoardEventOccurrencePage["items"][number];
const event: Occurrence["event"] = {
  id: eventId,
  boardId,
  authorId,
  title: "Account review",
  details: "",
  location: "Room 2",
  links: [],
  allDay: false,
  startDate: null,
  endDate: null,
  startAt: "2026-11-02T01:00:00Z",
  endAt: "2026-11-02T02:30:00Z",
  timezoneName: "Asia/Manila",
  recurrence: "weekly",
  repeatUntil: "2026-12-28",
  inCalendar: true,
  inKanban: false,
  inGantt: false,
  cardId: null,
  reminders: [],
  archived: false,
  revision: 1,
  boardRevision: 1,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
};

test("a timed occurrence takes its date and minutes in the event's own zone", () => {
  const [timed] = occurrenceItems(
    [
      {
        id: `${eventId}:2026-11-09`,
        eventId,
        date: "2026-11-09",
        start: "2026-11-09T01:00:00Z",
        end: "2026-11-09T02:30:00Z",
        event,
      },
    ],
    "board:sales",
  );
  expect(timed).toMatchObject({
    key: `${eventId}:2026-11-09`,
    calendarId: "board:sales",
    kind: "event",
    title: "Account review",
    startDate: "2026-11-09",
    endDate: "2026-11-09",
    startMinute: 540,
    endMinute: 630,
    allDay: false,
    location: "Room 2",
    repeat: "weekly",
    authorId,
    target: { kind: "event", eventId, occurrenceDate: "2026-11-09" },
  });
});

test("a timed occurrence ending exactly at midnight stays on its first day", () => {
  const [late] = occurrenceItems(
    [
      {
        id: `${eventId}:2026-11-09`,
        eventId,
        date: "2026-11-09",
        start: "2026-11-09T14:00:00Z",
        end: "2026-11-09T16:00:00Z",
        event: { ...event, recurrence: "none", repeatUntil: null },
      },
    ],
    "board:sales",
  );
  expect([late?.startDate, late?.endDate, late?.endMinute]).toEqual([
    "2026-11-09",
    "2026-11-09",
    1440,
  ]);
});

test("an all-day occurrence keeps its inclusive dates", () => {
  const [allDay] = occurrenceItems(
    [
      {
        id: `${eventId}:2026-11-18`,
        eventId,
        date: "2026-11-18",
        start: "2026-11-18",
        end: "2026-11-20",
        event: {
          ...event,
          allDay: true,
          startDate: "2026-11-18",
          endDate: "2026-11-20",
          startAt: null,
          endAt: null,
          recurrence: "none",
          repeatUntil: null,
        },
      },
    ],
    "board:sales",
  );
  expect(allDay).toMatchObject({
    startDate: "2026-11-18",
    endDate: "2026-11-20",
    allDay: true,
    startMinute: null,
    endMinute: null,
  });
});

test("records place on their date field; a datetime uses the read's zone; undated records are left out", () => {
  const source = {
    id: "quotes",
    moduleId,
    dateFieldId,
    fieldType: "datetime" as const,
    titleFieldId,
  };
  const items = recordItems(
    [
      {
        id: "r1",
        data: { [dateFieldId]: "2026-11-05T02:00:00Z", [titleFieldId]: "Q-1" },
        displayValues: { [titleFieldId]: "Q-24112 Pacific Rim" },
      },
      { id: "r2", data: { [dateFieldId]: null }, displayValues: {} },
    ],
    source,
    "Asia/Manila",
    "source:quotes",
  );
  expect(items).toEqual([
    {
      key: "source:quotes:r1",
      calendarId: "source:quotes",
      kind: "source",
      title: "Q-24112 Pacific Rim",
      startDate: "2026-11-05",
      endDate: "2026-11-05",
      allDay: false,
      startMinute: 600,
      endMinute: 630,
      location: "",
      repeat: "none",
      authorId: null,
      target: { kind: "record", moduleId, recordId: "r1" },
    },
  ]);
  const [dated] = recordItems(
    [{ id: "r3", data: { [dateFieldId]: "2026-11-13" }, displayValues: {} }],
    { ...source, fieldType: "date" },
    null,
    "source:quotes",
  );
  expect(dated).toMatchObject({
    title: "Record r3",
    allDay: true,
    startDate: "2026-11-13",
    startMinute: null,
  });
});

test("a due card shows its title, a locked record card shows no name", () => {
  const items = dueCardItems(
    [
      {
        id: "c1",
        kind: "objective",
        title: "Update the price list",
        dueOn: "2026-11-02",
        startOn: null,
        stageId: "s1",
        inKanban: true,
        inGantt: true,
        inCalendar: false,
        assigneeId: null,
        record: null,
      },
      {
        id: "c2",
        kind: "record",
        title: null,
        dueOn: "2026-11-03",
        startOn: null,
        stageId: "s1",
        inKanban: true,
        inGantt: true,
        inCalendar: false,
        assigneeId: null,
        record: { locked: true },
      },
      {
        id: "c3",
        kind: "record",
        title: null,
        dueOn: "2026-11-04",
        startOn: null,
        stageId: "s1",
        inKanban: true,
        inGantt: true,
        inCalendar: false,
        assigneeId: null,
        record: {
          locked: false,
          recordId: "r",
          moduleId,
          moduleName: "Quotes",
          title: "Q-24118 Cebu",
        },
      },
    ],
    "due:board",
  );
  expect(items.map((card) => [card.title, card.startDate, card.kind])).toEqual([
    ["Update the price list", "2026-11-02", "due"],
    ["No access to this record", "2026-11-03", "due"],
    ["Q-24118 Cebu", "2026-11-04", "due"],
  ]);
});

test("synced calendar cards render once as all-day board items and hide locked record titles", () => {
  const base = {
    boardId,
    stageId: null,
    rank: null,
    inKanban: false,
    inGantt: false,
    inCalendar: true,
    assigneeId: null,
    labelIds: [],
    checklist: { done: 0, total: 0 },
    archivedAt: null,
    revision: 1,
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: "2026-10-01T00:00:00Z",
    event: null,
  };
  const items = calendarCardItems(
    [
      {
        ...base,
        id: "c-span",
        kind: "objective",
        title: "Booth build",
        startOn: "2026-11-02",
        dueOn: "2026-11-04",
        record: null,
      },
      {
        ...base,
        id: "c-start",
        kind: "objective",
        title: "Kickoff",
        startOn: "2026-11-05",
        dueOn: null,
        record: null,
      },
      {
        ...base,
        id: "c-due",
        kind: "objective",
        title: "Submit invoice",
        startOn: null,
        dueOn: "2026-11-06",
        record: null,
      },
      {
        ...base,
        id: "c-locked",
        kind: "record",
        title: null,
        startOn: null,
        dueOn: "2026-11-07",
        record: { locked: true },
      },
      {
        ...base,
        id: "c-record",
        kind: "record",
        title: null,
        startOn: null,
        dueOn: "2026-11-08",
        record: {
          locked: false,
          recordId: "r",
          moduleId,
          moduleName: "Quotes",
          title: "Q-24118 Cebu",
          fields: [],
          status: null,
        },
      },
      {
        ...base,
        id: "c-undated",
        kind: "objective",
        title: "Undated",
        startOn: null,
        dueOn: null,
        record: null,
      },
    ],
    `board:${boardId}`,
  );
  expect(
    items.map((item) => [
      item.key,
      item.kind,
      item.allDay,
      item.title,
      item.startDate,
      item.endDate,
      item.authorId,
      item.target,
    ]),
  ).toEqual([
    [
      "card:c-span",
      "event",
      true,
      "Booth build",
      "2026-11-02",
      "2026-11-04",
      null,
      { kind: "card", cardId: "c-span", boardId, locked: false },
    ],
    [
      "card:c-start",
      "event",
      true,
      "Kickoff",
      "2026-11-05",
      "2026-11-05",
      null,
      { kind: "card", cardId: "c-start", boardId, locked: false },
    ],
    [
      "card:c-due",
      "event",
      true,
      "Submit invoice",
      "2026-11-06",
      "2026-11-06",
      null,
      { kind: "card", cardId: "c-due", boardId, locked: false },
    ],
    [
      "card:c-locked",
      "event",
      true,
      "No access to this record",
      "2026-11-07",
      "2026-11-07",
      null,
      { kind: "card", cardId: "c-locked", boardId, locked: true },
    ],
    [
      "card:c-record",
      "event",
      true,
      "Q-24118 Cebu",
      "2026-11-08",
      "2026-11-08",
      null,
      { kind: "card", cardId: "c-record", boardId, locked: false },
    ],
  ]);
});

function plain(key: string, patch: Partial<CalendarItem>): CalendarItem {
  return {
    key,
    calendarId: "board:sales",
    kind: "event",
    title: key,
    startDate: "2026-11-02",
    endDate: "2026-11-02",
    allDay: false,
    startMinute: 540,
    endMinute: 600,
    location: "",
    repeat: "none",
    authorId,
    target: { kind: "event", eventId: key, occurrenceDate: "2026-11-02" },
    ...patch,
  };
}

test("hidden calendars, Created by me, and search filter in the browser", () => {
  const items = [
    plain("Mine", {}),
    plain("Theirs", { authorId: otherAuthor }),
    plain("Quote", { calendarId: "source:q", kind: "source", authorId: null }),
  ];
  const keys = (list: CalendarItem[]) => list.map((entry) => entry.key);
  expect(
    keys(
      filterCalendarItems(items, {
        hidden: new Set(["source:q"]),
        show: "all",
        viewerId: authorId,
        search: "",
      }),
    ),
  ).toEqual(["Mine", "Theirs"]);
  expect(
    keys(
      filterCalendarItems(items, {
        hidden: new Set(),
        show: "mine",
        viewerId: authorId,
        search: "",
      }),
    ),
  ).toEqual(["Mine"]);
  expect(
    keys(
      filterCalendarItems(items, {
        hidden: new Set(),
        show: "all",
        viewerId: authorId,
        search: " quo ",
      }),
    ),
  ).toEqual(["Quote"]);
});

test("Upcoming groups from today by day, all day first, a long event once", () => {
  const groups = upcomingGroups(
    [
      plain("later", { startDate: "2026-11-04", endDate: "2026-11-04" }),
      plain("past", { startDate: "2026-10-30", endDate: "2026-10-30" }),
      plain("expo", {
        allDay: true,
        startDate: "2026-10-31",
        endDate: "2026-11-03",
        startMinute: null,
        endMinute: null,
      }),
      plain("noon", { startMinute: 720 }),
      plain("morning", { startMinute: 480 }),
    ],
    "2026-11-02",
  );
  expect(
    groups.map(({ date, items }) => [date, items.map((entry) => entry.key)]),
  ).toEqual([
    ["2026-11-02", ["expo", "morning", "noon"]],
    ["2026-11-04", ["later"]],
  ]);
});

test("a later Upcoming window lists only items that start in it", () => {
  const groups = laterUpcomingGroups(
    [
      plain("crossed", { startDate: "2026-11-01", endDate: "2026-11-05" }),
      plain("starts", { startDate: "2026-11-03", endDate: "2026-11-04" }),
    ],
    "2026-11-03",
  );
  expect(
    groups.map(({ date, items }) => [date, items.map((entry) => entry.key)]),
  ).toEqual([["2026-11-03", ["starts"]]]);
});

test("the empty month names the next event, or says there is none", () => {
  expect(calendarEmptyStatus("October", "Mon, Nov 2")).toEqual({
    message: "No events in October",
    next: {
      text: "Next: Mon, Nov 2",
      name: "Next: Mon, Nov 2, go to the next event",
    },
  });
  expect(calendarEmptyStatus("October", null)).toEqual({
    message: "No upcoming events",
    next: null,
  });
});

test("compact times drop zero minutes in a 12-hour clock and keep a 24-hour clock", () => {
  const twelve = { locale: "en-US", timeFormat: "12h" as const };
  expect(compactTime(540, twelve)).toBe("9am");
  expect(compactTime(630, twelve)).toBe("10:30am");
  expect(compactTime(780, twelve)).toBe("1pm");
  expect(compactTime(780, { locale: "en-US", timeFormat: "24h" })).toBe(
    "13:00",
  );
});

test("hidden calendars persist per viewer and board, and a blocked store hides nothing", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  const key = hiddenCalendarsKey(authorId, boardId);
  expect(key).toBe(`slateops.boards.calendar.hidden.${authorId}.${boardId}`);
  writeHiddenCalendars(() => storage, key, ["source:q", "due:board"]);
  expect(readHiddenCalendars(() => storage, key)).toEqual([
    "source:q",
    "due:board",
  ]);
  const blocked = () => {
    throw new DOMException("blocked", "SecurityError");
  };
  expect(readHiddenCalendars(blocked, key)).toEqual([]);
  expect(() => writeHiddenCalendars(blocked, key, ["x"])).not.toThrow();
  values.set(key, "{not json");
  expect(readHiddenCalendars(() => storage, key)).toEqual([]);
  values.set(key, JSON.stringify([1, "ok"]));
  expect(readHiddenCalendars(() => storage, key)).toEqual(["ok"]);
});

test("an empty view names the filter that emptied it: the search first, then hidden calendars", () => {
  expect(calendarFilterEmpty("  dock  ", 1)).toEqual({
    kind: "search",
    message: 'No events match "dock"',
    action: "Clear search",
  });
  expect(calendarFilterEmpty("", 1)).toEqual({
    kind: "hidden",
    message: "1 calendar hidden",
    action: "Show all",
  });
  expect(calendarFilterEmpty("", 2)).toEqual({
    kind: "hidden",
    message: "2 calendars hidden",
    action: "Show all",
  });
  // With no filter, the empty view is the month's own state.
  expect(calendarFilterEmpty(" ", 0)).toBeNull();
});

test("arrow keys move the focused day by a day or a week, and Home and End keep the week", () => {
  // Week of Mon, Nov 16 to Sun, Nov 22, 2026.
  expect(moveDayFocus("2026-11-18", "ArrowRight", "monday")).toBe("2026-11-19");
  expect(moveDayFocus("2026-11-18", "ArrowLeft", "monday")).toBe("2026-11-17");
  expect(moveDayFocus("2026-11-18", "ArrowDown", "monday")).toBe("2026-11-25");
  expect(moveDayFocus("2026-11-18", "ArrowUp", "monday")).toBe("2026-11-11");
  expect(moveDayFocus("2026-11-18", "Home", "monday")).toBe("2026-11-16");
  expect(moveDayFocus("2026-11-18", "End", "monday")).toBe("2026-11-22");
  expect(moveDayFocus("2026-11-18", "Home", "sunday")).toBe("2026-11-15");
  expect(moveDayFocus("2026-11-18", "Enter", "monday")).toBeNull();
});

test("event menu follows permissions, lifecycle, sync refusals, and surface", () => {
  const oneTime: Occurrence["event"] = {
    ...event,
    recurrence: "none",
    repeatUntil: null,
  };
  const labelsOf = (items: ReturnType<typeof eventMenu>) =>
    items.map((item) => item.label);
  const base = {
    event: oneTime,
    boardActive: true,
    canWrite: true,
    canManage: false,
    viewerId: authorId,
    hasKanbanStages: true,
  };

  const author = eventMenu(base);
  expect(labelsOf(author)).toEqual([
    "Open",
    "Edit",
    "Sync to",
    "Copy link",
    "Archive event",
  ]);
  expect(author.at(-1)?.separated).toBe(true);
  expect(author.find((item) => item.id === "sync")?.submenu?.options).toEqual([
    { id: "kanban", label: "Kanban", reason: null },
    { id: "gantt", label: "Gantt", reason: null },
  ]);

  const syncedOne = eventMenu({
    ...base,
    event: { ...oneTime, inKanban: true },
  });
  expect(
    syncedOne.find((item) => item.id === "sync")?.submenu?.options,
  ).toEqual([{ id: "gantt", label: "Gantt", reason: null }]);
  expect(syncedOne.at(-1)?.label).toBe("Remove or delete…");

  const syncedAll = eventMenu({
    ...base,
    event: { ...oneTime, inKanban: true, inGantt: true },
  });
  expect(syncedAll.some((item) => item.id === "sync")).toBe(false);
  expect(syncedAll.at(-1)?.label).toBe("Remove or delete…");

  expect(
    labelsOf(eventMenu({ ...base, viewerId: otherAuthor, canManage: true })),
  ).toEqual(["Open", "Edit", "Sync to", "Copy link", "Archive event"]);

  const nonAuthorWriter = eventMenu({
    ...base,
    viewerId: otherAuthor,
    event: { ...oneTime, inCalendar: false, inKanban: true },
  });
  expect(labelsOf(nonAuthorWriter)).toEqual(["Open", "Sync to", "Copy link"]);
  expect(
    nonAuthorWriter.find((item) => item.id === "sync")?.submenu?.options,
  ).toEqual([
    { id: "gantt", label: "Gantt", reason: null },
    { id: "calendar", label: "Calendar", reason: EVENT_EDIT_REFUSAL },
  ]);

  expect(labelsOf(eventMenu({ ...base, canWrite: false }))).toEqual([
    "Open",
    "Copy link",
  ]);
  expect(labelsOf(eventMenu({ ...base, boardActive: false }))).toEqual([
    "Open",
    "Copy link",
  ]);
  expect(
    labelsOf(
      eventMenu({
        ...base,
        canManage: true,
        event: { ...oneTime, archived: true },
      }),
    ),
  ).toEqual(["Open", "Copy link"]);

  const repeating = eventMenu({ ...base, event });
  expect(
    repeating.find((item) => item.id === "sync")?.submenu?.options,
  ).toEqual([
    { id: "kanban", label: "Kanban", reason: EVENT_RECURRING_SYNC_REFUSAL },
    { id: "gantt", label: "Gantt", reason: EVENT_RECURRING_SYNC_REFUSAL },
  ]);

  expect(
    eventMenu({ ...base, hasKanbanStages: false }).find(
      (item) => item.id === "sync",
    )?.submenu?.options,
  ).toEqual([
    { id: "kanban", label: "Kanban", reason: CARD_SYNC_NO_STAGES_REASON },
    { id: "gantt", label: "Gantt", reason: null },
  ]);

  expect(
    eventMenu({ ...base, hasKanbanStages: null }).find(
      (item) => item.id === "sync",
    )?.submenu?.options,
  ).toEqual([
    { id: "kanban", label: "Kanban", reason: EVENT_CHECKING_STAGES_REASON },
    { id: "gantt", label: "Gantt", reason: null },
  ]);

  const saving = eventMenu({ ...base, pending: true });
  expect(saving.find((item) => item.id === "edit")?.reason).toBe(
    EVENT_SAVING_REASON,
  );
  expect(saving.find((item) => item.id === "sync")?.reason).toBe(
    EVENT_SAVING_REASON,
  );
  expect(saving.find((item) => item.id === "archive")?.reason).toBe(
    EVENT_SAVING_REASON,
  );
  expect(
    eventMenu({ ...base, hasDraft: true }).find((item) => item.id === "archive")
      ?.reason,
  ).toBe(EVENT_DRAFT_OPEN_REASON);

  expect(labelsOf(eventMenu({ ...base, surface: "sheet" }))).toEqual([
    "Copy link",
    "Archive event",
  ]);
  expect(
    labelsOf(eventMenu({ ...base, canWrite: false, surface: "sheet" })),
  ).toEqual(["Copy link"]);
});

test("empty day menu is offered only to writers and event links stay canonical", () => {
  expect(emptyDayMenu(true)).toEqual([
    { id: "new-event", label: "New event on this day" },
  ]);
  expect(emptyDayMenu(false)).toEqual([]);
  expect(eventLink("https://ops.example", boardId, eventId)).toBe(
    `https://ops.example/boards?board=${boardId}&section=calendar&event=${eventId}`,
  );
});
