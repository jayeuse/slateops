import type { Locator, Page } from "@playwright/test";

import {
  answeredHeaders,
  expect,
  expectAnsweredReference,
  expectNoHorizontalScroll,
  signedInAs,
  test,
} from "./helpers/test";

// Manage → System health → Graphs and Logs & details (LU-C1, LU-C6, LU-C7,
// LU-C9): the installation owner's live figures, their 5-second poll, Pause,
// a failed poll that keeps the last figures, and no live views for anyone
// else. The collection rules behind
// the figures are owned by backend/tests/runtime/test_system_usage.py.

test.use({ trace: "off", screenshot: "off", video: "off" });

const ownerId = "00000000-0000-4000-8000-000000000012";

const usageBody = () => ({
  sampled_at: "2026-11-02T10:45:00Z",
  collecting_since: "2026-11-02T10:30:00Z",
  process_count: 3,
  machine: {
    cpu_percent: 42,
    cpu_count: 4,
    memory_used_bytes: 4_000_000_000,
    memory_total_bytes: 8_000_000_000,
  },
  history: [
    { at: "2026-11-02T10:44:50Z", cpu_percent: 30, memory_percent: 40 },
    { at: "2026-11-02T10:44:55Z", cpu_percent: 36, memory_percent: 45 },
    { at: "2026-11-02T10:45:00Z", cpu_percent: 42, memory_percent: 50 },
  ],
  processes: [
    {
      label: "API server",
      cpu_percent: 140,
      memory_bytes: 900_000_000,
      started_at: "2026-11-02T09:00:00Z",
    },
    {
      label: "API launcher",
      cpu_percent: 1.5,
      memory_bytes: 100_000_000,
      started_at: "2026-11-02T08:59:00Z",
    },
    {
      label: "API worker",
      cpu_percent: 3.5,
      memory_bytes: 500_000_000,
      started_at: "2026-11-02T09:05:00Z",
    },
  ],
  database_connections: [
    { part: "data", label: "Saving and loading your data", open: 5, busy: 2 },
    { part: "signing_in", label: "Signing in", open: 3, busy: null },
  ],
  jobs: {
    workers: [
      {
        key: "automations",
        state: "running",
        last_seen_at: "2026-11-02T10:44:30Z",
      },
      {
        key: "report_scheduling",
        state: "running",
        last_seen_at: "2026-11-02T10:44:30Z",
      },
      {
        key: "comms_jobs",
        state: "running",
        last_seen_at: "2026-11-02T10:44:30Z",
      },
      {
        key: "provider_signout",
        state: "running",
        last_seen_at: "2026-11-02T10:44:30Z",
      },
      {
        key: "backup_runner",
        state: "running",
        last_seen_at: "2026-11-02T10:44:30Z",
      },
    ],
    active: [
      { kind: "report_scheduling", state: "running", count: 2 },
      { kind: "comms_jobs", state: "waiting", count: 1 },
    ],
  },
  storage: {
    database_bytes: 25_000_000,
    files_bytes: 12_000_000,
    disk_used_bytes: 40_000_000_000,
    disk_total_bytes: 100_000_000_000,
    pool_open: 4,
    pool_max: 20,
  },
  database_history: [
    { at: "2026-11-01T10:45:00Z", database_bytes: 24_000_000, data_ms: 4 },
    { at: "2026-11-02T10:45:00Z", database_bytes: 25_000_000, data_ms: 6 },
  ],
  request_summary: {
    total: 42,
    ok: 40,
    client_error: 1,
    failed: 1,
  },
  request_timeline: [
    { at: "2026-11-02T10:44:00Z", ok: 20, client_error: 1, failed: 0 },
    { at: "2026-11-02T10:45:00Z", ok: 20, client_error: 0, failed: 1 },
  ],
  routes: [
    {
      method: "GET",
      route: "/api/records/{record_id}",
      count: 30,
      p50_ms: 20,
      p95_ms: 90,
      max_ms: 140,
      failed: 1,
    },
    {
      method: "POST",
      route: "/api/comms/messages",
      count: 12,
      p50_ms: 40,
      p95_ms: 120,
      max_ms: 200,
      failed: 0,
    },
  ],
  requests: [
    {
      at: "2026-11-02T10:44:59Z",
      method: "GET",
      route: "/api/records/{record_id}",
      status: 500,
      duration_ms: 140,
      reference: "11111111",
    },
    {
      at: "2026-11-02T10:44:58Z",
      method: "GET",
      route: "/api/comms/messages",
      status: 200,
      duration_ms: 12,
      reference: "22222222",
    },
  ],
});

/** Answers `/api/system/usage` from a state the journey can change mid-run. */
async function installUsage(page: Page) {
  const state = {
    body: usageBody(),
    failing: false,
    reads: 0,
  };
  await page.route("**/api/system/usage", (route) => {
    state.reads += 1;
    return state.failing
      ? route.fulfill({
          status: 500,
          headers: answeredHeaders,
          json: { detail: "Usage unavailable" },
        })
      : route.fulfill({
          headers: { "Cache-Control": "no-store" },
          json: state.body,
        });
  });
  return state;
}

/** Every `/api` path the page requests, in order. */
function watchApi(page: Page) {
  const paths: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) paths.push(url.pathname);
  });
  return paths;
}

/**
 * Runs the paused clock until the target shows. The page draws an answer on
 * its next tick, and the answer can arrive after any one step.
 */
async function runClockUntilVisible(page: Page, target: Locator) {
  await expect(async () => {
    await page.clock.runFor(100);
    await expect(target).toBeVisible({ timeout: 100 });
  }).toPass({ timeout: 5_000 });
}

const summary = (page: Page) =>
  page.getByRole("region", { name: "Live usage summary" });
const machineChart = (page: Page) =>
  page.getByRole("region", { name: "CPU & memory (last 15 min)" });
const databaseChart = (page: Page) =>
  page.getByRole("region", { name: "Database & storage (last 30 days)" });
const routesChart = (page: Page) =>
  page.getByRole("region", { name: "Which requests take time (last 15 min)" });
const trafficChart = (page: Page) =>
  page.getByRole("region", {
    name: "Request traffic & errors (last 15 min)",
  });
const logCard = (page: Page) =>
  page.getByRole("region", { name: "Live request log" });

async function openUsage(page: Page) {
  await page.clock.install();
  await signedInAs(page, { id: ownerId, role: "admin", operator: true });
  const state = await installUsage(page);
  await page.goto("/manage?view=health&show=graphs");
  await expect(
    page.getByRole("heading", { level: 1, name: "System health", exact: true }),
  ).toBeVisible();
  await expect(summary(page).getByText("42%", { exact: true })).toBeVisible();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  return state;
}

test("the owner reads the live figures, both charts, the request log, and can pause the poll", async ({
  page,
}) => {
  const state = await openUsage(page);

  // The four tiles: CPU, Memory, Active jobs, Requests (15 min).
  await expect(
    summary(page).getByText("4 cores", { exact: true }),
  ).toBeVisible();
  await expect(summary(page).getByText("4 GB", { exact: true })).toBeVisible();
  await expect(
    summary(page).getByText("of 8 GB · 50%", { exact: true }),
  ).toBeVisible();
  await expect(summary(page).getByText("2", { exact: true })).toBeVisible();
  await expect(
    summary(page).getByText("1 waiting", { exact: true }),
  ).toBeVisible();
  await expect(summary(page).getByText("42", { exact: true })).toBeVisible();
  await expect(
    summary(page).getByText("1 failed", { exact: true }),
  ).toBeVisible();
  // LU-C1: more than one API process still reads as its own sentence.
  await expect(
    summary(page).getByText("Figures from 1 of 3 server processes", {
      exact: true,
    }),
  ).toBeVisible();

  // LU-C1: Graphs view opens first with all four charts.
  await expect(machineChart(page).locator(".recharts-area")).toHaveCount(2);
  await expect(databaseChart(page).locator(".recharts-area")).toHaveCount(1);
  await expect(
    databaseChart(page).getByText("4 / 20", { exact: true }),
  ).toBeVisible();
  await expect(routesChart(page).locator(".recharts-bar")).toHaveCount(2);
  await expect(trafficChart(page).locator(".recharts-bar")).toHaveCount(3);
  await expect(machineChart(page).locator('[role="application"]')).toHaveCount(
    1,
  );
  await expect(routesChart(page).locator('[role="application"]')).toHaveCount(
    1,
  );

  // A chart point names its own sample: CPU and its share of memory. Focus
  // starts at the first point and ArrowRight moves to the next one.
  const surface = machineChart(page).locator(".recharts-surface");
  await surface.focus();
  await page.keyboard.press("ArrowRight");
  await page.clock.runFor(50);
  await expect(
    machineChart(page).getByText("CPU 36% (4 cores)", { exact: true }),
  ).toBeVisible();
  await expect(
    machineChart(page).getByText(/^Memory 3\.6 GB \/ 8 GB$/),
  ).toBeVisible();

  // Switch to Logs & details to inspect processes, connections, and the full-height log.
  await page
    .getByRole("button", { name: "Logs & details", exact: true })
    .click();

  // Which uses what: the data part counts its busy connections, and a provider
  // role hides the active state instead of claiming zero (LU-C4).
  await expect(
    page
      .getByRole("region", { name: "Which uses what" })
      .getByText("5 open · 2 busy"),
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Which uses what" })
      .getByText("3 open · —"),
  ).toBeVisible();

  // LU-C9: the log is newest first and shows the 8-character reference only.
  const rows = logCard(page).getByRole("row");
  await expect(rows.nth(1)).toContainText("Failed");
  await expect(rows.nth(1)).toContainText("11111111");
  await expect(rows.nth(1)).toContainText("/api/records/{record_id}");
  await expect(rows.nth(2)).toContainText("OK");
  await expect(rows.nth(2)).toContainText("22222222");

  // Switch back to Graphs before testing Pause so charts remain visible.
  await page.getByRole("button", { name: "Graphs", exact: true }).click();
  await expect(machineChart(page)).toBeVisible();

  // LU-C6: one poll every 5 seconds, and Pause stops it.
  const before = state.reads;
  await page.clock.runFor(5_000);
  await expect.poll(() => state.reads).toBe(before + 1);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Resume", exact: true }),
  ).toBeVisible();
  await page.clock.runFor(15_000);
  expect(state.reads).toBe(before + 1);
  // The last figures stay on screen while paused.
  await expect(summary(page).getByText("42%", { exact: true })).toBeVisible();
});

/** Each graph card holds its whole chart: plot, axes, and legend. */
async function expectChartsInsideCards(page: Page) {
  for (const card of [
    machineChart(page),
    trafficChart(page),
    databaseChart(page),
    routesChart(page),
  ]) {
    const box = await card.boundingBox();
    const chart = await card.locator('[data-slot="chart"]').boundingBox();
    expect(box).not.toBeNull();
    expect(chart).not.toBeNull();
    if (box && chart) {
      expect(chart.height).toBeGreaterThan(60);
      expect(chart.y + chart.height).toBeLessThanOrEqual(box.y + box.height);
    }
  }
}

test("the graphs fit the window and read without hovering: no scrolling card, dated 30-day axis, every route labeled", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signedInAs(page, { id: ownerId, role: "admin", operator: true });
  const state = await installUsage(page);
  state.body = {
    ...usageBody(),
    routes: Array.from({ length: 10 }, (_, index) => ({
      method: "GET",
      route: `/api/route-${index}`,
      count: 10 + index,
      p50_ms: 10 + index,
      p95_ms: 100 + index * 10,
      max_ms: 300,
      failed: 0,
    })),
  };
  await page.goto("/manage?view=health&show=graphs");

  // The view switch is the shared segmented pill rail.
  await expect(
    page.locator('[data-slot="toggle-group"][data-variant="segmented"]', {
      has: page.getByRole("button", { name: "Logs & details", exact: true }),
    }),
  ).toBeVisible();

  // From 1280px the four graphs fill the window: no pane, no card, and not
  // the tab itself scrolls.
  await expect(routesChart(page).locator(".recharts-bar")).toHaveCount(2);
  await expect(page.locator("[data-usage-pane]")).toHaveCount(0);
  const scrolls = await page.evaluate(() =>
    [...document.querySelectorAll("#main-content *")]
      .filter((element) => element.scrollHeight > element.clientHeight + 1)
      .filter((element) =>
        ["auto", "scroll"].includes(getComputedStyle(element).overflowY),
      )
      .map((element) => element.className.toString()),
  );
  expect(scrolls).toEqual([]);
  await expectChartsInsideCards(page);

  // A 30-day chart names days on its axis, never a bare clock time.
  const databaseAxis = databaseChart(page).locator(
    ".recharts-xAxis-tick-labels",
  );
  await expect(databaseAxis.getByText("Nov 2", { exact: true })).toBeVisible();
  await expect(databaseAxis.getByText(/AM|PM/)).toHaveCount(0);

  // Every route has its own label, and its typical and slowest times print
  // beside its bar.
  await expect(
    routesChart(page).locator(
      ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value",
    ),
  ).toHaveCount(10);
  await expect(
    routesChart(page).getByText("19 · 190 ms", { exact: true }),
  ).toBeVisible();

  // A short window keeps every chart whole inside its card; the tab scrolls
  // as one page instead.
  await page.setViewportSize({ width: 1440, height: 700 });
  await expectChartsInsideCards(page);
});

/** Every element under the main content that scrolls its own content. */
async function scrollingElements(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll("#main-content *")]
      .filter(
        (element) =>
          (element.scrollHeight > element.clientHeight + 1 &&
            ["auto", "scroll"].includes(getComputedStyle(element).overflowY)) ||
          (element.scrollWidth > element.clientWidth + 1 &&
            ["auto", "scroll"].includes(getComputedStyle(element).overflowX)),
      )
      .map((element) => element.className.toString()),
  );
}

test("Logs & details fits the window and pages the request log, holding page 2 still (LU-C7, LU-C9)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signedInAs(page, { id: ownerId, role: "admin", operator: true });
  const state = await installUsage(page);
  const requestsAt = (newest: number) =>
    Array.from({ length: 30 }, (_, index) => ({
      at: new Date(
        Date.parse("2026-11-02T10:45:00Z") - (index - newest) * 2_000,
      ).toISOString(),
      method: "GET",
      route: `/api/route-${index - newest}`,
      status: index % 7 === 0 ? 500 : 200,
      duration_ms: 20 + index,
      reference: `ref${String(1000 + index - newest).padStart(5, "0")}`,
    }));
  state.body = {
    ...usageBody(),
    database_connections: [
      { part: "data", label: "Saving and loading your data", open: 5, busy: 2 },
      { part: "signing_in", label: "Signing in", open: 3, busy: null },
      { part: "files", label: "Files and pictures", open: 1, busy: null },
      { part: "other", label: "Other", open: 14, busy: null },
    ],
    requests: requestsAt(0),
  };
  await page.clock.install();
  await page.goto("/manage?view=health&show=logs");
  await expect(logCard(page).getByText("ref01000")).toBeVisible();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));

  // No card, pane, or table scrolls; the log pages instead.
  expect(await scrollingElements(page)).toEqual([]);
  const pager = logCard(page).getByRole("navigation", {
    name: "Live requests pages",
  });
  await expect(pager).toBeVisible();
  const firstPage = await logCard(page).getByRole("row").count();
  expect(firstPage).toBeGreaterThan(5);
  await expect(logCard(page).getByText(/^Showing 1–\d+ of 30$/)).toBeVisible();

  // Page 2 holds still while new requests arrive, and page 1 shows them.
  await pager.getByRole("button", { name: /next/i }).click();
  const secondRow = logCard(page).getByRole("row").nth(1);
  const held = await secondRow.textContent();
  state.body = { ...state.body, requests: requestsAt(3) };
  const before = state.reads;
  const answer = page.waitForResponse("**/api/system/usage");
  await page.clock.runFor(5_000);
  await expect.poll(() => state.reads).toBe(before + 1);
  await (await answer).finished();
  await page.clock.runFor(1_000);
  await expect(secondRow).toHaveText(held ?? "");
  await pager.getByRole("button", { name: /previous/i }).click();
  await runClockUntilVisible(page, logCard(page).getByText("ref00997"));
  await expect(logCard(page).getByText("ref00997")).toBeVisible();
});

test("a failed poll keeps the last figures and names the request reference", async ({
  page,
}) => {
  const state = await openUsage(page);

  state.failing = true;
  const before = state.reads;
  await page.clock.runFor(5_000);
  await expect.poll(() => state.reads).toBe(before + 1);
  const alert = summary(page).getByRole("alert");
  await runClockUntilVisible(page, alert);
  await expect(alert).toContainText(
    "Live usage could not be refreshed. The figures below are from the last successful update.",
  );
  await expectAnsweredReference(alert);
  // LU-C7: the figures keep still under the message.
  await expect(summary(page).getByText("42%", { exact: true })).toBeVisible();
  await expect(machineChart(page).locator(".recharts-area")).toHaveCount(2);
});

test("an administrator who does not own the installation gets System health with no live views and no usage read", async ({
  page,
}) => {
  await signedInAs(page, { id: ownerId, role: "admin", operator: false });
  const paths = watchApi(page);
  const state = await installUsage(page);
  // Even a link that asks for the graphs opens the status for everyone else.
  await page.goto("/manage?view=health&show=graphs");

  await expect(
    page.getByRole("heading", { level: 1, name: "System health", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Parts of Slate Operations" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Graphs", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Live usage", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator('[data-slot="page-subpages"]')).toHaveCount(0);

  expect(paths.filter((path) => path === "/api/system/usage")).toEqual([]);
  expect(state.reads).toBe(0);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const) {
  test(`the owner switches System health between Status, Graphs, and Logs & details under the header with 0px shift at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await signedInAs(page, { id: ownerId, role: "admin", operator: true });
    const state = await installUsage(page);
    await page.goto("/manage?view=health");

    // Status first, with the subpage switch under the description at the title's left edge.
    const subpages = page.locator('[data-slot="page-subpages"]');
    const views = subpages.getByRole("group", {
      name: "System health view",
    });
    await expect(views.getByRole("button")).toHaveText([
      "Status",
      "Graphs",
      "Logs & details",
    ]);
    const title = page.getByRole("heading", {
      level: 1,
      name: "System health",
      exact: true,
    });
    const description = page
      .locator('header:has([data-slot="page-title"]) p')
      .first();
    const [titleBox, descBox, viewsBox] = await Promise.all([
      title.boundingBox(),
      description.boundingBox(),
      views.boundingBox(),
    ]);
    expect(viewsBox!.y).toBeGreaterThanOrEqual(descBox!.y + descBox!.height);
    expect(Math.abs(viewsBox!.x - titleBox!.x)).toBeLessThanOrEqual(0.5);
    await expect(
      page.getByRole("region", { name: "Parts of Slate Operations" }),
    ).toBeVisible();
    expect(state.reads).toBe(0);
    await expect(
      page.getByRole("link", { name: "Live usage", exact: true }),
    ).toHaveCount(0);

    await views.getByRole("button", { name: "Graphs", exact: true }).click();
    await expect(page).toHaveURL(/[?&]show=graphs/);
    await expect(machineChart(page)).toBeVisible();
    const graphsBox = await views.boundingBox();
    expect(Math.abs(graphsBox!.x - viewsBox!.x)).toBe(0);
    expect(Math.abs(graphsBox!.y - viewsBox!.y)).toBe(0);

    await views
      .getByRole("button", { name: "Logs & details", exact: true })
      .click();
    await expect(logCard(page)).toBeVisible();
    const logsBox = await views.boundingBox();
    expect(Math.abs(logsBox!.x - viewsBox!.x)).toBe(0);
    expect(Math.abs(logsBox!.y - viewsBox!.y)).toBe(0);

    await views.getByRole("button", { name: "Status", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "Parts of Slate Operations" }),
    ).toBeVisible();
    const statusAgainBox = await views.boundingBox();
    expect(Math.abs(statusAgainBox!.x - viewsBox!.x)).toBe(0);
    expect(Math.abs(statusAgainBox!.y - viewsBox!.y)).toBe(0);
  });
}

test("an unavailable database connection or active-job read shows dashes instead of zero", async ({
  page,
}) => {
  await signedInAs(page, { id: ownerId, role: "admin", operator: true });
  await page.route("**/api/system/usage", (route) =>
    route.fulfill({
      headers: { "Cache-Control": "no-store" },
      json: {
        ...usageBody(),
        database_connections: null,
        jobs: { ...usageBody().jobs, active: null },
        storage: { ...usageBody().storage, pool_open: null },
      },
    }),
  );
  await page.goto("/manage?view=health&show=graphs");

  const dbPoolTile = databaseChart(page).getByText("DB pool").locator("..");
  await expect(dbPoolTile).toContainText("—");
  await expect(dbPoolTile).not.toContainText("0 / 20");
  await expect(summary(page).getByText("—", { exact: true })).toHaveCount(2);

  await page
    .getByRole("button", { name: "Logs & details", exact: true })
    .click();
  await expect(
    page
      .getByRole("region", { name: "Which uses what" })
      .getByText("Database connection counts are unavailable.", {
        exact: true,
      }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Active background jobs" })
      .getByText("Active job counts are unavailable.", { exact: true }),
  ).toBeVisible();
});

test("Live usage request log filters by Status and Speed chips with counts in light and dark at 1440px and 390px", async ({
  page,
}) => {
  await signedInAs(page, { id: ownerId, role: "admin", operator: true });
  const state = await installUsage(page);
  state.body = {
    ...usageBody(),
    requests: [
      {
        at: "2026-11-02T10:44:59Z",
        method: "GET",
        route: "/api/fail-slow",
        status: 500,
        duration_ms: 900,
        reference: "fail0001",
      },
      {
        at: "2026-11-02T10:44:58Z",
        method: "GET",
        route: "/api/fail-fast-a",
        status: 502,
        duration_ms: 80,
        reference: "fail0002",
      },
      {
        at: "2026-11-02T10:44:57Z",
        method: "GET",
        route: "/api/fail-fast-b",
        status: 404,
        duration_ms: 60,
        reference: "fail0003",
      },
      {
        at: "2026-11-02T10:44:56Z",
        method: "GET",
        route: "/api/ok-slow",
        status: 200,
        duration_ms: 750,
        reference: "slow0001",
      },
      {
        at: "2026-11-02T10:44:55Z",
        method: "GET",
        route: "/api/ok-fast",
        status: 200,
        duration_ms: 25,
        reference: "good0001",
      },
    ],
  };
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.route("**/api/users/*/preferences", (route) =>
      route.fulfill({
        json: {
          user_id: new URL(route.request().url()).pathname.split("/")[3],
          theme,
          appearance: { motion: "reduce", keyboard_shortcuts: true },
        },
      }),
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/manage?view=health&show=logs");
    const card = logCard(page);
    const bar = card.getByRole("region", {
      name: "Filter requests",
      exact: true,
    });
    await expect(bar.getByRole("searchbox")).toHaveCount(0);
    await expect(
      bar.getByRole("button", { name: "Filter", exact: true }),
    ).toHaveCount(0);
    await expect(
      bar.getByRole("button", { name: "Clear all", exact: true }),
    ).toHaveCount(0);
    await expect(bar.getByRole("button").first()).toHaveAccessibleName(
      "Status: all",
    );
    await expectNoHorizontalScroll(page);

    const statusChip = bar.getByRole("button", {
      name: "Status: all",
      exact: true,
    });
    await statusChip.click();
    const statusDialog = page.getByRole("dialog", {
      name: "Status filter",
      exact: true,
    });
    const failedOption = statusDialog.getByRole("radio", {
      name: /Failed only/,
    });
    await expect(
      statusDialog.getByRole("radio", { name: /All/ }),
    ).toContainText("5");
    await expect(failedOption).toContainText("3");
    await failedOption.click();
    await page.keyboard.press("Escape");
    await expect(
      bar.getByRole("button", { name: "Status: Failed only", exact: true }),
    ).toHaveClass(/bg-action-tint/);
    await expect(card.locator("tbody tr")).toHaveCount(3);
    await expect(
      bar.getByRole("button", { name: "Clear all", exact: true }),
    ).toHaveCount(0);

    await bar.getByRole("button", { name: "Speed: all", exact: true }).click();
    const speedDialog = page.getByRole("dialog", {
      name: "Speed filter",
      exact: true,
    });
    // Counts reflect the rows that already pass Status: Failed only (3 rows, 1 slow).
    const slowOption = speedDialog.getByRole("radio", { name: /> 500 ms/ });
    await expect(speedDialog.getByRole("radio", { name: /All/ })).toContainText(
      "3",
    );
    await expect(slowOption).toContainText("1");
    await slowOption.click();
    await page.keyboard.press("Escape");
    await expect(card.locator("tbody tr")).toHaveCount(1);
    await expect(card).toContainText("fail0001");

    // Reopen Status while Speed: > 500 ms is active: counts reflect the 2 slow rows (1 failed).
    await bar
      .getByRole("button", { name: "Status: Failed only", exact: true })
      .click();
    const filteredStatusDialog = page.getByRole("dialog", {
      name: "Status filter",
      exact: true,
    });
    await expect(
      filteredStatusDialog.getByRole("radio", { name: /All/ }),
    ).toContainText("2");
    await expect(
      filteredStatusDialog.getByRole("radio", { name: /Failed only/ }),
    ).toContainText("1");
    await page.keyboard.press("Escape");

    // Keyboard Clear all returns focus to the first chip when no + Filter or search exists.
    const clearAll = bar.getByRole("button", {
      name: "Clear all",
      exact: true,
    });
    await clearAll.focus();
    await page.keyboard.press("Enter");
    await expect(card.locator("tbody tr")).toHaveCount(5);
    await expect(
      bar.getByRole("button", { name: "Status: all", exact: true }),
    ).toBeFocused();

    // Unfiltered Speed count shows both slow requests (2 of 5).
    await bar.getByRole("button", { name: "Speed: all", exact: true }).click();
    const unfilteredSpeed = page.getByRole("dialog", {
      name: "Speed filter",
      exact: true,
    });
    await expect(
      unfilteredSpeed.getByRole("radio", { name: /> 500 ms/ }),
    ).toContainText("2");
    await unfilteredSpeed.getByRole("radio", { name: /> 500 ms/ }).click();
    await page.keyboard.press("Escape");
    await expect(unfilteredSpeed).toBeHidden();
    const removeSpeed = bar.getByRole("button", {
      name: "Remove filter: Speed",
      exact: true,
    });
    await removeSpeed.focus();
    await page.keyboard.press("Enter");
    await expect(
      bar.getByRole("button", { name: "Status: all", exact: true }),
    ).toBeFocused();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      bar.getByRole("button", { name: "Status: all", exact: true }),
    ).toBeVisible();
    await expect(
      bar.getByRole("button", { name: "Speed: all", exact: true }),
    ).toHaveCount(0);
    const addFilter = bar.getByRole("button", { name: "Filter", exact: true });
    await addFilter.click();
    await expect(page.getByRole("menuitem")).toHaveText(["Speed"]);
    await page.getByRole("menuitem", { name: "Speed", exact: true }).click();
    const speedPhoneDialog = page.getByRole("dialog", {
      name: "Speed filter",
      exact: true,
    });
    await expect(speedPhoneDialog).toBeVisible();
    await expect(addFilter).toBeVisible();
    await expect(
      speedPhoneDialog.getByRole("radio", { name: /All/ }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(speedPhoneDialog).toBeHidden();
    await expect(addFilter).toBeFocused();
    await expectNoHorizontalScroll(page);
  }
});
