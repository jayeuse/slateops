import {
  answeredHeaders,
  expect,
  expectNoHorizontalScroll,
  signedInAs,
  signedInAsServerAdmin,
  test,
  type Page,
} from "./helpers/test";
import { profileSelf } from "./helpers/profile-api";

const serverAdminId = "00000000-0000-4000-8000-000000000901";

function statusPayload() {
  return {
    parts: [
      { key: "data", status: "working" },
      { key: "signing_in", status: "working" },
      { key: "files", status: "working" },
      { key: "email", status: "not_set_up" },
    ],
    version: "1.4.0",
    checked_at: "2026-12-30T07:00:00Z",
    organization: null,
    installation: {
      database_bytes: 2_500_000,
      database_measured_at: "2026-12-30T06:59:00Z",
      workers: [
        {
          key: "automations",
          state: "running",
          last_seen_at: "2026-12-30T06:59:30Z",
        },
        {
          key: "report_scheduling",
          state: "running",
          last_seen_at: "2026-12-30T06:59:30Z",
        },
        {
          key: "comms_jobs",
          state: "running",
          last_seen_at: "2026-12-30T06:59:30Z",
        },
        {
          key: "provider_signout",
          state: "running",
          last_seen_at: "2026-12-30T06:59:30Z",
        },
        {
          key: "backup_runner",
          state: "running",
          last_seen_at: "2026-12-30T06:59:30Z",
        },
      ],
    },
  };
}

function usagePayload() {
  return {
    sampled_at: "2026-12-30T07:00:00Z",
    collecting_since: "2026-12-30T06:45:00Z",
    process_count: 1,
    machine: {
      cpu_percent: 22,
      cpu_count: 4,
      memory_used_bytes: 1_000_000_000,
      memory_total_bytes: 4_000_000_000,
    },
    history: [
      {
        at: "2026-12-30T06:55:00Z",
        cpu_percent: 20,
        memory_percent: 25,
      },
      {
        at: "2026-12-30T07:00:00Z",
        cpu_percent: 22,
        memory_percent: 25,
      },
    ],
    processes: [
      {
        label: "api-1",
        cpu_percent: 12,
        memory_bytes: 250_000_000,
        started_at: "2026-12-30T01:00:00Z",
      },
    ],
    database_connections: [{ part: "data", label: "app", open: 4, busy: 1 }],
    jobs: {
      workers: [
        {
          key: "backup_runner",
          state: "running",
          last_seen_at: "2026-12-30T06:59:30Z",
        },
      ],
      active: [{ kind: "backup", state: "running", count: 1 }],
    },
    storage: {
      database_bytes: 2_500_000,
      files_bytes: 500_000,
      disk_used_bytes: 10_000_000_000,
      disk_total_bytes: 100_000_000_000,
      pool_open: 4,
      pool_max: 20,
    },
    database_history: [
      {
        at: "2026-12-30T07:00:00Z",
        database_bytes: 2_500_000,
        data_ms: 15,
      },
    ],
    request_summary: { total: 42, ok: 40, client_error: 1, failed: 1 },
    request_timeline: [
      { at: "2026-12-30T06:59:00Z", ok: 40, client_error: 1, failed: 1 },
    ],
    routes: [
      {
        method: "GET",
        route: "/api/records",
        count: 42,
        p50_ms: 18,
        p95_ms: 95,
        max_ms: 120,
        failed: 1,
      },
    ],
    requests: [
      {
        at: "2026-12-30T06:59:50Z",
        method: "GET",
        route: "/api/records",
        status: 200,
        duration_ms: 18,
        reference: "019a4a3c-7d2e-7b10-8c4f-5e6d7f8a9b0c",
      },
    ],
  };
}

function makeErrorItem(index: number) {
  const hex = index.toString(16).padStart(12, "0");
  return {
    request_id: `019a4a3c-7d2e-7b10-8c4f-${hex}`,
    occurred_at: "2026-12-30T06:55:00Z",
    status: 500,
    method: "GET",
    route: `/api/example/${index}`,
  };
}

async function installServerApi(
  page: Page,
  options: {
    statusFailOnce?: boolean;
    usageFailOnce?: boolean;
    errorsFailOnce?: boolean;
    jobsFailOnce?: boolean;
    notificationsFailOnce?: boolean;
  } = {},
) {
  let statusCalls = 0;
  let usageCalls = 0;
  let errorsCalls = 0;
  let jobsCalls = 0;
  let notificationsCalls = 0;
  const unread = new Set([
    "00000000-0000-4000-8000-000000000951",
    "00000000-0000-4000-8000-000000000952",
  ]);
  const allErrors = Array.from({ length: 27 }, (_, index) =>
    makeErrorItem(index + 1),
  );
  const allNotifications = [
    {
      id: "00000000-0000-4000-8000-000000000951",
      kind: "backup-failed",
      scheduled_for: null,
      created_at: "2026-12-30T06:00:00Z",
      subject_type: "backup_run",
      subject_id: "00000000-0000-4000-8000-000000000961",
    },
    {
      id: "00000000-0000-4000-8000-000000000952",
      kind: "part-stopped",
      scheduled_for: null,
      created_at: "2026-12-30T06:10:00Z",
      subject_type: "system_health_sample",
      subject_id: "00000000-0000-4000-8000-000000000962",
    },
    {
      id: "00000000-0000-4000-8000-000000000953",
      kind: "new-release",
      scheduled_for: null,
      created_at: "2026-12-30T06:20:00Z",
      subject_type: "update_status",
      subject_id: "00000000-0000-4000-8000-000000000963",
    },
  ];

  await page.route("**/api/server/status", (route) => {
    statusCalls += 1;
    if (options.statusFailOnce && statusCalls === 1)
      return route.fulfill({
        status: 500,
        headers: answeredHeaders,
        json: { detail: "Server error" },
      });
    return route.fulfill({ json: statusPayload() });
  });
  await page.route("**/api/server/health-periods*", (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({
      json: {
        items: [],
        pagination: {
          limit: Number(url.searchParams.get("limit") ?? 20),
          offset: Number(url.searchParams.get("offset") ?? 0),
          count: 0,
          total: 0,
          has_more: false,
          total_is_capped: false,
        },
        oldest_sample_at: null,
      },
    });
  });
  await page.route("**/api/server/usage", (route) => {
    usageCalls += 1;
    if (options.usageFailOnce && usageCalls === 1)
      return route.fulfill({
        status: 500,
        headers: answeredHeaders,
        json: { detail: "Server error" },
      });
    return route.fulfill({ json: usagePayload() });
  });
  await page.route("**/api/server/errors*", (route) => {
    errorsCalls += 1;
    if (options.errorsFailOnce && errorsCalls === 1)
      return route.fulfill({
        status: 500,
        headers: answeredHeaders,
        json: { detail: "Server error" },
      });
    const url = new URL(route.request().url());
    const limit = Number(url.searchParams.get("limit") ?? 25);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const slice = allErrors.slice(offset, offset + limit);
    return route.fulfill({
      json: {
        items: slice,
        pagination: {
          limit,
          offset,
          count: slice.length,
          total: allErrors.length,
          has_more: offset + slice.length < allErrors.length,
          total_is_capped: false,
        },
      },
    });
  });
  await page.route("**/api/server/jobs", (route) => {
    jobsCalls += 1;
    if (options.jobsFailOnce && jobsCalls === 1)
      return route.fulfill({
        status: 503,
        headers: answeredHeaders,
        json: {
          detail: {
            code: "jobs_unavailable",
            message: "Job metadata is unavailable",
          },
        },
      });
    return route.fulfill({
      json: {
        counts: [
          { kind: "backup", state: "succeeded", count: 5 },
          { kind: "report-run", state: "running", count: 1 },
        ],
      },
    });
  });
  await page.route("**/api/server/notifications/unread-count", (route) =>
    route.fulfill({ json: { unread_count: unread.size } }),
  );
  await page.route("**/api/server/notifications/read-all", (route) => {
    unread.clear();
    return route.fulfill({ json: { updated_count: 2 } });
  });
  await page.route(/\/api\/server\/notifications\/[^/]+\/read$/, (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[4];
    unread.delete(id);
    const found = allNotifications.find((item) => item.id === id)!;
    return route.fulfill({
      json: {
        ...found,
        status: "read",
        read_at: "2026-12-30T07:01:00Z",
      },
    });
  });
  await page.route("**/api/server/notifications?*", (route) => {
    notificationsCalls += 1;
    if (options.notificationsFailOnce && notificationsCalls === 1)
      return route.fulfill({
        status: 500,
        headers: answeredHeaders,
        json: { detail: "Server error" },
      });
    const url = new URL(route.request().url());
    const limit = Number(url.searchParams.get("limit") ?? 20);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const items = allNotifications
      .slice(offset, offset + limit)
      .map((item) => ({
        ...item,
        status: unread.has(item.id) ? "unread" : "read",
        read_at: unread.has(item.id) ? null : "2026-12-30T07:01:00Z",
      }));
    return route.fulfill({
      json: {
        items,
        pagination: {
          limit,
          offset,
          count: items.length,
          total: allNotifications.length,
          has_more: offset + items.length < allNotifications.length,
          total_is_capped: false,
        },
      },
    });
  });
}

test("server admin opens /server, redirects /boards, shows only the twelve menu items, and makes no organization requests", async ({
  page,
}) => {
  await signedInAsServerAdmin(page);
  await installServerApi(page);
  const disallowedRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return;
    const allowed =
      url.pathname.startsWith("/api/server/") ||
      url.pathname.startsWith("/api/auth/") ||
      url.pathname === `/api/users/${serverAdminId}/preferences` ||
      // The theme that every signed-in account reads; it names no organization.
      url.pathname === "/api/workspace/appearance";
    if (!allowed)
      disallowedRequests.push(`${request.method()} ${url.pathname}`);
  });

  await page.goto("/boards");
  await expect(page).toHaveURL(/\/server$/);
  const sidebar = page.getByRole("navigation", { name: "Server navigation" });
  await expect(sidebar.getByRole("link")).toHaveText([
    "Status",
    "Live",
    "Errors",
    "Jobs",
    "Accounts",
    "Registration",
    "Organizations",
    "Licenses",
    "Backups",
    "Security",
    "Email",
    "Updates",
  ]);
  await expect(page.getByText("No organization yet")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "OpenView" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "OpenComms" })).toHaveCount(0);
  await expect(page.getByText("1.4.0")).toBeVisible();
  expect(disallowedRequests).toEqual([]);
});

test("non-server-admin accounts in cloud and on_premise see the not-found page on /server without calling /api/server", async ({
  page,
}) => {
  const serverRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/server"))
      serverRequests.push(url.pathname);
  });

  await signedInAs(page, {
    id: "00000000-0000-4000-8000-000000000101",
    role: "admin",
    operator: true,
    deployment_mode: "on_premise",
  });
  await page.goto("/server");
  await expect(
    page.getByRole("heading", { name: "This slate is blank." }),
  ).toBeVisible();

  await signedInAs(page, {
    id: "00000000-0000-4000-8000-000000000102",
    role: "member",
    operator: false,
    deployment_mode: "cloud",
  });
  await page.goto("/server");
  await expect(
    page.getByRole("heading", { name: "This slate is blank." }),
  ).toBeVisible();
  expect(serverRequests).toEqual([]);
});

test("server admin opens Account settings from the account menu, and has no profile page", async ({
  page,
}) => {
  await signedInAsServerAdmin(page);
  await installServerApi(page);
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        ...profileSelf(serverAdminId, null),
        operator: true,
        deployment_mode: "cloud",
      },
    }),
  );
  await page.route("**/api/auth/sessions", (route) =>
    route.fulfill({ headers: answeredHeaders, json: [] }),
  );

  await page.goto("/server");
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("menuitem", { name: "Account settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Account settings" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Change password" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "View your profile" }),
  ).toHaveCount(0);

  await page.goto("/profile");
  await expect(page).toHaveURL(/\/server$/);
});

test("server admin without two-step verification completes the gate before /server opens", async ({
  page,
}) => {
  await signedInAsServerAdmin(page, { assuranceLevel: "aal1" });
  await installServerApi(page);

  await page.goto("/server");
  await expect(
    page.getByRole("heading", { name: "Complete two-step verification" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Account settings" }),
  ).toHaveCount(0);
  await page.getByLabel("Verification code").fill("123456");
  await page.getByRole("button", { name: "Verify code" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Status" }),
  ).toBeVisible();
});

test("a server admin without an authenticator sets one up before /server opens", async ({
  page,
}) => {
  await signedInAsServerAdmin(page, { assuranceLevel: "aal2", factors: [] });
  await installServerApi(page);

  await page.goto("/server");
  await expect(
    page.getByRole("heading", { name: "Complete two-step verification" }),
  ).toBeVisible();
  await expect(page.getByText("Step 1 of 3")).toBeVisible();
});

test("a server page refused for two-step verification keeps its own retry when the two steps are complete", async ({
  page,
}) => {
  await signedInAsServerAdmin(page);
  await installServerApi(page);
  let refused = true;
  await page.route("**/api/server/status", (route) =>
    refused
      ? route.fulfill({
          status: 403,
          headers: answeredHeaders,
          json: {
            detail: {
              code: "mfa_required",
              message: "Two-step verification is required",
            },
          },
        })
      : route.fulfill({ json: statusPayload() }),
  );

  let mfaChecks = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/auth/mfa") mfaChecks += 1;
  });

  // The server refuses, but its two-step answer names nothing to complete.
  await page.goto("/server");
  await expect(
    page.getByText(
      "The status could not be loaded. Try Check again in a minute.",
    ),
  ).toBeVisible();
  // One check opened the page and one followed the refusal.
  await expect.poll(() => mfaChecks).toBe(2);
  await expect(
    page.getByRole("heading", { level: 1, name: "Status" }),
  ).toBeVisible();
  await expect(page.getByText("Authenticator verified")).toHaveCount(0);
  refused = false;
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByText("1.4.0")).toBeVisible();
});

test("Status, Live, Errors, Jobs, and server messages support retry, paging, and phone width without sideways scrolling", async ({
  page,
}) => {
  await signedInAsServerAdmin(page);
  await installServerApi(page, {
    statusFailOnce: true,
    usageFailOnce: true,
    errorsFailOnce: true,
    jobsFailOnce: true,
    notificationsFailOnce: true,
  });

  await page.goto("/server?view=status");
  await expect(
    page.getByText(
      "The status could not be loaded. Try Check again in a minute.",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByText("1.4.0")).toBeVisible();

  await page.goto("/server?view=live");
  await expect(
    page.getByText("Live usage could not be loaded. Try again in a minute."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByRole("button", { name: "Logs & details" }).click();
  await expect(page.getByRole("link", { name: "Open Jobs" })).toHaveAttribute(
    "href",
    "/server?view=jobs",
  );

  await page.goto("/server?view=errors");
  await expect(
    page.getByText("Server errors could not be loaded."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("1–25 of 27")).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("26–27 of 27")).toBeVisible();

  await page.goto("/server?view=jobs");
  await expect(
    page.getByText("Job counts are unavailable right now."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("No jobs are waiting or failed.")).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Job counts" }).getByText("Backup"),
  ).toBeVisible();

  await page.getByRole("button", { name: /Server messages/ }).click();
  await expect(page.getByText("Could not load server messages.")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Backup failed")).toBeVisible();
  await expect(page.getByText("A part stopped")).toBeVisible();
  await expect(page.getByText("New release")).toBeVisible();
  await page.getByRole("button", { name: "Mark all as read" }).click();
  await expect(
    page.getByRole("button", { name: "Server messages, 0 unread" }),
  ).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  for (const view of ["status", "live", "errors", "jobs"]) {
    await page.goto(`/server?view=${view}`);
    await expect(page.getByRole("main")).toBeVisible();
    await expectNoHorizontalScroll(page);
  }
});
