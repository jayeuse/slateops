import {
  authMeBody,
  expect,
  expectNoHorizontalScroll,
  settleReact,
  signedInSession,
  test,
  type Page,
} from "./helpers/test";
import { pageOf } from "../helpers/pagination";
import { wireBoard, wireWorkspace } from "../helpers/wire";
import {
  installOpenViewEventSource,
  sendOpenViewEvent,
} from "./helpers/openview-event-source";
import {
  directoryIds,
  installBoardApi,
  installBoardDirectory,
} from "./helpers/boards-api";
import { openedPanel } from "./helpers/settled";
import { settled } from "./helpers/layout";

const boardId = "00000000-0000-4000-8000-000000000021";
const userId = "00000000-0000-4000-8000-000000000022";
const board = wireBoard({
  id: boardId,
  name: "Authorized operations",
  description: null,
  level: "read",
  created_at: "2026-09-23T00:00:00Z",
  updated_at: "2026-09-23T00:00:00Z",
});

async function installServerBoards(page: Page) {
  await page.route("**/api/workspace", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        wireWorkspace({
          today: "2026-09-23",
        }),
      ),
    }),
  );
  await signedInSession(page, userId);
  await page.route("**/api/boards**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const reply = (status: number, body: unknown) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (path === "/api/boards")
      return reply(200, pageOf([board], { limit: 25 }));
    if (path === `/api/boards/${boardId}`) return reply(200, board);
    if (path === `/api/boards/${boardId}/my-access`)
      return reply(200, {
        level: "read",
        read: true,
        write: false,
        manage: false,
      });
    if (path === `/api/boards/${boardId}/post-authors`)
      return reply(200, pageOf([], { limit: 25 }));
    return reply(404, { detail: "Content route unavailable" });
  });
}

test("legacy sample Board URL cannot reveal browser-local Board content", async ({
  page,
}) => {
  await installServerBoards(page);
  await page.goto("/boards?board=sample-board-organization&section=posts");

  await expect(
    page.getByText("It may have been removed, or you may not have access."),
  ).toBeVisible();
  // The refusal leads to the Company board, and offers no Retry that cannot
  // succeed. No loading placeholder stays behind once there is no Board to
  // wait for.
  const main = page.locator("#main-content");
  await expect(
    main.getByText("This board is not available.", { exact: true }),
  ).toBeVisible();
  await expect(
    main.getByRole("link", { name: "Go to Company board" }),
  ).toHaveAttribute("href", "/boards");
  await expect(main.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await expect(main.locator(".animate-pulse")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Organization board" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Manage board" })).toHaveCount(
    0,
  );
});

test("Board content sections stay on the authorized UUID and fail closed when content APIs are unavailable", async ({
  page,
}) => {
  await installServerBoards(page);
  await page.goto(`/boards?board=${boardId}&section=calendar`);

  await expect(page.getByRole("heading", { name: board.name })).toBeVisible();
  await expect(
    page.getByText(
      "No events are shown. Try again, or ask a board manager to check your access.",
    ),
  ).toBeVisible();
  await expect(page.getByText("Manager-visible event")).toHaveCount(0);

  await page
    .getByRole("navigation", { name: `${board.name} announcements views` })
    .getByRole("link", { name: "Posts", exact: true })
    .click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/boards" &&
      url.searchParams.get("board") === boardId &&
      url.searchParams.get("section") === "posts",
  );
  await expect(
    page.getByText("Posts unavailable. Check your access or try again."),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Manager-visible post" }),
  ).toHaveCount(0);
});

/**
 * Holds the Board list request until the test releases it, with the page's
 * timers on a paused clock, so the skeleton delay and minimum are exact.
 */
async function openBoardsWithHeldList(page: Page) {
  await installServerBoards(page);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/boards**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/boards") await held;
    await route.fallback();
  });
  await page.clock.install({ time: new Date("2026-09-27T09:00:00Z") });
  await page.clock.pauseAt(new Date("2026-09-27T09:00:01Z"));
  await page.goto("/boards");
  // The title is data, so the held frame shows a bar, not a named heading.
  const region = page.locator('[data-slot="loading-region"]');
  await expect(region).toHaveAttribute("aria-busy", "true");
  await expect(
    page.getByRole("heading", { level: 1, name: "Boards" }),
  ).toHaveCount(0);
  return {
    region,
    label: page.getByRole("status").filter({ hasText: "Loading boards" }),
    release,
  };
}

test("a slow Board list shows its skeleton only after 300ms, and for at least 300ms", async ({
  page,
}) => {
  const { region, label, release } = await openBoardsWithHeldList(page);
  // The loading shell never shows sample Board content.
  const loadingHtml = await page.locator("main").innerHTML();
  expect(loadingHtml).not.toContain("Organization board");
  expect(loadingHtml).not.toContain("sample-board");

  await page.clock.runFor(250);
  await expect(label).toHaveCount(0);
  await page.clock.runFor(100);
  await expect(label).toHaveCount(1);

  // The list arrives 50ms after the skeleton shows; the skeleton stays to 300ms.
  await page.clock.runFor(50);
  const listed = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/boards",
  );
  release();
  await listed;
  await page.clock.runFor(100);
  await expect(label).toHaveCount(1);
  // The frame already names the Board; the region still holds its skeleton.
  await expect(region).toHaveAttribute("aria-busy", "true");
  await page.clock.runFor(200);
  // Count, never wait: a waiting read would block the paused clock it needs.
  const settled = page.locator(
    '[data-slot="loading-region"][aria-busy="false"]',
  );
  await expect
    .poll(
      async () => {
        await page.clock.runFor(1);
        return settled.count();
      },
      { intervals: [50] },
    )
    .toBe(1);
  // The region now holds the Board's posts (here, its fail-closed notice).
  // Its answer also reaches the page on the paused clock.
  const notice = region.getByText(
    "Posts unavailable. Check your access or try again.",
  );
  await expect
    .poll(
      async () => {
        await page.clock.runFor(1);
        return notice.count();
      },
      { intervals: [50] },
    )
    .toBe(1);
  await expect(
    region.getByText("Posts unavailable. Check your access or try again."),
  ).toBeVisible();
  await expect(label).toHaveCount(0);
});

test("a Board list that arrives within 300ms never shows the skeleton", async ({
  page,
}) => {
  const { region, label, release } = await openBoardsWithHeldList(page);
  await page.clock.runFor(200);
  release();
  await expect(page.getByRole("heading", { name: board.name })).toBeVisible();
  await expect(region).toHaveAttribute("aria-busy", "false");
  await page.clock.runFor(1_000);
  await expect(label).toHaveCount(0);
});

// docs/specs/boards-relayout.md P1: the sidebar rows, the breadcrumb, the
// page header and All boards (BR1–BR9, BR41, BR47, BF-7).

const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "Main navigation" });
const crumbs = (page: Page) =>
  page.getByRole("navigation", { name: "breadcrumb" });

test("a department's Announcements row opens its board by department, and a Board link to it is replaced in place", async ({
  page,
}) => {
  await installBoardApi(page, () => true);
  await installBoardDirectory(page);
  const postId = "00000000-0000-4000-8000-000000000041";
  await page.goto("/platform?section=search");
  await page.goto(
    `/boards?board=${directoryIds.sales}&section=posts&post=${postId}&keep=chosen`,
  );
  // The shell reads the address alone: the department, never the Board id.
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("department") === directoryIds.salesDepartment &&
      !url.searchParams.has("board") &&
      url.searchParams.get("section") === "posts" &&
      url.searchParams.get("post") === postId &&
      url.searchParams.get("keep") === "chosen",
  );
  // The post link still opens its post; this one is not on the board.
  await expect(
    page.getByRole("article", { name: "This post is not available." }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 1, name: "Sales announcements" }),
  ).toBeVisible();
  const salesPages = sidebar(page).getByRole("list", { name: "Sales pages" });
  await expect(salesPages.getByRole("link")).toHaveText([
    "Dashboard",
    "Announcements",
    "Automations",
    "Contacts",
  ]);
  const row = salesPages.getByRole("link", { name: "Announcements" });
  await expect(row).toHaveAttribute(
    "href",
    `/boards?department=${directoryIds.salesDepartment}`,
  );
  await expect(row).toHaveAttribute("aria-current", "page");
  await expect(crumbs(page)).toHaveText(/^Sales\s*Announcements$/);
  // A department's board is not a Boards row, so that group stays closed.
  await expect(
    sidebar(page).getByRole("link", { name: "Company", exact: true }),
  ).toHaveCount(0);
  // The replace kept one history entry: Back leaves Boards.
  await page.goBack();
  await expect(page).toHaveURL(/\/platform\?section=search$/);
});

test("the Boards group lists My calendar, Company, the active project boards by name and All boards, read once", async ({
  page,
}) => {
  await installBoardApi(page, () => true);
  const directory = await installBoardDirectory(page);
  await page.goto("/platform?section=search");
  const nav = sidebar(page);
  await expect(
    nav.getByRole("button", { name: "Boards", exact: true }),
  ).toBeVisible();
  await nav.getByRole("button", { name: "Boards", exact: true }).click();
  await openedPanel(nav.getByRole("button", { name: "Boards", exact: true }));
  const rows = nav.getByRole("list", { name: "Boards" });
  await expect(rows.getByRole("link")).toHaveText([
    "My calendar",
    "Company",
    "Customer Renewal",
    "Fleet Reliability",
    "All boards",
  ]);
  await expect(rows.getByRole("link", { name: "My calendar" })).toHaveAttribute(
    "href",
    "/boards?section=my-calendar",
  );
  await expect(rows.getByRole("link", { name: "Company" })).toHaveAttribute(
    "href",
    "/boards",
  );
  await expect(
    rows.getByRole("link", { name: "Fleet Reliability" }),
  ).toHaveAttribute("href", `/boards?board=${directoryIds.fleet}`);
  await expect(rows.getByRole("link", { name: "All boards" })).toHaveAttribute(
    "href",
    "/boards?section=all",
  );
  await rows.getByRole("link", { name: "Fleet Reliability" }).click();
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Fleet Reliability announcements",
    }),
  ).toBeVisible();
  await expect(
    rows.getByRole("link", { name: "Fleet Reliability" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(crumbs(page)).toHaveText(/^Boards\s*Fleet Reliability$/);
  // The page reads the list the sidebar already holds.
  expect(directory.listQueries).toHaveLength(1);

  await rows.getByRole("link", { name: "Company" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Company announcements" }),
  ).toBeVisible();
  await expect(rows.getByRole("link", { name: "Company" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(crumbs(page)).toHaveText(/^Boards\s*Company$/);

  // The collapsed rail's Boards button opens the sidebar on the group.
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(rows).toHaveCount(0);
  await nav.getByRole("button", { name: "Boards", exact: true }).click();
  await expect(rows.getByRole("link", { name: "Company" })).toBeVisible();
});

test("a Board page has one header: the title, the level, one meta line, tabs and the tab's primary", async ({
  page,
}) => {
  await installBoardApi(page, () => true);
  await installBoardDirectory(page);
  await page.goto("/boards?section=overview");
  // A retired Overview link opens Company's Posts.
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("section") === "posts" &&
      !url.searchParams.has("board"),
  );
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText("Company announcements");
  await expect(page.getByText("Manager", { exact: true })).toBeVisible();
  const tabs = page.getByRole("navigation", {
    name: "Company announcements views",
  });
  await expect(tabs.getByRole("link")).toHaveText([
    "Posts",
    "Calendar",
    "Kanban",
    "Gantt",
  ]);
  await expect(tabs.getByRole("link", { name: "Posts" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page.getByRole("button", { name: "New post", exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Board settings", exact: true }),
  ).toBeVisible();
  for (const gone of ["Board menu", "Refresh", "Switch board"])
    await expect(
      page.getByRole("button", { name: gone, exact: true }),
    ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { level: 2, name: "Posts", exact: true }),
  ).toHaveCount(0);

  await tabs.getByRole("link", { name: "Calendar" }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("section") === "calendar" &&
      !url.searchParams.has("board"),
  );
  await expect(
    page.getByRole("button", { name: "New event", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New post", exact: true }),
  ).toHaveCount(0);
});

test("on a phone a board header is two short rows, the whole title, then the tabs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installBoardApi(page, () => true);
  await installBoardDirectory(page);
  await page.goto(`/boards?board=${directoryIds.fleet}&section=posts`);
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText("Fleet Reliability announcements");
  // Row 1: the title wraps instead of cutting, with the level chip beside it.
  expect(
    await title.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  const titleBox = (await title.boundingBox())!;
  expect(titleBox.height).toBeGreaterThan(48);
  const chip = (await page
    .getByRole("main")
    .getByText("Manager", { exact: true })
    .boundingBox())!;
  expect(chip.y).toBeGreaterThanOrEqual(titleBox.y);
  expect(chip.y + chip.height).toBeLessThanOrEqual(
    titleBox.y + titleBox.height,
  );
  // The chip sits on the title's first line (30px), not in the middle of
  // the wrapped title.
  expect(Math.abs(chip.y + chip.height / 2 - (titleBox.y + 15))).toBeLessThan(
    3,
  );
  // Row 2: Board settings and the tab's primary, side by side, at 44px.
  const settings = (await page
    .getByRole("button", { name: "Board settings", exact: true })
    .boundingBox())!;
  // The header's primary comes first; the empty list offers it too.
  const primary = (await page
    .getByRole("button", { name: "New post", exact: true })
    .first()
    .boundingBox())!;
  expect(settings.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
  expect(Math.abs(primary.y - settings.y)).toBeLessThan(1);
  expect(settings).toMatchObject({ width: 44, height: 44 });
  expect(primary.height).toBeGreaterThanOrEqual(44);
  // Then the tabs; the meta line waits for a wider screen.
  const tabs = (await page
    .getByRole("navigation", { name: "Fleet Reliability announcements views" })
    .boundingBox())!;
  expect(tabs.y).toBeGreaterThanOrEqual(settings.y + settings.height);
  await expect(page.getByText("Project groups read and post")).toBeHidden();

  // A department board's mark leads the first row.
  await page.goto(`/boards?department=${directoryIds.salesDepartment}`);
  await expect(title).toHaveText("Sales announcements");
  const mark = (await page
    .getByRole("main")
    .locator('[data-sandbox-part="identity"]')
    .first()
    .boundingBox())!;
  const salesTitle = (await title.boundingBox())!;
  expect(mark.x + mark.width).toBeLessThanOrEqual(salesTitle.x);
  expect(mark.y).toBeGreaterThanOrEqual(salesTitle.y);
  expect(mark.y + mark.height).toBeLessThanOrEqual(
    salesTitle.y + salesTitle.height,
  );

  // All boards: the title, then its primary.
  await page.goto("/boards?section=all");
  const allTitle = page.getByRole("heading", { level: 1, name: "All boards" });
  await expect(allTitle).toBeVisible();
  const allBox = (await allTitle.boundingBox())!;
  const create = (await page
    .getByRole("button", { name: "New project board", exact: true })
    .boundingBox())!;
  expect(create.y).toBeGreaterThanOrEqual(allBox.y + allBox.height);
  expect(create.y - (allBox.y + allBox.height)).toBeLessThanOrEqual(24);
  await expect(page.getByText("Every board you can read.")).toBeHidden();
});

test("All boards lists every readable board with its kind and level, searches, and shows archived boards", async ({
  page,
}) => {
  await installBoardApi(page, () => true);
  const directory = await installBoardDirectory(page);
  await page.goto("/boards?section=all");
  await expect(
    page.getByRole("heading", { level: 1, name: "All boards" }),
  ).toBeVisible();
  await expect(crumbs(page)).toHaveText(/^Boards\s*All boards$/);
  const list = page.getByRole("list", { name: "All boards", exact: true });
  await expect(list.getByRole("link")).toHaveCount(4);
  const sales = list.getByRole("link", { name: /^Sales/ });
  await expect(sales).toHaveAttribute(
    "href",
    `/boards?department=${directoryIds.salesDepartment}`,
  );
  await expect(sales).toContainText("Department");
  await expect(sales).toContainText("Manager");
  await expect(
    list.getByRole("link", { name: /^Fleet Reliability/ }),
  ).toContainText("Project");
  // No Board is open, so nothing reads one.
  expect(directory.detailReads).toEqual([]);

  await page.getByRole("searchbox", { name: "Search boards" }).fill("fleet");
  await expect(list.getByRole("link")).toHaveCount(1);
  await expect(list.getByRole("link")).toContainText("Fleet Reliability");
  expect(
    directory.listQueries.some(
      (query) => new URLSearchParams(query).get("search") === "fleet",
    ),
  ).toBe(true);
  await page.getByRole("searchbox", { name: "Search boards" }).fill("");
  const controls = page.getByRole("region", {
    name: "Search boards controls",
    exact: true,
  });
  await controls
    .getByRole("button", { name: "Status: active", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Status filter",
    exact: true,
  });
  await dialog.getByRole("radio", { name: "Archived", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(list.getByRole("link")).toHaveCount(1);
  await expect(list.getByRole("link")).toContainText("Spring Launch");

  await page
    .getByRole("button", { name: "New project board", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "New project board" }),
  ).toBeVisible();
  for (const gone of ["Board type", "Board status"])
    await expect(page.getByRole("combobox", { name: gone })).toHaveCount(0);
});

test("only administrators are offered a new project board on All boards", async ({
  page,
}) => {
  await installBoardApi(page, () => true);
  await installBoardDirectory(page, { level: "read" });
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: "00000000-0000-4000-8000-000000000012",
        role: "member",
        access: [],
        default_organization_blocked: null,
      }),
    }),
  );
  await page.goto("/boards?section=all");
  const list = page.getByRole("list", { name: "All boards", exact: true });
  await expect(list.getByRole("link", { name: /^Company/ })).toContainText(
    "Read",
  );
  await expect(
    page.getByRole("button", { name: "New project board", exact: true }),
  ).toHaveCount(0);
});

test("All boards Status chip switches Active and Archived with no + Filter or Sort, holds the list still, and fits 1440 and 390 in light and dark", async ({
  page,
}) => {
  await installBoardApi(page, () => true);
  await installBoardDirectory(page);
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
    await page.goto("/boards?section=all");
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /dark/ : /^(?!.*dark)/,
    );
    const controls = page.getByRole("region", {
      name: "Search boards controls",
      exact: true,
    });
    const search = controls.getByRole("searchbox", {
      name: "Search boards",
      exact: true,
    });
    const statusChip = controls.getByRole("button", {
      name: "Status: active",
      exact: true,
    });
    const list = page.getByRole("list", { name: "All boards", exact: true });
    await expect(list.getByRole("link")).toHaveCount(4);
    await expect(
      controls.getByRole("button", { name: "Filter", exact: true }),
    ).toHaveCount(0);
    await expect(controls.getByRole("combobox")).toHaveCount(0);
    await expect(
      controls.getByRole("button", { name: "Clear all", exact: true }),
    ).toHaveCount(0);
    await expect(statusChip).not.toHaveClass(/bg-action-tint/);

    const beforeY = (await list.boundingBox())?.y;
    await statusChip.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", {
      name: "Status filter",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("radio", { name: "Active", exact: true }),
    ).toBeFocused();
    expect((await list.boundingBox())?.y).toBe(beforeY);

    await dialog.getByRole("radio", { name: "Archived", exact: true }).click();
    const activeChip = controls.getByRole("button", {
      name: "Status: Archived",
      exact: true,
    });
    await expect(activeChip).toHaveClass(/bg-action-tint/);
    await expect(
      controls.getByRole("button", {
        name: "Remove filter: Status",
        exact: true,
      }),
    ).toBeVisible();
    await expect(list.getByRole("link")).toHaveCount(1);
    await expect(list.getByRole("link")).toContainText("Spring Launch");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(activeChip).toBeFocused();
    expect((await list.boundingBox())?.y).toBe(beforeY);

    await search.fill("missing");
    await expect(page.getByText("No boards match")).toBeVisible();
    await page
      .getByRole("button", { name: "Clear search", exact: true })
      .click();
    await expect(search).toHaveValue("");
    await expect(list.getByRole("link")).toContainText("Spring Launch");
    await expect(activeChip).toBeVisible();

    await search.fill("Spring");
    await expect(
      controls.getByRole("button", { name: "Clear all", exact: true }),
    ).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalScroll(page);
    const barBox = await controls.boundingBox();
    const searchBox = await search.boundingBox();
    expect(searchBox?.width ?? 0).toBeGreaterThanOrEqual(
      (barBox?.width ?? 0) - 2,
    );
    for (const control of [
      search,
      activeChip,
      controls.getByRole("button", {
        name: "Remove filter: Status",
        exact: true,
      }),
      controls.getByRole("button", { name: "Clear all", exact: true }),
    ])
      expect((await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
        44,
      );
    await activeChip.click();
    await expect(dialog).toBeVisible();
    await settled(page);
    expect(
      (
        await dialog
          .getByRole("radio", { name: "Archived", exact: true })
          .boundingBox()
      )?.height ?? 0,
    ).toBeGreaterThanOrEqual(44);
    await page.keyboard.press("Escape");

    await controls
      .getByRole("button", { name: "Clear all", exact: true })
      .click();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await expect(statusChip).toBeVisible();
    await expect(list.getByRole("link")).toHaveCount(4);
    await expect(
      controls.getByRole("button", { name: "Clear all", exact: true }),
    ).toHaveCount(0);
    await expectNoHorizontalScroll(page);

    await chooseBoardStatus(page, "Archived");
    await controls
      .getByRole("button", { name: "Remove filter: Status", exact: true })
      .click();
    await expect(search).toBeFocused();
    await expect(statusChip).toBeVisible();
    await expect(list.getByRole("link")).toHaveCount(4);
  }
});

async function chooseBoardStatus(page: Page, label: "Active" | "Archived") {
  await page
    .getByRole("region", { name: "Search boards controls", exact: true })
    .getByRole("button", { name: /^Status: / })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Status filter",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("radio", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

test("pressing Enter on Clear search in All boards empty state returns focus to the search box", async ({
  page,
}) => {
  await installBoardApi(page, () => true);
  await installBoardDirectory(page);
  await page.goto("/boards?section=all");
  const controls = page.getByRole("region", {
    name: "Search boards controls",
    exact: true,
  });
  const search = controls.getByRole("searchbox", {
    name: "Search boards",
    exact: true,
  });
  await search.fill("no-such-board");
  const clearSearch = page.getByRole("button", {
    name: "Clear search",
    exact: true,
  });
  await expect(clearSearch).toBeVisible();
  await search.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(clearSearch).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
});

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
]) {
  test(`a Board page does not scroll the document at ${viewport.width}px; its panel scrolls`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await installBoardApi(page, () => true);
    const published = "2026-09-24T00:00:00Z";
    const posts = Array.from({ length: 12 }, (_, index) => ({
      id: `00000000-0000-4000-8000-0000000005${String(index).padStart(2, "0")}`,
      board_id: directoryIds.company,
      author_id: "00000000-0000-4000-8000-000000000012",
      title: `Shift note ${index + 1}`,
      body: "Shifts start at 7. Bring the dock keys and sign the rota.",
      links: [],
      status: "published",
      publish_at: published,
      expires_at: null,
      pinned: false,
      important: false,
      has_file: false,
      has_image: false,
      post_revision: null,
      board_revision: 1,
      publication_number: index + 1,
      published_at: published,
      edited: false,
      created_at: published,
      updated_at: published,
    }));
    await installBoardDirectory(page, {
      posts: { [directoryIds.company]: posts },
    });
    await page.goto("/boards");
    await expect(page.getByText("Shift note 12")).toBeAttached();
    const scroll = await page.evaluate(() => ({
      document: document.documentElement.scrollHeight - window.innerHeight,
      panel: [...document.querySelectorAll("main *")].some(
        (element) =>
          element.scrollHeight > element.clientHeight + 1 &&
          ["auto", "scroll"].includes(getComputedStyle(element).overflowY),
      ),
    }));
    expect(scroll).toEqual({ document: 0, panel: true });
    const wall = page.getByRole("region", { name: "Posts", exact: true });
    const search = wall.getByRole("searchbox", { name: "Search posts" });
    await expect(search).toBeVisible();
    expect(
      (
        await search
          .locator("xpath=ancestor::*[@data-slot='input-group'][1]")
          .boundingBox()
      )?.height,
    ).toBeLessThanOrEqual(32);
    const headline = wall.getByRole("button", {
      name: /^Shift note 5( |$)/,
    });
    await expect(headline).toBeVisible();
    expect((await headline.boundingBox())?.height).toBeGreaterThanOrEqual(40);
    expect(
      await wall.evaluate((element) => {
        let node: HTMLElement | null = element.parentElement;
        while (node && node.tagName !== "MAIN") {
          if (
            node.scrollHeight > node.clientHeight + 1 &&
            ["auto", "scroll"].includes(getComputedStyle(node).overflowY)
          )
            return true;
          node = node.parentElement;
        }
        return false;
      }),
    ).toBe(true);
  });
}

/** Waits until the page has opened its event stream. */
function streamOpened(page: Page) {
  return page.waitForFunction(() => {
    const state = Reflect.get(window, "__openViewStreamState") as
      (() => { constructed: number }) | undefined;
    return (state?.().constructed ?? 0) > 0;
  });
}

/** Records the API requests a page sends. */
function recordApiRequests(page: Page) {
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/"))
      requests.push(`${request.method()} ${url.pathname}${url.search}`);
  });
  return requests;
}

/** Waits until the page stops reading: two polls in a row see no new request. */
async function requestsSettled(requests: string[]) {
  let previous = -1;
  await expect
    .poll(
      () => {
        const settled = requests.length === previous;
        previous = requests.length;
        return settled;
      },
      { intervals: [500] },
    )
    .toBe(true);
}

// A real cold load: the stream goes live 35 to 289 ms after the list answers,
// in every one of 95 measured loads, so the list and the board are read twice
// (docs/plans/ci-speed.md, R6). The export sent 28 requests in this order. A
// stream that lands after the posts have subscribed rereads those too, 35 in
// the export; that later order is known and stays out of this budget.
test("a cold /boards reads the board list and the open board twice each, within 34 requests", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let open = () => {};
    const held = new Promise<void>((resolve) => {
      open = resolve;
    });
    Reflect.set(window, "__onWorkspaceStreamRequest", () => held);
    Reflect.set(window, "openHeldStream", () => open());
  });
  // A live stream, so its connection is part of the cold load.
  await installOpenViewEventSource(page, { autoResync: true });
  await installBoardApi(page, () => true);
  const directory = await installBoardDirectory(page);
  // The board's read starts once the list has answered. The stream goes live
  // while that read waits, before the posts can subscribe.
  await page.route(
    (url) => url.pathname === `/api/boards/${directoryIds.company}`,
    async (route) => {
      await page.evaluate(() =>
        (Reflect.get(window, "openHeldStream") as () => void)(),
      );
      await streamOpened(page);
      await settleReact(page);
      await route.fallback();
    },
  );
  const requests = recordApiRequests(page);
  await page.goto("/boards");
  await expect(
    page.getByRole("heading", { level: 1, name: "Company announcements" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New post", exact: true }).first(),
  ).toBeVisible();
  await requestsSettled(requests);
  expect(directory.listQueries, requests.join("\n")).toHaveLength(2);
  expect(directory.detailReads, requests.join("\n")).toEqual([
    directoryIds.company,
    directoryIds.company,
  ]);
  await test.info().attach("cold /boards API requests", {
    body: `${requests.length}\n${requests.join("\n")}`,
    contentType: "text/plain",
  });
  expect(requests.length, requests.join("\n")).toBeLessThanOrEqual(34);
});

test("a stream already live when the board list answers reads the list and the board once", async ({
  page,
}) => {
  await installOpenViewEventSource(page, { autoResync: true });
  await installBoardApi(page, () => true);
  const directory = await installBoardDirectory(page);
  await page.route(
    (url) => url.pathname === "/api/boards",
    async (route) => {
      await streamOpened(page);
      await settleReact(page);
      await route.fallback();
    },
  );
  const requests = recordApiRequests(page);
  await page.goto("/boards");
  await expect(
    page.getByRole("button", { name: "New post", exact: true }).first(),
  ).toBeVisible();
  await requestsSettled(requests);
  expect(directory.listQueries, requests.join("\n")).toHaveLength(1);
  expect(directory.detailReads, requests.join("\n")).toEqual([
    directoryIds.company,
  ]);
});

test("a stream that connects after the board list read reads the list again", async ({
  page,
}) => {
  await installOpenViewEventSource(page);
  await installBoardApi(page, () => true);
  const directory = await installBoardDirectory(page);
  await page.goto("/boards");
  await expect(
    page.getByRole("heading", { level: 1, name: "Company announcements" }),
  ).toBeVisible();
  await streamOpened(page);
  expect(directory.listQueries).toHaveLength(1);
  // A change between that read and the stream going live has no event.
  await sendOpenViewEvent(page, "resync");
  await expect.poll(() => directory.listQueries.length).toBe(2);
});

test("a refused board offers only the Company board; a failed read offers Retry", async ({
  page,
}) => {
  const refusedId = "00000000-0000-4000-8000-000000000029";
  // A live stream; this test sends its resync itself.
  await installOpenViewEventSource(page);
  await installServerBoards(page);
  const refusedReads: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === `/api/boards/${refusedId}`)
      refusedReads.push(request.url());
  });
  await page.goto(`/boards?board=${refusedId}&section=posts`);
  const main = page.locator("#main-content");
  await expect(
    main.getByText("This board is not available.", { exact: true }),
  ).toBeVisible();
  // A refusal is read once: a resync or a change to the board does not
  // read it again.
  await sendOpenViewEvent(page, "resync");
  await sendOpenViewEvent(page, "invalidate", {
    entity: "boards",
    board_id: refusedId,
  });
  let previous = -1;
  await expect
    .poll(
      () => {
        const settled = refusedReads.length === previous;
        previous = refusedReads.length;
        return settled;
      },
      { intervals: [500] },
    )
    .toBe(true);
  expect(refusedReads).toHaveLength(1);
  await expect(
    main.getByText("It may have been removed, or you may not have access."),
  ).toBeVisible();
  await expect(
    main.getByRole("link", { name: "Go to Company board" }),
  ).toHaveAttribute("href", "/boards");
  await expect(main.getByRole("button", { name: "Try again" })).toHaveCount(0);

  // A temporary failure is not a refusal: Retry reads the board again.
  let failures = 1;
  await page.route(`**/api/boards/${boardId}`, (route) => {
    if (failures-- > 0)
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Unavailable" }),
      });
    return route.fallback();
  });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  await expect(
    main.getByText("This board is not available.", { exact: true }),
  ).toHaveCount(0);
  await main.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Authorized operations announcements",
    }),
  ).toBeVisible();
});

test("All boards scrolls past 100 boards, retries failures, refreshes on live update, and clears on access loss", async ({
  page,
}) => {
  await installOpenViewEventSource(page);
  await installBoardApi(page, () => true);
  const allBoards = Array.from({ length: 120 }, (_, index) =>
    wireBoard({
      id: `00000000-0000-4000-8000-${String(index + 1200).padStart(12, "0")}`,
      name: `Project Board ${String(index + 1).padStart(3, "0")}`,
      description: null,
      scope: "project",
      level: "read",
      status: "active",
      created_at: "2026-09-23T00:00:00Z",
      updated_at: "2026-09-23T00:00:00Z",
    }),
  );
  const reads: string[] = [];
  let failMore = true;
  let statusOverride: number | null = null;
  await page.route("**/api/boards**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== "/api/boards") return route.fallback();
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const search = (url.searchParams.get("search") ?? "").toLowerCase();
    reads.push(`${offset}:${limit}:${search}`);
    if (statusOverride !== null) {
      return route.fulfill({
        status: statusOverride,
        json: { detail: "Forbidden" },
      });
    }
    if (offset > 0 && failMore) {
      failMore = false;
      return route.fulfill({
        status: 503,
        json: { detail: "Unavailable" },
      });
    }
    const filtered = allBoards.filter((entry) =>
      entry.name.toLowerCase().includes(search),
    );
    const items = filtered.slice(offset, offset + limit);
    return route.fulfill({
      json: pageOf(items, {
        limit,
        offset,
        total: filtered.length,
        hasMore: offset + items.length < filtered.length,
      }),
    });
  });

  await page.goto("/boards?section=all");
  const list = page.getByRole("list", { name: "All boards", exact: true });
  await expect(page.getByText("120 boards", { exact: true })).toBeVisible();
  await expect(page.getByText(/Showing the first/)).toHaveCount(0);

  const loadMore = page.getByRole("button", { name: "Load more", exact: true });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("More boards could not be loaded.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByText("End of list", { exact: true })).toBeVisible();
  expect(await list.getByRole("listitem").count()).toBeLessThan(40);

  // Live update while >1 page loaded keeps rows frozen and shows Refresh.
  const beforeLive = reads.length;
  await sendOpenViewEvent(page, "invalidate", {
    entity: "boards",
    board_id: allBoards[0].id,
  });
  await expect(
    page.getByText("New updates available", { exact: true }),
  ).toBeVisible();
  expect(reads.slice(beforeLive)).toHaveLength(1);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByText("End of list", { exact: true })).toHaveCount(0);

  // Search change resets to page 1 with limit 50, then 403 clears all rows.
  statusOverride = 403;
  await page
    .getByRole("searchbox", { name: "Search boards", exact: true })
    .fill("Project");
  await expect(list).toHaveCount(0);
  await expect(page.getByText("Project Board 001")).toHaveCount(0);
});
