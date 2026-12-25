import { personColorIndex } from "../../src/lib/person-color";
import { expect, settleReact, test, type Page } from "./helpers/test";
import { userId } from "./helpers/boards-api";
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
  const item = page.getByRole("menuitem", { name: "Sync to Calendar" });
  await expect(item).toHaveAttribute("aria-disabled", "true");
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
  await page.getByRole("menuitem", { name: "Sync to Gantt" }).click();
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
    cards: [wireCard("Renewal terms", stageIds.doing, 1024)],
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
    board(page).getByRole("button", { name: /Card actions/ }),
  ).toHaveCount(0);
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
  const syncCalendar = page.getByRole("menuitem", {
    name: "Sync to Calendar",
  });
  await expect(syncCalendar).toHaveAttribute("aria-disabled", "true");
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
