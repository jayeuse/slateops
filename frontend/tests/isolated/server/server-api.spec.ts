import { expect, test } from "@playwright/test";

import { isServerAdmin } from "../../../src/lib/auth-api";
import { workspaceStartRoute } from "../../../src/components/workspace-start";
import {
  downloadServerDiagnostics,
  getServerJobs,
  getServerNotificationUnreadCount,
  getServerStatus,
  getServerUsage,
  isJobsUnavailable,
  listServerErrors,
  listServerHealthPeriods,
  listServerNotifications,
  markAllServerNotificationsRead,
  markServerNotificationRead,
  serverErrorReference,
  serverNotificationPresentation,
  summarizeServerJobs,
} from "../../../src/components/systems/server/adapters/server-api";
import {
  SERVER_NAV_ITEMS,
  parseServerView,
  serverViewLabel,
} from "../../../src/components/systems/server/server-view";
import { ApiContractError, ApiError } from "../../../src/lib/api";
import { installFetch } from "../helpers/fake-fetch";
import { wirePagination } from "../../helpers/pagination";

const userId = "00000000-0000-4000-8000-000000000901";
const errId1 = "019a4a3c-7d2e-7b10-8c4f-5e6d7f8a9b0c";
const notifId1 = "00000000-0000-4000-8000-000000000911";
const notifId2 = "00000000-0000-4000-8000-000000000912";

const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

test("isServerAdmin accepts only cloud operator accounts", () => {
  expect(isServerAdmin({ operator: true, deploymentMode: "cloud" })).toBe(true);
  expect(isServerAdmin({ operator: true, deploymentMode: "on_premise" })).toBe(
    false,
  );
  expect(isServerAdmin({ operator: false, deploymentMode: "cloud" })).toBe(
    false,
  );
  expect(isServerAdmin(null)).toBe(false);
  expect(isServerAdmin(undefined)).toBe(false);
});

test("workspaceStartRoute sends a cloud server admin straight to /server with no organization reads", async () => {
  const mock = installFetch((input) => {
    const path = String(input);
    if (path === "/api/auth/me") {
      return json({
        id: userId,
        username: "server_admin",
        display_name: null,
        avatar_file_id: null,
        role: null,
        default_organization_blocked: null,
        access: [],
        memberships: [],
        pending_invitations: [],
        current_organization: null,
        operator: true,
        deployment_mode: "cloud",
        password_change_required: false,
      });
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  try {
    await expect(workspaceStartRoute()).resolves.toBe("/server");
    expect(mock.requests.map(({ input }) => String(input))).toEqual([
      "/api/auth/me",
    ]);
  } finally {
    mock.restore();
  }
});

test("workspaceStartRoute keeps password change ahead of /server for a server admin", async () => {
  const mock = installFetch((input) => {
    const path = String(input);
    if (path === "/api/auth/me") {
      return json({
        id: userId,
        username: "server_admin",
        display_name: null,
        avatar_file_id: null,
        role: null,
        default_organization_blocked: null,
        access: [],
        memberships: [],
        pending_invitations: [],
        current_organization: null,
        operator: true,
        deployment_mode: "cloud",
        password_change_required: true,
      });
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  try {
    await expect(workspaceStartRoute()).resolves.toBe("/auth/change-password");
    expect(mock.requests.map(({ input }) => String(input))).toEqual([
      "/api/auth/me",
    ]);
  } finally {
    mock.restore();
  }
});

test("parseServerView keeps the twelve menu items in order and defaults unknown values to status", () => {
  expect(SERVER_NAV_ITEMS.map((item) => item.label)).toEqual([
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
  expect(parseServerView(null)).toBe("status");
  expect(parseServerView("unknown")).toBe("status");
  expect(parseServerView("ERRORS")).toBe("errors");
  expect(parseServerView("REGISTRATION")).toBe("registration");
  expect(parseServerView("ORGANIZATIONS")).toBe("organizations");
  expect(serverViewLabel("jobs")).toBe("Jobs");
  expect(serverViewLabel("registration")).toBe("Registration");
  expect(serverViewLabel("organizations")).toBe("Organizations");
});

test("server status, periods, usage, and diagnostics call the /api/server routes", async () => {
  const mock = installFetch((input) => {
    const path = String(input);
    if (path === "/api/server/status")
      return json({
        parts: [
          { key: "data", status: "working" },
          { key: "signing_in", status: "working" },
          { key: "files", status: "working" },
          { key: "email", status: "set_up" },
        ],
        version: "1.2.3",
        checked_at: "2026-12-30T07:00:00Z",
        organization: null,
        installation: {
          database_bytes: 1024,
          database_measured_at: "2026-12-30T06:59:00Z",
          workers: [
            {
              key: "backup_runner",
              state: "running",
              last_seen_at: "2026-12-30T06:59:30Z",
            },
          ],
        },
      });
    if (path === "/api/server/health-periods?limit=20&offset=0")
      return json({
        items: [],
        pagination: wirePagination({ limit: 20, count: 0, total: 0 }),
        oldest_sample_at: null,
      });
    if (path === "/api/server/usage")
      return json({
        sampled_at: "2026-12-30T07:00:00Z",
        collecting_since: "2026-12-30T06:45:00Z",
        process_count: 1,
        machine: {
          cpu_percent: 12,
          cpu_count: 4,
          memory_used_bytes: 512,
          memory_total_bytes: 1024,
        },
        history: [],
        processes: [],
        database_connections: [],
        jobs: { workers: [], active: [] },
        storage: {
          database_bytes: 1024,
          files_bytes: 0,
          disk_used_bytes: 100,
          disk_total_bytes: 1000,
          pool_open: 1,
          pool_max: 10,
        },
        database_history: [],
        request_summary: { total: 0, ok: 0, client_error: 0, failed: 0 },
        request_timeline: [],
        routes: [],
        requests: [],
      });
    if (path === "/api/server/diagnostics")
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "Content-Disposition":
            'attachment; filename="slateops-diagnostics-installation-20261230-0700Z.json"',
        },
      });
    throw new Error(`Unexpected request: ${path}`);
  });
  try {
    const status = await getServerStatus("person");
    expect(status.version).toBe("1.2.3");
    const periods = await listServerHealthPeriods(
      { limit: 20, offset: 0 },
      "background",
    );
    expect(periods.items).toEqual([]);
    const usage = await getServerUsage();
    expect(usage.process_count).toBe(1);
    const file = await downloadServerDiagnostics();
    expect(file.filename).toBe(
      "slateops-diagnostics-installation-20261230-0700Z.json",
    );
    expect(mock.requests.map(({ input }) => String(input))).toEqual([
      "/api/server/status",
      "/api/server/health-periods?limit=20&offset=0",
      "/api/server/usage",
      "/api/server/diagnostics",
    ]);
  } finally {
    mock.restore();
  }
});

test("listServerErrors validates paging, newest-first query params, and reference formatting", async () => {
  expect(serverErrorReference(errId1)).toBe("7f8a9b0c");
  const mock = installFetch((input) => {
    const path = String(input);
    if (
      path ===
      "/api/server/errors?limit=25&offset=0&sort_by=occurred_at&sort_order=desc"
    )
      return json({
        items: [
          {
            request_id: errId1,
            occurred_at: "2026-12-30T06:50:00Z",
            status: 500,
            method: "GET",
            route: "/api/records",
          },
        ],
        pagination: wirePagination({ limit: 25, count: 1, total: 1 }),
      });
    return json({
      items: [],
      pagination: wirePagination({ limit: 10, count: 0, total: 0 }),
    });
  });
  try {
    const page = await listServerErrors({ limit: 25, offset: 0 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0].request_id).toBe(errId1);
    await expect(listServerErrors({ limit: 25, offset: 25 })).rejects.toThrow(
      ApiContractError,
    );
  } finally {
    mock.restore();
  }
});

test("getServerJobs summarizes waiting/failed counts and identifies 503 jobs_unavailable", async () => {
  expect(
    summarizeServerJobs([
      { kind: "backup", state: "succeeded", count: 3 },
      { kind: "report-run", state: "running", count: 1 },
    ]),
  ).toEqual({ waitingCount: 0, failedCount: 0, noWaitingOrFailed: true });
  expect(
    summarizeServerJobs([{ kind: "backup", state: "failed", count: 2 }]),
  ).toEqual({ waitingCount: 0, failedCount: 2, noWaitingOrFailed: false });
  expect(
    isJobsUnavailable(
      new ApiError(
        503,
        "Job metadata is unavailable",
        undefined,
        "jobs_unavailable",
      ),
    ),
  ).toBe(true);
  expect(
    isJobsUnavailable(new ApiError(500, "Server error", undefined, "other")),
  ).toBe(false);

  const mock = installFetch(() =>
    json({
      counts: [{ kind: "backup", state: "succeeded", count: 4 }],
    }),
  );
  try {
    const result = await getServerJobs();
    expect(result.counts).toEqual([
      { kind: "backup", state: "succeeded", count: 4 },
    ]);
  } finally {
    mock.restore();
  }
});

test("server notifications validate the three cloud kinds and map their destinations", async () => {
  expect(serverNotificationPresentation("backup-failed")).toEqual({
    title: "Backup failed",
    href: "/server?view=backups",
    actionLabel: "Open Backups",
  });
  expect(serverNotificationPresentation("part-stopped")).toEqual({
    title: "A part stopped",
    href: "/server?view=status",
    actionLabel: "Open Status",
  });
  expect(serverNotificationPresentation("new-release")).toEqual({
    title: "New release",
    href: "/server?view=updates",
    actionLabel: "Open Updates",
  });

  const mock = installFetch((input, init) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && path === "/api/server/notifications/unread-count")
      return json({ unread_count: 2 });
    if (
      method === "GET" &&
      path === "/api/server/notifications?limit=20&offset=0&status=unread"
    )
      return json({
        items: [
          {
            id: notifId1,
            kind: "part-stopped",
            status: "unread",
            scheduled_for: null,
            created_at: "2026-12-30T06:00:00Z",
            read_at: null,
            subject_type: "system_health_sample",
            subject_id: notifId2,
          },
        ],
        pagination: wirePagination({ limit: 20, count: 1, total: 1 }),
      });
    if (
      method === "POST" &&
      path === `/api/server/notifications/${notifId1}/read`
    )
      return json({
        id: notifId1,
        kind: "part-stopped",
        status: "read",
        scheduled_for: null,
        created_at: "2026-12-30T06:00:00Z",
        read_at: "2026-12-30T06:05:00Z",
        subject_type: "system_health_sample",
        subject_id: notifId2,
      });
    if (method === "POST" && path === "/api/server/notifications/read-all")
      return json({ updated_count: 2 });
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  try {
    await expect(getServerNotificationUnreadCount()).resolves.toBe(2);
    const page = await listServerNotifications({ status: "unread" });
    expect(page.items[0].kind).toBe("part-stopped");
    const read = await markServerNotificationRead(notifId1);
    expect(read.status).toBe("read");
    await expect(markAllServerNotificationsRead()).resolves.toBe(2);
  } finally {
    mock.restore();
  }
});
