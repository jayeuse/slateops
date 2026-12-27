import { personColorIndex } from "../../src/lib/person-color";
import { expect, settleReact, test, type Page } from "./helpers/test";
import { boardId, userId } from "./helpers/boards-api";
import {
  installOpenViewEventSource,
  sendOpenViewEvent,
} from "./helpers/openview-event-source";
import { openedSheet } from "./helpers/settled";
import {
  installKanbanApi,
  kanbanHref,
  labelIds,
  lockedCard,
  peopleIds,
  recordIds,
  stageIds,
  wireCard,
  wireStage,
} from "./helpers/board-kanban-api";

test.use({ trace: "off", screenshot: "off", video: "off" });

function documentScrolls(page: Page) {
  return page.evaluate(() => ({
    down: document.documentElement.scrollHeight > window.innerHeight + 1,
    across: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
}

const board = (page: Page) =>
  page.getByRole("region", { name: "Kanban board" });
const stage = (page: Page, name: string) =>
  board(page).getByRole("region", { name, exact: true });

/**
 * Holds matching writes until released, as a real server takes time: a
 * field locked while it saves is then blurred by the browser (the focus
 * fixup runs on a later frame: `settleReact`), as it is in the app.
 */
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

/** The same hold, and resolves `began` once the held request arrives. */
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

/** A pointer drag that dnd-kit sees: down, past its 5px start, then up. */
async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 8, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.move(to.x, to.y + 2, { steps: 2 });
  await page.mouse.up();
}

test("a manager sets up stages from the empty board, adds, renames, limits and archives one", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, { stages: [] });
  await page.goto(kanbanHref());
  await expect(
    page.getByRole("link", { name: "Kanban", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await page
    .getByRole("button", { name: "Start with To do · Doing · Done" })
    .click();
  await expect(stage(page, "To do")).toBeVisible();
  await expect(stage(page, "Doing")).toBeVisible();
  await expect(stage(page, "Done")).toBeVisible();
  expect(
    api.writes
      .filter((write) => write.path === "/stages")
      .map((write) => write.body),
  ).toEqual([
    { name: "To do", color: "chart-1" },
    // Not amber: amber is the WIP warn color.
    { name: "Doing", color: "chart-4" },
    { name: "Done", color: "chart-3" },
  ]);

  await board(page).getByRole("button", { name: "Add a stage" }).click();
  await page.getByRole("textbox", { name: "Stage name" }).fill("Blocked");
  await page.getByRole("textbox", { name: "Stage name" }).press("Enter");
  await expect(stage(page, "Blocked")).toBeVisible();

  await page
    .getByRole("button", { name: /^Blocked, 0 cards\. Stage settings$/ })
    .click();
  const settings = page.getByRole("dialog", { name: "Blocked stage" });
  const releaseStage = await holdWrites(page, "PATCH", /\/stages\/[^/]+$/);
  await settings.getByRole("textbox", { name: "Name" }).fill("Waiting");
  await settings.getByRole("textbox", { name: "Name" }).press("Enter");
  await settleReact(page);
  releaseStage();
  await expect(stage(page, "Waiting")).toBeVisible();
  // The settings title follows the new name.
  const renamed = page.getByRole("dialog", { name: "Waiting stage" });
  await expect(renamed.getByRole("textbox", { name: "Name" })).toBeEnabled();
  // One Enter is one save: locking the field while it saves blurs it, and
  // that blur sends no second PATCH.
  expect(
    api.writes.filter(
      (write) =>
        write.method === "PATCH" &&
        (write.body as { name?: string }).name !== undefined,
    ),
  ).toEqual([
    {
      method: "PATCH",
      path: `/stages/${api.stages[3].id}`,
      body: { revision: 1, name: "Waiting" },
    },
  ]);
  // A swatch is the label of its radio, named beside its color (BR69).
  await renamed.getByTitle("Purple", { exact: true }).click();
  await expect(renamed.getByRole("radio", { name: "Purple" })).toBeChecked();
  const releaseWip = await holdWrites(page, "PATCH", /\/stages\/[^/]+$/);
  await renamed.getByRole("spinbutton", { name: "WIP limit" }).fill("4");
  await renamed.getByRole("spinbutton", { name: "WIP limit" }).press("Enter");
  await settleReact(page);
  releaseWip();
  await expect(
    page.getByRole("button", {
      name: /^Waiting, 0 cards, limit 4\. Stage settings$/,
    }),
  ).toBeVisible();
  await expect(
    renamed.getByRole("spinbutton", { name: "WIP limit" }),
  ).toBeEnabled();
  expect(
    api.writes.filter(
      (write) =>
        write.method === "PATCH" &&
        (write.body as { wip_limit?: number }).wip_limit !== undefined,
    ),
  ).toHaveLength(1);
  await renamed.getByRole("button", { name: "Move left" }).click();
  await expect
    .poll(
      () => api.writes.filter((write) => write.path === "/stages/order").length,
    )
    .toBe(1);
  expect(
    api.writes.find((write) => write.path === "/stages/order")?.body,
  ).toEqual({
    stage_ids: [0, 1, 3, 2].map((index) => api.stages[index].id),
  });

  await renamed.getByRole("button", { name: "Archive stage…" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Archive stage?" });
  await expect(confirm).toContainText("“Waiting” leaves the board.");
  await confirm.getByRole("button", { name: "Archive stage" }).click();
  await expect(stage(page, "Waiting")).toHaveCount(0);
  expect(api.writes.at(-1)).toMatchObject({
    method: "POST",
    body: { cards: "move", target_stage_id: api.stages[0].id },
  });
  expect(await documentScrolls(page)).toEqual({ down: false, across: false });
});

test("a writer adds a card and moves it by drag with Undo; nothing else changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [
      wireCard("Book the expo booth crew", stageIds.todo, 1024, {
        label_ids: [labelIds.expo],
        due_on: "2026-09-20",
        checklist: { done: 1, total: 3 },
        assignee_id: peopleIds.ana,
      }),
      wireCard("Renewal terms", stageIds.doing, 1024),
    ],
  });
  await page.goto(kanbanHref());
  // Writers see stage headers as text, with no stage menu.
  await expect(
    board(page).getByRole("button", { name: /Stage settings/ }),
  ).toHaveCount(0);
  await expect(
    board(page).getByRole("button", { name: "Add a stage" }),
  ).toHaveCount(0);
  const crew = stage(page, "To do").getByRole("button", {
    name: /^Book the expo booth crew, objective/,
  });
  await expect(crew).toContainText("Expo");
  await expect(crew).toContainText("Overdue · Sep 20");
  await expect(crew).toContainText("1/3");
  // Every word on a card is on the type scale, 12px at the least (Label);
  // avatar initials at size 24 are 11px for legibility (N23 D6).
  expect(
    await crew.evaluate((card) =>
      [...card.querySelectorAll("*")]
        .filter((element) =>
          [...element.childNodes].some(
            (child) => child.nodeType === 3 && child.textContent?.trim(),
          ),
        )
        .filter((element) => !element.matches('[data-slot="avatar-fallback"]'))
        .map((element) => parseFloat(getComputedStyle(element).fontSize))
        .filter((size) => size < 12),
    ),
  ).toEqual([]);
  await expect(crew.locator('[data-slot="avatar"]')).toHaveAttribute(
    "data-person-color",
    String(personColorIndex(peopleIds.ana)),
  );
  await expect(crew.locator('[data-slot="avatar-fallback"]')).toHaveText("AS");
  await expect(crew.locator('[data-slot="avatar-fallback"]')).toHaveCSS(
    "font-size",
    "11px",
  );

  await stage(page, "To do")
    .getByRole("button", { name: "Add a card" })
    .click();
  // An empty title cannot add a card, and Add card says why.
  await expect(
    page.getByRole("button", { name: "Add card", exact: true }),
  ).toHaveAccessibleDescription("Type a title first.");
  await page
    .getByRole("textbox", { name: "Card title" })
    .fill("Order giveaways");
  await page.getByRole("button", { name: "Add card", exact: true }).click();
  await expect(
    stage(page, "To do").getByRole("button", {
      name: /^Order giveaways, objective/,
    }),
  ).toBeVisible();
  expect(api.writes.at(-1)).toEqual({
    method: "POST",
    path: "/cards",
    body: {
      kind: "objective",
      stage_id: stageIds.todo,
      title: "Order giveaways",
      in_kanban: true,
      in_gantt: false,
      in_calendar: false,
    },
  });
  // The composer stays open with focus in the title while a card is added,
  // so the next title is typed at once and Enter adds it; Escape then
  // closes the composer.
  const title = page.getByRole("textbox", { name: "Card title" });
  await expect(title).toBeFocused();
  const releaseCard = await holdWrites(page, "POST", /\/cards$/);
  await page.keyboard.type("Print badges");
  await page.keyboard.press("Enter");
  await settleReact(page);
  await expect(title).toBeFocused();
  releaseCard();
  await expect(
    stage(page, "To do").getByRole("button", {
      name: /^Print badges, objective/,
    }),
  ).toBeVisible();
  await expect(title).toHaveValue("");
  await page.keyboard.type("Pack the stand");
  await page.keyboard.press("Enter");
  await expect(
    stage(page, "To do").getByRole("button", {
      name: /^Pack the stand, objective/,
    }),
  ).toBeVisible();
  await expect(title).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(title).toHaveCount(0);

  const from = await crew.boundingBox();
  const target = await stage(page, "Doing")
    .getByRole("button", { name: /^Renewal terms, objective/ })
    .boundingBox();
  await drag(
    page,
    { x: from!.x + 40, y: from!.y + 20 },
    { x: target!.x + 40, y: target!.y + target!.height - 4 },
  );
  const toast = page.getByText("Moved to Doing");
  await expect(toast).toBeVisible();
  const move = api.writes.find((write) => write.method === "PATCH");
  expect(move?.body).toEqual({
    revision: 1,
    stage_id: stageIds.doing,
  });
  await expect(
    stage(page, "Doing").getByRole("button", {
      name: /^Book the expo booth crew/,
    }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(
    stage(page, "To do").getByRole("button", {
      name: /^Book the expo booth crew/,
    }),
  ).toBeVisible();
  const undo = api.writes.filter((write) => write.method === "PATCH").at(-1);
  expect(undo?.body).toEqual({
    revision: 2,
    stage_id: stageIds.todo,
    position: 0,
  });
  // Only card PATCHes and the three POSTs: no record, stage or label write.
  expect(
    api.writes.map((write) => `${write.method} ${write.path.split("/")[1]}`),
  ).toEqual([
    "POST cards",
    "POST cards",
    "POST cards",
    "PATCH cards",
    "PATCH cards",
  ]);
});

test("Find a record adds a record card whose dates come from the record", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, { level: "write" });
  await page.goto(kanbanHref());
  await stage(page, "Doing")
    .getByRole("button", { name: "Add a card" })
    .click();
  await page.getByRole("button", { name: "Find a record" }).click();
  await page.getByRole("searchbox", { name: "Find a record" }).fill("Q-241");
  await page.getByRole("button", { name: "Q-24112, Quotes" }).click();
  await expect(page.getByRole("combobox", { name: "Start" })).toHaveValue(
    recordIds.validFrom,
  );
  await expect(page.getByRole("combobox", { name: "Due" })).toHaveValue(
    recordIds.validUntil,
  );
  await page.getByRole("button", { name: "Add card", exact: true }).click();
  const card = stage(page, "Doing").getByRole("button", {
    name: /^Q-24112, Quotes record/,
  });
  await expect(card).toContainText("Pacific Rim Foods");
  await expect(card).toContainText("Sent");
  expect(api.writes.at(-1)?.body).toEqual({
    kind: "record",
    stage_id: stageIds.doing,
    record_id: recordIds.quote,
    in_kanban: true,
    in_gantt: false,
    in_calendar: false,
    start_on: "2026-09-20",
    due_on: "2026-10-13",
  });
});

test("the Kanban composer syncs a new card to Gantt when checked", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, { level: "write" });
  await page.goto(kanbanHref());
  await stage(page, "To do")
    .getByRole("button", { name: "Add a card" })
    .click();
  await page
    .getByRole("textbox", { name: "Card title" })
    .fill("Book the venue");
  const sync = page.getByRole("group", { name: "Sync to other" });
  await sync.getByText("Gantt", { exact: true }).click();
  await expect(sync.getByRole("checkbox", { name: "Gantt" })).toBeChecked();
  await page.getByRole("button", { name: "Add card", exact: true }).click();
  await expect(
    stage(page, "To do").getByRole("button", {
      name: /^Book the venue, objective/,
    }),
  ).toBeVisible();
  expect(api.writes.at(-1)).toEqual({
    method: "POST",
    path: "/cards",
    body: {
      kind: "objective",
      stage_id: stageIds.todo,
      title: "Book the venue",
      in_kanban: true,
      in_gantt: true,
      in_calendar: false,
    },
  });
});

test("on a phone the composer's Sync to other checkboxes stack as 44px rows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installKanbanApi(page, { level: "write" });
  await page.goto(kanbanHref());
  await stage(page, "To do")
    .getByRole("button", { name: "Add a card" })
    .click();
  const sync = page.getByRole("group", { name: "Sync to other" });
  const rows = sync.locator("label");
  await expect(rows).toHaveCount(2);
  const ganttBox = (await rows.nth(0).boundingBox())!;
  const calendarBox = (await rows.nth(1).boundingBox())!;
  expect(ganttBox.height).toBeGreaterThanOrEqual(44);
  expect(calendarBox.height).toBeGreaterThanOrEqual(44);
  expect(calendarBox.y).toBeGreaterThanOrEqual(
    ganttBox.y + ganttBox.height - 1,
  );
  await expect(sync.getByRole("checkbox", { name: "Gantt" })).toBeAttached();
  await expect(sync.getByRole("checkbox", { name: "Calendar" })).toBeAttached();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("checking Calendar in the Kanban composer asks for a date, then creates a Calendar-synced card that can stay Calendar only", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, { level: "write" });
  await page.goto(kanbanHref());
  await stage(page, "To do")
    .getByRole("button", { name: "Add a card" })
    .click();
  await page
    .getByRole("textbox", { name: "Card title" })
    .fill("Trade show prep");
  const sync = page.getByRole("group", { name: "Sync to other" });
  await sync.getByText("Calendar", { exact: true }).click();
  await expect(sync.getByRole("checkbox", { name: "Calendar" })).toBeChecked();
  const add = page.getByRole("button", { name: "Add card", exact: true });
  await expect(add).toHaveAccessibleDescription(
    "Add a start or due date before syncing to Calendar.",
  );
  await stage(page, "To do")
    .getByLabel("Due", { exact: true })
    .fill("2026-11-20");
  await add.click();
  await expect(
    stage(page, "To do").getByRole("button", {
      name: /^Trade show prep, objective/,
    }),
  ).toBeVisible();
  expect(api.writes.at(-1)).toEqual({
    method: "POST",
    path: "/cards",
    body: {
      kind: "objective",
      stage_id: stageIds.todo,
      title: "Trade show prep",
      in_kanban: true,
      in_gantt: false,
      in_calendar: true,
      due_on: "2026-11-20",
    },
  });
  // Removing it from Kanban keeps it active in Calendar only.
  await page
    .getByRole("button", { name: "Card actions for Trade show prep" })
    .click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Remove from Kanban, or delete everywhere?",
  });
  await expect(dialog.getByText("Keeps this item in Calendar.")).toBeVisible();
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect([
    api.cards[0].in_kanban,
    api.cards[0].in_gantt,
    api.cards[0].in_calendar,
    api.cards[0].stage_id,
    api.cards[0].archived_at,
  ]).toEqual([false, false, true, null, null]);
});

test("an undated card disables Sync to Calendar in its menu with the plain refusal", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installKanbanApi(page, {
    level: "write",
    cards: [wireCard("Undated task", stageIds.todo, 1024)],
  });
  await page.goto(kanbanHref());
  await page
    .getByRole("button", { name: "Card actions for Undated task" })
    .click();
  await page.getByRole("menuitem", { name: "Sync to", exact: true }).click();
  const item = page.getByRole("menuitem", { name: "Calendar", exact: true });
  await expect(item).toHaveAttribute("aria-disabled", "true");
  await expect(item).toHaveAccessibleDescription(
    "Add a start or due date before syncing to Calendar.",
  );
  await expect(
    page.getByText("Add a start or due date before syncing to Calendar."),
  ).toBeVisible();
});

test("a Kanban-only card syncs to Gantt from its menu", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [
      wireCard("Book the expo booth crew", stageIds.todo, 1024, {
        in_gantt: false,
      }),
    ],
  });
  await page.goto(kanbanHref());
  await page
    .getByRole("button", { name: "Card actions for Book the expo booth crew" })
    .click();
  await page.getByRole("menuitem", { name: "Sync to", exact: true }).click();
  await page.getByRole("menuitem", { name: "Gantt", exact: true }).click();
  await expect.poll(() => api.cards[0]?.in_gantt).toBe(true);
  expect(api.writes.at(-1)).toEqual({
    method: "PATCH",
    path: `/cards/${api.cards[0].id}`,
    body: { revision: 1, in_gantt: true },
  });
  await expect(
    stage(page, "To do").getByRole("button", {
      name: /^Book the expo booth crew/,
    }),
  ).toBeVisible();
});

test("a two-tab card removes from Kanban only without archiving it in Gantt", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [wireCard("Shared card", stageIds.todo, 1024)],
  });
  await page.goto(kanbanHref());
  await page
    .getByRole("button", { name: "Card actions for Shared card" })
    .click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Remove from Kanban, or delete everywhere?",
  });
  await expect(
    dialog.getByRole("radio", { name: /Remove from Kanban only/ }),
  ).toBeChecked();
  await expect(dialog.getByText("Keeps this item in Gantt.")).toBeVisible();
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    stage(page, "To do").getByRole("button", { name: /^Shared card/ }),
  ).toHaveCount(0);
  expect(api.writes.at(-1)).toEqual({
    method: "PATCH",
    path: `/cards/${api.cards[0].id}`,
    body: { revision: 1, in_kanban: false },
  });
  expect([
    api.cards[0].in_kanban,
    api.cards[0].in_gantt,
    api.cards[0].stage_id,
    api.cards[0].archived_at,
  ]).toEqual([false, true, null, null]);
});

test("archiving a stage keeps its shared cards active in Gantt", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, {
    level: "manage",
    cards: [
      wireCard("Kanban only", stageIds.todo, 1024, { in_gantt: false }),
      wireCard("Shared card", stageIds.todo, 2048),
    ],
  });
  await page.goto(kanbanHref());
  await page
    .getByRole("button", { name: /^To do, 2 cards\. Stage settings$/ })
    .click();
  await page.getByRole("button", { name: "Archive stage…" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Archive stage?" });
  await expect(
    dialog.getByText(
      "Cards only in Kanban are archived. Cards also in Gantt or Calendar stay in those tabs.",
    ),
  ).toBeVisible();
  await dialog.getByText("Archive them too", { exact: true }).click();
  await dialog.getByRole("button", { name: "Archive stage" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(board(page).getByRole("button", { name: /^To do/ })).toHaveCount(
    0,
  );
  expect(api.writes.at(-1)).toMatchObject({
    method: "POST",
    path: `/stages/${stageIds.todo}/archive`,
    body: { cards: "archive" },
  });
  const single = api.cards.find((card) => card.title === "Kanban only");
  const shared = api.cards.find((card) => card.title === "Shared card");
  expect(single?.archived_at).not.toBeNull();
  expect([
    shared?.in_kanban,
    shared?.in_gantt,
    shared?.stage_id,
    shared?.rank,
    shared?.archived_at,
  ]).toEqual([false, true, null, null, null]);
});

test("a reader sees the board read-only; opening a card opens its sheet", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await installKanbanApi(page, {
    level: "read",
    cards: [
      wireCard("Renewal terms", stageIds.doing, 1024),
      lockedCard(stageIds.todo, 1024),
    ],
  });
  await page.goto(kanbanHref());
  await expect(stage(page, "Doing")).toBeVisible();
  await expect(
    board(page).getByRole("button", { name: "Add a card" }),
  ).toHaveCount(0);
  await expect(
    board(page).getByRole("button", { name: "Add a stage" }),
  ).toHaveCount(0);
  await expect(
    board(page).getByRole("button", {
      name: "Card actions for No access to this record",
    }),
  ).toHaveCount(0);
  const readerActions = board(page).getByRole("button", {
    name: "Card actions for Renewal terms",
  });
  await expect(readerActions).toBeVisible();
  await readerActions.click();
  const readerMenu = page.getByRole("menu", {
    name: "Card actions for Renewal terms",
  });
  await expect(readerMenu.getByRole("menuitem")).toHaveText([
    "Open",
    "Copy link",
  ]);
  await page.keyboard.press("Escape");
  await expect(readerActions).toBeFocused();
  await stage(page, "Doing")
    .getByRole("button", { name: /^Renewal terms, objective/ })
    .click();
  const summary = page.getByRole("dialog", { name: "Renewal terms" });
  await expect(summary).toContainText("Doing");
  await expect(page).toHaveURL(/card=/);
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/card=/);

  // Filters are the viewer's own and live in the URL.
  await page.getByRole("searchbox", { name: "Search cards" }).fill("nothing");
  await expect(page).toHaveURL(/search=nothing/);
  await expect(
    stage(page, "Doing").getByRole("button", { name: /objective/ }),
  ).toHaveCount(0);
  expect(await documentScrolls(page)).toEqual({ down: false, across: false });
});

test("a locked record card keeps its place with no name; a writer moves it from its menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [lockedCard(stageIds.todo, 1024)],
  });
  await page.goto(kanbanHref());
  const locked = stage(page, "To do").getByRole("group", {
    name: "No access to this record",
  });
  await expect(locked).toBeVisible();
  await expect(
    locked.getByRole("button", { name: /objective|record,/ }),
  ).toHaveCount(0);
  await locked
    .getByRole("button", { name: "Card actions for No access to this record" })
    .click();
  const lockedMenu = page.getByRole("menu", {
    name: "Card actions for No access to this record",
  });
  await expect(lockedMenu.getByRole("menuitem")).toHaveText([
    "Move to",
    "Remove or delete…",
  ]);
  await lockedMenu
    .getByRole("menuitem", { name: "Move to", exact: true })
    .click();
  await page.getByRole("menuitemradio", { name: "Done" }).click();
  await expect(
    stage(page, "Done").getByRole("group", {
      name: "No access to this record",
    }),
  ).toBeVisible();
  expect(api.writes.at(-1)?.body).toEqual({
    revision: 1,
    stage_id: stageIds.done,
  });
});

test("Space lifts a card, arrows move it, Space drops it; the live region says each step", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [
      wireCard("Book the expo booth crew", stageIds.todo, 1024),
      wireCard("Renewal terms", stageIds.doing, 1024),
    ],
  });
  await page.goto(kanbanHref());
  const crew = stage(page, "To do").getByRole("button", {
    name: /^Book the expo booth crew, objective/,
  });
  await crew.focus();
  await page.keyboard.press("Space");
  const live = page.getByRole("status").filter({ hasText: "Lifted" });
  await expect(live).toHaveText(
    "Lifted Book the expo booth crew. To do, position 1 of 1. Arrow keys move it, Space drops it, Escape cancels.",
  );
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText("Doing, position 1 of 2.")).toBeAttached();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await expect(
    page.getByText(
      "Dropped Book the expo booth crew in Doing, position 2 of 2.",
    ),
  ).toBeAttached();
  await expect(page.getByText("Moved to Doing")).toBeVisible();
  expect(api.writes.at(-1)?.body).toEqual({
    revision: 1,
    stage_id: stageIds.doing,
  });
  // Focus stays on the moved card.
  await expect(
    stage(page, "Doing").getByRole("button", {
      name: /^Book the expo booth crew/,
    }),
  ).toBeFocused();

  // Escape puts a lifted card back.
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Escape");
  await expect(
    page.getByText("Move cancelled. Book the expo booth crew stays in Doing."),
  ).toBeAttached();
  expect(api.writes.filter((write) => write.method === "PATCH")).toHaveLength(
    1,
  );
});

test("over its WIP limit a stage reads 6 / 5 in warn; a long stage pages by 25", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const cards = [
    ...Array.from({ length: 6 }, (_, index) =>
      wireCard(`Waiting card ${index + 1}`, stageIds.doing, (index + 1) * 1024),
    ),
    ...Array.from({ length: 41 }, (_, index) =>
      wireCard(`Done card ${index + 1}`, stageIds.done, (index + 1) * 1024),
    ),
  ];
  await installKanbanApi(page, {
    stages: [
      wireStage(stageIds.todo, "To do", 0),
      wireStage(stageIds.doing, "Doing", 1, { wip_limit: 5 }),
      wireStage(stageIds.done, "Done", 2),
    ],
    cards,
  });
  await page.goto(kanbanHref());
  const header = page.getByRole("button", {
    name: "Doing, 6 cards, over its limit of 5. Stage settings",
  });
  await expect(header).toContainText("6 / 5");
  await expect(header).toHaveAttribute("data-over", "");
  const done = stage(page, "Done");
  // The page stays still: the board ends inside the window, and only the
  // long stage scrolls, with its page line and Add a card in view.
  await expect(done.getByText("25 of 41")).toBeInViewport();
  await expect(
    done.getByRole("button", { name: "Add a card" }),
  ).toBeInViewport();
  const surface = await board(page).boundingBox();
  expect(surface!.y + surface!.height).toBeLessThanOrEqual(900);
  expect(await documentScrolls(page)).toEqual({ down: false, across: false });
  await expect(done.getByRole("button", { name: /^Done card/ })).toHaveCount(
    25,
  );
  await done.getByRole("button", { name: "Show 16 more" }).click();
  await expect(done.getByRole("button", { name: /^Done card/ })).toHaveCount(
    41,
  );
});

test("a move another person beat says so and reads the board again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [wireCard("Book the expo booth crew", stageIds.todo, 1024)],
  });
  await page.goto(kanbanHref());
  const crew = stage(page, "To do").getByRole("button", {
    name: /^Book the expo booth crew, objective/,
  });
  await expect(crew).toBeVisible();
  const reads = api.cardReads;
  api.staleNext = true;
  await page
    .getByRole("button", { name: "Card actions for Book the expo booth crew" })
    .click();
  await page.getByRole("menuitem", { name: "Move to", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Done" }).click();
  await expect(
    page.getByRole("heading", { name: "Someone changed this card first." }),
  ).toBeVisible();
  await expect.poll(() => api.cardReads).toBeGreaterThan(reads);
  await expect(
    stage(page, "To do").getByRole("button", {
      name: /^Book the expo booth crew/,
    }),
  ).toBeVisible();
});

test("on a phone one stage shows at a time, with a switcher and Move to stage", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [
      wireCard("Book the expo booth crew", stageIds.todo, 1024),
      wireCard("Renewal terms", stageIds.doing, 1024),
      wireCard("Price list", stageIds.doing, 2048),
    ],
  });
  await page.goto(kanbanHref());
  const switcher = page.getByRole("navigation", { name: "Stages" });
  await expect(
    switcher.getByRole("button", { name: "To do, 1 card" }),
  ).toHaveAttribute("aria-current", "true");
  await expect(stage(page, "Doing")).toHaveCount(0);
  const doing = switcher.getByRole("button", { name: "Doing, 2 cards" });
  const box = await doing.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await doing.click();
  await expect(stage(page, "Doing")).toBeVisible();
  await expect(stage(page, "To do")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Card actions for Price list" })
    .click();
  await page.getByRole("menuitem", { name: "Move to", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "To do" }).click();
  await expect(page.getByText("Moved to To do")).toBeVisible();
  expect(api.writes.at(-1)?.body).toEqual({
    revision: 1,
    stage_id: stageIds.todo,
  });
  expect(await documentScrolls(page)).toMatchObject({ across: false });
});

test("on a phone Filters opens a sheet with Labels and Due, and the board follows each choice", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installKanbanApi(page, {
    level: "write",
    cards: [
      wireCard("Book the expo booth crew", stageIds.todo, 1024, {
        label_ids: [labelIds.expo],
      }),
      wireCard("Price list", stageIds.todo, 2048, {
        label_ids: [labelIds.pricing],
      }),
    ],
  });
  await page.goto(kanbanHref());
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const filters = page.getByRole("dialog", { name: "Filters", exact: true });
  // The 44px row is the target; the box inside is drawn, not native.
  await filters.getByText("Expo", { exact: true }).click();
  await expect(
    filters.getByRole("checkbox", { name: "Expo", exact: true }),
  ).toBeChecked();
  await expect(page).toHaveURL(new RegExp(`label=${labelIds.expo}`));
  await filters.getByLabel("Due", { exact: true }).selectOption("overdue");
  await expect(page).toHaveURL(/due=overdue/);
  const heights = await filters.evaluate((root) =>
    [...root.querySelectorAll("button, select, label:has(input)")].map(
      (node) => node.getBoundingClientRect().height,
    ),
  );
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  await filters.getByRole("button", { name: "Clear all", exact: true }).click();
  await expect(page).not.toHaveURL(/label=|due=/);
  await page.keyboard.press("Escape");
  await expect(stage(page, "To do")).toContainText("Price list");
  expect(await documentScrolls(page)).toMatchObject({ across: false });
});

test("a lifted card is put back when focus leaves it, so another card can be lifted", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [
      wireCard("Book the expo booth crew", stageIds.todo, 1024),
      wireCard("Renewal terms", stageIds.doing, 1024),
    ],
  });
  await page.goto(kanbanHref());
  const crew = stage(page, "To do").getByRole("button", {
    name: /^Book the expo booth crew, objective/,
  });
  await crew.focus();
  await page.keyboard.press("Space");
  await expect(
    page.getByText(/^Lifted Book the expo booth crew/),
  ).toBeAttached();
  // Its own menu button keeps the lift; the next card does not.
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", {
      name: "Card actions for Book the expo booth crew",
    }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.getByText("Move cancelled. Book the expo booth crew stays in To do."),
  ).toBeAttached();
  // Focus went on to the stage's Add a card; any other card lifts now.
  await expect(
    stage(page, "To do").getByRole("button", { name: "Add a card" }),
  ).toBeFocused();
  await stage(page, "Doing")
    .getByRole("button", { name: /^Renewal terms/ })
    .focus();
  await page.keyboard.press("Space");
  await expect(page.getByText(/^Lifted Renewal terms/)).toBeAttached();
  expect(api.writes).toEqual([]);
});

test("stages keep a readable width, and Add a card follows the last card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installKanbanApi(page, {
    level: "write",
    cards: [wireCard("Book the expo booth crew", stageIds.todo, 1024)],
  });
  await page.goto(kanbanHref());
  const todo = stage(page, "To do");
  // Three stages at 1440 stop at 17rem, not a third of the board each.
  const width = (await todo.boundingBox())!.width;
  expect(width).toBeLessThanOrEqual(272 + 1);
  const last = await todo
    .getByRole("button", { name: /^Book the expo booth crew/ })
    .boundingBox();
  const add = await todo
    .getByRole("button", { name: "Add a card" })
    .boundingBox();
  // On a short stage the block sits under the last card, not at the foot.
  expect(add!.y - (last!.y + last!.height)).toBeGreaterThanOrEqual(0);
  expect(add!.y - (last!.y + last!.height)).toBeLessThan(24);
});

test("a non-author writer edits an event card's labels, stage and checklist, but not its event details", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const eventId = "00000000-0000-4000-8000-00000000a001";
  const cardId = "00000000-0000-4000-8000-00000000a002";
  const eventCard = wireCard("Synced review", stageIds.todo, 1024, {
    id: cardId,
    kind: "event",
    in_calendar: false,
    in_gantt: true,
    start_on: "2026-09-14",
    due_on: "2026-09-16",
    event: {
      event_id: eventId,
      author_id: peopleIds.ana,
      all_day: true,
      start_at: null,
      end_at: null,
      timezone_name: "Asia/Manila",
      location: "Hall",
      revision: 2,
      board_revision: 1,
    },
  });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [eventCard],
    extras: { [cardId]: { checklist: [] } },
  });
  await page.goto(kanbanHref());
  await board(page)
    .getByRole("button", { name: /^Synced review, event/ })
    .click();
  const sheet = page.getByRole("dialog", { name: "Synced review" });
  await expect(sheet).toBeVisible();
  await expect(
    sheet.getByText(
      "Only the event author or a board manager can edit event details and dates.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(sheet.getByLabel("Card title")).toHaveCount(0);
  await expect(sheet.getByPlaceholder("Add a description")).toHaveCount(0);
  await expect(
    sheet.getByRole("button", { name: "Sync to Calendar", exact: true }),
  ).toBeDisabled();
  await expect(
    sheet.getByRole("button", { name: "Move to stage" }),
  ).toBeVisible();

  await sheet.getByLabel("New checklist item").fill("Confirm room");
  await sheet.getByRole("button", { name: "Add item" }).click();
  await expect
    .poll(() =>
      api.writes.some(
        (write) =>
          write.path === `/cards/${cardId}/checklist` &&
          (write.body as { text?: string }).text === "Confirm room",
      ),
    )
    .toBe(true);

  await sheet.getByRole("button", { name: "Add labels" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Expo" }).click();
  await expect
    .poll(() =>
      api.writes.some(
        (write) =>
          write.method === "PATCH" &&
          write.path === `/cards/${cardId}` &&
          JSON.stringify((write.body as { label_ids?: string[] }).label_ids) ===
            JSON.stringify([labelIds.expo]),
      ),
    )
    .toBe(true);

  await sheet.getByRole("button", { name: "Move to stage" }).click();
  await page.getByRole("menuitemradio", { name: "Doing" }).click();
  await expect
    .poll(() =>
      api.writes.some(
        (write) =>
          write.method === "PATCH" &&
          write.path === `/cards/${cardId}` &&
          (write.body as { stage_id?: string }).stage_id === stageIds.doing,
      ),
    )
    .toBe(true);

  await sheet.getByRole("button", { name: "More card actions" }).click();
  await page.getByRole("menuitem", { name: "Remove or delete…" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Remove from Kanban?",
  });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText("Delete everywhere", { exact: true }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("an event card's author edits its title and keeps the card sheet open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const eventId = "00000000-0000-4000-8000-00000000a011";
  const cardId = "00000000-0000-4000-8000-00000000a012";
  const eventCard = wireCard("Planning session", stageIds.todo, 1024, {
    id: cardId,
    kind: "event",
    title: "Planning session",
    in_calendar: true,
    in_gantt: true,
    start_on: "2026-09-14",
    due_on: "2026-09-16",
    event: {
      event_id: eventId,
      author_id: userId,
      all_day: true,
      start_at: null,
      end_at: null,
      timezone_name: "Asia/Manila",
      location: "Room 2",
      revision: 2,
      board_revision: 1,
    },
  });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [eventCard],
  });
  await page.goto(kanbanHref());
  await board(page)
    .getByRole("button", { name: /^Planning session, event/ })
    .click();
  const sheet = page.getByRole("dialog", { name: "Planning session" });
  const title = sheet.getByLabel("Card title");
  await expect(title).toBeVisible();
  await title.fill("Updated planning session");
  await title.press("Enter");
  await expect
    .poll(() =>
      api.writes.some(
        (write) =>
          write.method === "PATCH" &&
          write.path === `/cards/${cardId}` &&
          (write.body as { title?: string }).title ===
            "Updated planning session",
      ),
    )
    .toBe(true);
  await expect(sheet.getByLabel("Card title")).toBeVisible();
});

test("a record's date order error links to both date fields", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installKanbanApi(page, { level: "write" });
  await page.goto(kanbanHref());
  await stage(page, "Doing")
    .getByRole("button", { name: "Add a card" })
    .click();
  await page.getByRole("button", { name: "Find a record" }).click();
  await page.getByRole("searchbox", { name: "Find a record" }).fill("Q-241");
  await page.getByRole("button", { name: "Q-24112, Quotes" }).click();
  const start = page.getByRole("combobox", { name: "Start" });
  const due = page.getByRole("combobox", { name: "Due" });
  await start.selectOption(recordIds.validUntil);
  await due.selectOption(recordIds.validFrom);
  const message = page.getByRole("alert").filter({
    hasText: "The start must not be after the due date.",
  });
  await expect(message).toBeVisible();
  const describedBy = await message.getAttribute("id");
  expect(describedBy).not.toBeNull();
  for (const field of [start, due]) {
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAttribute("aria-describedby", describedBy!);
  }
});

test("a non-author writer's event card menu disables Calendar sync and hides Archive event", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const eventId = "00000000-0000-4000-8000-00000000a021";
  const cardId = "00000000-0000-4000-8000-00000000a022";
  const eventCard = wireCard("Solo event", stageIds.todo, 1024, {
    id: cardId,
    kind: "event",
    in_calendar: false,
    in_gantt: false,
    start_on: "2026-09-14",
    due_on: "2026-09-16",
    event: {
      event_id: eventId,
      author_id: peopleIds.ana,
      all_day: true,
      start_at: null,
      end_at: null,
      timezone_name: "Asia/Manila",
      location: "Hall",
      revision: 2,
      board_revision: 1,
    },
  });
  await installKanbanApi(page, { level: "write", cards: [eventCard] });
  await page.goto(kanbanHref());
  await page
    .getByRole("button", { name: "Card actions for Solo event" })
    .click();
  await page.getByRole("menuitem", { name: "Sync to", exact: true }).click();
  const syncCalendar = page.getByRole("menuitem", {
    name: "Calendar",
    exact: true,
  });
  await expect(syncCalendar).toHaveAttribute("aria-disabled", "true");
  await expect(syncCalendar).toHaveAccessibleDescription(
    "Only the event author or a board manager can edit event details and dates.",
  );
  await expect(
    page.getByText(
      "Only the event author or a board manager can edit event details and dates.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Archive event" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  await board(page)
    .getByRole("button", { name: /^Solo event, event/ })
    .click();
  const sheet = page.getByRole("dialog", { name: "Solo event" });
  await expect(sheet).toBeVisible();
  await expect(
    sheet.getByRole("button", { name: "Sync to Calendar", exact: true }),
  ).toBeDisabled();
  await sheet.getByRole("button", { name: "More card actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Archive event" }),
  ).toHaveCount(0);
});

test("seven people in the Kanban filter stack at 1440px and stay 44px without overlap at 1024px", async ({
  page,
}) => {
  const extraPeople = [
    ["00000000-0000-4000-8000-00000000e204", "Dana Flores"],
    ["00000000-0000-4000-8000-00000000e205", "Eli Navarro"],
    ["00000000-0000-4000-8000-00000000e206", "Fay Lim"],
    ["00000000-0000-4000-8000-00000000e207", "Gil Ramos"],
  ] as const;
  const allPeople: Record<string, string> = {
    [peopleIds.ana]: "Ana Santos",
    [peopleIds.ben]: "Ben Reyes",
    [peopleIds.carla]: "Carla Diaz",
    ...Object.fromEntries(extraPeople),
  };
  const cards = Object.keys(allPeople).map((assigneeId, index) =>
    wireCard(`Task for ${allPeople[assigneeId]}`, stageIds.todo, index + 1, {
      id: `00000000-0000-4000-8000-00000000f10${index + 1}`,
      assignee_id: assigneeId,
    }),
  );
  await installKanbanApi(page, { level: "write", cards });
  await page.route("**/api/users/*/card", (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[3];
    return allPeople[id]
      ? route.fulfill({
          json: {
            display_name: allPeople[id],
            job_title: null,
            avatar_url: null,
            email: null,
            phone: null,
            bio: null,
          },
        })
      : route.fulfill({ status: 404, json: { detail: "Not found" } });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(kanbanHref());
  const filter = page.getByRole("group", {
    name: "Filter by person",
    exact: true,
  });
  const buttons = filter.getByRole("button");
  await expect(buttons).toHaveCount(5);
  await expect(buttons.nth(4)).toHaveText("+3");
  await expect(buttons.nth(4)).toHaveAccessibleName("3 more people");

  const desktopBoxes = await Promise.all(
    [0, 1, 2, 3, 4].map((index) => buttons.nth(index).boundingBox()),
  );
  for (let index = 0; index < 4; index += 1) {
    expect(Math.round(desktopBoxes[index]!.width)).toBe(32);
    expect(
      Math.abs(desktopBoxes[index + 1]!.x - desktopBoxes[index]!.x - 27),
    ).toBeLessThanOrEqual(0.5);
  }
  const anaButton = filter.getByRole("button", {
    name: "Ana Santos",
    exact: true,
  });
  await expect(anaButton.locator('[data-slot="avatar"]')).toHaveAttribute(
    "data-person-color",
    String(personColorIndex(peopleIds.ana)),
  );
  for (const name of ["Ana Santos", "Ben Reyes", "Carla Diaz", "Dana Flores"]) {
    const button = filter.getByRole("button", { name, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "false");
  }
  await buttons.nth(4).click();
  await page.getByRole("menuitemradio", { name: "Eli Navarro" }).click();
  await expect(
    stage(page, "To do").getByRole("button", {
      name: /^Task for Eli Navarro/,
    }),
  ).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 768 });
  const tabletBoxes = await Promise.all(
    [0, 1, 2, 3, 4].map((index) => buttons.nth(index).boundingBox()),
  );
  for (let index = 0; index < tabletBoxes.length; index += 1) {
    expect(tabletBoxes[index]!.width).toBeGreaterThanOrEqual(44);
    expect(tabletBoxes[index]!.height).toBeGreaterThanOrEqual(44);
    if (index > 0)
      expect(tabletBoxes[index]!.x).toBeGreaterThanOrEqual(
        tabletBoxes[index - 1]!.x + tabletBoxes[index - 1]!.width - 0.5,
      );
  }
});

test("right-click opens the card menu, and Assign to, Due date, Open and Pick a date act on the card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Book the expo booth crew", stageIds.todo, 1024, {
    in_gantt: false,
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(kanbanHref());
  const face = stage(page, "To do").getByRole("button", {
    name: /^Book the expo booth crew, objective/,
  });
  await face.click({ button: "right" });
  const menu = page.getByRole("menu", {
    name: "Card actions for Book the expo booth crew",
  });
  await expect(menu).toBeVisible();
  for (const name of [
    "Open",
    "Move to",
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
  expect(api.writes).toEqual([]);

  await menu.getByRole("menuitem", { name: "Assign to", exact: true }).click();
  await page.getByRole("menuitem", { name: "Ana Santos", exact: true }).click();
  await expect
    .poll(() => api.writes)
    .toEqual([
      {
        method: "PATCH",
        path: `/cards/${card.id}`,
        body: { revision: 1, assignee_id: peopleIds.ana },
      },
    ]);
  await expect(face).toBeFocused();

  const actions = page.getByRole("button", {
    name: "Card actions for Book the expo booth crew",
  });
  await actions.click();
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Due date", exact: true }).click();
  await page.getByRole("menuitem", { name: "Tomorrow", exact: true }).click();
  await expect
    .poll(() => api.writes)
    .toEqual([
      {
        method: "PATCH",
        path: `/cards/${card.id}`,
        body: { revision: 1, assignee_id: peopleIds.ana },
      },
      {
        method: "PATCH",
        path: `/cards/${card.id}`,
        body: { revision: 2, due_on: "2026-09-26" },
      },
    ]);
  await expect(
    stage(page, "To do").getByRole("button", {
      name: /^Book the expo booth crew, objective/,
    }),
  ).toContainText("Due Sep 26");
  await expect(actions).toBeFocused();

  await actions.click();
  await page.getByRole("menuitem", { name: "Open", exact: true }).click();
  const opened = await openedSheet(
    page.getByRole("dialog", { name: "Book the expo booth crew", exact: true }),
  );
  await expect(opened).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(opened).toHaveCount(0);
  await expect(actions).toBeFocused();

  await actions.click();
  await menu.getByRole("menuitem", { name: "Due date", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Pick a date", exact: true })
    .click();
  const dated = await openedSheet(
    page.getByRole("dialog", { name: "Book the expo booth crew", exact: true }),
  );
  await expect(dated.getByLabel("Start", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dated).toHaveCount(0);
  await expect(actions).toBeFocused();
});

test("a writer sees every card action on a board card", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const level = "write" as const;
  await installKanbanApi(page, {
    level,
    cards: [wireCard("Role card", stageIds.todo, 1024, { in_gantt: false })],
  });
  await page.goto(kanbanHref());
  await page
    .getByRole("button", { name: "Card actions for Role card" })
    .click();
  await expect(
    page
      .getByRole("menu", { name: "Card actions for Role card" })
      .getByRole("menuitem"),
  ).toHaveText([
    "Open",
    "Move to",
    "Assign to",
    "Due date",
    "Labels",
    "Sync to",
    "Copy link",
    "Archive card",
  ]);
});

test("a manager sees every card action", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installKanbanApi(page, {
    level: "manage",
    cards: [wireCard("Role card", stageIds.todo, 1024, { in_gantt: false })],
  });
  await page.goto(kanbanHref());
  await page
    .getByRole("button", { name: "Card actions for Role card" })
    .click();
  await expect(
    page
      .getByRole("menu", { name: "Card actions for Role card" })
      .getByRole("menuitem"),
  ).toHaveText([
    "Open",
    "Move to",
    "Assign to",
    "Due date",
    "Labels",
    "Sync to",
    "Copy link",
    "Archive card",
  ]);
});

test("Shift+F10, the Menu key and the card's ... button open the same menu and Escape returns focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installKanbanApi(page, {
    level: "write",
    cards: [
      wireCard("Keyboard card", stageIds.todo, 1024, { in_gantt: false }),
    ],
  });
  await page.goto(kanbanHref());
  const face = stage(page, "To do").getByRole("button", {
    name: /^Keyboard card, objective/,
  });
  await face.focus();
  await page.keyboard.press("Shift+F10");
  const menu = page.getByRole("menu", {
    name: "Card actions for Keyboard card",
  });
  await expect(menu).toBeVisible();
  await expect(
    menu.getByRole("menuitem", { name: "Open", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => menu.evaluate((node) => node.contains(document.activeElement)))
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(face).toBeFocused();

  await page.keyboard.press("ContextMenu");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(face).toBeFocused();

  const actions = page.getByRole("button", {
    name: "Card actions for Keyboard card",
  });
  await actions.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(actions).toBeFocused();
});

test("an empty Kanban stage offers New item in this stage, which opens its card composer focused", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installKanbanApi(page, { level: "write", cards: [] });
  await page.goto(kanbanHref());
  await stage(page, "Doing").getByText("No cards", { exact: true }).click({
    button: "right",
  });
  const item = page.getByRole("menuitem", {
    name: "New item in this stage",
    exact: true,
  });
  await expect(item).toBeVisible();
  await item.click();
  const title = stage(page, "Doing").getByRole("textbox", {
    name: "Card title",
  });
  await expect(title).toBeVisible();
  await expect(title).toBeFocused();
});

test("an empty Kanban stage shows no menu to a reader", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installKanbanApi(page, { level: "read", cards: [] });
  await page.goto(kanbanHref());
  await stage(page, "Doing").getByText("No cards", { exact: true }).click({
    button: "right",
  });
  await expect(
    page.getByRole("menuitem", { name: "New item in this stage" }),
  ).toHaveCount(0);
});

test("a move and a single-tab archive from the card menu keep their Undo", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const moving = wireCard("Move me", stageIds.todo, 1024, { in_gantt: false });
  const archiving = wireCard("Archive me", stageIds.todo, 2048, {
    in_gantt: false,
  });
  const api = await installKanbanApi(page, {
    level: "write",
    cards: [moving, archiving],
  });
  await page.goto(kanbanHref());
  await page.getByRole("button", { name: "Card actions for Move me" }).click();
  await page.getByRole("menuitem", { name: "Move to", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Doing", exact: true }).click();
  await expect(page.getByText("Moved to Doing")).toBeVisible();
  expect(api.writes.at(-1)).toEqual({
    method: "PATCH",
    path: `/cards/${moving.id}`,
    body: { revision: 1, stage_id: stageIds.doing },
  });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => api.writes.length).toBe(2);
  expect(api.writes.at(-1)).toEqual({
    method: "PATCH",
    path: `/cards/${moving.id}`,
    body: { revision: 2, stage_id: stageIds.todo, position: 0 },
  });
  await expect(
    stage(page, "To do").getByRole("button", { name: /^Move me, objective/ }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Card actions for Archive me" })
    .click();
  await page
    .getByRole("menuitem", { name: "Archive card", exact: true })
    .click();
  await expect(page.getByText("Archive me archived")).toBeVisible();
  expect(api.writes.at(-1)).toEqual({
    method: "POST",
    path: `/cards/${archiving.id}/archive`,
    body: { revision: 1 },
  });
  await expect(
    stage(page, "To do").getByRole("button", {
      name: /^Archive me, objective/,
    }),
  ).toHaveCount(0);
  await expect
    .poll(() => page.getByRole("button", { name: "Undo", exact: true }).count())
    .toBe(1);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect
    .poll(() => api.writes.at(-1))
    .toEqual({
      method: "POST",
      path: `/cards/${archiving.id}/restore`,
      body: { revision: 2, stage_id: stageIds.todo },
    });
  await expect(
    stage(page, "To do").getByRole("button", {
      name: /^Archive me, objective/,
    }),
  ).toBeVisible();
});

test("Copy link copies the card's own address and says when it works or fails", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          document.documentElement.dataset.copied = text;
        },
      },
    });
  });
  const card = wireCard("Copy card", stageIds.todo, 1024, { in_gantt: false });
  await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(kanbanHref());
  const notices = page.getByRole("region", { name: "Status messages" });
  const copy = async () => {
    await page
      .getByRole("button", { name: "Card actions for Copy card" })
      .click();
    await page
      .getByRole("menuitem", { name: "Copy link", exact: true })
      .click();
  };
  await copy();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.dataset.copied ?? ""),
    )
    .toBe(
      `${new URL(page.url()).origin}/boards?board=${boardId}&section=kanban&card=${card.id}`,
    );
  await expect(notices.getByText("Link copied", { exact: true })).toBeVisible();
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("refused")) },
    }),
  );
  await copy();
  await expect(
    notices.getByText("Could not copy the link", { exact: true }),
  ).toBeVisible();
});

// An insecure address (http on the office network) has no clipboard at all.
test("Copy link says when this browser has no clipboard", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    }),
  );
  const card = wireCard("Copy card", stageIds.todo, 1024, { in_gantt: false });
  await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(kanbanHref());
  await page
    .getByRole("button", { name: "Card actions for Copy card" })
    .click();
  await page.getByRole("menuitem", { name: "Copy link", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "Status messages" })
      .getByText("Could not copy the link", { exact: true }),
  ).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("a live move keeps the card menu on the same card and returns focus to its new place", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  const card = wireCard("Moving card", stageIds.todo, 1024, {
    in_gantt: false,
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(kanbanHref());
  await sendOpenViewEvent(page, "resync");
  const actions = page.getByRole("button", {
    name: "Card actions for Moving card",
  });
  await actions.click();
  const menu = page.getByRole("menu", {
    name: "Card actions for Moving card",
  });
  await expect(menu).toBeVisible();
  const stored = api.cards.find((item) => item.id === card.id);
  if (!stored) throw new Error("No moving card");
  stored.stage_id = stageIds.doing;
  stored.rank = 1024;
  stored.revision = 2;
  await sendOpenViewEvent(page, "invalidate", {
    entity: "board_cards",
    board_id: boardId,
  });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Move to", exact: true }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Doing", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Due date", exact: true }).click();
  await page.getByRole("menuitem", { name: "Tomorrow", exact: true }).click();
  await expect
    .poll(() => api.writes.filter((write) => write.method === "PATCH"))
    .toEqual([
      {
        method: "PATCH",
        path: `/cards/${card.id}`,
        body: { revision: 2, due_on: "2026-09-26" },
      },
    ]);
  await expect(menu).toHaveCount(0);
  await expect(
    stage(page, "Doing").getByRole("button", {
      name: "Card actions for Moving card",
    }),
  ).toBeFocused();
});

test("the Assign to submenu loads board readers only when it opens and a touch contextmenu opens nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Lazy card", stageIds.todo, 1024, {
    in_gantt: false,
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(kanbanHref());
  await page
    .getByRole("button", { name: "Card actions for Lazy card" })
    .click();
  const menu = page.getByRole("menu", { name: "Card actions for Lazy card" });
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
    const face = document.querySelector<HTMLElement>(
      `[data-kanban-card="${cardId}"] [data-kanban-focus]`,
    );
    face?.dispatchEvent(
      new PointerEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        pointerType: "touch",
      }),
    );
  }, card.id);
  await expect(menu).toHaveCount(0);
});

test("a live removal closes the open card menu", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  const card = wireCard("Removed card", stageIds.todo, 1024, {
    in_gantt: false,
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(kanbanHref());
  await sendOpenViewEvent(page, "resync");
  await page
    .getByRole("button", { name: "Card actions for Removed card" })
    .click();
  const menu = page.getByRole("menu", {
    name: "Card actions for Removed card",
  });
  await expect(menu).toBeVisible();
  const stored = api.cards.find((item) => item.id === card.id);
  if (!stored) throw new Error("No removed card");
  stored.archived_at = "2026-09-20T00:00:00Z";
  await sendOpenViewEvent(page, "invalidate", {
    entity: "board_cards",
    board_id: boardId,
  });
  await expect(menu).toHaveCount(0);
});

test("while a card change is saving, the card menu turns its write actions off with a reason", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Saving card", stageIds.todo, 1024, {
    in_gantt: false,
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(kanbanHref());
  const release = await holdWrites(page, "PATCH", /\/cards\/[^/]+$/);
  await page
    .getByRole("button", { name: "Card actions for Saving card" })
    .click();
  await page.getByRole("menuitem", { name: "Move to", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Doing", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Card actions for Saving card" });
  await expect(menu).toHaveCount(0);
  await page
    .getByRole("button", { name: "Card actions for Saving card" })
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

test("a long card title is shortened in the menu label, while the card keeps its full name", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const title =
    "Book the expo booth crew, order the badges and confirm the loading bay";
  await installKanbanApi(page, {
    level: "write",
    cards: [wireCard(title, stageIds.todo, 1024, { in_gantt: false })],
  });
  await page.goto(kanbanHref());
  const actions = page.getByRole("button", {
    name: `Card actions for ${title}`,
  });
  await expect(actions).toBeVisible();
  await actions.click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute("aria-label", /…$/);
  const label = await menu.getAttribute("aria-label");
  expect(label).toHaveLength("Card actions for ".length + 40);
  await page.keyboard.press("Escape");
  await expect(actions).toBeFocused();
});

test("a card's Labels submenu toggles a label and keeps the card menu open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Label card", stageIds.todo, 1024, {
    in_gantt: false,
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(kanbanHref());
  await page
    .getByRole("button", { name: "Card actions for Label card" })
    .click();
  await page.getByRole("menuitem", { name: "Labels", exact: true }).click();
  const expo = page.getByRole("menuitemcheckbox", { name: "Expo" });
  await expect(expo).toHaveAttribute("aria-checked", "false");
  await expo.click();
  await expect
    .poll(() => api.writes)
    .toEqual([
      {
        method: "PATCH",
        path: `/cards/${card.id}`,
        body: { revision: 1, label_ids: [labelIds.expo] },
      },
    ]);
  await expect(
    page.getByRole("menu", { name: "Card actions for Label card" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitemcheckbox", { name: "Expo" }),
  ).toHaveAttribute("aria-checked", "true");
});

test("at 390 the card's ... button is 44px, always shows, and the page does not scroll sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installKanbanApi(page, {
    level: "read",
    cards: [wireCard("Book the expo booth crew", stageIds.todo, 1024)],
  });
  await page.goto(kanbanHref());
  const actions = page.getByRole("button", {
    name: "Card actions for Book the expo booth crew",
  });
  await expect(actions).toBeVisible();
  await expect(actions).toHaveCSS("opacity", "1");
  const box = await actions.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(await documentScrolls(page)).toMatchObject({ across: false });
});

test("a finished card action does not take focus from Search after the card leaves the view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Focus card", stageIds.todo, 1024, {
    in_gantt: false,
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(kanbanHref());
  const { release, started } = await holdWritesStarted(
    page,
    "PATCH",
    /\/cards\/[^/]+$/,
  );
  const face = stage(page, "To do").getByRole("button", {
    name: /^Focus card, objective/,
  });
  await face.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Doing", exact: true }).click();
  await started;
  const search = page.getByRole("searchbox", { name: "Search cards" });
  await search.fill("nothing");
  await expect(
    page.getByRole("button", { name: /^Focus card, objective/ }),
  ).toHaveCount(0);
  release();
  await expect(page.getByText("Moved to Doing")).toBeVisible();
  await settleReact(page);
  await search.fill("");
  await expect(
    stage(page, "Doing").getByRole("button", {
      name: /^Focus card, objective/,
    }),
  ).toBeVisible();
  await settleReact(page);
  await expect(search).toBeFocused();
  await page.keyboard.press("Space");
  await expect(search).toHaveValue(" ");
  await expect(page.getByText(/^Lifted/)).toHaveCount(0);
  expect(api.writes.filter((write) => write.method === "PATCH")).toHaveLength(
    1,
  );
});

test("while an assignee choice saves, a keyboard move waits instead of sending the old revision", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Own card", stageIds.todo, 1024, { in_gantt: false });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(kanbanHref());
  const { release, started } = await holdWritesStarted(
    page,
    "PATCH",
    /\/cards\/[^/]+$/,
  );
  await page.getByRole("button", { name: "Card actions for Own card" }).click();
  await page.getByRole("menuitem", { name: "Assign to", exact: true }).click();
  await page.getByRole("menuitem", { name: "Ana Santos", exact: true }).click();
  await started;
  const face = stage(page, "To do").getByRole("button", {
    name: /^Own card, objective/,
  });
  await face.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  release();
  await expect
    .poll(() => api.writes.filter((write) => write.method === "PATCH").length)
    .toBe(1);
  await expect(
    page.getByRole("heading", { name: "Someone changed this card first." }),
  ).toHaveCount(0);
  await expect(
    stage(page, "To do").getByRole("button", { name: /^Own card, objective/ }),
  ).toBeVisible();
});

test("the Assign to list shows loading and error rows, retries on reopen, and More people opens the card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Assign card", stageIds.todo, 1024, {
    in_gantt: false,
  });
  await installKanbanApi(page, { level: "write", cards: [card] });
  const people = Array.from({ length: 100 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${(0x10000 + index).toString(16).padStart(12, "0")}`,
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
  await page.goto(kanbanHref());
  const openAssign = async () => {
    await page
      .getByRole("button", { name: "Card actions for Assign card" })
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
    page.getByRole("dialog", { name: "Assign card", exact: true }),
  );
  await expect(sheet).toBeVisible();
});

for (const level of ["read", "write"] as const)
  test(`at 390 a ${level} card's title does not overlap its ... button`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installKanbanApi(page, {
      level,
      cards: [wireCard("Book the expo booth crew", stageIds.todo, 1024)],
    });
    await page.goto(kanbanHref());
    const title = stage(page, "To do").getByText("Book the expo booth crew", {
      exact: true,
    });
    const actions = page.getByRole("button", {
      name: "Card actions for Book the expo booth crew",
    });
    const titleBox = await title.boundingBox();
    const actionsBox = await actions.boundingBox();
    const overlaps =
      titleBox!.x < actionsBox!.x + actionsBox!.width &&
      actionsBox!.x < titleBox!.x + titleBox!.width &&
      titleBox!.y < actionsBox!.y + actionsBox!.height &&
      actionsBox!.y < titleBox!.y + titleBox!.height;
    expect(overlaps).toBe(false);
  });

test("a label saving keeps its rows still and shows the saving reason once", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Label jump card", stageIds.todo, 1024, {
    in_gantt: false,
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(kanbanHref());
  const { release, started } = await holdWritesStarted(
    page,
    "PATCH",
    /\/cards\/[^/]+$/,
  );
  await page
    .getByRole("button", { name: "Card actions for Label jump card" })
    .click();
  await page.getByRole("menuitem", { name: "Labels", exact: true }).click();
  const submenu = page.locator('[data-slot="context-menu-sub-content"]');
  await openedSheet(submenu);
  const pricing = page.getByRole("menuitemcheckbox", { name: "Pricing" });
  const before = await pricing.boundingBox();
  await page.getByRole("menuitemcheckbox", { name: "Expo" }).click();
  await started;
  await expect(
    submenu.getByText("Wait for the card to finish saving."),
  ).toHaveCount(1);
  await expect(pricing).toHaveAccessibleDescription(
    "Wait for the card to finish saving.",
  );
  const after = await pricing.boundingBox();
  expect(Math.abs(after!.y - before!.y)).toBeLessThan(1);
  release();
  await expect
    .poll(() => api.writes.some((write) => write.method === "PATCH"))
    .toBe(true);
});

test("a Ctrl drag on a Kanban card moves nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const card = wireCard("Ctrl card", stageIds.todo, 1024, {
    in_gantt: false,
  });
  const api = await installKanbanApi(page, { level: "write", cards: [card] });
  await page.goto(kanbanHref());
  const from = await stage(page, "To do")
    .getByRole("button", { name: /^Ctrl card, objective/ })
    .boundingBox();
  const target = await stage(page, "Doing").boundingBox();
  await page.keyboard.down("Control");
  await drag(
    page,
    { x: from!.x + 40, y: from!.y + 20 },
    { x: target!.x + target!.width / 2, y: target!.y + 80 },
  );
  await page.keyboard.up("Control");
  await page.keyboard.press("Escape");
  await expect(
    stage(page, "To do").getByRole("button", { name: /^Ctrl card, objective/ }),
  ).toBeVisible();
  expect(api.writes).toEqual([]);
});

test("the Kanban board keeps text selection", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installKanbanApi(page, {
    level: "write",
    cards: [wireCard("Select card", stageIds.todo, 1024)],
  });
  await page.goto(kanbanHref());
  await expect(page.getByRole("region", { name: "Kanban board" })).toHaveCSS(
    "user-select",
    "text",
  );
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });

  test("at 1024 the card's ... button stays visible", async ({ page }) => {
    const card = wireCard("Touch card", stageIds.todo, 1024, {
      in_gantt: false,
    });
    await installKanbanApi(page, { level: "write", cards: [card] });
    await page.goto(kanbanHref());
    const actions = page.getByRole("button", {
      name: "Card actions for Touch card",
    });
    await expect(actions).toHaveCSS("opacity", "1");
    await expect(actions).toHaveCSS("pointer-events", "auto");
    const box = await actions.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  });
});
