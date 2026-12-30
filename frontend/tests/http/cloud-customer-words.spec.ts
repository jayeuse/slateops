import { openedSheet } from "./helpers/settled";
import { deskLicense, mockLicense, officeLicense } from "./helpers/license";
import {
  expect,
  expectNoHorizontalScroll,
  signedInAs,
  test,
  type Page,
} from "./helpers/test";

// Cloud customer screens (docs/specs/cloud-permissions.md R16 to R18,
// PC-12 and PC-16): owners and members open Manage, System health, Help and a
// refused feature without server, installation, license-file or email-setup
// words or hidden-section requests, at desktop and phone width.

const OWNER = "00000000-0000-4000-8000-000000000951";
const MEMBER = "00000000-0000-4000-8000-000000000952";

const CUSTOMER_WORDS =
  /server PC|the server|installation|license file|Windows|installer|SMTP|set up email|email is not set up/i;

const FORBIDDEN_PATHS = [
  /^\/api\/backups(?:\/|$)/,
  /^\/api\/version(?:\/|$)/,
  /^\/api\/system\/usage(?:\/|$)/,
  /^\/api\/system\/health-periods(?:\/|$)/,
  /^\/api\/system\/diagnostics(?:\/|$)/,
];

function isForbiddenPath(pathname: string): boolean {
  return FORBIDDEN_PATHS.some((pattern) => pattern.test(pathname));
}

const ownerOrganization = {
  since: "2026-12-20T07:00:00Z",
  backups: {
    state: "late",
    last_success_at: "2026-12-29T06:00:00Z",
    last_result: "failed",
  },
  failed_jobs: 2,
  failed_sign_ins: 1,
  lockouts: 2,
  storage_used_bytes: 1_234_000_000,
};

function statusBody(organization: unknown) {
  return {
    parts: [
      { key: "data", status: "working" },
      { key: "signing_in", status: "working" },
      { key: "files", status: "working" },
      { key: "email", status: "not_set_up" },
    ],
    version: "1.4.0",
    checked_at: "2026-12-30T07:00:00Z",
    organization,
    installation: null,
  };
}

function cloudOffice() {
  return officeLicense({
    customer: null,
    can_import: false,
    edition_name: "Office",
  });
}

function cloudMemberLicense() {
  return deskLicense({
    read_only: true,
    edition_name: "Free",
    phase: "none",
    ends: null,
    can_import: false,
    features: [],
    limits: [
      { limit: "seats", allowed: 2, used: null },
      { limit: "guests", allowed: 0, used: null },
      { limit: "departments", allowed: 2, used: null },
      { limit: "modules", allowed: 3, used: null },
      { limit: "records", allowed: 1000, used: null },
      { limit: "sheets", allowed: 10, used: null },
      { limit: "sheet_rows", allowed: 1000, used: null },
    ],
  });
}

function cloudRefusedFeatureLicense() {
  return deskLicense({
    edition_name: "Free",
    phase: "none",
    read_only: false,
    can_import: false,
    features: [],
    limits: [
      { limit: "seats", allowed: 25, used: 2 },
      { limit: "guests", allowed: 50, used: 0 },
      { limit: "departments", allowed: 2, used: 1 },
      { limit: "modules", allowed: 3, used: 1 },
      { limit: "records", allowed: 1000, used: 12 },
      { limit: "sheets", allowed: 10, used: 0 },
      { limit: "sheet_rows", allowed: 1000, used: 0 },
    ],
  });
}

async function mockAudit(page: Page) {
  const items = [
    {
      id: "00000000-0000-4000-8000-000000000711",
      created_at: "2026-12-29T09:00:00Z",
      performed_by: "00000000-0000-4000-8000-000000000790",
      action: "update",
      entity_type: "records",
      entity_id: "00000000-0000-4000-8000-000000000712",
      department_id: null,
      before: { status: "open" },
      after: { status: "closed" },
      request_id: null,
      request_method: "PATCH",
      request_path: null,
      actor_label: null,
      actor_name: "Mara Santos",
      target_label: "Quote Q-1000",
      note: null,
    },
  ];
  await page.route("**/api/audit-logs**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/audit-logs/options")
      return route.fulfill({
        json: {
          entity_types: ["records"],
          actors: [
            {
              performed_by: "00000000-0000-4000-8000-000000000790",
              actor_label: null,
              actor_name: "Mara Santos",
            },
          ],
        },
      });
    return route.fulfill({
      json: {
        items,
        pagination: {
          limit: 10,
          offset: 0,
          count: items.length,
          total: items.length,
          has_more: false,
          total_is_capped: false,
          next_cursor: null,
        },
      },
    });
  });
}

async function mockJobs(page: Page) {
  const items = [
    {
      id: "00000000-0000-4000-8000-000000000751",
      kind: "report",
      subject_label: "Weekly report",
      subject_link: null,
      state: "succeeded",
      can_retry: false,
      scheduled_for: "2026-12-29T00:00:00Z",
      last_attempt_at: "2026-12-29T00:05:00Z",
      next_attempt_at: null,
      attempts: 1,
      failure_code: null,
      failure_label: null,
    },
  ];
  await page.route("**/api/jobs**", (route) => {
    const url = new URL(route.request().url());
    const limit = Number(url.searchParams.get("limit") ?? 10);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    return route.fulfill({
      json: {
        items,
        pagination: {
          limit,
          offset,
          count: items.length,
          total: items.length,
          has_more: false,
          total_is_capped: false,
        },
      },
    });
  });
}

async function mockStatus(page: Page, organization: unknown) {
  await page.route("**/api/system/status", (route) =>
    route.fulfill({
      headers: { "Cache-Control": "no-store" },
      json: statusBody(organization),
    }),
  );
}

function watchForbiddenRequests(page: Page) {
  const paths: { forbidden: string[]; status: string[] } = {
    forbidden: [],
    status: [],
  };
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (isForbiddenPath(url.pathname)) paths.forbidden.push(url.pathname);
    if (url.pathname === "/api/system/status") paths.status.push(url.pathname);
  });
  return paths;
}

async function expectCustomerWords(page: Page, state: string) {
  expect(await page.locator("body").innerText(), state).not.toMatch(
    CUSTOMER_WORDS,
  );
}

async function openHelp(page: Page) {
  const opener = page.getByRole("button", { name: "Help", exact: true });
  await expect(opener).toBeVisible();
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Help", exact: true });
  await expect(dialog).toBeVisible();
  await openedSheet(dialog);
  return dialog;
}

async function expectCloudManageGuide(page: Page) {
  const dialog = await openHelp(page);
  const guide = dialog.getByRole("region", {
    name: "This page",
    exact: true,
  });
  await expect(guide.getByRole("heading", { name: "Manage" })).toBeVisible();
  const entries = await guide.getByRole("listitem").allTextContents();
  expect(entries.join(" ")).toContain("System health:");
  expect(entries.join(" ")).toContain("Slate Operations works now");
  expect(entries.join(" ")).not.toContain("Parts of Slate Operations");
  for (const entry of entries)
    expect(entry).not.toMatch(/^(Backup|Email|Updates & licensing):/);
  await expectCustomerWords(page, "Help");
  await expectNoHorizontalScroll(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

async function expectHiddenAddresses(
  page: Page,
  requestPaths: { forbidden: string[]; status: string[] },
  role: string,
) {
  const before = requestPaths.forbidden.length;
  const statusBefore = requestPaths.status.length;
  for (const view of ["backup", "email", "updates", "Updates & licensing"]) {
    await page.goto(`/manage?view=${encodeURIComponent(view)}`);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Organization",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Organization settings" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        /not available to your account|is managed by the installation owner/i,
      ),
    ).toHaveCount(0);
    await expectCustomerWords(page, `${role} hidden ${view}`);
    await expectNoHorizontalScroll(page);
  }
  expect(
    requestPaths.forbidden.slice(before),
    `${role} hidden addresses send no hidden-section request`,
  ).toEqual([]);
  expect(
    requestPaths.status.slice(statusBefore),
    `${role} hidden addresses send no email status read`,
  ).toEqual([]);
}

async function expectRefusedFeature(
  page: Page,
  license: { status: unknown },
  viewer: "owner" | "member",
) {
  license.status = cloudRefusedFeatureLicense();
  await page.goto("/comms");
  await expect(
    page.getByRole("heading", {
      name: "OpenComms: available in Office",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Channels, direct messages and threads for your whole organization. This organization is on Free.",
      { exact: true },
    ),
  ).toBeVisible();
  // The plan is the owner's own, so only the owner gets the way to it.
  await expect(
    viewer === "owner"
      ? page.getByRole("main").getByRole("link", {
          name: "See your plan",
          exact: true,
        })
      : page.getByText("Ask the owner of this organization.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "See editions and prices" }),
  ).toHaveCount(0);
  await expect(page.locator('a[href*="view=updates"]')).toHaveCount(0);
  await expectCustomerWords(page, "Refused feature");
  await expectNoHorizontalScroll(page);
}

test("a cloud owner reads no server words in Manage, System health, Help or a refused feature", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signedInAs(page, {
    id: OWNER,
    role: "admin",
    operator: false,
    deployment_mode: "cloud",
  });
  const license = await mockLicense(page, cloudOffice());
  await mockAudit(page);
  await mockJobs(page);
  await mockStatus(page, ownerOrganization);
  const status = watchForbiddenRequests(page);

  await page.goto("/manage?view=organization");
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Organization",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Organization settings" }),
  ).toBeVisible();
  expect(
    status.status,
    "the cloud customer shell sends no email status read",
  ).toEqual([]);
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  for (const hidden of ["Email", "Backup", "Updates & licensing"]) {
    await expect(
      navigation.getByRole("link", { name: hidden, exact: true }),
    ).toHaveCount(0);
  }
  await expectCustomerWords(page, "Owner Organization");
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 390, height: 844 });
  for (const [view, title, ready] of [
    ["organization", "Organization", "Slate Operations"],
    ["health", "System health", "Slate Operations works."],
    ["audit", "Audit", "Quote Q-1000"],
    ["jobs", "Jobs", "Weekly report"],
  ] as const) {
    await page.goto(`/manage?view=${view}`);
    await expect(
      page.getByRole("heading", { level: 1, name: title, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("main").getByText(ready, { exact: true }).first(),
    ).toBeVisible();
    await expectCustomerWords(page, `Owner ${title}`);
    await expectNoHorizontalScroll(page);
  }

  // Backup jobs belong to the server admin, so Jobs offers no such kind.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/manage?view=jobs");
  await page.getByRole("button", { name: "Kind: any", exact: true }).click();
  const kinds = page.getByRole("dialog", { name: "Kind filter", exact: true });
  await expect(kinds.getByText("Report run", { exact: true })).toBeVisible();
  await expect(kinds.getByText("Backup", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });

  // System health: one line, Check again, last check, and the admin's
  // organization card without backup or server rows.
  await page.goto("/manage?view=health");
  await expect(
    page.getByRole("heading", {
      level: 2,
      name: "Slate Operations works.",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Check again", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/Checked (?:at|on Dec 30 at) 3:00 PM/),
  ).toBeVisible();
  const organization = page.getByRole("region", {
    name: "Your organization",
    exact: true,
  });
  await expect(organization.getByRole("term")).toHaveText([
    "Failed jobs",
    "File storage",
  ]);
  await expect(organization.getByRole("definition")).toHaveText([
    /^2 jobs failed in the last 7 days/,
    "Files use 1.2 GBStorage limit: not set yet",
  ]);
  await expect(
    page.getByRole("heading", { name: "Parts of Slate Operations" }),
  ).toHaveCount(0);
  await expect(page.getByText("Installation", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Version", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Download support file" }),
  ).toHaveCount(0);
  const healthHelp = page.getByRole("region", {
    name: "When something goes wrong",
    exact: true,
  });
  await expect(healthHelp).toContainText(
    "Send it to Slate Operations support.",
  );
  await expect(healthHelp).toContainText(
    "If it still does not load, tell Slate Operations support.",
  );
  await expect(page.getByText("Backups", { exact: true })).toHaveCount(0);
  await expectCustomerWords(page, "Owner System health");
  await expectNoHorizontalScroll(page);

  await expectCloudManageGuide(page);
  await expectHiddenAddresses(page, status, "owner");
  await expectRefusedFeature(page, license, "owner");
  expect(status.forbidden).toEqual([]);
});

test("a cloud member reads no server words in Manage, System health, Help or a refused feature", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signedInAs(page, {
    id: MEMBER,
    role: "member",
    operator: false,
    deployment_mode: "cloud",
  });
  const license = await mockLicense(page, cloudMemberLicense());
  await mockStatus(page, null);
  const status = watchForbiddenRequests(page);

  await page.goto("/manage?view=organization");
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Organization",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Organization settings" }),
  ).toBeVisible();
  expect(
    status.status,
    "the cloud customer shell sends no email status read",
  ).toEqual([]);
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  for (const hidden of ["Email", "Backup", "Updates & licensing"]) {
    await expect(
      navigation.getByRole("link", { name: hidden, exact: true }),
    ).toHaveCount(0);
  }
  await expect(
    page.getByText(
      "This organization is read-only for now. Your administrator can help.",
      { exact: true },
    ),
  ).toBeVisible();
  await expectCustomerWords(page, "Member Organization");
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 390, height: 844 });
  for (const [view, title, ready] of [
    ["organization", "Organization", "Slate Operations"],
    ["health", "System health", "Slate Operations works."],
  ] as const) {
    await page.goto(`/manage?view=${view}`);
    await expect(
      page.getByRole("heading", { level: 1, name: title, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("main").getByText(ready, { exact: true }).first(),
    ).toBeVisible();
    await expectCustomerWords(page, `Member ${title}`);
    await expectNoHorizontalScroll(page);
  }

  await page.goto("/manage?view=health");
  await expect(
    page.getByRole("heading", {
      level: 2,
      name: "Slate Operations works.",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Your organization" }),
  ).toHaveCount(0);
  const healthHelp = page.getByRole("region", {
    name: "When something goes wrong",
    exact: true,
  });
  await expect(healthHelp).toContainText("Send it to your administrator.");
  await expect(healthHelp).toContainText(
    "If it still does not load, tell your administrator.",
  );
  await expectCustomerWords(page, "Member System health");
  await expectNoHorizontalScroll(page);

  await expectCloudManageGuide(page);
  await expectHiddenAddresses(page, status, "member");
  await expectRefusedFeature(page, license, "member");
  expect(status.forbidden).toEqual([]);
});
