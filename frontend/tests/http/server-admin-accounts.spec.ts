import {
  expect,
  expectNoHorizontalScroll,
  signedInAsServerAdmin,
  test,
  type Page,
} from "./helpers/test";
import { smallTargets } from "./helpers/layout";
import { pageOf } from "../helpers/pagination";

const password = "synthetic acting password";
const officeId = "00000000-0000-4000-8000-000000000711";
const freeId = "00000000-0000-4000-8000-000000000712";

type AccountBody = Record<string, unknown> & { id: string; email: string };

function account(overrides: Partial<AccountBody>): AccountBody {
  return {
    id: freeId,
    email: "ben@example.test",
    display_name: null,
    status: "active",
    level: "free",
    license: null,
    own_organization: null,
    last_sign_in_at: null,
    ...overrides,
  };
}

const officeLicense = {
  level: "office",
  starts: "2026-12-01",
  ends: "2027-01-31",
  own_limits: { seats: 12 },
  revision: 3,
  phase: "active",
};

const NAMES = [
  "seats",
  "guests",
  "departments",
  "modules",
  "records",
  "sheets",
  "sheet_rows",
] as const;

function level(
  name: "free" | "office" | "headquarters",
  label: string,
  values: readonly (number | null)[],
  overrides: Record<string, unknown> = {},
) {
  return {
    level: name,
    name: label,
    limits: NAMES.map((limit, index) => ({
      limit,
      value: values[index],
      default_value: values[index],
      min_value: limit === "seats" ? 1 : 0,
      max_value: 1_000_000,
      can_be_unlimited: values[index] === null,
    })),
    revision: 0,
    account_count: 1,
    ...overrides,
  };
}

type Write = { method: string; path: string; body: unknown };

/** The server's accounts and levels, with every change it was sent. */
async function installAccounts(page: Page) {
  await signedInAsServerAdmin(page);
  await page.route("**/api/server/notifications/unread-count", (route) =>
    route.fulfill({ json: { unread_count: 0 } }),
  );
  const state = {
    accounts: [
      account({
        id: officeId,
        email: "ana@example.test",
        display_name: "Ana Reyes",
        level: "office",
        license: officeLicense,
        own_organization: {
          id: "00000000-0000-4000-8000-000000000721",
          name: "Reyes Trading",
          people: 9,
        },
        last_sign_in_at: "2026-12-29T03:00:00Z",
      }),
      account({}),
    ],
    levels: [
      level("free", "Free", [2, 5, 2, 5, 1000, 3, 1000], { account_count: 41 }),
      level("office", "Office", [25, 25, 10, 20, 50000, 100, 10000]),
      level("headquarters", "Headquarters", [
        100,
        null,
        null,
        null,
        null,
        null,
        50000,
      ]),
    ],
    reads: [] as string[],
    writes: [] as Write[],
    /** Answers the next change in place of the normal answer. */
    refuse: null as { status: number; code: string } | null,
  };
  await page.route("**/api/server/accounts**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET") {
      state.reads.push(url.search);
      const search = url.searchParams.get("search");
      const items = state.accounts.filter(
        (item) => !search || item.email.includes(search),
      );
      return route.fulfill({
        json: pageOf(items, { limit: 25, offset: 0, total: items.length }),
      });
    }
    state.writes.push({
      method: request.method(),
      path: url.pathname,
      body: request.postDataJSON(),
    });
    if (state.refuse) {
      const { status, code } = state.refuse;
      state.refuse = null;
      return route.fulfill({
        status,
        json: { detail: { code, message: "refused" } },
      });
    }
    if (url.pathname.endsWith("/disable"))
      return route.fulfill({
        json: { id: freeId, status: "disabled", revoked_sessions: 1 },
      });
    if (request.method() === "DELETE") return route.fulfill({ status: 204 });
    const { level: name, starts, ends, own_limits } = request.postDataJSON();
    const saved = {
      level: name,
      starts,
      ends,
      own_limits,
      revision: 1,
      phase: "active",
    };
    state.accounts = state.accounts.map((item) =>
      url.pathname.includes(item.id)
        ? { ...item, level: name, license: saved }
        : item,
    );
    return route.fulfill({ json: saved });
  });
  await page.route("**/api/server/license-levels**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET") {
      state.reads.push(`${url.pathname}${url.search}`);
      return route.fulfill({
        json: url.pathname.endsWith("/preview")
          ? { organizations_above: 2, checked: 41, more: false }
          : { items: state.levels },
      });
    }
    const body = request.postDataJSON();
    state.writes.push({ method: request.method(), path: url.pathname, body });
    return route.fulfill({
      json: level("free", "Free", [1, 5, 2, 5, 1000, 3, 1000], { revision: 1 }),
    });
  });
  return state;
}

test("the server admin finds an account, gives it a license, and sees the new level", async ({
  page,
}) => {
  const state = await installAccounts(page);
  await page.goto("/server?view=accounts");
  const table = page.getByRole("table", { name: "Accounts" });
  await expect(
    table.getByRole("row", { name: /ana@example\.test/ }),
  ).toHaveText(
    /Ana Reyes.*Office · own numbers.*Until Jan 31, 2027.*Reyes Trading.*9 people.*Active/,
  );
  await expect(
    table.getByRole("row", { name: /ben@example\.test/ }),
  ).toHaveText(/Free.*None.*Never.*Active/);

  await page.getByRole("searchbox", { name: "Search accounts" }).fill("ben");
  await expect(table.getByRole("row", { name: /ana@/ })).toHaveCount(0);
  expect(state.reads.at(-1)).toBe(
    "?limit=25&offset=0&search=ben&sort_by=created_at&sort_order=desc",
  );

  await page
    .getByRole("button", { name: "Give license for ben@example.test" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Give a license" });
  await dialog.getByLabel("First day").fill("2027-01-01");
  await dialog.getByLabel("Last day").fill("2026-12-31");
  await expect(
    dialog.getByText("The last day must be on or after the first day."),
  ).toBeVisible();
  await dialog.getByLabel("Last day").fill("2027-01-31");
  await dialog.getByRole("button", { name: "Own numbers" }).click();
  await dialog.getByLabel("People", { exact: true }).fill("30");
  await dialog.getByLabel("Your password").fill(password);

  state.refuse = { status: 403, code: "password_invalid" };
  await dialog
    .getByRole("button", { name: "Give license", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Your password is not correct.",
  );
  await expect(dialog.getByLabel("People", { exact: true })).toHaveValue("30");

  await dialog
    .getByRole("button", { name: "Give license", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(
    table.getByRole("row", { name: /ben@example\.test/ }),
  ).toHaveText(/Office · own numbers/);
  expect(state.writes.at(-1)).toEqual({
    method: "PUT",
    path: `/api/server/accounts/${freeId}/license`,
    body: {
      level: "office",
      starts: "2027-01-01",
      ends: "2027-01-31",
      own_limits: { seats: 30 },
      revision: null,
      password,
    },
  });
});

test("ending a license and disabling an account say what happens and ask the password", async ({
  page,
}) => {
  const state = await installAccounts(page);
  await page.goto("/server?view=accounts");
  const moreForAna = page.getByRole("button", {
    name: "More for ana@example.test",
  });
  await moreForAna.click();
  await page.getByRole("menuitem", { name: "End license…" }).click();
  const end = page.getByRole("dialog", { name: "End license" });
  await expect(end).toContainText(
    "ana@example.test goes back to Free at once. Nothing is deleted.",
  );
  await end.getByLabel("Your password").fill(password);
  await end.getByRole("button", { name: "End license", exact: true }).click();
  await expect(end).toHaveCount(0);
  await expect(moreForAna).toBeFocused();

  await moreForAna.click();
  await page.getByRole("menuitem", { name: "Disable account…" }).click();
  const disable = page.getByRole("dialog", { name: "Disable account" });
  await disable.getByLabel("Reason").fill("Asked by the person");
  await disable.getByLabel("Your password").fill(password);
  state.refuse = { status: 409, code: "account_owns_organization" };
  await disable
    .getByRole("button", { name: "Disable account", exact: true })
    .click();
  await expect(disable.getByRole("alert")).toContainText(
    "This account owns an open organization. Pause the organization first.",
  );
  await disable.getByRole("button", { name: "Cancel" }).click();
  await expect(disable).toHaveCount(0);
  expect(state.writes).toEqual([
    {
      method: "DELETE",
      path: `/api/server/accounts/${officeId}/license`,
      body: { revision: 3, password },
    },
    {
      method: "POST",
      path: `/api/server/accounts/${officeId}/disable`,
      body: { password, reason: "Asked by the person" },
    },
  ]);
});

test("a lower number of a level first says how many organizations go above it, and saves only then", async ({
  page,
}) => {
  const state = await installAccounts(page);
  await page.goto("/server?view=licenses");
  const table = page.getByRole("table", { name: "License levels" });
  await expect(table.getByRole("row", { name: /^People/ })).toHaveText(
    "People225100",
  );
  await expect(
    table.getByRole("row", { name: /^Accounts at this level/ }),
  ).toHaveText("Accounts at this level4111");

  await page.getByRole("button", { name: "Change Free" }).click();
  const dialog = page.getByRole("dialog", { name: "Change Free" });
  await dialog.getByLabel("People", { exact: true }).fill("1");
  await dialog.getByLabel("Your password").fill(password);
  await dialog.getByRole("button", { name: "Save numbers" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "2 organizations go above these numbers.",
  );
  expect(state.writes).toEqual([]);
  expect(state.reads.at(-1)).toBe(
    "/api/server/license-levels/free/preview?seats=1",
  );
  await dialog.getByRole("button", { name: "Save anyway" }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.writes).toEqual([
    {
      method: "PUT",
      path: "/api/server/license-levels/free",
      body: { limits: { seats: 1 }, revision: 0, password },
    },
  ]);
});

test("Accounts and Licenses fit a phone, also with a dialog open", async ({
  page,
}) => {
  await installAccounts(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/server?view=accounts");
  await expect(page.getByRole("list", { name: "Accounts" })).toContainText(
    "Reyes Trading",
  );
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page.getByRole("main"))).toEqual([]);
  await page
    .getByRole("button", { name: "Change license for ana@example.test" })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Change license" }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.keyboard.press("Escape");
  await page.goto("/server?view=licenses");
  await expect(
    page.getByRole("heading", { level: 2, name: "Headquarters" }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page.getByRole("main"))).toEqual([]);
});
