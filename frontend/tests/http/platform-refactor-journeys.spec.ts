import {
  expect,
  heldResponse,
  signedInAs,
  signedOut,
  test,
  type Locator,
  type Page,
  type Route,
  serverBanner,
} from "./helpers/test";
import { pageOf } from "../helpers/pagination";
import { wireView } from "../helpers/wire";
import { openedSheet } from "./helpers/settled";
const MODULE = "10000000-0000-4000-8000-000000000001";
const TITLE = "20000000-0000-4000-8000-000000000001";
const QUANTITY = "20000000-0000-4000-8000-000000000002";
const ENABLED = "20000000-0000-4000-8000-000000000003";
const VIEW = "30000000-0000-4000-8000-000000000001";
const BOARD = "40000000-0000-4000-8000-000000000001";
const DIGEST = "a".repeat(64);
const uuid = (n: number) =>
  `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
function list<T>(items: T[], total = items.length, offset = 0, limit = 100) {
  return pageOf(items, { limit, offset, total });
}
const definition = {
  version: 1,
  logic: "and",
  columns: [{ field_id: TITLE, expected_type: "text" }],
  filters: [
    {
      field_id: ENABLED,
      expected_type: "boolean",
      operator: "eq",
      value: true,
    },
  ],
  sort: [],
  search: null,
  search_fields: [],
  deleted: "exclude",
};
async function catalog(page: Page) {
  await page.route("**/api/views/data-sources?*", (r) =>
    r.fulfill({
      json: list([
        {
          id: MODULE,
          name: "Maintenance",
          department_id: BOARD,
          title_field_id: TITLE,
        },
      ]),
    }),
  );
  await page.route(`**/api/views/data-sources/${MODULE}/fields?*`, (r) =>
    r.fulfill({
      json: list(
        [
          { id: TITLE, name: "Title", type: "text", required: true },
          { id: QUANTITY, name: "Quantity", type: "int", required: false },
          { id: ENABLED, name: "Enabled", type: "boolean", required: false },
        ].map((f, position) => ({
          ...f,
          module_id: MODULE,
          position,
          config: {},
        })),
      ),
    }),
  );
  await page.route("**/api/views?*", (r) =>
    r.fulfill({
      json: list([
        wireView({
          id: VIEW,
          module_id: MODULE,
          name: "Enabled jobs",
          definition,
          presentation: {
            version: 1,
            layout: "table",
            column_field_ids: [TITLE],
            pinned_field_ids: [],
            density: "comfortable",
            wrap: false,
            card_size: "comfortable",
            primary_field_id: null,
            secondary_field_id: null,
            group_by_field_id: null,
          },
          created_at: "2026-10-01T00:00:00Z",
          updated_at: "2026-10-01T00:00:00Z",
        }),
      ]),
    }),
  );
}
type ImportRequest = {
  mode: "preview" | "import";
  module_id: string;
  headers: string[];
  mapping: { column_index: number; field_id: string }[];
  rows: { row_number: number; cells: string[] }[];
  defaults: Record<string, unknown>;
  schema_digest: string | null;
};
function importResult(body: ImportRequest) {
  const rows = body.rows.map((row) => {
    const invalid = row.cells[1] === "bad";
    return {
      row_number: row.row_number,
      status: invalid
        ? "invalid"
        : body.mode === "preview"
          ? "valid"
          : "created",
      record_id:
        !invalid && body.mode === "import" ? uuid(row.row_number) : null,
      data: invalid
        ? {}
        : {
            [TITLE]: row.cells[0],
            ...(body.mapping.some((item) => item.field_id === QUANTITY)
              ? { [QUANTITY]: Number(row.cells[1]) }
              : {}),
            ...body.defaults,
          },
      errors: invalid
        ? [
            {
              code: "invalid_field_value",
              message: "Integer must be a whole base-10 number",
              field_id: QUANTITY,
              column_index: 1,
            },
          ]
        : [],
    };
  });
  const invalid = rows.filter((r) => r.status === "invalid").length;
  return {
    mode: body.mode,
    schema_digest: DIGEST,
    rows,
    valid_count: rows.length - invalid,
    invalid_count: invalid,
    created_count: body.mode === "import" ? rows.length - invalid : 0,
  };
}
async function upload(page: Page, csv: string) {
  await page.goto("/platform?section=import-export");
  await selectCsv(page, csv);
}

async function selectCsv(page: Page, csv: string) {
  await page.getByLabel("Import module", { exact: true }).selectOption(MODULE);
  await page.getByLabel("CSV file", { exact: true }).setInputFiles({
    name: "maintenance.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page
    .getByLabel("Map column 1 · Title", { exact: true })
    .selectOption(TITLE);
  await page
    .getByLabel("Map column 2 · Quantity", { exact: true })
    .selectOption(QUANTITY);
}
test("UF-C4.5 Search queries six kinds, pages within cards and uses typed destinations", async ({
  page,
}) => {
  await signedInAs(page, {
    id: "00000000-0000-4000-8000-000000000001",
    role: "member",
    access: [{ department_id: BOARD, module_id: MODULE, level: "read" }],
  });
  const requests: URLSearchParams[] = [];
  await page.route("**/api/search?*", (r) => {
    const p = new URL(r.request().url()).searchParams;
    requests.push(p);
    const kind = p.get("kind");
    const offset = Number(p.get("offset"));
    const limit = Number(p.get("limit"));
    // Records hold forty hits; People hold one result that cannot open and
    // one that can.
    const total = kind === "record" ? 40 : kind === "person" ? 2 : 1;
    const count =
      kind === "person" && offset > 0
        ? 0
        : Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, i) => {
      const n = offset + i + 1;
      return {
        kind,
        id: uuid(n),
        title: `${kind} match ${n}`,
        context_label: kind === "person" ? "reader" : "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: kind === "post" || kind === "event" ? BOARD : null,
        department_id: kind === "file" ? BOARD : null,
        can_open: kind !== "person" || n === 2,
      };
    });
    return r.fulfill({ json: list(items, total, offset, limit) });
  });
  const messages: URLSearchParams[] = [];
  await page.route("**/api/comms/search?*", (r) => {
    const p = new URL(r.request().url()).searchParams;
    messages.push(p);
    return r.fulfill({
      json: list(
        [
          {
            message_id: uuid(41),
            conversation_id: uuid(42),
            conversation_name: "maintenance-desk",
            seq: 3,
            author_id: "00000000-0000-4000-8000-000000000001",
            author_name: "Pump author",
            avatar_url: null,
            created_at: "2026-11-10T09:00:00Z",
            excerpt: "the pump is fixed",
            matches: [{ start: 4, end: 8 }],
            parent_id: null,
          },
        ],
        1,
        0,
        Number(p.get("limit")),
      ),
    });
  });
  await page.goto("/platform?section=search");
  await page.getByRole("searchbox", { name: "Search workspace" }).fill("pump");
  await expect(
    page.getByRole("link", { name: "record match 1 Maintenance", exact: true }),
  ).toHaveAttribute(
    "href",
    `/openview?section=views&module=${MODULE}&record=${uuid(1)}`,
  );
  await expect(
    page.getByRole("link", { name: /post match 1/ }),
  ).toHaveAttribute(
    "href",
    `/boards?board=${BOARD}&section=posts&post=${uuid(1)}`,
  );
  await expect(
    page.getByRole("link", { name: /event match 1/ }),
  ).toHaveAttribute(
    "href",
    `/boards?board=${BOARD}&section=calendar&event=${uuid(1)}`,
  );
  await expect(page.getByText("person match 1", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /person match 1/ })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("link", { name: "Open person match 2", exact: true }),
  ).toHaveAttribute("href", `/access?view=people&user=${uuid(2)}`);
  await expect(
    page.getByRole("link", { name: /file match 1/ }),
  ).toHaveAttribute(
    "href",
    `/platform?section=files&department=${BOARD}&search=file%20match%201`,
  );
  await expect(
    page.getByRole("link", { name: /the pump is fixed/ }),
  ).toHaveAttribute(
    "href",
    `/comms?conversation=${uuid(42)}&message=${uuid(41)}`,
  );
  expect(
    messages.some((p) => p.get("q") === "pump" && p.get("limit") === "25"),
  ).toBe(true);
  for (const kind of ["record", "person", "post", "event", "file"])
    expect(
      requests.some(
        (p) =>
          p.get("kind") === kind &&
          p.get("search") === "pump" &&
          p.get("limit") === "25",
      ),
    ).toBe(true);
  const records = page.getByRole("region", { name: "Records search results" });
  await expect(
    records.getByRole("button", { name: "Load more", exact: true }),
  ).toBeVisible();
  await records.getByRole("button", { name: "Load more", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(
    records.getByRole("link", { name: /record match 40/ }),
  ).toBeVisible();
  await expect(records.getByText("40 results", { exact: true })).toBeVisible();
  // The six cards are the six kinds; there is no Conversations card.
  await expect(
    page.getByRole("region", { name: /search results$/ }),
  ).toHaveCount(6);
  await expect(
    page.getByRole("region", { name: "Conversations search results" }),
  ).toHaveCount(0);
});
test("Administrator people results open the existing People destination and empty groups stay truthful", async ({
  page,
}) => {
  await page.route("**/api/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind");
    return route.fulfill({
      json: list(
        kind === "person"
          ? [
              {
                kind: "person",
                id: uuid(1),
                title: "Pump operator",
                context_label: "operator",
                module_id: null,
                board_id: null,
                department_id: null,
                can_open: true,
              },
            ]
          : [],
        kind === "person" ? 1 : 0,
        0,
        Number(parameters.get("limit")),
      ),
    });
  });
  await page.goto("/platform?section=search");
  await page
    .getByRole("searchbox", { name: "Search workspace" })
    .fill("operator");
  await expect(
    page.getByRole("link", { name: "Open Pump operator", exact: true }),
  ).toHaveAttribute("href", `/access?view=people&user=${uuid(1)}`);
  await expect(
    page.getByRole("region", { name: "Records search results" }),
  ).toContainText("No matching records.");
});

test("Search loads each result group on its own and restores loaded rows and scroll on Back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signedInAs(page, {
    id: "00000000-0000-4000-8000-000000000001",
    role: "admin",
  });
  const held = heldResponse();
  const reads: {
    kind: string;
    offset: number;
    limit: number;
    search: string;
  }[] = [];
  await page.route("**/api/search?*", async (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind") ?? "";
    const search = parameters.get("search") ?? "";
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    reads.push({ kind, offset, limit, search });
    if (kind === "record" && search === "alpha" && offset === 20) {
      held.enter();
      await held.released;
    }
    const total =
      (kind === "record" || kind === "file") &&
      (search === "alpha" || search === "beta")
        ? 40
        : 0;
    const count = Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, index) => {
      const n = offset + index + 1;
      return {
        kind,
        id: uuid((kind === "record" ? 0 : 800) + n),
        title: `${search} ${kind} hit ${n}`,
        context_label: "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: null,
        department_id: kind === "file" ? BOARD : null,
        can_open: true,
      };
    });
    await route.fulfill({ json: list(items, total, offset, limit) });
  });
  await page.route("**/api/comms/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: list([], 0, 0, Number(parameters.get("limit"))),
    });
  });
  await page.goto("/platform?section=search&q=alpha");
  const records = page.getByRole("region", { name: "Records search results" });
  const files = page.getByRole("region", { name: "Files search results" });
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  await expect(
    files.getByRole("link", { name: /alpha file hit 1 / }),
  ).toBeVisible();
  const scroller = records.locator('[data-slot="search-section-scroll"]');
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await held.entered;
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  await expect(
    records.getByRole("link", { name: /alpha record hit 26 / }),
  ).toHaveCount(0);
  await expect(
    files.getByRole("link", { name: /alpha file hit 1 / }),
  ).toBeVisible();
  expect(
    reads
      .filter((read) => read.kind === "file")
      .every((read) => read.offset === 0),
  ).toBe(true);
  held.release();
  await expect(
    records.getByRole("link", { name: /alpha record hit 40 / }),
  ).toBeVisible();
  await expect(
    records.getByRole("link", { name: /alpha record hit 26 / }),
  ).toBeVisible();
  expect(reads).toContainEqual({
    kind: "record",
    offset: 20,
    limit: 25,
    search: "alpha",
  });
  const savedScroll = await scroller.evaluate((element) => element.scrollTop);
  expect(savedScroll).toBeGreaterThan(0);
  await files.getByRole("link", { name: /alpha file hit 1 / }).click();
  await expect(page).toHaveURL(/section=files/);
  await page.goBack();
  await expect(
    records.getByRole("link", { name: /alpha record hit 40 / }),
  ).toBeVisible();
  await expect
    .poll(() =>
      records
        .locator('[data-slot="search-section-scroll"]')
        .evaluate((element) => element.scrollTop),
    )
    .toBe(savedScroll);
  // New words reset the group to the top and drop the earlier rows.
  await page.getByRole("searchbox", { name: "Search workspace" }).fill("beta");
  await expect
    .poll(() =>
      reads.some(
        (read) =>
          read.search === "beta" && read.kind === "record" && read.offset === 0,
      ),
    )
    .toBe(true);
  await expect(
    records.getByRole("link", { name: /beta record hit 1 / }),
  ).toBeVisible();
  await expect(
    records.getByRole("link", { name: /alpha record hit 40 / }),
  ).toHaveCount(0);
  await expect
    .poll(() =>
      records
        .locator('[data-slot="search-section-scroll"]')
        .evaluate((element) => element.scrollTop),
    )
    .toBe(0);
});

test("Search keeps loaded rows on a failed continuation and Try again appends the next page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let fail = true;
  await page.route("**/api/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind") ?? "";
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    if (kind === "record" && offset === 20 && fail)
      return route.fulfill({
        status: 503,
        json: { detail: "Backend unavailable" },
      });
    const total = kind === "record" ? 40 : 0;
    const count = Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, index) => {
      const n = offset + index + 1;
      return {
        kind,
        id: uuid(900 + n),
        title: `alpha record hit ${n}`,
        context_label: "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: null,
        department_id: null,
        can_open: true,
      };
    });
    return route.fulfill({ json: list(items, total, offset, limit) });
  });
  await page.route("**/api/comms/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: list([], 0, 0, Number(parameters.get("limit"))),
    });
  });
  await page.goto("/platform?section=search&q=alpha");
  const records = page.getByRole("region", { name: "Records search results" });
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  const scroller = records.locator('[data-slot="search-section-scroll"]');
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const alert = records.getByRole("alert").filter({
    hasText: "More results could not be loaded.",
  });
  await expect(alert).toBeVisible();
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  fail = false;
  const retry = alert.getByRole("button", { name: "Try again", exact: true });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(alert).toHaveCount(0);
  await expect(
    records.getByRole("link", { name: /alpha record hit 40 / }),
  ).toBeVisible();
  await expect(
    records.getByRole("link", { name: /alpha record hit 26 / }),
  ).toBeFocused();
});

test("Search clears cached rows when another search's cold first page returns 403", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let refuse = false;
  let holdAlphaReturn: ReturnType<typeof heldResponse> | null = null;
  await page.route("**/api/search?*", async (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind") ?? "";
    const word = parameters.get("search") ?? "";
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    if (holdAlphaReturn && kind === "record" && word === "alpha") {
      holdAlphaReturn.enter();
      await holdAlphaReturn.released;
    }
    if (kind === "record" && refuse)
      return route.fulfill({
        status: 403,
        json: { detail: "Forbidden" },
      });
    const total = kind === "record" ? 10 : kind === "file" ? 1 : 0;
    const count = Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, index) => {
      const n = offset + index + 1;
      return {
        kind,
        id: uuid(
          (word === "beta" ? 500 : 0) + (kind === "record" ? 0 : 950) + n,
        ),
        title: `${word} ${kind} hit ${n}`,
        context_label: "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: null,
        department_id: kind === "file" ? BOARD : null,
        can_open: true,
      };
    });
    return route.fulfill({ json: list(items, total, offset, limit) });
  });
  await page.route("**/api/comms/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: list([], 0, 0, Number(parameters.get("limit"))),
    });
  });
  await page.goto("/platform?section=search&q=alpha");
  const records = page.getByRole("region", { name: "Records search results" });
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  const field = page.getByRole("searchbox", { name: "Search workspace" });
  refuse = true;
  await field.fill("beta");
  await expect(records.getByRole("alert")).toContainText(
    "Records could not be searched.",
  );
  holdAlphaReturn = heldResponse();
  await field.fill("alpha");
  await holdAlphaReturn.entered;
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toHaveCount(0);
  await expect(
    page
      .getByRole("region", { name: "Files search results" })
      .getByRole("link", { name: /alpha file hit 1 / }),
  ).toBeVisible();
  holdAlphaReturn.release();
});

test("Search clears cached rows when another search's cold first page returns 401", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signedInAs(page, {
    id: "00000000-0000-4000-8000-000000000001",
    role: "admin",
  });
  let refuse = false;
  await page.route("**/api/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind") ?? "";
    const word = parameters.get("search") ?? "";
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    if (kind === "record" && refuse)
      return route.fulfill({
        status: 401,
        json: { detail: "Unauthorized" },
      });
    const total = kind === "record" ? 10 : kind === "file" ? 1 : 0;
    const count = Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, index) => {
      const n = offset + index + 1;
      return {
        kind,
        id: uuid(
          (word === "beta" ? 500 : 0) + (kind === "record" ? 0 : 950) + n,
        ),
        title: `${word} ${kind} hit ${n}`,
        context_label: "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: null,
        department_id: kind === "file" ? BOARD : null,
        can_open: true,
      };
    });
    return route.fulfill({ json: list(items, total, offset, limit) });
  });
  await page.route("**/api/comms/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: list([], 0, 0, Number(parameters.get("limit"))),
    });
  });
  await page.goto("/platform?section=search&q=alpha");
  const records = page.getByRole("region", { name: "Records search results" });
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  const field = page.getByRole("searchbox", { name: "Search workspace" });
  refuse = true;
  // The session ended too; a sign-in page with a live session sends the person home.
  await signedOut(page);
  await field.fill("beta");
  await expect(page).toHaveURL(/\/login$/);
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toHaveCount(0);
});

test("Search clears every loaded row when a later result page loses access", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let refuse = false;
  const alphaRecordReads: number[] = [];
  await page.route("**/api/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind") ?? "";
    const word = parameters.get("search") ?? "";
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    if (kind === "record" && word === "alpha") alphaRecordReads.push(offset);
    if (kind === "record" && refuse)
      return route.fulfill({
        status: 403,
        json: { detail: "Private denial canary" },
      });
    const total = kind === "record" ? 40 : kind === "file" ? 1 : 0;
    const count = Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, index) => {
      const n = offset + index + 1;
      return {
        kind,
        id: uuid(
          (word === "beta" ? 500 : 0) + (kind === "record" ? 0 : 950) + n,
        ),
        title: `${word} ${kind} hit ${n}`,
        context_label: "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: null,
        department_id: kind === "file" ? BOARD : null,
        can_open: true,
      };
    });
    return route.fulfill({ json: list(items, total, offset, limit) });
  });
  await page.route("**/api/comms/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: list([], 0, 0, Number(parameters.get("limit"))),
    });
  });
  await page.goto("/platform?section=search&q=alpha");
  const records = page.getByRole("region", { name: "Records search results" });
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  const field = page.getByRole("searchbox", { name: "Search workspace" });
  await field.fill("beta");
  await expect(
    records.getByRole("link", { name: /beta record hit 1 / }),
  ).toBeVisible();
  refuse = true;
  const scroller = records.locator('[data-slot="search-section-scroll"]');
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(records.getByRole("alert")).toContainText(
    "Records could not be searched.",
  );
  await expect(
    records.getByRole("link", { name: /beta record hit 1 / }),
  ).toHaveCount(0);
  await expect(records).not.toContainText("Private denial canary");
  await expect(
    page
      .getByRole("region", { name: "Files search results" })
      .getByRole("link", { name: /beta file hit 1 / }),
  ).toBeVisible();

  // Switching back to the earlier cached word must not show old rows and must
  // send a fresh read for that kind.
  const alphaReadsBefore = alphaRecordReads.length;
  await field.fill("alpha");
  await expect
    .poll(() => alphaRecordReads.length)
    .toBeGreaterThan(alphaReadsBefore);
  await expect(records.getByRole("alert")).toContainText(
    "Records could not be searched.",
  );
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toHaveCount(0);
  await expect(
    page
      .getByRole("region", { name: "Files search results" })
      .getByRole("link", { name: /alpha file hit 1 / }),
  ).toBeVisible();

  refuse = false;
  await records.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  await expect(records.getByRole("alert")).toHaveCount(0);
});

test("Search 401 leaves for sign-in and clears every cached search kind across words", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signedInAs(page, {
    id: "00000000-0000-4000-8000-000000000001",
    role: "admin",
  });
  let refuse = false;
  await page.route("**/api/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind") ?? "";
    const word = parameters.get("search") ?? "";
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    if (refuse)
      return route.fulfill({
        status: 401,
        json: { detail: "Unauthorized" },
      });
    const total = kind === "record" ? 40 : kind === "file" ? 1 : 0;
    const count = Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, index) => {
      const n = offset + index + 1;
      return {
        kind,
        id: uuid(
          (word === "beta" ? 500 : 0) + (kind === "record" ? 0 : 950) + n,
        ),
        title: `${word} ${kind} hit ${n}`,
        context_label: "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: null,
        department_id: kind === "file" ? BOARD : null,
        can_open: true,
      };
    });
    return route.fulfill({ json: list(items, total, offset, limit) });
  });
  await page.route("**/api/comms/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const word = parameters.get("q") ?? "";
    if (refuse)
      return route.fulfill({
        status: 401,
        json: { detail: "Unauthorized" },
      });
    return route.fulfill({
      json: list(
        [
          {
            message_id: uuid(991),
            conversation_id: uuid(992),
            conversation_name: "sales",
            seq: 1,
            author_id: uuid(993),
            author_name: "Ana",
            avatar_url: null,
            created_at: "2026-11-10T09:00:00Z",
            excerpt: `${word} message hit 1`,
            matches: [],
            parent_id: null,
          },
        ],
        1,
        0,
        Number(parameters.get("limit")),
      ),
    });
  });
  await page.goto("/platform?section=search&q=alpha");
  const records = page.getByRole("region", { name: "Records search results" });
  const files = page.getByRole("region", { name: "Files search results" });
  const messages = page.getByRole("region", {
    name: "Messages search results",
  });
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  await expect(
    files.getByRole("link", { name: /alpha file hit 1 / }),
  ).toBeVisible();
  await expect(
    messages.getByRole("link", { name: /alpha message hit 1/ }),
  ).toBeVisible();

  const field = page.getByRole("searchbox", { name: "Search workspace" });
  await field.fill("beta");
  await expect(
    records.getByRole("link", { name: /beta record hit 1 / }),
  ).toBeVisible();
  refuse = true;
  await signedOut(page);
  await records
    .locator('[data-slot="search-section-scroll"]')
    .evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
  await expect(page).toHaveURL(/\/login$/);
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toHaveCount(0);
  await expect(
    files.getByRole("link", { name: /alpha file hit 1 / }),
  ).toHaveCount(0);
  await expect(
    messages.getByRole("link", { name: /alpha message hit 1/ }),
  ).toHaveCount(0);
});

test("Search on a phone keeps a Load more button for each result group", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const reads: { kind: string; offset: number }[] = [];
  await page.route("**/api/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind") ?? "";
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    reads.push({ kind, offset });
    const total = kind === "record" || kind === "file" ? 40 : 0;
    const count = Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, index) => {
      const n = offset + index + 1;
      return {
        kind,
        id: uuid((kind === "record" ? 0 : 700) + n),
        title: `alpha ${kind} hit ${n}`,
        context_label: "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: null,
        department_id: kind === "file" ? BOARD : null,
        can_open: true,
      };
    });
    return route.fulfill({ json: list(items, total, offset, limit) });
  });
  await page.route("**/api/comms/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: list([], 0, 0, Number(parameters.get("limit"))),
    });
  });
  await page.goto("/platform?section=search&q=alpha");
  const records = page.getByRole("region", { name: "Records search results" });
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
  );
  expect(reads.some((read) => read.offset === 20)).toBe(false);
  const loadMore = records.getByRole("button", {
    name: "Load more",
    exact: true,
  });
  await expect(loadMore).toBeVisible();
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect(
    records.getByRole("link", { name: /alpha record hit 40 / }),
  ).toBeVisible();
  expect(reads).toContainEqual({ kind: "record", offset: 20 });
});

test("Search on a phone restores loaded rows and scroll position on Back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signedInAs(page, {
    id: "00000000-0000-4000-8000-000000000001",
    role: "admin",
  });
  await page.route("**/api/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind") ?? "";
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    const total = kind === "record" ? 40 : kind === "file" ? 1 : 0;
    const count = Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, index) => {
      const n = offset + index + 1;
      return {
        kind,
        id: uuid((kind === "record" ? 0 : 800) + n),
        title: `alpha ${kind} hit ${n}`,
        context_label: "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: null,
        department_id: kind === "file" ? BOARD : null,
        can_open: true,
      };
    });
    return route.fulfill({ json: list(items, total, offset, limit) });
  });
  await page.route("**/api/comms/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: list([], 0, 0, Number(parameters.get("limit"))),
    });
  });
  await page.goto("/platform?section=search&q=alpha");
  const records = page.getByRole("region", { name: "Records search results" });
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  const loadMore = records.getByRole("button", {
    name: "Load more",
    exact: true,
  });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect(
    records.getByRole("link", { name: /alpha record hit 40 / }),
  ).toBeVisible();
  const fileLink = page
    .getByRole("region", { name: "Files search results" })
    .getByRole("link", { name: /alpha file hit 1 / });
  await fileLink.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  const savedScroll = await page.evaluate(() => window.scrollY);
  expect(savedScroll).toBeGreaterThan(100);
  expect(
    await page.evaluate(() => [
      ...Object.keys(sessionStorage).filter((key) =>
        key.includes("platform-search-list"),
      ),
      ...Object.keys(localStorage).filter((key) =>
        key.includes("platform-search-list"),
      ),
    ]),
  ).toEqual([]);
  await fileLink.click();
  await expect(page).toHaveURL(/section=files/);
  await page.goBack();
  await expect(page).toHaveURL(/section=search&q=alpha/);
  const restored = page.getByRole("region", {
    name: "Records search results",
  });
  await expect(
    restored.getByRole("link", { name: /alpha record hit 40 / }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate((target) => Math.abs(window.scrollY - target), savedScroll),
    )
    .toBeLessThanOrEqual(1);
});

test("Search restores loaded rows and scroll on Back without query cache", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.clock.install();
  await signedInAs(page, {
    id: "00000000-0000-4000-8000-000000000001",
    role: "admin",
  });
  let recordReads = 0;
  await page.route("**/api/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind") ?? "";
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    if (kind === "record") recordReads += 1;
    const total = kind === "record" ? 40 : kind === "file" ? 1 : 0;
    const count = Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, index) => {
      const n = offset + index + 1;
      return {
        kind,
        id: uuid((kind === "record" ? 0 : 800) + n),
        title: `alpha ${kind} hit ${n}`,
        context_label: "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: null,
        department_id: kind === "file" ? BOARD : null,
        can_open: true,
      };
    });
    return route.fulfill({ json: list(items, total, offset, limit) });
  });
  await page.route("**/api/comms/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: list([], 0, 0, Number(parameters.get("limit"))),
    });
  });
  await page.goto("/platform?section=search&q=alpha");
  const records = page.getByRole("region", { name: "Records search results" });
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  const loadMore = records.getByRole("button", {
    name: "Load more",
    exact: true,
  });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect(
    records.getByRole("link", { name: /alpha record hit 40 / }),
  ).toBeVisible();
  const fileLink = page
    .getByRole("region", { name: "Files search results" })
    .getByRole("link", { name: /alpha file hit 1 / });
  await fileLink.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  const savedScroll = await page.evaluate(() => window.scrollY);
  expect(savedScroll).toBeGreaterThan(100);
  expect(
    await page.evaluate(() => [
      ...Object.keys(sessionStorage).filter((key) =>
        key.includes("platform-search-list"),
      ),
      ...Object.keys(localStorage).filter((key) =>
        key.includes("platform-search-list"),
      ),
    ]),
  ).toEqual([]);
  await fileLink.click();
  await expect(page).toHaveURL(/section=files/);
  // Past gcTime (5 min), the query cache has dropped page 1 while the
  // in-memory Back map still keeps the saved count and scroll position.
  await page.clock.runFor(6 * 60 * 1000);
  const readsBeforeBack = recordReads;
  await page.goBack();
  await expect(page).toHaveURL(/section=search&q=alpha/);
  const restored = page.getByRole("region", {
    name: "Records search results",
  });
  await expect(
    restored.getByRole("link", { name: /alpha record hit 40 / }),
  ).toBeVisible();
  expect(recordReads).toBeGreaterThanOrEqual(readsBeforeBack + 2);
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBe(savedScroll);
});

test("Search saves Load more in one group before a link in another group", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signedInAs(page, {
    id: "00000000-0000-4000-8000-000000000001",
    role: "admin",
  });
  await page.route("**/api/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind") ?? "";
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    const total = kind === "record" ? 40 : kind === "file" ? 1 : 0;
    const count = Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, index) => {
      const n = offset + index + 1;
      return {
        kind,
        id: uuid((kind === "record" ? 0 : 800) + n),
        title: `alpha ${kind} hit ${n}`,
        context_label: "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: null,
        department_id: kind === "file" ? BOARD : null,
        can_open: true,
      };
    });
    return route.fulfill({ json: list(items, total, offset, limit) });
  });
  await page.route("**/api/comms/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: list([], 0, 0, Number(parameters.get("limit"))),
    });
  });
  await page.goto("/platform?section=search&q=alpha");
  const records = page.getByRole("region", { name: "Records search results" });
  await expect(
    records.getByRole("link", { name: /alpha record hit 1 / }),
  ).toBeVisible();
  const held = heldResponse();
  await page.unroute("**/api/search?*");
  await page.route("**/api/search?*", async (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind") ?? "";
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    if (kind === "record" && offset === 20) {
      held.enter();
      await held.released;
    }
    const total = kind === "record" ? 40 : kind === "file" ? 1 : 0;
    const count = Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, index) => {
      const n = offset + index + 1;
      return {
        kind,
        id: uuid((kind === "record" ? 0 : 800) + n),
        title: `alpha ${kind} hit ${n}`,
        context_label: "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: null,
        department_id: kind === "file" ? BOARD : null,
        can_open: true,
      };
    });
    await route.fulfill({ json: list(items, total, offset, limit) });
  });
  const scroller = records.locator('[data-slot="search-section-scroll"]');
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await held.entered;
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  held.release();
  await expect(
    records.getByRole("link", { name: /alpha record hit 40 / }),
  ).toBeVisible();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await page
    .getByRole("region", { name: "Files search results" })
    .getByRole("link", { name: /alpha file hit 1 / })
    .click();
  await expect(page).toHaveURL(/section=files/);
  await page.goBack();
  await expect(
    page
      .getByRole("region", { name: "Records search results" })
      .getByRole("link", { name: /alpha record hit 40 / }),
  ).toBeVisible();
});

test("Search result totals line up with the rows and have no empty end strip", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signedInAs(page, {
    id: "00000000-0000-4000-8000-000000000001",
    role: "admin",
  });
  await page.route("**/api/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    const kind = parameters.get("kind") ?? "";
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    const total = kind === "record" ? 5 : 0;
    const count = Math.max(0, Math.min(limit, total - offset));
    const items = Array.from({ length: count }, (_, index) => {
      const n = offset + index + 1;
      return {
        kind,
        id: uuid(n),
        title: `alpha record hit ${n}`,
        context_label: "Maintenance",
        module_id: kind === "record" ? MODULE : null,
        board_id: null,
        department_id: null,
        can_open: true,
      };
    });
    return route.fulfill({ json: list(items, total, offset, limit) });
  });
  await page.route("**/api/comms/search?*", (route) => {
    const parameters = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: list([], 0, 0, Number(parameters.get("limit"))),
    });
  });
  await page.goto("/platform?section=search&q=alpha");
  const records = page.getByRole("region", { name: "Records search results" });
  const firstRow = records.getByRole("link", {
    name: /alpha record hit 1 /,
  });
  await expect(firstRow).toBeVisible();
  const total = records.getByText("5 results", { exact: true });
  await expect(total).toBeVisible();
  const rowBox = await firstRow.boundingBox();
  const totalBox = await total.boundingBox();
  expect(Math.abs(totalBox!.x - rowBox!.x)).toBeLessThanOrEqual(1);
  const lastRow = records.locator("[data-search-row-id]").last();
  const lastBox = await lastRow.boundingBox();
  const footerBox = await records
    .locator('[data-slot="infinite-list-footer"]')
    .boundingBox();
  expect(footerBox!.y - (lastBox!.y + lastBox!.height)).toBeLessThanOrEqual(1);
  await expect(records.locator('[data-slot="infinite-list-end"]')).toBeHidden();
});

test("CSV preview and import use sequential complete batches, typed defaults and row errors", async ({
  page,
}) => {
  await catalog(page);
  const requests: ImportRequest[] = [];
  const requestBytes: number[] = [];
  const committed = new Set<string>();
  const recommitted: string[] = [];
  await page.route("**/api/records/import", async (r) => {
    const body = r.request().postDataJSON() as ImportRequest;
    requests.push(body);
    requestBytes.push(Buffer.byteLength(r.request().postData() ?? ""));
    const result = importResult(body);
    for (const row of result.rows)
      if (row.record_id) {
        if (committed.has(row.record_id)) recommitted.push(row.record_id);
        committed.add(row.record_id);
      }
    await r.fulfill({
      json: result,
      headers: { "Cache-Control": "private, no-store" },
    });
  });
  await upload(
    page,
    `Title,Quantity\r\n${Array.from({ length: 205 }, (_, i) => (i === 0 ? '"Pump, north\nline",1' : `Job ${i + 1},${i === 102 ? "bad" : 2}`)).join("\r\n")}\r\n`,
  );
  await page
    .getByRole("checkbox", { name: "Use default for Enabled", exact: true })
    .check();
  await page.getByRole("checkbox", { name: "Enabled", exact: true }).check();
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await expect(
    page.getByText("204 valid rows · 1 invalid row", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Row 104: Integer must be a whole base-10 number", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Validated import rows" }),
  ).toContainText("Pump, north");
  expect(committed.size).toBe(0);
  expect(
    requests.filter((r) => r.mode === "preview").map((r) => r.rows.length),
  ).toEqual([100, 100, 5]);
  expect(requests[0].rows[0]).toEqual({
    row_number: 2,
    cells: ["Pump, north\nline", "1"],
  });
  expect(requests[0].defaults).toEqual({ [ENABLED]: true });
  await page
    .getByRole("button", { name: "Import 204 valid rows", exact: true })
    .click();
  await expect(
    page.getByText("204 records imported.", { exact: true }),
  ).toBeVisible();
  expect(committed.size).toBe(204);
  const imports = requests.filter((r) => r.mode === "import");
  expect(imports.map((r) => r.rows.length)).toEqual([100, 100, 4]);
  expect(imports.every((r) => r.schema_digest === DIGEST)).toBe(true);
  expect(imports.flatMap((r) => r.rows).some((r) => r.row_number === 104)).toBe(
    false,
  );
  expect(Math.max(...requests.map((r) => r.rows.length))).toBeLessThanOrEqual(
    100,
  );
  expect(Math.max(...requestBytes)).toBeLessThanOrEqual(900 * 1024);
  expect(recommitted).toEqual([]);
  await expect(
    page.getByRole("button", { name: /^Import \d+ valid rows$/ }),
  ).toBeDisabled();
});
test("Import validation loads its invalid rows in memory as you scroll", async ({
  page,
}) => {
  await catalog(page);
  await page.route("**/api/records/import", (route) => {
    const body = route.request().postDataJSON() as ImportRequest;
    return route.fulfill({ json: importResult(body) });
  });
  await upload(
    page,
    `Title,Quantity\r\n${Array.from({ length: 60 }, (_, index) => `Job ${index + 1},bad`).join("\r\n")}\r\n`,
  );
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await expect(
    page.getByText("0 valid rows · 60 invalid rows", { exact: true }),
  ).toBeVisible();
  const issues = page.getByText(/^Row \d+: Integer must be/);
  await expect(issues).toHaveCount(50);
  await expect(
    page.getByText("60 invalid rows", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Import validation error pages" }),
  ).toHaveCount(0);
  const loadMore = page.getByRole("button", {
    name: "Load more",
    exact: true,
  });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect(issues).toHaveCount(60);
  await expect(page.getByText(/^Row 61:/)).toBeVisible();
  await expect(page.locator('[data-import-row="52"]')).toBeFocused();
  await expect(page.getByText("End of list", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Import validation error pages" }),
  ).toHaveCount(0);
  const backToTop = page.getByRole("button", {
    name: "Back to top",
    exact: true,
  });
  await expect(backToTop).toBeVisible();
  await backToTop.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Import validation", exact: true }),
  ).toBeFocused();
});

test("Cancel stops future import batches while awaiting the committed current batch", async ({
  page,
}) => {
  await catalog(page);
  let held: Route | undefined;
  let submitted: ImportRequest | undefined;
  let imports = 0;
  await page.route("**/api/records/import", (r) => {
    const body = r.request().postDataJSON() as ImportRequest;
    if (body.mode === "preview") return r.fulfill({ json: importResult(body) });
    imports++;
    held = r;
    submitted = body;
  });
  await upload(
    page,
    `Title,Quantity\n${Array.from({ length: 101 }, (_, i) => `Job ${i},1`).join("\n")}`,
  );
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Import 101 valid rows", exact: true })
    .click();
  await expect.poll(() => imports).toBe(1);
  await page
    .getByRole("button", { name: "Cancel import", exact: true })
    .click();
  await expect(
    page.getByText("Stopping after the current batch…", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Preview import", exact: true }),
  ).toBeDisabled();
  await held?.fulfill({ json: importResult(submitted!) });
  await expect(
    page.getByText(
      "100 records imported. Import stopped; confirmed records remain.",
      { exact: true },
    ),
  ).toBeVisible();
  expect(imports).toBe(1);
  await page
    .getByRole("button", { name: "Import 1 valid rows", exact: true })
    .click();
  await expect.poll(() => imports).toBe(2);
  expect(submitted?.rows.map((r) => r.row_number)).toEqual([102]);
  await held?.fulfill({ json: importResult(submitted!) });
  await expect(
    page.getByText("101 records imported.", { exact: true }),
  ).toBeVisible();
});
test("Schema drift and oversized UTF-8 rows retain the draft without writes", async ({
  page,
}) => {
  await catalog(page);
  let previews = 0;
  let imports = 0;
  await page.route("**/api/records/import", (r) => {
    const body = r.request().postDataJSON() as ImportRequest;
    if (body.mode === "preview") {
      previews++;
      return r.fulfill({ json: importResult(body) });
    }
    imports++;
    return r.fulfill({
      status: 409,
      json: {
        detail: {
          code: "schema_changed",
          message: "Module schema changed; preview again",
        },
      },
    });
  });
  await upload(page, "Title,Quantity\nPump,1");
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Import 1 valid rows", exact: true })
    .click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "preview again",
  );
  await expect(
    page.getByLabel("Map column 1 · Title", { exact: true }),
  ).toHaveValue(TITLE);
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await expect.poll(() => previews).toBe(2);
  expect(imports).toBe(1);
  await page.getByLabel("CSV file", { exact: true }).setInputFiles({
    name: "large.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(`Title,Quantity\n${"é".repeat(470000)},1`),
  });
  await page
    .getByLabel("Map column 1 · Title", { exact: true })
    .selectOption(TITLE);
  await page
    .getByLabel("Map column 2 · Quantity", { exact: true })
    .selectOption(QUANTITY);
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "900 KiB",
  );
  expect(previews).toBe(2);
});
test("Export sends the saved-view query and downloads the complete server CSV", async ({
  page,
}) => {
  await catalog(page);
  const requests: unknown[] = [];
  const csv =
    "Record ID,Title\r\n" +
    Array.from(
      { length: 13 },
      (_, i) => `${uuid(i + 1)},${i === 0 ? "' =SUM(A1:A2)" : `Job ${i}`}\r\n`,
    ).join("");
  await page.route("**/api/records/export", (r) => {
    const body = r.request().postDataJSON();
    requests.push(body);
    return r.fulfill({
      // The accepted server contract omits Record ID unless explicitly requested.
      body: body.include_record_id === true ? csv : "Title\r\nJob 1\r\n",
      contentType: "text/csv; charset=utf-8",
      headers: {
        "Content-Disposition": 'attachment; filename="records.csv"',
        "Cache-Control": "no-store",
      },
    });
  });
  await page.goto("/platform?section=import-export");
  await page.getByLabel("Export module", { exact: true }).selectOption(MODULE);
  await page.getByLabel("Saved view", { exact: true }).selectOption(VIEW);
  await page
    .getByRole("button", { name: "Preview export", exact: true })
    .click();
  await expect(
    page.getByText("13 records ready · showing the first 10.", { exact: true }),
  ).toBeVisible();
  expect(requests).toEqual([
    { module_id: MODULE, definition, include_record_id: true },
  ]);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download CSV", exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("records.csv");
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks).toString("utf8")).toBe(csv);
  expect(requests).toHaveLength(1);
});
test("CSV input rejects invalid UTF-8 and a wrong width while accepting one-column CSV", async ({
  page,
}) => {
  await catalog(page);
  let requests = 0;
  await page.route("**/api/records/import", (route) => {
    requests++;
    return route.fulfill({
      json: importResult(route.request().postDataJSON() as ImportRequest),
    });
  });
  await page.goto("/platform?section=import-export");
  await page.getByLabel("Import module", { exact: true }).selectOption(MODULE);
  const file = page.getByLabel("CSV file", { exact: true });
  for (const [buffer, message] of [
    [Buffer.from([84, 105, 116, 108, 101, 10, 255]), "UTF-8"],
    [Buffer.from("Title,Quantity\nPump,1,extra"), "Row 2 must have 2 cells"],
  ] as const) {
    await file.setInputFiles({
      name: "invalid.csv",
      mimeType: "text/csv",
      buffer,
    });
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      message,
    );
    await expect(
      page.getByRole("button", { name: "Preview import", exact: true }),
    ).toBeDisabled();
  }
  expect(requests).toBe(0);
  await file.setInputFiles({
    name: "one-column.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Title\r\nPump\r\n"),
  });
  await expect(
    page.getByLabel("Map column 1 · Title", { exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("Map column 1 · Title", { exact: true })
    .selectOption(TITLE);
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await expect(
    page.getByText("1 valid rows · 0 invalid rows", { exact: true }),
  ).toBeVisible();
  expect(requests).toBe(1);
  await page.getByLabel("Import module", { exact: true }).selectOption("");
  await expect(page.getByLabel("CSV file", { exact: true })).toHaveValue("");
  await expect(
    page.getByRole("table", { name: "Validated import rows" }),
  ).toHaveCount(0);
});

test("AC-3/D6 a calculated field is not offered as a CSV import target or a default", async ({
  page,
}) => {
  await catalog(page);
  const takeHome = "20000000-0000-4000-8000-000000000004";
  await page.route(`**/api/views/data-sources/${MODULE}/fields?*`, (r) =>
    r.fulfill({
      json: list(
        [
          {
            id: TITLE,
            name: "Title",
            type: "text",
            required: true,
            config: {},
          },
          {
            id: QUANTITY,
            name: "Quantity",
            type: "int",
            required: false,
            config: {},
          },
          {
            id: ENABLED,
            name: "Enabled",
            type: "boolean",
            required: false,
            config: {},
          },
          {
            id: takeHome,
            name: "Take-home pay",
            type: "calculated",
            required: false,
            config: {
              expression: "{Title}",
              kind: "formula",
              result_type: "decimal",
              repair: null,
            },
            added_by_department_id: BOARD,
          },
        ].map((f, position) => ({ ...f, module_id: MODULE, position })),
      ),
    }),
  );
  await page.goto("/platform?section=import-export");
  await page.getByLabel("Import module", { exact: true }).selectOption(MODULE);
  await page.getByLabel("CSV file", { exact: true }).setInputFiles({
    name: "maintenance.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Title,Quantity\r\nPump,1\r\n"),
  });
  const target = page.getByLabel("Map column 1 · Title", { exact: true });
  await expect(target).toBeEnabled();
  expect(
    (await target.locator("option").allInnerTexts()).map((text) => text.trim()),
  ).toEqual([
    "Unmapped",
    "Title · text",
    "Quantity · int",
    "Enabled · boolean",
  ]);
  await expect(
    page.getByRole("checkbox", {
      name: "Use default for Take-home pay",
      exact: true,
    }),
  ).toHaveCount(0);
});

test("UTF-8 JSON byte budget splits batches even with fewer than 100 rows", async ({
  page,
}) => {
  await catalog(page);
  const requests: ImportRequest[] = [];
  const requestBytes: number[] = [];
  await page.route("**/api/records/import", (route) => {
    const body = route.request().postDataJSON() as ImportRequest;
    requests.push(body);
    requestBytes.push(Buffer.byteLength(route.request().postData() ?? ""));
    return route.fulfill({ json: importResult(body) });
  });
  await upload(
    page,
    `Title,Quantity\n${"é".repeat(250000)},1\n${"é".repeat(250000)},2`,
  );
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await expect(
    page.getByText("2 valid rows · 0 invalid rows", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Import 2 valid rows", exact: true })
    .click();
  await expect(
    page.getByText("2 records imported.", { exact: true }),
  ).toBeVisible();
  expect(
    requests.map((body) => [body.mode, body.rows.map((row) => row.row_number)]),
  ).toEqual([
    ["preview", [2]],
    ["preview", [3]],
    ["import", [2]],
    ["import", [3]],
  ]);
  for (const bytes of requestBytes)
    expect(bytes).toBeLessThanOrEqual(900 * 1024);
});

test("Leaving waits for the current import receipt and never starts a later batch", async ({
  page,
}) => {
  await catalog(page);
  let held: Route | undefined;
  let submitted: ImportRequest | undefined;
  let writes = 0;
  await page.route("**/api/records/import", (route) => {
    const body = route.request().postDataJSON() as ImportRequest;
    if (body.mode === "preview")
      return route.fulfill({ json: importResult(body) });
    writes++;
    held = route;
    submitted = body;
  });
  await upload(page, `Title,Quantity\n${"Pump,1\n".repeat(101)}`);
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Import 101 valid rows", exact: true })
    .click();
  await expect.poll(() => writes).toBe(1);
  // The sidebar Files row leaves the page (the header Search opens a panel).
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Files", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Stop import and leave?" });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("button", { name: "Stop and leave", exact: true })
    .click();
  await expect(page).toHaveURL(/section=import-export/);
  await held?.fulfill({ json: importResult(submitted!) });
  await expect(page).toHaveURL(/section=files/);
  expect(writes).toBe(1);
});

// Each outcome leaves the batch unconfirmed: no answer, a 503 that says so,
// or a receipt that confirms no record for the imported row. Only no answer
// shows the server banner; a 503 proves that something answered (D3.2).
for (const [failure, answer, banner] of [
  ["lost response", (route: Route) => route.abort("connectionreset"), 1],
  [
    "unconfirmed 503",
    (route: Route) =>
      route.fulfill({
        status: 503,
        json: {
          detail: {
            code: "record_import_unconfirmed",
            message: "Import outcome could not be confirmed",
          },
        },
      }),
    0,
  ],
  [
    "malformed receipt",
    (route: Route, body: ImportRequest) =>
      route.fulfill({ json: { ...importResult(body), created_count: 0 } }),
    0,
  ],
] as const) {
  test(`Import ${failure} stops without retry`, async ({ page }) => {
    await catalog(page);
    let writes = 0;
    await page.route("**/api/records/import", (route) => {
      const body = route.request().postDataJSON() as ImportRequest;
      if (body.mode === "preview")
        return route.fulfill({ json: importResult(body) });
      writes++;
      return answer(route, body);
    });
    await upload(page, "Title,Quantity\nPump,1");
    await page
      .getByRole("button", { name: "Preview import", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Import 1 valid rows", exact: true })
      .click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "unconfirmed",
    );
    await expect(serverBanner(page)).toHaveCount(banner);
    await expect(
      page.getByRole("button", { name: "Preview import", exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: /^Import \d+ valid rows$/ }),
    ).toBeDisabled();
    expect(writes).toBe(1);
  });
}

test("Search ignores old replies, hides denial and recovers with explicit retry", async ({
  page,
}) => {
  const oldSearch = heldResponse();
  let denied = true;
  await page.route("**/api/search?*", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const limit = Number(params.get("limit"));
    if (params.get("search") === "old") {
      oldSearch.enter();
      await oldSearch.released;
    }
    if (params.get("kind") !== "record")
      return route.fulfill({ json: list([], 0, 0, limit) });
    if (params.get("search") === "fresh" && denied)
      return route.fulfill({
        status: 403,
        json: { detail: "Permission denied" },
      });
    return route.fulfill({
      json: list(
        [
          {
            kind: "record",
            id: uuid(1),
            title: `${params.get("search")} result`,
            context_label: "Maintenance",
            module_id: MODULE,
            board_id: null,
            department_id: null,
            can_open: true,
          },
        ],
        1,
        0,
        limit,
      ),
    });
  });
  await page.goto("/platform?section=search");
  const input = page.getByRole("searchbox", { name: "Search workspace" });
  await input.fill("old");
  await oldSearch.entered;
  await input.fill("fresh");
  const records = page.getByRole("region", { name: "Records search results" });
  await expect(records.getByRole("alert")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "People search results" }),
  ).toContainText("No matching people.");
  oldSearch.release();
  await expect(page.getByText("old result", { exact: true })).toHaveCount(0);
  denied = false;
  await records.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    records.getByRole("link", { name: /fresh result/ }),
  ).toBeVisible();
});

test("Export failures and cancelled late replies never produce a download", async ({
  page,
}) => {
  await catalog(page);
  let request = 0;
  let held: Route | undefined;
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.route("**/api/records/export", (route) => {
    request++;
    if (request === 1)
      return route.fulfill({
        status: 422,
        json: {
          detail: {
            code: "export_limit_exceeded",
            message: "Export exceeds 10,000 rows or 8 MiB; narrow the filters",
          },
        },
      });
    held = route;
  });
  await page.goto("/platform?section=import-export");
  await page.getByLabel("Export module", { exact: true }).selectOption(MODULE);
  await page
    .getByRole("button", { name: "Preview export", exact: true })
    .click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "choose a narrower saved view",
  );
  await page
    .getByRole("button", { name: "Preview export", exact: true })
    .click();
  await expect.poll(() => Boolean(held)).toBe(true);
  await page
    .getByRole("button", { name: "Cancel export", exact: true })
    .click();
  await held?.fulfill({
    contentType: "text/csv",
    body: `Record ID,Title,Quantity,Enabled\r\n${uuid(1)},Pump,1,true\r\n`,
  });
  await expect(
    page.getByRole("button", { name: "Download CSV", exact: true }),
  ).toHaveCount(0);
  expect(downloads).toBe(0);
});

test("Import and export role refusals retain drafts and never report creation or download", async ({
  page,
}) => {
  await catalog(page);
  let imports = 0;
  let previews = 0;
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.route("**/api/records/import", (route) => {
    const body = route.request().postDataJSON() as ImportRequest;
    if (body.mode === "preview") {
      previews++;
      return route.fulfill({ json: importResult(body) });
    }
    imports++;
    return route.fulfill({
      status: 403,
      json: { detail: "Administrator permission required" },
    });
  });
  await page.route("**/api/records/export", (route) =>
    route.fulfill({
      status: 403,
      json: { detail: "Administrator permission required" },
    }),
  );
  await upload(page, "Title,Quantity\nPump,1");
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Import 1 valid rows", exact: true })
    .click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Administrator permission is required to import",
  );
  await expect(
    page.getByLabel("Map column 1 · Title", { exact: true }),
  ).toHaveValue(TITLE);
  await expect(
    page.getByText("1 records imported.", { exact: true }),
  ).toHaveCount(0);
  expect(imports).toBe(1);
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await expect(
    page.getByRole("table", { name: "Validated import rows" }),
  ).toBeVisible();
  expect(previews).toBe(2);
  expect(imports).toBe(1);
  await page.getByLabel("Export module", { exact: true }).selectOption(MODULE);
  await page
    .getByRole("button", { name: "Preview export", exact: true })
    .click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Administrator permission is required to export",
  );
  await expect(
    page.getByRole("button", { name: "Download CSV", exact: true }),
  ).toHaveCount(0);
  expect(downloads).toBe(0);
});

async function queueLeaveDuringSecondBatch(page: Page) {
  await catalog(page);
  // Visit the queued destination in this document first, so the negative
  // assertions cannot race an uncached Next route fetch.
  await page.goto("/platform?section=search");
  await page
    .getByRole("link", { name: "Import & export", exact: true })
    .click();
  const pending = {
    writes: 0,
    held: null as Route | null,
    submitted: null as ImportRequest | null,
  };
  await page.route("**/api/records/import", (route) => {
    const body = route.request().postDataJSON() as ImportRequest;
    if (body.mode === "preview")
      return route.fulfill({ json: importResult(body) });
    pending.writes++;
    if (pending.writes === 1)
      return route.fulfill({ json: importResult(body) });
    pending.held = route;
    pending.submitted = body;
  });
  await selectCsv(page, `Title,Quantity\n${"Pump,1\n".repeat(301)}`);
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Import 301 valid rows", exact: true })
    .click();
  await expect.poll(() => pending.writes).toBe(2);
  await expect(
    page.getByText("Confirmed record IDs (100)", { exact: true }),
  ).toBeVisible();
  // The sidebar Files row leaves the page (the header Search opens a panel).
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Files", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Stop import and leave?",
    exact: true,
  });
  await dialog
    .getByRole("button", { name: "Stop and leave", exact: true })
    .click();
  await expect(
    page.getByText("Stopping after the current batch…", { exact: true }),
  ).toBeVisible();
  return pending;
}

for (const outcome of [
  "unconfirmed 503",
  "malformed receipt",
  "lost response",
] as const) {
  test(`Queued leave with ${outcome} keeps warning and confirmed receipts visible`, async ({
    page,
  }) => {
    const pending = await queueLeaveDuringSecondBatch(page);
    if (outcome === "lost response")
      await pending.held!.abort("connectionreset");
    else if (outcome === "malformed receipt")
      await pending.held!.fulfill({
        json: { ...importResult(pending.submitted!), created_count: 0 },
      });
    else
      await pending.held!.fulfill({
        status: 503,
        json: {
          detail: {
            code: "record_import_unconfirmed",
            message: "Import outcome could not be confirmed",
          },
        },
      });
    const warning = page.getByRole("main").getByRole("alert");
    await expect(warning).toContainText("unconfirmed");
    await expect(warning).toContainText("100 records are confirmed");
    // Only the lost response got no answer (D3.2).
    await expect(serverBanner(page)).toHaveCount(
      outcome === "lost response" ? 1 : 0,
    );
    await expect(
      page.getByText("Stopping after the current batch…", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Confirmed record IDs (100)", { exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(/section=import-export/);
    await expect(
      page.getByRole("button", { name: "Preview import", exact: true }),
    ).toBeDisabled();
    expect(pending.writes).toBe(2);
    // The sidebar Files row leaves the page (the header Search opens a panel).
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Files", exact: true })
      .click();
    await expect(page).toHaveURL(/section=files/);
    expect(pending.writes).toBe(2);
  });
}

for (const dismissal of ["Stay", "Escape", "outside"] as const) {
  test(`Queued leave dismissed by ${dismissal} still stops future batches and stays after receipt`, async ({
    page,
  }) => {
    const pending = await queueLeaveDuringSecondBatch(page);
    const dialog = page.getByRole("dialog", {
      name: "Stop import and leave?",
      exact: true,
    });
    if (dismissal === "Stay") {
      const stay = dialog.getByRole("button", { name: "Stay", exact: true });
      await expect(stay).toBeEnabled();
      await stay.click();
    } else if (dismissal === "Escape") await page.keyboard.press("Escape");
    else
      await page
        .getByTestId("dialog-backdrop")
        .click({ position: { x: 2, y: 2 } });
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/section=import-export/);
    await pending.held!.fulfill({ json: importResult(pending.submitted!) });
    await expect(
      page.getByText(
        "200 records imported. Import stopped; confirmed records remain.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page.getByText("Stopping after the current batch…", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Confirmed record IDs (200)", { exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(/section=import-export/);
    expect(pending.writes).toBe(2);
  });
}

test("Queued leave positive control resumes after the same held second receipt", async ({
  page,
}) => {
  const pending = await queueLeaveDuringSecondBatch(page);
  await pending.held!.fulfill({ json: importResult(pending.submitted!) });
  // The queued destination is the sidebar Files row.
  await expect(page).toHaveURL(/section=files/);
  expect(pending.writes).toBe(2);
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`Import and export previews remain contained at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await catalog(page);
    let writes = 0;
    await page.route("**/api/records/import", (route) => {
      const body = route.request().postDataJSON() as ImportRequest;
      if (body.mode === "import") writes++;
      return route.fulfill({ json: importResult(body) });
    });
    const title =
      "PreventiveMaintenanceInspectionForPrimaryCirculationAssembly";
    await page.route("**/api/records/export", (route) =>
      route.fulfill({
        body: `Record ID,Title\r\n${uuid(1)},${title}\r\n${uuid(2)},Reserve pump\r\n`,
        contentType: "text/csv; charset=utf-8",
        headers: {
          "Content-Disposition": 'attachment; filename="records.csv"',
          "Cache-Control": "no-store",
        },
      }),
    );

    async function containedPage() {
      const geometry = await page.evaluate(() => ({
        client: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth,
        windowX: window.scrollX,
      }));
      expect(geometry.scroll).toBeLessThanOrEqual(geometry.client + 1);
      expect(geometry.windowX).toBe(0);
    }
    async function reachable(control: Locator) {
      await control.scrollIntoViewIfNeeded();
      await expect(control).toBeInViewport();
      const bounds = await control.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width + 1);
      await containedPage();
    }
    async function localTableScroll(table: Locator) {
      await table.scrollIntoViewIfNeeded();
      const geometry = await table.evaluate((element) => {
        let scroller = element.parentElement;
        while (scroller) {
          const overflow = getComputedStyle(scroller).overflowX;
          if (
            ["auto", "scroll"].includes(overflow) &&
            scroller.scrollWidth > scroller.clientWidth + 1
          )
            break;
          scroller = scroller.parentElement;
        }
        if (!scroller) return null;
        const bounds = scroller.getBoundingClientRect();
        scroller.scrollLeft = 0;
        scroller.scrollLeft = scroller.scrollWidth - scroller.clientWidth;
        return {
          left: bounds.left,
          right: bounds.right,
          client: scroller.clientWidth,
          scroll: scroller.scrollWidth,
          scrollLeft: scroller.scrollLeft,
          windowX: window.scrollX,
        };
      });
      expect(geometry).not.toBeNull();
      expect(geometry!.scroll).toBeGreaterThan(geometry!.client);
      expect(geometry!.scrollLeft).toBeGreaterThan(0);
      expect(geometry!.left).toBeGreaterThanOrEqual(0);
      expect(geometry!.right).toBeLessThanOrEqual(viewport.width + 1);
      expect(geometry!.windowX).toBe(0);
      await containedPage();
    }

    await upload(page, `Title,Quantity\n${title},12\nReserve pump,2`);
    await containedPage();
    await reachable(page.getByLabel("Map column 1 · Title", { exact: true }));
    const importHeading = await page
      .getByRole("heading", { name: "Import records", exact: true })
      .boundingBox();
    const exportHeading = await page
      .getByRole("heading", { name: "Export records", exact: true })
      .boundingBox();
    expect(importHeading).not.toBeNull();
    expect(exportHeading).not.toBeNull();
    if (viewport.width === 1440) {
      expect(Math.abs(importHeading!.y - exportHeading!.y)).toBeLessThanOrEqual(
        1,
      );
      expect(exportHeading!.x).toBeGreaterThan(
        importHeading!.x + importHeading!.width,
      );
    } else
      expect(exportHeading!.y).toBeGreaterThan(
        importHeading!.y + importHeading!.height,
      );

    const previewImport = page.getByRole("button", {
      name: "Preview import",
      exact: true,
    });
    await reachable(previewImport);
    await previewImport.click();
    const importTable = page.getByRole("table", {
      name: "Validated import rows",
    });
    await expect(importTable).toContainText(title);
    await containedPage();
    await localTableScroll(importTable);
    await reachable(
      page.getByRole("button", { name: "Import 2 valid rows", exact: true }),
    );

    await page
      .getByLabel("Export module", { exact: true })
      .selectOption(MODULE);
    await page.getByLabel("Saved view", { exact: true }).selectOption(VIEW);
    const previewExport = page.getByRole("button", {
      name: "Preview export",
      exact: true,
    });
    await reachable(previewExport);
    await previewExport.click();
    await expect(
      page.getByText("2 records ready · showing the first 2.", { exact: true }),
    ).toBeVisible();
    const exportTable = page
      .getByRole("main")
      .getByRole("table")
      .filter({
        has: page.getByRole("columnheader", { name: "Record ID", exact: true }),
      });
    await containedPage();
    await localTableScroll(exportTable);
    const download = page.getByRole("button", {
      name: "Download CSV",
      exact: true,
    });
    await reachable(download);
    const downloading = page.waitForEvent("download");
    await download.click();
    expect((await downloading).suggestedFilename()).toBe("records.csv");
    const cancelExport = page.getByRole("button", {
      name: "Cancel export",
      exact: true,
    });
    await reachable(cancelExport);
    await cancelExport.click();
    await expect(exportTable).toHaveCount(0);
    const cancelImport = page.getByRole("button", {
      name: "Cancel import",
      exact: true,
    });
    await reachable(cancelImport);
    await cancelImport.click();
    await expect(importTable).toHaveCount(0);
    expect(writes).toBe(0);
    if (viewport.width === 390) {
      const navigation = page.getByRole("button", {
        name: "Open navigation",
        exact: true,
      });
      await reachable(navigation);
      await navigation.click();
      await openedSheet(
        page.getByRole("dialog", { name: "Slate Operations navigation" }),
      );
    }
    // The sidebar (the drawer on a phone) has no Search row: Files is its
    // /platform row. The breadcrumb "Files › Import & export" also links Files.
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Files", exact: true })
      .click();
    await expect(page).toHaveURL(/section=files/);
    await containedPage();
  });
}
