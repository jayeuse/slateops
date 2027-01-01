import { expect, signedOut, test } from "./helpers/test";

// docs/specs/ux-friction-pass.md DR-13.5: the landing page speaks to staff;
// the installer guide stays one link away on the sign-in page only. The
// words are docs/specs/signed-out-pages.md SO-H7 and SO-H9 (Human Owner,
// 2026-11-14): one invitation line, and the steps Draw, Test, Work.
test("UF-C13.4 the landing page says staff join by invitation, and only sign-in links the setup guide", async ({
  page,
}) => {
  await signedOut(page);
  await page.goto("/");
  await expect(
    page.getByText("Staff join by invitation from their administrator.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").getByRole("heading", { level: 3 }),
  ).toHaveText(["Draw", "Test", "Work"]);
  await expect(page.getByText(/outside the browser/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: /setup guide/i })).toHaveCount(0);
  await expect(page.getByText(/First deployment/)).toHaveCount(0);
  await expect(page.locator('a[href="/setup"]')).toHaveCount(0);

  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  const guide = page.getByRole("link", {
    name: "Read the setup guide",
    exact: true,
  });
  await expect(guide).toHaveAttribute("href", "/setup");
  await expect(guide.locator("..")).toContainText("First deployment?");
});

test("landing page shows Create an account when cloud registration is open", async ({
  page,
}) => {
  await signedOut(page);
  await page.route("**/api/auth/registration", (route) =>
    route.fulfill({
      status: 200,
      json: {
        mode: "open",
        terms: { url: "https://example.com/terms", version: "2027-01" },
        support_email: "support@example.com",
      },
    }),
  );
  await page.goto("/");
  const register = page.getByRole("link", {
    name: "Create an account",
    exact: true,
  });
  await expect(register).toBeVisible();
  await expect(register).toHaveAttribute("href", "/register");
  await expect(
    page.getByText("Staff join by invitation from their administrator."),
  ).toHaveCount(0);
});
