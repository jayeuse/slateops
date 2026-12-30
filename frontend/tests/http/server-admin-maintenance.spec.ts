import {
  expect,
  expectNoHorizontalScroll,
  signedInAsServerAdmin,
  test,
  type Page,
} from "./helpers/test";
import {
  backupRun,
  mockManageBackupExports,
  readyBackupExport,
  syntheticActingPassword,
} from "./helpers/manage-backups";
import { pageOf } from "../helpers/pagination";

const serverAdminId = "00000000-0000-4000-8000-000000000099";

const forbiddenWords = /Windows|server PC|license file|installer/i;

async function signInServerAdmin(page: Page) {
  await signedInAsServerAdmin(page, { id: serverAdminId });
  await page.route("**/api/server/notifications/unread-count", (route) =>
    route.fulfill({ json: { unread_count: 0 } }),
  );
  await page.route("**/api/server/notifications**", (route) =>
    route.fulfill({ json: pageOf([], { limit: 25, offset: 0, total: 0 }) }),
  );
}

/** The page has its own title and stays readable on a phone. */
async function expectPhoneWidth(page: Page, title: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("heading", { level: 1, name: title }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
}

test("server admin backs up, updates schedule, retries a failed backup, and downloads an export over server routes", async ({
  page,
  baseURL,
}) => {
  await signInServerAdmin(page);
  const exports = await mockManageBackupExports(page, baseURL!, {
    basePath: "/server",
    skipDefaultAuth: true,
    skipEventSource: true,
  });
  const failedRun = backupRun(2, {
    name: "Failed backup",
    state: "failed",
    snapshot_id: null,
    manifest_sha256: null,
    verified_at: null,
    failure_code: "backup_failed",
  });
  const readyRun = backupRun(1, { name: "Nightly backup" });
  const readyExport = readyBackupExport(readyRun.id);
  exports.backups.runs = [readyRun, failedRun];
  exports.operations.set(readyExport.id, readyExport);

  const nonServerBackupCalls: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/backups") || path === "/api/workspace")
      nonServerBackupCalls.push(path);
  });

  await page.goto(`/server?view=backups&export=${readyExport.id}`);
  await expect(page.getByText("Nightly backup").first()).toBeVisible();
  await expect(
    page.getByText("Restore runs on the server, over SSH."),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText(forbiddenWords);

  // Start a backup.
  await page.getByRole("button", { name: "Back up now" }).click();
  await page.getByLabel("Backup name").fill("Before update");
  await page
    .getByRole("dialog", { name: "Back up now" })
    .getByRole("button", { name: "Back up now" })
    .click();
  await expect(page.getByText(/Before update is queued/)).toBeVisible();
  expect(exports.backups.queueRequests.map((item) => item.name)).toEqual([
    "Before update",
  ]);

  // Change the schedule.
  await page.getByRole("button", { name: "Edit schedule" }).click();
  await page
    .getByRole("combobox", { name: "Backup schedule" })
    .selectOption("daily");
  await page.getByRole("button", { name: "Save schedule" }).click();
  await expect(page.getByText("Backup schedule saved.")).toBeVisible();
  expect(exports.backups.patches).toEqual([{ revision: 1, schedule: "daily" }]);
  await page.getByRole("button", { name: "Close backup schedule" }).click();

  // Retry the failed backup.
  await page.getByRole("button", { name: "Inspect Failed backup" }).click();
  await page.getByRole("button", { name: "Retry backup" }).click();
  await expect(page.getByText(/Failed backup is queued/)).toBeVisible();
  expect(exports.backups.retryRequests.map((item) => item.runId)).toEqual([
    failedRun.id,
  ]);

  // Confirm password and verify the server download link.
  await page.getByRole("button", { name: "Confirm password" }).click();
  await page.getByLabel("Current password").fill(syntheticActingPassword);
  await page
    .getByRole("dialog", { name: "Confirm password" })
    .getByRole("button", { name: "Confirm password" })
    .click();
  const download = page.getByRole("link", {
    name: "Download encrypted backup",
  });
  await expect(download).toHaveAttribute(
    "href",
    `/api/server/backups/exports/${readyExport.id}/content`,
  );
  expect(nonServerBackupCalls).toEqual([]);
  await expectPhoneWidth(page, "Backups");
});

test("server admin saves rules, handles stale revisions, and pages security events and changes", async ({
  page,
}) => {
  await signInServerAdmin(page);
  const rules = {
    revision: 1,
    session_timeout_minutes: 60,
    session_retention_days: 365,
    security_event_retention_days: 365,
    password_min_length: 12,
    password_require_mixed_case: true,
    password_require_number: false,
    session_absolute_lifetime_minutes: null as number | null,
    session_concurrent_limit: null as number | null,
    login_failed_attempt_threshold: 5,
    login_window_minutes: 15,
    login_cooldown_minutes: 15,
  };
  const patches: Record<string, unknown>[] = [];
  let forceStaleOnce = false;

  await page.route("**/api/server/rules", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: rules });
      return;
    }
    const body = route.request().postDataJSON() as Record<string, unknown>;
    patches.push(body);
    if (forceStaleOnce) {
      forceStaleOnce = false;
      rules.revision = 3;
      rules.password_min_length = 18;
      await route.fulfill({
        status: 409,
        json: {
          detail: {
            code: "stale_revision",
            message: "Server rules have changed",
          },
        },
      });
      return;
    }
    Object.assign(rules, body, { revision: rules.revision + 1 });
    await route.fulfill({ json: rules });
  });

  const events = Array.from({ length: 2 }, (_, index) => ({
    event_type: index === 0 ? "identity.sign_in" : "identity.sign_in_failure",
    outcome: index === 0 ? "success" : "failure",
    source: "auth",
    occurred_at: `2026-10-0${8 - index}T02:00:00Z`,
    operation_id: `00000000-0000-4000-8000-${String(100 + index).padStart(12, "0")}`,
    actor_id: serverAdminId,
    subject_id: null,
    request_id: null,
    reason: index === 0 ? null : "credentials_rejected",
  }));
  await page.route("**/api/server/security-events**", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const offset = Number(query.get("offset") ?? "0");
    const limit = Number(query.get("limit") ?? "25");
    await route.fulfill({
      json: pageOf(events.slice(offset, offset + limit), {
        limit,
        offset,
        total: events.length,
      }),
    });
  });

  await page.route("**/api/server/audit-logs**", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const cursor = query.get("cursor");
    const isSecondPage = cursor === "page-2";
    const items = isSecondPage
      ? [
          {
            id: "00000000-0000-4000-8000-000000000202",
            created_at: "2026-10-07T02:00:00Z",
            action: "create",
            entity_type: "backup_runs",
            entity_id: null,
            performed_by: serverAdminId,
            changed_fields: ["name"],
          },
        ]
      : [
          {
            id: "00000000-0000-4000-8000-000000000201",
            created_at: "2026-10-08T02:00:00Z",
            action: "update",
            entity_type: "platform_settings",
            entity_id: null,
            performed_by: serverAdminId,
            changed_fields: ["password_min_length"],
          },
        ];
    await route.fulfill({
      json: {
        items,
        pagination: {
          limit: 25,
          offset: isSecondPage ? 1 : 0,
          count: items.length,
          total: 2,
          total_is_capped: false,
          has_more: !isSecondPage,
          next_cursor: isSecondPage ? null : "page-2",
        },
      },
    });
  });

  await page.goto("/server?view=security");
  await expect(page.getByLabel("Minimum password length")).toHaveValue("12");
  await expect(page.locator("body")).not.toContainText(forbiddenWords);

  // Save a rule change with the current revision.
  await page.getByLabel("Session timeout").selectOption("30 minutes");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Rules saved")).toBeVisible();
  expect(patches[0]).toEqual({ revision: 1, session_timeout_minutes: 30 });

  // Stale revision keeps the draft and shows the new saved values.
  forceStaleOnce = true;
  await page.getByLabel("Minimum password length").fill("14");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(
    page.getByText(
      "Policy changed since you opened it. Your draft is kept; review the latest values before saving again.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("alert").getByText("18", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Minimum password length")).toHaveValue("14");

  // Events tab.
  await page.getByRole("tab", { name: "Security events" }).click();
  await expect(page.getByText("Sign-in accepted")).toBeVisible();
  await expect(page.getByText("Sign-in failure")).toBeVisible();

  // Changes tab with cursor paging and field names only.
  await page.getByRole("tab", { name: "Changes" }).click();
  const changesList = page.getByRole("list", { name: "Server changes" });
  await expect(changesList.getByText("Server rules")).toBeVisible();
  await expect(changesList.getByText("Minimum password length")).toBeVisible();
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(changesList.getByText("Backup", { exact: true })).toBeVisible();
  await expectPhoneWidth(page, "Security");
  for (const tab of ["Security events", "Rules"]) {
    await page.getByRole("tab", { name: tab }).click();
    await expectNoHorizontalScroll(page);
  }
});

test("server admin email and updates screens show SSH guidance and copy command", async ({
  page,
}) => {
  await signInServerAdmin(page);
  await page.route("**/api/server/email", (route) =>
    route.fulfill({
      json: {
        configured: true,
        status: "set_up",
        last_accepted_at: null,
        last_failed_at: null,
      },
    }),
  );
  await page.route("**/api/server/version", (route) =>
    route.fulfill({
      json: {
        current_version: "1.0.0",
        status: "available",
        latest_version: "1.2.0",
        observed_at: "2026-10-08T04:00:00Z",
        checked_at: "2026-10-08T04:00:00Z",
        failure_code: null,
        release_url: "https://github.com/jayeuse/slateops/releases/tag/v1.2.0",
      },
    }),
  );

  await page.goto("/server?view=email");
  await expect(page.getByText("Set up, no email sent yet")).toBeVisible();
  await expect(page.getByText("sudo slateops-cloud email")).toBeVisible();
  await expect(page.getByText("Run it on the server, over SSH.")).toBeVisible();
  await expect(
    page.getByText("One email setup sends emails for all organizations."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Copy email setup command" }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText(forbiddenWords);
  await expectPhoneWidth(page, "Email");

  await page.goto("/server?view=updates");
  await expect(page.getByText("1.0.0 · Stable channel")).toBeVisible();
  await expect(page.getByText(/Version 1\.2\.0 is available/)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Release notes" }),
  ).toHaveAttribute(
    "href",
    "https://github.com/jayeuse/slateops/releases/tag/v1.2.0",
  );
  await expect(
    page.getByText("Updates run on the server, over SSH."),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText(forbiddenWords);
  await expectPhoneWidth(page, "Updates");
});
