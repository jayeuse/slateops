import { installAttentionApi } from "./helpers/comms-attention";
import { smallTargets } from "./helpers/layout";
import { installOpenViewEventSource } from "./helpers/openview-event-source";
import {
  avatarPng,
  installProfileApi,
  profileSelf,
  profileUserA,
  profileUserB,
} from "./helpers/profile-api";
import {
  defaultOrganization,
  expect,
  heldResponse,
  test,
  type Page,
  answeredHeaders,
  expectAnsweredReference,
} from "./helpers/test";

// The read-only Profile view (docs/specs/profile-sidebar-relayout.md,
// PD16–PD20, N13). Which rows show is owned by isolated/shell/profile-api.spec.ts;
// the server rule (who sees which fields) by the backend profile tests.

test.use({ trace: "off", screenshot: "off", video: "off" });

const groups = [
  { id: "00000000-0000-4000-8000-000000000a01", name: "Field Ops" },
  { id: "00000000-0000-4000-8000-000000000a02", name: "Quality Review" },
];
const deptSales = {
  id: "00000000-0000-4000-8000-000000000d01",
  name: "Sales",
};
const deptField = {
  id: "00000000-0000-4000-8000-000000000d02",
  name: "Field Operations",
};
const rosa = {
  display_name: "Rosa Reyes",
  job_title: "Dispatch coordinator",
  avatar_url: null,
};
const directId = "00000000-0000-4000-8000-000000000c01";
const orgId = "00000000-0000-4000-8000-000000000901";

/** Serve one person's profile read; other people fall through to the shared mock. */
async function serveProfile(
  page: Page,
  personId: string,
  ...responses: {
    status?: number;
    headers?: Record<string, string>;
    json: unknown;
  }[]
) {
  const reads: string[] = [];
  await page.route(/\/api\/users\/[^/]+\/profile$/, (route) => {
    const target = new URL(route.request().url()).pathname.split("/")[3]!;
    if (target !== personId) return route.fallback();
    reads.push(target);
    const response = responses[Math.min(reads.length, responses.length) - 1]!;
    return route.fulfill({
      status: response.status ?? 200,
      headers: { "Cache-Control": "private, no-store", ...response.headers },
      json: response.json,
    });
  });
  return reads;
}

/** Serve one person's card read (used for Email on another person's profile). */
async function serveCard(
  page: Page,
  personId: string,
  response: { status?: number; json: unknown },
) {
  await page.route(/\/api\/users\/[^/]+\/card$/, (route) => {
    const target = new URL(route.request().url()).pathname.split("/")[3]!;
    if (target !== personId) return route.fallback();
    return route.fulfill({
      status: response.status ?? 200,
      headers: { "Cache-Control": "private, no-store" },
      json: response.json,
    });
  });
}

/** Serve readable departments so sidebar order and names populate the cache. */
async function serveDepartments(
  page: Page,
  items: { id: string; name: string }[],
) {
  const stamp = "2026-10-01T00:30:00Z";
  await page.route(/\/api\/departments\?/, (route) =>
    route.fulfill({
      json: {
        items: items.map((item) => ({
          id: item.id,
          department_name: item.name,
          created_at: stamp,
          updated_at: stamp,
          deleted_at: null,
          is_deleted: false,
          performed_by: null,
        })),
        pagination: {
          limit: 100,
          offset: 0,
          count: items.length,
          total: items.length,
          has_more: false,
          total_is_capped: false,
        },
      },
    }),
  );
}

const main = (page: Page) => page.locator("#main-content");
const breadcrumb = (page: Page) =>
  page.getByRole("navigation", { name: "Breadcrumb", exact: true });
const accountRow = (page: Page) =>
  page
    .getByRole("complementary", { name: "Primary sidebar", exact: true })
    .getByRole("link", { name: "Your profile, Maya Chen", exact: true });

test("your own profile shows header, details, departments with levels, groups, and Edit profile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installProfileApi(page);
  api.people.get(profileUserA)!.access = [
    { department_id: deptSales.id, module_id: null, level: "manage" },
    { department_id: deptField.id, module_id: null, level: "read" },
  ];
  await serveDepartments(page, [deptSales, deptField]);
  await serveProfile(page, profileUserA, {
    json: {
      display_name: "Maya Chen",
      job_title: "Equipment coordinator",
      avatar_url: null,
      phone: "+1 555 0101",
      bio: "Coordinates shared equipment.",
      role: "member",
      groups,
      departments: [deptSales, deptField],
      can_message: false,
    },
  });
  await page.goto("/profile");
  await expect(
    page.getByRole("heading", { level: 1, name: "Maya Chen", exact: true }),
  ).toBeVisible();
  await expect(main(page).locator('[data-slot="profile-band"]')).toHaveCount(0);
  await expect(main(page)).toContainText("Equipment coordinator");
  await expect(main(page)).toContainText("Coordinates shared equipment.");

  const details = page.getByRole("region", { name: "Details", exact: true });
  await expect(details.getByRole("term")).toHaveText([
    "Email",
    "Phone",
    "Role",
    "Organization",
    "Account created",
  ]);
  await expect(
    details.getByRole("link", { name: "person@example.test", exact: true }),
  ).toHaveAttribute("href", "mailto:person@example.test");
  await expect(
    details.getByRole("link", { name: "+1 555 0101", exact: true }),
  ).toHaveAttribute("href", "tel:+15550101");
  await expect(details.getByRole("definition").nth(2)).toHaveText("Member");
  await expect(details.getByRole("definition").nth(3)).toHaveText("Example");
  await expect(details.getByRole("definition").nth(4)).toContainText("2026");

  const orgPane = page.getByRole("region", {
    name: "Departments you can open",
    exact: true,
  });
  await expect(orgPane).toContainText("Sales");
  await expect(orgPane).toContainText("Manage");
  await expect(orgPane).toContainText("Field Operations");
  await expect(orgPane).toContainText("Read");
  await expect(
    orgPane.getByRole("heading", { level: 3, name: "Groups" }),
  ).toBeVisible();
  await expect(orgPane).toContainText("Field Ops");
  await expect(orgPane).toContainText("Quality Review");

  const editLink = main(page).getByRole("link", {
    name: "Edit profile",
    exact: true,
  });
  expect((await editLink.boundingBox())!.height).toBe(32);
  await expect(breadcrumb(page).locator('[aria-current="page"]')).toHaveText(
    "Your profile",
  );
  await expect(accountRow(page)).toHaveAttribute("aria-current", "page");

  await page.getByRole("button", { name: "Account", exact: true }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Your profile",
    "Account settings",
    "Preferences",
    "Sign out",
  ]);
  await page.keyboard.press("Escape");

  await editLink.click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(
    page.getByRole("heading", { name: "Account settings", exact: true }),
  ).toBeVisible();
  await expect(accountRow(page)).not.toHaveAttribute("aria-current", "page");
});

test("a photo whose first read is refused is read once more and shows (PD67)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProfileApi(page);
  await serveProfile(page, profileUserB, {
    json: {
      ...rosa,
      avatar_url: `/api/users/${profileUserB}/avatar`,
      phone: null,
      bio: null,
      role: "member",
      groups: [],
      departments: [],
      can_message: false,
    },
  });
  const statuses: number[] = [];
  await page.route(
    new RegExp(`/api/users/${profileUserB}/avatar\\?`),
    (route) => {
      // Several photos load at once; the server can refuse one while busy.
      const status = statuses.length === 0 ? 503 : 200;
      statuses.push(status);
      return status === 503
        ? route.fulfill({
            status,
            json: { detail: { code: "files_busy", message: "Busy" } },
          })
        : route.fulfill({
            contentType: "image/png",
            headers: { "Cache-Control": "private, no-store" },
            body: avatarPng,
          });
    },
  );
  await page.goto(`/profile?person=${profileUserB}`);
  await expect(main(page).locator('[data-slot="avatar-image"]')).toBeVisible();
  expect(statuses.slice(0, 2)).toEqual([503, 200]);
});

test("another member's profile shows email from card, shared departments without levels, and hides empty fields and panes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProfileApi(page);
  await serveProfile(page, profileUserB, {
    json: {
      ...rosa,
      phone: null,
      bio: "  ",
      role: "admin",
      groups: [],
      departments: [deptSales],
      can_message: false,
    },
  });
  await serveCard(page, profileUserB, {
    json: {
      ...rosa,
      email: "rosa@example.test",
      phone: null,
      bio: null,
    },
  });
  await page.goto(`/profile?person=${profileUserB}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Rosa Reyes", exact: true }),
  ).toBeVisible();
  const details = page.getByRole("region", { name: "Details", exact: true });
  await expect(details.getByRole("term")).toHaveText([
    "Email",
    "Role",
    "Organization",
  ]);
  await expect(
    details.getByRole("link", { name: "rosa@example.test", exact: true }),
  ).toHaveAttribute("href", "mailto:rosa@example.test");
  await expect(details.getByRole("definition").nth(1)).toHaveText(
    "Administrator",
  );
  await expect(details.getByRole("definition").nth(2)).toHaveText("Example");
  const orgPane = page.getByRole("region", {
    name: "Departments you share",
    exact: true,
  });
  await expect(orgPane).toContainText("Sales");
  await expect(orgPane).not.toContainText(/Manage|Write|Read/);
  await expect(orgPane.getByRole("heading", { name: "Groups" })).toHaveCount(0);
  await expect(
    main(page).getByRole("link", { name: "Edit profile" }),
  ).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "Message" })).toHaveCount(
    0,
  );
  const crumb = breadcrumb(page).locator('[aria-current="page"]');
  await expect(crumb).toHaveText("Rosa Reyes");
  await expect(breadcrumb(page).getByRole("link")).toHaveText(["Workspace"]);
  await expect(accountRow(page)).not.toHaveAttribute("aria-current", "page");
});

test("another person whose card read returns 404 shows no Email row and no error", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProfileApi(page);
  await serveProfile(page, profileUserB, {
    json: {
      ...rosa,
      phone: null,
      bio: null,
      role: "member",
      groups: [],
      departments: [],
      can_message: false,
    },
  });
  await serveCard(page, profileUserB, {
    status: 404,
    json: { detail: { code: "person_not_found", message: "Person not found" } },
  });
  await page.goto(`/profile?person=${profileUserB}`);
  const details = page.getByRole("region", { name: "Details", exact: true });
  await expect(details.getByRole("term")).toHaveText(["Role", "Organization"]);
  await expect(main(page).getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: /Departments|Groups/ }),
  ).toHaveCount(0);
});

test("Message starts or reuses a direct conversation, blocks a duplicate click, and shows a refusal inline", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProfileApi(page);
  await serveProfile(page, profileUserB, {
    json: {
      ...rosa,
      phone: null,
      bio: null,
      role: "member",
      groups: [],
      departments: [],
      can_message: true,
    },
  });
  const hold = heldResponse();
  const calls: { body: unknown; headers: Record<string, string> }[] = [];
  await page.route("**/api/comms/directs", async (route) => {
    calls.push({
      body: route.request().postDataJSON(),
      headers: route.request().headers(),
    });
    if (calls.length === 1) {
      hold.enter();
      await hold.released;
      return route.fulfill({
        status: 403,
        json: {
          detail: {
            code: "comms_post_denied",
            message: "Private server detail",
          },
        },
      });
    }
    return route.fulfill({
      status: 201,
      headers: {
        ETag: '"v1"',
        Location: `/api/comms/conversations/${directId}`,
      },
      json: {
        id: directId,
        org_id: orgId,
        created_at: "2026-10-01T00:30:00Z",
        updated_at: "2026-10-01T00:30:00Z",
        archived_at: null,
        level: "post",
        member_count: 2,
        member_role: "member",
        kind: "direct",
        participant_ids: [profileUserA, profileUserB],
        participants: [
          { user_id: profileUserA, display_name: "Maya Chen" },
          { user_id: profileUserB, display_name: "Rosa Reyes" },
        ],
      },
    });
  });

  await page.goto(`/profile?person=${profileUserB}`);
  const button = main(page).getByRole("button", {
    name: "Message",
    exact: true,
  });
  await expect(button).toBeVisible();
  expect((await button.boundingBox())!.height).toBe(32);

  await button.click();
  await hold.entered;
  const opening = main(page).getByRole("button", { name: "Opening…" });
  await expect(opening).toHaveAttribute("aria-busy", "true");
  await expect(opening).toHaveAttribute("aria-disabled", "true");
  await opening.press("Enter");
  hold.release();

  await expect(main(page).getByRole("alert")).toContainText(
    "You do not have permission to perform this action.",
  );
  await expect(main(page)).not.toContainText("Private server detail");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.body).toEqual({ recipient_id: profileUserB });

  await button.click();
  await expect(page).toHaveURL(
    new RegExp(`/comms\\?conversation=${directId}$`),
  );
  expect(calls).toHaveLength(2);
});

test("your own id in the person query is still your own profile", async ({
  page,
}) => {
  await installProfileApi(page);
  await page.goto(`/profile?person=${profileUserA}`);
  await expect(
    main(page).getByRole("link", { name: "Edit profile", exact: true }),
  ).toBeVisible();
  await expect(accountRow(page)).toHaveAttribute("aria-current", "page");
});

test("a guest sees only the photo, name and job title", async ({ page }) => {
  await installProfileApi(page, { role: "guest" });
  await serveProfile(page, profileUserB, { json: rosa });
  await page.goto(`/profile?person=${profileUserB}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Rosa Reyes", exact: true }),
  ).toBeVisible();
  await expect(main(page)).toContainText("Dispatch coordinator");
  await expect(main(page).locator('[data-slot="profile-band"]')).toHaveCount(0);
  for (const panel of [
    "Details",
    "Departments you share",
    "Departments you can open",
    "Groups",
  ])
    await expect(page.getByRole("region", { name: panel })).toHaveCount(0);
  await expect(main(page).getByRole("term")).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "Message" })).toHaveCount(
    0,
  );
});

test("a profile that is not available says so once, names no one and offers your own", async ({
  page,
}) => {
  await installProfileApi(page);
  const reads = await serveProfile(page, profileUserB, {
    status: 404,
    json: { detail: { code: "person_not_found", message: "Person not found" } },
  });
  await page.goto(`/profile?person=${profileUserB}`);
  await expect(main(page)).toContainText("This profile is not available.");
  await expect(
    main(page).getByRole("button", { name: "Try again" }),
  ).toHaveCount(0);
  await expect(breadcrumb(page).locator('[aria-current="page"]')).toHaveText(
    "Profile",
  );
  await expect(breadcrumb(page)).not.toContainText(profileUserB);
  expect(reads).toEqual([profileUserB]);
  await main(page)
    .getByRole("link", { name: "Go to your profile", exact: true })
    .click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Maya Chen", exact: true }),
  ).toBeVisible();
});

test("a failed profile read keeps Retry, which loads the profile", async ({
  page,
}) => {
  await installProfileApi(page);
  const reads = await serveProfile(
    page,
    profileUserB,
    {
      status: 500,
      headers: answeredHeaders,
      json: { detail: "Private server detail" },
    },
    {
      json: {
        ...rosa,
        phone: null,
        bio: null,
        role: "member",
        groups,
        departments: [],
        can_message: false,
      },
    },
  );
  await page.goto(`/profile?person=${profileUserB}`);
  await expect(main(page)).toContainText("This profile could not load.");
  await expectAnsweredReference(main(page));
  await expect(main(page)).not.toContainText("Private server detail");
  await main(page)
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Rosa Reyes", exact: true }),
  ).toBeVisible();
  expect(reads).toEqual([profileUserB, profileUserB]);
});

test("loading skeleton matches header and two panes with no empty band", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProfileApi(page);
  const hold = heldResponse();
  await page.route(/\/api\/users\/[^/]+\/profile$/, async (route) => {
    hold.enter();
    await hold.released;
    return route.fulfill({
      headers: { "Cache-Control": "private, no-store" },
      json: {
        display_name: "Maya Chen",
        job_title: "Equipment coordinator",
        avatar_url: null,
        phone: "+1 555 0101",
        bio: "Coordinates shared equipment.",
        role: "member",
        groups,
        departments: [deptSales],
        can_message: false,
      },
    });
  });
  await page.clock.install();
  await page.goto("/profile");
  await hold.entered;
  await page.clock.runFor(400);
  await expect(main(page).locator('[data-slot="profile-band"]')).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Details", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Departments you can open", exact: true }),
  ).toBeVisible();
  hold.release();
  await expect(
    page.getByRole("heading", { level: 1, name: "Maya Chen", exact: true }),
  ).toBeVisible();
});

test("from 1280px the profile is a still page; only the panes scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await installProfileApi(page);
  await serveProfile(page, profileUserB, {
    json: {
      ...rosa,
      phone: "+63 917 555 0118",
      bio: Array.from(
        { length: 4 },
        (_, line) => `Line ${line + 1} of a bio.`,
      ).join("\n"),
      role: "member",
      groups,
      departments: Array.from({ length: 20 }, (_, i) => ({
        id: `00000000-0000-4000-8000-00000000d${String(i).padStart(3, "0")}`,
        name: `Department ${i + 1}`,
      })),
      can_message: true,
    },
  });
  await page.goto(`/profile?person=${profileUserB}`);
  await expect(
    page.getByRole("region", { name: "Departments you share", exact: true }),
  ).toContainText("Department 20");
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollHeight,
      document.documentElement.scrollWidth,
    ]),
  ).toEqual([720, 1280]);
  // Details and Departments sit side by side below the header.
  const name = await page
    .getByRole("heading", { level: 1, name: "Rosa Reyes" })
    .boundingBox();
  const details = await page
    .getByRole("region", { name: "Details", exact: true })
    .boundingBox();
  const orgPane = await page
    .getByRole("region", { name: "Departments you share", exact: true })
    .boundingBox();
  expect(details!.y).toBeGreaterThan(name!.y + name!.height);
  expect(orgPane!.x).toBeGreaterThan(details!.x + details!.width);
});

test("on a phone the profile is one column that scrolls, with 44px targets", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installProfileApi(page);
  await serveProfile(page, profileUserA, {
    json: {
      display_name: "Maya Chen",
      job_title: "Equipment coordinator",
      avatar_url: null,
      phone: "+1 555 0101",
      bio: "Coordinates shared equipment.",
      role: "member",
      groups,
      departments: [deptSales],
      can_message: false,
    },
  });
  await page.goto("/profile");
  const edit = main(page).getByRole("link", {
    name: "Edit profile",
    exact: true,
  });
  await expect(edit).toBeVisible();
  expect((await edit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const button = await edit.boundingBox();
  const details = await page
    .getByRole("region", { name: "Details", exact: true })
    .boundingBox();
  const orgPane = await page
    .getByRole("region", { name: "Departments you can open", exact: true })
    .boundingBox();
  expect(details!.y).toBeGreaterThan(button!.y + button!.height);
  expect(orgPane!.y).toBeGreaterThan(details!.y + details!.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  expect(await smallTargets(main(page))).toEqual([]);
});

test("without an organization your own profile comes from the account, with no role, organization, or empty pane", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installProfileApi(page, { role: null });
  await page.goto("/profile");
  await expect(
    page.getByRole("heading", { level: 1, name: "Maya Chen", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Main navigation" }),
  ).toHaveCount(0);
  const details = page.getByRole("region", { name: "Details", exact: true });
  await expect(details.getByRole("term")).toHaveText([
    "Email",
    "Phone",
    "Account created",
  ]);
  await expect(
    page.getByRole("region", { name: /Departments|Groups/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Edit profile", exact: true }),
  ).toHaveAttribute("href", "/settings");
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollWidth,
      document.documentElement.scrollHeight,
    ]),
  ).toEqual([1440, 900]);
  // Without an organization there are no other members to show.
  await page.goto(`/profile?person=${profileUserB}`);
  await expect(page.locator("main")).toContainText(
    "This profile is not available.",
  );
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(0);
  expect(api.forbiddenReads).toEqual([]);
});

test("without an organization the created date follows your own timezone and date format", async ({
  page,
}) => {
  const api = await installProfileApi(page, { role: null });
  Object.assign(api.appearance, {
    timezone: "America/Los_Angeles",
    date_format: "dmy",
  });
  await page.goto("/profile");
  await expect(
    page
      .getByRole("region", { name: "Details", exact: true })
      .getByRole("definition")
      .last(),
  ).toHaveText("30/09/2026");
});

test("a name saved in Account settings shows on your profile at once", async ({
  page,
}) => {
  await installProfileApi(page);
  await page.goto("/profile");
  await expect(
    page.getByRole("heading", { level: 1, name: "Maya Chen", exact: true }),
  ).toBeVisible();
  await main(page)
    .getByRole("link", { name: "Edit profile", exact: true })
    .click();
  await page.getByLabel("Display name", { exact: true }).fill("Maya Reyes");
  await page.getByRole("button", { name: "Save profile", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: /profile saved/i }),
  ).toBeVisible();
  // A client-side return keeps the account's cache, inside its 30 s freshness.
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Your profile", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Maya Reyes", exact: true }),
  ).toBeVisible();
});

test("the account row and header show a name saved in Account settings without a reload", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProfileApi(page);
  await page.goto("/settings");
  await expect(accountRow(page)).toBeVisible();
  const header = page.getByRole("button", { name: "Account", exact: true });
  await expect(header).toContainText("MC");
  await page.getByLabel("Display name", { exact: true }).fill("Maya Reyes");
  await page.getByRole("button", { name: "Save profile", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: /profile saved/i }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("complementary", { name: "Primary sidebar", exact: true })
      .getByRole("link", { name: "Your profile, Maya Reyes", exact: true }),
  ).toBeVisible();
  await expect(header).toContainText("MR");
});

test("the tab names your profile, the person shown, or Profile", async ({
  page,
}) => {
  await installProfileApi(page);
  await serveProfile(page, profileUserB, {
    json: {
      ...rosa,
      phone: null,
      bio: null,
      role: "member",
      groups: [],
      departments: [],
      can_message: false,
    },
  });
  await page.goto("/profile");
  await expect(page).toHaveTitle("Your profile | Slate Operations");
  await page.goto(`/profile?person=${profileUserB}`);
  await expect(page).toHaveTitle("Rosa Reyes | Slate Operations");
  await page.goto("/profile?person=not-a-person");
  await expect(page).toHaveTitle("Profile | Slate Operations");
});

test("the tab keeps the OpenComms unread count before the person's name", async ({
  page,
}) => {
  await installOpenViewEventSource(page, { autoResync: true });
  await installAttentionApi(page, {
    orgId: defaultOrganization.org_id,
    unread: 3,
  });
  await serveProfile(page, profileUserB, { json: rosa });
  await page.goto(`/profile?person=${profileUserB}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Rosa Reyes", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle("(3) Rosa Reyes | Slate Operations");
});

test("an organization switch shows no profile from the previous organization", async ({
  page,
}) => {
  const first = {
    org_id: orgId,
    name: "Example A",
    slug: "example-a",
    role: "admin" as const,
  };
  const second = {
    ...first,
    org_id: "00000000-0000-4000-8000-000000000902",
    name: "Example B",
    slug: "example-b",
  };
  let sessionDefault = first.org_id;
  await installProfileApi(page, { role: "admin", session: false });
  const body = (orgIdValue: string) => ({
    ...profileSelf(profileUserA, "admin"),
    memberships: [first, second],
    current_organization: {
      ...(orgIdValue === first.org_id ? first : second),
      owner: true,
      access: [],
    },
  });
  const orgOf = (headers: Record<string, string>) =>
    headers["x-org"] ?? sessionDefault;
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: profileUserA,
        setup_required: false,
        default_organization_blocked: null,
        organization_id: orgOf(route.request().headers()),
      },
    }),
  );
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({ json: body(orgOf(route.request().headers())) }),
  );
  await page.route("**/api/auth/session/organization", (route) => {
    sessionDefault = (route.request().postDataJSON() as { org_id: string })
      .org_id;
    return route.fulfill({ json: body(sessionDefault) });
  });
  const reads: string[] = [];
  await page.route(/\/api\/users\/[^/]+\/profile$/, (route) => {
    const orgIdValue = orgOf(route.request().headers());
    reads.push(orgIdValue);
    return orgIdValue === first.org_id
      ? route.fulfill({
          json: {
            ...rosa,
            phone: null,
            bio: null,
            role: "member",
            groups,
            departments: [],
            can_message: false,
          },
        })
      : route.fulfill({
          status: 404,
          json: {
            detail: { code: "person_not_found", message: "Person not found" },
          },
        });
  });
  await page.goto(`/profile?person=${profileUserB}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Rosa Reyes", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /^Organization:/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: /Example B/ }).click();
  await expect.poll(() => sessionDefault).toBe(second.org_id);
  await expect(page).toHaveURL(/\/openview/);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`person=${profileUserB}$`));
  await expect(main(page)).toContainText("This profile is not available.");
  await expect(main(page)).not.toContainText("Rosa Reyes");
  expect(reads).toEqual([first.org_id, second.org_id]);
});

test("your own empty job title, phone and bio link to Account settings; another person never shows empty fields", async ({
  page,
}) => {
  await installProfileApi(page);
  await serveProfile(page, profileUserA, {
    json: {
      display_name: "Maya Chen",
      job_title: null,
      avatar_url: null,
      phone: " ",
      bio: null,
      role: "admin",
      groups: [],
      departments: [],
      can_message: false,
    },
  });
  await serveProfile(page, profileUserB, {
    json: {
      ...rosa,
      job_title: null,
      phone: null,
      bio: null,
      role: "member",
      groups: [],
      departments: [],
      can_message: false,
    },
  });
  await page.goto("/profile");
  for (const label of [
    "Add your job title",
    "Add your phone",
    "Add a short bio",
  ]) {
    await expect(
      main(page).getByRole("link", { name: label, exact: true }),
    ).toHaveAttribute("href", "/settings#identity");
  }
  await expect(
    page.getByRole("region", { name: /Departments|Groups/ }),
  ).toHaveCount(0);

  await page.goto(`/profile?person=${profileUserB}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Rosa Reyes", exact: true }),
  ).toBeVisible();
  await expect(main(page)).not.toContainText("Add your");
  await expect(main(page)).not.toContainText("Add a short bio");
  await expect(
    page.getByRole("region", { name: /Departments|Groups/ }),
  ).toHaveCount(0);
});

test("a guest's own profile never asks for fields the guest view cannot show", async ({
  page,
}) => {
  await installProfileApi(page, { role: "guest" });
  await serveProfile(page, profileUserA, {
    json: { display_name: "Maya Chen", job_title: null, avatar_url: null },
  });
  await page.goto("/profile");
  await expect(
    page.getByRole("heading", { level: 1, name: "Maya Chen", exact: true }),
  ).toBeVisible();
  await expect(main(page)).not.toContainText("Add your");
  await expect(main(page)).not.toContainText("Add a short bio");
  await expect(page.getByRole("region", { name: "Details" })).toHaveCount(0);
});

test("the profile does not scroll the document at 1440×900 and 1920×1080 either", async ({
  page,
}) => {
  await installProfileApi(page);
  await serveProfile(page, profileUserB, {
    json: {
      ...rosa,
      phone: "+63 917 555 0118",
      bio: Array.from(
        { length: 4 },
        (_, line) => `Line ${line + 1} of a bio.`,
      ).join("\n"),
      role: "member",
      groups,
      departments: Array.from({ length: 25 }, (_, i) => ({
        id: `00000000-0000-4000-8000-00000000d${String(i).padStart(3, "0")}`,
        name: `Department ${i + 1}`,
      })),
      can_message: false,
    },
  });
  for (const [width, height] of [
    [1440, 900],
    [1920, 1080],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(`/profile?person=${profileUserB}`);
    await expect(
      page.getByRole("region", { name: "Departments you share", exact: true }),
    ).toContainText("Department 25");
    expect(
      await page.evaluate(() => [
        document.documentElement.scrollWidth,
        document.documentElement.scrollHeight,
      ]),
      `${width}×${height}`,
    ).toEqual([width, height]);
  }
});

test("on a phone every target on your own, another member's and a guest's view of a profile is at least 44px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installProfileApi(page);
  await serveProfile(page, profileUserB, {
    json: {
      ...rosa,
      phone: "+63 917 555 0118",
      bio: "Dispatch.",
      role: "member",
      groups,
      departments: [deptSales],
      can_message: true,
    },
  });
  await serveProfile(page, profileUserA, {
    json: {
      display_name: "Maya Chen",
      job_title: null,
      avatar_url: null,
      phone: null,
      bio: null,
      role: "member",
      groups: [],
      departments: [],
      can_message: false,
    },
  });
  await page.goto("/profile");
  await expect(
    main(page).getByRole("link", { name: "Add your phone", exact: true }),
  ).toBeVisible();
  expect(await smallTargets(main(page))).toEqual([]);
  await page.goto(`/profile?person=${profileUserB}`);
  await expect(
    page.getByRole("region", { name: "Details", exact: true }),
  ).toBeVisible();
  expect(await smallTargets(main(page))).toEqual([]);
});

test("a guest's phone view of a profile has no target under 44px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installProfileApi(page, { role: "guest" });
  await serveProfile(page, profileUserB, { json: rosa });
  await page.goto(`/profile?person=${profileUserB}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Rosa Reyes" }),
  ).toBeVisible();
  expect(await smallTargets(main(page))).toEqual([]);
});

test("without an organization your own profile is still at 1280×720 and one column at 390", async ({
  page,
}) => {
  await installProfileApi(page, { role: null });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/profile");
  const name = page.getByRole("heading", { level: 1, name: "Maya Chen" });
  await expect(name).toBeVisible();
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollWidth,
      document.documentElement.scrollHeight,
    ]),
  ).toEqual([1280, 720]);
  await page.setViewportSize({ width: 390, height: 844 });
  const details = page.getByRole("region", { name: "Details", exact: true });
  await expect(details).toBeVisible();
  expect((await details.boundingBox())!.y).toBeGreaterThan(
    (await name.boundingBox())!.y,
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  expect(await smallTargets(page.locator("main"))).toEqual([]);
});
