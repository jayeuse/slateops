import {
  authMeBody,
  defaultOrganization,
  expect,
  expectNoHorizontalScroll,
  heldResponse,
  test,
  type Page,
} from "./helpers/test";
import {
  fixtureId,
  ids,
  mockAccessApi,
  openSheetAdvanced,
  type Api,
} from "./helpers/access-api";
import { openedSheet } from "./helpers/settled";

// An organization owner in the cloud: every Access screen shows and acts only
// on this organization's part of a person (docs/specs/cloud-permissions.md,
// R11, R12, R16, R18, slices P5 C-1 to C-7). The backend answers are mocked;
// the on-premise columns and temporary password stay proven by the existing
// access-row-grammar.spec.ts and access-email-optional.spec.ts journeys.

const forbiddenText = /installation|server PC|the server|temporary password/i;
const cloudPolicyLine =
  "Password and session rules are the same for everyone. You find them in Account settings.";

const policyBody = {
  revision: 1,
  session_timeout_minutes: 60,
  session_absolute_lifetime_minutes: null,
  session_concurrent_limit: null,
  session_retention_days: 365,
  security_event_retention_days: 365,
  password_min_length: 12,
  password_require_mixed_case: true,
  password_require_number: false,
  mfa_require_admin: false,
  mfa_require_member: false,
  mfa_require_guest: false,
  mfa_grace_days: 0,
  login_failed_attempt_threshold: 5,
  login_window_minutes: 15,
  login_cooldown_minutes: 15,
  ip_allow_list: [] as string[],
};

const personSecurity = {
  user_id: ids.ben,
  verified_factor_count: null,
  target_eligible: true,
  smtp_configured: true,
};

function statusBody() {
  return {
    parts: [
      { key: "data", status: "working" },
      { key: "signing_in", status: "working" },
      { key: "files", status: "working" },
      { key: "email", status: "set_up" },
    ],
    version: "0.1.0",
    checked_at: "2026-10-06T08:00:00Z",
    organization: null,
    installation: null,
  };
}

async function setupCloudOwner(page: Page) {
  const api = await mockAccessApi(page, {
    identity: { id: ids.rosa, role: "admin", access: [] },
  });
  api.on("GET", "/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: ids.rosa,
        username: "rosa",
        role: "admin",
        operator: false,
        deployment_mode: "cloud",
        current_organization: {
          ...defaultOrganization,
          role: "admin",
          access: [],
          owner: true,
        },
      }),
    }),
  );
  api.on("GET", "/api/auth/mfa", (route) =>
    route.fulfill({
      json: {
        user_id: ids.rosa,
        assurance_level: "aal2",
        required: false,
        policy_required: false,
        required_since: null,
        enrollment_deadline: null,
        factors: [],
      },
    }),
  );
  api.on("GET", `/api/users/${ids.ben}/security`, (route) =>
    route.fulfill({ json: personSecurity }),
  );
  api.on("GET", `/api/users/${ids.ben}/worksheet-impact`, (route) =>
    route.fulfill({ json: { opening_count: 0 } }),
  );
  const policy = { ...policyBody, ip_allow_list: [] as string[] };
  const writes: Record<string, unknown>[] = [];
  api.on("GET", "/api/workspace/security", (route) =>
    route.fulfill({ json: policy }),
  );
  api.on("PATCH", "/api/workspace/security", (route, call) => {
    const patch = call.body as Record<string, unknown>;
    writes.push({ ...patch });
    Object.assign(policy, patch, { revision: Number(policy.revision) + 1 });
    return route.fulfill({ json: policy });
  });
  return { api, writes, policy };
}

function expectNoHiddenReads(api: Api) {
  for (const read of [...api.listReads, ...api.countReads]) {
    expect(read.get("mfa")).toBeNull();
    expect(read.get("history")).toBeNull();
    expect(read.get("inactive_days")).toBeNull();
  }
}

async function countStatusReads(page: Page) {
  const reads: string[] = [];
  await page.route("**/api/system/status", (route) => {
    reads.push(route.request().url());
    return route.fulfill({ json: statusBody() });
  });
  return reads;
}

async function openPersonPanel(page: Page, name: string) {
  await page
    .getByRole("button", { name: `Manage ${name}`, exact: true })
    .click();
  return openedSheet(page.getByRole("dialog", { name, exact: true }));
}

for (const width of [1440, 390] as const) {
  test(`cloud owner sees and acts only on this organization's people at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const { api, writes } = await setupCloudOwner(page);
    const statusReads = await countStatusReads(page);

    // A typed address with the hidden filters opens the list without them.
    await page.goto(
      "/access?view=people&mfa=without&history=inactive&inactive_days=30",
    );
    await expect(page).not.toHaveURL(/[?&](mfa|history|inactive_days)=/);
    const controls = page.getByRole("region", {
      name: "Search people controls",
      exact: true,
    });
    await expect(
      controls.getByRole("button", { name: /^Two-step:/ }),
    ).toHaveCount(0);
    await expect(
      controls.getByRole("button", { name: /^Activity:/ }),
    ).toHaveCount(0);
    await controls.getByRole("button", { name: "Filter", exact: true }).click();
    const addFilter = page.getByRole("menu", { name: "Add filter" });
    await expect(
      addFilter.getByRole("menuitem", { name: "Department", exact: true }),
    ).toBeVisible();
    await expect(addFilter).toBeFocused();
    await expect(
      page.getByRole("menuitem", { name: "Two-step", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("menuitem", { name: "Activity", exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(addFilter).toBeHidden();

    if (width === 1440) {
      const table = page.getByRole("table", { name: "People", exact: true });
      await expect(table.getByRole("row", { name: /Ben Cruz/ })).toBeVisible();
      expect(
        (await table.getByRole("columnheader").allInnerTexts()).map((text) =>
          text.trim(),
        ),
      ).toEqual(["Person", "Role", "Status", "Groups", "Departments"]);
    } else {
      const list = page.getByRole("list", { name: "People", exact: true });
      const ben = list.getByRole("listitem").filter({ hasText: "Ben Cruz" });
      await expect(ben).toBeVisible();
      await expect(ben).toContainText("ben@example.com");
      await expectNoHorizontalScroll(page);
    }
    expect(api.listReads.length).toBeGreaterThan(0);
    expectNoHiddenReads(api);

    // Person panel: plain account facts, membership actions with this
    // organization's words, no temporary password.
    const sheet = await openPersonPanel(page, "Ben Cruz");
    await expect(
      sheet.getByRole("textbox", { name: "Name", exact: true }),
    ).toHaveCount(0);
    await expect(
      sheet.getByRole("textbox", { name: "Username", exact: true }),
    ).toHaveCount(0);
    await expect(
      sheet.getByRole("textbox", { name: "Job title", exact: true }),
    ).toHaveCount(0);
    await expect(sheet.getByText("ben@example.com").first()).toBeVisible();
    await expect(
      sheet.getByText("Ben Cruz", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      sheet.getByText("Clerk", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      sheet.getByRole("combobox", { name: "Role", exact: true }),
    ).toBeVisible();
    await expect(
      sheet.getByText("Two-step verification", { exact: true }),
    ).toHaveCount(0);
    await expect(sheet.getByText("Last sign-in", { exact: true })).toHaveCount(
      0,
    );
    await expect(sheet.getByText("Last activity", { exact: true })).toHaveCount(
      0,
    );

    await openSheetAdvanced(sheet);
    await expect(
      sheet.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await expect(
      sheet.getByRole("button", { name: "Remove", exact: true }),
    ).toBeVisible();
    await expect(
      sheet.getByRole("button", { name: "Disable", exact: true }),
    ).toHaveCount(0);
    await expect(
      sheet.getByRole("button", { name: "Delete", exact: true }),
    ).toHaveCount(0);
    await sheet.getByRole("button", { name: "Pause", exact: true }).click();
    const pause = page.getByRole("alertdialog", {
      name: "Pause access?",
      exact: true,
    });
    await expect(pause).toContainText(
      "They cannot open this organization until you activate them again.",
    );
    await pause.getByRole("button", { name: "Cancel", exact: true }).click();
    await sheet.getByRole("button", { name: "Remove", exact: true }).click();
    const remove = page.getByRole("alertdialog", {
      name: "Remove from organization?",
      exact: true,
    });
    await expect(remove).toContainText(
      "They lose access to this organization. Their account stays.",
    );
    await remove.getByRole("button", { name: "Cancel", exact: true }).click();

    await sheet.getByRole("tab", { name: "Sessions", exact: true }).click();
    const sessions = sheet.getByRole("list", {
      name: "Sessions",
      exact: true,
    });
    await expect(sessions.getByRole("listitem")).toHaveCount(2);
    await sheet
      .getByRole("button", { name: "End sign-ins", exact: true })
      .click();
    const end = page.getByRole("alertdialog", {
      name: "End sign-ins?",
      exact: true,
    });
    await expect(end).toContainText(
      "They are signed out of this organization.",
    );
    await end
      .getByRole("button", { name: "End sign-ins", exact: true })
      .click();
    await expect
      .poll(() => api.sent("DELETE", `/api/users/${ids.ben}/sessions`).length)
      .toBe(1);
    await expect(
      sheet.getByRole("list", { name: "Sessions", exact: true }),
    ).toHaveCount(0);
    await expect(sheet).toContainText("No active sessions.");

    await sheet.getByRole("tab", { name: "Security", exact: true }).click();
    await expect(
      sheet.getByRole("heading", { name: "Sign-in security", exact: true }),
    ).toBeVisible();
    await expect(sheet.getByText(/^Two-step verification:/)).toHaveCount(0);
    await expect(sheet.getByText("Temporary password")).toHaveCount(0);
    await expect(
      sheet.getByRole("button", { name: "Set a temporary password" }),
    ).toHaveCount(0);
    await openSheetAdvanced(
      sheet.getByRole("tabpanel", { name: "Security", exact: true }),
    );
    await expect(
      sheet.getByRole("button", {
        name: "Reset two-step verification",
        exact: true,
      }),
    ).toBeEnabled();
    expect(
      api.sent("POST", `/api/users/${ids.ben}/temporary-password`),
    ).toHaveLength(0);
    await expect(sheet).not.toContainText(forbiddenText);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("main")).not.toContainText(forbiddenText);

    // Security rules: organization rules only, and the save carries only them.
    await page.goto("/access?view=security");
    const workspace = page.getByRole("region", {
      name: "Security workspace",
      exact: true,
    });
    await expect(
      workspace.getByText("Two-step optional", { exact: true }),
    ).toBeVisible();
    await expect(workspace).not.toContainText("12-character passwords");
    await expect(workspace).not.toContainText("60-minute timeout");
    await page
      .getByRole("button", { name: "Edit policy", exact: true })
      .click();
    const policy = page.getByRole("dialog", {
      name: "Account policy",
      exact: true,
    });
    await expect(policy).toContainText(cloudPolicyLine);
    await expect(policy).not.toContainText(/installation owner/i);
    await expect(policy).not.toContainText(forbiddenText);
    for (const label of [
      "Minimum password length",
      "Session timeout",
      "Longest session",
      "Keep session history (days)",
      "Failed attempts before lockout",
    ])
      await expect(policy.getByLabel(label, { exact: true })).toHaveCount(0);
    await policy
      .getByRole("checkbox", {
        name: "Require two-step verification for members",
        exact: true,
      })
      .check();
    await policy.getByRole("button", { name: "Advanced", exact: true }).click();
    await policy
      .getByLabel("Address or range", { exact: true })
      .fill("203.0.113.0/24");
    await policy
      .getByRole("button", { name: "Add address", exact: true })
      .click();
    await policy
      .getByRole("button", { name: "Save settings", exact: true })
      .click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0]).toEqual({
      revision: 1,
      mfa_require_member: true,
      ip_allow_list: ["203.0.113.0/24"],
    });
    await expect(
      policy
        .getByRole("group", { name: "Policy actions", exact: true })
        .getByRole("status"),
    ).toHaveText("Account policy saved");
    await policy
      .getByRole("button", { name: "Close account policy", exact: true })
      .click();
    await expect(policy).toBeHidden();
    await expect(page.getByRole("main")).not.toContainText(forbiddenText);
    expectNoHiddenReads(api);
    expect(statusReads).toEqual([]);
    await expectNoHorizontalScroll(page);
  });
}

test("cloud overview hides Who's here and the two-step counts and reads no hidden activity", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { api } = await setupCloudOwner(page);
  await page.goto("/access?view=overview");
  await expect(
    page.getByRole("region", { name: "Needs attention", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Who's here", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText(/two-step/i);
  await expect(page.getByRole("main")).not.toContainText(/last sign-in/i);
  expect(api.summaryQueries.length).toBeGreaterThan(0);
  for (const query of api.summaryQueries)
    expect(query.get("inactive_days")).toBe("30");
  expect(
    api.summaryQueries.some((query) => query.get("inactive_days") === "1"),
  ).toBe(false);
  expect(
    api.summaryQueries.some((query) => query.get("inactive_days") === "7"),
  ).toBe(false);
  expectNoHiddenReads(api);
  await expectNoHorizontalScroll(page);
});

test("cloud invitations use email only, show the neutral answer, and show the daily limit words", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { api } = await setupCloudOwner(page);
  const statusReads = await countStatusReads(page);
  const bodies: unknown[] = [];
  let limitNext = true;
  api.on("POST", "/api/auth/invitations", (route, call) => {
    bodies.push(call.body);
    if (limitNext) {
      limitNext = false;
      return route.fulfill({
        status: 429,
        headers: { "Retry-After": "3600" },
        json: {
          detail: {
            code: "invitation_email_limit",
            message:
              "This organization can send 10 invitation emails a day. Try again tomorrow, or ask the owner of this organization for a higher plan.",
          },
        },
      });
    }
    return route.fulfill({
      status: 201,
      json: {
        user: {
          ...api.users.get(ids.cy)!,
          id: fixtureId(199),
          email: "eve.stone@example.com",
          username: "eve_stone",
          display_name: null,
          job_title: null,
          status: "pending",
          invitation_sent_at: null,
        },
        delivery: "email",
      },
    });
  });
  await page.goto("/access?view=people");
  await page.getByRole("button", { name: "Invite person" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite a person" });
  await expect(dialog.getByText("How to send")).toHaveCount(0);
  await expect(
    dialog.getByRole("radio", { name: "Copy a link to send yourself" }),
  ).toHaveCount(0);
  await expect(dialog).not.toContainText(/email is not set up/i);
  expect(statusReads).toEqual([]);
  await dialog.getByLabel("Email").fill("eve.stone@example.com");
  await dialog.getByRole("button", { name: "Send invitation" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "This organization can send 10 invitation emails a day. Try again tomorrow, or ask the owner of this organization for a higher plan.",
  );
  await dialog.getByRole("button", { name: "Send invitation" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Invited" })).toBeVisible();
  await expect(
    page.getByText(
      "A new person gets an email. A person with an account sees the invitation after signing in.",
    ),
  ).toBeVisible();
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).not.toHaveProperty("delivery");
  expect(statusReads).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test("cloud shows no hidden control while the identity and security load", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { api } = await setupCloudOwner(page);
  const identityHold = heldResponse();
  api.on("GET", "/api/auth/me", async (route) => {
    identityHold.enter();
    await identityHold.released;
    await route.fulfill({
      json: authMeBody({
        id: ids.rosa,
        username: "rosa",
        role: "admin",
        operator: false,
        deployment_mode: "cloud",
        current_organization: {
          ...defaultOrganization,
          role: "admin",
          access: [],
          owner: true,
        },
      }),
    });
  });
  await page.goto("/access?view=people");
  await identityHold.entered;
  await expect(page.getByRole("main")).not.toContainText(
    /two-step|last active|temporary password/i,
  );
  expect(api.listReads).toHaveLength(0);
  identityHold.release();
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.getByRole("row", { name: /Ben Cruz/ })).toBeVisible();
  expect(
    (await table.getByRole("columnheader").allInnerTexts()).map((text) =>
      text.trim(),
    ),
  ).toEqual(["Person", "Role", "Status", "Groups", "Departments"]);

  const securityHold = heldResponse();
  let holdSecurity = false;
  api.on("GET", `/api/users/${ids.ben}/security`, async (route) => {
    if (holdSecurity) {
      securityHold.enter();
      await securityHold.released;
    }
    await route.fulfill({ json: personSecurity });
  });
  const sheet = await openPersonPanel(page, "Ben Cruz");
  holdSecurity = true;
  await sheet.getByRole("tab", { name: "Security", exact: true }).click();
  await expect(
    sheet.getByRole("heading", { name: "Sign-in security", exact: true }),
  ).toBeVisible();
  await securityHold.entered;
  await expect(sheet.getByText("Temporary password")).toHaveCount(0);
  await expect(
    sheet.getByRole("button", { name: "Set a temporary password" }),
  ).toHaveCount(0);
  await expect(sheet.getByText(/^Two-step verification:/)).toHaveCount(0);
  securityHold.release();
  await openSheetAdvanced(
    sheet.getByRole("tabpanel", { name: "Security", exact: true }),
  );
  await expect(
    sheet.getByRole("button", {
      name: "Reset two-step verification",
      exact: true,
    }),
  ).toBeEnabled();
});
