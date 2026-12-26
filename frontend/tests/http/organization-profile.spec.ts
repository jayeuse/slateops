import {
  defaultOrganization,
  expect,
  heldResponse,
  test,
  type Page,
  type Route,
} from "./helpers/test";
import { eventStreamUrl, appearanceUrl, authMeBody } from "./helpers/test";

test.use({ trace: "off", screenshot: "off", video: "off" });

const userA = "11111111-1111-4111-8111-111111111111";
const userB = "22222222-2222-4222-8222-222222222222";
const initialWorkspace = {
  id: "33333333-3333-4333-8333-333333333333",
  display_name: "Profile organization",
  legal_name: "Harbor Services Ltd" as string | null,
  description: "Plain organization description" as string | null,
  contact_email: "contact@example.com" as string | null,
  contact_phone: "+63 555 0100" as string | null,
  postal_address: "Profile Street\nTest City" as string | null,
  logo_file_id: null,
  timezone: "Asia/Manila",
  locale: "en-PH",
  mark: "HS",
  currency: "PHP",
  week_start: "monday",
  business_hours: "09:00–18:00",
  theme: "slate",
  department_setup_defaults: {
    groups: true,
    dashboard: true,
    category: true,
    channel: true,
  },
  invitation_expiry_days: 7,
  guest_duration_days: 30,
  revision: 4,
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
  today: "2026-10-06",
  purge_enabled: false,
};
type Workspace = typeof initialWorkspace;
type Api = {
  userId: string;
  role: "admin" | "member" | "guest";
  workspace: Workspace;
  writes: Record<string, unknown>[];
  saveFailure: number;
  onGet: ((route: Route) => Promise<void>) | null;
  onPatch: ((route: Route) => Promise<void>) | null;
  onSession: ((route: Route) => Promise<void>) | null;
};

function guestBody(workspace: Workspace): Record<string, unknown> {
  const body: Record<string, unknown> = { ...workspace };
  delete body.contact_email;
  delete body.contact_phone;
  delete body.postal_address;
  return body;
}

async function installProfile(page: Page): Promise<Api> {
  const api: Api = {
    userId: userA,
    role: "admin",
    workspace: { ...initialWorkspace },
    writes: [],
    saveFailure: 0,
    onGet: null,
    onPatch: null,
    onSession: null,
  };
  await page.route("**/api/auth/session", (route) =>
    api.onSession
      ? api.onSession(route)
      : route.fulfill({
          json: {
            authenticated: true,
            user_id: api.userId,
            organization_id: defaultOrganization.org_id,
            default_organization_blocked: null,
            setup_required: false,
          },
        }),
  );
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: api.userId,
        role: api.role,
        access: [],
        default_organization_blocked: null,
      }),
    }),
  );
  await page.route(appearanceUrl, (route) =>
    route.fulfill({ json: { theme: api.workspace.theme } }),
  );
  await page.route(eventStreamUrl, (route) => route.fulfill({ status: 503 }));
  await page.route("**/api/workspace", async (route) => {
    if (route.request().method() === "GET")
      return api.onGet
        ? api.onGet(route)
        : route.fulfill({
            json:
              api.role === "guest" ? guestBody(api.workspace) : api.workspace,
          });
    const patch: Record<string, unknown> = route.request().postDataJSON();
    api.writes.push(patch);
    if (api.onPatch) return api.onPatch(route);
    if (api.saveFailure)
      return route.fulfill({
        status: api.saveFailure,
        json: { detail: "Controlled profile failure" },
      });
    if (patch.revision !== api.workspace.revision)
      return route.fulfill({
        status: 409,
        json: { detail: { code: "stale_revision" } },
      });
    const changed = { ...api.workspace };
    for (const key of [
      "legal_name",
      "description",
      "contact_email",
      "contact_phone",
      "postal_address",
    ] as const) {
      if (!(key in patch)) continue;
      const value = patch[key];
      if (value !== null && typeof value !== "string")
        throw new Error("Expected nullable profile text");
      changed[key] = value === null ? null : value.trim() || null;
    }
    if (changed.contact_email)
      changed.contact_email = changed.contact_email.toLowerCase();
    if (typeof patch.theme === "string") changed.theme = patch.theme;
    // BE-SD6 merges the sent items into the saved defaults.
    const defaults = patch.department_setup_defaults;
    if (typeof defaults === "object" && defaults !== null)
      changed.department_setup_defaults = {
        ...changed.department_setup_defaults,
        ...defaults,
      };
    api.workspace = { ...changed, revision: changed.revision + 1 };
    await route.fulfill({ json: api.workspace });
  });
  return api;
}

const field = (page: Page, name: string) =>
  page.getByLabel(name, { exact: true });
const save = (page: Page) =>
  page.getByRole("button", { name: "Save settings", exact: true });
// The footer chip confirms a save; no page notice repeats it (Phase 8).
const saved = (page: Page) =>
  page
    .getByRole("group", { name: "Organization actions", exact: true })
    .getByText("Saved", { exact: true });

test("Organization profile is first, always open, and Name is the topmost field", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProfile(page);
  await page.goto("/manage?view=organization");
  const settings = page.getByRole("region", {
    name: "Organization settings",
    exact: true,
  });
  await expect(settings.getByRole("heading", { level: 2 }).first()).toHaveText(
    "Organization profile",
  );
  await expect(
    settings.getByRole("heading", { name: "Identity", exact: true }),
  ).toHaveCount(0);
  await expect(settings.getByRole("button", { name: /^Profile/ })).toHaveCount(
    0,
  );
  for (const label of [
    "Organization name",
    "Organization mark",
    "Legal name",
    "Description",
    "Contact email",
    "Contact phone",
    "Postal address",
  ]) {
    await expect(field(page, label)).toBeVisible();
  }
  await expect(
    settings.getByText("People see the email and phone in Help.", {
      exact: true,
    }),
  ).toBeVisible();
  const nameBox = (await field(page, "Organization name").boundingBox())!;
  const legalBox = (await field(page, "Legal name").boundingBox())!;
  const markBox = (await field(page, "Organization mark").boundingBox())!;
  const contactBox = (await settings
    .getByRole("heading", { level: 3, name: "Contact", exact: true })
    .boundingBox())!;
  expect(nameBox.y).toBeLessThan(legalBox.y);
  expect(nameBox.y).toBeLessThan(markBox.y);
  expect(markBox.x).toBeLessThan(nameBox.x);
  expect(contactBox.x).toBeGreaterThan(nameBox.x);
  // A long name shows in full, and the logo button keeps its words on one line.
  await field(page, "Organization name").fill("Harbor Operations Group");
  expect(
    await field(page, "Organization name").evaluate(
      (input) => input.scrollWidth - input.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  const choose = settings.getByRole("button", { name: "Choose logo" });
  expect(
    await choose.evaluate(
      (button) => button.scrollHeight - button.clientHeight,
    ),
  ).toBeLessThanOrEqual(0);
});

test("Organization profile fields load, save and clear without changing omitted values", async ({
  page,
}) => {
  const api = await installProfile(page);
  await page.goto("/manage?view=organization");
  await expect(
    page.getByRole("group", { name: "Organization profile", exact: true }),
  ).toBeVisible();
  await expect(field(page, "Legal name")).toHaveValue("Harbor Services Ltd");
  await expect(field(page, "Description")).toHaveValue(
    "Plain organization description",
  );
  await expect(field(page, "Contact email")).toHaveValue("contact@example.com");
  await expect(field(page, "Contact phone")).toHaveValue("+63 555 0100");
  await expect(field(page, "Postal address")).toHaveValue(
    "Profile Street\nTest City",
  );
  await field(page, "Legal name").fill("  Updated legal name  ");
  await field(page, "Description").fill("Updated description\nSecond line");
  await field(page, "Contact email").fill(" NEW@EXAMPLE.COM ");
  await field(page, "Contact phone").fill(" +63 555 0200 ");
  await field(page, "Postal address").fill(" New street\nNew city ");
  await save(page).click();
  await expect(saved(page)).toBeVisible();
  expect(api.writes).toEqual([
    {
      revision: 4,
      legal_name: "Updated legal name",
      description: "Updated description\nSecond line",
      contact_email: "NEW@EXAMPLE.COM",
      contact_phone: "+63 555 0200",
      postal_address: "New street\nNew city",
    },
  ]);
  await expect(field(page, "Contact email")).toHaveValue("new@example.com");
  await page.reload();
  await expect(field(page, "Postal address")).toHaveValue(
    "New street\nNew city",
  );
  await field(page, "Contact phone").fill("   ");
  await save(page).click();
  await expect(field(page, "Contact phone")).toHaveValue("");
  expect(api.writes[1]).toEqual({ revision: 5, contact_phone: null });
  await expect(field(page, "Description")).toHaveValue(
    "Updated description\nSecond line",
  );
  await expect(
    page
      .getByRole("radiogroup", { name: "Organization look" })
      .getByRole("radio", { name: /^Slate/ }),
  ).toBeChecked();
  await field(page, "Contact phone").fill("  ");
  await expect(save(page)).toBeDisabled();
});

test("Organization profile saves only changed description and phone in one request", async ({
  page,
}) => {
  const api = await installProfile(page);
  await page.goto("/manage?view=organization");
  await field(page, "Description").fill("Short updated description");
  await field(page, "Contact phone").fill("+63 555 0999");
  await save(page).click();
  await expect(saved(page)).toBeVisible();
  expect(api.writes).toEqual([
    {
      revision: 4,
      description: "Short updated description",
      contact_phone: "+63 555 0999",
    },
  ]);
});

test("Organization profile Discard keeps saved values and sends no command", async ({
  page,
}) => {
  const api = await installProfile(page);
  await page.goto("/manage?view=organization");
  await field(page, "Description").fill("Unsaved profile description");
  await field(page, "Contact email").fill("unsaved@example.com");
  await page
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await expect(field(page, "Description")).toHaveValue(
    "Plain organization description",
  );
  await expect(field(page, "Contact email")).toHaveValue("contact@example.com");
  expect(api.writes).toEqual([]);
  expect(
    await page.evaluate(() =>
      [...Object.values(localStorage), ...Object.values(sessionStorage)].join(
        " ",
      ),
    ),
  ).not.toContain("unsaved@example.com");
});

test("Organization invalid email keeps the draft with a safe linked field error", async ({
  page,
}) => {
  const api = await installProfile(page);
  api.onPatch = (route) =>
    route.fulfill({
      status: 422,
      json: {
        detail: [
          {
            loc: ["body", "contact_email"],
            type: "value_error",
            msg: "Private validator diagnostic",
          },
        ],
      },
    });
  await page.goto("/manage?view=organization");
  const email = field(page, "Contact email");
  await email.fill("invalid address");
  await save(page).click();
  await expect(email).toHaveValue("invalid address");
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(
    page.getByText("Enter a valid email address.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Private validator diagnostic")).toHaveCount(0);
  expect(api.workspace.contact_email).toBe("contact@example.com");
  api.onPatch = null;
  await email.fill("corrected@example.com");
  await save(page).click();
  await expect(saved(page)).toBeVisible();
  await expect(email).toHaveAttribute("aria-invalid", "false");
});

test("Organization full null profile remains an editable full response", async ({
  page,
}) => {
  const api = await installProfile(page);
  Object.assign(api.workspace, {
    legal_name: null,
    description: null,
    contact_email: null,
    contact_phone: null,
    postal_address: null,
  });
  await page.goto("/manage?view=organization");
  await expect(field(page, "Contact email")).toHaveValue("");
  await expect(field(page, "Contact email")).toBeEnabled();
  await field(page, "Legal name").fill("New nullable profile");
  await save(page).click();
  await expect(saved(page)).toBeVisible();
  expect(api.writes).toEqual([
    { revision: 4, legal_name: "New nullable profile" },
  ]);
});

test("the Organization preview puts no block inside a paragraph or a heading while it loads", async ({
  page,
}) => {
  const api = await installProfile(page);
  const hold = heldResponse();
  api.onGet = async (route) => {
    hold.enter();
    await hold.released;
    await route.fulfill({ json: api.workspace });
  };
  await page.goto("/manage?view=organization");
  await hold.entered;
  const preview = page.getByRole("region", { name: "Preview", exact: true });
  await expect(preview).toBeVisible();
  await expect(preview.locator("p div, h3 div")).toHaveCount(0);
  // The profile keeps its places while it loads, so Region does not move.
  const region = page.getByRole("group", { name: "Region", exact: true });
  await expect(page.getByText("Postal address", { exact: true })).toBeVisible();
  const loadingTop = (await region.boundingBox())!.y;
  hold.release();
  await expect(
    preview.getByRole("heading", { name: "Profile organization" }),
  ).toBeVisible();
  await expect(field(page, "Postal address")).toBeEnabled();
  expect((await region.boundingBox())!.y).toBeCloseTo(loadingTop, 0);
});

test("a failed settings read shows no moving placeholder in the Organization profile", async ({
  page,
}) => {
  const api = await installProfile(page);
  api.onGet = (route) =>
    route.fulfill({ status: 503, json: { detail: "Unavailable" } });
  await page.goto("/manage?view=organization");
  await expect(
    page.getByText(/^The organization settings could not be loaded\./),
  ).toBeVisible();
  const card = page.getByRole("group", {
    name: "Organization profile",
    exact: true,
  });
  await expect(
    card.getByText("Logo unavailable", { exact: true }),
  ).toBeVisible();
  await expect(card.locator('[data-slot="skeleton"]')).toHaveCount(0);
});

// The partial and wrong-typed contact replies are rows of
// isolated/shell/organization-api.spec.ts.
test("Organization malformed contact guest shape for admin is unavailable rather than a writable guest", async ({
  page,
}) => {
  const api = await installProfile(page);
  api.onGet = (route) => route.fulfill({ json: guestBody(api.workspace) });
  await page.goto("/manage?view=organization");
  await expect(
    page.getByText(/^The organization settings could not be loaded\./),
  ).toBeVisible();
  await expect(field(page, "Contact email")).toHaveCount(0);
  // A guest-shaped body makes the form read-only, which hides Save, and the
  // header says so as it does for every reader.
  await expect(save(page)).toHaveCount(0);
  await expect(
    page
      .getByRole("main")
      .getByText("Only an administrator can change these settings.", {
        exact: true,
      }),
  ).toBeVisible();
  api.onGet = (route) =>
    route.fulfill({
      json: { ...api.workspace, unrelated_metadata: { accepted: true } },
    });
  await page
    .getByRole("button", {
      name: "Try again",
      description: /organization settings/i,
      exact: true,
    })
    .click();
  await expect(field(page, "Contact email")).toHaveValue("contact@example.com");
});

test("Organization malformed full PATCH keeps its draft until explicit readback", async ({
  page,
}) => {
  const api = await installProfile(page);
  api.onPatch = (route) => route.fulfill({ json: guestBody(api.workspace) });
  await page.goto("/manage?view=organization");
  await field(page, "Description").fill("Uncertain description");
  await save(page).click();
  await expect(
    page.getByText("The settings could not be saved. Try again.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(field(page, "Description")).toHaveValue("Uncertain description");
  await expect(saved(page)).toHaveCount(0);
  expect(api.workspace.description).toBe("Plain organization description");
  api.onPatch = null;
  await save(page).click();
  await expect(saved(page)).toBeVisible();
  expect(api.writes).toHaveLength(2);
  await page.reload();
  await expect(field(page, "Description")).toHaveValue("Uncertain description");
});

test("Organization stale and failed profile saves preserve the draft and current revision", async ({
  page,
}) => {
  const api = await installProfile(page);
  await page.goto("/manage?view=organization");
  await field(page, "Legal name").fill("Retained legal draft");
  api.workspace = {
    ...api.workspace,
    revision: 5,
    description: "New server description",
  };
  await save(page).click();
  await expect(field(page, "Legal name")).toHaveValue("Retained legal draft");
  await expect(field(page, "Description")).toHaveValue(
    "New server description",
  );
  api.saveFailure = 503;
  await page.getByRole("button", { name: "Save again", exact: true }).click();
  await expect(field(page, "Legal name")).toHaveValue("Retained legal draft");
  await expect(saved(page)).toHaveCount(0);
  api.saveFailure = 0;
  await page.getByRole("button", { name: "Save again", exact: true }).click();
  await expect(saved(page)).toBeVisible();
  expect(api.writes.map((patch) => patch.revision)).toEqual([4, 5, 5]);
});

test("Organization pending profile save blocks duplicate commands and navigation", async ({
  page,
}) => {
  const api = await installProfile(page);
  const pending = heldResponse();
  api.onPatch = async (route) => {
    await pending.released;
    api.workspace = {
      ...api.workspace,
      legal_name: "Pending legal name",
      revision: 5,
    };
    await route.fulfill({ json: api.workspace });
  };
  try {
    await page.goto("/manage?view=organization");
    await field(page, "Legal name").fill("Pending legal name");
    await save(page).click();
    // While it saves, Save reads "Saving…" and cannot be pressed again.
    await expect(
      page.getByRole("button", { name: "Saving…", exact: true }),
    ).toBeDisabled();
    await expect(field(page, "Contact email")).toBeDisabled();
    await page.getByRole("link", { name: "Organization", exact: true }).click();
    await expect(page).toHaveURL(/\/manage\?view=organization$/);
    expect(api.writes).toHaveLength(1);
    pending.release();
    await expect(saved(page)).toBeVisible();
  } finally {
    pending.release();
  }
});

for (const delayed of ["GET", "PATCH"] as const) {
  test(`Organization late ${delayed} cannot expose the previous account's contacts to a guest`, async ({
    page,
  }) => {
    const api = await installProfile(page);
    const pending = heldResponse();
    const started = heldResponse();
    const old = { ...api.workspace };
    if (delayed === "GET") {
      let first = true;
      api.onGet = async (route) => {
        if (first) {
          first = false;
          started.release();
          await pending.released;
          await route.fulfill({ json: old }).catch(() => {});
        } else await route.fulfill({ json: guestBody(api.workspace) });
      };
    } else
      api.onPatch = async (route) => {
        started.release();
        await pending.released;
        await route
          .fulfill({
            json: { ...old, description: "Late accepted change", revision: 5 },
          })
          .catch(() => {});
      };
    try {
      await page.goto("/manage?view=organization");
      if (delayed === "PATCH") {
        await field(page, "Description").fill("Late accepted change");
        await save(page).click();
      }
      await started.released;
      api.userId = userB;
      api.role = "guest";
      api.workspace = { ...api.workspace, legal_name: "Guest legal name" };
      await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
      // A guest reads the profile as one header card with no contact rows or heading.
      const settings = page.getByRole("region", {
        name: "Organization settings",
        exact: true,
      });
      await expect(
        settings.getByText("Guest legal name", { exact: true }),
      ).toBeVisible();
      pending.release();
      await expect(
        settings.getByRole("heading", { name: "Contact", exact: true }),
      ).toHaveCount(0);
      await expect(
        settings.getByText("People see the email and phone in Help.", {
          exact: true,
        }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("region", { name: "Help preview", exact: true }),
      ).toHaveCount(0);
      await expect(settings.getByText("Email", { exact: true })).toHaveCount(0);
      await expect(settings.getByText("Phone", { exact: true })).toHaveCount(0);
      await expect(settings.getByText("Address", { exact: true })).toHaveCount(
        0,
      );
      await expect(settings.getByText("contact@example.com")).toHaveCount(0);
      await expect(saved(page)).toHaveCount(0);
      const values = await page
        .locator("input,textarea")
        .evaluateAll((elements) =>
          elements.map((element) => (element as HTMLInputElement).value),
        );
      expect(values).not.toContain("contact@example.com");
    } finally {
      pending.release();
    }
  });
}

test("Organization preview shows profile and Help contacts, lighting up the focused field", async ({
  page,
}) => {
  const api = await installProfile(page);
  await page.goto("/manage?view=organization");
  const preview = page.getByRole("region", { name: "Preview", exact: true });
  await expect(
    preview.getByText("Harbor Services Ltd", { exact: true }),
  ).toBeVisible();
  await expect(
    preview.getByText("Plain organization description", { exact: true }),
  ).toBeVisible();
  await expect(
    preview.getByText("Profile Street\nTest City", { exact: true }),
  ).toBeVisible();
  const help = preview.getByRole("region", {
    name: "Help preview",
    exact: true,
  });
  await expect(
    help.getByRole("heading", {
      name: "Contact your administrator",
      exact: true,
    }),
  ).toBeVisible();
  const emailRow = help.locator("[data-preview-field='contactEmail']");
  await expect(emailRow).toContainText("contact@example.com");
  const baseBg = await emailRow.evaluate(
    (node) => getComputedStyle(node).backgroundColor,
  );
  await field(page, "Contact email").focus();
  await expect(emailRow).toHaveAttribute("data-highlighted", "true");
  await expect
    .poll(() =>
      emailRow.evaluate((node) => getComputedStyle(node).backgroundColor),
    )
    .not.toBe(baseBg);
  await field(page, "Contact email").blur();
  await expect(emailRow).not.toHaveAttribute("data-highlighted", "true");
  await expect
    .poll(() =>
      emailRow.evaluate((node) => getComputedStyle(node).backgroundColor),
    )
    .toBe(baseBg);

  // Enter saves and turns the fields off with no blur: the light goes too.
  await field(page, "Contact email").fill("office@example.com");
  await expect(emailRow).toHaveAttribute("data-highlighted", "true");
  await page.keyboard.press("Enter");
  await expect(saved(page)).toBeVisible();
  await expect(emailRow).toContainText("office@example.com");
  await expect(emailRow).not.toHaveAttribute("data-highlighted", "true");

  // When both contacts are empty, Help preview states it directly.
  api.workspace.contact_email = null;
  api.workspace.contact_phone = null;
  await page.reload();
  await expect(
    preview.getByText("Administrator contacts have not been configured.", {
      exact: true,
    }),
  ).toBeVisible();
});

test("Organization profile stacks Contact below names at 728 px and labels above fields at 390 px", async ({
  page,
}) => {
  await installProfile(page);
  await page.setViewportSize({ width: 728, height: 900 });
  await page.goto("/manage?view=organization");
  const settings = page.getByRole("region", {
    name: "Organization settings",
    exact: true,
  });
  await expect(field(page, "Description")).toBeEnabled();
  const descriptionBox = (await field(page, "Description").boundingBox())!;
  const contactHeadingBox = (await settings
    .getByRole("heading", { level: 3, name: "Contact", exact: true })
    .boundingBox())!;
  expect(contactHeadingBox.y).toBeGreaterThanOrEqual(
    descriptionBox.y + descriptionBox.height,
  );
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(728);

  await page.setViewportSize({ width: 390, height: 844 });
  for (const [labelText, ariaName] of [
    ["Mark", "Organization mark"],
    ["Name", "Organization name"],
    ["Legal name", "Legal name"],
    ["Description", "Description"],
    ["Contact email", "Contact email"],
    ["Contact phone", "Contact phone"],
    ["Postal address", "Postal address"],
  ] as const) {
    const labelBox = (await settings
      .locator("label")
      .getByText(labelText, { exact: true })
      .first()
      .boundingBox())!;
    const controlBox = (await field(page, ariaName).boundingBox())!;
    expect(labelBox.y + labelBox.height, labelText).toBeLessThanOrEqual(
      controlBox.y,
    );
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test("Organization profile long text reflows on phone and labelled controls remain reachable", async ({
  page,
}) => {
  const api = await installProfile(page);
  api.workspace.postal_address = "Long profile address ".repeat(70);
  await page.addInitScript(() =>
    localStorage.setItem("slateops-text-size", "125"),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/manage?view=organization");
  const address = field(page, "Postal address");
  await expect(address).toBeEnabled();
  await address.scrollIntoViewIfNeeded();
  await expect(address).toBeInViewport();
  await address.focus();
  await expect(address).toBeFocused();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

/** Manage › Organization "New departments" (plan 11.2). */
const newDepartments = (page: Page) =>
  page
    .getByRole("region", { name: "Organization settings", exact: true })
    .getByRole("group", { name: "New departments", exact: true });
const setupBox = (page: Page, name: string) =>
  newDepartments(page)
    .getByRole("group", { name: "Created at publish", exact: true })
    .getByRole("checkbox", { name });
const chip = (page: Page, text: string) =>
  page
    .getByRole("group", { name: "Organization actions", exact: true })
    .getByText(text, { exact: true });

// SD-C20 (plan 11.2 M1, M2, "Save"): the boxes join the one PATCH with the
// other changed settings; each changed box is one unsaved change.
test("New departments boxes save with the other changed settings in one request", async ({
  page,
}) => {
  const api = await installProfile(page);
  await page.goto("/manage?view=organization");
  const group = newDepartments(page);
  // M1: every box on, the Board as text, no SD14 line.
  await expect(
    group.getByText(
      "Each department added in the Sandbox from now on starts with these.",
    ),
  ).toBeVisible();
  for (const name of ["Groups", "Dashboard", "Category", "Channel"])
    await expect(setupBox(page, name)).toBeChecked();
  await expect(group.getByText("Board · always created")).toBeVisible();
  await expect(group.getByText("The channel goes in no category.")).toHaveCount(
    0,
  );

  // M2: Category off shows the SD14 line and counts one change.
  await setupBox(page, "Category").click();
  await expect(setupBox(page, "Category")).toHaveAccessibleDescription(
    "The channel goes in no category.",
  );
  await expect(chip(page, "1 unsaved change")).toBeVisible();
  await setupBox(page, "Channel").click();
  await field(page, "Legal name").fill("Harbor Services Group");
  await expect(chip(page, "3 unsaved changes")).toBeVisible();

  await save(page).click();
  await expect(saved(page)).toBeVisible();
  expect(api.writes).toEqual([
    {
      revision: 4,
      legal_name: "Harbor Services Group",
      department_setup_defaults: { category: false, channel: false },
    },
  ]);
  await page.reload();
  await expect(setupBox(page, "Category")).not.toBeChecked();
  await expect(setupBox(page, "Channel")).not.toBeChecked();
  await expect(setupBox(page, "Dashboard")).toBeChecked();

  // Discard puts a changed box back and sends nothing.
  await setupBox(page, "Dashboard").click();
  await expect(chip(page, "1 unsaved change")).toBeVisible();
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(setupBox(page, "Dashboard")).toBeChecked();
  expect(api.writes).toHaveLength(1);
});

// Plan 11.2 M4 and the screen's conflict rule: a stale or failed save keeps
// the changed boxes, and the next save sends them on the current revision.
test("a stale or failed save keeps the New departments boxes for the next save", async ({
  page,
}) => {
  const api = await installProfile(page);
  await page.goto("/manage?view=organization");
  await setupBox(page, "Channel").click();
  api.workspace = {
    ...api.workspace,
    revision: 5,
    description: "Changed elsewhere",
  };
  await save(page).click();
  await expect(
    page.getByText("Organization settings changed. The latest values are"),
  ).toBeVisible();
  await expect(setupBox(page, "Channel")).not.toBeChecked();
  api.saveFailure = 503;
  await page.getByRole("button", { name: "Save again", exact: true }).click();
  await expect(saved(page)).toHaveCount(0);
  await expect(setupBox(page, "Channel")).not.toBeChecked();
  api.saveFailure = 0;
  await page.getByRole("button", { name: "Save again", exact: true }).click();
  await expect(saved(page)).toBeVisible();
  expect(
    api.writes.map((patch) => [
      patch.revision,
      patch.department_setup_defaults,
    ]),
  ).toEqual([
    [4, { channel: false }],
    [5, { channel: false }],
    [5, { channel: false }],
  ]);
});

// Plan 11.2 "Reader": only administrators open the Sandbox (MD3), so the
// read-only view leaves the group out.
test("a member reads one header card with no empty lines and no New departments group", async ({
  page,
}) => {
  const api = await installProfile(page);
  api.role = "member";
  api.workspace.contact_phone = null;
  api.workspace.postal_address = null;
  await page.goto("/manage?view=organization");
  await expect(
    page.getByText("Only an administrator can change these settings."),
  ).toBeVisible();
  const settings = page.getByRole("region", {
    name: "Organization settings",
    exact: true,
  });
  const card = settings.getByRole("group", {
    name: "Organization profile",
    exact: true,
  });
  await expect(
    card.getByRole("heading", { level: 2, name: "Profile organization" }),
  ).toBeVisible();
  await expect(
    card.getByText("Harbor Services Ltd", { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByText("Plain organization description", { exact: true }),
  ).toBeVisible();
  await expect(card.locator('dt:text-is("Email") + dd')).toHaveText(
    "contact@example.com",
  );
  await expect(card.getByText("Phone", { exact: true })).toHaveCount(0);
  await expect(card.getByText("Address", { exact: true })).toHaveCount(0);
  await expect(card.getByText("Not set", { exact: true })).toHaveCount(0);
  const preview = page.getByRole("region", { name: "Preview", exact: true });
  await expect(
    preview.getByText("Harbor Services Ltd", { exact: true }),
  ).toHaveCount(0);
  await expect(
    preview.getByRole("region", { name: "Help preview", exact: true }),
  ).toHaveCount(0);
  await expect(newDepartments(page)).toHaveCount(0);
  await expect(page.getByText("Created at publish")).toHaveCount(0);
});

test("a guest sees no contact detail, heading, or hint on Organization", async ({
  page,
}) => {
  const api = await installProfile(page);
  api.role = "guest";
  await page.goto("/manage?view=organization");
  const settings = page.getByRole("region", {
    name: "Organization settings",
    exact: true,
  });
  await expect(
    settings.getByRole("heading", { level: 2, name: "Profile organization" }),
  ).toBeVisible();
  const legalName = settings.getByText("Harbor Services Ltd", { exact: true });
  await expect(legalName).toBeVisible();
  // No empty column stands where contacts would be.
  const card = settings.getByRole("group", {
    name: "Organization profile",
    exact: true,
  });
  const cardBox = (await card.boundingBox())!;
  const nameBox = (await legalName.boundingBox())!;
  expect(
    cardBox.x + cardBox.width - (nameBox.x + nameBox.width),
  ).toBeLessThanOrEqual(1);
  await expect(
    settings.getByRole("heading", { name: "Contact", exact: true }),
  ).toHaveCount(0);
  await expect(
    settings.getByText("People see the email and phone in Help.", {
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(settings.getByText("Email", { exact: true })).toHaveCount(0);
  await expect(settings.getByText("Phone", { exact: true })).toHaveCount(0);
  await expect(settings.getByText("Address", { exact: true })).toHaveCount(0);
  await expect(settings.getByText("Not set", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Help preview", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Contact your administrator", { exact: true }),
  ).toHaveCount(0);
});
