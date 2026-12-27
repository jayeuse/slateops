import {
  answeredCode,
  answeredHeaders,
  expect,
  expectAnsweredReference,
  heldResponse,
  test,
  type Page,
} from "./helpers/test";
import {
  calendarHref,
  installCalendarApi,
  quotesModuleId,
  quotesSourceId,
  validUntilFieldId,
} from "./helpers/board-calendar-api";

test.use({ trace: "off", screenshot: "off", video: "off" });

/** The Quotes module and its two date fields, for Add record source. */
async function routeQuotesModule(page: Page): Promise<void> {
  await page.route("**/api/views/data-sources?**", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: quotesModuleId,
            name: "Quotes",
            department_id: "00000000-0000-4000-8000-000000000a05",
            title_field_id: "00000000-0000-4000-8000-000000000a07",
          },
        ],
        pagination: {
          limit: 100,
          offset: 0,
          count: 1,
          total: 1,
          has_more: false,
          total_is_capped: false,
        },
      },
    }),
  );
  await page.route(
    `**/api/views/data-sources/${quotesModuleId}/fields?**`,
    (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: validUntilFieldId,
              module_id: quotesModuleId,
              name: "Valid until",
              type: "date",
              required: false,
              position: 1,
              config: {},
            },
            {
              id: "00000000-0000-4000-8000-000000000a11",
              module_id: quotesModuleId,
              name: "Sent on",
              type: "datetime",
              required: false,
              position: 2,
              config: {},
            },
          ],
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
}

test("record sources and due cards show on their dates, a hidden calendar stays hidden after a reload", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installCalendarApi(page);
  await page.goto(calendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  const quote = month.getByRole("button", {
    name: "Q-24112 Pacific Rim, Quotes · Valid until, Thu, Nov 19, all day",
    exact: true,
  });
  await expect(quote).toBeVisible();
  await expect(quote).toHaveAttribute("data-calendar-item", "source");
  // One window read per visible source for the month.
  expect(
    api.recordReads.filter(
      (body) =>
        (body as { from_date: string }).from_date === "2026-11-01" &&
        (body as { to_date: string }).to_date === "2026-11-30",
    ),
  ).toHaveLength(1);
  const due = month.getByRole("button", {
    name: /^Due: Update the price list, Cards · Due, Fri, Nov 20, due$/,
  });
  await expect(due).toContainText("Due Update the price list");
  await expect(
    month.getByRole("button", {
      name: /^Due: No access to this record, Cards · Due/,
    }),
  ).toBeVisible();
  await due.click();
  const summary = page.getByRole("dialog", { name: "Update the price list" });
  await expect(summary.getByText("Doing", { exact: true })).toBeVisible();
  await expect(summary.getByText("Fri, Nov 20, 2026")).toBeVisible();
  await expect(summary.getByText("Nobody", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  const rail = page.getByRole("complementary", { name: "Calendars" });
  await rail.getByRole("checkbox", { name: "Quotes · Valid until" }).click();
  await expect(quote).toHaveCount(0);
  await page.reload();
  await expect(
    month.getByRole("button", { name: /^Customer account review,/ }).first(),
  ).toBeVisible();
  await expect(
    rail.getByRole("checkbox", { name: "Quotes · Valid until" }),
  ).not.toBeChecked();
  await expect(quote).toHaveCount(0);
  // A hidden source is not read.
  const before = api.recordReads.length;
  await page.getByRole("button", { name: "Next month", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "December 2026", exact: true }),
  ).toBeVisible();
  expect(api.recordReads.length).toBe(before);
});

test("a manager adds a record source, reads the limit as a sentence, opens undated records, and removes a source", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installCalendarApi(page);
  await routeQuotesModule(page);
  await page.goto(calendarHref());
  const rail = page.getByRole("complementary", { name: "Calendars" });
  await rail.getByRole("button", { name: "Add record source" }).click();
  const dialog = page.getByRole("dialog", { name: "Add record source" });
  await dialog.getByLabel("Module").selectOption(quotesModuleId);
  // A field that is already a source is not offered again.
  await expect(dialog.getByLabel("Date field").locator("option")).toHaveText([
    "Choose a date field",
    "Sent on",
  ]);
  await dialog.getByLabel("Date field").selectOption({ label: "Sent on" });
  api.limitRefusal = true;
  await dialog.getByRole("button", { name: "Add source" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "This calendar already has 5 record sources. Remove one to add another.",
  );
  api.limitRefusal = false;
  await dialog.getByRole("button", { name: "Add source" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    rail.getByRole("checkbox", { name: "Quotes · Sent on" }),
  ).toBeChecked();

  await rail
    .getByRole("button", {
      name: "Record source actions, Quotes · Valid until",
    })
    .click();
  const undated = page.getByRole("menuitem", {
    name: "Open records without a date",
  });
  const href = await undated.getAttribute("href");
  expect(href).toContain(`module=${quotesModuleId}`);
  const changes = new URL(href!, "http://x").searchParams.get("changes")!;
  expect(
    JSON.parse(
      Buffer.from(
        changes.replaceAll("-", "+").replaceAll("_", "/"),
        "base64",
      ).toString(),
    ),
  ).toEqual({
    d: {
      filters: [
        {
          fieldId: validUntilFieldId,
          expectedType: "date",
          operator: "empty",
          value: null,
        },
      ],
    },
  });
  await page.getByRole("menuitem", { name: "Add to My calendar" }).click();
  await expect
    .poll(() => api.myCalendarWrites)
    .toEqual([{ module_id: quotesModuleId, date_field_id: validUntilFieldId }]);

  await rail
    .getByRole("button", {
      name: "Record source actions, Quotes · Valid until",
    })
    .click();
  await page.getByRole("menuitem", { name: "Remove", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "Remove record source?" })
    .getByRole("button", { name: "Remove source" })
    .click();
  await expect(
    rail.getByRole("checkbox", { name: "Quotes · Valid until" }),
  ).toHaveCount(0);
  expect(
    api.sourceWrites.map(({ method, path }) => [method, path]),
  ).toContainEqual([
    "DELETE",
    `/api/boards/00000000-0000-4000-8000-000000000a01/calendar-sources/${quotesSourceId}`,
  ]);
});

test("a Gantt-only due card on the board calendar says No stage without a stages read", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installCalendarApi(page, { ganttOnlyDue: true });
  await page.goto(calendarHref());
  const month = page.getByRole("region", { name: "November 2026 calendar" });
  const due = month.getByRole("button", {
    name: /^Due: Plan the quarter, Cards · Due, Sat, Nov 21, due/,
  });
  await expect(due).toBeVisible();
  await due.click();
  const summary = page.getByRole("dialog", { name: "Plan the quarter" });
  await expect(summary.getByText("No stage", { exact: true })).toBeVisible();
  await expect(summary.getByText("Loading…")).toHaveCount(0);
  expect(api.stageReads).toBe(0);
});

test("a failed source read shows in its row as not loaded, and Retry recovers it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installCalendarApi(page, { sourceFailures: 1 });
  await page.goto(calendarHref());
  const rail = page.getByRole("complementary", { name: "Calendars" });
  await expect(rail.getByText("not loaded ·")).toBeVisible();
  await expectAnsweredReference(
    rail.getByRole("listitem").filter({ hasText: "Quotes · Valid until" }),
  );
  // The board's own events still show.
  await expect(
    page.getByRole("button", { name: /^Customer account review,/ }).first(),
  ).toBeVisible();
  expect(api.recordReads).toHaveLength(1);
  const eventReads = api.windowReads.length;
  await rail
    .getByRole("button", { name: "Try again: Quotes · Valid until" })
    .click();
  await expect(
    page.getByRole("button", { name: /^Q-24112 Pacific Rim, Quotes/ }),
  ).toBeVisible();
  await expect(rail.getByText("not loaded ·")).toHaveCount(0);
  await expect(answeredCode(rail)).toHaveCount(0);
  // Try again reads the source only, never the board's events.
  expect(api.recordReads).toHaveLength(2);
  expect(api.windowReads).toHaveLength(eventReads);
});

test("a source the viewer cannot read stays hidden, with no placeholder and no read", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The server returns only the sources whose module the viewer reads.
  const api = await installCalendarApi(page, { level: "read", sources: [] });
  await page.goto(calendarHref());
  await expect(
    page.getByRole("button", { name: /^Customer account review,/ }).first(),
  ).toBeVisible();
  const rail = page.getByRole("complementary", { name: "Calendars" });
  await expect(
    rail.getByRole("heading", { name: "Record sources" }),
  ).toHaveCount(0);
  await expect(
    rail.getByRole("button", { name: "Add record source" }),
  ).toHaveCount(0);
  await expect(page.getByText("Quotes")).toHaveCount(0);
  expect(api.recordReads).toEqual([]);
});

// TASK-0061 rule 6 (Human Owner, 2026-11-14): a primary button that waits
// says why, as its accessible description.
test("Add source says why it waits until a module and a date field are chosen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCalendarApi(page);
  await routeQuotesModule(page);
  await page.goto(calendarHref());
  const rail = page.getByRole("complementary", { name: "Calendars" });
  await rail.getByRole("button", { name: "Add record source" }).click();
  const dialog = page.getByRole("dialog", { name: "Add record source" });
  const add = dialog.getByRole("button", { name: "Add source" });
  await expect(add).toHaveAccessibleDescription("Choose a module first.");
  await dialog.getByLabel("Module").selectOption(quotesModuleId);
  await expect(add).toHaveAccessibleDescription("Choose a date field first.");
  await dialog.getByLabel("Date field").selectOption({ label: "Sent on" });
  await expect(add).toHaveAccessibleDescription("");
  await expect(add).toBeEnabled();
});

test("a failed read of the date fields shows an error block with its code", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCalendarApi(page);
  await routeQuotesModule(page);
  await page.route(
    `**/api/views/data-sources/${quotesModuleId}/fields?**`,
    (route) =>
      route.fulfill({
        status: 500,
        headers: answeredHeaders,
        json: { detail: "Unavailable" },
      }),
  );
  await page.goto(calendarHref());
  await page
    .getByRole("complementary", { name: "Calendars" })
    .getByRole("button", { name: "Add record source" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Add record source" });
  await dialog.getByLabel("Module").selectOption(quotesModuleId);
  const failure = dialog.locator('[data-slot="alert"]');
  await expect(failure).toContainText("The modules could not be loaded.");
  await expect(answeredCode(failure)).toBeVisible();
});

// TASK-0061 rule 4 (Human Owner, 2026-11-14): a busy primary button keeps its
// width and its focus, shows its pendingLabel, and ignores another press.
test("Add source keeps its width and focus and sends one request while it adds", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installCalendarApi(page);
  await routeQuotesModule(page);
  const hold = heldResponse();
  await page.route("**/api/boards/*/calendar-sources", async (route) => {
    if (route.request().method() === "POST") {
      hold.enter();
      await hold.released;
    }
    await route.fallback();
  });
  await page.goto(calendarHref());
  const rail = page.getByRole("complementary", { name: "Calendars" });
  await rail.getByRole("button", { name: "Add record source" }).click();
  const dialog = page.getByRole("dialog", { name: "Add record source" });
  await dialog.getByLabel("Module").selectOption(quotesModuleId);
  await dialog.getByLabel("Date field").selectOption({ label: "Sent on" });
  const add = dialog.getByRole("button", { name: "Add source" });
  await expect(add).toBeEnabled();
  const idle = await add.boundingBox();
  expect(idle).not.toBeNull();

  try {
    // The keyboard press keeps the test free of engine focus-on-click rules.
    await add.focus();
    await page.keyboard.press("Enter");
    await hold.entered;
    const busy = dialog.getByRole("button", { name: "Adding…", exact: true });
    await expect(busy).toHaveAttribute("aria-busy", "true");
    await expect(busy).toBeFocused();
    expect((await busy.boundingBox())?.width).toBe(idle?.width);
    await page.keyboard.press("Enter");
  } finally {
    hold.release();
  }
  await expect(dialog).toBeHidden();
  expect(
    api.sourceWrites.filter(({ method }) => method === "POST"),
  ).toHaveLength(1);
});
