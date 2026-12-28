import { expect, test, type Page, type Route } from "./helpers/test";
import {
  calculatedFieldIds,
  installCalculatedFieldsApi,
} from "./helpers/openview-calculated-fields-api";
import { openedSheet } from "./helpers/settled";
import { pageOf } from "../helpers/pagination";
import { wireRecord } from "../helpers/wire";

// A module that gains a calculated field (D6, AC-3) keeps its screens: the
// Paylist table shows Take-home pay as a read-only column, the create dialog
// and the Edit form do not offer it, and editing Salary sends only stored
// values. The response's `calculated` values update the row without another
// read of the list.

const {
  user: userId,
  module: moduleId,
  view: viewId,
  record: recordId,
  employee: employeeId,
  salary: salaryId,
  tax: taxId,
  takeHome: takeHomeId,
  created: createdId,
} = calculatedFieldIds;

const columnIds: string[] = [employeeId, salaryId, taxId, takeHomeId];

type Stored = {
  data: Record<string, unknown>;
  updated_at: string;
};

/** Take-home pay as the server stores it: a canonical decimal string. */
function takeHome(data: Record<string, unknown>): string {
  return String(Number(data[salaryId] ?? 0) - Number(data[taxId] ?? 0));
}

function wire(id: string, stored: Stored, keys?: readonly string[]) {
  const data = keys
    ? Object.fromEntries(
        Object.entries(stored.data).filter(([key]) => keys.includes(key)),
      )
    : stored.data;
  return wireRecord({
    id,
    module_id: moduleId,
    data,
    calculated: { [takeHomeId]: takeHome(stored.data) },
    guard_warnings: [],
    created_at: "2026-12-06T08:00:00Z",
    updated_at: stored.updated_at,
    performed_by: userId,
  });
}

type Write = { data: Record<string, unknown> };

/** The shared Paylist module, with records that this journey can change. */
async function installPaylist(page: Page) {
  await installCalculatedFieldsApi(page, {
    calculated: [{ id: takeHomeId, name: "Take-home pay", position: 3 }],
  });
  let revision = 0;
  const nextRevision = () => {
    revision += 1;
    return `2026-12-06T09:${String(revision).padStart(2, "0")}:00Z`;
  };
  const state = {
    records: new Map<string, Stored>([
      [
        recordId,
        {
          data: {
            [employeeId]: "Lina Ford",
            [salaryId]: 23000,
            [taxId]: 5250,
          },
          updated_at: "2026-12-06T08:00:00Z",
        },
      ],
    ]),
    creates: [] as { module_id: string; data: Record<string, unknown> }[],
    writes: [] as Write[],
    /** The records reads the list issued. */
    queries: 0,
    /** Holds the next records read until the test releases it. */
    hold: null as Promise<void> | null,
  };

  await page.route("**/api/records**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (url.pathname === "/api/records/aggregate-query")
      return route.fallback();
    if (url.pathname === "/api/records/query" && method === "POST") {
      state.queries += 1;
      if (state.hold) {
        const held = state.hold;
        state.hold = null;
        await held;
      }
      const body = request.postDataJSON() as {
        definition: { search: string | null };
        limit: number;
        offset: number;
      };
      const search = body.definition.search;
      const listed = [...state.records.entries()].filter(([id]) =>
        search ? id === search : true,
      );
      return route.fulfill({
        json: pageOf(
          listed.map(([id, stored]) => wire(id, stored, columnIds)),
          {
            limit: body.limit,
            offset: body.offset,
            total: listed.length,
          },
        ),
      });
    }
    if (url.pathname === "/api/records" && method === "POST") {
      const body = request.postDataJSON() as {
        module_id: string;
        data: Record<string, unknown>;
      };
      state.creates.push(body);
      state.records.set(createdId, {
        data: body.data,
        updated_at: nextRevision(),
      });
      return route.fulfill({
        status: 201,
        json: wire(createdId, state.records.get(createdId) as Stored),
      });
    }
    const single = /^\/api\/records\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (single) {
      const stored = state.records.get(single[1]);
      if (!stored)
        return route.fulfill({ status: 404, json: { detail: "Not found" } });
      if (method === "GET")
        return route.fulfill({ json: wire(single[1], stored) });
      if (method === "PATCH") {
        const body = request.postDataJSON() as {
          data: Record<string, unknown>;
        };
        state.writes.push({ data: body.data });
        state.records.set(single[1], {
          data: body.data,
          updated_at: nextRevision(),
        });
        return route.fulfill({
          json: wire(single[1], state.records.get(single[1]) as Stored),
        });
      }
    }
    // The explanation read stays unanswered: this journey proves the value that
    // the record itself carries.
    return route.fulfill({ status: 404, json: { detail: "Not found" } });
  });

  return {
    state,
    /** Holds the next records read; the returned function lets it answer. */
    holdNextQuery() {
      let release!: () => void;
      state.hold = new Promise<void>((done) => {
        release = done;
      });
      return release;
    },
  };
}

const listUrl = `/openview?section=views&module=${moduleId}&view=${viewId}`;
const recordUrl = `${listUrl}&record=${recordId}`;

/** The column index of a header name, so a moved column keeps its cell. */
async function columnOf(page: Page, name: string): Promise<number> {
  const headers = await page.getByRole("columnheader").allInnerTexts();
  expect(headers).toContain(name);
  return headers.indexOf(name);
}

const recordRow = (page: Page) =>
  page.getByRole("row").filter({ hasText: "Lina Ford" });

test("AC-3/D6 a calculated column shows its value read-only, and New record offers no input for it", async ({
  page,
}) => {
  const api = await installPaylist(page);
  await page.goto(listUrl);
  await expect(recordRow(page)).toBeVisible();

  const column = await columnOf(page, "Take-home pay");
  await expect(recordRow(page).getByRole("cell").nth(column)).toHaveText(
    "17750",
  );
  await expect(
    recordRow(page).getByRole("cell").nth(column).getByRole("textbox"),
  ).toHaveCount(0);
  await expect(
    recordRow(page).getByRole("cell").nth(column).getByRole("combobox"),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "New record" }).click();
  const dialog = page.getByRole("dialog", { name: "New record" });
  await expect(
    dialog.getByRole("textbox", { name: /^Employee/ }),
  ).toBeVisible();
  await expect(dialog.getByText("Take-home pay")).toHaveCount(0);

  await dialog.getByRole("textbox", { name: /^Employee/ }).fill("Pia Nord");
  await dialog
    .getByRole("spinbutton", { name: "Salary", exact: true })
    .fill("18000");
  await dialog
    .getByRole("button", { name: "Create Paylist record", exact: true })
    .click();
  await expect.poll(() => api.state.creates.length).toBe(1);
  const data = api.state.creates[0]?.data ?? {};
  expect(data).toEqual({ [employeeId]: "Pia Nord", [salaryId]: 18000 });
  expect(Object.keys(data)).not.toContain(takeHomeId);
});

test("AC-3/D6 Details shows Take-home pay as a value, Edit offers no input for it, and a Salary save sends stored keys only and updates the cell from the write response", async ({
  page,
}) => {
  const api = await installPaylist(page);
  await page.goto(recordUrl);
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Record details" }),
  );
  await expect(sheet.getByRole("tab", { name: "Details" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // The Details row reads the value and has no control.
  const detailsRow = sheet
    .locator("dl > div")
    .filter({ hasText: "Take-home pay" });
  await expect(detailsRow.locator("dd")).toHaveText("17750");
  await expect(detailsRow.getByRole("textbox")).toHaveCount(0);
  await expect(detailsRow.getByRole("combobox")).toHaveCount(0);

  await sheet.getByRole("button", { name: "Edit record" }).click();
  const salary = sheet.getByRole("spinbutton", { name: "Salary", exact: true });
  await expect(salary).toHaveValue("23000");
  await expect(sheet.getByText("Take-home pay")).toHaveCount(0);

  // Edit mode moves the focus to the first field once it renders; wait for
  // that before typing, so the value goes into Salary.
  await expect(sheet.getByLabel("Employee")).toBeFocused();
  await salary.fill("20000");
  const release = api.holdNextQuery();
  await sheet.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => api.state.writes.length).toBe(1);
  expect(api.state.writes[0]?.data).toEqual({
    [employeeId]: "Lina Ford",
    [salaryId]: 20000,
    [taxId]: 5250,
  });
  expect(Object.keys(api.state.writes[0]?.data ?? {})).not.toContain(
    takeHomeId,
  );

  // The write response's calculated value reaches the record while the next read is held.
  await expect(
    sheet
      .locator("dl > div")
      .filter({ hasText: "Take-home pay" })
      .locator("dd"),
  ).toHaveText("14750");
  release();
});
