import {
  expect,
  signedInAs,
  test,
  type Locator,
  type Page,
} from "./helpers/test";
import { memberCard } from "./helpers/person-card-api";
import {
  installOpenViewEventSource,
  sendOpenViewEvent,
} from "./helpers/openview-event-source";
import {
  installSheetEditApi,
  installSheetPageApi,
  sheetPeople,
  sheetPlace,
  wireSheetDetail,
  wireSheetRow,
  wireSheetSummary,
} from "./helpers/openview-sheets-api";

// docs/specs/sheets.md F4, K1, P9, X11 (SH-20, SH-26, SH-42, SH-54) and
// Screens 2 and 3: editing a sheet.

const sheetId = "00000000-0000-4000-8000-0000000008a1";
const recordId = "00000000-0000-4000-8000-0000000008a2";
const students = "00000000-0000-4000-8000-0000000008a3";
const titleField = "00000000-0000-4000-8000-0000000008a4";
const numberField = "00000000-0000-4000-8000-0000000008a5";
const teacherId = "00000000-0000-4000-8000-0000000008a6";
const alice = "00000000-0000-4000-8000-0000000008b1";
const mara = {
  id: "00000000-0000-4000-8000-0000000008b2",
  display_name: "Mara Diaz",
};
const studentId = (index: number) =>
  `00000000-0000-4000-8000-${String(880000 + index).padStart(12, "0")}`;
const names = [
  "Ana Cruz",
  "Bea Santos",
  "Carlo Reyes",
  "Diego Navarro",
  "Elena Cruz",
];

const reader = {
  id: sheetPeople.viewer.id,
  role: "member",
  access: [
    { department_id: sheetPlace.department, module_id: null, level: "read" },
  ],
} as const;

function sheet(level: "owner" | "view" = "owner") {
  const summary = wireSheetSummary(sheetId, "Class roster", {
    recordId,
    recordTitle: "Ana Cruz",
    moduleName: "Contacts",
    owner: level === "owner" ? "viewer" : "colleague",
    level,
    rows: names.length,
  });
  return {
    detail: {
      ...wireSheetDetail(summary),
      structure: {
        structureVersion: 1,
        nextColumnSeq: 7,
        columns: [
          {
            key: "c1",
            name: "Student",
            type: "link",
            link: { moduleId: students },
          },
          {
            key: "c2",
            name: "Student number",
            type: "lookup",
            lookup: { linkKey: "c1", fieldId: numberField },
          },
          { key: "c3", name: "Quiz 1", type: "int" },
          {
            key: "c4",
            name: "Remarks",
            type: "select",
            select: {
              options: [
                { id: "o1", label: "Passed" },
                { id: "o2", label: "Failed" },
              ],
            },
          },
          { key: "c5", name: "Notes", type: "text" },
          { key: "c6", name: "Teacher", type: "user" },
        ],
        groups: [],
        totals: { c3: "average" },
      },
    },
    rows: names.map((name, index) =>
      wireSheetRow(index, {
        c1: { link: { record_id: studentId(index), label: name } },
        c2: { value: `S-${index + 1}` },
        c3: { value: 10 + index * 2 },
        c4: { value: "o1" },
        c5: { value: null },
        c6: { value: teacherId },
      }),
    ),
    totals: { c3: { fn: "average", value: "14", hidden_count: 0 } },
    modules: [{ id: students, name: "Students", titleFieldId: titleField }],
  };
}

async function openSheet(page: Page, level: "owner" | "view" = "owner") {
  await signedInAs(page, reader);
  await page.route(`**/api/users/${teacherId}/card`, (route) =>
    route.fulfill({ json: { ...memberCard, display_name: "Rosa Lim" } }),
  );
  await page.route(`**/api/users/${mara.id}/card`, (route) =>
    route.fulfill({ json: { ...memberCard, display_name: mara.display_name } }),
  );
  const data = sheet(level);
  const api = await installSheetPageApi(page, data);
  const writes = await installSheetEditApi(page, api, {
    linkTargets: [
      {
        moduleId: students,
        titleFieldId: titleField,
        id: alice,
        title: "Alice Reyes",
      },
    ],
    moduleFields: {
      [students]: [
        { id: titleField, name: "Name", type: "text" },
        { id: numberField, name: "Student number", type: "text" },
      ],
    },
    people: [mara, { id: teacherId, display_name: "Rosa Lim" }],
  });
  await page.goto(`/openview?sheet=${sheetId}`);
  const grid = page.getByRole("grid", { name: "Class roster" });
  await expect(
    grid.getByRole("gridcell", { name: /Ana Cruz/ }).first(),
  ).toBeVisible();
  return { api, writes, grid };
}

function cell(page: Page, row: number, column: string) {
  return page
    .getByRole("grid", { name: "Class roster" })
    .locator(`[data-cell="${row}:${column}"]`);
}

/** The clipboard keeps the last copied text on the page for the test. */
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

const longRowCount = 450;
const scrolledRow = 220;

function longSheet() {
  const summary = wireSheetSummary(sheetId, "Class roster", {
    recordId,
    recordTitle: "Ana Cruz",
    moduleName: "Contacts",
    owner: "viewer",
    level: "owner",
    rows: longRowCount,
  });
  return {
    detail: {
      ...wireSheetDetail(summary),
      structure: {
        structureVersion: 1,
        nextColumnSeq: 6,
        columns: [
          {
            key: "c1",
            name: "Student",
            type: "link",
            link: { moduleId: students },
          },
          {
            key: "c2",
            name: "Student number",
            type: "lookup",
            lookup: { linkKey: "c1", fieldId: numberField },
          },
          { key: "c3", name: "Quiz 1", type: "int" },
          {
            key: "c4",
            name: "Remarks",
            type: "select",
            select: {
              options: [
                { id: "o1", label: "Passed" },
                { id: "o2", label: "Failed" },
              ],
            },
          },
          { key: "c5", name: "Notes", type: "text" },
        ],
        groups: [],
        totals: { c3: "average" },
      },
    },
    rows: Array.from({ length: longRowCount }, (_, index) => {
      const target = index === scrolledRow;
      return wireSheetRow(index, {
        c1: {
          link: { record_id: studentId(index), label: `Student ${index + 1}` },
        },
        c2: target ? { state: "no_access" } : { value: `S-${index + 1}` },
        c3: { value: target ? 12 : index % 20 },
        c4: { value: target ? "o2" : "o1" },
        c5: { value: target ? "Hello" : null },
      });
    }),
    totals: { c3: { fn: "average", value: "9.5", hidden_count: 0 } },
    modules: [{ id: students, name: "Students", titleFieldId: titleField }],
  };
}

async function openLongSheet(page: Page) {
  await signedInAs(page, reader);
  const api = await installSheetPageApi(page, longSheet());
  const writes = await installSheetEditApi(page, api, {
    moduleFields: {
      [students]: [
        { id: titleField, name: "Name", type: "text" },
        { id: numberField, name: "Student number", type: "text" },
      ],
    },
  });
  await page.goto(`/openview?sheet=${sheetId}`);
  const grid = page.getByRole("grid", { name: "Class roster" });
  await expect(
    grid.getByRole("link", { name: "Student 1", exact: true }),
  ).toBeVisible();
  return { api, writes, grid };
}

async function scrollToScrolledRow(page: Page, grid: Locator) {
  const pane = page.locator(
    'div[role="region"][aria-label="Class roster rows"]',
  );
  await pane.evaluate(
    (element, top) => {
      element.scrollTop = top;
    },
    scrolledRow * 40 - 100,
  );
  await expect(
    grid.getByRole("link", {
      name: `Student ${scrolledRow + 1}`,
      exact: true,
    }),
  ).toBeVisible();
  return pane;
}

test("a keyboard editor moves between cells, edits one, and saves only a change", async ({
  page,
}) => {
  const { writes, grid } = await openSheet(page);
  await expect(grid).not.toHaveAttribute("aria-readonly", "true");
  // A person cell names the person.
  await expect(cell(page, 0, "c6")).toHaveText("Rosa Lim");

  // One tab stop: Tab from Sort lands on the grid's first cell.
  await page.getByRole("button", { name: "Sort" }).focus();
  await page.keyboard.press("Tab");
  await expect(cell(page, 0, "c1")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  const quiz = cell(page, 0, "c3");
  await expect(quiz).toBeFocused();
  await expect(quiz).toHaveCSS("outline-width", "2px");

  await page.keyboard.press("Enter");
  const editor = grid.getByRole("textbox", { name: "Quiz 1, row 1" });
  await expect(editor).toHaveValue("10");
  await editor.fill("99");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(quiz).toHaveText("10");
  await expect(quiz).toBeFocused();

  // Enter with no change sends nothing.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  expect(writes.patches).toEqual([]);

  await page.keyboard.press("Enter");
  await grid.getByRole("textbox", { name: "Quiz 1, row 1" }).fill("18");
  await page.keyboard.press("Enter");
  await expect(quiz).toHaveText("18");
  expect(writes.patches).toEqual([
    {
      rowId: wireSheetRow(0, {}).id,
      cells: { c3: { value: "18", expected: { value: 10 } } },
    },
  ]);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  // Lookup cells take no edit.
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await expect(grid.getByRole("textbox")).toHaveCount(0);
});

test("a cell someone else changed shows the newer value and the conflict row", async ({
  page,
}) => {
  const { api, writes, grid } = await openSheet(page);
  // Another editor changes Bea's Quiz 1 after this page loaded it.
  api.rows[1].cells.c3 = { value: 7 };

  await cell(page, 1, "c3").dblclick();
  await grid.getByRole("textbox", { name: "Quiz 1, row 2" }).fill("15");
  await page.keyboard.press("Enter");

  const note = grid.getByRole("status").filter({ hasText: "changed this row" });
  await expect(note).toContainText(
    "Someone changed this row while you were editing it. It now shows the newer values. Your Quiz 1 (15) was not saved.",
  );
  await expect(cell(page, 1, "c3")).toHaveText("7");
  await expect(page.getByText("1 change not saved")).toBeVisible();

  await note.getByRole("button", { name: "Edit Quiz 1 again" }).click();
  const editor = grid.getByRole("textbox", { name: "Quiz 1, row 2" });
  await expect(editor).toHaveValue("15");
  await page.keyboard.press("Enter");
  await expect(cell(page, 1, "c3")).toHaveText("15");
  await expect(note).toHaveCount(0);
  expect(writes.patches.at(-1)?.cells).toEqual({
    c3: { value: "15", expected: { value: 7 } },
  });
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
});

test("a refused value keeps the editor and says why", async ({ page }) => {
  const { writes, grid } = await openSheet(page);
  writes.refuseNextPatch = {
    status: 422,
    code: "cell_invalid",
    message: "Enter a number",
  };
  await cell(page, 0, "c3").dblclick();
  const editor = grid.getByRole("textbox", { name: "Quiz 1, row 1" });
  await editor.fill("ten");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("alert").filter({ hasText: "Quiz 1" }),
  ).toContainText("Quiz 1: Enter a number");
  await expect(editor).toHaveValue("ten");
});

test("rows are added at the end and deleted with their version", async ({
  page,
}) => {
  const { api, writes, grid } = await openSheet(page);
  await grid.getByRole("button", { name: "Add row" }).click();
  await expect(grid.locator("[data-cell^='5:']").first()).toBeVisible();
  expect(writes.creates).toEqual([{}]);

  const deleted = api.rows[0];
  await grid.getByRole("button", { name: "Row 1 actions" }).click();
  await page.getByRole("menuitem", { name: "Delete row" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Delete row?" });
  await expect(confirm).toContainText(
    "Row 1 leaves this sheet for everyone who can see it. You cannot undo this.",
  );
  await confirm.getByRole("button", { name: "Delete row" }).click();
  await expect(grid.getByRole("gridcell", { name: "Ana Cruz" })).toHaveCount(0);
  expect(writes.deletes).toEqual([
    { rowId: deleted.id, ifMatch: deleted.etag },
  ]);
});

test("Add column and Column settings save the column list with the sheet's version", async ({
  page,
}) => {
  const { api, writes, grid } = await openSheet(page);
  const etag = api.detail?.etag;

  await grid.getByRole("button", { name: "Add column" }).click();
  let popover = page.getByRole("dialog", { name: "Add column" });
  await popover.getByRole("textbox", { name: "Name" }).fill("Attendance");
  await popover
    .getByRole("combobox", { name: "Type" })
    .selectOption("Whole number");
  await popover
    .getByRole("combobox", { name: "Total" })
    .selectOption("Average");
  await popover.getByRole("button", { name: "Add column" }).click();
  await expect(
    grid.getByRole("columnheader", { name: /Attendance/ }),
  ).toBeVisible();
  expect(writes.structures[0].ifMatch).toBe(etag);
  expect(writes.structures[0].body.columns).toContainEqual({
    key: "c7",
    name: "Attendance",
    type: "int",
  });
  expect(writes.structures[0].body.totals).toEqual({
    c3: "average",
    c7: "average",
  });

  // A link column to a readable module, then a lookup through it.
  await grid.getByRole("button", { name: "Add column" }).click();
  popover = page.getByRole("dialog", { name: "Add column" });
  await popover.getByRole("textbox", { name: "Name" }).fill("Buddy");
  await popover
    .getByRole("combobox", { name: "Type" })
    .selectOption("Link to records");
  await popover
    .getByRole("combobox", { name: "Links to" })
    .selectOption("Students");
  await popover.getByRole("button", { name: "Add column" }).click();
  await expect(grid.getByRole("columnheader", { name: /Buddy/ })).toBeVisible();
  expect(writes.structures[1].body.columns).toContainEqual({
    key: "c8",
    name: "Buddy",
    type: "link",
    link: { moduleId: students },
  });

  await grid.getByRole("button", { name: "Add column" }).click();
  popover = page.getByRole("dialog", { name: "Add column" });
  await popover.getByRole("textbox", { name: "Name" }).fill("Buddy number");
  await popover.getByRole("combobox", { name: "Type" }).selectOption("Lookup");
  await popover.getByRole("combobox", { name: "From" }).selectOption("Buddy");
  await popover
    .getByRole("combobox", { name: "Shows" })
    .selectOption("Student number");
  await popover.getByRole("button", { name: "Add column" }).click();
  expect(writes.structures[2].body.columns).toContainEqual({
    key: "c9",
    name: "Buddy number",
    type: "lookup",
    lookup: { linkKey: "c8", fieldId: numberField },
  });

  await grid.getByRole("button", { name: "Notes, column settings" }).click();
  popover = page.getByRole("dialog", { name: "Column settings" });
  await popover.getByRole("textbox", { name: "Name" }).fill("Comments");
  await popover.getByRole("button", { name: "Save column" }).click();
  await expect(
    grid.getByRole("columnheader", { name: /Comments/ }),
  ).toBeVisible();
  expect(writes.structures[3].body.columns).toContainEqual({
    key: "c5",
    name: "Comments",
    type: "text",
  });
});

test("a link cell offers only records the person can read; a choice cell its choices", async ({
  page,
}) => {
  const { writes, grid } = await openSheet(page);
  await cell(page, 2, "c1").focus();
  await page.keyboard.press("Enter");
  const picker = page.getByRole("dialog", { name: "Choose Student" });
  // The record linked now is one step away.
  await expect(
    picker.getByRole("link", { name: "Open Carlo Reyes's record" }),
  ).toBeVisible();
  await picker.getByRole("searchbox", { name: "Search Students" }).fill("Ali");
  await picker.getByRole("button", { name: "Alice Reyes" }).click();
  await expect(cell(page, 2, "c1")).toHaveText("Alice Reyes");
  expect(writes.patches.at(-1)?.cells).toEqual({
    c1: {
      value: { record_id: alice },
      expected: { link: { record_id: studentId(2), label: "Carlo Reyes" } },
    },
  });

  await cell(page, 2, "c4").dblclick();
  await grid
    .getByRole("combobox", { name: "Remarks, row 3" })
    .selectOption("Failed");
  await expect(cell(page, 2, "c4")).toHaveText("Failed");
  expect(writes.patches.at(-1)?.cells).toEqual({
    c4: { value: "o2", expected: { value: "o1" } },
  });
});

test("a viewer reads only: no editor, no Add row, no Add column", async ({
  page,
}) => {
  const { writes, grid } = await openSheet(page, "view");
  await expect(grid).toHaveAttribute("aria-readonly", "true");
  await cell(page, 0, "c3").focus();
  await page.keyboard.press("Enter");
  await expect(grid.getByRole("textbox")).toHaveCount(0);
  await expect(grid.getByRole("button", { name: "Add row" })).toHaveCount(0);
  await expect(grid.getByRole("button", { name: "Add column" })).toHaveCount(0);
  expect(writes.patches).toEqual([]);
});

test("a conflict names who changed the row when the editor can see them", async ({
  page,
}) => {
  const { api, writes, grid } = await openSheet(page);
  writes.changedBy = {
    id: "00000000-0000-4000-8000-0000000008c9",
    display_name: "Diego Navarro",
  };
  api.rows[1].cells.c3 = { value: 7 };
  await cell(page, 1, "c3").dblclick();
  await grid.getByRole("textbox", { name: "Quiz 1, row 2" }).fill("15");
  await page.keyboard.press("Enter");
  await expect(
    grid.getByRole("status").filter({ hasText: "changed this row" }),
  ).toContainText(
    "Diego Navarro changed this row while you were editing it. It now shows the newer values. Your Quiz 1 (15) was not saved.",
  );
});

test("a person cell takes one of the people the editor can see", async ({
  page,
}) => {
  const { writes, grid } = await openSheet(page);
  await cell(page, 0, "c6").focus();
  await page.keyboard.press("Enter");
  const picker = page.getByRole("dialog", { name: "Choose Teacher" });
  await picker.getByRole("searchbox", { name: "Search people" }).fill("ma");
  await picker.getByRole("button", { name: "Mara Diaz" }).click();
  await expect(cell(page, 0, "c6")).toHaveText("Mara Diaz");
  expect(writes.patches.at(-1)?.cells).toEqual({
    c6: { value: mara.id, expected: { value: teacherId } },
  });
  await expect(cell(page, 0, "c6")).toBeFocused();
  await expect(grid).not.toHaveAttribute("aria-readonly", "true");
});

test("the keyboard reaches a row's actions from its first cell, and the grid counts its header rows", async ({
  page,
}) => {
  const { grid } = await openSheet(page);
  // One header row, five rows, Add row and the totals row.
  await expect(grid).toHaveAttribute("aria-rowcount", "8");
  await expect(grid.getByRole("row").nth(1)).toHaveAttribute(
    "aria-rowindex",
    "2",
  );
  await cell(page, 0, "c1").focus();
  await page.keyboard.press("ArrowLeft");
  const actions = grid.getByRole("button", { name: "Row 1 actions" });
  await expect(actions).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Delete row" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(actions).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(cell(page, 0, "c1")).toBeFocused();
});

test("a viewer opens a linked record with Enter", async ({ page }) => {
  await openSheet(page, "view");
  await cell(page, 0, "c1").focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`record=${studentId(0)}`));
});

test("a paste lands only on a cell, never from a row's actions", async ({
  page,
}) => {
  const { writes } = await openSheet(page);
  const paste = (text: string) =>
    page.evaluate((value) => {
      const data = new DataTransfer();
      data.setData("text/plain", value);
      document.activeElement?.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, text);
  await cell(page, 0, "c1").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(
    page.getByRole("button", { name: "Row 1 actions" }),
  ).toBeFocused();
  // From the actions, the fourth value would land on Quiz 1 if the paste
  // started one column to the left of the first cell.
  await paste("1\t2\t3\t42");

  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(cell(page, 0, "c3")).toBeFocused();
  await paste("17");
  await expect(cell(page, 0, "c3")).toHaveText("17");
  // Only the paste on Quiz 1 was sent.
  expect(writes.patches).toEqual([
    {
      rowId: wireSheetRow(0, {}).id,
      cells: { c3: { value: "17", expected: { value: 10 } } },
    },
  ]);
});

test("an edit saves into its own row after a refresh moves the rows", async ({
  page,
}) => {
  await installOpenViewEventSource(page);
  const { api, writes, grid } = await openSheet(page);
  const anaId = api.rows[0].id;
  await grid.locator('td[data-cell="0:c5"]').dblclick();
  const editor = grid.getByRole("textbox", { name: "Notes, row 1" });
  await editor.fill("Moved");

  // Someone else's change reorders the rows while the editor is open; both
  // rows' Notes are blank, so a save into the wrong row draws no 412.
  api.rows.reverse();
  await sendOpenViewEvent(page, "invalidate", {
    entity: "worksheets",
    entity_id: sheetId,
  });
  await expect(grid.locator("tbody tr").first()).toContainText("Elena Cruz");
  await page.keyboard.press("Enter");

  await expect.poll(() => writes.patches.length).toBe(1);
  expect(writes.patches[0].rowId).toBe(anaId);
});

test("a second edit left by a click elsewhere saves too", async ({ page }) => {
  const { writes, grid } = await openSheet(page);
  const notes = (row: number) => grid.locator(`td[data-cell="${row}:c5"]`);
  const title = page.getByRole("heading", { level: 1, name: "Class roster" });

  await notes(0).dblclick();
  await grid.getByRole("textbox", { name: "Notes, row 1" }).fill("First");
  await title.click();
  await expect.poll(() => writes.patches.length).toBe(1);

  await notes(1).dblclick();
  await grid.getByRole("textbox", { name: "Notes, row 2" }).fill("Second");
  await title.click();
  await expect.poll(() => writes.patches.length).toBe(2);
  expect(writes.patches.map((patch) => patch.cells.c5?.value)).toEqual([
    "First",
    "Second",
  ]);
});

test("an edit whose row someone deleted ends, and saves nothing", async ({
  page,
}) => {
  await installOpenViewEventSource(page);
  const { api, writes, grid } = await openSheet(page);
  await grid.locator('td[data-cell="0:c5"]').dblclick();
  await grid.getByRole("textbox", { name: "Notes, row 1" }).fill("Gone");
  api.rows.shift();
  await sendOpenViewEvent(page, "invalidate", {
    entity: "worksheets",
    entity_id: sheetId,
  });
  await expect(grid.locator("tbody tr").first()).toContainText("Bea Santos");
  await expect(grid.getByRole("textbox")).toHaveCount(0);
  // The grid's keys work again.
  await grid.locator('td[data-cell="0:c3"]').click();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(":focus")).toHaveAttribute("data-cell", "1:c3");
  expect(writes.patches).toEqual([]);
});

test("a row someone else deleted says so, ends the edit and reloads the rows; the sheet stays", async ({
  page,
}) => {
  const { api, grid } = await openSheet(page);
  const heading = page.getByRole("heading", { level: 1, name: "Class roster" });

  // A save into a row deleted meanwhile, with no event yet.
  await grid.locator('td[data-cell="1:c5"]').dblclick();
  await grid.getByRole("textbox", { name: "Notes, row 2" }).fill("Late");
  api.rows.splice(1, 1);
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("This row was deleted by someone else."),
  ).toBeVisible();
  await expect(grid.getByRole("textbox")).toHaveCount(0);
  await expect(grid.locator("tbody tr").nth(1)).toContainText("Carlo Reyes");
  await expect(heading).toBeVisible();

  // A delete of a row deleted meanwhile reads the same.
  await page.getByRole("button", { name: "Dismiss" }).click();
  api.rows.splice(0, 1);
  await grid.getByRole("button", { name: "Row 1 actions" }).click();
  await page.getByRole("menuitem", { name: "Delete row" }).click();
  await page
    .getByRole("alertdialog", { name: "Delete row?" })
    .getByRole("button", { name: "Delete row" })
    .click();
  await expect(
    page.getByText("This row was deleted by someone else."),
  ).toBeVisible();
  await expect(grid.locator("tbody tr").first()).toContainText("Carlo Reyes");
  await expect(heading).toBeVisible();
});

test("Insert row above and below put the new row at the chosen place", async ({
  page,
}) => {
  const { writes, grid } = await openSheet(page);
  const row2 = wireSheetRow(1, {});
  const row3 = wireSheetRow(2, {});

  await grid.getByRole("button", { name: "Row 3 actions" }).click();
  await page.getByRole("menuitem", { name: "Insert row above" }).click();
  await expect.poll(() => writes.creates).toEqual([{ after_row_id: row2.id }]);

  await grid.getByRole("button", { name: "Row 3 actions" }).click();
  await page.getByRole("menuitem", { name: "Insert row below" }).click();
  await expect
    .poll(() => writes.creates)
    .toEqual([{ after_row_id: row2.id }, { after_row_id: row3.id }]);

  await grid.getByRole("button", { name: "Row 1 actions" }).click();
  await page.getByRole("menuitem", { name: "Insert row above" }).click();
  await expect
    .poll(() => writes.creates)
    .toEqual([
      { after_row_id: row2.id },
      { after_row_id: row3.id },
      { after_row_id: null },
    ]);
});

test("a sorted or searched sheet turns both inserts off and says why", async ({
  page,
}) => {
  await page.clock.install();
  const { grid } = await openSheet(page);
  await page.getByRole("button", { name: "Sort" }).click();
  await page.getByRole("menuitem", { name: "Quiz 1, high to low" }).click();
  await grid.getByRole("button", { name: "Row 1 actions" }).click();
  let menu = page.getByRole("menu", { name: "Row 1 actions" });
  for (const name of [/Insert row above/, /Insert row below/]) {
    const item = menu.getByRole("menuitem", { name });
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toContainText("Switch to Sheet order to insert rows.");
  }
  await expect(
    menu.getByRole("menuitem", { name: "Copy row" }),
  ).not.toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  await page.getByRole("button", { name: "Quiz 1, high to low" }).click();
  await page.getByRole("menuitem", { name: "Sheet order" }).click();
  await page.getByRole("searchbox", { name: "Search this sheet" }).fill("Ana");
  await page.clock.runFor(500);
  await expect(page.getByText("1 of 5 rows")).toBeVisible();
  await grid.getByRole("button", { name: "Row 1 actions" }).click();
  menu = page.getByRole("menu", { name: "Row 1 actions" });
  for (const name of [/Insert row above/, /Insert row below/]) {
    const item = menu.getByRole("menuitem", { name });
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toContainText("Switch to Sheet order to insert rows.");
  }
});

test("Shift+F10 and the Menu key open the row menu at the focused cell and Escape puts focus back", async ({
  page,
}) => {
  const { grid } = await openSheet(page);
  const quiz = cell(page, 1, "c3");
  await quiz.focus();
  await page.keyboard.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "Row 2 actions" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Insert row above",
    "Insert row below",
    "Copy row",
    "Delete row",
  ]);
  await expect
    .poll(() =>
      menu.evaluate((popup) => popup.contains(document.activeElement)),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(quiz).toBeFocused();

  await page.keyboard.press("ContextMenu");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(quiz).toBeFocused();
  // The row's own ... button opens the same menu and gets focus back.
  const actions = grid.getByRole("button", { name: "Row 2 actions" });
  await actions.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(actions).toBeFocused();
});

test("right-click opens the row menu and leaves links, fields and selected text to the browser", async ({
  page,
}) => {
  const { grid } = await openSheet(page);
  await page.evaluate(() => {
    const seen = window as Window & { contextChecked?: Event[] };
    seen.contextChecked = [];
    window.addEventListener(
      "contextmenu",
      (event) => seen.contextChecked?.push(event),
      true,
    );
  });
  const defaultPrevented = () =>
    page.evaluate(
      () =>
        (window as Window & { contextChecked?: Event[] }).contextChecked?.map(
          (event) => event.defaultPrevented,
        ) ?? [],
    );
  const menu = page.getByRole("menu", { name: "Row 1 actions" });

  await cell(page, 0, "c3").click({ button: "right" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(
    grid.getByRole("button", { name: "Row 1 actions" }),
  ).toBeFocused();

  // A link keeps the browser's menu.
  await cell(page, 0, "c1").click({ button: "right" });
  await expect(menu).toHaveCount(0);

  // Selected text keeps the browser's menu.
  await cell(page, 0, "c3").evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await cell(page, 0, "c3").click({ button: "right" });
  await expect(menu).toHaveCount(0);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());

  // A field being edited keeps the browser's menu.
  await cell(page, 0, "c5").dblclick();
  await grid
    .getByRole("textbox", { name: "Notes, row 1" })
    .click({ button: "right" });
  await expect(menu).toHaveCount(0);
  await page.keyboard.press("Escape");

  expect(await defaultPrevented()).toEqual([true, false, false, false]);
});

test("Copy row copies a scrolled row's visible cells, blank for no access", async ({
  page,
}) => {
  const { grid } = await openLongSheet(page);
  const copied = await recordClipboard(page);
  const pane = await scrollToScrolledRow(page, grid);
  await cell(page, scrolledRow, "c3").click({ button: "right" });
  const menu = page.getByRole("menu", {
    name: `Row ${scrolledRow + 1} actions`,
  });
  await expect(menu).toBeVisible();
  // The menu keeps its captured row while the row scrolls out of view.
  await pane.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(
    pane.locator(`[data-cell="${scrolledRow}:c3"]`),
  ).not.toBeInViewport();
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Copy row" }).click();
  await expect.poll(copied).toBe("Student 221\t\t12\tFailed\tHello");
});

test("Copy row names the person, says it worked, and says so when the browser refuses", async ({
  page,
}) => {
  const { grid } = await openSheet(page);
  await expect(cell(page, 0, "c6")).toHaveText("Rosa Lim");
  const copied = await recordClipboard(page);
  const notices = page.getByRole("region", { name: "Status messages" });
  const copyRow = async () => {
    await grid.getByRole("button", { name: "Row 1 actions" }).click();
    await page.getByRole("menuitem", { name: "Copy row" }).click();
  };
  await copyRow();
  await expect.poll(copied).toContain("Rosa Lim");
  await expect(notices.getByText("Row copied", { exact: true })).toBeVisible();
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("refused")) },
    }),
  );
  await copyRow();
  await expect(
    notices.getByText("Could not copy the row", { exact: true }),
  ).toBeVisible();
});

test("Delete row from a scrolled row asks first, sends its captured version, and offers no Undo", async ({
  page,
}) => {
  const { api, writes, grid } = await openLongSheet(page);
  await scrollToScrolledRow(page, grid);
  await cell(page, scrolledRow, "c3").click({ button: "right" });
  const menu = page.getByRole("menu", {
    name: `Row ${scrolledRow + 1} actions`,
  });
  await menu.getByRole("menuitem", { name: "Delete row" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Delete row?" });
  await expect(confirm).toContainText(
    "Row 221 leaves this sheet for everyone who can see it. You cannot undo this.",
  );
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
  const target = api.rows[scrolledRow];
  await confirm.getByRole("button", { name: "Delete row" }).click();
  await expect
    .poll(() => writes.deletes)
    .toEqual([{ rowId: target.id, ifMatch: target.etag }]);
  await expect(
    grid.getByRole("link", { name: "Student 221", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
});

test("a skeleton row whose rows are not loaded yet ignores right-click", async ({
  page,
}) => {
  const { grid } = await openLongSheet(page);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  await page.route(
    (url) => url.pathname === `/api/worksheets/${sheetId}/rows/query`,
    async (route) => {
      const body = route.request().postDataJSON() as { offset: number };
      if (body.offset === 200 && !held) {
        held = true;
        await gate;
      }
      await route.fallback();
    },
  );
  const pane = page.locator(
    'div[role="region"][aria-label="Class roster rows"]',
  );
  await pane.evaluate(
    (element, top) => {
      element.scrollTop = top;
    },
    scrolledRow * 40 - 100,
  );
  const skeleton = pane.locator(`[data-cell="${scrolledRow}:c3"]`);
  await expect(skeleton).toBeVisible();
  await page.evaluate(() => {
    window.addEventListener(
      "contextmenu",
      (event) => {
        (window as Window & { menuEvent?: Event }).menuEvent = event;
      },
      { capture: true, once: true },
    );
  });
  await skeleton.click({ button: "right" });
  await expect(page.getByRole("menu")).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as Window & { menuEvent?: Event }).menuEvent?.defaultPrevented,
    ),
  ).toBe(false);
  release();
  await expect(
    grid.getByRole("link", { name: "Student 221", exact: true }),
  ).toBeVisible();
});

test("with Reduce motion the row menu opens and acts at once", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { writes, grid } = await openSheet(page);
  await grid.getByRole("button", { name: "Row 1 actions" }).click();
  const menu = page.getByRole("menu", { name: "Row 1 actions" });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveCSS("transition-duration", "0s");
  await menu.getByRole("menuitem", { name: "Insert row below" }).click();
  await expect
    .poll(() => writes.creates)
    .toEqual([{ after_row_id: wireSheetRow(0, {}).id }]);
});

test("a viewer's row actions open only Copy row", async ({ page }) => {
  const { grid } = await openSheet(page, "view");
  const copied = await recordClipboard(page);
  await grid.locator("tbody tr").first().hover();
  await grid.getByRole("button", { name: "Row 1 actions" }).click();
  const menu = page.getByRole("menu", { name: "Row 1 actions" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Copy row"]);
  await menu.getByRole("menuitem", { name: "Copy row" }).click();
  await expect
    .poll(async () => (await copied())?.split("\t").slice(0, 5))
    .toEqual(["Ana Cruz", "S-1", "10", "Passed", ""]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a row's ... button stays visible at 44px and opens the same menu", async ({
    page,
  }) => {
    const { writes, grid } = await openSheet(page);
    const actions = grid.getByRole("button", { name: "Row 1 actions" });
    await expect(actions).toHaveCSS("opacity", "1");
    const box = await actions.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    await actions.click();
    const menu = page.getByRole("menu", { name: "Row 1 actions" });
    await expect(menu.getByRole("menuitem")).toHaveText([
      "Insert row above",
      "Insert row below",
      "Copy row",
      "Delete row",
    ]);
    await menu.getByRole("menuitem", { name: "Insert row below" }).click();
    await expect
      .poll(() => writes.creates)
      .toEqual([{ after_row_id: wireSheetRow(0, {}).id }]);
  });

  test("a phone viewer's row ... opens only Copy row", async ({ page }) => {
    const { grid } = await openSheet(page, "view");
    const actions = grid.getByRole("button", { name: "Row 1 actions" });
    await expect(actions).toHaveCSS("opacity", "1");
    const box = await actions.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    await actions.click();
    await expect(
      page.getByRole("menu", { name: "Row 1 actions" }).getByRole("menuitem"),
    ).toHaveText(["Copy row"]);
  });
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 900 } });

  test("a sheet row's ... button is visible without hover at 1024px", async ({
    page,
  }) => {
    const { grid } = await openSheet(page);
    const actions = grid.getByRole("button", { name: "Row 1 actions" });
    await expect(actions).toHaveCSS("opacity", "1");
  });
});
