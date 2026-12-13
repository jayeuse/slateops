import {
  authMeBody,
  defaultOrganization,
  expect,
  isEventStream,
  isSystemStatusRead,
  test,
  type Page,
  type Route,
} from "./helpers/test";
import { installOpenViewEventSource } from "./helpers/openview-event-source";
import { openedSheet } from "./helpers/settled";
import { keysetPageOf, pageOf } from "../helpers/pagination";
import { emptyWireQuery } from "../helpers/query-definitions";
import { wireField, wireRecord, wireView } from "../helpers/wire";

// A module that gains a calculated field (D6, AC-3) keeps its screens: the
// Paylist table shows Take-home pay as a read-only column, the create dialog
// and the Edit form do not offer it, and editing Salary sends only stored
// values. The response's `calculated` values update the row without another
// read of the list.

const userId = "00000000-0000-4000-8000-000000000e01";
const departmentId = "00000000-0000-4000-8000-000000000e02";
const moduleId = "00000000-0000-4000-8000-000000000e03";
const viewId = "00000000-0000-4000-8000-000000000e04";
const recordId = "00000000-0000-4000-8000-000000000e05";
const employeeId = "00000000-0000-4000-8000-000000000e11";
const salaryId = "00000000-0000-4000-8000-000000000e12";
const taxId = "00000000-0000-4000-8000-000000000e13";
const takeHomeId = "00000000-0000-4000-8000-000000000e14";
const createdId = "00000000-0000-4000-8000-000000000e15";

const fields = [
  wireField({
    id: employeeId,
    module_id: moduleId,
    name: "Employee",
    type: "text",
    required: true,
    position: 0,
  }),
  wireField({
    id: salaryId,
    module_id: moduleId,
    name: "Salary",
    type: "number",
    position: 1,
  }),
  wireField({
    id: taxId,
    module_id: moduleId,
    name: "Tax",
    type: "number",
    position: 2,
  }),
  wireField({
    id: takeHomeId,
    module_id: moduleId,
    name: "Take-home pay",
    type: "calculated",
    position: 3,
    config: {
      expression: "{Salary} - {Tax}",
      kind: "formula",
      result_type: "decimal",
      repair: null,
    },
    added_by_department_id: departmentId,
  }),
];
const columnIds = [employeeId, salaryId, taxId, takeHomeId];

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

async function installCalculatedApi(page: Page) {
  await installOpenViewEventSource(page);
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

  const view = wireView({
    id: viewId,
    module_id: moduleId,
    name: "All paylists",
    is_default: true,
    definition: emptyWireQuery({
      columns: [
        { field_id: employeeId, expected_type: "text" },
        { field_id: salaryId, expected_type: "number" },
        { field_id: taxId, expected_type: "number" },
        { field_id: takeHomeId, expected_type: "calculated" },
      ],
    }),
    presentation: {
      version: 1,
      layout: "table",
      column_field_ids: columnIds,
      pinned_field_ids: [],
      density: "comfortable",
      wrap: false,
      card_size: "comfortable",
      primary_field_id: employeeId,
      secondary_field_id: null,
      group_by_field_id: null,
    },
    created_at: "2026-12-06T08:00:00Z",
    updated_at: "2026-12-06T08:00:00Z",
  });

  await page.route("**/api/**", async (route: Route) => {
    if (isEventStream(route) || isSystemStatusRead(route))
      return route.fallback();
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (url.pathname === "/api/auth/session")
      return route.fulfill({
        json: {
          authenticated: true,
          user_id: userId,
          organization_id: defaultOrganization.org_id,
          setup_required: false,
          default_organization_blocked: null,
        },
      });
    if (url.pathname === "/api/auth/me")
      return route.fulfill({
        json: authMeBody({
          id: userId,
          role: "admin",
          access: [],
          default_organization_blocked: null,
        }),
      });
    if (url.pathname === "/api/departments")
      return route.fulfill({
        json: pageOf(
          [
            {
              id: departmentId,
              department_name: "Payroll",
              created_at: "2026-12-06T08:00:00Z",
              updated_at: "2026-12-06T08:00:00Z",
              deleted_at: null,
              is_deleted: false,
              performed_by: userId,
            },
          ],
          { limit: 100 },
        ),
      });
    if (url.pathname === `/api/modules/${moduleId}`)
      return route.fulfill({
        json: {
          id: moduleId,
          module_name: "Paylist",
          department_id: departmentId,
          title_field_id: employeeId,
          is_deleted: false,
        },
      });
    if (url.pathname === "/api/views/data-sources")
      return route.fulfill({
        json: pageOf(
          [
            {
              id: moduleId,
              name: "Paylist",
              department_id: departmentId,
              title_field_id: employeeId,
            },
          ],
          { limit: 100 },
        ),
      });
    if (url.pathname === `/api/views/data-sources/${moduleId}/fields`)
      return route.fulfill({ json: pageOf(fields, { limit: 100 }) });
    if (url.pathname === "/api/views" && method === "GET")
      return route.fulfill({ json: pageOf([view], { limit: 100 }) });
    if (url.pathname === `/api/views/${viewId}` && method === "GET")
      return route.fulfill({ json: view });
    if (url.pathname === "/api/fields")
      return route.fulfill({ json: pageOf([], { limit: 100 }) });
    if (url.pathname === "/api/relationships" && method === "GET")
      return route.fulfill({
        json: keysetPageOf([], { limit: 100, offset: 0, total: 0 }),
      });
    if (url.pathname === "/api/records/aggregate-query" && method === "POST")
      return route.fulfill({ json: pageOf([], { limit: 100 }) });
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
  const api = await installCalculatedApi(page);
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
  const api = await installCalculatedApi(page);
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
