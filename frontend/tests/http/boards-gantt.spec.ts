import {
  expect,
  settleReact,
  test,
  type Page,
  modalStatus,
} from "./helpers/test";
import {
  installOpenViewEventSource,
  sendOpenViewEvent,
} from "./helpers/openview-event-source";
import { boardId, userId } from "./helpers/boards-api";
import {
  ganttHref,
  installKanbanApi,
  kanbanHref,
  labelIds,
  lockedCard,
  quoteRecordSummary,
  recordIds,
  stageIds,
  wireCard,
  type WireCard,
} from "./helpers/board-kanban-api";
import { openedSheet } from "./helpers/settled";

test.use({ trace: "off", screenshot: "off", video: "off" });

// The workspace day is Fri Sep 25, 2026. Month zoom shows Aug 31 – Oct 4.

function documentScrolls(page: Page) {
  return page.evaluate(() => ({
    down: document.documentElement.scrollHeight > window.innerHeight + 1,
    across: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
}

const gantt = (page: Page) => page.getByRole("region", { name: "Gantt" });
const bar = (page: Page, name: RegExp) =>
  gantt(page).getByRole("button", { name });
const batches = (api: { writes: { path: string; body: unknown }[] }) =>
  api.writes
    .filter((write) => write.path === "/cards/batch-dates")
    .map((write) => write.body);

function boardCards() {
  const booth = wireCard("Book the expo booth crew", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
    label_ids: [labelIds.expo],
    checklist: { done: 1, total: 2 },
  });
  const price = wireCard("Update the price list", stageIds.doing, 1024, {
    start_on: "2026-09-07",
    due_on: "2026-09-21",
    label_ids: [labelIds.pricing],
  });
  const quote = wireCard(null, stageIds.doing, 2048, {
    kind: "record",
    record: quoteRecordSummary,
    start_on: "2026-09-16",
    due_on: "2026-09-24",
  });
  const callback = wireCard("Call back Pacific Rim", stageIds.todo, 2048, {
    due_on: "2026-09-28",
  });
  const plan = wireCard("Plan the Q4 reviews", stageIds.todo, 3072);
  const locked: WireCard = {
    ...lockedCard(stageIds.doing, 3072),
    start_on: "2026-09-10",
    due_on: "2026-09-12",
  };
  return { booth, price, quote, callback, plan, locked };
}

/** Holds matching writes until released, as a real server takes time. */
async function holdWrites(page: Page, method: string, path: RegExp) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/boards/**", async (route) => {
    const request = route.request();
    if (
      request.method() === method &&
      path.test(new URL(request.url()).pathname)
    )
      await held;
    await route.fallback();
  });
  return release;
}

/** The same hold, and resolves `started` once the held request arrives. */
async function holdWritesStarted(page: Page, method: string, path: RegExp) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let began = () => {};
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  await page.route("**/api/boards/**", async (route) => {
    const request = route.request();
    if (
      request.method() === method &&
      path.test(new URL(request.url()).pathname)
    ) {
      began();
      await held;
    }
    await route.fallback();
  });
  return { release, started };
}

/** A pointer drag along the axis: down, past the 4px start, then up. */
async function dragBy(page: Page, from: { x: number; y: number }, dx: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 6, from.y, { steps: 3 });
  await page.mouse.move(from.x + dx, from.y, { steps: 10 });
  await page.mouse.up();
}

test("a writer drags a bar; its old place shows dashed until Save changes sends it, and the page stays still", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const cards = boardCards();
  const api = await installKanbanApi(page, {
    level: "write",
    cards: Object.values(cards),
  });
  await page.goto(ganttHref("zoom=month"));
  await expect(
    page.getByRole("link", { name: "Gantt", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { name: "September 2026" }),
  ).toBeVisible();
  await expect(gantt(page).getByRole("heading", { level: 3 })).toHaveText([
    "To do 2",
    "Doing 3",
    "Unscheduled 1",
  ]);
  await expect(
    gantt(page)
      .getByRole("list", { name: "Labels in use" })
      .getByRole("listitem"),
  ).toHaveText(["Expo", "Pricing"]);
  await expect(gantt(page).getByText("6 cards · 1 unscheduled")).toBeVisible();
  // A record card's name carries the record icon; its bar has no checklist.
  await expect(bar(page, /^Q-24112, Sep 16 to Sep 24$/)).toBeVisible();

  const booth = bar(
    page,
    /^Book the expo booth crew, Expo, Sep 14 to Sep 18, checklist 1 of 2 done$/,
  );
  const box = await booth.boundingBox();
  if (!box) throw new Error("The bar has no box");
  const day = box.width / 5;
  await dragBy(
    page,
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    2 * day,
  );
  const staged = bar(
    page,
    /^Book the expo booth crew, Expo, Sep 16 to Sep 20, checklist 1 of 2 done, unsaved, was Sep 14 to Sep 18$/,
  );
  // The bar's tooltip says the same as its name, unsaved state included.
  await page.mouse.move(0, 0);
  await staged.hover();
  await expect(page.locator('[data-slot="tooltip-content"]')).toContainText(
    "Book the expo booth crew, Expo, Sep 16 to Sep 20, checklist 1 of 2 done, unsaved, was Sep 14 to Sep 18",
  );
  await expect(page.getByTestId("gantt-was")).toHaveCount(1);
  await expect(
    page.getByText("1 unsaved change", { exact: true }),
  ).toBeVisible();
  expect(batches(api)).toEqual([]);

  // Only the panel scrolls, with the save bar showing (EXIT-1).
  expect(await documentScrolls(page)).toEqual({ down: false, across: false });
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(
    page.getByRole("button", { name: "Save changes" }),
  ).toBeInViewport();
  expect(await documentScrolls(page)).toEqual({ down: false, across: false });

  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("1 unsaved change", { exact: true })).toHaveCount(
    0,
  );
  expect(batches(api)).toEqual([
    {
      items: [
        {
          card_id: cards.booth.id,
          revision: 1,
          start_on: "2026-09-16",
          due_on: "2026-09-20",
        },
      ],
    },
  ]);
  await expect(page.getByTestId("gantt-was")).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "Dates saved." }),
  ).toHaveCount(1);
  await expect(
    bar(page, /^Book the expo booth crew, Expo, Sep 16 to Sep 20/),
  ).toBeVisible();
});

test("dragging a bar's end changes only its due date; Discard puts it back and Undo restores it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const cards = boardCards();
  const api = await installKanbanApi(page, {
    level: "write",
    cards: Object.values(cards),
  });
  await page.goto(ganttHref("zoom=month"));
  const booth = bar(page, /^Book the expo booth crew, Expo, Sep 14 to Sep 18/);
  const end = async () => {
    const box = await booth.boundingBox();
    if (!box) throw new Error("The bar has no box");
    return { box, at: { x: box.x + box.width - 2, y: box.y + box.height / 2 } };
  };
  const first = await end();
  await dragBy(page, first.at, 3 * (first.box.width / 5));
  await expect(
    bar(page, /^Book the expo booth crew, Expo, Sep 14 to Sep 21/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(
    bar(page, /^Book the expo booth crew, Expo, Sep 14 to Sep 18/),
  ).toBeVisible();
  await expect(page.getByText("1 unsaved change", { exact: true })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("status").filter({ hasText: "Changes discarded" }),
  ).toBeVisible();
  // No live region still says a change waits.
  await expect(
    page.getByRole("status").filter({ hasText: "unsaved change" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(
    bar(
      page,
      /^Book the expo booth crew, Expo, Sep 14 to Sep 21, checklist 1 of 2 done, unsaved, was Sep 14 to Sep 18$/,
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Undo", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("1 unsaved change", { exact: true })).toHaveCount(
    0,
  );
  expect(batches(api)).toEqual([
    {
      items: [
        {
          card_id: cards.booth.id,
          revision: 1,
          start_on: "2026-09-14",
          due_on: "2026-09-21",
        },
      ],
    },
  ]);
  await expect(
    page.getByRole("status").filter({ hasText: "Dates saved." }),
  ).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "unsaved change" }),
  ).toHaveCount(0);
});

test("a bar dragged past the view's edge stops there, stays staged, and live changes still arrive", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  const cards = boardCards();
  const api = await installKanbanApi(page, {
    level: "write",
    cards: Object.values(cards),
  });
  await page.goto(ganttHref("zoom=month"));
  await sendOpenViewEvent(page, "resync");
  const box = await bar(
    page,
    /^Book the expo booth crew, Expo, Sep 14 to Sep 18/,
  ).boundingBox();
  if (!box) throw new Error("The bar has no box");
  // 22 days back: Sep 18 can only go 18, to Aug 31, the view's first day.
  await dragBy(
    page,
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    -22 * (box.width / 5),
  );
  const held = bar(
    page,
    /^Book the expo booth crew, Expo, Aug 27 to Aug 31, checklist 1 of 2 done, unsaved, was Sep 14 to Sep 18$/,
  );
  await expect(held).toBeVisible();
  await expect(
    page.getByText("1 unsaved change", { exact: true }),
  ).toBeVisible();

  // An arrow key at the edge keeps the bar and its focus, and says why.
  await held.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(
    page.getByRole("status").filter({ hasText: "at the start" }),
  ).toHaveText(
    "Book the expo booth crew is at the start of the view. Use Previous month to move it further.",
  );
  await expect(held).toBeFocused();

  // The drag ended, so another viewer's change shows at once.
  const price = api.cards.find((item) => item.id === cards.price.id);
  if (!price) throw new Error("No price card");
  price.title = "Update the Q4 price list";
  price.revision += 1;
  await sendOpenViewEvent(page, "invalidate", {
    entity: "board_cards",
    board_id: boardId,
  });
  await expect(
    bar(page, /^Update the Q4 price list, Pricing, Sep 7 to Sep 21/),
  ).toBeVisible();

  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("1 unsaved change", { exact: true })).toHaveCount(
    0,
  );
  expect(batches(api)).toEqual([
    {
      items: [
        {
          card_id: cards.booth.id,
          revision: 1,
          start_on: "2026-08-27",
          due_on: "2026-08-31",
        },
      ],
    },
  ]);
});

test("arrows move a focused bar a day and Shift+arrows its due date; a live change and leaving keep the staged change", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  const cards = boardCards();
  const api = await installKanbanApi(page, {
    level: "write",
    cards: Object.values(cards),
  });
  await page.goto(ganttHref("zoom=month"));
  await sendOpenViewEvent(page, "resync");
  const live = page.getByRole("status").filter({ hasText: /unsaved/ });
  await bar(page, /^Book the expo booth crew, Expo, Sep 14 to Sep 18/).focus();
  await page.keyboard.press("ArrowRight");
  await expect(live).toHaveText(
    "Book the expo booth crew: Sep 15 to Sep 19. 1 unsaved change.",
  );
  await page.keyboard.press("Shift+ArrowRight");
  await expect(live).toHaveText(
    "Book the expo booth crew: Sep 15 to Sep 20. 1 unsaved change.",
  );
  await expect(
    bar(page, /^Book the expo booth crew, Expo, Sep 15 to Sep 20/),
  ).toBeFocused();

  // Another viewer renames a card: the Gantt reads it, the change stays.
  const price = api.cards.find((item) => item.id === cards.price.id);
  if (!price) throw new Error("No price card");
  price.title = "Update the Q4 price list";
  price.revision += 1;
  await sendOpenViewEvent(page, "invalidate", {
    entity: "board_cards",
    board_id: boardId,
  });
  await expect(
    bar(page, /^Update the Q4 price list, Pricing, Sep 7 to Sep 21/),
  ).toBeVisible();
  await expect(
    page.getByText("1 unsaved change", { exact: true }),
  ).toBeVisible();

  // Leaving with a staged change asks first.
  await page.getByRole("link", { name: "Kanban", exact: true }).click();
  const leave = page.getByRole("alertdialog", {
    name: "Discard unsaved board changes?",
  });
  await expect(
    leave.getByText("Your staged date changes on the Gantt will be lost."),
  ).toBeVisible();
  await leave.getByRole("button", { name: "Cancel" }).click();
  await expect(page).toHaveURL(/section=gantt/);

  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("1 unsaved change", { exact: true })).toHaveCount(
    0,
  );
  expect(batches(api)).toEqual([
    {
      items: [
        {
          card_id: cards.booth.id,
          revision: 1,
          start_on: "2026-09-15",
          due_on: "2026-09-20",
        },
      ],
    },
  ]);
});

test("a card another person changed first says so and shows its latest dates; the others save", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const cards = boardCards();
  const api = await installKanbanApi(page, {
    level: "write",
    cards: Object.values(cards),
  });
  await page.goto(ganttHref("zoom=month"));
  await bar(page, /^Book the expo booth crew, Expo, Sep 14 to Sep 18/).focus();
  await page.keyboard.press("ArrowRight");
  await bar(page, /^Update the price list, Pricing, Sep 7 to Sep 21/).focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByText("2 unsaved changes", { exact: true }),
  ).toBeVisible();
  api.staleDates.add(cards.price.id);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Someone changed" }),
  ).toHaveText("Update the price list: Someone changed this card first.");
  // The changed card is read again; the saved one keeps its new place.
  await expect(
    bar(page, /^Update the price list, Pricing, Sep 21 to Sep 23$/),
  ).toBeVisible();
  await expect(
    bar(page, /^Book the expo booth crew, Expo, Sep 15 to Sep 19/),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(
    0,
  );
  // The next change clears the last save's results.
  await bar(page, /^Update the price list, Pricing, Sep 21 to Sep 23$/).focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByRole("alert").filter({ hasText: "Someone changed" }),
  ).toHaveCount(0);
});

test("Unscheduled lists undated cards; Add dates opens the card sheet on its start date", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const cards = boardCards();
  const api = await installKanbanApi(page, {
    level: "write",
    cards: Object.values(cards),
  });
  await page.goto(ganttHref("zoom=month"));
  await expect(
    gantt(page).getByText("No dates", { exact: true }),
  ).toBeVisible();
  await gantt(page)
    .getByRole("button", { name: "Add dates to Plan the Q4 reviews" })
    .click();
  const sheet = page.getByRole("dialog", {
    name: "Plan the Q4 reviews",
    exact: true,
  });
  await expect(sheet.getByLabel("Start", { exact: true })).toBeFocused();
  await sheet.getByLabel("Start", { exact: true }).fill("2026-09-28");
  await sheet.getByLabel("Start", { exact: true }).press("Enter");
  await expect(modalStatus(sheet)).toHaveText("Start saved.");
  expect(
    api.writes.find((write) => write.path === `/cards/${cards.plan.id}`)?.body,
  ).toEqual({ revision: 1, start_on: "2026-09-28" });
  await sheet.getByRole("button", { name: "Close card" }).click();
  await expect(bar(page, /^Plan the Q4 reviews, Sep 28$/)).toBeVisible();
  await expect(
    gantt(page).getByRole("heading", { name: /^Unscheduled/ }),
  ).toHaveCount(0);
});

test("a reader sees the quarter read-only: no handles, no Add dates, a bar opens the card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const cards = boardCards();
  const api = await installKanbanApi(page, {
    level: "read",
    cards: Object.values(cards),
  });
  await page.goto(ganttHref());
  await expect(page.getByRole("heading", { name: "Q3 2026" })).toBeVisible();
  await page.getByRole("button", { name: "Next quarter" }).click();
  await expect(page.getByRole("heading", { name: "Q4 2026" })).toBeVisible();
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Q3 2026" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Quarter", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  for (const month of ["Jul", "Aug", "Sep"])
    await expect(gantt(page).getByText(month, { exact: true })).toBeVisible();
  await expect(page.locator("[data-gantt-resize]")).toHaveCount(0);
  await expect(
    gantt(page).getByRole("button", { name: /^Add dates/ }),
  ).toHaveCount(0);
  // A locked card keeps its row with no name and nothing to open.
  await expect(gantt(page).getByText("No access to this record")).toBeVisible();
  await expect(
    gantt(page).getByRole("button", { name: /No access to this record/ }),
  ).toHaveCount(0);

  const booth = bar(page, /^Book the expo booth crew, Expo, Sep 14 to Sep 18/);
  await booth.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText(/unsaved change/)).toHaveCount(0);
  await booth.click();
  await expect(
    page.getByRole("dialog", { name: "Book the expo booth crew", exact: true }),
  ).toBeVisible();
  expect(batches(api)).toEqual([]);
});

test("Group by Label draws a group per label with its summary, kept in the address", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const cards = boardCards();
  await installKanbanApi(page, { level: "write", cards: Object.values(cards) });
  await page.goto(ganttHref("zoom=month"));
  await page.getByRole("button", { name: "Group by: Stage" }).click();
  await page.getByRole("menuitemradio", { name: "Label" }).click();
  await expect(page).toHaveURL(/group=label/);
  await expect(page).toHaveURL(/zoom=month/);
  await expect(gantt(page).getByRole("heading", { level: 3 })).toHaveText([
    "Expo 1",
    "Pricing 1",
    "No label 3",
    "Unscheduled 1",
  ]);
  await expect(
    gantt(page).getByRole("img", {
      name: "Expo, Sep 14 to Sep 18, 50% of the checklist done",
    }),
  ).toBeVisible();
  await expect(
    gantt(page).getByRole("img", { name: /^No label, Sep 10 to Sep 28$/ }),
  ).toBeVisible();
});

test("on a phone the bars stay, only the panel scrolls sideways, and a tap on a row opens its card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const cards = boardCards();
  await installKanbanApi(page, { level: "write", cards: Object.values(cards) });
  await page.goto(ganttHref());
  await expect(
    page.getByRole("button", { name: "Month", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  expect((await documentScrolls(page)).across).toBe(false);
  // Today is in view, inside the sideways panel.
  await expect(page.getByTestId("gantt-today")).toBeInViewport();
  expect((await documentScrolls(page)).across).toBe(false);
  await expect(page.locator("[data-gantt-resize]")).toHaveCount(0);
  // The row is the target: the bar is not one.
  const row = gantt(page).getByRole("button", {
    name: /^Book the expo booth crew, Expo, Sep 14 to Sep 18/,
  });
  await expect(row).toHaveCount(1);
  const box = await row.boundingBox();
  if (!box) throw new Error("The row has no box");
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeLessThanOrEqual(120);
  // A tap on the row's track, right of the sticky names.
  await page.mouse.click(box.x + box.width + 60, box.y + box.height / 2);
  await expect(
    page.getByRole("dialog", { name: "Book the expo booth crew", exact: true }),
  ).toBeVisible();
});

test("on a phone the panel fits under the header, keeps its date axis while it scrolls, and Today brings today back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const cards = boardCards();
  const shelves = Array.from({ length: 16 }, (_, index) =>
    wireCard(`Shelf check ${index + 1}`, stageIds.todo, 4096 + index * 1024, {
      due_on: "2026-09-22",
    }),
  );
  await installKanbanApi(page, {
    level: "write",
    cards: [...Object.values(cards), ...shelves],
  });
  await page.goto(ganttHref());
  const panel = page.getByTestId("gantt-scroller");
  const panelBox = await panel.boundingBox();
  // The first week in view starts at the names' edge: no week label is cut.
  const week = await gantt(page)
    .getByText("Sep 14", { exact: true })
    .boundingBox();
  if (!panelBox || !week) throw new Error("No panel or week label box");
  expect(Math.round(week.x - panelBox.x)).toBe(120);

  // Today brings today back when the period already holds it.
  await panel.evaluate((node) => {
    node.scrollLeft = 0;
  });
  await expect(page.getByTestId("gantt-today")).not.toBeInViewport();
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.getByTestId("gantt-today")).toBeInViewport();

  // The last row comes into view inside the panel; the axis stays on top.
  const last = gantt(page).getByRole("button", {
    name: /^Shelf check 16, Sep 22$/,
  });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  const section = await gantt(page).boundingBox();
  const month = await gantt(page)
    .getByText("September", { exact: true })
    .boundingBox();
  if (!section || !month) throw new Error("No section or month box");
  expect(section.height).toBeLessThanOrEqual(844 - 56);
  expect(month.y).toBeGreaterThanOrEqual(56);
  expect((await documentScrolls(page)).across).toBe(false);

  // A writer opens an Unscheduled card by tapping its row.
  const plan = gantt(page).getByRole("button", {
    name: "Plan the Q4 reviews, no dates",
  });
  await plan.scrollIntoViewIfNeeded();
  const row = await plan.boundingBox();
  if (!row) throw new Error("The row has no box");
  await page.mouse.click(row.x + row.width + 200, row.y + row.height / 2);
  await expect(
    page.getByRole("dialog", { name: "Plan the Q4 reviews", exact: true }),
  ).toBeVisible();
});

test("a Gantt with no items says so and lets a writer add one", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, { level: "write", cards: [] });
  await page.goto(ganttHref());
  await expect(gantt(page).getByText("No items yet")).toBeVisible();
  await gantt(page)
    .getByRole("button", { name: "New item", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "New item", exact: true });
  await dialog.getByLabel("Title", { exact: true }).fill("Plan the quarter");
  await dialog.getByLabel("Start", { exact: true }).fill("2026-09-10");
  await dialog.getByLabel("Due", { exact: true }).fill("2026-09-14");
  await dialog.getByRole("button", { name: "Add item", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(bar(page, /^Plan the quarter, Sep 10 to Sep 14$/)).toBeVisible();
  expect(api.writes.at(-1)).toEqual({
    method: "POST",
    path: "/cards",
    body: {
      kind: "objective",
      title: "Plan the quarter",
      in_kanban: false,
      in_gantt: true,
      in_calendar: false,
      start_on: "2026-09-10",
      due_on: "2026-09-14",
    },
  });
});

test("a board with no stages creates a Gantt-only item and refuses Kanban sync", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, {
    level: "write",
    stages: [],
    cards: [],
  });
  await page.goto(ganttHref());
  await expect(gantt(page).getByText("No items yet")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New item", exact: true }),
  ).toHaveCount(2);
  await page
    .getByRole("button", { name: "New item", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "New item", exact: true });
  const kanban = dialog.getByRole("checkbox", { name: "Kanban" });
  await expect(kanban).toBeDisabled();
  await expect(
    dialog.getByText("No stages on Kanban yet. Add a stage on Kanban first."),
  ).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "Open Kanban" }),
  ).toHaveAttribute("href", new RegExp(`board=.*section=kanban`));
  await dialog.getByLabel("Title", { exact: true }).fill("Plan the quarter");
  await dialog.getByLabel("Start", { exact: true }).fill("2026-09-10");
  await dialog.getByLabel("Due", { exact: true }).fill("2026-09-14");
  await dialog.getByRole("button", { name: "Add item", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(bar(page, /^Plan the quarter, Sep 10 to Sep 14$/)).toBeVisible();
  expect(api.writes.at(-1)).toEqual({
    method: "POST",
    path: "/cards",
    body: {
      kind: "objective",
      title: "Plan the quarter",
      in_kanban: false,
      in_gantt: true,
      in_calendar: false,
      start_on: "2026-09-10",
      due_on: "2026-09-14",
    },
  });
  await expect(gantt(page).getByRole("heading", { level: 3 })).toHaveText([
    "No stage 1",
  ]);
  await bar(page, /^Plan the quarter, Sep 10 to Sep 14$/).click();
  const sheet = page.getByRole("dialog", {
    name: "Plan the quarter",
    exact: true,
  });
  await expect(
    sheet.getByRole("button", { name: "Move to stage" }),
  ).toHaveCount(0);
  await expect(
    sheet.getByRole("button", { name: "Sync to Kanban" }),
  ).toBeDisabled();
  await expect(
    sheet.getByText("No stages on Kanban yet. Add a stage on Kanban first."),
  ).toBeVisible();
  await expect(
    sheet.getByRole("link", { name: "Open Kanban" }),
  ).toHaveAttribute("href", /section=kanban/);
});

test("the Gantt dialog checks Kanban to put a new item in the first stage", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, { level: "write", cards: [] });
  await page.goto(ganttHref());
  await page
    .getByRole("button", { name: "New item", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "New item", exact: true });
  await dialog.getByLabel("Title", { exact: true }).fill("Synced item");
  const sync = dialog.getByRole("group", { name: "Sync to other" });
  await sync.getByText("Kanban", { exact: true }).click();
  await expect(sync.getByRole("checkbox", { name: "Kanban" })).toBeChecked();
  await dialog.getByRole("button", { name: "Add item", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(api.writes.at(-1)).toEqual({
    method: "POST",
    path: "/cards",
    body: {
      kind: "objective",
      title: "Synced item",
      in_kanban: true,
      in_gantt: true,
      in_calendar: false,
    },
  });
  expect([api.cards[0]?.stage_id, api.cards[0]?.rank]).toEqual([
    stageIds.todo,
    1024,
  ]);
});

test("the Gantt dialog finds a record and adds its record card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, { level: "write", cards: [] });
  await page.goto(ganttHref());
  await page
    .getByRole("button", { name: "New item", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "New item", exact: true });
  await dialog.getByRole("button", { name: "Find a record" }).click();
  await dialog.getByRole("searchbox", { name: "Find a record" }).fill("Q-241");
  await dialog.getByRole("button", { name: "Q-24112, Quotes" }).click();
  await expect(dialog.getByRole("combobox", { name: "Start" })).toHaveValue(
    recordIds.validFrom,
  );
  await dialog.getByRole("button", { name: "Add item", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(api.writes.at(-1)).toEqual({
    method: "POST",
    path: "/cards",
    body: {
      kind: "record",
      record_id: recordIds.quote,
      in_kanban: false,
      in_gantt: true,
      in_calendar: false,
      start_on: "2026-09-20",
      due_on: "2026-10-13",
    },
  });
});

test("a Gantt item syncs to Kanban in the first stage from its sheet", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const item = wireCard("Gantt item", null, null, {
    in_kanban: false,
    in_gantt: true,
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [item] });
  await page.goto(ganttHref("zoom=month"));
  await bar(page, /^Gantt item, Sep 14 to Sep 18$/).click();
  const sheet = page.getByRole("dialog", { name: "Gantt item", exact: true });
  await sheet.getByRole("button", { name: "Sync to Kanban" }).click();
  await expect.poll(() => api.cards[0]?.in_kanban).toBe(true);
  expect(api.writes.at(-1)).toEqual({
    method: "PATCH",
    path: `/cards/${item.id}`,
    body: { revision: 1, in_kanban: true },
  });
  expect([api.cards[0].stage_id, api.cards[0].rank]).toEqual([
    stageIds.todo,
    1024,
  ]);
  await expect(sheet.getByText(/Also in Kanban/)).toBeVisible();
  await expect(
    sheet.getByRole("button", { name: "Sync to Kanban" }),
  ).toHaveCount(0);
});

test("a card in both tabs removes from Gantt only and stays on Kanban", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Shared item", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(ganttHref("zoom=month"));
  await bar(page, /^Shared item, Sep 14 to Sep 18$/).click();
  const sheet = page.getByRole("dialog", { name: "Shared item", exact: true });
  await sheet.getByRole("button", { name: "More card actions" }).click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Remove from Gantt, or delete everywhere?",
  });
  await expect(
    dialog.getByRole("radio", { name: /Remove from Gantt only/ }),
  ).toBeChecked();
  await expect(dialog.getByText("Keeps this item in Kanban.")).toBeVisible();
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(sheet).toHaveCount(0);
  expect(api.writes.at(-1)).toEqual({
    method: "PATCH",
    path: `/cards/${card.id}`,
    body: { revision: 1, in_gantt: false },
  });
  expect([
    api.cards[0].in_kanban,
    api.cards[0].in_gantt,
    api.cards[0].archived_at,
  ]).toEqual([true, false, null]);
  await expect(bar(page, /^Shared item, Sep 14 to Sep 18$/)).toHaveCount(0);
  await page.goto(kanbanHref());
  await expect(
    page.getByRole("button", { name: /^Shared item, objective/ }),
  ).toBeVisible();
});

test("on a phone Delete everywhere archives a two-tab card from the Gantt sheet", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const card = wireCard("Shared item", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(ganttHref(`zoom=month&card=${card.id}`));
  const sheet = page.getByRole("dialog", { name: "Shared item", exact: true });
  await sheet.getByRole("button", { name: "More card actions" }).click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Remove from Gantt, or delete everywhere?",
  });
  const rows = dialog.locator("label:has(input[type=radio])");
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) {
    const box = await row.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(280);
  }
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  const remove = dialog.getByRole("button", { name: "Remove", exact: true });
  const cancelBox = await cancel.boundingBox();
  const removeBox = await remove.boundingBox();
  expect(cancelBox!.y).not.toBeCloseTo(removeBox!.y, 0);
  expect(cancelBox!.width).toBeGreaterThanOrEqual(280);
  expect(removeBox!.width).toBeGreaterThanOrEqual(280);
  await dialog.getByText("Delete everywhere", { exact: true }).click();
  await expect(
    dialog.getByText(
      "Archives this item in every tab. It can be restored later.",
    ),
  ).toBeVisible();
  const deleteEverywhere = dialog.getByRole("button", {
    name: "Delete everywhere",
    exact: true,
  });
  const deleteBox = await deleteEverywhere.boundingBox();
  expect(deleteBox!.y).not.toBeCloseTo(cancelBox!.y, 0);
  await deleteEverywhere.click();
  await expect(dialog).toHaveCount(0);
  await expect(sheet).toHaveCount(0);
  expect(api.writes.at(-1)).toEqual({
    method: "POST",
    path: `/cards/${card.id}/archive`,
    body: { revision: 1 },
  });
  expect(api.cards[0]?.archived_at).not.toBeNull();
});

test("a refused Gantt removal keeps the sheet and dialog open, shows the error, and Escape returns focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Shared item", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  await installKanbanApi(page, { level: "write", cards: [card] });
  await page.route(`**/api/boards/${boardId}/cards/${card.id}`, (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 403, json: { detail: "Forbidden" } })
      : route.fallback(),
  );
  await page.goto(ganttHref("zoom=month"));
  await bar(page, /^Shared item, Sep 14 to Sep 18$/).click();
  const sheet = page.getByRole("dialog", { name: "Shared item", exact: true });
  await sheet.getByRole("button", { name: "More card actions" }).click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Remove from Gantt, or delete everywhere?",
  });
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "You no longer have access to change this board.",
  );
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/card=/);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await expect(
    sheet.getByRole("button", { name: "More card actions" }),
  ).toBeFocused();
});

test("a live update refreshes the Gantt removal dialog's revision and tabs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  const card = wireCard("Shared item", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(ganttHref("zoom=month"));
  await sendOpenViewEvent(page, "resync");
  await bar(page, /^Shared item, Sep 14 to Sep 18$/).click();
  const sheet = page.getByRole("dialog", { name: "Shared item", exact: true });
  await sheet.getByRole("button", { name: "More card actions" }).click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Remove from Gantt, or delete everywhere?",
  });
  const stored = api.cards.find((item) => item.id === card.id);
  if (!stored) throw new Error("No shared card");
  stored.revision = 2;
  stored.in_kanban = false;
  await sendOpenViewEvent(page, "invalidate", {
    entity: "board_cards",
    board_id: boardId,
  });
  await expect(
    dialog.getByRole("radio", { name: /Remove from Gantt only/ }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("radio", { name: /Delete everywhere/ }),
  ).toBeChecked();
  await dialog
    .getByRole("button", { name: "Delete everywhere", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(sheet).toHaveCount(0);
  expect(api.writes.at(-1)).toEqual({
    method: "POST",
    path: `/cards/${card.id}/archive`,
    body: { revision: 2 },
  });
});

test("at Quarter the Today chip covers no week label", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installKanbanApi(page, {
    level: "write",
    cards: Object.values(boardCards()),
  });
  await page.goto(ganttHref("zoom=quarter"));
  const chip = gantt(page).getByText("Today", { exact: true });
  await expect(chip).toBeVisible();
  const covered = await chip.evaluate((node) => {
    const today = node.getBoundingClientRect();
    return [...node.parentElement!.querySelectorAll("span")]
      .filter((label) => /^W\d$/.test(label.textContent ?? ""))
      .filter((label) => {
        const box = label.getBoundingClientRect();
        return (
          box.left < today.right &&
          today.left < box.right &&
          box.top < today.bottom &&
          today.top < box.bottom
        );
      })
      .map((label) => label.textContent);
  });
  expect(covered).toEqual([]);
});

test("no grid line crosses the Unscheduled row's No dates", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installKanbanApi(page, {
    level: "write",
    cards: Object.values(boardCards()),
  });
  await page.goto(ganttHref("zoom=quarter"));
  const hint = gantt(page).getByText("No dates", { exact: true });
  await expect(hint).toBeVisible();
  const crossings = await hint.evaluate((node) => {
    // The lines take no pointer, so hit testing shows what is drawn on top
    // only once they do.
    for (const line of document.querySelectorAll<HTMLElement>(
      '[data-testid="gantt-scroller"] i',
    )) {
      line.style.pointerEvents = "auto";
      line.parentElement!.style.pointerEvents = "auto";
    }
    const backing = node.parentElement!;
    const box = backing.getBoundingClientRect();
    const middle = box.top + box.height / 2;
    return [...document.querySelectorAll('[data-testid="gantt-scroller"] i')]
      .map((line) => line.getBoundingClientRect().left + 0.5)
      .filter((x) => x > box.left + 1 && x < box.right - 1)
      .map((x) => backing.contains(document.elementFromPoint(x, middle)));
  });
  expect(crossings.length).toBeGreaterThan(0);
  expect(crossings).not.toContain(false);
});

test("a focused bar's tooltip tells a writer the arrow keys, as its name does", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const cards = boardCards();
  await installKanbanApi(page, {
    level: "write",
    cards: Object.values(cards),
  });
  await page.goto(ganttHref("zoom=month"));
  const booth = bar(page, /^Book the expo booth crew, Expo, Sep 14 to Sep 18/);
  await booth.focus();
  await expect(page.locator('[data-slot="tooltip-content"]')).toContainText(
    "Arrow keys move the bar a day. Shift with an arrow key changes the due date.",
  );
});

test("a board whose cards have no dates says so as text, and a writer adds dates from the card's row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const plan = wireCard("Plan the Q4 reviews", stageIds.todo, 1024);
  const venue = wireCard("Call the venue", stageIds.todo, 2048);
  await installKanbanApi(page, { level: "write", cards: [plan, venue] });
  await page.goto(ganttHref("zoom=month"));
  await expect(
    gantt(page).getByText("No dated cards", { exact: true }),
  ).toBeVisible();
  // One Add dates per card, each named for its card.
  await expect(
    gantt(page).getByRole("button", { name: "Add dates", exact: true }),
  ).toHaveCount(0);
  await gantt(page)
    .getByRole("button", { name: "Add dates to Plan the Q4 reviews" })
    .click();
  const sheet = page.getByRole("dialog", {
    name: "Plan the Q4 reviews",
    exact: true,
  });
  await expect(sheet.getByLabel("Start", { exact: true })).toBeFocused();
});

test("a non-author writer's event bar is read-only and names its local clock time", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const eventId = "00000000-0000-4000-8000-00000000b001";
  const cardId = "00000000-0000-4000-8000-00000000b002";
  const eventCard = wireCard("Shift handover", stageIds.todo, 1024, {
    id: cardId,
    kind: "event",
    in_calendar: false,
    in_gantt: true,
    start_on: "2026-09-14",
    due_on: "2026-09-14",
    event: {
      event_id: eventId,
      author_id: "00000000-0000-4000-8000-00000000b003",
      all_day: false,
      start_at: "2026-09-14T01:00:00Z",
      end_at: "2026-09-14T02:30:00Z",
      timezone_name: "Asia/Manila",
      location: "Plant room",
      revision: 2,
      board_revision: 1,
    },
  });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [eventCard],
  });
  await page.goto(ganttHref("zoom=month"));
  const eventBar = bar(
    page,
    /^Shift handover, Sep 14, 9:00 AM–10:30 AM · Asia\/Manila$/,
  );
  await expect(eventBar).toBeVisible();
  await expect(eventBar.locator("[data-gantt-resize]")).toHaveCount(0);
  await eventBar.hover();
  await expect(page.locator('[data-slot="tooltip-content"]')).toContainText(
    "Only the event author or a board manager can edit event details and dates.",
  );
  // The sheet shows the same clock time and the author rule.
  await eventBar.click();
  const sheet = page.getByRole("dialog", { name: "Shift handover" });
  await expect(sheet).toBeVisible();
  await expect(
    sheet.getByText("9:00 AM–10:30 AM · Asia/Manila", { exact: true }),
  ).toBeVisible();
  await expect(
    sheet.getByText(
      "Only the event author or a board manager can edit event details and dates.",
      { exact: true },
    ),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  // A drag and an arrow key leave the bar staged nowhere.
  await eventBar.focus();
  await page.keyboard.press("ArrowRight");
  const box = await eventBar.boundingBox();
  if (!box) throw new Error("The event bar has no box");
  await dragBy(
    page,
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    box.width * 2,
  );
  await page.keyboard.press("Escape");
  await expect(page.getByText(/unsaved change/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(
    0,
  );
  expect(batches(api)).toEqual([]);
});

test("an event bar's author drags it a day and Save changes sends the new days", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const eventId = "00000000-0000-4000-8000-00000000b011";
  const cardId = "00000000-0000-4000-8000-00000000b012";
  const eventCard = wireCard("Shift handover", stageIds.todo, 1024, {
    id: cardId,
    kind: "event",
    in_calendar: false,
    in_gantt: true,
    start_on: "2026-09-14",
    due_on: "2026-09-14",
    event: {
      event_id: eventId,
      author_id: userId,
      all_day: false,
      start_at: "2026-09-14T01:00:00Z",
      end_at: "2026-09-14T02:30:00Z",
      timezone_name: "Asia/Manila",
      location: "Plant room",
      revision: 2,
      board_revision: 1,
    },
  });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [eventCard],
  });
  await page.goto(ganttHref("zoom=month"));
  const eventBar = bar(
    page,
    /^Shift handover, Sep 14, 9:00 AM–10:30 AM · Asia\/Manila$/,
  );
  const box = await eventBar.boundingBox();
  if (!box) throw new Error("The event bar has no box");
  await dragBy(
    page,
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    box.width,
  );
  await expect(
    bar(
      page,
      /^Shift handover, Sep 15, 9:00 AM–10:30 AM · Asia\/Manila, unsaved, was Sep 14$/,
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect
    .poll(() => batches(api))
    .toEqual([
      {
        items: [
          {
            card_id: cardId,
            revision: 1,
            start_on: "2026-09-15",
            due_on: "2026-09-15",
          },
        ],
      },
    ]);
});

test("the Gantt dialog requires a date when Calendar sync is checked", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, { level: "write", cards: [] });
  await page.goto(ganttHref());
  await page
    .getByRole("button", { name: "New item", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "New item", exact: true });
  await dialog.getByLabel("Title", { exact: true }).fill("Milestone review");
  const sync = dialog.getByRole("group", { name: "Sync to other" });
  await sync.getByText("Calendar", { exact: true }).click();
  await expect(sync.getByRole("checkbox", { name: "Calendar" })).toBeChecked();
  const add = dialog.getByRole("button", { name: "Add item", exact: true });
  await expect(add).toHaveAccessibleDescription(
    "Add a start or due date before syncing to Calendar.",
  );
  await dialog.getByLabel("Start", { exact: true }).fill("2026-09-14");
  await add.click();
  await expect(dialog).toHaveCount(0);
  expect(api.writes.at(-1)).toEqual({
    method: "POST",
    path: "/cards",
    body: {
      kind: "objective",
      title: "Milestone review",
      in_kanban: false,
      in_gantt: true,
      in_calendar: true,
      start_on: "2026-09-14",
    },
  });
});

test("a Gantt-only card's menu leaves out Move to, and Pick a date opens its dates", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const item = wireCard("Gantt only item", null, null, {
    in_kanban: false,
    in_gantt: true,
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [item] });
  await page.goto(ganttHref("zoom=month"));
  const actions = gantt(page).getByRole("button", {
    name: "Card actions for Gantt only item",
  });
  await actions.click();
  const menu = page.getByRole("menu", {
    name: "Card actions for Gantt only item",
  });
  await expect(menu).toBeVisible();
  for (const name of [
    "Open",
    "Assign to",
    "Due date",
    "Labels",
    "Sync to",
    "Copy link",
    "Archive card",
  ])
    await expect(
      menu.getByRole("menuitem", { name, exact: true }),
    ).toBeVisible();
  await expect(
    menu.getByRole("menuitem", { name: "Move to", exact: true }),
  ).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "Due date", exact: true }).click();
  await page.getByRole("menuitem", { name: "Tomorrow", exact: true }).click();
  await expect
    .poll(() => api.writes.filter((write) => write.method === "PATCH"))
    .toEqual([
      {
        method: "PATCH",
        path: `/cards/${item.id}`,
        body: { revision: 1, due_on: "2026-09-26" },
      },
    ]);
  await expect(actions).toBeFocused();

  await actions.click();
  await menu.getByRole("menuitem", { name: "Due date", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Pick a date", exact: true })
    .click();
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Gantt only item", exact: true }),
  );
  await expect(sheet.getByLabel("Start", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  const itemBar = bar(page, /^Gantt only item, Sep 14 to Sep 26$/);
  await itemBar.click({ button: "right" });
  await expect(menu).toBeVisible();
  await expect(
    menu.getByRole("menuitem", { name: "Move to", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(itemBar).toBeFocused();

  await itemBar.focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(itemBar).toBeFocused();
});

test("a Gantt reader sees Open and Copy link only on an item's menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const item = wireCard("Reader gantt item", null, null, {
    in_kanban: false,
    in_gantt: true,
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  await installKanbanApi(page, { level: "read", cards: [item] });
  await page.goto(ganttHref("zoom=month"));
  await page
    .getByRole("button", { name: "Card actions for Reader gantt item" })
    .click();
  await expect(
    page
      .getByRole("menu", { name: "Card actions for Reader gantt item" })
      .getByRole("menuitem"),
  ).toHaveText(["Open", "Copy link"]);
});

test("a Gantt-only item archives from its menu and Undo restores it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const item = wireCard("Archive gantt item", null, null, {
    in_kanban: false,
    in_gantt: true,
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [item] });
  await page.goto(ganttHref("zoom=month"));
  await page
    .getByRole("button", { name: "Card actions for Archive gantt item" })
    .click();
  await page
    .getByRole("menuitem", { name: "Archive card", exact: true })
    .click();
  await expect(page.getByText("Archive gantt item archived")).toBeVisible();
  expect(api.writes.at(-1)).toEqual({
    method: "POST",
    path: `/cards/${item.id}/archive`,
    body: { revision: 1 },
  });
  await expect(gantt(page).getByText("No items yet")).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => api.cards[0]?.archived_at).toBeNull();
  expect(api.writes.at(-1)?.path).toBe(`/cards/${item.id}/restore`);
});

test("a shared Gantt item moves stage from its menu with Undo", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Shared gantt item", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(ganttHref("zoom=month"));
  await page
    .getByRole("button", { name: "Card actions for Shared gantt item" })
    .click();
  await page.getByRole("menuitem", { name: "Move to", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Doing", exact: true }).click();
  await expect(page.getByText("Moved to Doing")).toBeVisible();
  expect(api.writes.at(-1)).toEqual({
    method: "PATCH",
    path: `/cards/${card.id}`,
    body: { revision: 1, stage_id: stageIds.doing },
  });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect
    .poll(() => api.writes.at(-1))
    .toEqual({
      method: "PATCH",
      path: `/cards/${card.id}`,
      body: { revision: 2, stage_id: stageIds.todo, position: 0 },
    });
});

test("the Gantt Assign to submenu loads readers only when opened, and a touch contextmenu opens nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Lazy gantt card", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(ganttHref("zoom=month"));
  await page
    .getByRole("button", { name: "Card actions for Lazy gantt card" })
    .click();
  const menu = page.getByRole("menu", {
    name: "Card actions for Lazy gantt card",
  });
  await expect(menu).toBeVisible();
  expect(api.peopleRequests).toEqual([]);
  await menu.getByRole("menuitem", { name: "Assign to", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "Ana Santos", exact: true }),
  ).toBeVisible();
  expect(api.peopleRequests.length).toBe(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await page.evaluate((cardId) => {
    const control = document.querySelector<HTMLElement>(
      `[data-kanban-focus="${cardId}"]`,
    );
    control?.dispatchEvent(
      new PointerEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        pointerType: "touch",
      }),
    );
  }, card.id);
  await expect(menu).toHaveCount(0);
});

test("a live removal closes an open Gantt item menu", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  const card = wireCard("Removed gantt card", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(ganttHref("zoom=month"));
  await sendOpenViewEvent(page, "resync");
  await page
    .getByRole("button", { name: "Card actions for Removed gantt card" })
    .click();
  const menu = page.getByRole("menu", {
    name: "Card actions for Removed gantt card",
  });
  await expect(menu).toBeVisible();
  const stored = api.cards.find((item) => item.id === card.id);
  if (!stored) throw new Error("No removed gantt card");
  stored.archived_at = "2026-09-20T00:00:00Z";
  await sendOpenViewEvent(page, "invalidate", {
    entity: "board_cards",
    board_id: boardId,
  });
  await expect(menu).toHaveCount(0);
});

test("while a Gantt card change is saving, its menu turns write actions off with a reason", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Saving gantt card", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(ganttHref("zoom=month"));
  const release = await holdWrites(page, "PATCH", /\/cards\/[^/]+$/);
  await page
    .getByRole("button", { name: "Card actions for Saving gantt card" })
    .click();
  await page.getByRole("menuitem", { name: "Move to", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Doing", exact: true }).click();
  const menu = page.getByRole("menu", {
    name: "Card actions for Saving gantt card",
  });
  await expect(menu).toHaveCount(0);
  await page
    .getByRole("button", { name: "Card actions for Saving gantt card" })
    .click();
  await expect(menu).toBeVisible();
  const move = menu.getByRole("menuitem", { name: "Move to", exact: true });
  await expect(move).toHaveAttribute("aria-disabled", "true");
  await expect(move).toHaveAccessibleDescription(
    "Wait for the card to finish saving.",
  );
  await expect(
    menu.getByText("Wait for the card to finish saving.").first(),
  ).toBeVisible();
  await expect(
    menu.getByRole("menuitem", { name: "Open", exact: true }),
  ).not.toHaveAttribute("aria-disabled", "true");
  release();
  await expect
    .poll(() => api.writes.some((write) => write.method === "PATCH"))
    .toBe(true);
  await expect(
    menu.getByRole("menuitem", { name: "Move to", exact: true }),
  ).not.toHaveAttribute("aria-disabled", "true");
});

test("at 390 the Gantt item's ... button is 44px, always shows, and the page does not scroll sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installKanbanApi(page, {
    level: "write",
    cards: [
      wireCard("Book the expo booth crew", stageIds.todo, 1024, {
        start_on: "2026-09-14",
        due_on: "2026-09-18",
      }),
    ],
  });
  await page.goto(ganttHref());
  const actions = gantt(page).getByRole("button", {
    name: "Card actions for Book the expo booth crew",
  });
  await expect(actions).toBeVisible();
  await expect(actions).toHaveCSS("opacity", "1");
  const box = await actions.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect((await documentScrolls(page)).across).toBe(false);
});

test("a card with moved dates keeps its menu write actions off until Save or Discard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Moved dates card", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(ganttHref("zoom=month"));
  const moved = bar(page, /^Moved dates card, Sep 14 to Sep 18$/);
  const box = await moved.boundingBox();
  if (!box) throw new Error("No bar box");
  await dragBy(
    page,
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    2 * (box.width / 5),
  );
  await expect(bar(page, /^Moved dates card, Sep 16 to Sep 20/)).toBeVisible();
  await page
    .getByRole("button", { name: "Card actions for Moved dates card" })
    .click();
  const menu = page.getByRole("menu", {
    name: "Card actions for Moved dates card",
  });
  await expect(menu).toBeVisible();
  for (const name of [
    "Move to",
    "Assign to",
    "Due date",
    "Labels",
    "Sync to",
    "Remove or delete…",
  ]) {
    const item = menu.getByRole("menuitem", { name, exact: true });
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveAccessibleDescription(
      "Save or discard the moved dates first.",
    );
  }
  await expect(
    menu.getByRole("menuitem", { name: "Open", exact: true }),
  ).not.toHaveAttribute("aria-disabled", "true");
  await expect(
    menu.getByRole("menuitem", { name: "Copy link", exact: true }),
  ).not.toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect
    .poll(() => batches(api))
    .toEqual([
      {
        items: [
          {
            card_id: card.id,
            revision: 1,
            start_on: "2026-09-16",
            due_on: "2026-09-20",
          },
        ],
      },
    ]);
  await expect(
    page.getByRole("status").filter({ hasText: "Dates saved." }),
  ).toBeVisible();
});

test("a finished menu save does not take focus from another Gantt control", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Focus gantt card", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(ganttHref("zoom=month"));
  const { release, started } = await holdWritesStarted(
    page,
    "PATCH",
    /\/cards\/[^/]+$/,
  );
  await page
    .getByRole("button", { name: "Card actions for Focus gantt card" })
    .click();
  await page.getByRole("menuitem", { name: "Assign to", exact: true }).click();
  await page.getByRole("menuitem", { name: "Ana Santos", exact: true }).click();
  await started;
  const today = page.getByRole("button", { name: "Today", exact: true });
  await today.focus();
  release();
  await expect
    .poll(() => api.writes.some((write) => write.method === "PATCH"))
    .toBe(true);
  await settleReact(page);
  await expect(today).toBeFocused();
});

test("the Gantt Assign to list shows loading and error rows, retries on reopen, and More people opens the card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Assign gantt card", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  await installKanbanApi(page, { level: "write", cards: [card] });
  const people = Array.from({ length: 100 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${(0x20000 + index).toString(16).padStart(12, "0")}`,
    display_name: `Person ${index + 1}`,
    avatar_url: null,
  }));
  let calls = 0;
  let releaseFirst = () => {};
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let startedFirst = () => {};
  const firstStarted = new Promise<void>((resolve) => {
    startedFirst = resolve;
  });
  await page.route(`**/api/boards/${boardId}/people**`, async (route) => {
    calls += 1;
    if (calls === 1) {
      startedFirst();
      await firstGate;
      return route.fulfill({ status: 500, json: { detail: "Internal error" } });
    }
    return route.fulfill({
      json: {
        items: people,
        pagination: {
          limit: 100,
          offset: 0,
          count: people.length,
          total: 101,
          has_more: true,
          total_is_capped: false,
        },
      },
    });
  });
  await page.goto(ganttHref("zoom=month"));
  const openAssign = async () => {
    await page
      .getByRole("button", { name: "Card actions for Assign gantt card" })
      .click();
    await page
      .getByRole("menuitem", { name: "Assign to", exact: true })
      .click();
  };
  const closeMenu = async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  };
  await openAssign();
  await firstStarted;
  await expect(
    page.getByText("Loading people…", { exact: true }),
  ).toBeVisible();
  releaseFirst();
  await expect(
    page.getByText("People could not be loaded.", { exact: true }),
  ).toBeVisible();
  await closeMenu();
  await openAssign();
  await expect(
    page.getByRole("menuitem", { name: "Person 1", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "More people…", exact: true }),
  ).toBeVisible();
  expect(calls).toBe(2);
  await page
    .getByRole("menuitem", { name: "More people…", exact: true })
    .click();
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Assign gantt card", exact: true }),
  );
  await expect(sheet).toBeVisible();
});

test("Gantt names and dates keep text selection", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Select gantt card", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(ganttHref("zoom=month"));
  await expect(gantt(page)).toHaveCSS("user-select", "text");
});

test("hovering a Gantt row shows its ... button without rerendering the chart", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Hover gantt card", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(ganttHref("zoom=month"));
  const actions = gantt(page).getByRole("button", {
    name: "Card actions for Hover gantt card",
  });
  await expect(actions).toHaveCSS("opacity", "0");
  await page.evaluate(() => {
    const root = document.querySelector('[aria-label="Gantt"]');
    const seen = window as unknown as { ganttHoverMutations?: number };
    seen.ganttHoverMutations = 0;
    if (!root) return;
    new MutationObserver((list) => {
      seen.ganttHoverMutations = (seen.ganttHoverMutations ?? 0) + list.length;
    }).observe(root, { attributes: true, subtree: true, childList: true });
  });
  await gantt(page).getByText("Hover gantt card", { exact: true }).hover();
  await expect(actions).toHaveCSS("opacity", "1");
  await settleReact(page);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { ganttHoverMutations?: number })
          .ganttHoverMutations,
    ),
  ).toBe(0);
});

test("a Ctrl drag on a Gantt bar moves nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Ctrl gantt card", stageIds.todo, 1024, {
    start_on: "2026-09-14",
    due_on: "2026-09-18",
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(ganttHref("zoom=month"));
  const moved = bar(page, /^Ctrl gantt card, Sep 14 to Sep 18$/);
  const box = await moved.boundingBox();
  if (!box) throw new Error("No bar box");
  await page.keyboard.down("Control");
  await dragBy(
    page,
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    2 * (box.width / 5),
  );
  await page.keyboard.up("Control");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("gantt-was")).toHaveCount(0);
  await expect(page.getByText(/unsaved change/)).toHaveCount(0);
  expect(api.writes).toEqual([]);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });

  test("at 1024 the Gantt item's ... button stays visible", async ({
    page,
  }) => {
    const card = wireCard("Touch gantt card", stageIds.todo, 1024, {
      start_on: "2026-09-14",
      due_on: "2026-09-18",
    });
    await installKanbanApi(page, { level: "write", cards: [card] });
    await page.goto(ganttHref("zoom=month"));
    const actions = gantt(page).getByRole("button", {
      name: "Card actions for Touch gantt card",
    });
    await expect(actions).toHaveCSS("opacity", "1");
    await expect(actions).toHaveCSS("pointer-events", "auto");
    const box = await actions.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  });
});
