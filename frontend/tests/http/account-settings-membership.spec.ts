import { pageOf } from "../helpers/pagination";
import { wireWorkspace } from "../helpers/wire";
import { deskLicense } from "./helpers/license";
import { mockMfa } from "./helpers/mfa";
import {
  installOpenViewEventSource,
  sendOpenViewEvent,
} from "./helpers/openview-event-source";
import {
  installProfileApi,
  profileSelf,
  profileUserA,
} from "./helpers/profile-api";
import {
  answeredHeaders,
  expect,
  expectAnsweredReference,
  expectNoHorizontalScroll,
  heldResponse,
  signedInAsServerAdmin,
  test,
  type Page,
} from "./helpers/test";

// "This organization" in Account settings (docs/specs/cloud-accounts.md,
// O3, O4, O5, P5, P6), cloud only. Pure wording and error mappings are owned
// by tests/isolated/shell/membership.spec.ts.

const orgId = "00000000-0000-4000-8000-000000000901";
const ownerId = profileUserA;
const benId = "00000000-0000-4000-8000-000000000022";
const carolId = "00000000-0000-4000-8000-000000000023";
const guestId = "00000000-0000-4000-8000-000000000024";
const stamp = "2026-12-30T08:00:00Z";
const expiresAt = "2027-01-06T08:00:00Z";

const planReply = {
  level: "free",
  name: "Free",
  phase: "none",
  starts: null,
  ends: null,
  grace_ends: null,
  warning_ends: null,
  features: [],
  limits: [{ limit: "seats", allowed: 2, used: 2 }],
  own_organization: { id: orgId, name: "Example" },
  read_only: false,
  plans: [
    {
      level: "free",
      name: "Free",
      monthly_usd: 0,
      yearly_usd: 0,
      seats: 2,
      guests: 0,
    },
  ],
};

function directoryUser(overrides: {
  id: string;
  username: string;
  display_name: string;
  role: "admin" | "member" | "guest";
}) {
  return {
    id: overrides.id,
    email: `${overrides.username}@example.test`,
    username: overrides.username,
    status: "active",
    role: overrides.role,
    display_name: overrides.display_name,
    job_title: null,
    sponsor_user_id: overrides.role === "guest" ? ownerId : null,
    expires_at: overrides.role === "guest" ? "2027-06-01T00:00:00Z" : null,
    invitation_sent_at: null,
    created_at: stamp,
    updated_at: stamp,
    deleted_at: null,
    is_deleted: false,
    performed_by: null,
    avatar_url: null,
    active_session_count: 0,
    mfa_verified_totp: null,
    mfa_observed_at: null,
    last_sign_in_at: null,
    last_active_at: null,
  };
}

function cloudMe(
  role: "admin" | "member" | "guest",
  owner: boolean,
  mode: "cloud" | "on_premise" = "cloud",
  left = false,
) {
  const base = profileSelf(ownerId, left ? null : role);
  const org = {
    org_id: orgId,
    name: "Example",
    slug: "example",
    role,
  };
  return {
    ...base,
    operator: mode === "on_premise" && role === "admin",
    deployment_mode: mode,
    can_create_organization: false,
    memberships: left ? [] : [{ ...org, paused: false }],
    pending_invitations: [],
    current_organization: left
      ? null
      : { ...org, paused: false, access: [], owner },
  };
}

const membershipSection = (page: Page) =>
  page.getByRole("region", { name: "This organization", exact: true });

async function setupCloudSettings(
  page: Page,
  options: {
    role: "admin" | "member" | "guest";
    owner: boolean;
    mode?: "cloud" | "on_premise";
    left?: () => boolean;
    currentRole?: () => "admin" | "member" | "guest";
    currentOwner?: () => boolean;
    onSessionCheck?: () => void;
    onPlanRead?: () => void;
  },
) {
  await installProfileApi(page, { role: options.role, session: false });
  await mockMfa(page);
  await page.route("**/api/auth/sessions", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route("**/api/auth/password-rules", (route) =>
    route.fulfill({
      json: {
        min_length: 12,
        max_length: 128,
        mixed_case: true,
        number: false,
      },
    }),
  );
  await page.route("**/api/auth/session-rules", (route) =>
    route.fulfill({
      json: {
        quiet_minutes: 60,
        longest_minutes: null,
        most_sessions: null,
      },
    }),
  );
  await page.route("**/api/auth/me/plan", (route) => {
    options.onPlanRead?.();
    return route.fulfill({ json: planReply });
  });
  await page.route("**/api/workspace", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: wireWorkspace({
            id: orgId,
            display_name: "Example",
            locale: "en-US",
            timezone: "UTC",
            currency: "USD",
            today: "2026-12-30",
            purge_enabled: false,
          }),
        })
      : route.fallback(),
  );
  await page.route("**/api/auth/session", (route) => {
    options.onSessionCheck?.();
    const isLeft = options.left?.() ?? false;
    return route.fulfill({
      json: {
        authenticated: true,
        user_id: ownerId,
        organization_id: isLeft ? null : orgId,
        default_organization_blocked: null,
        setup_required: false,
      },
    });
  });
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: cloudMe(
        options.currentRole?.() ?? options.role,
        options.currentOwner?.() ?? options.owner,
        options.mode ?? "cloud",
        options.left?.() ?? false,
      ),
    }),
  );
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`owner offers ownership with a wrong then a right password, sees and cancels the offer at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const state = {
      offer: null as null | {
        person: { id: string; name: string };
        for_you: boolean;
        expires_at: string;
        plan: null;
      },
      posts: [] as Array<{ user_id: string; password: string }>,
      deletes: 0,
    };
    const secondPost = heldResponse();
    await setupCloudSettings(page, { role: "admin", owner: true });
    await page.route("**/api/users?**", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== "/api/users") return route.fallback();
      const people = [
        directoryUser({
          id: ownerId,
          username: "ana",
          display_name: "Ana Reyes",
          role: "admin",
        }),
        directoryUser({
          id: benId,
          username: "ben",
          display_name: "Ben Cruz",
          role: "member",
        }),
        directoryUser({
          id: carolId,
          username: "carol",
          display_name: "Carol Lim",
          role: "admin",
        }),
        directoryUser({
          id: guestId,
          username: "gus",
          display_name: "Gus Guest",
          role: "guest",
        }),
      ];
      return route.fulfill({
        json: pageOf(people, { limit: 25, offset: 0, total: people.length }),
      });
    });
    await page.route("**/api/auth/owner-offer", async (route) => {
      const method = route.request().method();
      if (method === "GET") {
        return route.fulfill({ json: { owner: true, offer: state.offer } });
      }
      if (method === "POST") {
        const body = route.request().postDataJSON() as {
          user_id: string;
          password: string;
        };
        state.posts.push(body);
        if (body.password === "wrong-password") {
          return route.fulfill({
            status: 403,
            json: {
              detail: {
                code: "password_invalid",
                message: "Your password is not correct.",
              },
            },
          });
        }
        secondPost.enter();
        await secondPost.released;
        state.offer = {
          person: { id: benId, name: "Ben Cruz" },
          for_you: false,
          expires_at: expiresAt,
          plan: null,
        };
        return route.fulfill({
          status: 201,
          json: { owner: true, offer: state.offer },
        });
      }
      if (method === "DELETE") {
        state.deletes += 1;
        state.offer = null;
        return route.fulfill({ status: 204 });
      }
      return route.fallback();
    });

    await page.goto("/settings#membership");
    const section = membershipSection(page);
    await expect(
      section.getByRole("heading", { name: "This organization", exact: true }),
    ).toBeFocused();
    await expect(section).toContainText("Owner");
    await expect(section).toContainText("You own this organization.");
    await expect(section).toContainText(
      "Give the organization to another person before you leave.",
    );
    await expectNoHorizontalScroll(page);

    const opener = section.getByRole("button", {
      name: "Give to another person…",
    });
    await opener.click();
    let dialog = page.getByRole("dialog", {
      name: "Give this organization to another person",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.click();
    dialog = page.getByRole("dialog", {
      name: "Give this organization to another person",
      exact: true,
    });
    await expect(dialog).toContainText(
      "This person has 7 days to accept. Their own plan then counts for the organization. You stay an administrator.",
    );
    await dialog.getByRole("combobox", { name: "Person" }).click();
    await expect(page.getByRole("option", { name: /Ana Reyes/ })).toHaveCount(
      0,
    );
    await expect(page.getByRole("option", { name: /Gus Guest/ })).toHaveCount(
      0,
    );
    await expect(page.getByRole("option", { name: /Carol Lim/ })).toBeVisible();
    await page.getByRole("option", { name: /Ben Cruz/ }).click();

    const passwordInput = dialog.getByLabel("Your password");
    await passwordInput.fill("wrong-password");
    await dialog.getByRole("button", { name: "Send offer" }).click();
    await expect(dialog).toContainText("Your password is not correct.");
    await expect(passwordInput).toHaveValue("");
    await expect(
      dialog.getByRole("combobox", { name: "Person" }),
    ).toContainText("Ben Cruz");

    await passwordInput.fill("right-password");
    await dialog.getByRole("button", { name: "Send offer" }).dblclick();
    await secondPost.entered;
    await expect(
      dialog.getByRole("button", { name: "Sending offer…" }),
    ).toHaveAttribute("aria-busy", "true");
    expect(state.posts).toHaveLength(2);
    secondPost.release();

    await expect(dialog).toHaveCount(0);
    await expect(
      section.getByRole("heading", { name: "This organization", exact: true }),
    ).toBeFocused();
    await expect(section).toContainText(
      "Offered to Ben Cruz until Jan 6, 2027.",
    );
    await expectNoHorizontalScroll(page);

    await section.getByRole("button", { name: "Cancel offer" }).click();
    await expect(section).toContainText("You own this organization.");
    expect(state.deletes).toBe(1);
  });

  test(`candidate reads limits, accepts ownership, and session is checked again at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const state = {
      accepted: false,
      acceptCalls: 0,
      sessionChecks: 0,
      planReads: 0,
    };
    const heldAccept = heldResponse();
    await setupCloudSettings(page, {
      role: "member",
      owner: false,
      currentRole: () => (state.accepted ? "admin" : "member"),
      currentOwner: () => state.accepted,
      onSessionCheck: () => {
        state.sessionChecks += 1;
      },
      onPlanRead: () => {
        state.planReads += 1;
      },
    });
    await page.route("**/api/auth/owner-offer", (route) =>
      route.fulfill({
        json: state.accepted
          ? { owner: true, offer: null }
          : {
              owner: false,
              offer: {
                person: { id: benId, name: "Ana Reyes" },
                for_you: true,
                expires_at: expiresAt,
                plan: {
                  level: "free",
                  name: "Free",
                  above: [{ limit: "seats", used: 20, allowed: 2 }],
                },
              },
            },
      }),
    );
    await page.route("**/api/auth/owner-offer/accept", async (route) => {
      state.acceptCalls += 1;
      heldAccept.enter();
      await heldAccept.released;
      state.accepted = true;
      return route.fulfill({ status: 204 });
    });

    await page.goto("/settings");
    const section = membershipSection(page);
    await expect(section).toContainText(
      "Ana Reyes offers you this organization.",
    );
    await expect(section).toContainText(
      "Answer before Jan 6, 2027. Your plan, Free, then counts for it.",
    );
    await expect(section).toContainText(
      "It goes above your plan: people (administrators and members) 20 of 2. Members and guests can then only read until it fits or you get a higher plan.",
    );
    await expectNoHorizontalScroll(page);

    const opener = section.getByRole("button", { name: "Become the owner" });
    await opener.click();
    let dialog = page.getByRole("alertdialog", { name: "Become the owner?" });
    await expect(dialog).toContainText(
      "Ana Reyes offers you this organization.",
    );
    await expect(dialog).toContainText(
      "people (administrators and members) 20 of 2",
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.click();
    dialog = page.getByRole("alertdialog", { name: "Become the owner?" });
    const sessionBefore = state.sessionChecks;
    const plansBefore = state.planReads;
    await dialog.getByRole("button", { name: "Become the owner" }).dblclick();
    await heldAccept.entered;
    await expect(
      dialog.getByRole("button", { name: "Accepting…" }),
    ).toHaveAttribute("aria-busy", "true");
    expect(state.acceptCalls).toBe(1);
    heldAccept.release();

    await expect(dialog).toHaveCount(0);
    await expect(section).toContainText("Owner");
    await expect(section).toContainText("You own this organization.");
    await expect(
      section.getByRole("heading", { name: "This organization", exact: true }),
    ).toBeFocused();
    await expect.poll(() => state.sessionChecks).toBeGreaterThan(sessionBefore);
    await expect.poll(() => state.planReads).toBeGreaterThan(plansBefore);
  });

  test(`member leaves the organization and lands on No organization yet at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const state = { left: false, leaveCalls: 0 };
    const heldLeave = heldResponse();
    await page.addInitScript((id) => {
      sessionStorage.setItem("slateops-organization", id);
    }, orgId);
    await setupCloudSettings(page, {
      role: "member",
      owner: false,
      left: () => state.left,
    });
    await page.route("**/api/auth/owner-offer", (route) =>
      route.fulfill({ json: { owner: false, offer: null } }),
    );
    await page.route("**/api/auth/leave-organization", async (route) => {
      state.leaveCalls += 1;
      heldLeave.enter();
      await heldLeave.released;
      state.left = true;
      return route.fulfill({ status: 204 });
    });

    await page.goto("/settings");
    const section = membershipSection(page);
    await expect(section).toContainText("Example");
    await expect(section).toContainText("Member");
    await expectNoHorizontalScroll(page);

    const opener = section.getByRole("button", { name: "Leave organization…" });
    await opener.click();
    let dialog = page.getByRole("alertdialog", { name: "Leave organization?" });
    await expect(dialog).toContainText(
      "You lose access to Example at once. An administrator must invite you to come back.",
    );
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.click();
    dialog = page.getByRole("alertdialog", { name: "Leave organization?" });
    await dialog.getByRole("button", { name: "Leave organization" }).dblclick();
    await heldLeave.entered;
    await expect(
      dialog.getByRole("button", { name: "Leaving…" }),
    ).toHaveAttribute("aria-busy", "true");
    expect(state.leaveCalls).toBe(1);
    heldLeave.release();

    await expect(
      page.getByRole("heading", { name: "No organization yet" }),
    ).toBeVisible();
    await expect(membershipSection(page)).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem("slateops-organization"),
      ),
    ).toBeNull();
    await expectNoHorizontalScroll(page);
  });
}

test("leaving covers the page at once and clears the organization's drafts", async ({
  page,
}) => {
  const draftKey = `slateops.access.draft.v1.${ownerId}.group.${orgId}`;
  let left = false;
  const heldCheck = heldResponse();
  await setupCloudSettings(page, {
    role: "member",
    owner: false,
    left: () => left,
  });
  await page.route("**/api/auth/session", async (route) => {
    if (left) {
      heldCheck.enter();
      await heldCheck.released;
    }
    return route.fallback();
  });
  await page.route("**/api/auth/owner-offer", (route) =>
    route.fulfill({ json: { owner: false, offer: null } }),
  );
  await page.route("**/api/auth/leave-organization", (route) => {
    left = true;
    return route.fulfill({ status: 204 });
  });

  await page.goto("/settings");
  await membershipSection(page)
    .getByRole("button", { name: "Leave organization…" })
    .click();
  await page.evaluate((key) => sessionStorage.setItem(key, "{}"), draftKey);
  await page
    .getByRole("alertdialog", { name: "Leave organization?" })
    .getByRole("button", { name: "Leave organization" })
    .click();
  await heldCheck.entered;
  await expect(
    page.getByRole("dialog", { name: "Session verification" }),
  ).toBeVisible();
  heldCheck.release();

  await expect(
    page.getByRole("heading", { name: "No organization yet" }),
  ).toBeVisible();
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), draftKey),
  ).toBeNull();
  // Nothing of the workspace stays mounted behind the choice.
  await expect(page.getByLabel("Primary sidebar")).toHaveCount(0);
});

test("after leaving, the next organization keeps its drafts when a check was interrupted", async ({
  page,
}) => {
  const nextOrgId = "00000000-0000-4000-8000-000000000902";
  const draftKey = `slateops.access.draft.v1.${ownerId}.group.${nextOrgId}`;
  let state: "in" | "left" | "next" = "in";
  let checks = 0;
  await setupCloudSettings(page, {
    role: "member",
    owner: false,
    left: () => state === "left",
  });
  await page.route("**/api/auth/session", (route) => {
    checks += 1;
    return state === "next"
      ? route.fulfill({
          json: {
            authenticated: true,
            user_id: ownerId,
            organization_id: nextOrgId,
            default_organization_blocked: null,
            setup_required: false,
          },
        })
      : route.fallback();
  });
  await page.route("**/api/auth/me", (route) => {
    if (state !== "next") return route.fallback();
    const me = cloudMe("member", false);
    const next = { org_id: nextOrgId, name: "Next", slug: "next" };
    return route.fulfill({
      json: {
        ...me,
        memberships: [{ ...me.memberships[0], ...next }],
        current_organization: { ...me.current_organization, ...next },
      },
    });
  });
  await page.route("**/api/auth/owner-offer", (route) =>
    route.fulfill({ json: { owner: false, offer: null } }),
  );
  await page.route("**/api/auth/leave-organization", (route) => {
    state = "left";
    return route.fulfill({ status: 204 });
  });

  await page.goto("/settings");
  await membershipSection(page)
    .getByRole("button", { name: "Leave organization…" })
    .click();
  // The person comes back to the window while the old drafts are removed.
  await page.evaluate(() => {
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      remove.call(this, key);
      if (!key.startsWith("openslate.sample.v1.")) return;
      Storage.prototype.removeItem = remove;
      document.documentElement.dataset.interrupted = "true";
      window.dispatchEvent(new Event("focus"));
    };
  });
  await page
    .getByRole("alertdialog", { name: "Leave organization?" })
    .getByRole("button", { name: "Leave organization" })
    .click();
  await expect(
    page.getByRole("heading", { name: "No organization yet" }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute(
    "data-interrupted",
    "true",
  );

  // An invitation from another organization was accepted in the meantime.
  state = "next";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByLabel("Primary sidebar")).toBeVisible();
  await page.evaluate((key) => sessionStorage.setItem(key, "{}"), draftKey);
  const before = checks;
  const checked = page.waitForResponse("**/api/auth/me");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await checked;
  await expect.poll(() => checks).toBeGreaterThan(before);
  await expect(
    page.getByRole("dialog", { name: "Session verification" }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Primary sidebar")).toBeVisible();
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), draftKey),
  ).toBe("{}");
});

test("the open page of the old owner changes when the person accepts", async ({
  page,
}) => {
  let accepted = false;
  await installOpenViewEventSource(page);
  await setupCloudSettings(page, {
    role: "admin",
    owner: true,
    currentOwner: () => !accepted,
  });
  await page.route("**/api/auth/owner-offer", (route) =>
    route.fulfill({
      json: accepted
        ? { owner: false, offer: null }
        : {
            owner: true,
            offer: {
              person: { id: benId, name: "Ben Cruz" },
              for_you: false,
              expires_at: expiresAt,
              plan: null,
            },
          },
    }),
  );
  await page.goto("/settings");
  const section = membershipSection(page);
  await expect(
    section.getByRole("button", { name: "Cancel offer" }),
  ).toBeVisible();

  accepted = true;
  await sendOpenViewEvent(page, "invalidate", {
    entity: "in_app_notifications",
  });
  await expect(section).toContainText("Administrator");
  await expect(
    section.getByRole("button", { name: "Cancel offer" }),
  ).toHaveCount(0);
  await expect(
    section.getByRole("button", { name: "Leave organization…" }),
  ).toBeEnabled();
});

test("the plan notice stays clear of the page title", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupCloudSettings(page, { role: "member", owner: false });
  await page.route("**/api/auth/owner-offer", (route) =>
    route.fulfill({ json: { owner: false, offer: null } }),
  );
  await page.route("**/api/license", (route) =>
    route.fulfill({
      json: deskLicense({
        read_only: true,
        edition_name: "Free",
        phase: "none",
        ends: null,
        can_import: false,
        features: [],
      }),
    }),
  );
  await page.goto("/settings");
  const notice = await page
    .getByRole("alert")
    .filter({ hasText: "uses more than its plan allows" })
    .boundingBox();
  const title = await page
    .getByRole("heading", { name: "Account settings", exact: true })
    .boundingBox();
  if (!notice || !title) throw new Error("The notice and title have no box");
  expect(title.y - (notice.y + notice.height)).toBeGreaterThanOrEqual(8);
});

test("failed membership read shows an error with retry, and an ended offer refreshes on decline", async ({
  page,
}) => {
  let reads = 0;
  await setupCloudSettings(page, { role: "guest", owner: false });
  await page.route("**/api/auth/owner-offer", (route) => {
    reads += 1;
    if (reads === 1) {
      return route.fulfill({
        status: 503,
        headers: answeredHeaders,
        json: { detail: "Unavailable" },
      });
    }
    return route.fulfill({
      json: {
        owner: false,
        offer: {
          person: { id: benId, name: "Ana Reyes" },
          for_you: true,
          expires_at: expiresAt,
          plan: { level: "free", name: "Free", above: [] },
        },
      },
    });
  });

  await page.goto("/settings");
  const section = membershipSection(page);
  await expect(section).toContainText("This organization could not be loaded.");
  await expectAnsweredReference(section.getByRole("alert"));
  await section.getByRole("button", { name: /^Try again/ }).click();
  await expect(section).toContainText("Guest");
  await expect(section).toContainText(
    "Ana Reyes offers you this organization.",
  );

  await page.unroute("**/api/auth/owner-offer");
  await page.route("**/api/auth/owner-offer", (route) => {
    if (route.request().method() === "DELETE") {
      return route.fulfill({ status: 404, json: { detail: "Not Found" } });
    }
    return route.fulfill({ json: { owner: false, offer: null } });
  });
  await section.getByRole("button", { name: "Decline" }).click();
  await expect(section).toContainText("This offer has ended.");
  await expect(
    section.getByRole("button", { name: "Become the owner" }),
  ).toHaveCount(0);
});

test("on premise and the server admin never show This organization or call its routes", async ({
  page,
}) => {
  const calls: string[] = [];
  await page.route(
    /\/api\/auth\/(?:owner-offer|leave-organization)/,
    (route) => {
      calls.push(
        `${route.request().method()} ${new URL(route.request().url()).pathname}`,
      );
      return route.fulfill({ status: 404, json: { detail: "Not Found" } });
    },
  );

  await setupCloudSettings(page, {
    role: "admin",
    owner: true,
    mode: "on_premise",
  });
  await page.goto("/settings");
  await expect(
    page.getByRole("heading", { name: "Sign-in", exact: true }),
  ).toBeVisible();
  await expect(membershipSection(page)).toHaveCount(0);

  await signedInAsServerAdmin(page);
  await page.goto("/settings");
  await expect(
    page.getByRole("group", { name: "Session rules", exact: true }),
  ).toBeVisible();
  await expect(membershipSection(page)).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("on a low screen Sign-in keeps its height and each card can be reached", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 640 });
  await setupCloudSettings(page, { role: "admin", owner: true });
  await page.route("**/api/auth/owner-offer", (route) =>
    route.fulfill({ json: { owner: true, offer: null } }),
  );
  await page.goto("/settings");
  await expect(membershipSection(page)).toContainText(
    "You own this organization.",
  );
  const signIn = page.getByRole("region", { name: "Sign-in", exact: true });
  expect((await signIn.boundingBox())!.height).toBeGreaterThanOrEqual(300);
  const prices = page.getByRole("button", { name: "Limits and prices…" });
  await prices.scrollIntoViewIfNeeded();
  await expect(prices).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(page);
});
