import {
  answeredHeaders,
  authMeBody,
  controlledSession,
  expect,
  expectAnsweredReference,
  heldResponse,
  expectNoHorizontalScroll,
  menuRowHeights,
  recheckSession,
  test,
  type Page,
} from "./helpers/test";
import { installOpenViewEventSource } from "./helpers/openview-event-source";
import { fixtureId as id } from "./helpers/access-api";
import { pageOf } from "../helpers/pagination";

const ADMIN = "00000000-0000-4000-8000-000000000101";
const OTHER = "00000000-0000-4000-8000-000000000102";
type Job = {
  kind: string;
  id: string;
  subject_label: string;
  subject_link: string | null;
  state: string;
  scheduled_for: string | null;
  last_attempt_at: string | null;
  next_attempt_at: string | null;
  attempts: number;
  failure_code: string | null;
  failure_label: string | null;
  can_retry: boolean;
};
function job(
  kind: string,
  number: number,
  label: string,
  overrides: Partial<Job> = {},
): Job {
  return {
    kind,
    id: id(number),
    subject_label: label,
    subject_link: null,
    state: "failed",
    scheduled_for: "2026-10-01T00:00:00Z",
    last_attempt_at: "2026-10-01T00:05:00Z",
    next_attempt_at: null,
    attempts: 5,
    failure_code: "attempts_exhausted",
    failure_label: "All attempts have failed",
    can_retry: true,
    ...overrides,
  };
}
function seedJobs(): Job[] {
  return [
    job("backup", 4, "Nightly backup", {
      subject_link: "/manage?view=backup",
      scheduled_for: "2026-10-04T00:00:00Z",
    }),
    job("report-run", 1, "Weekly Report", {
      subject_link: "/openview?section=reports",
      scheduled_for: "2026-10-03T00:00:00Z",
    }),
    job("post-publish", 1, "Meeting post", {
      subject_link: "/boards?section=posts",
      scheduled_for: "2026-10-02T00:00:00Z",
    }),
    job("event-reminder", 3, "Meeting reminder"),
    job("report-run", 5, "Closed Report", {
      can_retry: false,
      failure_code: "source_unavailable",
      failure_label: "Source unavailable",
    }),
    job("future-work", 6, "Future registry work", {
      state: "waiting_external",
      scheduled_for: null,
      last_attempt_at: null,
      attempts: 0,
      failure_code: null,
      failure_label: null,
      can_retry: false,
    }),
  ];
}

type Reply =
  | "normal"
  | "lost"
  | "wrong-location"
  | "old-id"
  | "wrong-status"
  | "wrong-id"
  | "409"
  | "404"
  | "422";

/** The retry result is a toast (DESIGN Request feedback). */
function retryToast(page: Page) {
  return page
    .getByRole("region", { name: "Status messages" })
    .getByText("Retry requested.", { exact: true });
}

async function installJobs(
  page: Page,
  options: {
    role?: "admin" | "member" | "guest";
    rows?: Job[];
    getDelay?: ReturnType<typeof heldResponse>;
    postDelay?: ReturnType<typeof heldResponse>;
    reply?: Reply;
    roleDelay?: ReturnType<typeof heldResponse>;
    afterLossReadError?: number;
  } = {},
) {
  await installOpenViewEventSource(page);
  const session = await controlledSession(
    page,
    { id: ADMIN, role: options.role ?? "admin" },
    { identityRead: false },
  );
  let identityFailure = false;
  let rows = options.rows ?? seedJobs();
  let getError: number | null = null;
  let reply = options.reply ?? "normal";
  const gets: URL[] = [];
  const posts: Array<{ kind: string; id: string; key: string | null }> = [];
  const accepted = new Map<string, Job>();
  await page.route("**/api/auth/refresh", (route) =>
    route.fulfill({ status: 401, json: { detail: "Unauthenticated" } }),
  );
  await page.route("**/api/auth/me", async (route) => {
    const captured = { ...session.identity, access: [] };
    if (options.roleDelay) {
      options.roleDelay.enter();
      await options.roleDelay.released;
    }
    await route.fulfill(
      identityFailure
        ? { status: 503, json: { detail: "Private role canary" } }
        : { json: authMeBody(captured) },
    );
  });
  await page.route("**/api/jobs**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET") {
      gets.push(url);
      const captured = structuredClone(rows);
      const capturedError = getError;
      if (gets.length === 1 && options.getDelay) {
        options.getDelay.enter();
        await options.getDelay.released;
      }
      if (capturedError) {
        if (capturedError === 401) session.signedIn = false;
        return route.fulfill({
          status: capturedError,
          json: {
            detail: {
              code: "jobs_unavailable",
              message: "Private Jobs canary",
            },
          },
        });
      }
      const limit = Number(url.searchParams.get("limit"));
      const offset = Number(url.searchParams.get("offset"));
      const filtered = captured
        .sort(
          (a, b) =>
            Number(a.state !== "failed") - Number(b.state !== "failed") ||
            Date.parse(b.scheduled_for ?? "1970-01-01T00:00:00Z") -
              Date.parse(a.scheduled_for ?? "1970-01-01T00:00:00Z") ||
            a.id.localeCompare(b.id) ||
            a.kind.localeCompare(b.kind),
        )
        .filter(
          (row) =>
            (!url.searchParams.get("kind") ||
              row.kind === url.searchParams.get("kind")) &&
            (!url.searchParams.get("state") ||
              row.state === url.searchParams.get("state")),
        );
      const items = filtered.slice(offset, offset + limit);
      return route.fulfill({
        json: pageOf(items, { limit, offset, total: filtered.length }),
      });
    }
    const [, , , kind, targetId] = url.pathname.split("/");
    const key = request.headers()["idempotency-key"] ?? null;
    posts.push({ kind, id: targetId, key });
    if (options.postDelay) {
      options.postDelay.enter();
      await options.postDelay.released;
    }
    const original = rows.find(
      (row) => row.kind === kind && row.id === targetId,
    );
    if (!original)
      return route.fulfill({
        status: 404,
        json: {
          detail: { code: "job_not_found", message: "Private retry canary" },
        },
      });
    if (["409", "404", "422"].includes(reply)) {
      rows = rows.map((row) =>
        row === original ? { ...row, can_retry: false } : row,
      );
      return route.fulfill({
        status: Number(reply),
        json: {
          detail: {
            code: "job_not_retryable",
            message: "Private retry canary",
          },
        },
      });
    }
    let result: Job;
    if (kind === "backup") {
      if (!key)
        return route.fulfill({
          status: 422,
          json: { detail: { code: "job_retry_key_required" } },
        });
      result = accepted.get(key) ?? {
        ...original,
        id: id(100 + accepted.size),
        state: "queued",
        scheduled_for: "2026-10-05T00:00:00Z",
        last_attempt_at: null,
        next_attempt_at: null,
        attempts: 0,
        can_retry: false,
        failure_code: null,
        failure_label: null,
      };
      if (!accepted.has(key)) {
        accepted.set(key, result);
        rows = [...rows, result];
      }
      if (reply === "lost") {
        reply = "normal";
        getError = options.afterLossReadError ?? null;
        return route.abort("failed");
      }
    } else {
      result = {
        ...original,
        state: "pending",
        last_attempt_at: null,
        attempts: 0,
        failure_code: null,
        failure_label: null,
        can_retry: false,
        next_attempt_at: "2026-10-05T00:00:00Z",
      };
      rows = rows.map((row) => (row === original ? result : row));
    }
    if (reply === "old-id") result = { ...result, id: original.id };
    if (reply === "wrong-id") result = { ...result, id: id(999) };
    return route.fulfill({
      status:
        reply === "wrong-status"
          ? kind === "backup"
            ? 200
            : 201
          : kind === "backup"
            ? 201
            : 200,
      headers:
        kind === "backup"
          ? {
              Location:
                reply === "wrong-location"
                  ? `/api/backups?run_id=${original.id}`
                  : `/api/backups?run_id=${result.id}`,
            }
          : {},
      json: result,
    });
  });
  return {
    gets,
    posts,
    accepted,
    error: (status: number | null) => {
      getError = status;
    },
    setRole: (value: "admin" | "member" | "guest") => {
      session.identity = { ...session.identity, role: value };
    },
    setAccount: (value: string) => {
      session.identity = { ...session.identity, id: value };
    },
    failIdentity: () => {
      identityFailure = true;
    },
    restoreIdentity: () => {
      identityFailure = false;
    },
    setRows: (value: Job[]) => {
      rows = value;
    },
  };
}

async function openJobs(page: Page) {
  await page.goto("/manage?view=jobs");
  await expect(
    page.getByRole("heading", { name: "Jobs", exact: true }),
  ).toBeVisible();
}
const rowMenu = (page: Page, label: string) =>
  page.getByRole("button", { name: `Actions for ${label}`, exact: true });
/**
 * Opens a row's menu and returns its Retry item. The menu listens for Escape
 * only once it holds the focus.
 */
async function retry(page: Page, label: string) {
  await rowMenu(page, label).click();
  await expect(
    page.getByRole("menu", { name: `Actions for ${label}`, exact: true }),
  ).toBeFocused();
  return page.getByRole("menuitem", { name: `Retry ${label}`, exact: true });
}

test("exact administrator sees server-priority composite Jobs and future registry rows", async ({
  page,
}) => {
  await installJobs(page);
  await openJobs(page);
  const breadcrumb = page.getByRole("navigation", {
    name: "Breadcrumb",
    exact: true,
  });
  await expect(
    breadcrumb.getByRole("link", { name: "Manage", exact: true }),
  ).toHaveAttribute("href", "/manage?view=organization");
  await expect(breadcrumb.getByText("Jobs", { exact: true })).toBeVisible();

  await expect(
    page.getByRole("link", { name: "Jobs", exact: true }),
  ).toBeVisible();
  const table = page.getByRole("table", { name: "Jobs", exact: true });
  await expect(table.getByRole("row")).toHaveCount(7);
  await expect(table.getByRole("row").nth(1)).toContainText("Nightly backup");
  await expect(table.getByRole("row").nth(2)).toContainText("Weekly Report");
  await expect(rowMenu(page, "Weekly Report")).toBeVisible();
  await expect(rowMenu(page, "Meeting post")).toBeVisible();
  await expect(rowMenu(page, "Closed Report")).toHaveCount(0);
  const future = table
    .getByRole("row")
    .filter({ hasText: "Future registry work" });
  await expect(future).toContainText("Waiting external");
  // A job that never ran shows "—" for its time and attempts, and no problem.
  await expect(future.getByRole("cell")).toHaveText([
    "Waiting external",
    "Future work",
    "Future registry work",
    "Last attempt —",
    "—",
  ]);
  await expect(table).not.toContainText(/Not recorded|No problem recorded/);
  // One-line 40px rows with no Actions column.
  await expect(table.getByRole("columnheader")).toHaveText([
    "State",
    "Job",
    "Subject",
    "When",
    "Attempts",
  ]);
  expect((await future.boundingBox())?.height).toBe(40);
  // A problem is a second line that the row is described by, read in full.
  const weekly = table.getByRole("row").filter({ hasText: "Weekly Report" });
  await expect(weekly).toHaveAccessibleDescription("All attempts have failed");
  await expect(
    page
      .getByRole("main")
      .getByText("All attempts have failed", { exact: true })
      .first(),
  ).toBeVisible();
  // The subject keeps its link, in ink.
  const subject = table.getByRole("link", {
    name: "Nightly backup",
    exact: true,
  });
  await expect(subject).toHaveAttribute("href", "/manage?view=backup");
  expect(
    await subject.evaluate(
      (node) =>
        getComputedStyle(node).color ===
        getComputedStyle(node.closest("td")!).color,
    ),
  ).toBe(true);
  // Refresh is a quiet icon whose tooltip names it.
  const refresh = page.getByRole("button", {
    name: "Refresh Jobs",
    exact: true,
  });
  await expect(refresh).toHaveText("");
  await refresh.hover();
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText(
    "Refresh Jobs",
  );
});

for (const role of ["member", "guest"] as const)
  test(`${role} direct URL has no Jobs navigation or private requests`, async ({
    page,
  }) => {
    const api = await installJobs(page, { role });
    await page.goto("/manage?view=jobs");
    await expect(
      page.getByRole("heading", { name: "Jobs", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Jobs", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText("Nightly backup", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      page.getByText("Jobs is not available to your account.", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Retry|Try again/ }),
    ).toHaveCount(0);
    expect(api.gets).toHaveLength(0);
    expect(api.posts).toHaveLength(0);
  });

test("unavailable identity never admits Jobs reads or intent prefetch", async ({
  page,
}) => {
  const api = await installJobs(page);
  api.failIdentity();
  await page.goto("/manage?view=jobs");
  await expect(
    page.getByRole("heading", { name: "Jobs", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Jobs", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("Nightly backup", { exact: true })).toHaveCount(
    0,
  );
  expect(api.gets).toHaveLength(0);
  // The failed check says so and can be retried; a refusal could not.
  await expect(
    page
      .getByRole("main")
      .getByRole("alert")
      .filter({ hasText: "Your access could not be checked." }),
  ).toBeVisible();
  api.restoreIdentity();
  await page
    .getByRole("main")
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  await expect(page.getByText("Nightly backup", { exact: true })).toBeVisible();
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const) {
  test(`Jobs virtualizes 150 rows at ${viewport.width}px across scrolling, the row menu and printing`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const rowsData = Array.from({ length: 150 }, (_, number) =>
      job("report-run", number + 20, `Owned job ${number + 1}`, {
        failure_code: null,
        failure_label: null,
        attempts: 0,
        can_retry: true,
      }),
    );
    const api = await installJobs(page, { rows: rowsData });
    const holdPage3 = heldResponse();
    let holdOnce = true;
    await page.route("**/api/jobs**", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const url = new URL(route.request().url());
      if (url.searchParams.get("offset") === "90" && holdOnce) {
        holdOnce = false;
        holdPage3.enter();
        await holdPage3.released;
      }
      await route.fallback();
    });
    await openJobs(page);
    const desktop = viewport.width === 1440;
    const table = page.getByRole("table", { name: "Jobs", exact: true });
    const rows = desktop
      ? table.locator("tbody tr[data-job-id]")
      : page
          .getByRole("list", { name: "Jobs", exact: true })
          .locator("li[data-job-id]");
    const scroller = desktop
      ? page.locator(".manage-scroll").filter({ visible: true })
      : null;
    const scrollToEnd = async () => {
      if (scroller)
        await scroller.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
      else
        await page.evaluate(() =>
          window.scrollTo(0, document.documentElement.scrollHeight),
        );
    };
    const scrollTop = async () =>
      scroller
        ? scroller.evaluate((el) => el.scrollTop)
        : page.evaluate(() => window.scrollY);
    await expect(rows).toHaveCount(50);
    await expect(page.getByText("150 jobs", { exact: true })).toBeVisible();

    // Page 2 reaches 95 rows with overlap 5: still plain DOM.
    await scrollToEnd();
    await expect
      .poll(() => api.gets.at(-1)?.searchParams.get("offset"))
      .toBe("45");
    await expect(rows).toHaveCount(95);
    const row90 = rows.filter({ hasText: "Owned job 90" });
    const row90Menu = row90.getByRole("button", {
      name: "Actions for Owned job 90",
      exact: true,
    });
    await row90Menu.focus();
    await expect(row90Menu).toBeFocused();
    if (scroller) {
      const box = (await scroller.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    } else {
      await page.mouse.move(viewport.width / 2, viewport.height / 2);
    }
    await page.mouse.wheel(0, 2400);
    await holdPage3.entered;
    const before = await scrollTop();
    expect(before).toBeGreaterThan(0);
    holdPage3.release();
    await expect
      .poll(() => api.gets.at(-1)?.searchParams.get("offset"))
      .toBe("90");
    await expect.poll(() => rows.count()).toBeLessThan(60);
    expect(await scrollTop()).toBeGreaterThanOrEqual(before - 1);
    await expect(row90Menu).toBeFocused();

    // The last page reaches 150 rows; wheel to the end and read the last row.
    if (!scroller) {
      // A middle row shows as the wheel scrolls further down the page.
      await expect
        .poll(
          async () => {
            await page.mouse.wheel(0, 300);
            return rows.filter({ hasText: "Owned job 120" }).isVisible();
          },
          { timeout: 8_000 },
        )
        .toBe(true);
    }

    await expect
      .poll(
        async () => {
          if (scroller) await scrollToEnd();
          else await page.mouse.wheel(0, 2400);
          return page.getByText("End of list", { exact: true }).isVisible();
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    await expect(page.getByText("150 jobs", { exact: true })).toBeVisible();
    expect(await rows.count()).toBeLessThan(60);
    const last = rows.filter({ hasText: "Owned job 150" });
    await expect(last).toBeVisible();
    const lastMenu = last.getByRole("button", {
      name: "Actions for Owned job 150",
      exact: true,
    });
    await lastMenu.click();
    await expect(
      page.getByRole("menu", {
        name: "Actions for Owned job 150",
        exact: true,
      }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(lastMenu).toBeFocused();
    if (!scroller) {
      await expect(
        page
          .getByRole("list", { name: "Jobs", exact: true })
          .locator('li[role="presentation"]'),
      ).toHaveCount(0);
    }
    await page.emulateMedia({ media: "print" });
    await expect(rows).toHaveCount(150);
  });
}

test("a new Jobs row focused from Load more scrolls below the page header at 390px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const rowsData = Array.from({ length: 150 }, (_, number) =>
    job("report-run", number + 20, `Owned job ${number + 1}`, {
      failure_code: null,
      failure_label: null,
      attempts: 0,
      can_retry: true,
    }),
  );
  const api = await installJobs(page, { rows: rowsData });
  await openJobs(page);
  const rows = page
    .getByRole("list", { name: "Jobs", exact: true })
    .locator("li[data-job-id]");
  await expect(rows).toHaveCount(50);
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  await expect
    .poll(() => api.gets.at(-1)?.searchParams.get("offset"))
    .toBe("45");
  await expect(rows).toHaveCount(95);
  const loadMore = page.getByRole("button", {
    name: "Load more",
    exact: true,
  });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => api.gets.at(-1)?.searchParams.get("offset"))
    .toBe("90");
  await expect.poll(() => rows.count()).toBeLessThan(60);
  const newRow = rows.filter({ hasText: "Owned job 96" });
  const newMenu = newRow.getByRole("button", {
    name: "Actions for Owned job 96",
    exact: true,
  });
  await expect(newMenu).toBeFocused();
  const box = (await newMenu.boundingBox())!;
  const headerBox = (await page
    .locator('header[data-skin="topbar"]')
    .boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
});

test("Jobs stays mounted while scrolling 300 mixed-height rows across page loads at 1440px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const longProblem =
    "The remote report server timed out while sending the export file. Check the connection and try again after the queue settles. ".repeat(
      4,
    );
  const rowsData = Array.from({ length: 300 }, (_, index) => {
    const withProblem = index % 2 === 1;
    return job("report-run", index + 20, `Mixed job ${index + 1}`, {
      failure_code: withProblem ? "attempts_exhausted" : null,
      failure_label: withProblem ? longProblem : null,
      attempts: withProblem ? 5 : 0,
      can_retry: withProblem,
    });
  });
  const api = await installJobs(page, { rows: rowsData });
  await openJobs(page);
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  const rows = page
    .getByRole("table", { name: "Jobs", exact: true })
    .locator("tbody tr[data-job-id]");
  await expect(rows).toHaveCount(50);
  // Load past the virtualization threshold (100 rows) and keep scrolling across mixed heights.
  for (let pageNumber = 2; pageNumber <= 6; pageNumber++) {
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect
      .poll(
        () =>
          api.gets.length >= pageNumber ||
          errors.some((text) => /Maximum update depth|#185/.test(text)),
      )
      .toBe(true);
    await expect(
      page.getByText("Something went wrong.", { exact: true }),
    ).toHaveCount(0);
    expect(
      errors.filter((text) => /Maximum update depth|#185/.test(text)),
    ).toEqual([]);
    if (pageNumber === 3)
      await expect.poll(() => rows.count()).toBeLessThan(80);
  }
  const box = (await scroller.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (const offset of [600, 1250, 2100, 3300, 4800, 6200, 7900, 9500]) {
    await scroller.evaluate((el, top) => {
      el.scrollTop = Math.min(top, el.scrollHeight);
    }, offset);
    await page.mouse.wheel(0, 180);
    await expect(
      page.getByText("Something went wrong.", { exact: true }),
    ).toHaveCount(0);
  }
  await expect(rows.first()).toBeVisible();
  expect(
    errors.filter((text) => /Maximum update depth|#185/.test(text)),
  ).toEqual([]);
});

test("Jobs shows the empty message below 1280px when zero jobs match", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installJobs(page, { rows: [] });
  await openJobs(page);
  await expect(
    page.getByText("No jobs match these filters.", { exact: true }),
  ).toBeVisible();
});

test("Retrying a job on page 2 updates its state in place and keeps loaded pages and scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const rowsData = Array.from({ length: 120 }, (_, index) =>
    job("report-run", index + 20, `Owned job ${index + 1}`, {
      scheduled_for: new Date(
        Date.UTC(2026, 9, 1, 0, 120 - index),
      ).toISOString(),
      failure_code: index === 64 ? "attempts_exhausted" : null,
      failure_label: index === 64 ? "All attempts have failed" : null,
      attempts: index === 64 ? 2 : 0,
      can_retry: true,
    }),
  );
  const api = await installJobs(page, { rows: rowsData });
  await openJobs(page);
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  const rows = page
    .getByRole("table", { name: "Jobs", exact: true })
    .locator("tbody tr[data-job-id]");
  await expect(rows).toHaveCount(50);
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect
    .poll(() => api.gets.at(-1)?.searchParams.get("offset"))
    .toBe("45");
  await expect(rows).toHaveCount(95);
  const targetRow = rows.filter({ hasText: "Owned job 65" });
  await targetRow.scrollIntoViewIfNeeded();
  const scrollBefore = await scroller.evaluate((el) => el.scrollTop);
  expect(scrollBefore).toBeGreaterThan(200);
  await (await retry(page, "Owned job 65")).click();
  await expect(retryToast(page)).toBeVisible();
  await expect(targetRow).toContainText("Pending");
  await expect(rows).toHaveCount(95);
  expect(
    Math.abs((await scroller.evaluate((el) => el.scrollTop)) - scrollBefore),
  ).toBeLessThanOrEqual(5);
});

test("Jobs renders the desktop table on first frame without flashing the phone list at 1440px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    const record = { sawPhoneList: false };
    (window as unknown as { __jobsFlash?: typeof record }).__jobsFlash = record;
    new MutationObserver(() => {
      if (document.querySelector('ul[aria-label="Jobs"]')) {
        record.sawPhoneList = true;
      }
    }).observe(document, { childList: true, subtree: true });
  });
  await installJobs(page, { rows: seedJobs() });
  await openJobs(page);
  await expect(
    page.getByRole("table", { name: "Jobs", exact: true }),
  ).toBeVisible();
  const sawPhoneList = await page.evaluate(
    () =>
      (window as unknown as { __jobsFlash?: { sawPhoneList: boolean } })
        .__jobsFlash?.sawPhoneList ?? false,
  );
  expect(sawPhoneList).toBe(false);
});

test("Jobs table keeps a focused job's problem row attached when scrolling away", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const rowsData = Array.from({ length: 150 }, (_, index) =>
    job("report-run", index + 20, `Problem job ${index + 1}`, {
      scheduled_for: new Date(
        Date.UTC(2026, 9, 1, 0, 150 - index),
      ).toISOString(),
      failure_code: "attempts_exhausted",
      failure_label: `Detailed problem text for job ${index + 1}`,
      attempts: 3,
      can_retry: true,
    }),
  );
  const api = await installJobs(page, { rows: rowsData });
  await openJobs(page);
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  const table = page.getByRole("table", { name: "Jobs", exact: true });
  const rows = table.locator("tbody tr[data-job-id]");
  await expect(rows).toHaveCount(50);
  for (let pageNumber = 2; pageNumber <= 3; pageNumber++) {
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect.poll(() => api.gets.length).toBeGreaterThanOrEqual(pageNumber);
  }
  await expect.poll(() => rows.count()).toBeLessThan(60);
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  const firstJob = rows.filter({
    has: page.getByRole("button", {
      name: "Actions for Problem job 1",
      exact: true,
    }),
  });
  await expect(firstJob).toBeVisible();
  await expect(firstJob).toHaveAttribute("aria-describedby", /.+/);
  const describedBy = await firstJob.evaluate(
    (el) => el.getAttribute("aria-describedby") ?? "",
  );
  await firstJob.focus();
  await expect(firstJob).toBeFocused();
  await expect
    .poll(
      async () => {
        await scroller.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        return rows.filter({ hasText: "Problem job 150" }).isVisible();
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  await expect(firstJob).toBeAttached();
  await expect(table.locator(`[id="${describedBy}"]`)).toHaveText(
    "Detailed problem text for job 1",
  );
});

test("Jobs filters retain exact server identities with 50-row reads", async ({
  page,
}) => {
  const rows = Array.from({ length: 15 }, (_, number) =>
    job(
      number % 2 ? "backup" : "report-run",
      number + 20,
      `Owned job ${number + 1}`,
    ),
  );
  const api = await installJobs(page, { rows });
  await openJobs(page);
  await expect(page.getByText("Owned job 10", { exact: true })).toBeVisible();
  await expect(page.getByText("Owned job 15", { exact: true })).toBeVisible();
  expect(api.gets[0]?.searchParams.get("limit")).toBe("50");
  expect(api.gets[0]?.searchParams.get("offset")).toBe("0");
  await expect(
    page.getByRole("combobox", { name: "Rows per page" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Jobs pages" }),
  ).toHaveCount(0);
  const bar = page.getByRole("region", {
    name: "Jobs controls",
    exact: true,
  });
  // Status is first, + Filter is absent at 1440 px, and Kind shows as a blue chip.
  await expect(
    bar.getByRole("button", { name: "Filter", exact: true }),
  ).toHaveCount(0);
  await expect(bar.getByRole("button").first()).toHaveAccessibleName(
    "Status: all",
  );
  await bar.getByRole("button", { name: "Kind: any", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Kind filter", exact: true })
    .getByRole("radio", { name: "Backup", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    bar.getByRole("button", { name: "Kind: Backup", exact: true }),
  ).toHaveClass(/bg-action-tint/);
  await expect(page.getByText("Owned job 2", { exact: true })).toBeVisible();
  expect(api.gets.at(-1)?.searchParams.get("offset")).toBe("0");
  // Waiting states first, then the run, then the ends (Phase 8).
  await bar.getByRole("button", { name: "Status: all", exact: true }).click();
  const stateDialog = page.getByRole("dialog", {
    name: "Status filter",
    exact: true,
  });
  await expect(stateDialog.getByRole("radio")).toHaveText([
    "All",
    "Pending",
    "Queued",
    "Running",
    "Succeeded",
    "Failed",
    "Canceled",
    "Interrupted",
  ]);
  await stateDialog
    .getByRole("radio", { name: "Succeeded", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByText("No jobs match these filters.", { exact: true }),
  ).toBeVisible();
  expect(api.gets.at(-1)?.searchParams.get("state")).toBe("succeeded");
  expect(api.gets.at(-1)?.searchParams.get("limit")).toBe("50");
  await expect(page.getByText("0 jobs", { exact: true })).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Clear all", exact: true }),
  ).toBeVisible();
  await bar
    .getByRole("button", { name: "Remove filter: Kind", exact: true })
    .click();
  await expect
    .poll(() => api.gets.at(-1)?.searchParams.has("kind"))
    .toBe(false);
  expect(api.gets.at(-1)?.searchParams.get("state")).toBe("succeeded");
  await expect(
    bar.getByRole("button", { name: "Clear all", exact: true }),
  ).toHaveCount(0);
});

test("report-run retry requires a matching 200 receipt and refreshes authoritative state", async ({
  page,
}) => {
  const row = seedJobs()[1];
  const api = await installJobs(page, { rows: [row] });
  await openJobs(page);
  await expect(await retry(page, "Weekly Report")).toBeEnabled();
  await page.keyboard.press("Escape");
  const reread = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      new URL(request.url()).pathname === "/api/jobs",
  );
  await (await retry(page, "Weekly Report")).click();
  await expect(retryToast(page)).toBeVisible();
  await expect(page.getByRole("table", { name: "Jobs" })).toContainText(
    "Pending",
  );
  expect(api.posts).toEqual([{ kind: "report-run", id: row.id, key: null }]);
  await reread;
});

for (const response of ["wrong-id", "409", "404", "422"] as const)
  test(`scheduled ${response} response never reports retry success or automatically resends`, async ({
    page,
  }) => {
    const api = await installJobs(page, {
      rows: [seedJobs()[1]],
      reply: response,
    });
    await openJobs(page);
    await (await retry(page, "Weekly Report")).click();
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /could not be confirmed|changed|available|values/ }),
    ).toBeVisible();
    await expect(
      page.getByText("Retry requested.", { exact: true }),
    ).toHaveCount(0);
    expect(api.posts).toHaveLength(1);
    await expect(page.getByText("Private retry canary")).toHaveCount(0);
  });

test("backup wrong-location receipt stays unresolved and blocks new retry keys", async ({
  page,
}) => {
  const api = await installJobs(page, { reply: "wrong-location" });
  await openJobs(page);
  await (await retry(page, "Nightly backup")).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "could not be confirmed" }),
  ).toBeVisible();
  // A failed retry request is an error, not a warning.
  await expect(
    page.getByRole("alert").filter({ hasText: "could not be confirmed" }),
  ).toHaveAttribute("data-variant", "destructive");
  await expect(page.getByText("Retry requested.", { exact: true })).toHaveCount(
    0,
  );
  expect(api.posts).toHaveLength(1);
  expect(api.posts[0].key).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
  await expect(await retry(page, "Weekly Report")).toBeDisabled();
  await page.keyboard.press("Escape");
});

test("uncertain backup first reads Jobs then explicitly recovers one accepted run with the same key", async ({
  page,
}) => {
  const api = await installJobs(page, { reply: "lost" });
  await openJobs(page);
  await expect(await retry(page, "Nightly backup")).toBeEnabled();
  await page.keyboard.press("Escape");
  const reread = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      new URL(request.url()).pathname === "/api/jobs",
  );
  await (await retry(page, "Nightly backup")).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "could not be confirmed" }),
  ).toBeVisible();
  await reread;
  expect(api.posts).toHaveLength(1);
  await expect(
    page.getByRole("button", { name: "Check retry result", exact: true }),
  ).toBeEnabled();
  const key = api.posts[0].key;
  Array.from(api.accepted.values())[0].state = "succeeded";
  await page
    .getByRole("button", { name: "Check retry result", exact: true })
    .click();
  await expect(retryToast(page)).toBeVisible();
  expect(api.posts).toHaveLength(2);
  expect(api.posts[1].key).toBe(key);
  await expect(
    page
      .getByRole("table", { name: "Jobs" })
      .getByRole("row")
      .filter({ hasText: "Nightly backup" }),
  ).toHaveCount(2);
});

test("Jobs refusal conceals cached subjects and persists across section remount until explicit fresh Retry", async ({
  page,
}) => {
  const api = await installJobs(page);
  await openJobs(page);
  await expect(page.getByText("Nightly backup", { exact: true })).toBeVisible();
  api.error(403);
  await page.getByRole("button", { name: "Refresh Jobs", exact: true }).click();
  await expect(page.getByText("Nightly backup", { exact: true })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Organization", exact: true }).click();
  const deniedGets = api.gets.length;
  await page.getByRole("link", { name: "Jobs", exact: true }).click();
  await expect(page.getByText("Nightly backup", { exact: true })).toHaveCount(
    0,
  );
  expect(api.gets).toHaveLength(deniedGets);
  api.error(null);
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByText("Nightly backup", { exact: true })).toBeVisible();
  await expect(page.getByText("Private Jobs canary")).toHaveCount(0);
});

test("same-account role recheck cannot reuse an old administrator Jobs admission", async ({
  page,
}) => {
  const api = await installJobs(page);
  await openJobs(page);
  await expect(page.getByText("Nightly backup", { exact: true })).toBeVisible();
  const before = api.gets.length;
  api.setRole("member");
  await recheckSession(page);
  await expect(
    page.getByRole("link", { name: "Jobs", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("Nightly backup", { exact: true })).toHaveCount(
    0,
  );
  expect(api.gets).toHaveLength(before);
});

test("backup uncertainty survives same-account section remount without an automatic POST", async ({
  page,
}) => {
  const api = await installJobs(page, { reply: "lost" });
  await openJobs(page);
  await (await retry(page, "Nightly backup")).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "could not be confirmed" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Organization", exact: true }).click();
  await page.getByRole("link", { name: "Jobs", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Check retry result", exact: true }),
  ).toBeVisible();
  expect(api.posts).toHaveLength(1);
  await page
    .getByRole("button", { name: "Check retry result", exact: true })
    .click();
  await expect(retryToast(page)).toBeVisible();
  expect(api.posts[1].key).toBe(api.posts[0].key);
});

test("account replacement cancels a held retry and never transfers its key or late notice", async ({
  page,
}) => {
  const held = heldResponse();
  const api = await installJobs(page, { postDelay: held });
  await openJobs(page);
  await (await retry(page, "Nightly backup")).click();
  try {
    await held.entered;
    expect(api.posts).toHaveLength(1);
    api.setAccount(OTHER);
    api.setRows([job("report-run", 10, "New account job")]);
    await recheckSession(page);
    await expect(
      page.getByText("New account job", { exact: true }),
    ).toBeVisible();
  } finally {
    held.release();
  }
  await expect(page.getByText("Nightly backup", { exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByText("Retry requested.", { exact: true })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Check retry result", exact: true }),
  ).toHaveCount(0);
});

test("loading role cannot reveal or prefetch Jobs before fresh admission", async ({
  page,
}) => {
  const held = heldResponse();
  const api = await installJobs(page, { roleDelay: held });
  await page.goto("/manage?view=jobs");
  try {
    await expect(
      page.getByRole("heading", { name: "Jobs", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Jobs", exact: true }),
    ).toHaveCount(0);
    expect(api.gets).toHaveLength(0);
  } finally {
    held.release();
  }
  await expect(page.getByText("Nightly backup", { exact: true })).toBeVisible();
});

test("cold Jobs load and retained 503 refresh remain truthful and require explicit read Retry", async ({
  page,
}) => {
  const held = heldResponse();
  const api = await installJobs(page, { getDelay: held });
  await openJobs(page);
  try {
    await expect(
      page.locator('[data-slot="loading-region"][aria-busy="true"]'),
    ).toHaveCount(1);
    await expect(page.getByText("Nightly backup", { exact: true })).toHaveCount(
      0,
    );
  } finally {
    held.release();
  }
  await expect(page.getByText("Nightly backup", { exact: true })).toBeVisible();
  api.error(503);
  await page.getByRole("button", { name: "Refresh Jobs", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "Jobs workspace", exact: true })
      .getByRole("alert"),
  ).toContainText("could not");
  await expect(page.getByText("Nightly backup", { exact: true })).toBeVisible();
  await expect(await retry(page, "Nightly backup")).toBeDisabled();
  await page.keyboard.press("Escape");
  api.error(null);
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(await retry(page, "Nightly backup")).toBeEnabled();
  await page.keyboard.press("Escape");
});

test("failed new filter never relabels prior Jobs rows as its response", async ({
  page,
}) => {
  const api = await installJobs(page);
  await openJobs(page);
  await expect(page.getByText("Weekly Report", { exact: true })).toBeVisible();
  api.error(503);
  await page
    .getByRole("region", { name: "Jobs controls", exact: true })
    .getByRole("button", { name: "Kind: any", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Kind filter", exact: true })
    .getByRole("radio", { name: "Backup", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    page
      .getByRole("region", { name: "Jobs workspace", exact: true })
      .getByRole("alert"),
  ).toContainText("could not");
  await expect(page.getByText("Weekly Report", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Nightly backup", { exact: true })).toHaveCount(
    0,
  );
});

test("pending scheduled retry locks composite peers and never double-submits", async ({
  page,
}) => {
  const held = heldResponse();
  const api = await installJobs(page, { postDelay: held });
  await openJobs(page);
  await (await retry(page, "Weekly Report")).click();
  try {
    await held.entered;
    expect(api.posts).toHaveLength(1);
    await expect(await retry(page, "Weekly Report")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(await retry(page, "Meeting post")).toBeDisabled();
    await page.keyboard.press("Escape");
  } finally {
    held.release();
  }
  await expect(retryToast(page)).toBeVisible();
  await expect(await retry(page, "Meeting post")).toBeEnabled();
  await page.keyboard.press("Escape");
  expect(api.posts).toEqual([{ kind: "report-run", id: id(1), key: null }]);
});

test("a pending retry locks the Kind chip, Clear all and the state quick filters", async ({
  page,
}) => {
  const held = heldResponse();
  await installJobs(page, { postDelay: held });
  await openJobs(page);
  const bar = page.getByRole("region", {
    name: "Jobs controls",
    exact: true,
  });
  await bar.getByRole("button", { name: "Kind: any", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Kind filter", exact: true })
    .getByRole("radio", { name: "Report run", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: "Status: all", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Status filter", exact: true })
    .getByRole("radio", { name: "Failed", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const removeKind = bar.getByRole("button", {
    name: "Remove filter: Kind",
    exact: true,
  });
  const statusChip = bar.getByRole("button", {
    name: "Status: Failed",
    exact: true,
  });
  const clearAll = bar.getByRole("button", { name: "Clear all", exact: true });
  await expect(removeKind).toBeVisible();
  await expect(clearAll).toBeVisible();
  await (await retry(page, "Weekly Report")).click();
  try {
    await held.entered;
    await expect(removeKind).toBeDisabled();
    await expect(clearAll).toBeDisabled();
    await expect(statusChip).toBeDisabled();
  } finally {
    held.release();
  }
  await expect(retryToast(page)).toBeVisible();
  await expect(removeKind).toBeEnabled();
  await clearAll.click();
  await expect(
    bar.getByRole("button", { name: "Kind: any", exact: true }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Status: all", exact: true }),
  ).toBeVisible();
});

test("unsafe subject link rejects the Jobs response without creating navigation", async ({
  page,
}) => {
  await installJobs(page, {
    rows: [
      job("report-run", 1, "Unsafe private subject", {
        subject_link: "//outside.example/private",
      }),
    ],
  });
  await openJobs(page);
  await expect(
    page
      .getByRole("region", { name: "Jobs workspace", exact: true })
      .getByRole("alert"),
  ).toContainText("could not");
  await expect(
    page.getByText("Unsafe private subject", { exact: true }),
  ).toHaveCount(0);
  await expect(page.locator('a[href*="outside.example"]')).toHaveCount(0);
});

test("backup readback failure cannot offer recovery POST until a fresh GET succeeds", async ({
  page,
}) => {
  const api = await installJobs(page, {
    reply: "lost",
    afterLossReadError: 503,
  });
  await openJobs(page);
  await (await retry(page, "Nightly backup")).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "could not be confirmed" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Check retry result", exact: true }),
  ).toBeDisabled();
  expect(api.posts).toHaveLength(1);
  api.error(null);
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Check retry result", exact: true }),
  ).toBeEnabled();
  expect(api.posts).toHaveLength(1);
  await page
    .getByRole("button", { name: "Check retry result", exact: true })
    .click();
  await expect(retryToast(page)).toBeVisible();
  expect(api.posts[1].key).toBe(api.posts[0].key);
});

test("explicit Jobs 401 loses the session and never retains protected subjects", async ({
  page,
}) => {
  const api = await installJobs(page);
  await openJobs(page);
  await expect(page.getByText("Nightly backup", { exact: true })).toBeVisible();
  api.error(401);
  await page.getByRole("button", { name: "Refresh Jobs", exact: true }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByText("Nightly backup", { exact: true })).toHaveCount(
    0,
  );
});

test("Jobs intent and SPA revisits share the exact same account query cache", async ({
  page,
}) => {
  const api = await installJobs(page);
  await page.goto("/manage?view=organization");
  const link = page.getByRole("link", { name: "Jobs", exact: true });
  await expect(link).toBeVisible();
  await link.focus();
  await expect.poll(() => api.gets.length).toBe(1);
  await link.click();
  await expect(page.getByText("Nightly backup", { exact: true })).toBeVisible();
  expect(api.gets).toHaveLength(1);
  await page.getByRole("link", { name: "Organization", exact: true }).click();
  await link.click();
  await expect(page.getByText("Nightly backup", { exact: true })).toBeVisible();
  expect(api.gets).toHaveLength(1);
});

test("refreshing Jobs shows the authoritative empty state", async ({
  page,
}) => {
  const api = await installJobs(page, {
    rows: Array.from({ length: 15 }, (_, number) =>
      job("report-run", number + 20, `Range job ${number + 1}`),
    ),
  });
  await openJobs(page);
  await expect(page.getByText("Range job 15", { exact: true })).toBeVisible();
  await expect(page.getByText("15 jobs", { exact: true })).toBeVisible();
  api.setRows([]);
  await page.getByRole("button", { name: "Refresh Jobs", exact: true }).click();
  await expect(
    page.getByText("No jobs match these filters.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("0 jobs", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Load more", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("End of list", { exact: true })).toHaveCount(0);
});

test("thirty jobs load in one 50-row page without page buttons", async ({
  page,
}) => {
  const rows = Array.from({ length: 30 }, (_, number) =>
    job("report-run", number + 20, `Plain job ${number + 1}`, {
      state: "succeeded",
      can_retry: false,
      attempts: 0,
      failure_code: null,
      failure_label: null,
    }),
  );
  const api = await installJobs(page, { rows });
  await openJobs(page);
  const table = page.getByRole("table", { name: "Jobs", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(30);
  await expect(page.getByText("30 jobs", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Rows per page" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Jobs pages" }),
  ).toHaveCount(0);
  expect(api.gets[0]?.searchParams.get("limit")).toBe("50");
  expect(api.gets[0]?.searchParams.get("offset")).toBe("0");
});

test("Jobs loads 60 rows with overlap 5, focuses the first new row, and ends at End of list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const rows = Array.from({ length: 60 }, (_, number) =>
    job("report-run", number + 20, `Owned job ${number + 1}`, {
      failure_code: null,
      failure_label: null,
      attempts: 0,
      can_retry: true,
    }),
  );
  const api = await installJobs(page, { rows });
  await openJobs(page);
  const table = page.getByRole("table", { name: "Jobs", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await expect(page.getByText("60 jobs", { exact: true })).toBeVisible();
  const loadMore = page.getByRole("button", {
    name: "Load more",
    exact: true,
  });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => api.gets.at(-1)?.searchParams.get("offset"))
    .toBe("45");
  expect(api.gets.at(-1)?.searchParams.get("limit")).toBe("50");
  await expect(table.locator("tbody tr")).toHaveCount(60);
  await expect(
    page.getByRole("button", { name: "Actions for Owned job 51", exact: true }),
  ).toBeFocused();
  await expect(page.getByText("End of list", { exact: true })).toBeVisible();
  await expect(loadMore).toHaveCount(0);
  await expect(page.getByText("60 jobs", { exact: true })).toBeVisible();

  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = 900;
  });
  const backToTop = page.getByRole("button", {
    name: "Back to top",
    exact: true,
  });
  await expect(backToTop).toBeVisible();
  await backToTop.click();
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(
    page.getByRole("heading", { name: "Jobs list", exact: true }),
  ).toBeFocused();
});

test("a failed Jobs continuation keeps the rows and Try again appends the next page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const rows = Array.from({ length: 60 }, (_, number) =>
    job("report-run", number + 20, `Owned job ${number + 1}`, {
      failure_code: null,
      failure_label: null,
      attempts: 0,
      can_retry: true,
    }),
  );
  const api = await installJobs(page, { rows });
  let fail = true;
  await page.route("**/api/jobs**", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const url = new URL(route.request().url());
    if (url.searchParams.get("offset") === "45" && fail) {
      fail = false;
      await route.fulfill({
        status: 503,
        headers: answeredHeaders,
        json: { detail: "Unavailable" },
      });
      return;
    }
    await route.fallback();
  });
  await openJobs(page);
  const table = page.getByRole("table", { name: "Jobs", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const alert = scroller.getByRole("alert").filter({
    hasText: "More jobs could not be loaded.",
  });
  await expect(alert).toBeVisible();
  await expectAnsweredReference(alert);
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const readsBefore = api.gets.length;
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
  );
  expect(api.gets).toHaveLength(readsBefore);
  const retry = alert.getByRole("button", { name: "Try again", exact: true });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(alert).toHaveCount(0);
  await expect(table.locator("tbody tr")).toHaveCount(60);
  await expect(
    page.getByRole("button", { name: "Actions for Owned job 51", exact: true }),
  ).toBeFocused();
});

for (const status of [403, 404] as const)
  test(`Jobs shows no rows after a ${status} continuation refusal, including on a prior filter`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const rows = Array.from({ length: 60 }, (_, number) =>
      job(
        number % 2 === 0 ? "backup" : "report-run",
        number + 20,
        `Owned job ${number + 1}`,
        {
          failure_code: null,
          failure_label: null,
          attempts: 0,
          can_retry: true,
        },
      ),
    );
    await installJobs(page, { rows });
    let deny = false;
    await page.route("**/api/jobs**", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const url = new URL(route.request().url());
      if (deny || url.searchParams.get("offset") === "45") {
        deny = true;
        await route.fulfill({ status, json: { detail: "Access ended" } });
        return;
      }
      await route.fallback();
    });
    await openJobs(page);
    const bar = page.getByRole("region", {
      name: "Jobs controls",
      exact: true,
    });
    const table = page.getByRole("table", { name: "Jobs", exact: true });
    await expect(table.locator("tbody tr")).toHaveCount(50);
    // Load a second filter first so its page 1 is in cache.
    await bar.getByRole("button", { name: "Kind: any", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Kind filter", exact: true })
      .getByRole("radio", { name: "Backup", exact: true })
      .click();
    await page.keyboard.press("Escape");
    await expect(table.locator("tbody tr[data-job-id]")).toHaveCount(30);
    await bar
      .getByRole("button", { name: "Remove filter: Kind", exact: true })
      .click();
    await expect(table.locator("tbody tr")).toHaveCount(50);

    const scroller = page.locator(".manage-scroll").filter({ visible: true });
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(table.locator("tbody tr[data-job-id]")).toHaveCount(0);
    const failure = page
      .getByRole("main")
      .getByRole("alert")
      .filter({
        hasText:
          status === 403
            ? "Jobs could not be loaded. You do not have access."
            : "Jobs could not be loaded. This item is no longer available.",
      });
    await expect(failure).toBeVisible();

    // Switching back to the previously loaded filter shows 0 rows and the refusal.
    await bar.getByRole("button", { name: "Kind: any", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Kind filter", exact: true })
      .getByRole("radio", { name: "Backup", exact: true })
      .click();
    await page.keyboard.press("Escape");
    await expect(table.locator("tbody tr[data-job-id]")).toHaveCount(0);
    await expect(failure).toBeVisible();

    deny = false;
    await failure.getByRole("button", { name: "Try again" }).click();
    await expect(
      page.getByRole("table", { name: "Jobs", exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("table", { name: "Jobs", exact: true })
        .locator("tbody tr[data-job-id]"),
    ).toHaveCount(30);
  });

test("a Jobs page with no new rows stops at New updates available and Refresh starts at the top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const rows = Array.from({ length: 60 }, (_, number) =>
    job("report-run", number + 20, `Owned job ${number + 1}`, {
      failure_code: null,
      failure_label: null,
      attempts: 0,
      can_retry: true,
    }),
  );
  await installJobs(page, { rows });
  let stalled = true;
  await page.route("**/api/jobs**", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const url = new URL(route.request().url());
    if (url.searchParams.get("offset") === "45" && stalled) {
      stalled = false;
      await route.fulfill({
        json: {
          items: rows.slice(0, 15),
          pagination: {
            limit: 50,
            offset: 45,
            count: 15,
            total: 10_000,
            has_more: true,
            total_is_capped: true,
          },
        },
      });
      return;
    }
    await route.fallback();
  });
  await openJobs(page);
  const table = page.getByRole("table", { name: "Jobs", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const notice = scroller
    .getByRole("status")
    .filter({ hasText: "New updates available" });
  await expect(notice).toBeVisible();
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await notice.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(notice).toHaveCount(0);
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
});

test("changing a Jobs filter drops loaded pages and scrolls to the top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const rows = Array.from({ length: 60 }, (_, number) =>
    job(
      number % 2 ? "backup" : "report-run",
      number + 20,
      `Mix job ${number + 1}`,
      {
        failure_code: null,
        failure_label: null,
        attempts: 0,
        can_retry: true,
      },
    ),
  );
  const api = await installJobs(page, { rows });
  await openJobs(page);
  const table = page.getByRole("table", { name: "Jobs", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table.locator("tbody tr")).toHaveCount(60);
  const bar = page.getByRole("region", { name: "Jobs controls", exact: true });
  await bar.getByRole("button", { name: "Kind: any", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Kind filter", exact: true })
    .getByRole("radio", { name: "Backup", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect
    .poll(() => api.gets.at(-1)?.searchParams.get("kind"))
    .toBe("backup");
  expect(api.gets.at(-1)?.searchParams.get("offset")).toBe("0");
  expect(api.gets.at(-1)?.searchParams.get("limit")).toBe("50");
  await expect(table.locator("tbody tr")).toHaveCount(30);
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(page.getByText("30 jobs", { exact: true })).toBeVisible();
});

test("Refresh Jobs reloads page 1, drops loaded pages, and returns to the top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const rows = Array.from({ length: 60 }, (_, number) =>
    job("report-run", number + 20, `Owned job ${number + 1}`, {
      failure_code: null,
      failure_label: null,
      attempts: 0,
      can_retry: true,
    }),
  );
  await installJobs(page, { rows });
  await openJobs(page);
  const table = page.getByRole("table", { name: "Jobs", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table.locator("tbody tr")).toHaveCount(60);
  await page.getByRole("button", { name: "Refresh Jobs", exact: true }).click();
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(page.getByText("60 jobs", { exact: true })).toBeVisible();
});

for (const state of ["registry", "unconfirmed"] as const) {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    for (const theme of ["light", "dark"] as const) {
      test(`Jobs ${state} fits ${viewport.width}x${viewport.height} in ${theme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.emulateMedia({
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        await page.route("**/api/users/*/preferences", (route) =>
          route.fulfill({
            json: {
              user_id: new URL(route.request().url()).pathname.split("/")[3],
              theme,
              appearance: { motion: "reduce", keyboard_shortcuts: true },
            },
          }),
        );
        const api = await installJobs(
          page,
          state === "unconfirmed" ? { reply: "lost" } : {},
        );
        await openJobs(page);
        if (state === "unconfirmed") {
          const reread = page.waitForRequest(
            (request) =>
              request.method() === "GET" &&
              new URL(request.url()).pathname === "/api/jobs",
          );
          await (await retry(page, "Nightly backup")).click();
          await expect(
            page
              .getByRole("alert")
              .filter({ hasText: "could not be confirmed" }),
          ).toBeVisible();
          await reread;
          expect(api.posts).toHaveLength(1);
          await expect(
            page.getByRole("button", {
              name: "Check retry result",
              exact: true,
            }),
          ).toBeEnabled();
        } else {
          const breadcrumb = page.getByRole("navigation", {
            name: "Breadcrumb",
            exact: true,
          });
          await expect(
            breadcrumb.getByRole("link", { name: "Manage", exact: true }),
          ).toHaveAttribute("href", "/manage?view=organization");
          await expect(
            breadcrumb.getByText("Jobs", { exact: true }),
          ).toBeVisible();

          await expect(
            page.getByRole("link", { name: "Jobs", exact: true }),
          ).toBeVisible();
          const table = page.getByRole("table", { name: "Jobs", exact: true });
          await expect(table.getByRole("row")).toHaveCount(7);
          await expect(table.getByRole("row").nth(1)).toContainText(
            "Nightly backup",
          );
          await expect(table.getByRole("row").nth(2)).toContainText(
            "Weekly Report",
          );
          await expect(rowMenu(page, "Weekly Report")).toBeVisible();
          await expect(rowMenu(page, "Meeting post")).toBeVisible();
          await expect(rowMenu(page, "Closed Report")).toHaveCount(0);
          const future = table
            .getByRole("row")
            .filter({ hasText: "Future registry work" });
          await expect(future).toContainText("Waiting external");
          await expect(future).toContainText("—");
        }
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.setViewportSize(viewport);
        await expect(page.locator("html")).toHaveClass(
          theme === "dark" ? /dark/ : /^(?!.*dark)/,
        );
        await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
        });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        await expect(
          page.locator('[data-slot="loading-region"][aria-busy="true"]'),
        ).toHaveCount(0);
      });
    }
  }
}

test("Jobs phone rows show the full problem, the state word and 44px targets", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const problem =
    "The report run failed because its department was archived while the run waited in the queue.";
  await installJobs(page, {
    rows: [
      job("report-run", 1, "Weekly Report", {
        subject_link: "/openview?section=reports",
        failure_label: problem,
      }),
      job("event-reminder", 2, "Never ran", {
        state: "pending",
        last_attempt_at: null,
        next_attempt_at: "2026-10-05T00:00:00Z",
        attempts: 0,
        failure_code: null,
        failure_label: null,
        can_retry: false,
      }),
    ],
  });
  await openJobs(page);
  const items = page
    .getByRole("list", { name: "Jobs", exact: true })
    .getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText("Failed");
  await expect(items.nth(0)).toContainText("5 attempts");
  await expect(items.nth(0).getByText(problem, { exact: true })).toBeVisible();
  await expect(items.nth(1)).toContainText("Pending");
  await expect(items.nth(1)).toContainText("Next");
  await expect(items.nth(1)).not.toContainText("attempt");
  for (const target of [
    items.nth(0).getByRole("link", { name: "Weekly Report", exact: true }),
    rowMenu(page, "Weekly Report"),
  ])
    expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await expect(rowMenu(page, "Never ran")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
});

for (const { width, height } of [
  { width: 1440, height: 32 },
  { width: 390, height: 44 },
] as const) {
  test(`a job's menu rows are ${height}px tall at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await installJobs(page, { rows: [seedJobs()[1]] });
    await openJobs(page);
    await rowMenu(page, "Weekly Report").click();
    expect(await menuRowHeights(page)).toEqual([height]);
  });
}

test("Jobs shows Status first with no + Filter at 1440px, overflows Kind on phone, fits all Status options, and keeps no sideways scroll", async ({
  page,
}) => {
  await installJobs(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openJobs(page);
  const bar = page.getByRole("region", { name: "Jobs controls", exact: true });
  await expect(bar.locator('[data-slot="toggle-group"]')).toHaveCount(0);
  await expect(
    bar.getByRole("button", { name: "Filter", exact: true }),
  ).toHaveCount(0);
  await expect(bar.getByRole("searchbox")).toHaveCount(0);
  await expect(bar.getByRole("button").first()).toHaveAccessibleName(
    "Status: all",
  );
  await expect(
    bar.getByRole("button", { name: "Kind: any", exact: true }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 390, height: 844 });
  const statusChip = bar.getByRole("button", {
    name: "Status: all",
    exact: true,
  });
  await expect(statusChip).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Kind: any", exact: true }),
  ).toHaveCount(0);
  await statusChip.click();
  const statusDialog = page.getByRole("dialog", {
    name: "Status filter",
    exact: true,
  });
  for (const label of [
    "All",
    "Pending",
    "Queued",
    "Running",
    "Succeeded",
    "Failed",
    "Canceled",
    "Interrupted",
  ]) {
    await expect(
      statusDialog.getByRole("radio", { name: label, exact: true }),
    ).toBeInViewport();
  }
  await page.keyboard.press("Escape");
  await expect(statusChip).toBeFocused();
  const addFilter = bar.getByRole("button", { name: "Filter", exact: true });
  await addFilter.click();
  await expect(page.getByRole("menuitem")).toHaveText(["Kind"]);
  await page.getByRole("menuitem", { name: "Kind", exact: true }).click();
  const kindDialog = page.getByRole("dialog", {
    name: "Kind filter",
    exact: true,
  });
  await expect(kindDialog).toBeVisible();
  await expect(addFilter).toBeVisible();
  await expect(
    kindDialog.getByRole("radio", { name: "Any kind", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(kindDialog).toBeHidden();
  await expect(addFilter).toBeFocused();
  await expectNoHorizontalScroll(page);
});

test("Jobs returns focus to the first chip after keyboard X or Clear all at 1440px and phone X with both active", async ({
  page,
}) => {
  await installJobs(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openJobs(page);
  const bar = page.getByRole("region", { name: "Jobs controls", exact: true });

  // One active chip: keyboard X lands focus on the first enabled chip.
  await bar.getByRole("button", { name: "Kind: any", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Kind filter", exact: true })
    .getByRole("radio", { name: "Backup", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const removeKind = bar.getByRole("button", {
    name: "Remove filter: Kind",
    exact: true,
  });
  await removeKind.focus();
  await page.keyboard.press("Enter");
  await expect(
    bar.getByRole("button", { name: "Status: all", exact: true }),
  ).toBeFocused();

  // Two active chips: keyboard Clear all lands focus on the first enabled chip.
  await bar.getByRole("button", { name: "Status: all", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Status filter", exact: true })
    .getByRole("radio", { name: "Failed", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: "Kind: any", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Kind filter", exact: true })
    .getByRole("radio", { name: "Backup", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const clearAll = bar.getByRole("button", { name: "Clear all", exact: true });
  await clearAll.focus();
  await page.keyboard.press("Enter");
  await expect(
    bar.getByRole("button", { name: "Status: all", exact: true }),
  ).toBeFocused();

  // Phone with both chips active (no + Filter): X lands on the first enabled chip.
  await page.setViewportSize({ width: 390, height: 844 });
  await bar.getByRole("button", { name: "Status: all", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Status filter", exact: true })
    .getByRole("radio", { name: "Failed", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Status filter", exact: true }),
  ).toBeHidden();
  await bar.getByRole("button", { name: "Kind: any", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Kind filter", exact: true })
    .getByRole("radio", { name: "Backup", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Kind filter", exact: true }),
  ).toBeHidden();
  await expect(
    bar.getByRole("button", { name: "Filter", exact: true }),
  ).toHaveCount(0);
  await bar
    .getByRole("button", { name: "Remove filter: Kind", exact: true })
    .click();
  await expect(
    bar.getByRole("button", { name: "Status: Failed", exact: true }),
  ).toBeFocused();
});
