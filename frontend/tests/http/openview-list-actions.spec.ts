import {
  answeredHeaders,
  answeredReference,
  expect,
  test,
  type Locator,
  type Page,
} from "./helpers/test";
import { pageOf } from "../helpers/pagination";
import { emptyWireQuery } from "../helpers/query-definitions";
import { wireRecord, wireView } from "../helpers/wire";
import { openedSheet } from "./helpers/settled";
import { sendOpenViewEvent } from "./helpers/openview-event-source";
import {
  installListApi,
  listIds,
  recordId,
  statusLabel,
  type Viewer,
} from "./helpers/openview-list-api";
import { closeSubmenu } from "./helpers/layout";

// List actions of the OpenView table (candidates 1 and 5 of
// docs/specs/subtle-interactions.md): a Choice value's menu ("Show only",
// "Change <Field> to"), row selection with the selection bar, and the page
// status with Undo. The rules (when "Show only" is offered, which rows a
// change sends, the words) are owned by
// tests/isolated/openview/record-batch-change.spec.ts; these journeys prove
// the page, the requests, and one example of each refusal.

const contacts = `/openview?section=views&module=${listIds.module}&view=${listIds.view}`;

const table = (page: Page) => page.getByRole("table");
const row = (page: Page, name: string) =>
  table(page).getByRole("row").filter({ hasText: name });
/** The page meta line under the title (G7). */
const metaLine = (page: Page) =>
  page
    .getByRole("navigation", { name: / page$/ })
    .locator("xpath=following-sibling::p[1]");
const pageStatus = (page: Page) => metaLine(page).getByRole("status").first();
const undo = (page: Page) =>
  metaLine(page).getByRole("button", { name: "Undo", exact: true });
const statusValue = (scope: Page | Locator, value: string) =>
  scope.getByRole("button", { name: `Status: ${value}, options` });
const selectionBar = (page: Page) =>
  page.getByRole("toolbar", { name: "Selected records" });
const box = (page: Page, name: string) =>
  page.getByRole("checkbox", { name: `Select ${name}`, exact: true });

async function openContacts(page: Page) {
  await page.goto(contacts);
  await expect(row(page, "Ana Cruz")).toBeVisible();
}

const formerOnly = {
  field_id: listIds.status,
  expected_type: "select",
  operator: "eq",
  value: "former",
} as const;

for (const viewer of ["writer", "reader", "guest"] as const) {
  test(`SI-C1.1 and SI-C1.12: a ${viewer} shows only Former from a Status value, with no unsaved mark`, async ({
    page,
  }) => {
    const api = await installListApi(page, { viewer });
    await openContacts(page);

    await statusValue(row(page, "Ben Ortiz"), "Former").click();
    const menu = page.getByRole("menu");
    // SI-C1.12: readers and guests get only "Show only".
    await expect(menu.getByRole("menuitemradio")).toHaveCount(
      viewer === "writer" ? 3 : 0,
    );
    await menu.getByRole("menuitem", { name: "Show only Former" }).click();

    await expect(table(page).getByRole("row")).toHaveCount(3);
    await expect(row(page, "Ben Ortiz")).toBeVisible();
    await expect(row(page, "Eli Park")).toBeVisible();
    expect(api.state.queries.at(-1)?.filters).toEqual([formerOnly]);
    await expect(page).toHaveURL(/[?&]changes=/);
    // The first choice field shows the chosen value in its active filter chip (SI-1.2, N6).
    await expect(
      page
        .getByRole("region", { name: "Search Contacts controls" })
        .getByRole("button", { name: "Status: Former" }),
    ).toBeVisible();
    await expect(
      page.getByText("Unsaved changes", { exact: true }),
    ).toHaveCount(0);
    expect(api.state.viewWrites).toEqual([]);
    expect(api.state.batches).toEqual([]);
  });
}

test("SI-C1.2: a click on another cell opens the record; the Status value opens its menu instead", async ({
  page,
}) => {
  await installListApi(page);
  await openContacts(page);

  await statusValue(row(page, "Chen Wu"), "Prospect").click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(statusValue(row(page, "Chen Wu"), "Prospect")).toBeFocused();
  await expect(page).not.toHaveURL(/[?&]record=/);

  // A real click on the Paid cell, outside every control of the row; the
  // row's open button covers the cell, as on the page.
  const cell = await row(page, "Chen Wu")
    .getByRole("cell")
    .nth(3)
    .boundingBox();
  if (!cell) throw new Error("The Paid cell has no box");
  await page.mouse.click(cell.x + cell.width / 2, cell.y + cell.height / 2);
  await expect(page).toHaveURL(new RegExp(`[?&]record=${recordId(2)}`));
  await expect(
    page.getByRole("dialog", { name: "Record details" }),
  ).toBeVisible();
});

test("SI-C1.3: a department manager's Show only marks Unsaved changes and offers Save view", async ({
  page,
}) => {
  await installListApi(page, { viewer: "manager" });
  await openContacts(page);
  await statusValue(row(page, "Ben Ortiz"), "Former").click();
  await page.getByRole("menuitem", { name: "Show only Former" }).click();
  await expect(table(page).getByRole("row")).toHaveCount(3);
  await expect(
    page.getByText("Unsaved changes", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save view", exact: true }),
  ).toBeVisible();
});

test("SI-C1.4: browser Back after Show only lists every record again", async ({
  page,
}) => {
  const api = await installListApi(page);
  await openContacts(page);
  await statusValue(row(page, "Ben Ortiz"), "Former").click();
  await page.getByRole("menuitem", { name: "Show only Former" }).click();
  await expect(table(page).getByRole("row")).toHaveCount(3);
  await expect(page).toHaveURL(/[?&]changes=/);
  await page.goBack();

  await expect(table(page).getByRole("row")).toHaveCount(13);
  await expect(page).not.toHaveURL(/[?&]changes=/);
  await expect(page).toHaveURL(new RegExp(`module=${listIds.module}`));
  expect(api.state.queries.at(-1)?.filters).toEqual([]);
});

test("SI-C1.6: on a phone the status chip opens its menu by tap and by keyboard, and the row still opens the record", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installListApi(page);
  await page.goto(contacts);
  const rows = page.getByRole("list", { name: "Records" });
  const chip = statusValue(
    rows.getByRole("listitem").filter({ hasText: "Ben Ortiz" }),
    "Former",
  );
  await chip.click();
  await expect(
    page.getByRole("menuitem", { name: "Show only Former" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(chip).toBeFocused();
  expect((await chip.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

  const other = statusValue(
    rows.getByRole("listitem").filter({ hasText: "Ana Cruz" }),
    "Active",
  );
  await other.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Show only Active" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await rows.getByRole("button", { name: "Chen Wu" }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]record=${recordId(2)}`));
});

test("SI-C1.7 and SI-C1.8: a writer changes Status from the list with one item, and Undo sends the previous value with the returned revision", async ({
  page,
}) => {
  const api = await installListApi(page, {
    filters: [{ ...formerOnly, value: "active" }],
  });
  await openContacts(page);

  await statusValue(row(page, "Ana Cruz"), "Active").click();
  await page
    .getByRole("group", { name: "Change Status to" })
    .getByRole("menuitemradio", { name: "Former" })
    .click();

  await expect(pageStatus(page)).toHaveText("Status changed to Former.");
  expect(api.state.batches).toEqual([
    {
      module_id: listIds.module,
      items: [
        {
          record_id: recordId(0),
          revision: "2026-11-13T08:00:00Z",
          field_id: listIds.status,
          value: "former",
        },
      ],
    },
  ]);
  expect(api.stored(0)?.[listIds.status]).toBe("former");
  // The record no longer matches "Status is Active": the next read drops
  // it, and Undo stays offered (DR-SI-1.7).
  await expect(row(page, "Ana Cruz")).toHaveCount(0);
  await expect(undo(page)).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]record=/);

  await undo(page).click();

  await expect(pageStatus(page)).toHaveText("Status changed back to Active.");
  expect(api.state.batches[1]?.items).toEqual([
    {
      record_id: recordId(0),
      revision: "2026-11-13T10:01:00Z",
      field_id: listIds.status,
      value: "active",
    },
  ]);
  expect(api.stored(0)?.[listIds.status]).toBe("active");
  await expect(undo(page)).toHaveCount(0);
  await expect(statusValue(row(page, "Ana Cruz"), "Active")).toBeVisible();
});

test("SI-C1.9: a change after someone else's is refused, shows their value and the reason, and overwrites nothing", async ({
  page,
}) => {
  const api = await installListApi(page);
  await openContacts(page);
  api.changeElsewhere(0, { [listIds.status]: "former" });

  await statusValue(row(page, "Ana Cruz"), "Active").click();
  await page.getByRole("menuitemradio", { name: "Prospect" }).click();

  await expect(pageStatus(page)).toHaveText(
    "Status not changed. Someone changed this record; it shows their value now.",
  );
  await expect(statusValue(row(page, "Ana Cruz"), "Former")).toBeVisible();
  await expect(undo(page)).toHaveCount(0);
  expect(api.stored(0)?.[listIds.status]).toBe("former");
});

test("SI-C1.10: Undo after someone changed the record again is refused and keeps their value", async ({
  page,
}) => {
  const api = await installListApi(page);
  await openContacts(page);
  await statusValue(row(page, "Ana Cruz"), "Active").click();
  await page.getByRole("menuitemradio", { name: "Former" }).click();
  await expect(pageStatus(page)).toHaveText("Status changed to Former.");
  api.changeElsewhere(0, { [listIds.status]: "prospect" });

  await undo(page).click();

  await expect(pageStatus(page)).toHaveText(
    "Not undone. Someone changed this record after you.",
  );
  await expect(undo(page)).toHaveCount(0);
  expect(api.stored(0)?.[listIds.status]).toBe("prospect");
});

for (const refusal of [
  {
    case: "forbidden",
    forced: { status: "forbidden" } as const,
    words: "Status not changed. You cannot change this record.",
  },
  {
    case: "invalid on another field",
    forced: {
      status: "invalid",
      field_id: listIds.owner,
      message: "Choose a person who can read this module",
    } as const,
    words:
      "Status not changed. Owner: Choose a person who can read this module.",
  },
  {
    case: "an unconfirmed outcome",
    failure: { status: 503, detail: "Batch outcome could not be confirmed" },
    words: "The result could not be confirmed.",
  },
  {
    case: "a failed request",
    failure: { status: 500, detail: "Internal error" },
    words: "Status not changed. Try again.",
    reference: true,
  },
]) {
  test(`SI-C1.11: ${refusal.case} shows the stored value and the reason, with no Undo`, async ({
    page,
  }) => {
    const api = await installListApi(page);
    await openContacts(page);
    if ("forced" in refusal && refusal.forced)
      api.state.forced.set(recordId(0), refusal.forced);
    if ("failure" in refusal && refusal.failure)
      api.state.failNext = refusal.failure;

    await statusValue(row(page, "Ana Cruz"), "Active").click();
    await page.getByRole("menuitemradio", { name: "Former" }).click();

    await expect(pageStatus(page)).toHaveText(refusal.words);
    await expect(statusValue(row(page, "Ana Cruz"), "Active")).toBeVisible();
    await expect(undo(page)).toHaveCount(0);
    expect(api.state.batches).toHaveLength(1);
    expect(api.stored(0)?.[listIds.status]).toBe("active");
    if ("reference" in refusal)
      await expect(metaLine(page)).toContainText(answeredReference);
  });
}

async function selectFirstTen(page: Page) {
  await box(page, "Ana Cruz").click();
  await box(page, "Jo Reyes").click({ modifiers: ["Shift"] });
  await expect(selectionBar(page)).toContainText("10 selected");
}

test("SI-C5.1: a writer selects ten rows by Shift-click and by keyboard; the bar offers Status and Paid only", async ({
  page,
}) => {
  await installListApi(page);
  await openContacts(page);
  // The results panel, not the table, which scrolls inside it.
  const results = page.getByLabel("Record results");
  const restingTop = (await results.boundingBox())?.y;

  await selectFirstTen(page);
  // DR-SI-5.4: the bar takes the toolbar row's place in the same height.
  expect((await results.boundingBox())?.y).toBe(restingTop);
  await expect(box(page, "Kai Lund")).not.toBeChecked();
  await expect(
    page.getByRole("searchbox", { name: "Search Contacts" }),
  ).toHaveCount(0);
  await selectionBar(page).getByRole("button", { name: "Change" }).click();
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Status",
    "Paid",
  ]);
  await page.keyboard.press("Escape");
  await selectionBar(page)
    .getByRole("button", { name: "Clear selection" })
    .click();
  await expect(selectionBar(page)).toHaveCount(0);
  // The toolbar row returns in the bar's place, and so does focus.
  await expect(
    page.getByRole("searchbox", { name: "Search Contacts" }),
  ).toBeFocused();

  // The keyboard path: the header box selects the page, Space each row.
  await page
    .getByRole("checkbox", { name: "Select all loaded records" })
    .focus();
  await page.keyboard.press("Space");
  await expect(selectionBar(page)).toContainText("12 selected");
  await box(page, "Kai Lund").focus();
  await page.keyboard.press("Space");
  await box(page, "Lea Novak").focus();
  await page.keyboard.press("Space");
  await expect(selectionBar(page)).toContainText("10 selected");
  await expect(page).not.toHaveURL(/[?&]record=/);
});

test("SI-C5.2 and SI-C5.3: Change Status on ten rows sends only the eight that change, and Undo puts each one back", async ({
  page,
}) => {
  const api = await installListApi(page);
  await openContacts(page);
  await selectFirstTen(page);

  await selectionBar(page).getByRole("button", { name: "Change" }).click();
  await page.getByRole("menuitem", { name: "Status" }).click();
  const panel = page.getByRole("dialog", { name: "Change Status" });
  await expect(
    panel.getByRole("button", { name: "Change records" }),
  ).toBeDisabled();
  await panel.getByRole("radio", { name: "Former" }).click();
  const final = panel.getByRole("button", { name: "Change 8 records" });
  await expect(final).toBeEnabled();
  expect(api.state.batches).toEqual([]);

  await final.click();

  await expect(pageStatus(page)).toHaveText("Status changed on 8 records.");
  await expect(selectionBar(page)).toHaveCount(0);
  const changed = [0, 2, 3, 5, 6, 7, 8, 9];
  expect(api.state.batches[0]?.items.map((item) => item.record_id)).toEqual(
    changed.map(recordId),
  );
  for (const index of [...changed, 1, 4])
    expect(api.stored(index)?.[listIds.status]).toBe("former");

  await undo(page).click();

  await expect(pageStatus(page)).toHaveText(
    "Status changed back on 8 records.",
  );
  expect(api.state.batches[1]?.items).toEqual(
    [
      [0, "active"],
      [2, "prospect"],
      [3, "active"],
      [5, "active"],
      [6, "prospect"],
      [7, "active"],
      [8, "prospect"],
      [9, "active"],
    ].map(([index, value], position) => ({
      record_id: recordId(index as number),
      revision: `2026-11-13T10:0${position + 1}:00Z`,
      field_id: listIds.status,
      value,
    })),
  );
  expect(api.stored(2)?.[listIds.status]).toBe("prospect");
  // The two that already held Former stay.
  expect(api.stored(1)?.[listIds.status]).toBe("former");
  expect(api.stored(4)?.[listIds.status]).toBe("former");
});

async function changePaidOnFirstFive(page: Page) {
  await box(page, "Ana Cruz").click();
  await box(page, "Eli Park").click({ modifiers: ["Shift"] });
  await selectionBar(page).getByRole("button", { name: "Change" }).click();
  await page.getByRole("menuitem", { name: "Paid" }).click();
  const panel = page.getByRole("dialog", { name: "Change Paid" });
  await panel.getByRole("radio", { name: "On" }).click();
  await panel.getByRole("button", { name: "Change 5 records" }).click();
}

test("SI-C5.4 and SI-C5.6: a bulk change lists each record that did not change with its reason, and Undo covers only the changed ones", async ({
  page,
}) => {
  const api = await installListApi(page);
  await openContacts(page);
  api.changeElsewhere(1, { [listIds.status]: "prospect" });
  api.state.forced.set(recordId(2), { status: "forbidden" });
  api.state.forced.set(recordId(3), {
    status: "invalid",
    field_id: listIds.owner,
    message: "Choose a person who can read this module",
  });

  await changePaidOnFirstFive(page);

  await expect(pageStatus(page)).toHaveText(
    "Paid changed on 2 records. 3 not changed.",
  );
  await metaLine(page).getByRole("button", { name: "3 not changed" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Records not changed" })
      .getByRole("listitem"),
  ).toHaveText([
    /^Ben Ortiz\s*Someone changed it$/,
    /^Chen Wu\s*You cannot change it$/,
    /^Dana Lim\s*Not valid: Owner: Choose a person who can read this module\.$/,
  ]);
  await page.keyboard.press("Escape");
  // B's value stays.
  expect(api.stored(1)).toMatchObject({
    [listIds.status]: "prospect",
    [listIds.paid]: false,
  });

  await undo(page).click();

  await expect(pageStatus(page)).toHaveText("Paid changed back on 2 records.");
  expect(api.state.batches[1]?.items.map((item) => item.record_id)).toEqual([
    recordId(0),
    recordId(4),
  ]);
  expect(api.state.batches[1]?.items.map((item) => item.value)).toEqual([
    false,
    false,
  ]);
});

test("SI-C5.5: Undo after someone changed one record puts back the others and names that one", async ({
  page,
}) => {
  const api = await installListApi(page);
  await openContacts(page);
  await changePaidOnFirstFive(page);
  await expect(pageStatus(page)).toHaveText("Paid changed on 5 records.");
  api.changeElsewhere(2, { [listIds.status]: "former" });

  await undo(page).click();

  await expect(pageStatus(page)).toHaveText(
    "4 changed back. 1 not changed back.",
  );
  await metaLine(page)
    .getByRole("button", { name: "1 not changed back" })
    .click();
  await expect(
    page
      .getByRole("dialog", { name: "Records not changed" })
      .getByRole("listitem"),
  ).toHaveText([/^Chen Wu\s*Someone changed it$/]);
  expect(api.state.batches[1]?.items).toHaveLength(5);
  expect(api.stored(2)).toMatchObject({
    [listIds.status]: "former",
    [listIds.paid]: true,
  });
  for (const index of [0, 1, 3, 4])
    expect(api.stored(index)?.[listIds.paid]).toBe(false);
});

test("SI-C5.7: the selection keeps loaded rows across more and clears after a filter change", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page, { count: 60 });
  await openContacts(page);
  await box(page, "Ana Cruz").click();
  await box(page, "Ben Ortiz").click();
  await expect(selectionBar(page)).toContainText("2 selected");

  const loadMore = page.getByRole("button", { name: "Load more", exact: true });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect(
    table(page).getByRole("row").filter({ hasText: "Contact 51" }),
  ).toHaveCount(1);
  await expect(selectionBar(page)).toContainText("2 selected");

  const value = row(page, "Chen Wu").getByRole("button", {
    name: /^Status: /,
  });
  await value.click();
  await page.getByRole("menuitem", { name: /^Show only / }).click();

  await expect(selectionBar(page)).toHaveCount(0);
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
});

test("N19-AC13: Select all loaded records picks all loaded rows and the batch stops at 100", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page, { count: 120 });
  await openContacts(page);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    table(page).getByRole("row").filter({ hasText: "Contact 51" }),
  ).toHaveCount(1);
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    table(page).getByRole("row").filter({ hasText: "Contact 101" }),
  ).toHaveCount(1);
  expect(await table(page).getByRole("row").count()).toBeLessThan(40);

  await page
    .getByRole("checkbox", { name: "Select all loaded records" })
    .click();
  await expect(selectionBar(page)).toContainText("120 selected");
  await selectionBar(page).getByRole("button", { name: "Change" }).click();
  await page.getByRole("menuitem", { name: "Status" }).click();
  const final = page.getByRole("button", {
    name: "Change records",
    exact: true,
  });
  await expect(final).toHaveAttribute("aria-disabled", "true");
  await expect(final).toHaveAccessibleDescription(
    "Select at most 100 records.",
  );
});

for (const reader of [
  { case: "a reader", viewer: "reader" as Viewer },
  { case: "a guest", viewer: "guest" as Viewer },
  {
    case: "a writer with the Deleted filter",
    viewer: "writer" as Viewer,
    deleted: "include" as const,
  },
]) {
  test(`SI-C5.8: ${reader.case} gets no selection checkboxes`, async ({
    page,
  }) => {
    await installListApi(page, {
      viewer: reader.viewer,
      deleted: reader.deleted,
    });
    await openContacts(page);
    await expect(table(page).getByRole("row")).toHaveCount(13);
    await expect(table(page).getByRole("checkbox")).toHaveCount(0);
  });
}

/** The width and height of a box's hit area, its `::after` included. */
async function hitArea(target: Locator) {
  return target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const after = getComputedStyle(element, "::after");
    const outside = (value: string) => Math.max(0, -parseFloat(value) || 0);
    return {
      width: rect.width + outside(after.left) + outside(after.right),
      height: rect.height + outside(after.top) + outside(after.bottom),
    };
  });
}

test("SI-C5.9: on a phone a writer selects two rows with 44 px boxes and changes a Checkbox field", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await installListApi(page);
  await page.goto(contacts);
  const list = page.getByRole("list", { name: "Records" });
  const first = box(page, "Ana Cruz");
  await expect(first).toBeVisible();
  const restingTop = (await list.boundingBox())?.y;
  await first.click();
  await box(page, "Ben Ortiz").click();
  const area = await hitArea(first);
  expect(area.width).toBeGreaterThanOrEqual(44);
  expect(area.height).toBeGreaterThanOrEqual(44);
  await expect(selectionBar(page)).toContainText("2 selected");
  // DR-SI-5.4: the rows do not move when the bar replaces the search row.
  expect((await list.boundingBox())?.y).toBe(restingTop);
  const change = selectionBar(page).getByRole("button", { name: "Change" });
  expect((await change.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

  await change.click();
  await page.getByRole("menuitem", { name: "Paid" }).click();
  const sheet = page.getByRole("dialog", { name: "Change Paid" });
  await sheet.getByRole("radio", { name: "On" }).click();
  await sheet.getByRole("button", { name: "Change 2 records" }).click();

  await expect(pageStatus(page)).toHaveText("Paid changed on 2 records.");
  expect(api.state.batches[0]?.items.map((item) => item.value)).toEqual([
    true,
    true,
  ]);
  expect(api.stored(0)?.[listIds.paid]).toBe(true);
  expect(api.stored(1)?.[listIds.paid]).toBe(true);
  await expect(page).not.toHaveURL(/[?&]record=/);
});

test("FX-SR-1: on a phone the bar takes the search row only; Layout and the Status filter stay usable, and changing Status clears the selection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installListApi(page);
  await page.goto(contacts);
  const list = page.getByRole("list", { name: "Records" });
  const statusChip = page.getByRole("button", { name: "Status: any" });
  await expect(statusChip).toBeVisible();
  const restingTop = (await list.boundingBox())?.y;

  await box(page, "Ana Cruz").click();

  const bar = selectionBar(page);
  await expect(bar).toContainText("1 selected");
  const layout = page.getByRole("button", { name: /^Layout: / });
  await expect(layout).toBeVisible();
  await expect(statusChip).toBeVisible();
  await expect(
    page.getByRole("searchbox", { name: "Search Contacts" }),
  ).toHaveCount(0);
  const [barBox, layoutBox, statusBox, listBox] = await Promise.all(
    [bar, layout, statusChip, list].map((target) => target.boundingBox()),
  );
  if (!barBox || !layoutBox || !statusBox || !listBox)
    throw new Error("A toolbar part has no box");
  // The bar covers the search row only: Status and Layout sit below it.
  expect(statusBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
  expect(layoutBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
  // No empty band: the list follows the last toolbar row.
  expect(listBox.y - (layoutBox.y + layoutBox.height)).toBeLessThan(44);
  // The rows do not move.
  expect(listBox.y).toBe(restingTop);

  await statusChip.click();
  await page
    .getByRole("dialog", { name: "Status filter" })
    .getByRole("checkbox", { name: "Former" })
    .check();
  await page.keyboard.press("Escape");

  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
});

for (const width of [640, 700, 768, 1024]) {
  test(`at ${width}px the module title keeps clear of the view controls`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await installListApi(page);
    await page.goto(contacts);
    const title = page.getByRole("heading", { level: 1, name: "Contacts" });
    const view = page.getByRole("combobox", { name: "Saved view" });
    await expect(view).toBeVisible();
    const [text, label, control] = await Promise.all([
      title.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().right;
      }),
      page
        .locator('label[for="openview-saved-view"]')
        .evaluate((element) => element.getBoundingClientRect().left),
      view.boundingBox(),
    ]);
    if (!control) throw new Error("The view control has no box");
    expect(text).toBeLessThanOrEqual(width >= 768 ? label : control.x);
    // The actions stay on one line.
    const add = await page
      .getByRole("button", { name: "New record" })
      .boundingBox();
    expect(add?.y).toBeCloseTo(control.y, 0);
    if (width < 768) {
      await expect(
        page.getByRole("button", { name: "Export", exact: true }),
      ).toBeHidden();
      await page.getByRole("button", { name: "More view actions" }).click();
      await expect(
        page.getByRole("menuitem", { name: "Export…" }),
      ).toBeVisible();
    }
  });
}

test("at 700px the selection bar covers only the search row; Status and Filter stay uncovered and usable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 700, height: 900 });
  await installListApi(page);
  await page.goto(contacts);
  const statusChip = page.getByRole("button", { name: "Status: any" });
  const filterButton = page.getByRole("button", {
    name: "Filter",
    exact: true,
  });
  const sortSelect = page.getByRole("combobox", { name: "Sort" });
  const layoutButton = page.getByRole("button", { name: /^Layout: / });
  await expect(statusChip).toBeVisible();
  await expect(filterButton).toBeVisible();
  await expect(sortSelect).toBeVisible();
  await expect(layoutButton).toBeVisible();

  await box(page, "Ana Cruz").click();

  const bar = selectionBar(page);
  await expect(bar).toContainText("1 selected");
  await expect(
    page.getByRole("searchbox", { name: "Search Contacts" }),
  ).toHaveCount(0);
  const [barBox, statusBox, filterBox, sortBox, layoutBox] = await Promise.all([
    bar.boundingBox(),
    statusChip.boundingBox(),
    filterButton.boundingBox(),
    sortSelect.boundingBox(),
    layoutButton.boundingBox(),
  ]);
  if (!barBox || !statusBox || !filterBox || !sortBox || !layoutBox)
    throw new Error("A toolbar part has no box");
  expect(statusBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
  expect(filterBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
  expect(sortBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
  expect(layoutBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);

  for (const target of [statusChip, filterButton, sortSelect, layoutButton]) {
    const hitSelf = await target.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const topElement = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return topElement !== null && element.contains(topElement);
    });
    expect(hitSelf).toBe(true);
  }

  await statusChip.click();
  await page
    .getByRole("dialog", { name: "Status filter" })
    .getByRole("checkbox", { name: "Former" })
    .check();
  await page.keyboard.press("Escape");

  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`FX-SR-2: at ${viewport.width} px the longest list status stays on the meta line with its link and Undo, and the toolbar does not move`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const api = await installListApi(page);
    await page.goto(contacts);
    const toolbar = page.getByRole("region", {
      name: "Search Contacts controls",
    });
    await expect(toolbar).toBeVisible();
    // Measured from the title, so a page scroll on a phone does not count.
    const title = page.getByRole("heading", { level: 1 });
    const below = async () => {
      const [titleBox, toolbarBox] = await Promise.all([
        title.boundingBox(),
        toolbar.boundingBox(),
      ]);
      return (toolbarBox?.y ?? 0) - (titleBox?.y ?? 0);
    };
    const restingTop = await below();
    api.changeElsewhere(1, { [listIds.status]: "prospect" });
    api.state.forced.set(recordId(2), { status: "forbidden" });
    api.state.forced.set(recordId(3), {
      status: "invalid",
      field_id: listIds.owner,
      message: "Choose a person who can read this module",
    });
    for (const name of [
      "Ana Cruz",
      "Ben Ortiz",
      "Chen Wu",
      "Dana Lim",
      "Eli Park",
    ])
      await box(page, name).click();
    await selectionBar(page).getByRole("button", { name: "Change" }).click();
    await page.getByRole("menuitem", { name: "Paid" }).click();
    const panel = page.getByRole("dialog", { name: "Change Paid" });
    await panel.getByRole("radio", { name: "On" }).click();
    await panel.getByRole("button", { name: "Change 5 records" }).click();

    await expect(pageStatus(page)).toHaveText(
      "Paid changed on 2 records. 3 not changed.",
    );
    await expect(toolbar).toBeVisible();
    expect(await below()).toBe(restingTop);
    const link = metaLine(page).getByRole("button", { name: "3 not changed" });
    await expect(link).toBeVisible();
    await expect(undo(page)).toBeVisible();
    const [statusBox, linkBox, undoBox] = await Promise.all(
      [pageStatus(page), link, undo(page)].map((target) =>
        target.boundingBox(),
      ),
    );
    if (!statusBox || !linkBox || !undoBox)
      throw new Error("The status line has no box");
    // One line: the buttons sit on the words' line, inside the window.
    expect(Math.abs(linkBox.y - statusBox.y)).toBeLessThan(8);
    expect(Math.abs(undoBox.y - statusBox.y)).toBeLessThan(8);
    expect(undoBox.x + undoBox.width).toBeLessThanOrEqual(viewport.width);
  });
}

test("FX-SR-2b: at 1024 px with the actions beside the title, the longest list status keeps its link and Undo reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  const api = await installListApi(page);
  await openContacts(page);
  api.changeElsewhere(1, { [listIds.status]: "prospect" });
  api.state.forced.set(recordId(2), { status: "forbidden" });
  api.state.forced.set(recordId(3), {
    status: "invalid",
    field_id: listIds.owner,
    message: "Choose a person who can read this module",
  });
  await box(page, "Ana Cruz").click();
  await box(page, "Eli Park").click({ modifiers: ["Shift"] });
  await selectionBar(page).getByRole("button", { name: "Change" }).click();
  await page.getByRole("menuitem", { name: "Paid" }).click();
  const panel = page.getByRole("dialog", { name: "Change Paid" });
  await panel.getByRole("radio", { name: "On" }).click();
  await panel.getByRole("button", { name: "Change 5 records" }).click();
  await expect(pageStatus(page)).toHaveText(
    "Paid changed on 2 records. 3 not changed.",
  );

  // A real click: nothing covers the link or Undo.
  await metaLine(page).getByRole("button", { name: "3 not changed" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Records not changed" })
      .getByRole("listitem"),
  ).toHaveCount(3);
  await page.keyboard.press("Escape");
  await undo(page).click();

  await expect(pageStatus(page)).toHaveText("Paid changed back on 2 records.");
  expect(api.state.batches).toHaveLength(2);
});

test("FX-SR-2b: at 1024 px the item 6 status of a hidden new record keeps Open record reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  const api = await installListApi(page, {
    filters: [
      {
        field_id: listIds.status,
        expected_type: "select",
        operator: "eq",
        value: "former",
      },
    ],
  });
  const createdId = "00000000-0000-4000-8000-000000002990";
  await page.route(
    `**/api/modules/${listIds.module}/assignable-users**`,
    (route) => route.fulfill({ json: pageOf([], { limit: 100 }) }),
  );
  await page.route("**/api/records", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as {
      data: Record<string, unknown>;
    };
    api.state.records.set(createdId, {
      data: body.data,
      updated_at: "2026-11-13T09:00:00Z",
      is_deleted: false,
    });
    return route.fulfill({
      status: 201,
      json: wireRecord({
        id: createdId,
        module_id: listIds.module,
        data: body.data,
        display_values: {
          [listIds.status]: statusLabel(body.data[listIds.status]) ?? "",
        },
        created_at: "2026-11-13T09:00:00Z",
        updated_at: "2026-11-13T09:00:00Z",
      }),
    });
  });
  // The item 6 match read: an id search under the applied "Status is
  // Former", which the new Active record does not meet.
  await page.route("**/api/records/query", async (route) => {
    const { definition } = route.request().postDataJSON() as {
      definition: { search: string | null; deleted: string };
    };
    if (definition.search !== createdId || definition.deleted === "include")
      return route.fallback();
    return route.fulfill({ json: pageOf([], { limit: 1 }) });
  });
  await page.goto(contacts);
  await expect(row(page, "Ben Ortiz")).toBeVisible();
  await page.getByRole("button", { name: "New record" }).click();
  const dialog = page.getByRole("dialog", { name: "New record" });
  await dialog.getByRole("textbox", { name: /^Name/ }).fill("Nia Cole");
  await dialog
    .getByRole("combobox", { name: /^Status/ })
    .selectOption("active");
  await dialog
    .getByRole("button", { name: "Create and add another", exact: true })
    .click();
  await expect(dialog.getByText("Nia Cole created.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await expect(pageStatus(page)).toHaveText("Created, hidden by filters.");
  const open = metaLine(page).getByRole("button", {
    name: "Open record",
    exact: true,
  });
  await open.click();

  await expect(page).toHaveURL(new RegExp(`[?&]record=${createdId}`));
});

// A hovered or open row is one tint from edge to edge: its sticky cells lay
// the row's own translucent tint over the card the row sits on, so they match
// the cells that scroll (Human Owner, 2026-11-13).
test("a hovered or open row is one tint across its sticky and scrolling cells", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page, { pinned: true });
  await page.goto(contacts);
  const row = page.locator("main tbody tr").nth(2);
  await expect(row).toBeVisible();
  const tints = () =>
    row.evaluate((tr) => {
      const probe = document.createElement("span");
      probe.style.color = "var(--card)";
      document.body.append(probe);
      const card = getComputedStyle(probe).color;
      probe.remove();
      const sticky = [...tr.children].filter(
        (cell) => getComputedStyle(cell).position === "sticky",
      );
      return {
        row: getComputedStyle(tr).backgroundColor,
        card,
        sticky: sticky.map((cell) => ({
          color: getComputedStyle(cell).backgroundColor,
          image: getComputedStyle(cell).backgroundImage,
        })),
      };
    });
  // The cells ease in with the row; compare once the row has settled.
  const matches = async () => {
    const shown = await tints();
    return (
      shown.row !== "rgba(0, 0, 0, 0)" &&
      shown.sticky.length === 2 &&
      shown.sticky.every(
        (cell) =>
          cell.color === shown.card &&
          cell.image === `linear-gradient(${shown.row}, ${shown.row})`,
      )
    );
  };
  await row.hover();
  // The row's tint has settled at the mode's --tint-hover share; the sticky
  // cells show the same.
  const share = await page.evaluate(
    () =>
      parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue(
          "--tint-hover",
        ),
      ) / 100,
  );
  await expect
    .poll(async () => (await tints()).row)
    .toMatch(new RegExp(`/ ${share}\\)$`));
  expect(await matches()).toBe(true);
  // The open record's row takes the stronger tint the same way.
  const id = await row.getAttribute("data-record-id");
  await page.goto(`${contacts}&record=${id}`);
  await page.mouse.move(4, 4);
  const open = page.locator(`main tbody tr[data-record-id="${id}"]`);
  await expect(open).toHaveAttribute("data-state", "selected");
  await expect
    .poll(() =>
      open.evaluate((tr) => {
        const tint = getComputedStyle(tr).backgroundColor;
        return [...tr.children]
          .filter((cell) => getComputedStyle(cell).position === "sticky")
          .every(
            (cell) =>
              getComputedStyle(cell).backgroundImage ===
              `linear-gradient(${tint}, ${tint})`,
          );
      }),
    )
    .toBe(true);
});

const niaId = "00000000-0000-4000-8000-000000000a31";

async function installPeople(page: Page) {
  await page.route(
    `**/api/modules/${listIds.module}/assignable-users**`,
    (route) =>
      route.fulfill({
        json: pageOf(
          [
            {
              id: listIds.person,
              display_name: "Mara Harbone",
              username: "mara.harbone",
            },
            {
              id: niaId,
              display_name: "Nia Cole",
              username: "nia.cole",
            },
          ],
          { limit: 100 },
        ),
      }),
  );
}

const viewColumns: {
  field_id: string;
  expected_type: "text" | "select" | "boolean" | "user";
}[] = [
  { field_id: listIds.name, expected_type: "text" },
  { field_id: listIds.status, expected_type: "select" },
  { field_id: listIds.paid, expected_type: "boolean" },
  { field_id: listIds.owner, expected_type: "user" },
];

type ViewTestColumn = (typeof viewColumns)[number];

async function installSavedView(
  page: Page,
  options: {
    layout?: "table" | "grid";
    columns?: ViewTestColumn[];
  } = {},
) {
  const columns = options.columns ?? viewColumns;
  const view = wireView({
    id: listIds.view,
    module_id: listIds.module,
    name: "All contacts",
    is_default: true,
    definition: emptyWireQuery({ columns }),
    presentation: {
      version: 1,
      layout: options.layout ?? "table",
      column_field_ids: columns.map((column) => column.field_id),
      pinned_field_ids: [],
      density: "comfortable",
      wrap: false,
      card_size: "comfortable",
      primary_field_id: listIds.name,
      secondary_field_id: columns.some(
        (column) => column.field_id === listIds.status,
      )
        ? listIds.status
        : null,
      group_by_field_id: null,
    },
    created_at: "2026-11-01T08:00:00Z",
    updated_at: "2026-11-01T08:00:00Z",
  });
  await page.route("**/api/views**", (route) => {
    const request = route.request();
    if (request.method() !== "GET") return route.fallback();
    const path = new URL(request.url()).pathname;
    if (path === "/api/views")
      return route.fulfill({ json: pageOf([view], { limit: 100 }) });
    if (path === `/api/views/${listIds.view}`)
      return route.fulfill({ json: view });
    return route.fallback();
  });
}

async function installGridView(page: Page) {
  await installSavedView(page, { layout: "grid" });
}

function recordMenuLabels(name: string) {
  return [
    "Open",
    "Open in new tab",
    "Change status",
    "Assign to",
    `Filter by "${name}"`,
    `Copy "${name}"`,
    "Copy link",
    "Delete",
  ];
}

function readRecordMenuLabels(name: string) {
  return [
    "Open",
    "Open in new tab",
    `Filter by "${name}"`,
    `Copy "${name}"`,
    "Copy link",
  ];
}

function gridList(page: Page) {
  return page.getByRole("list", { name: "Grid records" });
}

function recordScope(page: Page, layout: "table" | "grid", name: string) {
  return layout === "grid"
    ? gridList(page).getByRole("listitem").filter({ hasText: name })
    : table(page).getByRole("row").filter({ hasText: name });
}

async function recordClipboard(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          document.documentElement.dataset.copiedText = text;
        },
      },
    });
  });
  return () =>
    page.evaluate(() => document.documentElement.dataset.copiedText ?? null);
}

test("right-click opens a record's menu and leaves links, fields and selected text to the browser", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page);
  await installPeople(page);
  await openContacts(page);
  await page.evaluate(() => {
    const events: Event[] = [];
    (window as Window & { menuEvents?: Event[] }).menuEvents = events;
    window.addEventListener("contextmenu", (event) => events.push(event), true);
  });
  const defaultPrevented = () =>
    page.evaluate(
      () =>
        (window as Window & { menuEvents?: Event[] }).menuEvents?.map(
          (event) => event.defaultPrevented,
        ) ?? [],
    );
  const ana = row(page, "Ana Cruz");
  const actions = ana.getByRole("button", { name: "Record 1 actions" });
  const nameCell = ana.getByRole("cell").filter({ hasText: "Ana Cruz" });

  // A plain cell opens the record's menu, and Escape returns focus to its
  // row's ... button.
  await nameCell.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Record 1 actions" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(actions).toBeFocused();

  // A link, an input and selected text inside the row keep the browser's
  // menu.
  await nameCell.evaluate((cell) => {
    const text = document.createElement("span");
    text.textContent = "Selected words";
    const link = document.createElement("a");
    link.href = "#record-link";
    link.textContent = "Record link";
    const input = document.createElement("input");
    input.setAttribute("aria-label", "Inline field");
    input.value = "Text";
    for (const node of [text, link, input]) {
      node.style.position = "relative";
      node.style.zIndex = "10";
    }
    cell.append(text, link, input);
  });
  const selected = page.getByText("Selected words", { exact: true });
  await selected.evaluate((span) => {
    const range = document.createRange();
    range.selectNodeContents(span);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
    "Selected words",
  );
  await selected.click({ button: "right" });
  await expect(menu).toHaveCount(0);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());

  await page.getByRole("link", { name: "Record link" }).click({
    button: "right",
  });
  await expect(menu).toHaveCount(0);
  await page.getByRole("textbox", { name: "Inline field" }).click({
    button: "right",
  });
  await expect(menu).toHaveCount(0);
  expect(await defaultPrevented()).toEqual([true, false, false, false]);
});

for (const layout of ["table", "grid"] as const) {
  test(`a writer opens the same record menu by ... button, right-click and keyboard on ${layout}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installListApi(page);
    if (layout === "grid") await installGridView(page);
    await installPeople(page);
    await page.goto(contacts);
    const ana = recordScope(page, layout, "Ana Cruz");
    await expect(ana).toBeVisible();
    const actions = ana.getByRole("button", {
      name: "Record 1 actions",
    });
    const labels = recordMenuLabels("Ana Cruz");

    // A computer shows the ... button on hover or focus.
    await expect(actions).toHaveCSS("opacity", "0");
    await ana.hover();
    await expect(actions).toHaveCSS("opacity", "1");

    await actions.click();
    const menu = page.getByRole("menu", { name: "Record 1 actions" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveText(labels);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(actions).toBeFocused();

    const name =
      layout === "grid"
        ? ana.getByRole("button", { name: "Open record: Ana Cruz" })
        : ana.getByRole("button", { name: "Ana Cruz", exact: true });
    await name.click({ button: "right" });
    const rightMenu = page.getByRole("menu", { name: "Record 1 actions" });
    await expect(rightMenu.getByRole("menuitem")).toHaveText(labels);
    await page.keyboard.press("Escape");
    await expect(rightMenu).toHaveCount(0);
    await expect(actions).toBeFocused();

    await name.focus();
    await page.keyboard.press("Shift+F10");
    const keyMenu = page.getByRole("menu", { name: "Record 1 actions" });
    await expect(keyMenu.getByRole("menuitem")).toHaveText(labels);
    await expect
      .poll(() =>
        keyMenu.evaluate((popup) => popup.contains(document.activeElement)),
      )
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect(keyMenu).toHaveCount(0);
    await expect(name).toBeFocused();

    await page.keyboard.press("ContextMenu");
    const menuKeyMenu = page.getByRole("menu", {
      name: "Record 1 actions",
    });
    await expect(menuKeyMenu.getByRole("menuitem")).toHaveText(labels);
    await page.keyboard.press("Escape");
    await expect(menuKeyMenu).toHaveCount(0);
    await expect(name).toBeFocused();
  });
}

test("Change status and Assign to from a record menu update with Undo in the meta line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installListApi(page);
  await installPeople(page);
  await openContacts(page);
  const ana = row(page, "Ana Cruz");
  const actions = ana.getByRole("button", { name: "Record 1 actions" });

  await ana.hover();
  await actions.click();
  await page.getByRole("menuitem", { name: "Change status" }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Active" }),
  ).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Former" }).click();
  await expect(pageStatus(page)).toHaveText("Status changed on 1 record.");
  expect(api.state.batches).toEqual([
    {
      module_id: listIds.module,
      items: [
        {
          record_id: recordId(0),
          revision: "2026-11-13T08:00:00Z",
          field_id: listIds.status,
          value: "former",
        },
      ],
    },
  ]);
  await expect(actions).toBeFocused();

  await undo(page).click();
  await expect(pageStatus(page)).toHaveText("Status changed back on 1 record.");
  expect(api.state.batches[1]?.items).toEqual([
    {
      record_id: recordId(0),
      revision: "2026-11-13T10:01:00Z",
      field_id: listIds.status,
      value: "active",
    },
  ]);
  await expect(undo(page)).toHaveCount(0);

  await ana.hover();
  await actions.click();
  await page.getByRole("menuitem", { name: "Assign to" }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Mara Harbone" }),
  ).toHaveAttribute("aria-checked", "true");
  const nia = page.getByRole("menuitemradio", { name: "Nia Cole" });
  await expect(nia).toBeVisible();
  await nia.click();
  await expect(pageStatus(page)).toHaveText("Owner changed on 1 record.");
  expect(api.state.batches[2]?.items).toEqual([
    {
      record_id: recordId(0),
      revision: "2026-11-13T10:02:00Z",
      field_id: listIds.owner,
      value: niaId,
    },
  ]);
  await undo(page).click();
  await expect(pageStatus(page)).toHaveText("Owner changed back on 1 record.");
  expect(api.state.batches[3]?.items).toEqual([
    {
      record_id: recordId(0),
      revision: "2026-11-13T10:03:00Z",
      field_id: listIds.owner,
      value: listIds.person,
    },
  ]);
});

for (const viewer of ["reader", "writer", "manager"] as const) {
  test(`a ${viewer} sees only the record menu actions they can use`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installListApi(page, { viewer });
    await installPeople(page);
    await openContacts(page);
    const ana = row(page, "Ana Cruz");
    await ana.hover();
    await ana.getByRole("button", { name: "Record 1 actions" }).click();
    const menu = page.getByRole("menu", { name: "Record 1 actions" });
    await expect(menu.getByRole("menuitem")).toHaveText(
      viewer === "reader"
        ? readRecordMenuLabels("Ana Cruz")
        : recordMenuLabels("Ana Cruz"),
    );
  });
}

test("Open from a record menu opens the record sheet and leaves focus to it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page);
  await installPeople(page);
  await openContacts(page);
  const ana = row(page, "Ana Cruz");
  const actions = ana.getByRole("button", { name: "Record 1 actions" });
  await ana.hover();
  await actions.click();
  await page
    .getByRole("menu", { name: "Record 1 actions" })
    .getByRole("menuitem", { name: "Open", exact: true })
    .click();
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Record details" }),
  );
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`[?&]record=${recordId(0)}`));
  expect(
    await page.evaluate(
      () => document.activeElement?.getAttribute("aria-label") ?? null,
    ),
  ).not.toBe("Record 1 actions");
});

test("a record menu filters by the clicked value, copies the value shown, copies its link and opens a new tab", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installListApi(page, { viewer: "reader" });
  await installPeople(page);
  await openContacts(page);
  const copied = await recordClipboard(page);
  const notices = page.getByRole("region", {
    name: "Status messages",
    exact: true,
  });
  const ana = row(page, "Ana Cruz");

  const ownerButton = ana.getByRole("button", {
    name: "Person card: Mara Harbone",
  });
  await ownerButton.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Record 1 actions" });
  await menu.getByRole("menuitem", { name: 'Copy "Mara Harbone"' }).click();
  await expect.poll(copied).toBe("Mara Harbone");
  await expect(
    notices.getByText("Value copied", { exact: true }),
  ).toBeVisible();

  await ana.getByRole("button", { name: "Record 1 actions" }).click();
  await page.getByRole("menuitem", { name: "Copy link" }).click();
  await expect
    .poll(async () => {
      const text = await copied();
      return text ? new URL(text).searchParams.get("record") : null;
    })
    .toBe(recordId(0));
  await expect(notices.getByText("Link copied", { exact: true })).toBeVisible();
  const link = await copied();
  if (!link) throw new Error("No link was copied");

  await page.evaluate(() => {
    (window as Window & { openedUrls?: string[] }).openedUrls = [];
    window.open = ((url?: string | URL) => {
      (window as Window & { openedUrls?: string[] }).openedUrls?.push(
        String(url),
      );
      return null;
    }) as typeof window.open;
  });
  await ana.getByRole("button", { name: "Record 1 actions" }).click();
  await page.getByRole("menuitem", { name: "Open in new tab" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as Window & { openedUrls?: string[] }).openedUrls?.[0] ??
          null,
      ),
    )
    .toBe(link);

  await row(page, "Ana Cruz")
    .getByRole("button", { name: "Status: Active, options" })
    .click({ button: "right" });
  await page
    .getByRole("menu", { name: "Record 1 actions" })
    .getByRole("menuitem", { name: 'Filter by "Active"' })
    .click();
  await expect(
    page
      .getByRole("region", { name: "Search Contacts controls" })
      .getByRole("button", { name: "Status: Active" }),
  ).toBeVisible();
  await expect
    .poll(() => api.state.queries.at(-1)?.filters)
    .toEqual([
      {
        field_id: listIds.status,
        expected_type: "select",
        operator: "eq",
        value: "active",
      },
    ]);
  await expect(page).toHaveURL(/[?&]changes=/);
  expect(api.state.viewWrites).toEqual([]);
});

test("right-clicking a selected row shows only batch actions for the selection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installListApi(page);
  await installPeople(page);
  await openContacts(page);
  await box(page, "Ana Cruz").click();
  await box(page, "Ben Ortiz").click();
  await box(page, "Chen Wu").click();
  await expect(selectionBar(page)).toContainText("3 selected");

  await row(page, "Chen Wu")
    .getByRole("button", { name: "Chen Wu", exact: true })
    .click({ button: "right" });
  const menu = page.getByRole("menu", { name: "3 selected records" });
  await expect(menu).toBeVisible();
  await expect(
    menu.getByText("3 selected records", { exact: true }),
  ).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Change status",
    "Assign to",
  ]);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // An unselected row opens the full menu for itself, not the selection.
  await row(page, "Dana Lim")
    .getByRole("button", { name: "Dana Lim", exact: true })
    .click({ button: "right" });
  await expect(
    page.getByRole("menu", { name: "Record 4 actions" }).getByRole("menuitem"),
  ).toHaveText(recordMenuLabels("Dana Lim"));
  await page.keyboard.press("Escape");

  // Change status on the selection sends only the rows that change.
  await row(page, "Chen Wu")
    .getByRole("button", { name: "Chen Wu", exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menu", { name: "3 selected records" })
    .getByRole("menuitem", { name: "Change status" })
    .click();
  await page.getByRole("menuitemradio", { name: "Former" }).click();
  await expect(pageStatus(page)).toHaveText("Status changed on 2 records.");
  expect(
    api.state.batches[0]?.items.map((item) => [item.record_id, item.value]),
  ).toEqual([
    [recordId(0), "former"],
    [recordId(2), "former"],
  ]);
  await expect(selectionBar(page)).toHaveCount(0);
  await undo(page).click();
  await expect(pageStatus(page)).toHaveText(
    "Status changed back on 2 records.",
  );
});

for (const layout of ["table", "grid"] as const) {
  test(`on a phone the ${layout} record ... button is 44px, always shows and opens the same menu`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installListApi(page);
    if (layout === "grid") await installGridView(page);
    await installPeople(page);
    await page.goto(contacts);
    const item = (
      layout === "grid"
        ? gridList(page)
        : page.getByRole("list", { name: "Records" })
    )
      .getByRole("listitem")
      .filter({ hasText: "Ana Cruz" });
    const actions = item.getByRole("button", {
      name: "Record 1 actions",
    });
    await expect(actions).toBeVisible();
    await expect(actions).toHaveCSS("opacity", "1");
    const bounds = await actions.boundingBox();
    expect(bounds?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(bounds?.height ?? 0).toBeGreaterThanOrEqual(44);
    await actions.click();
    const menu = page.getByRole("menu", { name: "Record 1 actions" });
    await expect(menu.getByRole("menuitem")).toHaveText(
      recordMenuLabels("Ana Cruz"),
    );
    await page.keyboard.press("Escape");
    await expect(actions).toBeFocused();
  });
}

const activeFilter = {
  field_id: listIds.status,
  expected_type: "select" as const,
  operator: "eq" as const,
  value: "active",
};

test("a view that does not query Status has no Change status in its record menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page);
  await installSavedView(page, {
    columns: viewColumns.filter((column) => column.field_id !== listIds.status),
  });
  await installPeople(page);
  await openContacts(page);
  const ana = row(page, "Ana Cruz");
  await ana.hover();
  await ana.getByRole("button", { name: "Record 1 actions" }).click();
  const menu = page.getByRole("menu", { name: "Record 1 actions" });
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Open",
    "Open in new tab",
    "Assign to",
    'Filter by "Ana Cruz"',
    'Copy "Ana Cruz"',
    "Copy link",
    "Delete",
  ]);
  await expect(
    menu.getByRole("menuitem", { name: "Change status" }),
  ).toHaveCount(0);
});

test("Filter by is hidden under Any filter while another filter is active", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page, { logic: "or", filters: [activeFilter] });
  await installPeople(page);
  await openContacts(page);
  const ana = row(page, "Ana Cruz");
  await ana.hover();
  await ana.getByRole("button", { name: "Record 1 actions" }).click();
  const menu = page.getByRole("menu", { name: "Record 1 actions" });
  await expect(menu.getByRole("menuitem", { name: /^Filter by/ })).toHaveCount(
    0,
  );
});

test("Filter by is hidden at the filter limit and for an already applied only filter", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page, {
    filters: Array.from({ length: 10 }, () => ({ ...activeFilter })),
  });
  await installPeople(page);
  await openContacts(page);
  const fullRow = row(page, "Ana Cruz");
  await fullRow.hover();
  await fullRow.getByRole("button", { name: "Record 1 actions" }).click();
  await expect(
    page
      .getByRole("menu", { name: "Record 1 actions" })
      .getByRole("menuitem", { name: /^Filter by/ }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.goto("about:blank");
  await installListApi(page, {
    filters: [
      {
        field_id: listIds.name,
        expected_type: "text",
        operator: "contains",
        value: "Ana Cruz",
      },
    ],
  });
  await installPeople(page);
  await openContacts(page);
  const duplicateRow = row(page, "Ana Cruz");
  await duplicateRow.hover();
  await duplicateRow.getByRole("button", { name: "Record 1 actions" }).click();
  await expect(
    page
      .getByRole("menu", { name: "Record 1 actions" })
      .getByRole("menuitem", { name: /^Filter by/ }),
  ).toHaveCount(0);
});

test("record menu actions wait while another list change saves", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installListApi(page);
  await installPeople(page);
  await openContacts(page);
  const release = api.holdNextBatch();
  try {
    const ana = row(page, "Ana Cruz");
    await ana.hover();
    await ana.getByRole("button", { name: "Record 1 actions" }).click();
    await page.getByRole("menuitem", { name: "Change status" }).click();
    await page.getByRole("menuitemradio", { name: "Former" }).click();
    await expect.poll(() => api.state.batches.length).toBe(1);

    const ben = row(page, "Ben Ortiz");
    await ben.hover();
    await ben.getByRole("button", { name: "Record 2 actions" }).click();
    const menu = page.getByRole("menu", { name: "Record 2 actions" });
    for (const name of [/^Change status/, /^Assign to/, /^Delete/]) {
      const item = menu.getByRole("menuitem", { name });
      await expect(item).toHaveAttribute("aria-disabled", "true");
      await expect(item).toContainText("Wait until the last change is saved.");
    }
  } finally {
    release();
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(pageStatus(page)).toHaveText("Status changed on 1 record.");
});

test("Assign to loads people only when it opens and notes the first 100", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page);
  let peopleRequests = 0;
  const people = Array.from({ length: 100 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(1200 + index).padStart(12, "0")}`,
    display_name: `Person ${index}`,
    username: `person.${index}`,
  }));
  await page.route(
    `**/api/modules/${listIds.module}/assignable-users**`,
    (route) => {
      peopleRequests += 1;
      return route.fulfill({
        json: pageOf(people, { limit: 100, total: 150 }),
      });
    },
  );
  await openContacts(page);
  const ana = row(page, "Ana Cruz");
  const openMenu = async () => {
    await ana.hover();
    await ana.getByRole("button", { name: "Record 1 actions" }).click();
    return page.getByRole("menu", { name: "Record 1 actions" });
  };
  let menu = await openMenu();
  await expect(menu.getByRole("menuitem", { name: "Assign to" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  menu = await openMenu();
  await expect(menu.getByRole("menuitem", { name: "Assign to" })).toBeVisible();
  expect(peopleRequests).toBe(0);
  await menu.getByRole("menuitem", { name: "Assign to" }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Person 0" }),
  ).toBeVisible();
  expect(peopleRequests).toBe(1);
  await expect(
    page.getByText(
      "Showing the first 100 people. Open the record to choose someone else.",
      { exact: true },
    ),
  ).toBeVisible();
});

test("Assign to shows loading and error rows and retries when opened again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page);
  const people = [
    {
      id: listIds.person,
      display_name: "Mara Harbone",
      username: "mara.harbone",
    },
  ];
  let calls = 0;
  let startedFirst = () => {};
  const firstStarted = new Promise<void>((resolve) => {
    startedFirst = resolve;
  });
  let releaseFirst = () => {};
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  await page.route(
    `**/api/modules/${listIds.module}/assignable-users**`,
    async (route) => {
      calls += 1;
      if (calls === 1) {
        startedFirst();
        await firstGate;
        return route.fulfill({ json: pageOf(people, { limit: 100 }) });
      }
      if (calls === 2)
        return route.fulfill({
          status: 500,
          // Without the server's header the shell shows its banner, which
          // pushes the open menu away from the pointer.
          headers: answeredHeaders,
          json: { detail: "Internal error" },
        });
      return route.fulfill({ json: pageOf(people, { limit: 100 }) });
    },
  );
  await openContacts(page);
  const ana = row(page, "Ana Cruz");
  const openAssign = async () => {
    await ana.hover();
    await ana.getByRole("button", { name: "Record 1 actions" }).click();
    await page
      .getByRole("menu", { name: "Record 1 actions" })
      .getByRole("menuitem", { name: "Assign to" })
      .click();
  };
  await openAssign();
  await firstStarted;
  await expect(
    page.getByText("Loading people…", { exact: true }),
  ).toBeVisible();
  releaseFirst();
  await expect(
    page.getByRole("menuitemradio", { name: "Mara Harbone" }),
  ).toBeVisible();
  await closeSubmenu(page);
  await openAssign();
  await expect(
    page.getByText("People could not be loaded.", { exact: true }),
  ).toBeVisible();
  await closeSubmenu(page);
  await openAssign();
  await expect(
    page.getByRole("menuitemradio", { name: "Mara Harbone" }),
  ).toBeVisible();
  expect(calls).toBe(3);
});

test("an open record menu tints its pinned cells like the row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page, { pinned: true });
  await installPeople(page);
  await openContacts(page);
  const ana = row(page, "Ana Cruz");
  await ana.hover();
  await ana.getByRole("button", { name: "Record 1 actions" }).click();
  await expect(
    page.getByRole("menu", { name: "Record 1 actions" }),
  ).toBeVisible();
  await page.mouse.move(4, 4);
  // The open menu hides the rest of the page from role queries.
  const menuRow = page.locator("tbody tr").filter({ hasText: "Ana Cruz" });
  const tintState = () =>
    menuRow.evaluate((tr) => {
      const row = getComputedStyle(tr).backgroundColor;
      const sticky = [...tr.children].filter(
        (cell) => getComputedStyle(cell).position === "sticky",
      );
      return {
        row,
        sticky: sticky.map((cell) => getComputedStyle(cell).backgroundImage),
      };
    });
  await expect
    .poll(async () => {
      const state = await tintState();
      return (
        state.row !== "rgba(0, 0, 0, 0)" &&
        state.sticky.length === 2 &&
        state.sticky.every(
          (image) => image === `linear-gradient(${state.row}, ${state.row})`,
        )
      );
    })
    .toBe(true);
});

test("a change that removes the row gives focus to the next row's ... button", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page, { filters: [activeFilter] });
  await openContacts(page);
  const ana = row(page, "Ana Cruz");
  await ana.hover();
  await ana.getByRole("button", { name: "Record 1 actions" }).click();
  await page
    .getByRole("menu", { name: "Record 1 actions" })
    .getByRole("menuitem", { name: "Change status" })
    .click();
  await page.getByRole("menuitemradio", { name: "Former" }).click();
  await expect(row(page, "Ana Cruz")).toHaveCount(0);
  await expect(
    row(page, "Dana Lim").getByRole("button", { name: "Record 1 actions" }),
  ).toBeFocused();
});

test("a change that removes the last row gives focus to the search box", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page, { count: 1, filters: [activeFilter] });
  await page.goto(contacts);
  const ana = row(page, "Ana Cruz");
  await expect(ana).toBeVisible();
  await ana.hover();
  await ana.getByRole("button", { name: "Record 1 actions" }).click();
  await page
    .getByRole("menu", { name: "Record 1 actions" })
    .getByRole("menuitem", { name: "Change status" })
    .click();
  await page.getByRole("menuitemradio", { name: "Former" }).click();
  await expect(row(page, "Ana Cruz")).toHaveCount(0);
  await expect(
    page.getByRole("searchbox", { name: "Search Contacts" }),
  ).toBeFocused();
});

test("Open in new tab keeps the tab's organization header", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const orgId = "00000000-0000-4000-8000-000000000199";
  await page.addInitScript((value) => {
    sessionStorage.setItem("slateops-organization", value);
  }, orgId);
  const firstTabHeaders: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/auth/session") {
      const header = request.headers()["x-org"];
      if (header) firstTabHeaders.push(header);
    }
  });
  await installListApi(page);
  await installPeople(page);
  await openContacts(page);
  await expect.poll(() => firstTabHeaders.includes(orgId)).toBe(true);
  const context = page.context();
  let nextTabHeader: string | null = null;
  let nextTabRequested = false;
  await context.route("**/api/auth/session", (route) => {
    nextTabRequested = true;
    nextTabHeader = route.request().headers()["x-org"] ?? null;
    return route.fulfill({ status: 401, json: { detail: "Unauthenticated" } });
  });
  const ana = row(page, "Ana Cruz");
  await ana.hover();
  await ana.getByRole("button", { name: "Record 1 actions" }).click();
  const [popup] = await Promise.all([
    context.waitForEvent("page", { timeout: 5000 }),
    page
      .getByRole("menu", { name: "Record 1 actions" })
      .getByRole("menuitem", { name: "Open in new tab" })
      .click(),
  ]);
  await expect.poll(() => nextTabRequested, { timeout: 5000 }).toBe(true);
  expect(nextTabHeader).toBe(orgId);
  await popup.close();
});

test("a contextmenu from touch opens no record menu", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page);
  await installPeople(page);
  await openContacts(page);
  await page.evaluate(() => {
    const target = document.querySelector("tbody tr[data-record-id] td");
    target?.dispatchEvent(
      new PointerEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        pointerType: "touch",
        clientX: 10,
        clientY: 10,
      }),
    );
  });
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("a live update while the record menu is open keeps its action on that record", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installListApi(page);
  await installPeople(page);
  await openContacts(page);
  const ana = row(page, "Ana Cruz");
  await ana.hover();
  await ana.getByRole("button", { name: "Record 1 actions" }).click();
  const menu = page.getByRole("menu", { name: "Record 1 actions" });
  await expect(menu).toBeVisible();
  api.changeElsewhere(0, {
    [listIds.status]: "former",
    [listIds.name]: "Ana Updated",
  });
  await sendOpenViewEvent(page, "invalidate", { entity: "records" });
  // The open menu hides the rest of the page from role queries.
  await expect(
    page.locator("tbody tr[data-record-id]").filter({ hasText: "Ana Updated" }),
  ).toBeVisible();
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Change status" }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Former" }),
  ).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Active" }).click();
  await expect(pageStatus(page)).toHaveText("Status changed on 1 record.");
  expect(api.state.batches[0]?.items).toEqual([
    {
      record_id: recordId(0),
      revision: "2026-11-13T10:01:00Z",
      field_id: listIds.status,
      value: "active",
    },
  ]);
});

test("a live update that removes the record closes its open menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installListApi(page);
  await installPeople(page);
  await openContacts(page);
  const ana = row(page, "Ana Cruz");
  await ana.hover();
  await ana.getByRole("button", { name: "Record 1 actions" }).click();
  const menu = page.getByRole("menu", { name: "Record 1 actions" });
  await expect(menu).toBeVisible();
  api.state.records.delete(recordId(0));
  await sendOpenViewEvent(page, "invalidate", { entity: "records" });
  await expect(
    page.locator("tbody tr[data-record-id]").filter({ hasText: "Ana Cruz" }),
  ).toHaveCount(0);
  await expect(menu).toHaveCount(0);
});

test("a refused batch change keeps the selection", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installListApi(page);
  await openContacts(page);
  await box(page, "Ana Cruz").click();
  await box(page, "Dana Lim").click();
  await expect(selectionBar(page)).toContainText("2 selected");
  api.state.forced.set(recordId(0), { status: "forbidden" });
  api.state.forced.set(recordId(3), { status: "forbidden" });
  await selectionBar(page).getByRole("button", { name: "Change" }).click();
  await page.getByRole("menuitem", { name: "Status" }).click();
  const panel = page.getByRole("dialog", { name: "Change Status" });
  await panel.getByRole("radio", { name: "Former" }).click();
  await panel.getByRole("button", { name: "Change 2 records" }).click();
  await expect(pageStatus(page)).toHaveText(
    "No records changed. 2 not changed.",
  );
  await expect(selectionBar(page)).toContainText("2 selected");
  await expect(box(page, "Ana Cruz")).toBeChecked();
  await expect(box(page, "Dana Lim")).toBeChecked();
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 900 } });

  test("a record ... button is visible without hover at 1024px", async ({
    page,
  }) => {
    await installListApi(page);
    await installPeople(page);
    await openContacts(page);
    const actions = row(page, "Ana Cruz").getByRole("button", {
      name: "Record 1 actions",
    });
    await expect(actions).toHaveCSS("opacity", "1");
  });
});

test("a change and a delete in the record sheet keep every loaded row, with no updates notice for their own events", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installListApi(page, { count: 60 });
  await openContacts(page);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const rows = table(page).getByRole("row");
  await expect(rows).toHaveCount(61);
  await row(page, "Contact 55")
    .getByRole("button", { name: "Contact 55", exact: true })
    .click();
  const sheet = page.getByRole("dialog", { name: "Record details" });
  await openedSheet(sheet);

  await sheet.getByRole("combobox", { name: "Status" }).selectOption("former");
  await expect(sheet.getByRole("status").first()).toContainText("Former");
  await sendOpenViewEvent(page, "invalidate", { entity: "records" });

  await sheet.getByRole("button", { name: "More record actions" }).click();
  await page.getByRole("menuitem", { name: "Delete record" }).click();
  await expect(sheet.getByRole("status").first()).toHaveText("Record deleted.");
  await sendOpenViewEvent(page, "invalidate", { entity: "records" });
  await sheet.getByRole("button", { name: "Close" }).click();

  await expect(rows).toHaveCount(60);
  await expect(row(page, "Contact 55")).toHaveCount(0);
  await expect(page.getByText("59 records", { exact: true })).toBeVisible();
  await expect(page.getByText("New updates available")).toHaveCount(0);

  // Someone else's change still shows the notice.
  await sendOpenViewEvent(page, "invalidate", { entity: "records" });
  await expect(page.getByText("New updates available")).toBeVisible();
  await expect(rows).toHaveCount(60);
});

test("on a phone more than 100 rows follow each other in the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installListApi(page, { count: 150 });
  await page.goto(contacts);
  const list = page.getByRole("list", { name: "Records", exact: true });
  await expect(list.getByRole("listitem")).toHaveCount(50);
  const more = page.getByRole("button", { name: "Load more", exact: true });
  for (const name of ["Contact 51", "Contact 96"]) {
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(list.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect(list).toHaveCSS("position", "relative");
  await page.evaluate(() => window.scrollTo(0, 0));
  const first = list.getByRole("listitem").filter({ hasText: "Ana Cruz" });
  await expect(first).toBeVisible();
  const [listBox, rowBox] = await Promise.all([
    list.boundingBox(),
    first.boundingBox(),
  ]);
  expect(Math.abs((rowBox?.y ?? 0) - (listBox?.y ?? 0))).toBeLessThanOrEqual(2);
});
