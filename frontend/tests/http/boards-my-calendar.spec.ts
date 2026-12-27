import {
  answeredCode,
  expect,
  expectAnsweredReference,
  test,
  type Page,
} from "./helpers/test";
import {
  expectOpenEventStream,
  installOpenViewEventSource,
} from "./helpers/openview-event-source";
import {
  fleetBoard,
  fleetBoardId,
  forkliftEventId,
  installMyCalendarApi,
  inventoryBoardId,
  myCalendarHref,
  myDueCard,
  ordersModuleId,
  ordersSourceId,
  ordersSourceWire,
  otherAuthorId,
  promisedFieldId,
  reviewEventId,
  salesBoard,
  salesBoardId,
  salesDepartmentId,
  townHallEventId,
  viewerId,
  wireEvent,
} from "./helpers/my-calendar-api";

// docs/specs/boards-relayout.md P3b: My calendar across every board the
// person reads (BR22, BR35, BR52, BR53, BR57, BR58).

test.use({ trace: "off", screenshot: "off", video: "off" });

const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "Main navigation" });
const crumbs = (page: Page) =>
  page.getByRole("navigation", { name: "breadcrumb" });

function documentScrolls(page: Page) {
  return page.evaluate(() => ({
    down: document.documentElement.scrollHeight > window.innerHeight + 1,
    across: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
}

test("My calendar opens first in the Boards group and shows every board's events in one read", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  const api = await installMyCalendarApi(page);
  await page.goto("/boards?section=all");
  const rows = sidebar(page).getByRole("list", { name: "Boards" });
  await expect(rows.getByRole("link").first()).toHaveText("My calendar");
  await rows.getByRole("link", { name: "My calendar" }).click();
  await expect(page).toHaveURL(/\/boards\?section=my-calendar$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "My calendar" }),
  ).toBeVisible();
  await expect(crumbs(page)).toHaveText(/^Boards\s*My calendar$/);
  await expect(page.getByText("4 boards", { exact: true })).toBeVisible();
  await expect(rows.getByRole("link", { name: "My calendar" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // No board level and no board tabs: My calendar is no board.
  await expect(page.getByRole("navigation", { name: /views$/ })).toHaveCount(0);
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  for (const name of [
    "Q4 town hall, Company, Fri, Nov 13, 4pm",
    "Customer account review, Sales, Mon, Nov 16, 9am",
    "Forklift breakdown review, Fleet Reliability, Wed, Nov 18, 11am",
  ])
    await expect(
      month.getByRole("button", { name, exact: true }),
    ).toBeVisible();
  // One read covers every board for the window, not one read per board.
  expect(api.occurrenceReads).toEqual([
    "?window_start=2026-11-01&window_end=2026-11-30&limit=100&offset=0",
  ]);
  const rail = page.getByRole("complementary", { name: "Calendars" });
  for (const name of [
    "Company",
    "Sales",
    "Inventory",
    "Fleet Reliability",
    "My cards · Due",
    "Sales Orders · Promised delivery",
  ])
    await expect(
      rail.getByRole("checkbox", { name, exact: true }),
    ).toBeChecked();
  expect(await documentScrolls(page)).toEqual({ down: false, across: false });

  // A board's event change refreshes My calendar from the same stream.
  await page.evaluate(
    (boardId) =>
      (
        window as unknown as {
          __sendOpenViewEvent: (type: string, data: string) => void;
        }
      ).__sendOpenViewEvent(
        "invalidate",
        JSON.stringify({ entity: "board_events", board_id: boardId }),
      ),
    salesBoardId,
  );
  await expect.poll(() => api.occurrenceReads.length).toBe(2);

  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(rail).toHaveCount(0);
  expect(await documentScrolls(page)).toEqual({ down: false, across: false });
  // Phones open on P3a's day list for today; nothing scrolls sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("heading", { name: "Nov 16 – Nov 22", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Selected day" })
      .getByRole("button", { name: /^Forklift breakdown review,/ }),
  ).toContainText("Fleet Reliability");
  expect((await documentScrolls(page)).across).toBe(false);
  // The header is the title, then New event; the board count waits for a
  // wider screen.
  const title = (await page
    .getByRole("heading", { level: 1, name: "My calendar" })
    .boundingBox())!;
  const create = (await page
    .getByRole("button", { name: "New event", exact: true })
    .boundingBox())!;
  expect(create.y).toBeGreaterThanOrEqual(title.y + title.height);
  expect(create.y - (title.y + title.height)).toBeLessThanOrEqual(24);
  await expect(page.getByText("4 boards", { exact: true })).toBeHidden();
});

test("a board whose events cannot be read shows not loaded in its row while the others show", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installMyCalendarApi(page, {
    statuses: {
      [inventoryBoardId]: "unavailable",
      [fleetBoardId]: "occurrence_limit",
    },
    statusReads: 1,
  });
  await page.goto(myCalendarHref());
  const rail = page.getByRole("complementary", { name: "Calendars" });
  const inventory = rail.getByRole("listitem").filter({ hasText: "Inventory" });
  await expect(inventory.getByRole("alert")).toContainText("not loaded ·");
  await expect(
    rail.getByRole("listitem").filter({ hasText: "Fleet Reliability" }),
  ).toContainText("Too many events to show");
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  await expect(
    month.getByRole("button", {
      name: "Customer account review, Sales, Mon, Nov 16, 9am",
      exact: true,
    }),
  ).toBeVisible();
  await expect(month.getByText("Quarterly cycle count")).toHaveCount(0);
  // Below 1440 the Calendars button carries the failure.
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(
    page.getByRole("button", { name: "Calendars, 1 not loaded" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await inventory.getByRole("button", { name: "Try again: Inventory" }).click();
  await expect(
    month.getByRole("button", {
      name: "Quarterly cycle count, Inventory, Thu, Nov 19, 8am",
      exact: true,
    }),
  ).toBeVisible();
  await expect(inventory.getByRole("alert")).toHaveCount(0);
  expect(api.occurrenceReads).toHaveLength(2);
});

test("My calendar shows only the record sources the server returns, and removes one", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installMyCalendarApi(page);
  await page.goto(myCalendarHref());
  const rail = page.getByRole("complementary", { name: "Calendars" });
  const sources = rail.getByRole("list", { name: "My record sources" });
  await expect(sources.getByRole("checkbox")).toHaveCount(1);
  await expect(
    sources.getByRole("checkbox", { name: "Sales Orders · Promised delivery" }),
  ).toBeChecked();
  await expect(
    page.getByRole("button", {
      name: "SO-31057 Cebu Coldchain, Sales Orders · Promised delivery, Tue, Nov 24, all day",
      exact: true,
    }),
  ).toBeVisible();
  // Only the returned source's module is read; nothing else is asked.
  expect(api.recordReads.map((body) => body.module_id)).toEqual([
    ordersModuleId,
  ]);
  await rail
    .getByRole("button", {
      name: "Record source actions, Sales Orders · Promised delivery",
    })
    .click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Hide",
    "Open records without a date",
    "Remove",
  ]);
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Remove source" })
    .click();
  await expect
    .poll(() => api.sourceDeletes)
    .toEqual([`/api/me/calendar-sources/${ordersSourceId}`]);
  await expect(sources.getByRole("checkbox")).toHaveCount(0);
  await expect(
    rail.getByRole("button", { name: "Add record source" }),
  ).toBeVisible();
});

test("a failed record source on My calendar shows in its row, and Retry reads only that source", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const invoicedFieldId = "00000000-0000-4000-8000-000000000f21";
  const api = await installMyCalendarApi(page, {
    sources: [
      {
        ...ordersSourceWire,
        id: "00000000-0000-4000-8000-000000000f20",
        date_field_id: invoicedFieldId,
        field_name: "Invoiced on",
      },
      { ...ordersSourceWire, position: 1 },
    ],
    sourceFailures: 1,
  });
  const readFields = () =>
    api.recordReads
      .map((body) => (body.date_field as { field_id: string }).field_id)
      .sort();
  await page.goto(myCalendarHref());
  const rail = page.getByRole("complementary", { name: "Calendars" });
  const failed = rail
    .getByRole("listitem")
    .filter({ hasText: "Sales Orders · Promised delivery" });
  await expect(failed.getByRole("alert")).toContainText("not loaded ·");
  await expectAnsweredReference(failed);
  // The other source and the boards' events still show.
  await expect(rail.getByRole("alert")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: /^Customer account review, Sales/ }),
  ).toBeVisible();
  expect(readFields()).toEqual([promisedFieldId, invoicedFieldId].sort());
  const eventReads = api.occurrenceReads.length;
  await failed
    .getByRole("button", {
      name: "Try again: Sales Orders · Promised delivery",
    })
    .click();
  await expect(
    page.getByRole("button", {
      name: /^SO-31057 Cebu Coldchain, Sales Orders/,
    }),
  ).toBeVisible();
  await expect(rail.getByRole("alert")).toHaveCount(0);
  await expect(answeredCode(rail)).toHaveCount(0);
  expect(readFields()).toEqual(
    [promisedFieldId, promisedFieldId, invoicedFieldId].sort(),
  );
  expect(api.occurrenceReads).toHaveLength(eventReads);
});

test("a hidden record source on My calendar is not read until it shows again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installMyCalendarApi(page);
  await page.goto(myCalendarHref());
  const order = page.getByRole("button", {
    name: /^SO-31057 Cebu Coldchain, Sales Orders/,
  });
  await expect(order).toBeVisible();
  expect(api.recordReads).toHaveLength(1);
  const source = page
    .getByRole("complementary", { name: "Calendars" })
    .getByRole("checkbox", { name: "Sales Orders · Promised delivery" });
  await source.click();
  await expect(source).not.toBeChecked();
  await expect(order).toHaveCount(0);
  await page.getByRole("button", { name: "Next month", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "December 2026 calendar" }),
  ).toBeVisible();
  await expect.poll(() => api.occurrenceReads.length).toBe(2);
  expect(api.recordReads).toHaveLength(1);
  await source.click();
  await expect.poll(() => api.recordReads.length).toBe(2);
  expect(api.recordReads[1]).toMatchObject({
    from_date: "2026-12-01",
    to_date: "2026-12-31",
  });
});

test("My cards · Due shows the person's cards in their boards' names and opens a card's summary", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installMyCalendarApi(page);
  await page.goto(myCalendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  await expect(
    month.getByRole("button", {
      name: "Due: No access to this record, Fleet Reliability, Fri, Nov 20, due",
      exact: true,
    }),
  ).toBeVisible();
  await month
    .getByRole("button", {
      name: "Due: Update the Q4 price list, Sales, Fri, Nov 20, due",
      exact: true,
    })
    .click();
  const summary = page.getByRole("dialog", {
    name: "Update the Q4 price list",
  });
  await expect(summary.getByText("Sales")).toBeVisible();
  await expect(summary.getByText("Doing")).toBeVisible();
  expect(api.dueReads).toEqual([
    "?from=2026-11-01&to=2026-11-30&limit=100&offset=0",
  ]);
});

test("a Gantt-only due card says No stage and reads no stages", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installMyCalendarApi(page, { ganttOnlyDue: true });
  await page.goto(myCalendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  const due = month.getByRole("button", {
    name: /^Due: Plan the quarter, Sales, Fri, Nov 20, due/,
  });
  await expect(due).toBeVisible();
  await due.click();
  const summary = page.getByRole("dialog", { name: "Plan the quarter" });
  await expect(summary.getByText("No stage", { exact: true })).toBeVisible();
  await expect(summary.getByText("Loading…")).toHaveCount(0);
  expect(api.stageReads).toBe(0);
});

test("New event from My calendar starts with the Board field and names who sees the event", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installMyCalendarApi(page, {
    levels: { sales: "write", fleet: "manage" },
  });
  await page.goto(myCalendarHref());
  await page.getByRole("button", { name: "New event" }).click();
  const editor = page.getByRole("dialog", { name: "New event" });
  const board = editor.getByLabel("Board", { exact: true });
  await expect(board).toBeFocused();
  // Only the boards the person posts on.
  await expect(board.getByRole("option")).toHaveText([
    "Sales",
    "Fleet Reliability",
  ]);
  await expect(
    editor.getByText("Everyone who reads Sales sees this event."),
  ).toBeVisible();
  await board.selectOption({ label: "Fleet Reliability" });
  await expect(
    editor.getByText("Everyone who reads Fleet Reliability sees this event."),
  ).toBeVisible();
  await editor.getByLabel("Event title").fill("Reach truck maintenance");
  await editor.getByRole("button", { name: "Create event" }).click();
  await expect
    .poll(() => api.eventWrites.map((write) => write.path))
    .toEqual([`/api/boards/${fleetBoardId}/events`]);
  expect(api.eventWrites[0].body).toMatchObject({
    board_revision: 7,
    title: "Reach truck maintenance",
  });
  // The saved event's sheet opens with its board.
  const sheet = page.getByRole("dialog", { name: "Reach truck maintenance" });
  await expect(sheet.getByText("Fleet Reliability")).toBeVisible();
});

test("a person who posts nowhere has no New event, and a read-only board's event sheet has no Edit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installMyCalendarApi(page, {
    levels: { sales: "read", fleet: "read" },
  });
  await page.goto(myCalendarHref(`&event=${forkliftEventId}`));
  const sheet = page.getByRole("dialog", { name: "Forklift breakdown review" });
  await expect(sheet.getByText("Fleet Reliability")).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Edit event" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "New event" })).toHaveCount(0);
});

test("?event= on My calendar opens the event's sheet with its board and a link to open it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installMyCalendarApi(page);
  await page.goto(myCalendarHref(`&event=${reviewEventId}`));
  const sheet = page.getByRole("dialog", { name: "Customer account review" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("Sales")).toBeVisible();
  await expect(sheet.getByRole("link", { name: "Open board" })).toHaveAttribute(
    "href",
    `/boards?department=${salesDepartmentId}&section=calendar&event=${reviewEventId}`,
  );
  // The person wrote this Sales event and posts on Sales: Edit and Archive.
  await expect(sheet.getByRole("button", { name: "Edit event" })).toBeVisible();
  await sheet.getByRole("button", { name: "More event actions" }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Copy link",
    "Archive event",
  ]);
  await page.keyboard.press("Escape");
  await sheet.getByRole("button", { name: "Close event" }).click();
  await expect(page).toHaveURL(/\/boards\?section=my-calendar$/);
  // A Company event opens its sheet too; Company is read-only here.
  await page
    .getByRole("button", {
      name: "Q4 town hall, Company, Fri, Nov 13, 4pm",
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`section=my-calendar&event=${townHallEventId}$`),
  );
  const company = page.getByRole("dialog", { name: "Q4 town hall" });
  await expect(
    company.getByRole("link", { name: "Open board" }),
  ).toHaveAttribute(
    "href",
    `/boards?section=calendar&event=${townHallEventId}`,
  );
  await expect(company.getByRole("button", { name: "Edit event" })).toHaveCount(
    0,
  );
  await company.getByRole("button", { name: "More event actions" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Copy link"]);
});

test("the toolbar keeps one row at 1280 in Week while a board is not loaded", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await installMyCalendarApi(page, {
    statuses: { [inventoryBoardId]: "unavailable" },
  });
  await page.goto(myCalendarHref());
  await expect(
    page.getByRole("button", { name: "Calendars, 1 not loaded" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Week", exact: true }).click();
  const toolbar = page.getByRole("group", { name: "Calendar", exact: true });
  await expect(toolbar).toContainText("Nov");
  // One row (BR16): the 32px controls with no second line.
  expect((await toolbar.boundingBox())?.height ?? 0).toBeLessThanOrEqual(40);
});

test("a synced card shows once on its board row, never under My cards · Due, and locked cards hide their title", async ({
  page,
}) => {
  const syncedId = "00000000-0000-4000-8000-000000000f21";
  const lockedSyncedId = "00000000-0000-4000-8000-000000000f22";
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installMyCalendarApi(page, {
    calendarCards: [
      myDueCard(salesBoard, syncedId, {
        title: "Quarter launch",
        start_on: "2026-11-19",
        due_on: "2026-11-19",
        in_calendar: true,
      }),
      myDueCard(fleetBoard, lockedSyncedId, {
        kind: "record",
        title: null,
        due_on: "2026-11-19",
        in_calendar: true,
        record: { locked: true },
      }),
    ],
  });
  await page.goto(myCalendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  const launch = month.getByRole("button", {
    name: "Quarter launch, Sales, Thu, Nov 19, all day",
    exact: true,
  });
  await expect(launch).toBeVisible();
  await expect(month.getByText("Quarter launch")).toHaveCount(1);
  await expect(
    month.getByRole("button", { name: /Due: Quarter launch/ }),
  ).toHaveCount(0);
  const locked = month.getByRole("button", {
    name: "No access to this record, Fleet Reliability, Thu, Nov 19, all day",
    exact: true,
  });
  await expect(locked).toBeVisible();
  await locked.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(api.calendarCardReads).toEqual([
    "?from=2026-11-01&to=2026-11-30&limit=100&offset=0",
  ]);
  // Hiding My cards · Due leaves the synced card visible under Sales.
  const rail = page.getByRole("complementary", { name: "Calendars" });
  await rail.getByRole("checkbox", { name: "My cards · Due" }).uncheck();
  await expect(launch).toBeVisible();
});

test("editing a synced card on My calendar updates a second browser live", async ({
  page,
  browser,
}) => {
  const syncedId = "00000000-0000-4000-8000-000000000f23";
  const sharedCards = [
    myDueCard(salesBoard, syncedId, {
      title: "Renew contract",
      due_on: "2026-11-19",
      in_calendar: true,
    }),
  ];
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  await installMyCalendarApi(page, { cards: sharedCards });

  const otherContext = await browser.newContext();
  const otherPage = await otherContext.newPage();
  try {
    await otherPage.setViewportSize({ width: 390, height: 844 });
    await installOpenViewEventSource(otherPage);
    await installMyCalendarApi(otherPage, { cards: sharedCards });
    await Promise.all([
      page.goto(myCalendarHref()),
      otherPage.goto(myCalendarHref()),
    ]);
    await page
      .getByRole("button", {
        name: "Renew contract, Sales, Thu, Nov 19, all day",
        exact: true,
      })
      .click();
    const sheet = page.getByRole("dialog", { name: "Renew contract" });
    const due = sheet.getByLabel("Due", { exact: true });
    await due.fill("2026-11-20");
    await due.press("Enter");
    await expect.poll(() => sharedCards[0].due_on).toBe("2026-11-20");

    await otherPage.evaluate(
      (boardId) =>
        (
          window as unknown as {
            __sendOpenViewEvent: (type: string, data: string) => void;
          }
        ).__sendOpenViewEvent(
          "invalidate",
          JSON.stringify({ entity: "board_cards", board_id: boardId }),
        ),
      salesBoardId,
    );
    await otherPage.getByRole("button", { name: /^Fri, Nov 20,/ }).click();
    await expect(
      otherPage
        .getByRole("region", { name: "Selected day" })
        .getByRole("button", { name: /^Renew contract,/ }),
    ).toBeVisible();
  } finally {
    await otherContext.close();
  }
});

test("a synced card in a later Upcoming window opens its sheet, keeps its board in the address, and survives a reload", async ({
  page,
}) => {
  const laterId = "00000000-0000-4000-8000-000000000f31";
  const lockedLaterId = "00000000-0000-4000-8000-000000000f32";
  await page.setViewportSize({ width: 1440, height: 900 });
  await installMyCalendarApi(page, {
    calendarCards: [
      myDueCard(salesBoard, laterId, {
        title: "Plan next year",
        start_on: "2027-01-05",
        due_on: "2027-01-06",
        in_calendar: true,
      }),
      myDueCard(fleetBoard, lockedLaterId, {
        kind: "record",
        title: null,
        due_on: "2027-01-07",
        in_calendar: true,
        record: { locked: true },
      }),
    ],
  });
  await page.goto(myCalendarHref("&view=upcoming"));
  await page.getByRole("button", { name: "Show later" }).click();
  const later = page.getByRole("button", { name: /^Plan next year,/ });
  await expect(later).toBeVisible();
  await later.click();
  const sheet = page.getByRole("dialog", { name: "Plan next year" });
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`board=${salesBoardId}`));
  await expect(page).toHaveURL(new RegExp(`card=${laterId}`));
  await page.reload();
  await expect(
    page.getByRole("dialog", { name: "Plan next year" }),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close card" })
    .click();
  await expect(page).not.toHaveURL(/card=/);
  await expect(page).not.toHaveURL(/board=/);
  await page.getByRole("button", { name: "Show later" }).click();
  const locked = page.getByRole("button", {
    name: /^No access to this record,/,
  });
  await expect(locked).toBeVisible();
  await locked.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a missing or unreadable card on My calendar shows the not available sheet, and closing clears the card address", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installMyCalendarApi(page);
  await page.goto(myCalendarHref("&card=00000000-0000-4000-8000-00000000dead"));
  let sheet = page.getByRole("dialog", {
    name: "This card is not available.",
  });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText(
    "It may have been removed, or you may not have access.",
  );
  await sheet.getByRole("button", { name: "Close card" }).click();
  await expect(page).not.toHaveURL(/card=/);

  await page.goto(
    myCalendarHref(
      `&board=${salesBoardId}&card=00000000-0000-4000-8000-00000000beef`,
    ),
  );
  sheet = page.getByRole("dialog", {
    name: "This card is not available.",
  });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Close card" }).click();
  await expect(page).not.toHaveURL(/card=/);
  await expect(page).not.toHaveURL(/board=/);
});

test("a multi-day event and synced card that cross the 42-day edge show once after Show later on My calendar", async ({
  page,
}) => {
  const crossingCardId = "00000000-0000-4000-8000-000000000f33";
  const markerId = "00000000-0000-4000-8000-000000000f34";
  const crossingEventId = "00000000-0000-4000-8000-000000000f0e";
  const crossing = wireEvent(salesBoard, {
    id: crossingEventId,
    title: "Year-end shutdown",
    author: otherAuthorId,
    start: "2026-12-28T22:00:00Z",
    end: "2026-12-31T02:00:00Z",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await installMyCalendarApi(page, {
    extraEvents: [{ board: salesBoard, event: crossing }],
    calendarCards: [
      myDueCard(salesBoard, crossingCardId, {
        title: "Quarter close",
        start_on: "2026-12-28",
        due_on: "2026-12-31",
        in_calendar: true,
      }),
      myDueCard(salesBoard, markerId, {
        title: "Later marker",
        start_on: "2027-01-10",
        due_on: "2027-01-10",
        in_calendar: true,
      }),
    ],
  });
  await page.goto(myCalendarHref("&view=upcoming"));
  const crossingEventButton = page.getByRole("button", {
    name: /^Year-end shutdown,/,
  });
  const crossingCardButton = page.getByRole("button", {
    name: /^Quarter close,/,
  });
  await expect(crossingEventButton).toHaveCount(1);
  await expect(crossingCardButton).toHaveCount(1);
  await page.getByRole("button", { name: "Show later" }).click();
  await expect(
    page.getByRole("button", { name: /^Later marker,/ }),
  ).toBeVisible();
  await expect(crossingEventButton).toHaveCount(1);
  await expect(crossingCardButton).toHaveCount(1);
});

test("the removal dialog closes on My calendar when another person archives the card or takes it out of Calendar", async ({
  page,
}) => {
  const archiveId = "00000000-0000-4000-8000-000000000f35";
  const removeId = "00000000-0000-4000-8000-000000000f36";
  const cards = [
    myDueCard(salesBoard, archiveId, {
      title: "Archive live",
      start_on: "2026-11-19",
      due_on: "2026-11-19",
      in_kanban: true,
      in_gantt: false,
      in_calendar: true,
    }),
    myDueCard(salesBoard, removeId, {
      title: "Remove live",
      start_on: "2026-11-19",
      due_on: "2026-11-19",
      in_kanban: true,
      in_gantt: false,
      in_calendar: true,
    }),
  ];
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  await installMyCalendarApi(page, { cards });
  await page.goto(myCalendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  const sendCards = () =>
    page.evaluate(
      (boardId) =>
        (
          window as unknown as {
            __sendOpenViewEvent: (type: string, data: string) => void;
          }
        ).__sendOpenViewEvent(
          "invalidate",
          JSON.stringify({ entity: "board_cards", board_id: boardId }),
        ),
      salesBoardId,
    );

  await month
    .getByRole("button", {
      name: "Archive live, Sales, Thu, Nov 19, all day",
      exact: true,
    })
    .click();
  const archiveSheet = page.getByRole("dialog", { name: "Archive live" });
  await expect(archiveSheet).toBeVisible();
  await archiveSheet.getByRole("button", { name: "More card actions" }).click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  await expect(
    page.getByRole("alertdialog", {
      name: "Remove from Calendar, or delete everywhere?",
    }),
  ).toBeVisible();
  cards[0].archived_at = "2026-10-01T00:00:00Z";
  await sendCards();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(archiveSheet).toHaveCount(0);
  await expect(page).not.toHaveURL(/card=/);

  await month
    .getByRole("button", {
      name: "Remove live, Sales, Thu, Nov 19, all day",
      exact: true,
    })
    .click();
  const removeSheet = page.getByRole("dialog", { name: "Remove live" });
  await expect(removeSheet).toBeVisible();
  await removeSheet.getByRole("button", { name: "More card actions" }).click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  await expect(
    page.getByRole("alertdialog", {
      name: "Remove from Calendar, or delete everywhere?",
    }),
  ).toBeVisible();
  cards[1].in_calendar = false;
  await sendCards();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(removeSheet).toHaveCount(0);
  await expect(page).not.toHaveURL(/card=/);
});

test("a changed record title refreshes synced and due record cards on My calendar", async ({
  page,
}) => {
  const syncedId = "00000000-0000-4000-8000-000000000f37";
  const dueId = "00000000-0000-4000-8000-000000000f38";
  const recordId = "00000000-0000-4000-8000-000000000f10";
  const record = (title: string) => ({
    locked: false,
    record_id: recordId,
    module_id: ordersModuleId,
    module_name: "Sales Orders",
    title,
    fields: [],
    status: null,
  });
  const synced = myDueCard(salesBoard, syncedId, {
    kind: "record",
    title: null,
    start_on: "2026-11-19",
    due_on: "2026-11-19",
    in_calendar: true,
    record: record("Old synced"),
  });
  const due = myDueCard(salesBoard, dueId, {
    kind: "record",
    title: null,
    due_on: "2026-11-20",
    record: record("Old due"),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  await installMyCalendarApi(page, { cards: [synced, due] });
  await page.goto(myCalendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  await expect(
    month.getByRole("button", {
      name: "Old synced, Sales, Thu, Nov 19, all day",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    month.getByRole("button", {
      name: "Due: Old due, Sales, Fri, Nov 20, due",
      exact: true,
    }),
  ).toBeVisible();
  (synced.record as { title: string }).title = "New synced";
  (due.record as { title: string }).title = "New due";
  await page.evaluate(() =>
    (
      window as unknown as {
        __sendOpenViewEvent: (type: string, data: string) => void;
      }
    ).__sendOpenViewEvent("invalidate", JSON.stringify({ entity: "records" })),
  );
  await expect(
    month.getByRole("button", {
      name: "New synced, Sales, Thu, Nov 19, all day",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    month.getByRole("button", {
      name: "Due: New due, Sales, Fri, Nov 20, due",
      exact: true,
    }),
  ).toBeVisible();
});

test("a resync refreshes an open card sheet on My calendar", async ({
  page,
}) => {
  const cardId = "00000000-0000-4000-8000-000000000f39";
  const card = myDueCard(salesBoard, cardId, {
    title: "Renew contract",
    due_on: "2026-11-19",
    in_calendar: true,
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page, { autoResync: true });
  await installMyCalendarApi(page, { cards: [card] });
  await page.goto(myCalendarHref(`&card=${cardId}`));
  const sheet = page.getByRole("dialog", { name: "Renew contract" });
  await expect(sheet).toBeVisible();
  const title = sheet.getByRole("textbox", { name: "Card title" });
  await expect(title).toHaveValue("Renew contract");
  card.title = "Renew contract again";
  await page.evaluate(() =>
    (
      window as unknown as {
        __sendOpenViewEvent: (type: string, data: string) => void;
      }
    ).__sendOpenViewEvent("resync", "{}"),
  );
  await expect(title).toHaveValue("Renew contract again");
});

test("removing an event from Calendar refreshes My cards · Due", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const eventId = "00000000-0000-4000-8000-000000000f40";
  const cardId = "00000000-0000-4000-8000-000000000f41";
  const synced = {
    ...wireEvent(salesBoard, {
      id: eventId,
      title: "Synced town hall",
      author: viewerId,
      start: "2026-11-18T09:00:00Z",
      end: "2026-11-18T10:00:00Z",
    }),
    in_calendar: true,
    in_kanban: true,
    in_gantt: false,
    card_id: cardId,
    revision: 2,
  };
  const api = await installMyCalendarApi(page, {
    extraEvents: [
      {
        board: salesBoard,
        event: synced as unknown as ReturnType<typeof wireEvent>,
      },
    ],
  });
  let patchBody: Record<string, unknown> | null = null;
  await page.route(
    `**/api/boards/${salesBoardId}/events/${eventId}`,
    (route) => {
      if (route.request().method() === "PATCH") {
        patchBody = route.request().postDataJSON() as Record<string, unknown>;
        return route.fulfill({
          json: {
            id: eventId,
            event_revision: 3,
            board_revision: 5,
            card_id: cardId,
          },
        });
      }
      return route.fulfill({ json: synced });
    },
  );
  await page.goto(myCalendarHref());
  await expect.poll(() => api.dueReads.length).toBeGreaterThan(0);
  const dueBefore = api.dueReads.length;
  await page.getByRole("button", { name: /^Synced town hall, Sales,/ }).click();
  const sheet = page.getByRole("dialog", { name: "Synced town hall" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "More event actions" }).click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Remove from Calendar, or delete everywhere?",
  });
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect.poll(() => patchBody).toMatchObject({ in_calendar: false });
  await expect.poll(() => api.dueReads.length).toBeGreaterThan(dueBefore);
});

test("editing or removing a synced card refreshes My calendar's events", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const cardId = "00000000-0000-4000-8000-000000000f50";
  const api = await installMyCalendarApi(page, {
    cards: [
      myDueCard(salesBoard, cardId, {
        title: "Ripple card",
        start_on: "2026-11-19",
        due_on: "2026-11-19",
        in_calendar: true,
        in_kanban: true,
        in_gantt: false,
      }),
    ],
  });
  await page.goto(myCalendarHref());
  await expect.poll(() => api.occurrenceReads.length).toBe(1);
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  await month
    .getByRole("button", {
      name: "Ripple card, Sales, Thu, Nov 19, all day",
      exact: true,
    })
    .click();
  const sheet = page.getByRole("dialog", { name: "Ripple card" });
  const due = sheet.getByLabel("Due", { exact: true });
  await due.fill("2026-11-20");
  await due.press("Enter");
  await expect.poll(() => api.cardWrites.length).toBeGreaterThan(0);
  await expect.poll(() => api.occurrenceReads.length).toBeGreaterThan(1);
  const beforeRemove = api.occurrenceReads.length;
  await sheet.getByRole("button", { name: "More card actions" }).click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Remove from Calendar, or delete everywhere?",
  });
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => api.occurrenceReads.length)
    .toBeGreaterThan(beforeRemove);
});

test("a board event change refreshes My cards · Due", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  const api = await installMyCalendarApi(page);
  await page.goto(myCalendarHref());
  // The cards show when the first read has ended: an update during that read
  // joins it and sends no second one.
  await expect(
    page.getByRole("button", {
      name: "Due: Update the Q4 price list, Sales, Fri, Nov 20, due",
      exact: true,
    }),
  ).toBeVisible();
  await expect.poll(() => api.dueReads.length).toBeGreaterThan(0);
  await expectOpenEventStream(page);
  const before = api.dueReads.length;
  await page.evaluate(
    (boardId) =>
      (
        window as unknown as {
          __sendOpenViewEvent: (type: string, data: string) => void;
        }
      ).__sendOpenViewEvent(
        "invalidate",
        JSON.stringify({ entity: "board_events", board_id: boardId }),
      ),
    salesBoardId,
  );
  await expect.poll(() => api.dueReads.length).toBeGreaterThan(before);
});
