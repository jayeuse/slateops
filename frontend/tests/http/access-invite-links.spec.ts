import { wireWorkspace } from "../helpers/wire";
import { smallTargets } from "./helpers/layout";
import {
  expectOpenEventStream,
  installOpenViewEventSource,
  sendOpenViewEvent,
} from "./helpers/openview-event-source";
import {
  authMeBody,
  defaultOrganization,
  expect,
  expectNoHorizontalScroll,
  isEventStream,
  test,
  type Page,
} from "./helpers/test";

const adminId = "00000000-0000-4000-8000-000000000101";
const linkOneId = "00000000-0000-4000-8000-000000000801";
const linkTwoId = "00000000-0000-4000-8000-000000000802";
const requestOneId = "00000000-0000-4000-8000-000000000901";
const requestTwoId = "00000000-0000-4000-8000-000000000902";
const requestThreeId = "00000000-0000-4000-8000-000000000903";
const createdUrl =
  "https://app.example.com/join#aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW";

type LinkRow = {
  id: string;
  note: string;
  role: "member" | "guest";
  approval: boolean;
  ends_at: string;
  max_uses: number;
  uses: number;
  guest_access_ends_at: string | null;
  maker: { id: string; name: string };
  status: "active" | "ended" | "full" | "off";
  created_at: string;
};

type RequestRow = {
  id: string;
  name: string;
  email: string;
  role: "member" | "guest";
  note: string;
  reason: "approval" | "guest" | "removed" | "paused";
  created_at: string;
};

async function installInviteLinksApi(
  page: Page,
  options: {
    cloud?: boolean;
    failFirstRead?: boolean;
    refuseRead?: boolean;
    peopleLimitOnFirstApprove?: boolean;
    links?: LinkRow[];
    requests?: RequestRow[];
  } = {},
) {
  const cloud = options.cloud ?? true;
  let failedFirst = false;
  let refusedFirstApprove = false;
  const newRouteCalls: string[] = [];
  const state = {
    links:
      options.links ??
      ([
        {
          id: linkOneId,
          note: "Sales team",
          role: "member",
          approval: true,
          ends_at: "2027-01-06T12:00:00Z",
          max_uses: 25,
          uses: 3,
          guest_access_ends_at: null,
          maker: { id: adminId, name: "Maya Chen" },
          status: "active",
          created_at: "2026-12-30T12:00:00Z",
        },
      ] satisfies LinkRow[]),
    requests:
      options.requests ??
      ([
        {
          id: requestOneId,
          name: "Ana Reyes",
          email: "ana@example.com",
          role: "member",
          note: "Sales team",
          reason: "approval",
          created_at: "2026-12-30T12:05:00Z",
        },
        {
          id: requestTwoId,
          name: "Ben Cruz",
          email: "ben@example.com",
          role: "guest",
          note: "Auditors",
          reason: "guest",
          created_at: "2026-12-30T12:10:00Z",
        },
      ] satisfies RequestRow[]),
    newRouteCalls,
  };

  await page.route("**/api/**", async (route) => {
    if (isEventStream(route)) return route.fallback();
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (
      pathname.startsWith("/api/auth/invite-links") ||
      pathname.startsWith("/api/auth/join-requests")
    ) {
      newRouteCalls.push(`${request.method()} ${pathname}`);
    }
    if (pathname === "/api/auth/session") {
      return route.fulfill({
        json: {
          authenticated: true,
          user_id: adminId,
          organization_id: defaultOrganization.org_id,
          setup_required: false,
          default_organization_blocked: null,
        },
      });
    }
    if (pathname === "/api/auth/me") {
      return route.fulfill({
        json: authMeBody({
          id: adminId,
          role: "admin",
          deployment_mode: cloud ? "cloud" : "on_premise",
          access: [],
        }),
      });
    }
    if (pathname === "/api/workspace") {
      return route.fulfill({
        json: wireWorkspace({
          id: defaultOrganization.org_id,
          display_name: defaultOrganization.name,
          today: "2026-12-30",
        }),
      });
    }
    if (pathname === "/api/workspace/appearance") {
      return route.fulfill({ json: { theme: null } });
    }
    if (pathname === "/api/notifications/unread-count") {
      return route.fulfill({ json: { unread_count: 0 } });
    }
    if (pathname === "/api/auth/invite-links" && request.method() === "GET") {
      if (options.refuseRead) {
        return route.fulfill({
          status: 403,
          json: { detail: "Forbidden" },
        });
      }
      if (options.failFirstRead && !failedFirst) {
        failedFirst = true;
        return route.fulfill({ status: 500, json: { detail: "Server error" } });
      }
      return route.fulfill({
        headers: { "Cache-Control": "no-store" },
        json: { items: state.links },
      });
    }
    if (pathname === "/api/auth/invite-links" && request.method() === "POST") {
      const body = request.postDataJSON() as {
        note: string;
        role: "member" | "guest";
        approval: boolean;
        days: number;
        max_uses: number;
        guest_access_ends_at: string | null;
      };
      const item: LinkRow = {
        id: linkTwoId,
        note: body.note,
        role: body.role,
        approval: body.approval,
        ends_at: "2027-01-06T12:00:00Z",
        max_uses: body.max_uses,
        uses: 0,
        guest_access_ends_at: body.guest_access_ends_at,
        maker: { id: adminId, name: "Maya Chen" },
        status: "active",
        created_at: "2026-12-30T13:00:00Z",
      };
      state.links = [item, ...state.links];
      return route.fulfill({
        status: 201,
        headers: { "Cache-Control": "no-store" },
        json: { url: createdUrl, item },
      });
    }
    if (
      pathname.startsWith("/api/auth/invite-links/") &&
      pathname.endsWith("/turn-off") &&
      request.method() === "POST"
    ) {
      const id = pathname.split("/")[4];
      state.links = state.links.map((item) =>
        item.id === id ? { ...item, status: "off" } : item,
      );
      return route.fulfill({ status: 204 });
    }
    if (pathname === "/api/auth/join-requests" && request.method() === "GET") {
      if (options.refuseRead) {
        return route.fulfill({
          status: 403,
          json: { detail: "Forbidden" },
        });
      }
      return route.fulfill({
        headers: { "Cache-Control": "no-store" },
        json: { items: state.requests },
      });
    }
    if (
      pathname.startsWith("/api/auth/join-requests/") &&
      pathname.endsWith("/approve") &&
      request.method() === "POST"
    ) {
      if (options.peopleLimitOnFirstApprove && !refusedFirstApprove) {
        refusedFirstApprove = true;
        return route.fulfill({
          status: 409,
          json: {
            detail: {
              code: "people_limit_reached",
              message: "Your plan allows 25 people. Upgrade to add more.",
            },
          },
        });
      }
      const id = pathname.split("/")[4];
      state.requests = state.requests.filter((item) => item.id !== id);
      return route.fulfill({ status: 204 });
    }
    if (
      pathname.startsWith("/api/auth/join-requests/") &&
      pathname.endsWith("/decline") &&
      request.method() === "POST"
    ) {
      const id = pathname.split("/")[4];
      state.requests = state.requests.filter((item) => item.id !== id);
      return route.fulfill({ status: 204 });
    }
    if (pathname.startsWith("/api/users")) {
      return route.fulfill({
        json: {
          items: [],
          pagination: {
            limit: 25,
            offset: 0,
            count: 0,
            total: 0,
            has_more: false,
            total_is_capped: false,
          },
        },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });

  return state;
}

test("cloud admin makes a link, sees it once, approves, declines, turns off, and reloads on live events at 1440x900", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page, { autoResync: false });
  const state = await installInviteLinksApi(page, {
    peopleLimitOnFirstApprove: true,
  });

  await page.goto("/access?view=invite-links");
  await expect(
    page.getByRole("heading", { level: 1, name: "Invite links" }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectOpenEventStream(page);

  const requestsCard = page.getByRole("region", { name: "Requests" });
  const linksCard = page.getByRole("region", { name: "Links" });
  const requestsBox = await requestsCard.boundingBox();
  const linksBox = await linksCard.boundingBox();
  expect(requestsBox).not.toBeNull();
  expect(linksBox).not.toBeNull();
  expect(requestsBox!.y).toBeLessThan(linksBox!.y);

  // Make a guest link and verify the one-time link dialog and focus return.
  const makeButton = page.getByRole("button", {
    name: "Make a link",
    exact: true,
  });
  await makeButton.click();
  const makeDialog = page.getByRole("dialog", { name: "Make a link" });
  await expect(
    makeDialog.getByText(
      "New people see the Company Board and the list of members. They see no department until you add them to a group.",
    ),
  ).toBeVisible();
  await makeDialog.getByLabel("Note").fill("Auditors");
  await makeDialog.getByLabel("Role").selectOption("guest");
  await makeDialog.getByLabel("Guest access ends").fill("2027-02-28");
  await makeDialog.getByRole("button", { name: "Make link" }).click();

  const linkDialog = page.getByRole("dialog", {
    name: "Copy this invite link",
  });
  const urlField = linkDialog.getByRole("textbox", { name: "Invite link" });
  await expect(urlField).toHaveValue(createdUrl);
  await expect(urlField).toBeFocused();
  await expect(
    linkDialog.getByRole("button", { name: "Copy link" }),
  ).toBeVisible();
  await linkDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(makeButton).toBeFocused();

  await expect(page.getByRole("table", { name: "Invite links" })).toContainText(
    "Auditors",
  );

  // Approve shows server words when no place is free, then succeeds on retry.
  const approveAna = page.getByRole("button", { name: "Approve Ana Reyes" });
  await approveAna.click();
  await expect(page.locator('[data-slot="alert"]')).toContainText(
    "Your plan allows 25 people. Upgrade to add more.",
  );
  await approveAna.click();
  await expect(page.getByText("Request approved")).toBeVisible();
  await expect(approveAna).toHaveCount(0);

  // Decline the second request.
  await page.getByRole("button", { name: "Decline Ben Cruz" }).click();
  await expect(page.getByText("Request declined")).toBeVisible();
  await expect(page.getByText("No one waits.")).toBeVisible();

  // Live SSE event refreshes the requests list.
  state.requests = [
    {
      id: requestThreeId,
      name: "Cara Lim",
      email: "cara@example.com",
      role: "member",
      note: "Sales team",
      reason: "approval",
      created_at: "2026-12-30T13:15:00Z",
    },
  ];
  await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/join-requests",
    ),
    sendOpenViewEvent(page, "invalidate", {
      entity: "organization_join_requests",
    }),
  ]);
  await expect(
    page
      .getByRole("table", { name: "Join requests" })
      .getByRole("row", { name: /Cara Lim/ }),
  ).toBeVisible();

  // Turn off an active link with confirmation.
  await page.getByRole("button", { name: "Turn off link Sales team" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Turn off link?" });
  await confirm.getByRole("button", { name: "Turn off" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(
    page
      .getByRole("table", { name: "Invite links" })
      .getByRole("row", { name: /Sales team/ }),
  ).toContainText("Off");
});

test("Invite links shows cards with 44px targets on phone and handles error retry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installInviteLinksApi(page, { failFirstRead: true });
  await page.goto("/access?view=invite-links");

  await expect(page.getByText("Links could not be loaded.")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("list", { name: "Join requests" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Invite links" })).toBeVisible();
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page.getByRole("main"))).toEqual([]);
});

test("Invite links hides rows when refused and shows empty text when none exist", async ({
  page,
}) => {
  await installInviteLinksApi(page, { refuseRead: true });
  await page.goto("/access?view=invite-links");
  await expect(
    page.getByText("You do not have permission to view invite links."),
  ).toBeVisible();
  await expect(
    page.getByText("You do not have permission to view join requests."),
  ).toBeVisible();

  await page.unrouteAll({ behavior: "ignoreErrors" });
  await installInviteLinksApi(page, { links: [], requests: [] });
  await page.goto("/access?view=invite-links");
  await expect(page.getByText("No one waits.")).toBeVisible();
  await expect(page.getByText("No invite links yet.")).toBeVisible();
});

test("on premise hides Invite links menu entry and never requests new routes", async ({
  page,
}) => {
  const state = await installInviteLinksApi(page, { cloud: false });
  await page.goto("/access?view=invite-links");

  await expect(
    page.getByRole("heading", { level: 1, name: "Access overview" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Invite links" }),
  ).toHaveCount(0);
  expect(state.newRouteCalls).toEqual([]);
});

test("rapid double-click on Make link sends only one create request", async ({
  page,
}) => {
  const state = await installInviteLinksApi(page);
  await page.goto("/access?view=invite-links");
  await page.getByRole("button", { name: "Make a link" }).click();
  const dialog = page.getByRole("dialog", { name: "Make a link" });
  await dialog.getByLabel("Note").fill("Double click guard");
  const submitButton = dialog.getByRole("button", { name: "Make link" });
  await submitButton.evaluate((el) => {
    (el as HTMLButtonElement).click();
    (el as HTMLButtonElement).click();
  });
  await expect(
    page.getByRole("dialog", { name: "Copy this invite link" }),
  ).toBeVisible();
  expect(
    state.newRouteCalls.filter(
      (call) => call === "POST /api/auth/invite-links",
    ),
  ).toHaveLength(1);
});
