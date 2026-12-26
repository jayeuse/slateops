import {
  defaultOrganization,
  authMeBody,
  expect,
  heldResponse,
  test,
  type Page,
} from "./helpers/test";
import { sandboxDocumentFromDesign } from "../helpers/sandbox-fixtures";
import { initialDesign } from "../../src/components/systems/sandbox/domain/model";
import { regionalDefaults } from "./helpers/profile-api";
import { pageOf } from "../helpers/pagination";

const userId = "00000000-0000-4000-8000-000000000301";
const moduleId = "00000000-0000-4000-8000-000000000302";
const departmentId = "00000000-0000-4000-8000-000000000303";

type DataSources = "none" | "some" | "unavailable";

async function installDestination(
  page: Page,
  dataSources: DataSources,
  setupRequired = false,
  sandboxAccess = true,
  authenticated = false,
) {
  let signedIn = authenticated;
  const identity = {
    id: userId,
    default_organization_blocked: null,
    role: "admin" as "admin" | "member" | "guest",
    access: [] as {
      department_id: string;
      module_id: string | null;
      level: "manage";
    }[],
  };
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({ json: authMeBody(identity) }),
  );
  const dataSourceRequests: string[] = [];
  const removedProbes: string[] = [];
  const loginRequests: unknown[] = [];
  await page.route("**/api/auth/login", (route) => {
    signedIn = true;
    loginRequests.push(route.request().postDataJSON());
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        setup_required: setupRequired,
      }),
    });
  });
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        signedIn
          ? {
              authenticated: true,
              user_id: identity.id,
              organization_id: defaultOrganization.org_id,
              default_organization_blocked: null,
              setup_required: setupRequired,
            }
          : { authenticated: false },
      ),
    }),
  );
  await page.route("**/api/auth/refresh", (route) =>
    route.fulfill({ status: 401, json: { detail: "Unauthenticated" } }),
  );
  await page.route("**/api/views/data-sources?**", (route) => {
    dataSourceRequests.push(new URL(route.request().url()).search);
    if (dataSources === "unavailable")
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Catalog unavailable." }),
      });
    const items =
      dataSources === "some"
        ? [{ id: moduleId, name: "Equipment", department_id: departmentId }]
        : [];
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(pageOf(items, { limit: 1 })),
    });
  });

  // The removed Test list is never requested: admission is the role in
  // /api/auth/me, and the Sandbox page reads the draft itself. Record any
  // call so the destination tests prove the old probe stays dead.
  await page.route("**/api/sandbox/tests?**", (route) => {
    removedProbes.push(new URL(route.request().url()).search);
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ detail: "Not found" }),
    });
  });
  // The Sandbox page itself loads the document after navigation.
  const document = sandboxDocumentFromDesign(initialDesign);
  await page.route("**/api/sandbox/document", (route) =>
    route.fulfill(
      sandboxAccess
        ? {
            contentType: "application/json",
            body: JSON.stringify({
              document,
              revision: 1,
              contentHash: "a".repeat(64),
              byteCount: JSON.stringify(document).length,
              issues: [],
              latestPublishedVersion: null,
              publishedHash: null,
              hasUnpublishedChanges: true,
            }),
          }
        : {
            status: 403,
            contentType: "application/json",
            body: JSON.stringify({ detail: "Forbidden" }),
          },
    ),
  );
  return { dataSourceRequests, removedProbes, loginRequests, identity };
}

async function signInWith(
  page: Page,
  dataSources: DataSources,
  setupRequired = false,
  sandboxAccess = true,
  role: "admin" | "member" | "guest" = "admin",
) {
  const requests = await installDestination(
    page,
    dataSources,
    setupRequired,
    sandboxAccess,
  );
  // Sandbox admission is the role in /api/auth/me: only an administrator
  // opens it, so "without Sandbox access" is a non-admin identity.
  requests.identity.role = role;
  await page.goto("/login");
  await page
    .getByLabel("Email or username", { exact: true })
    .fill("owner@example.test");
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Sign in" }).click();
  return requests;
}

test("a first sign-in with nothing published opens the Sandbox", async ({
  page,
}) => {
  const { dataSourceRequests, removedProbes, loginRequests } = await signInWith(
    page,
    "none",
  );
  await expect(page).toHaveURL(/\/sandbox$/);
  expect(dataSourceRequests[0]).toContain("limit=1");
  // The start check sends no Test request; the Sandbox page loads the draft.
  expect(removedProbes).toEqual([]);
  // The form posts the Email and Password fields and nothing else.
  expect(loginRequests).toEqual([
    { email: "owner@example.test", password: "correct horse battery" },
  ]);
});

test("AC-U2 a person signs in with a username, sent as typed", async ({
  page,
}) => {
  const { loginRequests } = await installDestination(page, "none");
  await page.goto("/login");
  const login = page.getByLabel("Email or username", { exact: true });
  // Password managers fill it; a phone keyboard leaves the case alone.
  await expect(login).toHaveAttribute("autocomplete", "username");
  await expect(login).toHaveAttribute("autocapitalize", "none");
  await login.fill("TestAdmin");
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/sandbox$/);
  // An email field would refuse a name without "@" and send nothing.
  expect(loginRequests).toEqual([
    { email: "TestAdmin", password: "correct horse battery" },
  ]);
});

// Session cookies are shared by every tab, so a sign-in tells this browser's
// other Slate Operations tabs to recheck who is signed in.
test("a sign-in tells the browser's other tabs that the account changed", async ({
  page,
  context,
}) => {
  const listener = await context.newPage();
  await listener.goto("/openview-print.css");
  await listener.evaluate(() => {
    const seen: unknown[] = [];
    Object.assign(window, { identityMessages: seen });
    new BroadcastChannel("slateops-session").addEventListener(
      "message",
      (event) => seen.push(event.data),
    );
  });
  await signInWith(page, "none");
  await expect(page).toHaveURL(/\/sandbox$/);
  await expect
    .poll(() =>
      listener.evaluate(
        () =>
          (window as unknown as { identityMessages: unknown[] })
            .identityMessages.length,
      ),
    )
    .toBe(1);
});

test("a first sign-in without Sandbox access opens OpenView", async ({
  page,
}) => {
  await signInWith(page, "none", false, false, "member");
  await expect(page).toHaveURL(/\/openview$/);
});

test("a sign-in with published modules opens OpenView", async ({ page }) => {
  await signInWith(page, "some");
  await expect(page).toHaveURL(/\/openview$/);
});

test("a sign-in opens OpenView when the catalog check fails", async ({
  page,
}) => {
  await signInWith(page, "unavailable");
  await expect(page).toHaveURL(/\/openview$/);
});

test("a sign-in that needs account setup explains it and skips the catalog check", async ({
  page,
}) => {
  const { dataSourceRequests } = await signInWith(page, "none", true);
  await expect(
    page.getByText("Finish setup using the link in your invitation email."),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  expect(dataSourceRequests).toEqual([]);
});

// The other preferred landings, the member manager's Groups landing and the
// hidden and off-site fallbacks are rows of tests/isolated/auth/workspace-start.spec.ts.
test("preferred landing sandbox opens an admitted route without rewriting preferences", async ({
  page,
}) => {
  const fixture = await installDestination(page, "some", false, true, true);
  let writes = 0;
  await page.route("**/api/users/*/preferences", (route) => {
    if (route.request().method() !== "GET") writes += 1;
    return route.fulfill({
      json: {
        user_id: fixture.identity.id,
        theme: "light",
        appearance: {
          motion: "system",
          keyboard_shortcuts: true,
          ...regionalDefaults,
          start_page: "sandbox",
        },
      },
    });
  });
  await page.goto("/login");
  await expect(page).toHaveURL(/\/sandbox$/);
  expect(writes).toBe(0);
  // The start check sends no Test request; the Sandbox page then loads its own list.
  expect(fixture.removedProbes).toEqual([]);
});

for (const failure of [
  "sandbox-denied",
  "preference-unavailable",
  "wrong-owner",
] as const) {
  test(`preferred landing ${failure} falls back without deleting the stored choice`, async ({
    page,
  }) => {
    const fixture = await installDestination(page, "some", false, false, true);
    fixture.identity.role = "member";
    const preference = failure === "sandbox-denied" ? "sandbox" : "access";
    let writes = 0;
    await page.route("**/api/users/*/preferences", (route) => {
      if (route.request().method() !== "GET") writes += 1;
      return route.fulfill({
        status: failure === "preference-unavailable" ? 503 : 200,
        json: {
          user_id: failure === "wrong-owner" ? departmentId : userId,
          theme: "light",
          appearance: {
            motion: "system",
            keyboard_shortcuts: true,
            ...regionalDefaults,
            start_page: preference,
          },
        },
      });
    });
    await page.goto("/login");
    await expect(page).toHaveURL(/\/openview$/);
    expect(writes).toBe(0);
    // Denial is the member role now, not a refused probe.
    expect(fixture.removedProbes).toEqual([]);
  });
}

test("preferred landing refuses a held prior-account response against a fresh identity", async ({
  page,
}) => {
  const fixture = await installDestination(page, "some", false, false, true);
  const preference = heldResponse();
  await page.route("**/api/users/*/preferences", async (route) => {
    const owner = new URL(route.request().url()).pathname.split("/")[3];
    if (owner === userId) {
      preference.enter();
      await preference.released;
    }
    await route
      .fulfill({
        json: {
          user_id: owner,
          theme: "light",
          appearance: {
            motion: "system",
            keyboard_shortcuts: true,
            ...regionalDefaults,
            start_page: owner === userId ? "platform" : "automatic",
          },
        },
      })
      .catch(() => {});
  });
  try {
    await page.goto("/login");
    await preference.entered;
    fixture.identity.id = departmentId;
    preference.release();
    await expect(page).toHaveURL(/\/openview$/);
  } finally {
    preference.release();
  }
});

const loginFailures = [
  {
    label: "wrong credentials",
    status: 401,
    requestId: "01a1da34-2758-7b23-9d1b-e82349d396a7",
    message: "Wrong email, username or password.",
  },
  {
    label: "an email the server refuses as malformed",
    status: 422,
    requestId: "01a1da34-2745-7745-b02b-372a88a27619",
    message: "Wrong email, username or password.",
  },
  {
    label: "rate limit with a delay rounded up to minutes",
    status: 429,
    retryAfter: "75",
    message: "Too many attempts. Try again in 2 minutes.",
  },
  {
    label: "rate limit without a delay",
    status: 429,
    message: "Too many attempts. Try again later.",
  },
  ...["invalid", "-10", "1.5"].map((retryAfter) => ({
    label: `rate limit with invalid delay ${retryAfter}`,
    status: 429,
    retryAfter,
    message: "Too many attempts. Try again later.",
  })),
  {
    label: "unavailable sign-in",
    status: 503,
    message: "Sign-in is not available now. Try again later.",
  },
  {
    label: "blocked network",
    status: 403,
    code: "ip_not_allowed",
    message:
      "Sign-in from this network is not allowed. Contact your administrator.",
  },
  {
    label: "another forbidden response",
    status: 403,
    code: "other_denial",
    message: "Unable to sign in. Check your connection and try again.",
  },
  {
    label: "network failure",
    status: 0,
    message: "Unable to sign in. Check your connection and try again.",
  },
];

for (const failure of loginFailures) {
  test(`login explains ${failure.label} without exposing account details`, async ({
    page,
  }) => {
    await installDestination(page, "none");
    await page.route("**/api/auth/login", (route) =>
      failure.status === 0
        ? route.abort("failed")
        : route.fulfill({
            status: failure.status,
            headers: {
              ...("retryAfter" in failure &&
              typeof failure.retryAfter === "string"
                ? { "Retry-After": failure.retryAfter }
                : {}),
              // A credential failure shows no reference even when the
              // response names its request.
              ...("requestId" in failure &&
              typeof failure.requestId === "string"
                ? { "X-Request-ID": failure.requestId }
                : {}),
            },
            json: {
              detail: {
                code: "code" in failure ? failure.code : "login_failed",
                message: "Private account detail for owner@example.test",
              },
            },
          }),
    );
    await page.goto("/login");
    await page
      .getByLabel("Email or username", { exact: true })
      .fill("owner@example.test");
    await page.getByLabel("Password").fill("correct horse battery");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(
      failure.message,
    );
    await expect(
      page.getByLabel("Email or username", { exact: true }),
    ).toHaveValue("owner@example.test");
    await expect(page.getByLabel("Password")).toHaveValue(
      "correct horse battery",
    );
    await expect(
      page.getByRole("button", { name: "Sign in", exact: true }),
    ).toBeEnabled();
    await expect(page).toHaveURL(/\/login$/);
  });
}

for (const entry of ["/", "/login"] as const) {
  test(`an authenticated visitor to ${entry} waits for the session and destination with no sign-in flash`, async ({
    page,
  }) => {
    await installDestination(page, "none", false, true, true);
    const session = heldResponse();
    const destination = heldResponse();
    await page.route("**/api/auth/session", async (route) => {
      session.enter();
      await session.released;
      await route.fulfill({
        json: {
          authenticated: true,
          user_id: userId,
          organization_id: defaultOrganization.org_id,
          setup_required: false,
          default_organization_blocked: null,
        },
      });
    });
    await page.route("**/api/views/data-sources?**", async (route) => {
      destination.enter();
      await destination.released;
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(pageOf([], { limit: 1 })),
      });
    });
    try {
      await page.goto("/setup");
      await page.goto(entry);
      await expect(page.getByRole("main")).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Sign in", exact: true }),
      ).toBeHidden();
      await expect(
        page.getByRole("link", { name: "Open workspace", exact: true }),
      ).toBeHidden();
      await expect(
        page.getByRole("button", { name: "Sign in", exact: true }),
      ).toBeHidden();
      await expect(
        page.getByLabel("Email or username", { exact: true }),
      ).toBeHidden();
      await session.entered;
      session.release();
      await destination.entered;
      await expect(page).toHaveURL(entry === "/" ? /\/$/ : /\/login$/);
      await expect(
        page.getByRole("link", { name: "Sign in", exact: true }),
      ).toBeHidden();
      await expect(
        page.getByRole("button", { name: "Sign in", exact: true }),
      ).toBeHidden();
      destination.release();
      await expect(page).toHaveURL(/\/sandbox$/);
      await page.goBack();
      await expect(page).toHaveURL(/\/setup$/);
    } finally {
      session.release();
      destination.release();
    }
  });

  for (const state of ["anonymous", "unavailable"] as const) {
    test(`${entry} keeps its public actions after an ${state} session check`, async ({
      page,
    }) => {
      await installDestination(page, "none");
      if (state === "unavailable")
        await page.route("**/api/auth/session", (route) =>
          route.fulfill({ status: 503, json: { detail: "Unavailable" } }),
        );
      await page.goto(entry);
      await expect(page).toHaveURL(entry === "/" ? /\/$/ : /\/login$/);
      if (entry === "/") {
        await expect(
          page.getByRole("link", { name: "Sign in", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Open workspace", exact: true }),
        ).toBeVisible();
      } else {
        await expect(
          page.getByLabel("Email or username", { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Sign in", exact: true }),
        ).toBeEnabled();
      }
    });
  }
}
