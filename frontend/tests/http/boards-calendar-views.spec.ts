import {
  authMeBody,
  expect,
  test,
  type Locator,
  type Page,
  answeredHeaders,
  expectAnsweredReference,
} from "./helpers/test";
import {
  expectOpenEventStream,
  installOpenViewEventSource,
} from "./helpers/openview-event-source";
import { wirePagination } from "../helpers/pagination";
import {
  calendarBoardId,
  calendarHref,
  calendarName,
  dueCard,
  installCalendarApi,
  quoteTitleFieldId,
  quotesDepartmentId,
  quotesModuleId,
  sampleOccurrences,
  viewerId,
  wireEvent,
  wireOccurrence,
} from "./helpers/board-calendar-api";
import {
  fleetBoardId,
  installMyCalendarApi,
  myCalendarHref,
} from "./helpers/my-calendar-api";

test.use({ trace: "off", screenshot: "off", video: "off" });

/** Nothing in the chip is cut across or below. */
function wholeTitle(chip: Locator) {
  return chip.evaluate((node) =>
    [...node.querySelectorAll("span")].every(
      (span) =>
        span.scrollWidth <= span.clientWidth + 1 &&
        span.scrollHeight <= span.clientHeight + 1,
    ),
  );
}

function documentScrolls(page: Page) {
  return page.evaluate(() => ({
    down: document.documentElement.scrollHeight > window.innerHeight + 1,
    across: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
}

test("Month draws bars, ruled chips named with their calendar, week numbers, and stays still at 1280×720 and 1440×900", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await installCalendarApi(page);
  await page.goto(calendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  await expect(month).toBeVisible();
  const review = month.getByRole("button", {
    name: `Customer account review, ${calendarName}, Mon, Nov 16, 9am`,
    exact: true,
  });
  await expect(review).toBeVisible();
  await expect(review).toHaveAttribute(
    "title",
    `Customer account review · ${calendarName}`,
  );
  await expect(
    month.getByRole("button", {
      name: `Logistics expo, ${calendarName}, Wed, Nov 18, all day`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(month.getByText("W47", { exact: true })).toBeVisible();
  await expect(
    month.getByRole("button", { name: "Wed, Nov 18, show week", exact: true }),
  ).toHaveAttribute("aria-current", "date");
  // The time is never cut, and a title takes two lines while its day has
  // room (Nov 23 has no all-day bar above it).
  const roomy = month.getByRole("button", {
    name: `Customer account review, ${calendarName}, Mon, Nov 23, 9am`,
    exact: true,
  });
  const chip = await roomy.boundingBox();
  const time = await roomy.getByText("9am", { exact: true }).boundingBox();
  expect(chip).not.toBeNull();
  expect(time).not.toBeNull();
  expect(time!.x + time!.width).toBeLessThanOrEqual(
    chip!.x + chip!.width + 0.5,
  );
  expect(chip!.height).toBeGreaterThan(30);
  expect(await wholeTitle(roomy)).toBe(true);
  expect(await documentScrolls(page)).toEqual({ down: false, across: false });
  // Below 1440 the calendar list folds into the toolbar.
  await expect(
    page.getByRole("complementary", { name: "Calendars" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Calendars", exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: calendarName }),
  ).toBeChecked();
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 1440, height: 900 });
  const rail = page.getByRole("complementary", { name: "Calendars" });
  await expect(rail).toBeVisible();
  await expect(
    rail.getByRole("checkbox", { name: "Cards · Due" }),
  ).toBeChecked();
  expect(await documentScrolls(page)).toEqual({ down: false, across: false });
  // With the rail open the cells are narrowest, and a timed title still
  // reads whole in two lines: its time starts line 1 (BR55).
  expect(await wholeTitle(roomy)).toBe(true);
  // The rail's lists are sections of the page, not of a missing h2.
  const levels = await page.evaluate(() =>
    [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((heading) =>
      Number(heading.tagName[1]),
    ),
  );
  expect(
    levels.filter((level, index) => index > 0 && level > levels[index - 1] + 1),
  ).toEqual([]);
});

test("Week sizes blocks by duration, sets overlaps side by side, keeps all-day items above, and opens at 7 AM", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const api = await installCalendarApi(page);
  await page.goto(calendarHref("&view=week"));
  await expect(
    page.getByRole("heading", { name: "Nov 16 – Nov 22, 2026", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => api.windowReads.at(-1))
    .toEqual({ start: "2026-11-16", end: "2026-11-22" });
  const wednesday = page.getByRole("group", { name: "Wed, Nov 18" });
  const pricing = await wednesday
    .getByRole("button", { name: /^Pricing review,/ })
    .boundingBox();
  const quotes = await wednesday
    .getByRole("button", { name: /^Quote approvals,/ })
    .boundingBox();
  expect(pricing).not.toBeNull();
  expect(quotes).not.toBeNull();
  // Side by side: separate columns, overlapping rows; 90 minutes is taller.
  expect(quotes!.x).toBeGreaterThanOrEqual(pricing!.x + pricing!.width - 1);
  expect(quotes!.y).toBeLessThan(pricing!.y + pricing!.height);
  expect(pricing!.height).toBeGreaterThan(quotes!.height);
  await expect(
    page.getByRole("button", { name: /^Logistics expo,.*all day$/ }),
  ).toBeVisible();
  await expect(
    wednesday.getByRole("button", { name: /^Pricing review,/ }),
  ).toContainText("10am–11:30am · Room 1");
  expect(await documentScrolls(page)).toEqual({ down: false, across: false });
});

test("Upcoming lists from today by day, names a series' repeat in its row, and Show later reads the next 42 days", async ({
  page,
}) => {
  const api = await installCalendarApi(page);
  await page.goto(calendarHref("&view=upcoming"));
  const today = page.getByRole("region", { name: "Wed, Nov 18" });
  await expect(today.getByText("Wed, Nov 18 · Today")).toBeVisible();
  await expect(
    today.getByRole("button", { name: /^Logistics expo,/ }),
  ).toContainText("All day · to Nov 20");
  const monday = page.getByRole("region", { name: "Mon, Nov 23" });
  await expect(
    monday.getByRole("button", { name: /^Customer account review,/ }),
  ).toContainText("Weekly");
  await expect(page.getByRole("region", { name: "Mon, Nov 16" })).toHaveCount(
    0,
  );
  expect(api.windowReads).toContainEqual({
    start: "2026-11-18",
    end: "2026-12-29",
  });
  await page.getByRole("button", { name: "Show later" }).click();
  await expect
    .poll(() => api.windowReads)
    .toContainEqual({ start: "2026-12-30", end: "2027-02-09" });
});

test("an empty month points to the next event and goes there, or says there is none", async ({
  page,
}) => {
  const api = await installCalendarApi(page, {
    today: "2026-10-26",
    occurrences: () => [],
    nextOccurrence: (window) =>
      window.start === "2026-10-01" ? { date: "2026-11-02" } : null,
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(calendarHref());
  await expect(
    page.getByRole("status").filter({ hasText: "No events in October" }),
  ).toBeVisible();
  // The empty month says so on its own grid, so the toolbar stays one row.
  const october = page.getByRole("region", { name: "October 2026 calendar" });
  await expect(october.getByText("No events in October")).toBeVisible();
  const toolbar = page.getByRole("group", { name: "Calendar", exact: true });
  expect((await toolbar.boundingBox())!.height).toBeLessThanOrEqual(36);
  await october
    .getByRole("button", {
      name: "Next: Mon, Nov 2, go to the next event",
      exact: true,
    })
    .click();
  const november = page.getByRole("heading", {
    name: "November 2026",
    exact: true,
  });
  await expect(november).toBeVisible();
  // The button left with the empty month, so the new period takes focus.
  await expect(november).toBeFocused();
  await expect
    .poll(() => api.windowReads.at(-1))
    .toEqual({ start: "2026-11-01", end: "2026-11-30" });
  // December has no event, record, or due card, and nothing comes later.
  await page.getByRole("button", { name: "Next month", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "No upcoming events" }),
  ).toBeVisible();
});

test("a phone opens on today's day list, Month shows dots and the day's rows, and nothing scrolls sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installCalendarApi(page);
  await page.goto(calendarHref());
  await expect(
    page.getByRole("button", { name: "Week", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("heading", { name: "Nov 16 – Nov 22", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^Wed, Nov 18, 3 items$/ }),
  ).toHaveAttribute("aria-pressed", "true");
  const day = page.getByRole("region", { name: "Selected day" });
  await expect(
    day.getByRole("button", { name: /^Pricing review,/ }),
  ).toContainText(calendarName);
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Nov 2026", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Mon, Nov 23, 1 item", exact: true })
    .click();
  await expect(
    day.getByRole("button", { name: /^Customer account review,/ }),
  ).toBeVisible();
  for (const name of ["Previous month", "Next month", "Today", "Month"]) {
    const box = await page
      .getByRole("button", { name, exact: true })
      .boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
  expect((await documentScrolls(page)).across).toBe(false);
});

test("Created by me filters events in the browser, and Archived lists archived events for managers", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installCalendarApi(page);
  await page.goto(calendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  await expect(
    month.getByRole("button", { name: /^Pricing review,/ }),
  ).toBeVisible();
  const reads = api.windowReads.length;
  await page.getByRole("button", { name: "Show: All" }).click();
  await page
    .getByRole("menuitemradio", { name: "Created by me", exact: true })
    .click();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("show") === "mine",
  );
  await expect(
    month.getByRole("button", { name: /^Pricing review,/ }),
  ).toHaveCount(0);
  await expect(
    month.getByRole("button", { name: /^Customer account review,/ }).first(),
  ).toBeVisible();
  expect(api.windowReads.length).toBe(reads);
  await page.getByRole("button", { name: "Show: Created by me" }).click();
  await page
    .getByRole("menuitemradio", { name: "Archived", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Archived events" }),
  ).toBeVisible();
  expect(
    api.eventListReads.some((query) => query.includes("archived=archived")),
  ).toBe(true);
});

test("at 1280×720 every Month target is at least 24px tall and shows whole, and a full day still counts +n more", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await installCalendarApi(page);
  await page.goto(calendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  await expect(
    month.getByRole("button", { name: "Wed, Nov 18, show week", exact: true }),
  ).toBeVisible();
  await expect(
    month.getByRole("button", { name: /^\d+ more on Wed, Nov 18$/ }),
  ).toBeVisible();
  // Day numbers, chips, bars and "+n more": none is under the WCAG 2.5.8
  // floor, and none is cut by its week row.
  const small = await month.evaluate((region) =>
    [...region.querySelectorAll("button")].flatMap((button) => {
      const box = button.getBoundingClientRect();
      const week = button.parentElement!.parentElement!.getBoundingClientRect();
      return box.height < 24 || box.bottom > week.bottom + 0.5
        ? [`${button.getAttribute("aria-label")} ${box.height}`]
        : [];
    }),
  );
  expect(small).toEqual([]);
  expect(await documentScrolls(page)).toEqual({ down: false, across: false });
});

test("closing an event returns focus to its chip, and a day number's week takes focus at its title", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCalendarApi(page);
  await page.goto(calendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  const chip = month.getByRole("button", {
    name: `Customer account review, ${calendarName}, Mon, Nov 16, 9am`,
    exact: true,
  });
  await chip.click();
  const sheet = page.getByRole("dialog", { name: "Customer account review" });
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(chip).toBeFocused();

  await month
    .getByRole("button", { name: "Wed, Nov 18, show week", exact: true })
    .click();
  const week = page.getByRole("heading", {
    name: "Nov 16 – Nov 22, 2026",
    exact: true,
  });
  await expect(week).toBeVisible();
  await expect(week).toBeFocused();
});

test("a search or a hidden calendar that empties the month says so, with the step that undoes it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCalendarApi(page);
  await page.goto(calendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  await expect(
    month.getByRole("button", { name: /^Pricing review,/ }),
  ).toBeVisible();
  await page.getByRole("searchbox", { name: "Search events" }).fill("zzz");
  await expect(month.getByText('No events match "zzz"')).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: 'No events match "zzz"' }),
  ).toBeAttached();
  await month
    .getByRole("button", { name: "Clear search", exact: true })
    .click();
  await expect(
    page.getByRole("searchbox", { name: "Search events" }),
  ).toHaveValue("");
  await expect(
    month.getByRole("button", { name: /^Pricing review,/ }),
  ).toBeVisible();

  const rail = page.getByRole("complementary", { name: "Calendars" });
  for (const name of [calendarName, "Cards · Due", "Quotes · Valid until"])
    await rail.getByRole("checkbox", { name }).uncheck();
  await expect(month.getByText("3 calendars hidden")).toBeVisible();
  await month.getByRole("button", { name: "Show all", exact: true }).click();
  await expect(
    rail.getByRole("checkbox", { name: calendarName }),
  ).toBeChecked();
  await expect(
    month.getByRole("button", { name: /^Pricing review,/ }),
  ).toBeVisible();
});

test("the month's day numbers and the mini month are one Tab stop each, moved with arrow keys", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCalendarApi(page);
  await page.goto(calendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  const today = month.getByRole("button", {
    name: "Wed, Nov 18, show week",
    exact: true,
  });
  await expect(today).toHaveAttribute("tabindex", "0");
  await expect(
    month.locator('button[aria-label$=", show week"][tabindex="0"]'),
  ).toHaveCount(1);
  await today.focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    month.getByRole("button", { name: "Thu, Nov 19, show week", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    month.getByRole("button", { name: "Thu, Nov 26, show week", exact: true }),
  ).toBeFocused();

  const rail = page.getByRole("complementary", { name: "Calendars" });
  await expect(
    rail.locator('button[aria-label^="Go to "][tabindex="0"]'),
  ).toHaveCount(1);
  const mini = rail.getByRole("button", { name: "Go to Wed, Nov 18" });
  await mini.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(
    rail.getByRole("button", { name: "Go to Tue, Nov 17" }),
  ).toBeFocused();
});

test("an alert above the month keeps its bars at 1280×720, and the page still does not scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await installCalendarApi(page);
  await page.route(`**/api/boards/${calendarBoardId}/my-access`, (route) =>
    route.fulfill({
      status: 500,
      headers: answeredHeaders,
      json: { detail: "unavailable" },
    }),
  );
  await page.goto(calendarHref());
  await expect(
    page.getByText("Could not check edit access.", { exact: false }),
  ).toBeVisible();
  await expectAnsweredReference(
    page.getByRole("alert").filter({ hasText: "Could not check edit access." }),
  );
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  // A week row keeps a lane for its bars, so the expo is not "+1 more".
  await expect(
    month.getByRole("button", {
      name: `Logistics expo, ${calendarName}, Wed, Nov 18, all day`,
      exact: true,
    }),
  ).toBeVisible();
  expect((await documentScrolls(page)).down).toBe(false);
});

test("at 1280 a one-day all-day block in Week wraps its title to two lines, as Month does", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const renewal = wireEvent({
    id: "00000000-0000-4000-8000-000000000e91",
    // Short words wrap to two lines across column widths (CI draws scrollbars).
    title: "Quarterly plan and budget talk",
    author: "00000000-0000-4000-8000-000000000e92",
    allDay: true,
    start: "2026-11-17",
    end: "2026-11-17",
  });
  await installCalendarApi(page, {
    occurrences: () => [
      wireOccurrence(renewal, "2026-11-17", "2026-11-17", "2026-11-17"),
    ],
  });
  await page.goto(calendarHref("&view=week"));
  const block = page.getByRole("button", {
    name: /^Quarterly plan and budget talk,.*all day$/,
  });
  await expect(block).toBeVisible();
  // The whole title shows: nothing is cut across or below.
  expect(
    await block.evaluate((node) =>
      [...node.querySelectorAll("span")].every(
        (span) =>
          span.scrollWidth <= span.clientWidth + 1 &&
          span.scrollHeight <= span.clientHeight + 1,
      ),
    ),
  ).toBe(true);
  expect((await block.boundingBox())!.height).toBeGreaterThan(30);
});

test("a synced card shows once on the board calendar as an all-day item, never under Cards · Due, at 1440 and 390", async ({
  page,
}) => {
  const syncedId = "00000000-0000-4000-8000-000000000c11";
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installCalendarApi(page, {
    calendarCards: [
      dueCard(syncedId, "2026-11-20", {
        title: "Harbor launch",
        start_on: "2026-11-19",
        due_on: "2026-11-20",
        in_calendar: true,
      }),
    ],
  });
  await page.goto(calendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  const chip = month.getByRole("button", {
    name: `Harbor launch, ${calendarName}, Thu, Nov 19, all day`,
    exact: true,
  });
  await expect(chip).toBeVisible();
  await expect(month.getByText("Harbor launch")).toHaveCount(1);
  await expect(
    month.getByRole("button", { name: /Due: Harbor launch/ }),
  ).toHaveCount(0);
  expect(
    api.cardReads.some((query) => query.includes("exclude_in_calendar=true")),
  ).toBe(true);
  expect(api.cardReads.some((query) => query.includes("tab=calendar"))).toBe(
    true,
  );
  // Hiding Cards · Due keeps the synced card visible on the board calendar.
  const rail = page.getByRole("complementary", { name: "Calendars" });
  await rail.getByRole("checkbox", { name: "Cards · Due" }).uncheck();
  await expect(chip).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /^Thu, Nov 19,/ }).click();
  await expect(
    page
      .getByRole("region", { name: "Selected day" })
      .getByRole("button", { name: /^Harbor launch,/ }),
  ).toHaveCount(1);
  expect((await documentScrolls(page)).across).toBe(false);
});

test("a locked record card synced to Calendar shows locked and never opens a sheet", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const lockedSyncedId = "00000000-0000-4000-8000-000000000c12";
  await installCalendarApi(page, {
    calendarCards: [
      dueCard(lockedSyncedId, "2026-11-19", {
        kind: "record",
        title: null,
        in_calendar: true,
        record: { locked: true },
      }),
    ],
  });
  await page.goto(calendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  const lockedChip = month.getByRole("button", {
    name: `No access to this record, ${calendarName}, Thu, Nov 19, all day`,
    exact: true,
  });
  await expect(lockedChip).toBeVisible();
  await lockedChip.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("editing a synced card's date on Calendar refuses clearing the last date and updates a second browser live", async ({
  page,
  browser,
}) => {
  const syncedId = "00000000-0000-4000-8000-000000000c13";
  const sharedCards = [
    dueCard(syncedId, "2026-11-19", {
      title: "Ship crates",
      start_on: null,
      due_on: "2026-11-19",
      in_kanban: true,
      in_gantt: true,
      in_calendar: true,
    }),
  ];
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  const api = await installCalendarApi(page, { cards: sharedCards });

  const otherContext = await browser.newContext();
  const otherPage = await otherContext.newPage();
  try {
    await otherPage.setViewportSize({ width: 1440, height: 900 });
    await installOpenViewEventSource(otherPage);
    await installCalendarApi(otherPage, { cards: sharedCards });
    await Promise.all([
      page.goto(calendarHref()),
      otherPage.goto(calendarHref()),
    ]);
    const month = page.getByRole("region", { name: "November 2026 calendar" });
    const otherMonth = otherPage.getByRole("region", {
      name: "November 2026 calendar",
    });
    await expect(
      otherMonth.getByRole("button", {
        name: `Ship crates, ${calendarName}, Thu, Nov 19, all day`,
        exact: true,
      }),
    ).toBeVisible();

    await month
      .getByRole("button", {
        name: `Ship crates, ${calendarName}, Thu, Nov 19, all day`,
        exact: true,
      })
      .click();
    const sheet = page.getByRole("dialog", { name: "Ship crates" });
    await expect(sheet).toBeVisible();
    // Clearing the only date is refused with the plain-word Calendar message.
    const due = sheet.getByLabel("Due", { exact: true });
    await due.fill("");
    await due.press("Enter");
    await expect(sheet.getByRole("alert")).toContainText(
      "Remove this item from Calendar before clearing its dates.",
    );

    await due.fill("2026-11-24");
    await due.press("Enter");
    await expect.poll(() => sharedCards[0].due_on).toBe("2026-11-24");
    await expect(sheet.getByRole("status").first()).toContainText("Due saved.");
    await sheet.getByRole("button", { name: "Close card" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(
      month.getByRole("button", {
        name: `Ship crates, ${calendarName}, Tue, Nov 24, all day`,
        exact: true,
      }),
    ).toBeVisible();

    // The second browser receives the board_cards invalidation and updates live.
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
      calendarBoardId,
    );
    await expect(
      otherMonth.getByRole("button", {
        name: `Ship crates, ${calendarName}, Tue, Nov 24, all day`,
        exact: true,
      }),
    ).toBeVisible();
    expect(api.cardWrites.at(-1)).toMatchObject({
      method: "PATCH",
      body: { due_on: "2026-11-24" },
    });
  } finally {
    await otherContext.close();
  }
});

test("removing a synced card from Calendar only keeps it in other tabs, and a refusal keeps the dialog open", async ({
  page,
}) => {
  const syncedId = "00000000-0000-4000-8000-000000000c14";
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  const api = await installCalendarApi(page, {
    calendarCards: [
      dueCard(syncedId, "2026-11-19", {
        title: "Board card",
        in_kanban: true,
        in_gantt: false,
        in_calendar: true,
      }),
    ],
  });
  await page.goto(calendarHref(`&card=${syncedId}`));
  const sheet = page.getByRole("dialog", { name: "Board card" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "More card actions" }).click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Remove from Calendar, or delete everywhere?",
  });
  await expect(dialog.getByText("Keeps this item in Kanban.")).toBeVisible();
  // First attempt fails with a stale revision; the dialog stays open and shows the error.
  const targetCard = api.cards.find((card) => card.id === syncedId)!;
  targetCard.revision += 1;
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "Someone changed this card first.",
  );
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`card=${syncedId}`));
  // After a live update refreshes the card's revision, Remove succeeds.
  const readsBefore = api.cardReads.length;
  await page.evaluate(
    (boardId) =>
      (
        window as unknown as {
          __sendOpenViewEvent: (type: string, data: string) => void;
        }
      ).__sendOpenViewEvent(
        "invalidate",
        JSON.stringify({ entity: "board_cards", board_id: boardId }),
      ),
    calendarBoardId,
  );
  await expect.poll(() => api.cardReads.length).toBeGreaterThan(readsBefore);
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(sheet).toHaveCount(0);
  expect([
    targetCard.in_calendar,
    targetCard.in_kanban,
    targetCard.archived_at,
  ]).toEqual([false, true, null]);
});

test("a synced card in a later Upcoming window opens its sheet, and a locked one opens nothing", async ({
  page,
}) => {
  const laterId = "00000000-0000-4000-8000-000000000c15";
  const lockedLaterId = "00000000-0000-4000-8000-000000000c16";
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCalendarApi(page, {
    calendarCards: [
      dueCard(laterId, "2027-01-06", {
        title: "Plan next year",
        start_on: "2027-01-05",
        due_on: "2027-01-06",
        in_calendar: true,
      }),
      dueCard(lockedLaterId, "2027-01-07", {
        kind: "record",
        title: null,
        in_calendar: true,
        record: { locked: true },
      }),
    ],
  });
  await page.goto(calendarHref("&view=upcoming"));
  await page.getByRole("button", { name: "Show later" }).click();
  const later = page.getByRole("button", { name: /^Plan next year,/ });
  await expect(later).toBeVisible();
  await later.click();
  const sheet = page.getByRole("dialog", { name: "Plan next year" });
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`card=${laterId}`));
  await sheet.getByRole("button", { name: "Close card" }).click();
  await expect(sheet).toHaveCount(0);
  const locked = page.getByRole("button", {
    name: /^No access to this record,/,
  });
  await expect(locked).toBeVisible();
  await locked.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("when synced cards fail to load, the board Calendar shows its events with the error and Retry", async ({
  page,
}) => {
  const syncedId = "00000000-0000-4000-8000-000000000c17";
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCalendarApi(page, {
    calendarCardFailures: 1,
    calendarCards: [
      dueCard(syncedId, "2026-11-19", {
        title: "Harbor launch",
        in_calendar: true,
      }),
    ],
  });
  await page.goto(calendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  await expect(
    month.getByRole("button", {
      name: `Customer account review, ${calendarName}, Mon, Nov 16, 9am`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Synced cards could not be loaded. Try again."),
  ).toBeVisible();
  await expect(
    month.getByRole("button", { name: /^Harbor launch,/ }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    month.getByRole("button", {
      name: `Harbor launch, ${calendarName}, Thu, Nov 19, all day`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Synced cards could not be loaded. Try again."),
  ).toHaveCount(0);
});

test("a multi-day event and synced card that cross the 42-day edge show once after Show later", async ({
  page,
}) => {
  const crossingCardId = "00000000-0000-4000-8000-000000000c18";
  const markerId = "00000000-0000-4000-8000-000000000c19";
  const crossingEventId = "00000000-0000-4000-8000-000000000b05";
  const crossing = wireEvent({
    id: crossingEventId,
    title: "Year-end shutdown",
    author: viewerId,
    allDay: true,
    start: "2026-12-28",
    end: "2026-12-31",
  });
  const crossingOccurrence = wireOccurrence(
    crossing,
    "2026-12-28",
    "2026-12-28",
    "2026-12-31",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCalendarApi(page, {
    occurrences: (window) => [
      ...sampleOccurrences().filter(
        (item) =>
          item.date <= window.end &&
          (item.event.all_day ? item.end : item.date) >= window.start,
      ),
      ...(crossingOccurrence.date <= window.end &&
      crossingOccurrence.end >= window.start
        ? [crossingOccurrence]
        : []),
    ],
    calendarCards: [
      dueCard(crossingCardId, "2026-12-31", {
        title: "Quarter close",
        start_on: "2026-12-28",
        due_on: "2026-12-31",
        in_calendar: true,
      }),
      dueCard(markerId, "2027-01-10", {
        title: "Later marker",
        start_on: "2027-01-10",
        due_on: "2027-01-10",
        in_calendar: true,
      }),
    ],
  });
  await page.goto(calendarHref("&view=upcoming"));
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

test("the removal dialog closes when another person archives the card or takes it out of Calendar", async ({
  page,
}) => {
  const archiveId = "00000000-0000-4000-8000-000000000c1a";
  const removeId = "00000000-0000-4000-8000-000000000c1b";
  const cards = [
    dueCard(archiveId, "2026-11-19", {
      title: "Archive live",
      start_on: "2026-11-19",
      due_on: "2026-11-19",
      in_kanban: true,
      in_gantt: false,
      in_calendar: true,
    }),
    dueCard(removeId, "2026-11-19", {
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
  await installCalendarApi(page, { cards });
  await page.goto(calendarHref());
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
      calendarBoardId,
    );

  await month
    .getByRole("button", {
      name: `Archive live, ${calendarName}, Thu, Nov 19, all day`,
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
      name: `Remove live, ${calendarName}, Thu, Nov 19, all day`,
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

test("a changed record title refreshes synced and due record cards on the board Calendar", async ({
  page,
}) => {
  const syncedId = "00000000-0000-4000-8000-000000000c1c";
  const dueId = "00000000-0000-4000-8000-000000000c1d";
  const recordId = "00000000-0000-4000-8000-000000000d41";
  const record = (title: string) => ({
    locked: false,
    record_id: recordId,
    module_id: quotesModuleId,
    module_name: "Quotes",
    title,
    fields: [],
    status: null,
  });
  const synced = dueCard(syncedId, "2026-11-19", {
    kind: "record",
    title: null,
    start_on: "2026-11-19",
    due_on: "2026-11-19",
    in_calendar: true,
    record: record("Old synced"),
  });
  const due = dueCard(dueId, "2026-11-20", {
    kind: "record",
    title: null,
    record: record("Old due"),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  await installCalendarApi(page, { cards: [synced, due] });
  await page.goto(calendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  await expect(
    month.getByRole("button", {
      name: `Old synced, ${calendarName}, Thu, Nov 19, all day`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    month.getByRole("button", {
      name: "Due: Old due, Cards · Due, Fri, Nov 20, due",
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
      name: `New synced, ${calendarName}, Thu, Nov 19, all day`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    month.getByRole("button", {
      name: "Due: New due, Cards · Due, Fri, Nov 20, due",
      exact: true,
    }),
  ).toBeVisible();
});

test("editing a record's title from its card sheet refreshes the synced record card", async ({
  page,
}) => {
  const recordId = "00000000-0000-4000-8000-000000000d42";
  const cardId = "00000000-0000-4000-8000-000000000c1e";
  const card = dueCard(cardId, "2026-11-19", {
    kind: "record",
    title: null,
    start_on: "2026-11-19",
    due_on: "2026-11-19",
    in_calendar: true,
    record: {
      locked: false,
      record_id: recordId,
      module_id: quotesModuleId,
      module_name: "Quotes",
      title: "Old quote",
      fields: [],
      status: null,
    },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installCalendarApi(page, { cards: [card] });
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: viewerId,
        role: "member",
        access: [
          {
            department_id: quotesDepartmentId,
            module_id: quotesModuleId,
            level: "write",
          },
        ],
      }),
    }),
  );
  let recordTitle = "Old quote";
  const recordWire = () => ({
    id: recordId,
    module_id: quotesModuleId,
    data: { [quoteTitleFieldId]: recordTitle },
    calculated: {},
    display_values: {},
    guard_warnings: [],
    created_at: "2026-10-01T00:00:00Z",
    updated_at: "2026-10-01T00:00:00Z",
    deleted_at: null,
    is_deleted: false,
    performed_by: null,
  });
  await page.route(`**/api/records/${recordId}`, (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON() as {
        data: Record<string, unknown>;
      };
      recordTitle = String(body.data[quoteTitleFieldId] ?? recordTitle);
      const stored = api.cards[0];
      if (stored.record && typeof stored.record === "object")
        (stored.record as { title?: string }).title = recordTitle;
    }
    return route.fulfill({ json: recordWire() });
  });
  const field = {
    id: quoteTitleFieldId,
    module_id: quotesModuleId,
    name: "Quote",
    type: "text",
    required: false,
    position: 0,
    config: {},
  };
  await page.route(
    `**/api/views/data-sources/${quotesModuleId}/fields**`,
    (route) =>
      route.fulfill({
        json: {
          items: [field],
          pagination: wirePagination({ limit: 25, count: 1, total: 1 }),
        },
      }),
  );
  await page.route(
    (url) => url.pathname === "/api/views/data-sources",
    (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: quotesModuleId,
              name: "Quotes",
              department_id: quotesDepartmentId,
              title_field_id: quoteTitleFieldId,
            },
          ],
          pagination: wirePagination({ limit: 25, count: 1, total: 1 }),
        },
      }),
  );
  await page.goto(calendarHref());
  await page
    .getByRole("region", { name: "November 2026 calendar" })
    .getByRole("button", {
      name: `Old quote, ${calendarName}, Thu, Nov 19, all day`,
      exact: true,
    })
    .click();
  const sheet = page.getByRole("dialog");
  await expect(page.getByRole("dialog", { name: "Old quote" })).toBeVisible();
  await sheet.getByRole("tab", { name: "Details" }).click();
  await sheet.getByRole("button", { name: "Edit record" }).click();
  await sheet
    .getByRole("textbox", { name: "Quote", exact: true })
    .fill("Revised quote");
  await sheet.getByRole("button", { name: "Save changes" }).click();
  await expect(
    sheet.getByRole("button", { name: "Edit record" }),
  ).toBeVisible();
  await sheet.getByRole("button", { name: "Close card" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(
    page
      .getByRole("region", { name: "November 2026 calendar" })
      .getByRole("button", {
        name: `Revised quote, ${calendarName}, Thu, Nov 19, all day`,
        exact: true,
      }),
  ).toBeVisible();
});

test("an off-window card opened by its link shows its loaded assignee", async ({
  page,
}) => {
  const cardId = "00000000-0000-4000-8000-000000000c1f";
  const personId = "00000000-0000-4000-8000-000000000a1f";
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCalendarApi(page, {
    level: "read",
    cards: [
      dueCard(cardId, "2027-01-05", {
        title: "Far card",
        start_on: null,
        due_on: "2027-01-05",
        assignee_id: personId,
        in_calendar: true,
      }),
    ],
  });
  await page.route(`**/api/users/${personId}/card`, (route) =>
    route.fulfill({
      json: {
        display_name: "Mara Cruz",
        job_title: null,
        avatar_url: null,
        email: null,
        phone: null,
        bio: null,
      },
    }),
  );
  await page.goto(calendarHref(`&card=${cardId}`));
  const sheet = page.getByRole("dialog", { name: "Far card" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("Mara Cruz", { exact: true })).toBeVisible();
});

test("a new event syncs to Kanban and Gantt, and a repeating event shows the plain refusal", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCalendarApi(page);
  let created: Record<string, unknown> | null = null;
  await page.route(`**/api/boards/${calendarBoardId}/events`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    created = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({
      status: 201,
      json: {
        id: "00000000-0000-4000-8000-00000000c901",
        event_revision: 1,
        board_revision: 2,
        card_id: "00000000-0000-4000-8000-00000000c902",
      },
    });
  });
  await page.goto(calendarHref());
  await page.getByRole("button", { name: "New event", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New event" });
  await editor.getByLabel("Event title").fill("Synced planning");
  const sync = editor.getByRole("group", { name: "Sync to other" });
  await sync.getByText("Kanban", { exact: true }).click();
  await sync.getByText("Gantt", { exact: true }).click();
  await expect(sync.getByRole("checkbox", { name: "Kanban" })).toBeChecked();
  await expect(sync.getByRole("checkbox", { name: "Gantt" })).toBeChecked();
  await editor.getByRole("button", { name: "Create event" }).click();
  await expect.poll(() => created).not.toBeNull();
  expect(created).toMatchObject({
    title: "Synced planning",
    in_kanban: true,
    in_gantt: true,
  });
  expect(created).not.toHaveProperty("in_calendar");
  await expect(editor).toHaveCount(0);
  await page.goto(calendarHref());

  let posts = 0;
  await page.unroute(`**/api/boards/${calendarBoardId}/events`);
  await page.route(`**/api/boards/${calendarBoardId}/events`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts += 1;
    return route.fulfill({ status: 500, json: { detail: "Unexpected" } });
  });
  await page.getByRole("button", { name: "New event", exact: true }).click();
  const repeatEditor = page.getByRole("dialog", { name: "New event" });
  await repeatEditor.getByLabel("Event title").fill("Weekly planning");
  const repeatSync = repeatEditor.getByRole("group", { name: "Sync to other" });
  await repeatSync.getByText("Gantt", { exact: true }).click();
  await repeatEditor.getByLabel("Repeats").selectOption("weekly");
  await repeatEditor.getByLabel("Repeat until").fill("2026-12-28");
  const refusal =
    "Repeating events stay in Calendar. Turn off Repeat to sync to Kanban or Gantt.";
  await expect(repeatEditor.getByRole("note")).toContainText(refusal);
  await repeatEditor.getByRole("button", { name: "Create event" }).click();
  await expect(repeatEditor.getByRole("alert")).toContainText(refusal);
  expect(posts).toBe(0);
});

test("an event sheet syncs to Gantt and names its synced tabs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const eventId = "00000000-0000-4000-8000-00000000c911";
  const cardId = "00000000-0000-4000-8000-00000000c912";
  const synced: Record<string, unknown> = {
    ...wireEvent({
      id: eventId,
      title: "Synced review",
      author: viewerId,
      allDay: true,
      start: "2026-11-18",
      end: "2026-11-18",
    }),
    in_calendar: true,
    in_kanban: true,
    in_gantt: false,
    card_id: cardId,
    revision: 2,
  };
  const occurrence = wireOccurrence(
    synced as unknown as ReturnType<typeof wireEvent>,
    "2026-11-18",
    "2026-11-18",
    "2026-11-18",
  );
  await installCalendarApi(page, {
    occurrences: (window) =>
      window.start <= "2026-11-18" && window.end >= "2026-11-18"
        ? [occurrence]
        : [],
  });
  let patchBody: Record<string, unknown> | null = null;
  await page.route(
    `**/api/boards/${calendarBoardId}/events/${eventId}`,
    (route) => {
      if (route.request().method() === "PATCH") {
        patchBody = route.request().postDataJSON() as Record<string, unknown>;
        synced.in_gantt = true;
        synced.revision = 3;
        synced.board_revision = 2;
        return route.fulfill({
          json: {
            id: eventId,
            event_revision: 3,
            board_revision: 2,
            card_id: cardId,
          },
        });
      }
      return route.fulfill({ json: synced });
    },
  );
  await page.goto(calendarHref());
  await page
    .getByRole("button", {
      name: `Synced review, ${calendarName}, Wed, Nov 18, all day`,
      exact: true,
    })
    .click();
  const sheet = page.getByRole("dialog", { name: "Synced review" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText(/Also in Kanban/)).toBeVisible();
  const sync = sheet.getByRole("region", { name: "Sync" });
  await expect(
    sync.getByRole("button", { name: "Sync to Gantt", exact: true }),
  ).toBeVisible();
  await expect(
    sync.getByRole("button", { name: "Sync to Kanban", exact: true }),
  ).toHaveCount(0);
  await sync
    .getByRole("button", { name: "Sync to Gantt", exact: true })
    .click();
  await expect
    .poll(() => patchBody)
    .toEqual({
      board_revision: 1,
      event_revision: 2,
      in_gantt: true,
    });
  await expect(sheet.getByText(/Also in Kanban, Gantt/)).toBeVisible();
});

test("removing an event from Calendar warns that reminders pause and hides it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const eventId = "00000000-0000-4000-8000-00000000c921";
  const cardId = "00000000-0000-4000-8000-00000000c922";
  const synced: Record<string, unknown> = {
    ...wireEvent({
      id: eventId,
      title: "Reminder review",
      author: viewerId,
      allDay: true,
      start: "2026-11-18",
      end: "2026-11-18",
    }),
    in_calendar: true,
    in_kanban: true,
    in_gantt: false,
    card_id: cardId,
    revision: 2,
    reminders: ["1d"],
  };
  const occurrence = wireOccurrence(
    synced as unknown as ReturnType<typeof wireEvent>,
    "2026-11-18",
    "2026-11-18",
    "2026-11-18",
  );
  await installCalendarApi(page, {
    occurrences: (window) =>
      synced.in_calendar === true &&
      window.start <= "2026-11-18" &&
      window.end >= "2026-11-18"
        ? [occurrence]
        : [],
  });
  let patchBody: Record<string, unknown> | null = null;
  await page.route(
    `**/api/boards/${calendarBoardId}/events/${eventId}`,
    (route) => {
      if (route.request().method() === "PATCH") {
        patchBody = route.request().postDataJSON() as Record<string, unknown>;
        synced.in_calendar = false;
        return route.fulfill({
          json: {
            id: eventId,
            event_revision: 3,
            board_revision: 2,
            card_id: cardId,
          },
        });
      }
      return route.fulfill({ json: synced });
    },
  );
  await page.goto(calendarHref());
  const chip = page.getByRole("button", {
    name: `Reminder review, ${calendarName}, Wed, Nov 18, all day`,
    exact: true,
  });
  await chip.click();
  const sheet = page.getByRole("dialog", { name: "Reminder review" });
  await sheet.getByRole("button", { name: "More event actions" }).click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Remove from Calendar, or delete everywhere?",
  });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText("Reminders pause while it is not in Calendar.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    dialog.getByText("Delete everywhere", { exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect
    .poll(() => patchBody)
    .toEqual({
      board_revision: 1,
      event_revision: 2,
      in_calendar: false,
    });
  await expect(sheet).toHaveCount(0);
  await expect(chip).toHaveCount(0);
});

test("an off-Calendar event link in the calendar address opens its active card tab", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const eventId = "00000000-0000-4000-8000-00000000c931";
  const cardId = "00000000-0000-4000-8000-00000000c932";
  const moved = {
    ...wireEvent({
      id: eventId,
      title: "Moved review",
      author: viewerId,
      allDay: true,
      start: "2026-11-18",
      end: "2026-11-18",
    }),
    in_calendar: false,
    in_kanban: true,
    in_gantt: false,
    card_id: cardId,
    revision: 2,
  };
  await installCalendarApi(page, { occurrences: () => [] });
  await page.route(
    `**/api/boards/${calendarBoardId}/events/${eventId}`,
    (route) => route.fulfill({ json: moved }),
  );
  await page.goto(calendarHref(`&event=${eventId}`));
  await expect
    .poll(
      () =>
        new URL(page.url()).searchParams.get("section") +
        "|" +
        new URL(page.url()).searchParams.get("card") +
        "|" +
        new URL(page.url()).searchParams.has("event"),
    )
    .toBe(`kanban|${cardId}|false`);
});

test("restoring an archived event asks for a stage only when its Kanban stage is gone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const eventId = "00000000-0000-4000-8000-00000000c941";
  const cardId = "00000000-0000-4000-8000-00000000c942";
  const todoId = "00000000-0000-4000-8000-00000000c943";
  const doingId = "00000000-0000-4000-8000-00000000c944";
  await installCalendarApi(page, { level: "manage" });
  const archivedEvent = {
    ...wireEvent({
      id: eventId,
      title: "Archived review",
      author: viewerId,
      allDay: true,
      start: "2026-11-18",
      end: "2026-11-18",
    }),
    in_calendar: true,
    in_kanban: true,
    in_gantt: false,
    card_id: cardId,
    archived: true,
    revision: 2,
    board_revision: 2,
  };
  await page.route(`**/api/boards/${calendarBoardId}/events?**`, (route) =>
    route.fulfill({
      json: {
        items: [archivedEvent],
        pagination: {
          limit: 25,
          offset: 0,
          count: 1,
          total: 1,
          has_more: false,
          total_is_capped: false,
        },
        board_revision: 2,
      },
    }),
  );
  const stages = [
    {
      id: todoId,
      board_id: calendarBoardId,
      name: "To do",
      color: null,
      wip_limit: null,
      card_sort: "manual",
      position: 0,
      revision: 1,
      archived_at: null,
      card_count: 0,
    },
    {
      id: doingId,
      board_id: calendarBoardId,
      name: "Doing",
      color: null,
      wip_limit: null,
      card_sort: "manual",
      position: 1,
      revision: 1,
      archived_at: null,
      card_count: 0,
    },
  ];
  await page.route(`**/api/boards/${calendarBoardId}/stages**`, (route) =>
    route.fulfill({
      json: {
        items: stages,
        pagination: {
          limit: 100,
          offset: 0,
          count: 2,
          total: 2,
          has_more: false,
          total_is_capped: false,
        },
      },
    }),
  );
  const restoreBodies: Record<string, unknown>[] = [];
  await page.route(
    `**/api/boards/${calendarBoardId}/events/${eventId}/restore`,
    (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      restoreBodies.push(body);
      if (!("stage_id" in body))
        return route.fulfill({
          status: 409,
          json: {
            detail: {
              code: "stage_unavailable",
              message: "The stage is archived or not on this Board",
            },
          },
        });
      return route.fulfill({
        json: {
          id: eventId,
          event_revision: 3,
          board_revision: 3,
          card_id: cardId,
        },
      });
    },
  );
  await page.goto(calendarHref("&show=archived"));
  await page.getByRole("button", { name: "Restore Archived review" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Restore event?" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("combobox", { name: "Stage", exact: true }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: "Restore event" }).click();
  const stage = dialog.getByRole("combobox", { name: "Stage", exact: true });
  await expect(stage).toBeVisible();
  await stage.selectOption(doingId);
  await dialog.getByRole("button", { name: "Restore event" }).click();
  await expect
    .poll(() => restoreBodies)
    .toEqual([
      { board_revision: 2, event_revision: 2 },
      { board_revision: 2, event_revision: 2, stage_id: doingId },
    ]);
  await expect(dialog).toHaveCount(0);
});

test("syncing an event refreshes the board calendar's due cards", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const eventId = "00000000-0000-4000-8000-00000000c951";
  const cardId = "00000000-0000-4000-8000-00000000c952";
  const synced: Record<string, unknown> = {
    ...wireEvent({
      id: eventId,
      title: "Due refresh review",
      author: viewerId,
      allDay: true,
      start: "2026-11-18",
      end: "2026-11-18",
    }),
    in_calendar: true,
    in_kanban: false,
    in_gantt: false,
    card_id: cardId,
    revision: 2,
  };
  const occurrence = wireOccurrence(
    synced as unknown as ReturnType<typeof wireEvent>,
    "2026-11-18",
    "2026-11-18",
    "2026-11-18",
  );
  const api = await installCalendarApi(page, {
    occurrences: (window) =>
      window.start <= "2026-11-18" && window.end >= "2026-11-18"
        ? [occurrence]
        : [],
  });
  let patchBody: Record<string, unknown> | null = null;
  await page.route(
    `**/api/boards/${calendarBoardId}/events/${eventId}`,
    (route) => {
      if (route.request().method() === "PATCH") {
        patchBody = route.request().postDataJSON() as Record<string, unknown>;
        return route.fulfill({
          json: {
            id: eventId,
            event_revision: 3,
            board_revision: 2,
            card_id: cardId,
          },
        });
      }
      return route.fulfill({ json: synced });
    },
  );
  await page.goto(calendarHref());
  const dueReads = () =>
    api.cardReads.filter((query) => query.includes("exclude_in_calendar=true"))
      .length;
  await expect.poll(dueReads).toBeGreaterThan(0);
  const before = dueReads();
  await page
    .getByRole("button", {
      name: `Due refresh review, ${calendarName}, Wed, Nov 18, all day`,
      exact: true,
    })
    .click();
  const sheet = page.getByRole("dialog", { name: "Due refresh review" });
  await expect(sheet).toBeVisible();
  await sheet
    .getByRole("region", { name: "Sync" })
    .getByRole("button", { name: "Sync to Gantt", exact: true })
    .click();
  await expect.poll(() => patchBody).toMatchObject({ in_gantt: true });
  await expect.poll(dueReads).toBeGreaterThan(before);
});

test("My calendar's new event Kanban sync follows the chosen board's stages", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installMyCalendarApi(page, {
    levels: { sales: "write", fleet: "manage" },
  });
  await page.route(`**/api/boards/${fleetBoardId}/stages**`, (route) =>
    route.fulfill({
      json: {
        items: [],
        pagination: {
          limit: 100,
          offset: 0,
          count: 0,
          total: 0,
          has_more: false,
          total_is_capped: false,
        },
      },
    }),
  );
  await page.goto(myCalendarHref());
  await page.getByRole("button", { name: "New event" }).click();
  const editor = page.getByRole("dialog", { name: "New event" });
  const sync = editor.getByRole("group", { name: "Sync to other" });
  const kanban = sync.getByRole("checkbox", { name: "Kanban" });
  await expect(kanban).toBeEnabled();
  await sync.getByText("Kanban", { exact: true }).click();
  await expect(kanban).toBeChecked();
  await editor
    .getByLabel("Board", { exact: true })
    .selectOption({ label: "Fleet Reliability" });
  await expect(kanban).toBeDisabled();
  await expect(kanban).not.toBeChecked();
  await expect(
    sync.getByText("No stages on Kanban yet. Add a stage on Kanban first.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(sync.getByRole("link", { name: "Open Kanban" })).toHaveAttribute(
    "href",
    `/boards?board=${fleetBoardId}&section=kanban`,
  );
});

test("a board event change refreshes Cards · Due on the open Calendar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  const api = await installCalendarApi(page);
  await page.goto(calendarHref());
  const dueReads = () =>
    api.cardReads.filter((query) => query.includes("exclude_in_calendar=true"))
      .length;
  await expect.poll(dueReads).toBeGreaterThan(0);
  await expectOpenEventStream(page);
  const before = dueReads();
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
    calendarBoardId,
  );
  await expect.poll(dueReads).toBeGreaterThan(before);
});

test("syncing an event to Calendar names Calendar in the done notice", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const eventId = "00000000-0000-4000-8000-00000000c961";
  const returning: Record<string, unknown> = {
    ...wireEvent({
      id: eventId,
      title: "Return review",
      author: viewerId,
      allDay: true,
      start: "2026-11-18",
      end: "2026-11-18",
    }),
    in_calendar: false,
    in_kanban: false,
    in_gantt: false,
    card_id: null,
    revision: 2,
  };
  await installCalendarApi(page, { occurrences: () => [] });
  let patchBody: Record<string, unknown> | null = null;
  await page.route(
    `**/api/boards/${calendarBoardId}/events/${eventId}`,
    (route) => {
      if (route.request().method() === "PATCH") {
        patchBody = route.request().postDataJSON() as Record<string, unknown>;
        return route.fulfill({
          json: {
            id: eventId,
            event_revision: 3,
            board_revision: 2,
            card_id: null,
          },
        });
      }
      return route.fulfill({ json: returning });
    },
  );
  await page.goto(calendarHref(`&event=${eventId}`));
  const sheet = page.getByRole("dialog", { name: "Return review" });
  await expect(sheet).toBeVisible();
  await sheet
    .getByRole("region", { name: "Sync" })
    .getByRole("button", { name: "Sync to Calendar", exact: true })
    .click();
  await expect
    .poll(() => patchBody)
    .toEqual({
      board_revision: 1,
      event_revision: 2,
      in_calendar: true,
    });
  await expect(
    page.getByText("Synced to Calendar.", { exact: true }),
  ).toBeVisible();
});

test("a sync error on one event does not show on the next event sheet", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const firstId = "00000000-0000-4000-8000-00000000c971";
  const secondId = "00000000-0000-4000-8000-00000000c972";
  const firstEvent: Record<string, unknown> = {
    ...wireEvent({
      id: firstId,
      title: "First sync error",
      author: viewerId,
      allDay: true,
      start: "2026-11-18",
      end: "2026-11-18",
    }),
    in_calendar: true,
    in_kanban: false,
    in_gantt: false,
    card_id: null,
    revision: 2,
  };
  const secondEvent: Record<string, unknown> = {
    ...wireEvent({
      id: secondId,
      title: "Second sync error",
      author: viewerId,
      allDay: true,
      start: "2026-11-19",
      end: "2026-11-19",
    }),
    in_calendar: true,
    in_kanban: false,
    in_gantt: false,
    card_id: null,
    revision: 2,
  };
  const firstOccurrence = wireOccurrence(
    firstEvent as unknown as ReturnType<typeof wireEvent>,
    "2026-11-18",
    "2026-11-18",
    "2026-11-18",
  );
  const secondOccurrence = wireOccurrence(
    secondEvent as unknown as ReturnType<typeof wireEvent>,
    "2026-11-19",
    "2026-11-19",
    "2026-11-19",
  );
  await installCalendarApi(page, {
    occurrences: (window) => [
      ...(window.start <= "2026-11-18" && window.end >= "2026-11-18"
        ? [firstOccurrence]
        : []),
      ...(window.start <= "2026-11-19" && window.end >= "2026-11-19"
        ? [secondOccurrence]
        : []),
    ],
  });
  await page.route(
    `**/api/boards/${calendarBoardId}/events/${firstId}`,
    (route) => {
      if (route.request().method() === "PATCH")
        return route.fulfill({
          status: 409,
          json: {
            detail: {
              code: "stale_event_revision",
              message: "Changed elsewhere",
            },
          },
        });
      return route.fulfill({ json: firstEvent });
    },
  );
  await page.route(
    `**/api/boards/${calendarBoardId}/events/${secondId}`,
    (route) => route.fulfill({ json: secondEvent }),
  );
  await page.goto(calendarHref());
  await page
    .getByRole("button", {
      name: `First sync error, ${calendarName}, Wed, Nov 18, all day`,
      exact: true,
    })
    .click();
  const firstSheet = page.getByRole("dialog", { name: "First sync error" });
  await firstSheet
    .getByRole("region", { name: "Sync" })
    .getByRole("button", { name: "Sync to Gantt", exact: true })
    .click();
  await expect(firstSheet.getByRole("alert")).toContainText(
    "The change was not saved. Try again.",
  );
  await firstSheet.getByRole("button", { name: "Close event" }).click();
  await page
    .getByRole("button", {
      name: `Second sync error, ${calendarName}, Thu, Nov 19, all day`,
      exact: true,
    })
    .click();
  const secondSheet = page.getByRole("dialog", { name: "Second sync error" });
  await expect(secondSheet).toBeVisible();
  await expect(secondSheet.getByRole("alert")).toHaveCount(0);
});
