import { wireWorkspace } from "../helpers/wire";
import {
  answeredHeaders,
  authMeBody,
  eventStreamUrl,
  expect,
  expectAnsweredReference,
  heldResponse,
  test,
  type Page,
  type Route,
} from "./helpers/test";

// docs/specs/cloud-accounts.md (A7, O1, O2, O8, slice S2, AC-5, AC-16):
// cloud accounts without an own organization can create one from the gate or
// organization menu, paused organizations show the paused gate and cannot be
// entered, and on-premise accounts see none of it.

const userId = "00000000-0000-4000-8000-0000000000c1";
const harbor = {
  org_id: "00000000-0000-4000-8000-0000000000d1",
  name: "Harbor Ops",
  slug: "harbor-ops",
  role: "admin" as const,
};
const riverside = {
  org_id: "00000000-0000-4000-8000-0000000000d2",
  name: "Riverside School",
  slug: "riverside",
  role: "member" as const,
};
const createdOrg = {
  org_id: "00000000-0000-4000-8000-0000000000d3",
  name: "North Dock",
  slug: "north-dock",
  role: "admin" as const,
};

type Membership = {
  org_id: string;
  name: string;
  slug: string;
  role: "admin" | "member" | "guest";
  paused?: boolean;
};

function meReply({
  deploymentMode = "cloud",
  operator = false,
  canCreate = false,
  blocked = null,
  memberships = [],
  current = null,
}: {
  deploymentMode?: "cloud" | "on_premise";
  operator?: boolean;
  canCreate?: boolean;
  blocked?:
    | "mfa_required"
    | "ip_not_allowed"
    | "organization_required"
    | "organization_sign_in_required"
    | "organization_paused"
    | null;
  memberships?: readonly Membership[];
  current?: (Membership & { access: unknown[]; owner?: boolean }) | null;
}) {
  return {
    id: userId,
    username: "signed_in_person",
    display_name: "Maya Chen",
    avatar_file_id: null,
    role: current ? current.role : null,
    access: current ? current.access : [],
    default_organization_blocked: blocked,
    deployment_mode: deploymentMode,
    operator,
    can_create_organization: canCreate,
    password_change_required: false,
    memberships: memberships.map((item) => ({ paused: false, ...item })),
    pending_invitations: [],
    current_organization: current
      ? { paused: false, owner: current.role === "admin", ...current }
      : null,
  };
}

async function mockWorkspaceFor(
  page: Page,
  org: { org_id: string; name: string },
) {
  await page.route("**/api/workspace", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: wireWorkspace({
            id: org.org_id,
            display_name: org.name,
            locale: "en-PH",
            timezone: "Asia/Manila",
            currency: "PHP",
            today: "2026-10-06",
            purge_enabled: false,
          }),
        })
      : route.fallback(),
  );
}

/** The open workspace: its sidebar, or on a phone the button that opens it. */
function workspaceNavigation(page: Page, width: number) {
  return width < 1024
    ? page.getByRole("button", { name: "Open navigation", exact: true })
    : page.getByRole("navigation", { name: "Main navigation" });
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`new cloud account creates an organization and opens workspace home at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const state = {
      created: false,
      posts: [] as Array<{ name: string; timezone: string }>,
      attempt: 0,
    };
    const firstSubmit = heldResponse();
    await mockWorkspaceFor(page, createdOrg);
    await page.route("**/api/auth/session", (route) =>
      route.fulfill({
        json: {
          authenticated: true,
          user_id: userId,
          organization_id: state.created ? createdOrg.org_id : null,
          default_organization_blocked: null,
          setup_required: false,
        },
      }),
    );
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        json: state.created
          ? meReply({
              canCreate: false,
              memberships: [createdOrg],
              current: { ...createdOrg, access: [], owner: true },
            })
          : meReply({ canCreate: true }),
      }),
    );
    await page.route("**/api/auth/organizations", async (route) => {
      const body = route.request().postDataJSON() as {
        name: string;
        timezone: string;
      };
      state.posts.push(body);
      state.attempt += 1;
      if (state.attempt === 1) {
        firstSubmit.enter();
        await firstSubmit.released;
        await route.fulfill({
          status: 503,
          headers: answeredHeaders,
          json: { detail: { message: "Unavailable" } },
        });
        return;
      }
      state.created = true;
      await route.fulfill({
        status: 201,
        json: meReply({
          canCreate: false,
          memberships: [createdOrg],
          current: { ...createdOrg, access: [], owner: true },
        }),
      });
    });

    await page.goto("/platform?section=notifications");
    await expect(
      page.getByRole("heading", { name: "No organization yet" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Create your own organization, or join one from an invitation.",
        { exact: true },
      ),
    ).toBeVisible();

    await page.getByRole("button", { name: "Create an organization" }).click();
    const dialog = page.getByRole("dialog", { name: "Create an organization" });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText(
        "You become its owner and administrator. It uses your own plan.",
        { exact: true },
      ),
    ).toBeVisible();

    await dialog.getByLabel("Name").fill("North Dock");
    const submit = dialog.getByRole("button", { name: "Create organization" });
    await submit.dblclick();
    await firstSubmit.entered;
    await expect(
      dialog.getByRole("button", { name: "Creating…" }),
    ).toHaveAttribute("aria-busy", "true");
    expect(state.posts).toHaveLength(1);
    firstSubmit.release();

    const alert = dialog.getByRole("alert");
    await expect(alert).toContainText(
      "Organizations cannot be created right now. Try again.",
    );
    await expectAnsweredReference(alert);
    await expect(dialog.getByLabel("Name")).toHaveValue("North Dock");

    await submit.click();
    await expect(page).toHaveURL(/\/openview$/);
    await expect(workspaceNavigation(page, viewport.width)).toBeVisible();
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem("slateops-organization"),
      ),
    ).toBe(createdOrg.org_id);
    expect(state.posts).toHaveLength(2);
    expect(state.posts[1]?.name).toBe("North Dock");
    expect(state.posts[1]?.timezone.length).toBeGreaterThan(0);
  });

  test(`paused only organization shows the paused gate and Check again opens it after resume at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const state = { paused: true };
    await mockWorkspaceFor(page, harbor);
    await page.route("**/api/auth/session", (route) =>
      route.fulfill({
        json: {
          authenticated: true,
          user_id: userId,
          organization_id: harbor.org_id,
          default_organization_blocked: state.paused
            ? "organization_paused"
            : null,
          setup_required: false,
        },
      }),
    );
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        json: meReply({
          blocked: state.paused ? "organization_paused" : null,
          memberships: [{ ...harbor, paused: state.paused }],
          current: {
            ...harbor,
            paused: state.paused,
            access: [],
            owner: true,
          },
        }),
      }),
    );

    await page.goto("/platform?section=notifications");
    await expect(
      page.getByRole("heading", { name: "This organization is paused" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Harbor Ops cannot be opened right now. Nothing was deleted. Contact Slate Operations support.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByText("Paused", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Harbor Ops/ })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("button", { name: "Create an organization" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Account settings" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

    state.paused = false;
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(workspaceNavigation(page, viewport.width)).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "This organization is paused" }),
    ).toHaveCount(0);
  });

  test(`person with a paused and an open organization can open the open one and sees menu states at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const selected: string[] = [];
    let openedOrg: string | null = null;
    await mockWorkspaceFor(page, riverside);
    await page.route("**/api/auth/session", (route) =>
      route.fulfill({
        json: {
          authenticated: true,
          user_id: userId,
          organization_id: openedOrg,
          default_organization_blocked: openedOrg
            ? null
            : "organization_required",
          setup_required: false,
        },
      }),
    );
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        json: meReply({
          canCreate: true,
          blocked: openedOrg ? null : "organization_required",
          memberships: [{ ...harbor, paused: true }, riverside],
          current: openedOrg ? { ...riverside, access: [] } : null,
        }),
      }),
    );
    await page.route("**/api/auth/session/organization", (route) => {
      const body = route.request().postDataJSON() as { org_id: string };
      selected.push(body.org_id);
      if (body.org_id === harbor.org_id) {
        return route.fulfill({
          status: 403,
          json: { detail: { code: "organization_paused", message: "Paused" } },
        });
      }
      openedOrg = body.org_id;
      return route.fulfill({
        json: meReply({
          canCreate: true,
          memberships: [{ ...harbor, paused: true }, riverside],
          current: { ...riverside, access: [] },
        }),
      });
    });

    await page.goto("/platform?section=notifications");
    await expect(
      page.getByRole("heading", { name: "Choose an organization" }),
    ).toBeVisible();
    await expect(page.getByText("Paused", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Harbor Ops/ })).toHaveCount(
      0,
    );

    await page.getByRole("button", { name: /^Riverside School/ }).click();
    await expect(workspaceNavigation(page, viewport.width)).toBeVisible();
    expect(selected).toEqual([riverside.org_id]);

    if (viewport.width < 1024) {
      await page.getByRole("button", { name: "Open navigation" }).click();
    }
    await page
      .getByRole("button", { name: "Organization: Riverside School" })
      .click();
    const menu = page.getByRole("menu", { name: "Organizations" });
    await expect(menu).toBeVisible();
    const pausedItem = menu.getByRole("menuitem", { name: /Harbor Ops/ });
    await expect(pausedItem).toContainText("Paused");
    await expect(pausedItem).toHaveAttribute("aria-disabled", "true");
    const items = menu.getByRole("menuitem");
    await expect(items.last()).toHaveText("Create an organization");

    await pausedItem.dispatchEvent("click");
    expect(selected).toEqual([riverside.org_id]);

    // Opening from the menu (and mobile drawer) keeps the dialog open after the drawer closes.
    await items.last().click();
    await expect(
      page.getByRole("dialog", { name: "Create an organization" }),
    ).toBeVisible();
  });
}

test("several paused organizations show the plural paused title", async ({
  page,
}) => {
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: userId,
        organization_id: harbor.org_id,
        default_organization_blocked: "organization_paused",
        setup_required: false,
      },
    }),
  );
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: meReply({
        canCreate: false,
        blocked: "organization_paused",
        memberships: [
          { ...harbor, paused: true },
          { ...riverside, paused: true },
        ],
        current: { ...harbor, paused: true, access: [], owner: true },
      }),
    }),
  );

  await page.route("**/api/auth/registration", (route) =>
    route.fulfill({
      json: { mode: "closed", terms: null, support_email: "help@example.com" },
    }),
  );

  await page.goto("/platform?section=notifications");
  await expect(
    page.getByRole("heading", { name: "Your organizations are paused" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Harbor Ops and Riverside School cannot be opened right now. Nothing was deleted. Contact Slate Operations support: help@example.com.",
      { exact: true },
    ),
  ).toBeVisible();
});

test("organization_owned conflict re-reads /api/auth/me and closes the dialog", async ({
  page,
}) => {
  let meCalls = 0;
  let owned = false;
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: userId,
        organization_id: null,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  await page.route("**/api/auth/me", (route) => {
    meCalls += 1;
    return route.fulfill({ json: meReply({ canCreate: !owned }) });
  });
  await page.route("**/api/auth/organizations", (route) => {
    owned = true;
    return route.fulfill({
      status: 409,
      headers: answeredHeaders,
      json: { detail: { code: "organization_owned", message: "Owned" } },
    });
  });

  await page.goto("/platform?section=notifications");
  await page.getByRole("button", { name: "Create an organization" }).click();
  const dialog = page.getByRole("dialog", { name: "Create an organization" });
  const before = meCalls;
  await dialog.getByLabel("Name").fill("Second Dock");
  await dialog.getByRole("button", { name: "Create organization" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => meCalls).toBeGreaterThan(before);
  await expect(
    page.getByRole("button", { name: "Create an organization" }),
  ).toHaveCount(0);
});

test("paused tab organization (X-Org) and pause while open both lead to the paused gate", async ({
  page,
}) => {
  let paused = false;
  let sessionCalls = 0;
  await mockWorkspaceFor(page, harbor);
  await page.addInitScript((orgId) => {
    sessionStorage.setItem("slateops-organization", orgId);
  }, harbor.org_id);
  await page.route("**/api/auth/session", (route) => {
    sessionCalls += 1;
    const xOrg = route.request().headers()["x-org"];
    if (paused && xOrg === harbor.org_id) {
      return route.fulfill({
        status: 403,
        headers: answeredHeaders,
        json: { detail: { code: "organization_paused", message: "Paused" } },
      });
    }
    return route.fulfill({
      json: {
        authenticated: true,
        user_id: userId,
        organization_id: harbor.org_id,
        default_organization_blocked: paused ? "organization_paused" : null,
        setup_required: false,
      },
    });
  });
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: meReply({
        blocked: paused ? "organization_paused" : null,
        memberships: [{ ...harbor, paused }],
        current: { ...harbor, paused, access: [], owner: true },
      }),
    }),
  );

  // Open live workspace first.
  await page.goto("/platform?section=notifications");
  await expect(
    page.getByRole("navigation", { name: "Main navigation" }),
  ).toBeVisible();

  // Organization is paused while page is open; next session recheck shows gate.
  paused = true;
  const before = sessionCalls;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => sessionCalls).toBeGreaterThan(before);
  await expect(
    page.getByRole("heading", { name: "This organization is paused" }),
  ).toBeVisible();
  await expect(page.getByText("Complete two-step verification")).toHaveCount(0);
  expect(
    await page.evaluate(() => sessionStorage.getItem("slateops-organization")),
  ).toBeNull();
});

test("a pause closes an open workspace when its live stream is refused", async ({
  page,
}) => {
  let paused = false;
  await mockWorkspaceFor(page, harbor);
  const refusal = {
    status: 403,
    headers: answeredHeaders,
    json: { detail: { code: "organization_paused", message: "Paused" } },
  };
  const refused = (route: Route) =>
    paused && route.request().headers()["x-org"] === harbor.org_id;
  await page.route(eventStreamUrl, (route) =>
    route.fulfill(
      // A full server names the next try, so the stream asks again each second.
      refused(route)
        ? refusal
        : { status: 429, headers: { "Retry-After": "1" } },
    ),
  );
  await page.route("**/api/auth/session", (route) =>
    route.fulfill(
      refused(route)
        ? refusal
        : {
            json: {
              authenticated: true,
              user_id: userId,
              organization_id: harbor.org_id,
              default_organization_blocked: paused
                ? "organization_paused"
                : null,
              setup_required: false,
            },
          },
    ),
  );
  await page.route("**/api/auth/me", (route) =>
    route.fulfill(
      refused(route)
        ? refusal
        : {
            json: meReply({
              blocked: paused ? "organization_paused" : null,
              memberships: [{ ...harbor, paused }],
              ...(paused
                ? {}
                : { current: { ...harbor, access: [], owner: true } }),
            }),
          },
    ),
  );

  await page.route("**/api/auth/refresh", (route) =>
    route.fulfill({ json: { authenticated: true, setup_required: false } }),
  );

  await page.goto("/platform?section=notifications");
  await expect(
    page.getByRole("navigation", { name: "Main navigation" }),
  ).toBeVisible();
  paused = true;
  await expect(
    page.getByRole("heading", { name: "This organization is paused" }),
  ).toBeVisible();
});

test("the create dialog opens inside the cover of a paused open workspace and gives the focus back", async ({
  page,
}) => {
  let paused = false;
  await mockWorkspaceFor(page, harbor);
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: userId,
        organization_id: harbor.org_id,
        default_organization_blocked: paused ? "organization_paused" : null,
        setup_required: false,
      },
    }),
  );
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: meReply({
        canCreate: true,
        blocked: paused ? "organization_paused" : null,
        memberships: [{ ...harbor, role: "member", paused }],
        ...(paused
          ? {}
          : { current: { ...harbor, role: "member", access: [] } }),
      }),
    }),
  );
  await page.goto("/platform?section=notifications");
  await expect(workspaceNavigation(page, 1440)).toBeVisible();
  paused = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));

  // The workspace stays behind the cover, so the cover must stay modal.
  const cover = page.locator('dialog[aria-label="Session verification"]');
  const isModal = () => cover.evaluate((node) => node.matches(":modal"));
  const create = page.getByRole("button", { name: "Create an organization" });
  await create.click();
  const dialog = page.getByRole("dialog", { name: "Create an organization" });
  await expect(dialog.getByLabel("Name")).toBeVisible();
  expect(await isModal()).toBe(true);

  await dialog.getByRole("combobox", { name: "Time zone" }).click();
  await page.getByPlaceholder("Search timezones").fill("Manila");
  await page.getByRole("option", { name: /Manila/ }).click();
  await expect(
    dialog.getByRole("combobox", { name: "Time zone" }),
  ).toContainText("Manila");

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(create).toBeFocused();
  expect(await isModal()).toBe(true);
});

test("on premise shows no create button and keeps the existing empty-gate copy", async ({
  page,
}) => {
  const createRequests: string[] = [];
  await page.route("**/api/auth/organizations", (route) => {
    createRequests.push(route.request().method());
    return route.fulfill({ status: 500 });
  });
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: userId,
        organization_id: null,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: userId,
        role: null,
        deployment_mode: "on_premise",
        memberships: [],
        current_organization: null,
        can_create_organization: false,
      }),
    }),
  );

  await page.goto("/platform?section=notifications");
  await expect(
    page.getByRole("heading", { name: "No organization yet" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Your account is ready, but it is not part of an organization yet. Join one from an invitation, or ask an administrator to invite you.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Create an organization" }),
  ).toHaveCount(0);
  await expect(page.getByText("Paused")).toHaveCount(0);
  expect(createRequests).toEqual([]);
});
