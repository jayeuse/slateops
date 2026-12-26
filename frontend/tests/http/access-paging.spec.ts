import {
  answeredHeaders,
  authMeBody,
  defaultOrganization,
  expect,
  expectAnsweredReference,
  expectNoHorizontalScroll,
  heldResponse,
  settleReact,
  test,
} from "./helpers/test";
import {
  addPeople,
  at,
  expectNoWrites,
  fixtureId,
  group,
  ids,
  mockAccessApi,
  person,
  type AccessEntry,
} from "./helpers/access-api";
import {
  expectOpenEventStream,
  installOpenViewEventSource,
  sendOpenViewEvent,
} from "./helpers/openview-event-source";
import { openedSheet } from "./helpers/settled";

test("Groups pages and server search preserve enriched reach without catalog crawling", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.groups.clear();
  for (let index = 0; index < 60; index++) {
    const access: AccessEntry[] =
      index === 55
        ? [
            {
              department_id: fixtureId(888),
              department_name: "Remote department",
              module_id: null,
              level: "read",
            },
          ]
        : [];
    api.groups.set(
      fixtureId(500 + index),
      group(
        fixtureId(500 + index),
        `Group ${String(index).padStart(2, "0")}`,
        [],
        access,
      ),
    );
  }
  const reads: URL[] = [];
  api.on("GET", "/api/access/groups", (route) => {
    reads.push(new URL(route.request().url()));
    return "next";
  });
  await page.goto("/access?view=groups");
  const table = page.getByRole("table", { name: "Groups" });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await expect(
    page.locator('[data-slot="infinite-list-footer"]'),
  ).toContainText("60 groups");
  await expect(page.getByLabel("Rows per page", { exact: true })).toHaveCount(
    0,
  );
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table.locator("tbody tr")).toHaveCount(60);
  await expect(table).toContainText("Group 55");
  expect(
    reads.some(
      (url) =>
        url.searchParams.get("limit") === "50" &&
        url.searchParams.get("offset") === "45",
    ),
  ).toBe(true);
  await page
    .getByRole("searchbox", { name: "Search groups" })
    .fill("Remote department");
  await expect(table).toContainText("Remote department · Read");
  await expect(
    page.locator('[data-slot="infinite-list-footer"]'),
  ).toContainText("1 group");
  // A search adds one one-row read for the header's organization total,
  // which still counts every group.
  await expect(
    page.getByText("60 groups", { exact: true }).first(),
  ).toBeVisible();
  const pageReads = reads.filter(
    (url) => url.searchParams.get("limit") !== "1",
  );
  expect(pageReads.at(-1)?.searchParams.get("search")).toBe(
    "Remote department",
  );
  expect(pageReads.at(-1)?.searchParams.get("offset")).toBe("0");
  // Department marks read one first catalog page; paging and search never
  // crawl the catalog.
  await expect.poll(() => api.sent("GET", "/api/departments").length).toBe(1);
  expect(api.sent("GET", "/api/modules")).toHaveLength(0);
});

test("selected sponsor reload and username server search keep labels and write no changes", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  const remote = fixtureId(999);
  api.users.set(
    remote,
    person({
      id: remote,
      username: "remote_login",
      display_name: "Remote display",
    }),
  );
  const ana = api.users.get(ids.ana)!;
  api.users.set(ids.ana, { ...ana, sponsor_user_id: remote });
  await page.goto(`/access?view=people&user=${ids.ana}`);
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Ana Santos", exact: true }),
  );
  const sponsor = sheet.getByRole("combobox", { name: "Sponsor", exact: true });
  await expect(sponsor).toContainText("Remote display");
  await sponsor.click();
  await page
    .getByRole("combobox", { name: "Search sponsor", exact: true })
    .fill("remote_login");
  await expect
    .poll(() =>
      api.listReads.some((query) => query.get("search") === "remote_login"),
    )
    .toBe(true);
  await expect(
    page.getByRole("option", { name: "Remote display", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sponsor).toContainText("Remote display");
  expect(
    api.listReads.some((query) => query.getAll("ids").includes(remote)),
  ).toBe(true);
  expect(
    api.listReads.some((query) => query.get("search") === "remote_login"),
  ).toBe(true);
  expectNoWrites(api);
});

test("session pages expose later devices on scroll and retain global revocation", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  for (let index = 0; index < 23; index++)
    api.sessions.push({
      id: fixtureId(3000 + index),
      created_at: at(-1000),
      refreshed_at: at(-1000),
      expires_at: at(100000),
      current: false,
      ip_address: null,
      user_agent: `Later device ${index}`,
    });
  await page.goto(`/access?view=people&user=${ids.ben}`);
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Ben Cruz", exact: true }),
  );
  await sheet.getByRole("tab", { name: "Sessions", exact: true }).click();
  await expect(
    sheet.getByText("25 active sessions", { exact: true }),
  ).toBeVisible();
  const list = sheet.getByRole("list", { name: "Sessions", exact: true });
  await expect(list.getByRole("listitem")).toHaveCount(20);
  const tabPanel = sheet.getByRole("tabpanel");
  await tabPanel.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(list.getByRole("listitem")).toHaveCount(25);
  await expect(list).toContainText("Later device 22");
  // Revoking one session moves focus to the next row (or its button).
  await list.getByRole("button", { name: /Sign out Later device 0,/ }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Sign out session", exact: true })
    .click();
  await expect(list.getByRole("listitem")).toHaveCount(24);
  // Focus moves to the next row's Sign out button, never the body.
  await expect(
    list.getByRole("button", { name: /Sign out Later device 1,/ }),
  ).toBeFocused();
  await expect(page.locator("body")).not.toBeFocused();
  await sheet
    .getByRole("button", { name: "Sign out everywhere", exact: true })
    .click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Sign out everywhere", exact: true })
    .click();
  await expect(
    sheet.getByText("No active sessions.", { exact: true }),
  ).toBeVisible();
  await expect(
    sheet.getByRole("heading", { name: "Sessions", exact: true }),
  ).toBeFocused();
  // The empty state says it once; no "0 active sessions" line above it.
  await expect(sheet.getByText(/^0 active sessions$/)).toHaveCount(0);
  expect(api.sent("DELETE", `/api/users/${ids.ben}/sessions`)).toHaveLength(1);
});

test("Sponsor search select appends page 2 on scroll inside the portal popup without closing", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  addPeople(api, 35, 900);
  await page.goto(`/access?view=people&user=${ids.ana}`);
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Ana Santos", exact: true }),
  );
  await sheet.getByRole("combobox", { name: "Sponsor", exact: true }).click();
  const popup = page.locator('[data-slot="combobox-popup"]');
  await expect(popup).toBeVisible();
  await expect.poll(() => popup.getByRole("option").count()).toBeGreaterThan(0);
  const initialCount = await popup.getByRole("option").count();
  expect(initialCount).toBeLessThanOrEqual(25);
  await popup.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect
    .poll(() => popup.getByRole("option").count())
    .toBeGreaterThan(initialCount);
  await expect(popup).toBeVisible();
  expect(
    api.listReads.some(
      (query) => query.get("limit") === "25" && query.get("offset") === "25",
    ),
  ).toBe(true);
});

test("Sponsor search select keyboard Load more keeps focus while loading then focuses first new option", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  addPeople(api, 35, 900);
  const held = heldResponse();
  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("limit") === "25" && query.get("offset") === "25") {
      await held.released;
    }
    return "next" as const;
  });
  await page.goto(`/access?view=people&user=${ids.ana}`);
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Ana Santos", exact: true }),
  );
  await sheet.getByRole("combobox", { name: "Sponsor", exact: true }).click();
  const popup = page.locator('[data-slot="combobox-popup"]');
  await expect(popup).toBeVisible();
  await expect.poll(() => popup.getByRole("option").count()).toBeGreaterThan(0);
  const initialCount = await popup.getByRole("option").count();
  const loadMore = popup.getByRole("button", {
    name: /^(Load more|Loading more…)$/,
  });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect(loadMore).toHaveAttribute("aria-disabled", "true");
  await expect(loadMore).toContainText("Loading more…");
  await expect(loadMore).toBeFocused();
  held.release();
  await expect
    .poll(() => popup.getByRole("option").count())
    .toBeGreaterThan(initialCount);
  await expect(popup.getByRole("option").nth(initialCount)).toBeFocused();
});

test("Person sessions refusal on continuation clears rows and persists across sheet reopen", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  for (let index = 0; index < 25; index++)
    api.sessions.push({
      id: fixtureId(3500 + index),
      created_at: at(-1000),
      refreshed_at: at(-1000),
      expires_at: at(100000),
      current: false,
      ip_address: null,
      user_agent: `Refusal device ${index}`,
    });
  let denyAll = false;
  api.on("GET", `/api/users/${ids.ben}/sessions`, (route) => {
    if (denyAll)
      return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
    return "next";
  });
  await page.goto(`/access?view=people&user=${ids.ben}`);
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Ben Cruz", exact: true }),
  );
  await sheet.getByRole("tab", { name: "Sessions", exact: true }).click();
  await expect(
    sheet
      .getByRole("list", { name: "Sessions", exact: true })
      .getByRole("listitem"),
  ).toHaveCount(20);
  denyAll = true;
  const tabPanel = sheet.getByRole("tabpanel");
  await tabPanel.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(sheet.getByText("You cannot see sessions.")).toBeVisible();
  await expect(
    sheet.getByRole("list", { name: "Sessions", exact: true }),
  ).toHaveCount(0);

  // Closing and reopening the sheet keeps the refusal from returning stale rows.
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("button", { name: "Manage Ben Cruz", exact: true })
    .click();
  const reopened = await openedSheet(
    page.getByRole("dialog", { name: "Ben Cruz", exact: true }),
  );
  await reopened.getByRole("tab", { name: "Sessions", exact: true }).click();
  await expect(reopened.getByText("You cannot see sessions.")).toBeVisible();
  await expect(
    reopened.getByRole("list", { name: "Sessions", exact: true }),
  ).toHaveCount(0);
});

test("member search preserves off-page members and marks ended manager candidates", async ({
  page,
}) => {
  const api = await mockAccessApi(page, {
    identity: {
      id: ids.ben,
      role: "member",
      access: [
        { department_id: ids.inventory, module_id: null, level: "manage" },
      ],
    },
  });
  const current = fixtureId(999);
  const expired = fixtureId(998);
  api.users.set(
    current,
    person({
      id: current,
      username: "zzz_current",
      display_name: "Selected member",
    }),
  );
  api.users.set(
    expired,
    person({
      id: expired,
      username: "expired_login",
      display_name: "Ended guest",
      role: "guest",
      expires_at: at(-1000),
    }),
  );
  api.groups.set(
    ids.clerks,
    group(
      ids.clerks,
      "Inventory clerks",
      [current],
      [{ department_id: ids.inventory, module_id: null, level: "write" }],
    ),
  );
  const reads: URL[] = [];
  api.on("GET", "/api/access/member-candidates", (route) => {
    reads.push(new URL(route.request().url()));
    return "next";
  });
  await page.goto(`/access?view=groups&group=${ids.clerks}`);
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Inventory clerks", exact: true }),
  );
  await expect(
    sheet.getByRole("list", { name: "Members", exact: true }),
  ).toContainText("Selected member");
  await sheet
    .getByRole("searchbox", { name: "Search people to add", exact: true })
    .fill("expired_login");
  await expect(
    sheet.getByRole("button", { name: "Add Ended guest", exact: true }),
  ).toBeDisabled();
  await expect(
    sheet.getByRole("list", { name: "People to add", exact: true }),
  ).toContainText("Access ended");
  expect(
    reads.some((url) => url.searchParams.getAll("ids").includes(current)),
  ).toBe(true);
  expect(
    reads.some((url) => url.searchParams.get("search") === "expired_login"),
  ).toBe(true);
  expect(api.sent("GET", "/api/users")).toHaveLength(0);
  expectNoWrites(api);
});

test("a refused people continuation conceals selected names until an explicit fresh retry", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  for (let index = 0; index < 30; index++)
    api.users.set(
      fixtureId(4000 + index),
      person({
        id: fixtureId(4000 + index),
        username: `additional${index}`,
        display_name: `Additional ${index}`,
      }),
    );
  api.on("GET", "/api/users", (route) =>
    new URL(route.request().url()).searchParams.get("offset") === "25"
      ? route.fulfill({ status: 403, json: { detail: "Forbidden" } })
      : "next",
  );
  await page.goto(`/access?view=groups&group=${ids.clerks}&tab=members`);
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Inventory clerks", exact: true }),
  );
  const members = sheet.getByRole("list", { name: "Members", exact: true });
  await expect(members).toContainText("Ana Santos");
  await sheet
    .getByRole("button", { name: "Load more people", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(sheet.getByRole("alert")).toBeVisible();
  await expect(members).not.toContainText("Ana Santos");
  await expect(
    sheet.getByRole("button", { name: "Remove Unavailable person" }).first(),
  ).toBeDisabled();
  await sheet.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(members).toContainText("Ana Santos");
  expectNoWrites(api);
});

test("a people search refusal survives cached search and an older Retry", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  let denied = true;
  const hold = heldResponse();
  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("search") !== "blocked") return "next";
    if (denied)
      return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
    hold.enter();
    await hold.released;
    return "next";
  });
  await page.goto(`/access?view=groups&group=${ids.clerks}&tab=members`);
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Inventory clerks", exact: true }),
  );
  const members = sheet.getByRole("list", { name: "Members", exact: true });
  const search = sheet.getByRole("searchbox", {
    name: "Search people to add",
    exact: true,
  });
  await expect(members).toContainText("Ana Santos");
  await search.fill("blocked");
  await expect(sheet.getByRole("alert")).toContainText(
    "People are unavailable",
  );
  await expect(members).not.toContainText("Ana Santos");
  denied = false;
  try {
    await sheet.getByRole("button", { name: "Try again", exact: true }).click();
    await hold.entered;
    await search.fill("");
    await expect(
      sheet.getByText("Loading people…", { exact: true }),
    ).toBeHidden();
    await expect(members).not.toContainText("Ana Santos");
    hold.release();
    await expect(sheet.getByRole("alert")).toContainText(
      "People are unavailable",
    );
    await expect(members).not.toContainText("Ana Santos");
    await sheet.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(members).toContainText("Ana Santos");
    expectNoWrites(api);
  } finally {
    hold.release();
  }
});

test("a selected-person refusal survives reopening a cached group", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  await page.goto(`/access?view=groups&group=${ids.clerks}&tab=members`);
  let sheet = await openedSheet(
    page.getByRole("dialog", { name: "Inventory clerks", exact: true }),
  );
  await expect(
    sheet.getByRole("list", { name: "Members", exact: true }),
  ).toContainText("Ana Santos");
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  let denied = true;
  api.on("GET", "/api/users", (route) => {
    const selected = new URL(route.request().url()).searchParams.getAll("ids");
    return denied && selected.length === 1 && selected[0] === ids.ben
      ? route.fulfill({ status: 403, json: { detail: "Forbidden" } })
      : "next";
  });
  await page
    .getByRole("table", { name: "Groups", exact: true })
    .getByRole("button", { name: "Manage Finance readers", exact: true })
    .click();
  sheet = await openedSheet(
    page.getByRole("dialog", { name: "Finance readers", exact: true }),
  );
  await sheet.getByRole("tab", { name: "Members", exact: true }).click();
  await expect(sheet.getByRole("alert")).toContainText(
    "People are unavailable",
  );
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("table", { name: "Groups", exact: true })
    .getByRole("button", { name: "Manage Inventory clerks", exact: true })
    .click();
  sheet = await openedSheet(
    page.getByRole("dialog", { name: "Inventory clerks", exact: true }),
  );
  await sheet.getByRole("tab", { name: "Members", exact: true }).click();
  await expect(sheet.getByRole("alert")).toContainText(
    "People are unavailable",
  );
  await expect(
    sheet.getByRole("list", { name: "Members", exact: true }),
  ).not.toContainText("Ana Santos");
  denied = false;
  await sheet.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    sheet.getByRole("list", { name: "Members", exact: true }),
  ).toContainText("Ana Santos");
  expectNoWrites(api);
});

test("scrolling People loads the overlapped next page, keeps the total, and shows Back to top", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 120, 700);
  const holdPage2 = heldResponse();
  let page2HeldOnce = false;
  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("offset") === "45" && !page2HeldOnce) {
      page2HeldOnce = true;
      holdPage2.enter();
      await holdPage2.released;
    }
    return "next" as const;
  });

  await page.goto("/access?view=people");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await expect(page.getByText("120 people", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Back to top", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Load more", exact: true }),
  ).toBeVisible();
  expect(api.listReads[0]?.get("offset")).toBe("0");
  expect(api.listReads[0]?.get("limit")).toBe("50");

  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await holdPage2.entered;
  await expect(
    page.getByRole("status").filter({ hasText: "Loading more…" }),
  ).toBeVisible();
  await expect(
    page.locator('[data-slot="infinite-list-skeleton-row"]'),
  ).toHaveCount(2);
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await expect(
    page.getByRole("button", { name: "Back to top", exact: true }),
  ).toBeVisible();

  holdPage2.release();
  await expect.poll(() => api.listReads.at(-1)?.get("offset")).toBe("45");
  expect(api.listReads.at(-1)?.get("limit")).toBe("50");
  await expect(table.locator("tbody tr")).toHaveCount(95);
  await expect(page.getByText("120 people", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Back to top", exact: true }).click();
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(
    page.getByRole("searchbox", { name: "Search people", exact: true }),
  ).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Back to top", exact: true }),
  ).toHaveCount(0);

  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect.poll(() => api.listReads.at(-1)?.get("offset")).toBe("90");
  await expect(
    page.getByRole("button", { name: "Load more", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("End of list", { exact: true })).toBeVisible();
  await expect(page.getByText("120 people", { exact: true })).toBeVisible();
  expectNoWrites(api);
});

test("a failed People continuation keeps loaded rows, pauses auto-scroll, and Try again appends page 2", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 120, 700);
  let failPage2 = true;
  api.on("GET", "/api/users", (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("offset") === "45" && failPage2) {
      return route.fulfill({
        status: 503,
        headers: answeredHeaders,
        json: { detail: "Backend unavailable" },
      });
    }
    return "next";
  });

  await page.goto("/access?view=people");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);

  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const continuationAlert = scroller.getByRole("alert").filter({
    hasText: "More people could not be loaded.",
  });
  await expect(continuationAlert).toBeVisible();
  await expect(continuationAlert).not.toContainText("Backend unavailable");
  await expectAnsweredReference(continuationAlert);
  await expect(table.locator("tbody tr")).toHaveCount(50);

  const readsBefore = api.listReads.length;
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  // Wait for a known animation frame so an accidental auto-load would start.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
  );
  expect(api.listReads).toHaveLength(readsBefore);

  failPage2 = false;
  const retry = continuationAlert.getByRole("button", {
    name: "Try again",
    exact: true,
  });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(continuationAlert).toHaveCount(0);
  await expect(table.locator("tbody tr")).toHaveCount(95);
  await expect(
    table.getByRole("button", { name: "Manage Later 050", exact: true }),
  ).toBeFocused();
  expectNoWrites(api);
});

test("People virtualizes above 100 rows at 1440px and 390px and supports keyboard Load more", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 150, 700);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/access?view=people");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);

  const loadMore = page.getByRole("button", { name: "Load more", exact: true });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect(
    table.getByRole("button", { name: "Manage Later 050", exact: true }),
  ).toBeFocused();
  await expect(table.locator("tbody tr")).toHaveCount(95);

  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect(table).toHaveAttribute("aria-rowcount", "151");
  await expect(
    table.getByRole("button", { name: "Manage Later 095", exact: true }),
  ).toBeFocused();
  const desktopRows = await table.locator("tbody tr").count();
  expect(desktopRows).toBeLessThan(40);
  const firstRealRow = table.locator("tbody tr[aria-rowindex]").first();
  await expect(firstRealRow).toHaveAttribute("aria-rowindex", /^\d+$/);

  // Focused row stays mounted even when scrolled far past the viewport.
  const focusedButton = table.getByRole("button", {
    name: "Manage Later 095",
    exact: true,
  });
  await focusedButton.focus();
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(focusedButton).toBeAttached();
  await expect(focusedButton).toBeFocused();
  await expectNoHorizontalScroll(page);

  // Phone: one outer scroll container (AccessFrame keeps document/main locked
  // in app-shell.tsx), virtualized below 40 DOM items, zero sideways overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/access?view=people");
  const list = page.getByRole("list", { name: "People", exact: true });
  await expect(list.getByRole("listitem")).toHaveCount(50);
  await expect(page.locator('[data-slot="table-container"]')).toHaveCount(0);
  const phoneLoadMore = page.getByRole("button", {
    name: "Load more",
    exact: true,
  });
  await phoneLoadMore.focus();
  await page.keyboard.press("Enter");
  await expect(
    list.getByRole("button", { name: "Manage Later 050", exact: true }),
  ).toBeFocused();
  await phoneLoadMore.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => list.getByRole("listitem").count()).toBeLessThan(40);
  await expect(
    list.getByRole("button", { name: "Manage Later 095", exact: true }),
  ).toBeFocused();
  const frameScrollable = await page.evaluate(() => {
    const frame = document.querySelector(".access-ui");
    return frame ? frame.scrollHeight > frame.clientHeight : false;
  });
  expect(frameScrollable).toBe(true);
  await expectNoHorizontalScroll(page);
  expectNoWrites(api);
});

test("People shows no footer controls when the directory is empty", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockAccessApi(page);
  await page.goto("/access?view=people");
  await page
    .getByRole("searchbox", { name: "Search people", exact: true })
    .fill("no-matching-person-xyz");
  await expect(page.getByText("No one matches", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Load more", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("End of list", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Back to top", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText(/0 people/)).toHaveCount(0);
});

test("changing People sort aborts an in-flight continuation, ignores stale rows, and scrolls to top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 120, 700);
  const holdStale = heldResponse();
  let staleFinished!: () => void;
  const staleDone = new Promise<void>((resolve) => {
    staleFinished = resolve;
  });
  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("offset") === "45" && query.get("sort_by") === "name") {
      holdStale.enter();
      await holdStale.released;
      await route
        .fulfill({
          json: {
            items: [
              {
                ...person({
                  id: fixtureId(9991),
                  username: "stale_ghost",
                  display_name: "Stale Ghost Row",
                }),
                avatar_url: null,
                active_session_count: 0,
                mfa_verified_totp: null,
                mfa_observed_at: null,
                last_sign_in_at: null,
                last_active_at: null,
              },
            ],
            pagination: {
              limit: 50,
              offset: 45,
              count: 1,
              total: 120,
              has_more: false,
              total_is_capped: false,
            },
          },
        })
        .catch(() => {});
      staleFinished();
      return;
    }
    return "next" as const;
  });

  await page.goto("/access?view=people");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);

  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await holdStale.entered;

  await page
    .getByRole("combobox", { name: "Sort", exact: true })
    .selectOption("email");
  await expect
    .poll(() =>
      api.listReads.some(
        (query) =>
          query.get("sort_by") === "email" && query.get("offset") === "0",
      ),
    )
    .toBe(true);
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);

  holdStale.release();
  await staleDone;
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
  );
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await expect(table).not.toContainText("Stale Ghost Row");
  await expect(scroller.getByRole("alert")).toHaveCount(0);
});

for (const status of [401, 403, 404] as const) {
  test(`losing access (${status}) on a People continuation clears all loaded rows at once`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const api = await mockAccessApi(page);
    api.users.clear();
    addPeople(api, 120, 700);
    let sessionEnded = false;
    if (status === 401) {
      api.on("GET", "/api/auth/session", (route) =>
        route.fulfill({
          json: sessionEnded
            ? { authenticated: false }
            : {
                authenticated: true,
                user_id: ids.rosa,
                organization_id: defaultOrganization.org_id,
                default_organization_blocked: null,
                setup_required: false,
              },
        }),
      );
      api.on("POST", "/api/auth/refresh", (route) =>
        route.fulfill({ status: 401, json: { detail: "Unauthenticated" } }),
      );
    }
    api.on("GET", "/api/users", (route) => {
      const query = new URL(route.request().url()).searchParams;
      if (query.get("offset") === "45") {
        if (status === 401) sessionEnded = true;
        return route.fulfill({
          status,
          json: { detail: "Access ended" },
        });
      }
      return "next";
    });

    await page.goto("/access?view=people");
    const table = page.getByRole("table", { name: "People", exact: true });
    await expect(table.locator("tbody tr")).toHaveCount(50);

    const scroller = page
      .locator('[data-slot="table-container"]')
      .filter({ visible: true });
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(table).toHaveCount(0);
    await expect(page.getByText("120 people", { exact: true })).toHaveCount(0);
    if (status === 401) {
      await expect(page).toHaveURL(/\/login$/);
    } else {
      await expect(
        page.getByText(
          status === 404
            ? "People are not available"
            : "Only administrators can see people",
          { exact: true },
        ),
      ).toBeVisible();
    }
  });
}

for (const width of [1440, 390] as const) {
  test(`mouse wheel scrolling from 95 to 140 people keeps scroll position and focus at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const api = await mockAccessApi(page);
    api.users.clear();
    addPeople(api, 150, 700);
    const holdPage3 = heldResponse();
    let page3Finished!: () => void;
    const page3Done = new Promise<void>((resolve) => {
      page3Finished = resolve;
    });
    api.on("GET", "/api/users", async (route) => {
      if (new URL(route.request().url()).searchParams.get("offset") === "90") {
        holdPage3.enter();
        await holdPage3.released;
        page3Finished();
      }
      return "next" as const;
    });

    await page.goto("/access?view=people");
    const container =
      width === 1440
        ? page
            .locator('[data-slot="table-container"]')
            .filter({ visible: true })
        : page.locator(".access-ui").first();
    const row50 = page.getByRole("button", {
      name: "Manage Later 049",
      exact: true,
    });
    await expect(row50).toBeVisible();
    await container.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect
      .poll(() => api.listReads.some((query) => query.get("offset") === "45"))
      .toBe(true);
    await expect(
      page.getByRole("button", { name: "Manage Later 094", exact: true }),
    ).toBeAttached();

    // Focus a row near the bottom of page 2 and wheel into page 3 (>100 rows).
    const row90 = page.getByRole("button", {
      name: "Manage Later 089",
      exact: true,
    });
    await row90.focus();
    const box = (await container.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 600);
    await holdPage3.entered;
    const scrollBefore = await container.evaluate((el) => el.scrollTop);
    expect(scrollBefore).toBeGreaterThan(200);
    holdPage3.release();
    await page3Done;
    if (width === 1440) {
      await expect(
        page.getByRole("table", { name: "People", exact: true }),
      ).toHaveAttribute("aria-rowcount", "151");
    } else {
      await expect
        .poll(() =>
          page
            .getByRole("list", { name: "People", exact: true })
            .getByRole("listitem")
            .count(),
        )
        .toBeLessThan(40);
    }
    const scrollAfter = await container.evaluate((el) => el.scrollTop);
    expect(scrollAfter).toBeGreaterThanOrEqual(scrollBefore - 1);
    await expect(row90).toBeFocused();
  });
}

test("at 1024px and 125% text size virtualized People has no gap and reaches the last row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 150, 700);
  await page.goto("/access?view=people");
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "125%";
  });
  const frame = page.locator(".access-ui").first();
  await expect(
    page
      .getByRole("table", { name: "People", exact: true })
      .locator("tbody tr"),
  ).toHaveCount(50);

  // Load page 2, page 3, and page 4 to cross 100 rows and reach the end.
  await frame.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    page.getByRole("button", { name: "Manage Later 094", exact: true }),
  ).toBeAttached();
  await frame.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    page.getByRole("table", { name: "People", exact: true }),
  ).toHaveAttribute("aria-rowcount", "151");
  await frame.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(page.getByText("End of list", { exact: true })).toBeVisible();
  const lastRow = page.getByRole("button", {
    name: "Manage Later 149",
    exact: true,
  });
  await lastRow.scrollIntoViewIfNeeded();
  await expect(lastRow).toBeVisible();

  const layout = await page.evaluate(() => {
    const rows = [
      ...document.querySelectorAll<HTMLElement>(
        'table[aria-label="People"] tbody tr[aria-rowindex]',
      ),
    ];
    let maxGap = 0;
    for (let i = 1; i < rows.length; i += 1) {
      const gap = Math.abs(
        rows[i]!.getBoundingClientRect().top -
          rows[i - 1]!.getBoundingClientRect().bottom,
      );
      if (gap > maxGap) maxGap = gap;
    }
    const rowHeight = rows[0]?.getBoundingClientRect().height ?? 0;
    return { count: rows.length, maxGap, rowHeight };
  });
  expect(layout.rowHeight).toBeGreaterThan(44);
  expect(layout.maxGap).toBeLessThanOrEqual(2);
  expect(layout.count).toBeLessThan(40);
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1024, height: 768 },
] as const) {
  test(`below 1280px the footer stays visible at ${viewport.width}px and does not cover the last row`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const api = await mockAccessApi(page);
    api.users.clear();
    addPeople(api, 120, 700);
    await page.goto("/access?view=people");
    const footer = page.locator('[data-slot="infinite-list-footer"]');
    await expect(footer).toContainText("120 people");
    await expect(footer).toBeInViewport();

    const frame = page.locator(".access-ui").first();
    await frame.evaluate((el) => {
      el.scrollTop = 700;
    });
    const backToTop = footer.getByRole("button", {
      name: "Back to top",
      exact: true,
    });
    await expect(backToTop).toBeVisible();
    await expect(backToTop).toBeInViewport();
    const midFooterBox = (await footer.boundingBox())!;
    const frameBox = (await frame.boundingBox())!;
    expect(
      Math.abs(
        midFooterBox.y + midFooterBox.height - (frameBox.y + frameBox.height),
      ),
    ).toBeLessThanOrEqual(1);

    await frame.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(
      page.getByRole("button", { name: "Manage Later 094", exact: true }),
    ).toBeAttached();
    await frame.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(page.getByText("End of list", { exact: true })).toBeVisible();
    await frame.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const lastRow = page.getByRole("button", {
      name: "Manage Later 119",
      exact: true,
    });
    await expect(lastRow).toBeVisible();
    const lastBox = (await lastRow.boundingBox())!;
    const footerBox = (await footer.boundingBox())!;
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(footerBox.y + 1);
  });
}

test("printing renders all loaded people above the virtualization limit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 150, 700);
  const memberReads = new Set<string>();
  api.on("GET", "/api/access/groups", (route) => {
    const memberId = new URL(route.request().url()).searchParams.get(
      "member_id",
    );
    if (memberId) memberReads.add(memberId);
    return "next";
  });
  await page.goto("/access?view=people");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    page.getByRole("button", { name: "Manage Later 094", exact: true }),
  ).toBeAttached();
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table).toHaveAttribute("aria-rowcount", "151");
  expect(await table.locator("tbody tr[aria-rowindex]").count()).toBeLessThan(
    40,
  );
  const readsBeforePrint = memberReads.size;
  await page.emulateMedia({ media: "print" });
  await expect(table.locator("tbody tr:not([data-spacer])")).toHaveCount(140);
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  expect(memberReads.size).toBe(readsBeforePrint);
});

test("searching while page 2 loads and clearing search never leaves Loading more stuck", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 120, 700);
  const holdPage2 = heldResponse();
  let heldOnce = false;
  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("offset") === "45" && !query.get("search") && !heldOnce) {
      heldOnce = true;
      holdPage2.enter();
      await holdPage2.released;
    }
    return "next" as const;
  });
  await page.goto("/access?view=people");
  await expect(
    page
      .getByRole("table", { name: "People", exact: true })
      .locator("tbody tr"),
  ).toHaveCount(50);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await holdPage2.entered;
  await expect(
    page.getByRole("status").filter({ hasText: "Loading more…" }),
  ).toBeVisible();

  const search = page.getByRole("searchbox", {
    name: "Search people",
    exact: true,
  });
  await search.fill("Later 005");
  await expect(page.getByText("1 person", { exact: true })).toBeVisible();
  holdPage2.release();
  await search.fill("");
  await expect(page.getByText("120 people", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "Loading more…" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Load more", exact: true }),
  ).toBeVisible();
});

test("opening a person while Load more is in flight keeps focus in the sheet when rows arrive", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 120, 700);
  const holdPage2 = heldResponse();
  api.on("GET", "/api/users", async (route) => {
    if (new URL(route.request().url()).searchParams.get("offset") === "45") {
      holdPage2.enter();
      await holdPage2.released;
    }
    return "next" as const;
  });
  await page.goto("/access?view=people");
  await page.getByRole("button", { name: "Load more", exact: true }).focus();
  await page.keyboard.press("Enter");
  await holdPage2.entered;

  await page
    .getByRole("button", { name: "Manage Later 049", exact: true })
    .click();
  const sheet = await openedSheet(
    page.getByRole("dialog", { name: "Later 049", exact: true }),
  );
  const jobTitle = sheet.getByLabel("Job title", { exact: true });
  await jobTitle.focus();
  holdPage2.release();
  // The modal sheet sets aria-hidden on the background table, so wait for the
  // new row in the DOM directly before checking focus stays inside the sheet.
  await expect(
    page.locator('button[aria-label="Manage Later 050"]'),
  ).toBeAttached();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
  );
  await expect(jobTitle).toBeFocused();
});

test("People requests group memberships only for rendered rows and the open person", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 150, 700);
  const groupMemberReads = new Set<string>();
  api.on("GET", "/api/access/groups", (route) => {
    const memberId = new URL(route.request().url()).searchParams.get(
      "member_id",
    );
    if (memberId) groupMemberReads.add(memberId);
    return "next";
  });
  // Wait until we are scrolled to page 3 (Later 095..115 visible): tail rows
  // outside the virtual window (Later 130..139) must not fetch memberships.
  const page3TailIds = Array.from({ length: 10 }, (_, index) =>
    fixtureId(700 + 130 + index),
  );
  await page.goto("/access?view=people");
  await expect(page.getByText("150 people", { exact: true })).toBeVisible();
  const loadMore = page.getByRole("button", { name: "Load more", exact: true });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Manage Later 050", exact: true }),
  ).toBeFocused();
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Manage Later 095", exact: true }),
  ).toBeFocused();
  await expect.poll(() => groupMemberReads.has(fixtureId(700 + 95))).toBe(true);
  expect(page3TailIds.filter((id) => groupMemberReads.has(id))).toEqual([]);
});

test("Back to top jumps instantly when the app sets data-motion reduced", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.on("GET", `/api/users/${ids.rosa}/preferences`, (route) =>
    route.fulfill({
      json: {
        user_id: ids.rosa,
        theme: "light",
        appearance: { motion: "reduce", keyboard_shortcuts: true },
      },
    }),
  );
  api.users.clear();
  addPeople(api, 120, 700);
  await page.goto("/access?view=people");
  await expect(page.locator("html")).toHaveAttribute("data-motion", "reduced");
  // The table scrolls only once the people have replaced its placeholder.
  await expect(
    page
      .getByRole("table", { name: "People", exact: true })
      .locator("tbody tr"),
  ).toHaveCount(50);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = 900;
  });
  await page.getByRole("button", { name: "Back to top", exact: true }).click();
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(0);
});

for (const action of ["retry", "refresh"] as const) {
  test(`a refused ${action} clears all loaded people and returning from Groups shows none`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installOpenViewEventSource(page, { autoResync: true });
    const api = await mockAccessApi(page);
    api.on("GET", "/api/auth/session", (route) =>
      route.fulfill({
        json: {
          authenticated: true,
          user_id: ids.rosa,
          organization_id: defaultOrganization.org_id,
          default_organization_blocked: null,
          setup_required: false,
        },
      }),
    );
    api.users.clear();
    addPeople(api, 120, 700);
    let deny = false;
    let holdReturnRead = false;
    const holdReturn = heldResponse();
    let failOnce = action === "retry";
    api.on("GET", "/api/users", async (route) => {
      const query = new URL(route.request().url()).searchParams;
      if (failOnce && query.get("offset") === "45") {
        failOnce = false;
        return route.fulfill({
          status: 503,
          headers: answeredHeaders,
          json: { detail: "Temporary failure" },
        });
      }
      if (holdReturnRead && query.get("offset") === "0") {
        holdReturn.enter();
        await holdReturn.released;
      }
      if (deny) {
        return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
      }
      return "next";
    });

    await page.goto("/access?view=people");
    await expectOpenEventStream(page);
    const table = page.getByRole("table", { name: "People", exact: true });
    await expect(table.locator("tbody tr")).toHaveCount(50);
    const scroller = page
      .locator('[data-slot="table-container"]')
      .filter({ visible: true });
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });

    if (action === "retry") {
      const alert = scroller.getByRole("alert").filter({
        hasText: "More people could not be loaded.",
      });
      await expect(alert).toBeVisible();
      deny = true;
      await alert
        .getByRole("button", { name: "Try again", exact: true })
        .click();
    } else {
      await expect(table.locator("tbody tr")).toHaveCount(95);
      await sendOpenViewEvent(page, "invalidate", { entity: "users" });
      const notice = page
        .getByRole("status")
        .filter({ hasText: "New updates available" });
      await expect(notice).toBeVisible();
      deny = true;
      await notice
        .getByRole("button", { name: "Refresh", exact: true })
        .click();
    }
    await expect(table).toHaveCount(0);
    await expect(
      page.getByText("Only administrators can see people", { exact: true }),
    ).toBeVisible();
    // Visit Groups and return to People: zero cached people flash back.
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Groups", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Groups" }),
    ).toBeVisible();
    holdReturnRead = true;
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "People", exact: true })
      .click();
    await holdReturn.entered;
    await expect(table.locator("tbody tr")).toHaveCount(0);
    await expect(page.getByText("Later 000")).toHaveCount(0);
    await expect(
      page.getByRole("status").filter({ hasText: "Loading people…" }),
    ).toBeVisible();
    holdReturn.release();
    await expect(table).toHaveCount(0);
    await expect(
      page.getByText("Only administrators can see people", { exact: true }),
    ).toBeVisible();
  });
}

test("access loss with over 100 rows and an open sheet clears rows and sheet immediately", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 150, 700);
  await page.goto("/access?view=people");
  await expect(
    page
      .getByRole("table", { name: "People", exact: true })
      .locator("tbody tr"),
  ).toHaveCount(50);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect
    .poll(() => api.listReads.some((q) => q.get("offset") === "45"))
    .toBe(true);
  await page
    .getByRole("button", { name: "Manage Later 050", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Later 050", exact: true }),
  ).toBeVisible();
  // Deny subsequent page-3 fetch while sheet is open.
  api.on("GET", "/api/users", (route) =>
    route.fulfill({ status: 403, json: { detail: "Forbidden" } }),
  );
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    page.getByRole("dialog", { name: "Later 050", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("table", { name: "People", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Only administrators can see people", { exact: true }),
  ).toBeVisible();
});

test("switching organization or account clears People so no previous row appears", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const otherOrg = {
    org_id: "00000000-0000-4000-8000-000000000202",
    name: "Second Org",
    slug: "second-org",
    role: "admin" as const,
  };
  let activeOrg: string = defaultOrganization.org_id;
  let activeUser = ids.rosa;
  const api = await mockAccessApi(page);
  api.on("GET", "/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: activeUser,
        organization_id: activeOrg,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  api.on("GET", "/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: activeUser,
        role: "admin",
        memberships: [{ ...defaultOrganization, role: "admin" }, otherOrg],
        current_organization: {
          ...(activeOrg === otherOrg.org_id
            ? otherOrg
            : { ...defaultOrganization, role: "admin" }),
          access: [],
        },
      }),
    }),
  );
  api.on("POST", "/api/auth/session/organization", (route) => {
    const body = route.request().postDataJSON() as { org_id: string };
    activeOrg = body.org_id;
    return route.fulfill({
      json: authMeBody({
        id: activeUser,
        role: "admin",
        memberships: [{ ...defaultOrganization, role: "admin" }, otherOrg],
        current_organization: { ...otherOrg, access: [] },
      }),
    });
  });
  const holdOrgTwo = heldResponse();
  let holdOrgTwoOnce = true;
  api.on("GET", "/api/users", async (route) => {
    if (activeOrg === otherOrg.org_id) {
      if (holdOrgTwoOnce && activeUser === ids.rosa) {
        holdOrgTwoOnce = false;
        holdOrgTwo.enter();
        await holdOrgTwo.released;
      }
      const label =
        activeUser === ids.dee ? "Account Two Person" : "Org Two Person";
      const username =
        activeUser === ids.dee ? "account2_person" : "org2_person";
      const id = activeUser === ids.dee ? fixtureId(8882) : fixtureId(8881);
      return route.fulfill({
        json: {
          items: [
            {
              ...person({
                id,
                username,
                display_name: label,
              }),
              avatar_url: null,
              active_session_count: 0,
              mfa_verified_totp: null,
              mfa_observed_at: null,
              last_sign_in_at: null,
              last_active_at: null,
            },
          ],
          pagination: {
            limit: 50,
            offset: 0,
            count: 1,
            total: 1,
            has_more: false,
            total_is_capped: false,
          },
        },
      });
    }
    return "next";
  });

  await page.goto("/access?view=people");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table).toContainText("Ben Cruz");

  // Switch organization through the sidebar menu.
  await page
    .getByRole("button", { name: "Organization: Slate Operations" })
    .click();
  await page.getByRole("menuitem", { name: /^Second Org/ }).click();
  await expect(page).toHaveURL(/\/openview/);
  await expect(table).toHaveCount(0);
  await expect(page.getByText("Ben Cruz")).toHaveCount(0);
  // Open People in the switched organization via the sidebar (same tab).
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("button", { name: "Access", exact: true }).click();
  await nav.getByRole("link", { name: "People", exact: true }).click();
  await holdOrgTwo.entered;
  await expect(table.locator("tbody tr")).toHaveCount(0);
  await expect(page.getByText("Ben Cruz")).toHaveCount(0);
  holdOrgTwo.release();
  await expect(table).toContainText("Org Two Person");
  await expect(table).not.toContainText("Ben Cruz");

  // Switch account: reload with a different verified user id.
  activeUser = ids.dee;
  await page.reload();
  await expect(table).toContainText("Account Two Person");
  await expect(table).not.toContainText("Org Two Person");
  await expect(table).not.toContainText("Ben Cruz");
});

test("page-2 403 while a page-1 live check is in flight clears cache and ignores the late 200 and Groups return", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page, { autoResync: true });
  const api = await mockAccessApi(page);
  api.on("GET", "/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: ids.rosa,
        organization_id: defaultOrganization.org_id,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  api.users.clear();
  addPeople(api, 120, 700);
  const holdPage1 = heldResponse();
  let page1HoldArmed = false;
  let page1LateDone!: () => void;
  const latePage1Finished = new Promise<void>((resolve) => {
    page1LateDone = resolve;
  });
  let page2Denied = false;
  let holdReturn = false;
  const returnHold = heldResponse();
  let denyReturn = true;

  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("offset") === "0" && page1HoldArmed) {
      page1HoldArmed = false;
      holdPage1.enter();
      await holdPage1.released;
      await route
        .fulfill({
          json: {
            items: [
              {
                ...person({
                  id: fixtureId(9995),
                  username: "late_page1_secret",
                  display_name: "Late Page 1 Secret",
                }),
                avatar_url: null,
                active_session_count: 0,
                mfa_verified_totp: null,
                mfa_observed_at: null,
                last_sign_in_at: null,
                last_active_at: null,
              },
            ],
            pagination: {
              limit: 50,
              offset: 0,
              count: 1,
              total: 1,
              has_more: false,
              total_is_capped: false,
            },
          },
        })
        .catch(() => {});
      page1LateDone();
      return;
    }
    if (query.get("offset") === "45" && page2Denied) {
      return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
    }
    if (query.get("offset") === "0" && holdReturn) {
      holdReturn = false;
      returnHold.enter();
      await returnHold.released;
      if (denyReturn) {
        return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
      }
      return "next" as const;
    }
    return "next" as const;
  });

  await page.goto("/access?view=people");
  await expectOpenEventStream(page);
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);

  page1HoldArmed = true;
  page2Denied = true;
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  await holdPage1.entered;

  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    page.getByText("Only administrators can see people", { exact: true }),
  ).toBeVisible();
  await expect(table).toHaveCount(0);

  // (a) Late 200 answer for the in-flight page-1 check must restore nothing.
  holdPage1.release();
  await latePage1Finished;
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await expect(table).toHaveCount(0);
  await expect(page.getByText("Late Page 1 Secret")).toHaveCount(0);
  await expect(
    page.getByText("Only administrators can see people", { exact: true }),
  ).toBeVisible();

  // (b) Visiting Groups and returning to People shows zero old rows while the new read runs.
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Groups", exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Groups" }),
  ).toBeVisible();
  holdReturn = true;
  denyReturn = true;
  await nav.getByRole("link", { name: "People", exact: true }).click();
  await returnHold.entered;
  await expect(table.locator("tbody tr")).toHaveCount(0);
  await expect(page.getByText("Later 000")).toHaveCount(0);
  await expect(page.getByText("Late Page 1 Secret")).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "Loading people…" }),
  ).toBeVisible();
  returnHold.release();
  await expect(
    page.getByText("Only administrators can see people", { exact: true }),
  ).toBeVisible();
});

test("suspending during page 2 load clears Loading more and loads again once resumed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  let addressAllowed = true;
  api.on("GET", "/api/auth/session", async (route) => {
    if (!addressAllowed)
      return route.fulfill({
        status: 403,
        json: { detail: { code: "ip_not_allowed", message: "Not allowed" } },
      });
    return route.fulfill({
      json: {
        authenticated: true,
        user_id: ids.rosa,
        organization_id: defaultOrganization.org_id,
        default_organization_blocked: null,
        setup_required: false,
      },
    });
  });
  api.users.clear();
  addPeople(api, 120, 700);
  const page2Hold = heldResponse();
  let holdPage2Once = true;
  let page2Reads = 0;
  api.on("GET", "/api/users", async (route) => {
    const later =
      new URL(route.request().url()).searchParams.get("offset") === "45";
    if (later) page2Reads += 1;
    if (later && holdPage2Once) {
      holdPage2Once = false;
      page2Hold.enter();
      await page2Hold.released;
    }
    return "next" as const;
  });

  await page.goto("/access?view=people");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);

  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page2Hold.entered;
  await expect(page.locator('[data-slot="infinite-list-end"]')).toContainText(
    "Loading more…",
  );

  // The network gate covers and pauses the workspace, then opens the same list.
  addressAllowed = false;
  await page.evaluate(() =>
    window.dispatchEvent(new Event("slateops:session-recheck")),
  );
  const gate = page.getByRole("dialog").filter({
    hasText: "Access from this address is not allowed",
  });
  await expect(gate).toBeVisible();
  const covered = page.locator('table[aria-label="People"] tbody tr');
  await expect(
    page.locator('[data-slot="infinite-list-end"]'),
  ).not.toContainText("Loading more…");
  page2Hold.release();
  await settleReact(page);
  await expect(covered).toHaveCount(50);
  expect(page2Reads).toBe(1);

  addressAllowed = true;
  await gate.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(gate).toBeHidden();
  await expect(table.locator("tbody tr")).toHaveCount(95);
  expect(page2Reads).toBe(2);
});

test("an old link with a page and a page size opens the first row with its filter", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  addPeople(api, 60, 700);
  await page.goto("/access?view=people&status=active&page=3&page_size=10");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await expect(page.getByRole("button", { name: /^Status:/ })).toContainText(
    "Active",
  );
  expect(api.listReads.length).toBeGreaterThan(0);
  for (const query of api.listReads)
    expect(Object.fromEntries(query)).toMatchObject({
      status: "active",
      offset: "0",
      limit: "50",
    });
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(
    0,
  );
});
