import { wireWorkspace } from "../helpers/wire";
import { smallTargets } from "./helpers/layout";
import {
  authMeBody,
  eventStreamUrl,
  expect,
  expectNoHorizontalScroll,
  isEventStream,
  signedOut,
  test,
  type Page,
} from "./helpers/test";

test.use({ trace: "off", screenshot: "off", video: "off" });

const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };

const userId = "00000000-0000-4000-8000-000000000201";
const harbor = {
  org_id: "00000000-0000-4000-8000-000000000202",
  name: "Harbor",
  slug: "harbor",
  role: "member" as const,
};
const requestOneId = "00000000-0000-4000-8000-000000000701";
const requestTwoId = "00000000-0000-4000-8000-000000000702";
const joinCode = "aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW";
const storageKey = "slateops:pending-join-code";

function cloudMe(overrides: Record<string, unknown> = {}) {
  return authMeBody({
    id: userId,
    email: "ana@example.com",
    username: "ana",
    display_name: "Ana Reyes",
    role: null,
    deployment_mode: "cloud",
    operator: false,
    can_create_organization: false,
    memberships: [],
    current_organization: null,
    ...overrides,
  });
}

function memberMe() {
  return cloudMe({
    role: "member",
    memberships: [harbor],
    current_organization: { ...harbor, access: [], owner: false },
  });
}

async function mockCloudJoinApis(
  page: Page,
  options: {
    signedIn: boolean;
    member?: boolean;
    registrationMode?: "closed" | "code" | "open";
    preview?: {
      status?: number;
      body: unknown;
    };
    join?: () => {
      status: number;
      body: unknown;
      headers?: Record<string, string>;
    };
    myRequests?: {
      id: string;
      organization_name: string;
      status: "waiting" | "declined";
      created_at: string;
    }[];
  },
) {
  let signedIn = options.signedIn;
  let approved = false;
  let opened = options.member ?? false;
  let requests = [...(options.myRequests ?? [])];
  const joinCalls: unknown[] = [];

  await page.route("**/api/**", async (route) => {
    if (isEventStream(route)) {
      return route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
        body: ": ok\n\n",
      });
    }
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/api/auth/registration") {
      return route.fulfill({
        headers: { "Cache-Control": "no-store" },
        json: {
          mode: options.registrationMode ?? "open",
          terms: null,
          support_email: null,
        },
      });
    }
    if (pathname === "/api/auth/session") {
      return route.fulfill({
        headers: { "Cache-Control": "no-store" },
        json: signedIn
          ? {
              authenticated: true,
              user_id: userId,
              organization_id: opened ? harbor.org_id : null,
              setup_required: false,
              default_organization_blocked: null,
            }
          : { authenticated: false },
      });
    }
    if (pathname === "/api/auth/refresh") {
      return route.fulfill({ status: 401, json: { detail: "Unauthorized" } });
    }
    if (pathname === "/api/auth/login" && request.method() === "POST") {
      signedIn = true;
      return route.fulfill({
        json: { authenticated: true, setup_required: false },
      });
    }
    if (pathname === "/api/auth/me") {
      if (!signedIn)
        return route.fulfill({ status: 401, json: { detail: "Unauthorized" } });
      return route.fulfill({
        headers: { "Cache-Control": "no-store" },
        json: opened
          ? memberMe()
          : cloudMe({ memberships: approved ? [harbor] : [] }),
      });
    }
    if (pathname === "/api/auth/join/preview" && request.method() === "POST") {
      const status = options.preview?.status ?? 200;
      return route.fulfill({
        status,
        headers: { "Cache-Control": "no-store" },
        json: options.preview?.body ?? {
          organization: { name: "Harbor" },
          role: "member",
          approval: true,
          state: "open",
        },
      });
    }
    if (pathname === "/api/auth/join" && request.method() === "POST") {
      joinCalls.push(request.postDataJSON());
      const reply = options.join
        ? options.join()
        : {
            status: 200,
            body: { result: "waiting", organization_id: null },
          };
      return route.fulfill({
        status: reply.status,
        headers: { "Cache-Control": "no-store", ...reply.headers },
        json: reply.body,
      });
    }
    if (
      pathname === "/api/auth/my-join-requests" &&
      request.method() === "GET"
    ) {
      return route.fulfill({
        headers: { "Cache-Control": "no-store" },
        json: { items: requests },
      });
    }
    if (
      pathname.startsWith("/api/auth/my-join-requests/") &&
      request.method() === "DELETE"
    ) {
      const id = pathname.split("/").pop();
      requests = requests.filter((item) => item.id !== id);
      return route.fulfill({ status: 204 });
    }
    if (pathname === "/api/auth/session/organization") {
      opened = true;
      return route.fulfill({
        json: memberMe(),
      });
    }
    if (pathname === "/api/workspace") {
      return route.fulfill({
        json: wireWorkspace({
          id: harbor.org_id,
          display_name: harbor.name,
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
    if (pathname.startsWith("/api/views/data-sources")) {
      return route.fulfill({
        json: {
          items: [],
          pagination: {
            limit: 1,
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

  return {
    joinCalls,
    approve: () => {
      approved = true;
      requests = [];
    },
  };
}

for (const viewport of [desktop, phone]) {
  test(`signed-in person asks to join with approval and clears the code at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const state = await mockCloudJoinApis(page, { signedIn: true });

    await page.goto(`/join#${joinCode}`);
    await expect(page).toHaveURL(/\/join$/);
    await expect(
      page.getByRole("heading", { name: "Join Harbor" }),
    ).toBeVisible();
    await expect(page.getByText("Role: Member")).toBeVisible();
    await expect(
      page.getByText("Administrators of Harbor will see your name and email."),
    ).toBeVisible();
    await expect(
      page.getByText("An administrator must approve you first."),
    ).toBeVisible();
    await expect(page.getByText("You join as ana@example.com")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Use another account" }),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);
    if (viewport.width < 600) {
      expect(await smallTargets(page.getByRole("main"))).toEqual([]);
    }

    await page.getByRole("button", { name: "Ask to join" }).click();
    await expect(
      page.getByText(
        "Your request waits for an administrator. You see nothing of Harbor before that.",
      ),
    ).toBeVisible();
    expect(state.joinCalls).toEqual([{ code: joinCode }]);
    expect(
      await page.evaluate((key) => sessionStorage.getItem(key), storageKey),
    ).toBeNull();
    await expectNoHorizontalScroll(page);
  });
}

test("joining without approval opens the organization and clears the code", async ({
  page,
}) => {
  await page.setViewportSize(desktop);
  await mockCloudJoinApis(page, {
    signedIn: true,
    preview: {
      body: {
        organization: { name: "Harbor" },
        role: "member",
        approval: false,
        state: "open",
      },
    },
    join: () => ({
      status: 200,
      body: { result: "joined", organization_id: harbor.org_id },
    }),
  });
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: userId,
        organization_id: harbor.org_id,
        setup_required: false,
        default_organization_blocked: null,
      },
    }),
  );
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: cloudMe({
        role: "member",
        memberships: [harbor],
        current_organization: { ...harbor, access: [], owner: false },
      }),
    }),
  );

  await page.goto(`/join#${joinCode}`);
  await expect(page.getByRole("button", { name: "Join" })).toBeVisible();
  await page.getByRole("button", { name: "Join" }).click();
  await expect(page).toHaveURL(/\/openview$/);
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), storageKey),
  ).toBeNull();
});

test("invalid link shows one plain screen without an organization name", async ({
  page,
}) => {
  await mockCloudJoinApis(page, {
    signedIn: true,
    preview: {
      status: 404,
      body: {
        detail: {
          code: "invite_link_invalid",
          message: "This link does not work. Ask for a new one.",
        },
      },
    },
  });

  await page.goto(`/join#${joinCode}`);
  await expect(page).toHaveURL(/\/join$/);
  await expect(
    page.getByRole("heading", { name: "This link does not work" }),
  ).toBeVisible();
  await expect(
    page.getByText("This link does not work. Ask for a new one."),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Open Slate Operations" }),
  ).toHaveAttribute("href", "/openview");
  await expect(page.getByText("Harbor")).toHaveCount(0);
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), storageKey),
  ).toBeNull();
});

test("signed-out person signs in and returns to join with the waiting code", async ({
  page,
}) => {
  await mockCloudJoinApis(page, {
    signedIn: false,
    registrationMode: "open",
  });

  await page.goto(`/join#${joinCode}`);
  await expect(page).toHaveURL(/\/join$/);
  await expect(
    page.getByRole("link", { name: "Create an account" }),
  ).toHaveAttribute("href", "/register");
  await expect(
    page.getByText("After you make your account, open this link again."),
  ).toBeVisible();

  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email or username").fill("ana@example.com");
  await page.getByLabel("Password").fill("synthetic password 123");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/\/join$/);
  await expect(page.getByText("You join as ana@example.com")).toBeVisible();
});

test("full and rate-limited answers keep the button usable and retain the code", async ({
  page,
}) => {
  let attempt = 0;
  await mockCloudJoinApis(page, {
    signedIn: true,
    preview: {
      body: {
        organization: { name: "Harbor" },
        role: "member",
        approval: false,
        state: "open",
      },
    },
    join: () => {
      attempt += 1;
      if (attempt === 1) {
        return {
          status: 409,
          body: {
            detail: {
              code: "organization_full",
              message: "This organization is full.",
            },
          },
        };
      }
      if (attempt === 2) {
        return {
          status: 429,
          headers: { "Retry-After": "120" },
          body: {
            detail: {
              code: "join_limited",
              message: "Too many tries. Wait, then try again.",
            },
          },
        };
      }
      return {
        status: 200,
        body: { result: "waiting", organization_id: null },
      };
    },
  });

  await page.goto(`/join#${joinCode}`);
  const joinButton = page.getByRole("button", { name: "Join" });
  await joinButton.click();
  await expect(page.locator('[data-slot="alert"]')).toContainText(
    "This organization is full.",
  );
  await expect(joinButton).toBeEnabled();

  await joinButton.click();
  await expect(page.locator('[data-slot="alert"]')).toContainText(
    "Too many tries. Wait 2 minutes, then try again.",
  );
  await expect(joinButton).toBeEnabled();
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), storageKey),
  ).toBe(joinCode);
});

test("no-organization gate lets a person withdraw, hide, and join with a link", async ({
  page,
}) => {
  await page.setViewportSize(desktop);
  await mockCloudJoinApis(page, {
    signedIn: true,
    myRequests: [
      {
        id: requestOneId,
        organization_name: "Northwind",
        status: "waiting",
        created_at: "2026-12-30T09:00:00Z",
      },
      {
        id: requestTwoId,
        organization_name: "Harbor",
        status: "declined",
        created_at: "2026-12-29T09:00:00Z",
      },
    ],
  });

  await page.goto("/openview");
  await expect(
    page.getByRole("heading", { name: "No organization yet" }),
  ).toBeVisible();
  await expect(
    page.getByText("Harbor did not accept your request."),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Withdraw request to Northwind" })
    .click();
  await expect(page.getByText("Northwind")).toHaveCount(0);

  await page
    .getByRole("button", { name: "Hide declined request from Harbor" })
    .click();
  await expect(
    page.getByText("Harbor did not accept your request."),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "Join with a link" }).click();
  const dialog = page.getByRole("dialog", { name: "Join with a link" });
  await dialog
    .getByLabel("Invite link or code")
    .fill(`https://app.example.com/join#${joinCode}`);
  await dialog.getByRole("button", { name: "Continue" }).click();

  await expect(page).toHaveURL(/\/join$/);
  await expect(
    page.getByRole("heading", { name: "Join Harbor" }),
  ).toBeVisible();
});

test("an approved person opens their only organization without a chooser", async ({
  page,
}) => {
  await page.setViewportSize(desktop);
  const state = await mockCloudJoinApis(page, {
    signedIn: true,
    myRequests: [
      {
        id: requestOneId,
        organization_name: "Harbor",
        status: "waiting",
        created_at: "2026-12-30T09:00:00Z",
      },
    ],
  });
  await page.goto("/openview");
  await expect(
    page.getByRole("button", { name: "Withdraw request to Harbor" }),
  ).toBeVisible();

  state.approve();
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(
    page.getByRole("button", { name: "Organization: Harbor" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Choose an organization" }),
  ).toHaveCount(0);
});

test("organization menu withdraws a request with the keyboard and stays open", async ({
  page,
}) => {
  await page.setViewportSize(desktop);
  await mockCloudJoinApis(page, {
    signedIn: true,
    member: true,
    myRequests: [
      {
        id: requestOneId,
        organization_name: "Northwind",
        status: "waiting",
        created_at: "2026-12-30T09:00:00Z",
      },
    ],
  });

  await page.goto("/openview");
  const trigger = page.getByRole("button", { name: "Organization: Harbor" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Organizations" });
  const withdraw = menu.getByRole("menuitem", {
    name: "Withdraw request to Northwind",
  });
  await expect(withdraw).toBeVisible();
  const joinWithLink = menu.getByRole("menuitem", { name: "Join with a link" });
  await page.keyboard.press("End");
  await expect(joinWithLink).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(withdraw).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(withdraw).toHaveCount(0);
  await expect(joinWithLink).toBeVisible();
});

test("on premise shows not found on join and hides join controls without requesting new routes", async ({
  page,
}) => {
  const newRouteCalls: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (
      pathname.startsWith("/api/auth/join") ||
      pathname.startsWith("/api/auth/my-join-requests")
    ) {
      newRouteCalls.push(`${request.method()} ${pathname}`);
    }
  });
  await signedOut(page);
  await page.route("**/api/auth/registration", (route) =>
    route.fulfill({ status: 404, json: { detail: "Not Found" } }),
  );
  await page.goto(`/join#${joinCode}`);
  await expect(
    page.getByRole("heading", { name: "This slate is blank." }),
  ).toBeVisible();

  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: userId,
        organization_id: null,
        setup_required: false,
        default_organization_blocked: null,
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
      }),
    }),
  );
  await page.route(eventStreamUrl, (route) =>
    route.fulfill({
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
      body: ": ok\n\n",
    }),
  );
  await page.goto("/openview");
  await expect(
    page.getByRole("heading", { name: "No organization yet" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Join with a link" }),
  ).toHaveCount(0);
  expect(newRouteCalls).toEqual([]);
});
