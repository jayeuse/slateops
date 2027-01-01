import {
  expect,
  expectNoHorizontalScroll,
  signedInAsServerAdmin,
  test,
  type Page,
} from "./helpers/test";
import {
  installProfileApi,
  profileSelf,
  profileUserA,
} from "./helpers/profile-api";
import { mockMfa } from "./helpers/mfa";

// Plan in Account settings (docs/specs/cloud-accounts.md, P8), cloud only.
// The words of each phase are owned by tests/isolated/shell/account-plan.spec.ts.

const office = {
  level: "office",
  name: "Office",
  phase: "active",
  starts: "2026-12-01",
  ends: "2027-01-31",
  grace_ends: "2027-02-14",
  warning_ends: "2027-03-16",
  features: ["opencomms"],
  limits: [
    { limit: "seats", allowed: 25, used: 25 },
    { limit: "records", allowed: null, used: 1234 },
  ],
  own_organization: {
    id: "00000000-0000-4000-8000-000000000701",
    name: "Northstar",
  },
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
    {
      level: "office",
      name: "Office",
      monthly_usd: 59,
      yearly_usd: 590,
      seats: 25,
      guests: 50,
    },
  ],
};

async function openSettings(
  page: Page,
  mode: "cloud" | "on_premise",
  path: string,
) {
  await installProfileApi(page, { role: "member" });
  await mockMfa(page);
  await page.route("**/api/auth/sessions", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: { ...profileSelf(profileUserA, "member"), deployment_mode: mode },
    }),
  );
  await page.goto(path);
}

const planSection = (page: Page) =>
  page.getByRole("region", { name: "Plan", exact: true });

test("Plan shows the level, the last day and the organization it counts in, and its limits and prices", async ({
  page,
}) => {
  await page.route("**/api/auth/me/plan", (route) =>
    route.fulfill({ json: office }),
  );
  await openSettings(page, "cloud", "/settings#plan");
  const section = planSection(page);
  await expect(section).toContainText("Office, until Jan 31, 2027");
  await expect(section.getByText("Northstar", { exact: true })).toBeVisible();
  await expect(
    section.getByRole("heading", { name: "Plan", exact: true }),
  ).toBeFocused();

  const opener = section.getByRole("button", { name: "Limits and prices…" });
  await opener.click();
  const dialog = page.getByRole("dialog", {
    name: "Limits and prices",
    exact: true,
  });
  await expect(
    dialog.getByRole("row", { name: /People \(administrators and members\)/ }),
  ).toContainText(/full\s*25\s*25/);
  await expect(
    dialog.getByRole("row", { name: /Records in a module/ }),
  ).toContainText(/1,234\s*No limit/);
  await expect(
    dialog.getByText("$59 a month or $590 a year · 25 people", {
      exact: true,
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("Plan without an own organization explains where a plan counts, and a failed read can be tried again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let attempts = 0;
  await page.route("**/api/auth/me/plan", (route) => {
    attempts += 1;
    return attempts === 1
      ? route.fulfill({ status: 503, json: { detail: "Unavailable" } })
      : route.fulfill({
          json: {
            ...office,
            level: "free",
            name: "Free",
            phase: "none",
            starts: null,
            ends: null,
            grace_ends: null,
            warning_ends: null,
            limits: [{ limit: "seats", allowed: 2, used: null }],
            own_organization: null,
          },
        });
  });
  await openSettings(page, "cloud", "/settings");
  const section = planSection(page);
  await expect(section).toContainText("Your plan could not be loaded.");
  await section.getByRole("button", { name: /^Try again/ }).click();
  await expect(section.getByText("Free", { exact: true })).toBeVisible();
  await expect(section).toContainText(
    "You do not own an organization. A plan counts only in the organization that you own.",
  );
  await expectNoHorizontalScroll(page);
  await section.getByRole("button", { name: "Limits and prices…" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Limits and prices",
    exact: true,
  });
  await expect(
    dialog.getByRole("columnheader", { name: "In use" }),
  ).toHaveCount(0);
  await expectNoHorizontalScroll(page);
});

test("an installation at a customer and the server admin have no Plan section and never ask for a plan", async ({
  page,
}) => {
  const reads: string[] = [];
  await page.route("**/api/auth/me/plan", (route) => {
    reads.push(route.request().url());
    return route.fulfill({ status: 404, json: { detail: "Not Found" } });
  });
  await openSettings(page, "on_premise", "/settings");
  await expect(
    page.getByRole("heading", { name: "Sign-in", exact: true }),
  ).toBeVisible();
  await expect(planSection(page)).toHaveCount(0);

  await signedInAsServerAdmin(page);
  await page.goto("/settings");
  await expect(
    page.getByRole("group", { name: "Session rules", exact: true }),
  ).toBeVisible();
  await expect(planSection(page)).toHaveCount(0);
  expect(reads).toEqual([]);
});
