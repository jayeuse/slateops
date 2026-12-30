import {
  defaultOrganization,
  authMeBody,
  expect,
  expectNoHorizontalScroll,
  heldResponse,
  settleReact,
  signedOut,
  test,
} from "./helpers/test";

test.use({ trace: "off", screenshot: "off", video: "off" });

// Account setup and recovery are for signed-out people.
test.beforeEach(async ({ page }) => {
  await signedOut(page);
});

// A setup page without a usable invitation fragment, including an old
// temporary-password URL, cannot start account setup.
for (const entry of ["/auth/setup", "/auth/setup?temporary=1"] as const) {
  test(`setup at ${entry} without an invitation link explains how to recover`, async ({
    page,
  }) => {
    await page.goto(entry);
    await expect(page).toHaveURL(/\/auth\/setup$/);
    const alert = page
      .getByRole("alert")
      .filter({ hasText: "This link is invalid or incomplete." });
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText(
      "This link is invalid or incomplete. Start again or ask for a new invitation.",
    );
    await expect(
      page.getByRole("link", { name: "Return to sign in" }),
    ).toHaveAttribute("href", "/login");
    await expect(page.getByLabel("Temporary password")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Set password" }),
    ).toBeDisabled();
  });
}

test("invitation setup clears the fragment and waits for explicit submission", async ({
  page,
}) => {
  const requests: unknown[] = [];
  await page.route("**/api/auth/invitations/complete", async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.goto("/auth/setup#token_hash=invite-proof&type=invite");
  await expect(page).toHaveURL(/\/auth\/setup$/);
  await expect(page.getByLabel("Password", { exact: true })).toBeEnabled();
  expect(requests).toHaveLength(0);
  // AC-I1: the line under the headline says what the password is for; the
  // link alone cannot name the person before it is used.
  await expect(
    page.getByRole("heading", { name: "Choose your password" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Enter a password to finish setting up your Slate Operations account.",
      {
        exact: true,
      },
    ),
  ).toBeVisible();

  await page
    .getByLabel("Password", { exact: true })
    .fill("a long invited password");
  await page.getByLabel("Confirm password").fill("a long invited password");
  await page.getByRole("button", { name: "Set password" }).click();
  // D1 (REQ-0024 addition 5): the sign-in page says which names to use.
  await expect(page).toHaveURL(/\/login\?completed=invitation$/);
  await expect(page.getByRole("status")).toHaveText(
    "Your password is set. Sign in with your email or username.",
  );
  expect(requests).toEqual([
    { token_hash: "invite-proof", password: "a long invited password" },
  ]);
});

test("a new invitation link clears an expired-link failure before retry", async ({
  page,
}) => {
  const submittedTokens: string[] = [];
  await page.route("**/api/auth/invitations/complete", async (route) => {
    const body = route.request().postDataJSON() as { token_hash: string };
    submittedTokens.push(body.token_hash);
    await route.fulfill({ status: body.token_hash === "expired" ? 401 : 204 });
  });
  await page.goto("/auth/setup#token_hash=expired&type=invite");
  await page
    .getByLabel("Password", { exact: true })
    .fill("first password choice");
  await page.getByLabel("Confirm password").fill("first password choice");
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "This link has expired." }),
  ).toContainText("expired");
  await expect(
    page.getByRole("button", { name: "Set password" }),
  ).toBeDisabled();

  await page.goto("/auth/setup#token_hash=fresh&type=invite");
  await expect(page).toHaveURL(/\/auth\/setup$/);
  await expect(
    page.getByRole("alert").filter({ hasText: "This link has expired." }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  await expect(
    page.getByRole("button", { name: "Set password" }),
  ).toBeEnabled();
  await page
    .getByLabel("Password", { exact: true })
    .fill("fresh password choice");
  await page.getByLabel("Confirm password").fill("fresh password choice");
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page).toHaveURL(/\/login\?completed=invitation$/);
  expect(submittedTokens).toEqual(["expired", "fresh"]);
});

test("an old invitation response cannot replace a newer link", async ({
  page,
}) => {
  const oldResponse = heldResponse();
  const submittedTokens: string[] = [];
  await page.route("**/api/auth/invitations/complete", async (route) => {
    const body = route.request().postDataJSON() as { token_hash: string };
    submittedTokens.push(body.token_hash);
    if (body.token_hash === "old") {
      oldResponse.enter();
      await oldResponse.released;
    }
    await route.fulfill({ status: 204 });
  });
  try {
    await page.goto("/auth/setup#token_hash=old&type=invite");
    await page
      .getByLabel("Password", { exact: true })
      .fill("first password choice");
    await page.getByLabel("Confirm password").fill("first password choice");
    await page.getByRole("button", { name: "Set password" }).click();
    await oldResponse.entered;
    await page.goto("/auth/setup#token_hash=new&type=invite");
    await expect(page).toHaveURL(/\/auth\/setup$/);
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
    await expect(
      page.getByRole("button", { name: "Set password" }),
    ).toBeEnabled();
    // Deliver the old response and let React commit whatever it schedules
    // before checking that the newer link still owns the page.
    const oldDelivered = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/auth/invitations/complete") &&
        (response.request().postDataJSON() as { token_hash: string })
          .token_hash === "old",
    );
    oldResponse.release();
    await oldDelivered;
    await settleReact(page, 3);
    await expect(page).toHaveURL(/\/auth\/setup$/);
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
    await page
      .getByLabel("Password", { exact: true })
      .fill("second password choice");
    await page.getByLabel("Confirm password").fill("second password choice");
    await page.getByRole("button", { name: "Set password" }).click();
    await expect(page).toHaveURL(/\/login\?completed=invitation$/);
    expect(submittedTokens).toEqual(["old", "new"]);
  } finally {
    oldResponse.release();
  }
});

test("recovery requests email and confirms a fragment only on submission", async ({
  page,
}) => {
  const requests: unknown[] = [];
  await page.route("**/api/auth/recovery/request", async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.goto("/auth/recovery");
  await page.getByLabel("Email", { exact: true }).fill("member@example.test");
  await page.getByRole("button", { name: "Request recovery" }).click();
  await expect(page.getByRole("status")).toContainText("recovery instructions");
  expect(requests).toEqual([{ email: "member@example.test" }]);

  const completions: unknown[] = [];
  await page.route("**/api/auth/recovery/complete", async (route) => {
    completions.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.goto("/auth/recovery#token_hash=recovery-proof&type=recovery");
  await expect(page).toHaveURL(/\/auth\/recovery$/);
  await expect(page.getByLabel("New password", { exact: true })).toBeEnabled();
  expect(completions).toHaveLength(0);
  await page
    .getByLabel("New password", { exact: true })
    .fill("a long recovery password");
  await page
    .getByLabel("Confirm new password")
    .fill("a long recovery password");
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page).toHaveURL(/\/login\?completed=password$/);
  await expect(
    page.getByRole("status").filter({ hasText: "Password set. Sign in." }),
  ).toBeVisible();
  expect(completions).toEqual([
    { token_hash: "recovery-proof", password: "a long recovery password" },
  ]);
});

test("cloud recovery lists the rules at the new password and refuses a breaking one", async ({
  page,
}) => {
  let ruleReads = 0;
  await page.route("**/api/auth/password-rules", (route) => {
    ruleReads += 1;
    return route.fulfill({
      json: { min_length: 12, max_length: 128, mixed_case: true, number: true },
    });
  });
  const completions: unknown[] = [];
  await page.route("**/api/auth/recovery/complete", async (route) => {
    completions.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.goto("/auth/recovery");
  await expect(
    page.getByRole("button", { name: "Request recovery" }),
  ).toBeEnabled();
  // No password field yet, so nothing asks for its rules.
  expect(ruleReads).toBe(0);

  await page.goto("/auth/recovery#token_hash=recovery-cloud&type=recovery");
  const password = page.getByLabel("New password", { exact: true });
  const confirmation = page.getByLabel("Confirm new password");
  await expect(
    page.locator("#password-requirements").getByRole("listitem"),
  ).toHaveText([
    "12 characters or more: Not met yet",
    "A capital and a small letter: Not met yet",
    "A number: Not met yet",
  ]);
  await password.fill("a long lowercase password");
  await confirmation.fill("a long lowercase password");
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(
    page.getByText("Use a capital and a small letter, and a number.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(password).toBeFocused();
  expect(completions).toEqual([]);

  await password.fill("A capital pass word 1");
  await confirmation.fill("A capital pass word 1");
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page).toHaveURL(/\/login\?completed=password$/);
  expect(completions).toEqual([
    { token_hash: "recovery-cloud", password: "A capital pass word 1" },
  ]);
});

test("recovery without the cloud's rules keeps the length limits of the field", async ({
  page,
}) => {
  await page.goto("/auth/recovery#token_hash=recovery-pc&type=recovery");
  const password = page.getByLabel("New password", { exact: true });
  await expect(password).toHaveAttribute("minlength", "12");
  await expect(password).toHaveAttribute("maxlength", "128");
  await expect(
    page.getByText("Use 12 to 128 characters and avoid a common password.", {
      exact: true,
    }),
  ).toBeVisible();
});

// Keep the original member/no-access tuple separate from administrator landings.
test("login accepts email and does not send a username field", async ({
  page,
}) => {
  let authenticated = false;
  const requests: unknown[] = [];
  await page.route("**/api/auth/login", async (route) => {
    authenticated = true;
    requests.push(route.request().postDataJSON());
    await route.fulfill({
      json: { authenticated: true, setup_required: false },
    });
  });
  await page.route("**/api/auth/session", async (route) => {
    await route.fulfill({
      json: authenticated
        ? {
            authenticated: true,
            user_id: "2cb24e31-8b78-4ec2-b33a-807a14b1f9e8",
            organization_id: defaultOrganization.org_id,
            default_organization_blocked: null,
            setup_required: false,
          }
        : { authenticated: false },
    });
  });
  await page.route("**/api/auth/refresh", (route) =>
    route.fulfill({ status: 401, json: { detail: "Unauthenticated" } }),
  );
  await page.route("**/api/auth/me", async (route) => {
    await route.fulfill({
      json: authMeBody({
        id: "2cb24e31-8b78-4ec2-b33a-807a14b1f9e8",
        role: "member",
        access: [],
        default_organization_blocked: null,
      }),
    });
  });
  await page.goto("/login");
  await page
    .getByLabel("Email or username", { exact: true })
    .fill("member@example.test");
  await page.getByLabel("Password").fill("a long login password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/openview$/);
  expect(requests).toEqual([
    { email: "member@example.test", password: "a long login password" },
  ]);
});

test("cloud setup lists the rules, refuses a breaking password, and accepts a valid one at 390 px", async ({
  page,
}) => {
  await page.route("**/api/auth/password-rules", (route) =>
    route.fulfill({
      headers: { "Cache-Control": "no-store" },
      json: { min_length: 12, max_length: 128, mixed_case: true, number: true },
    }),
  );
  const requests: unknown[] = [];
  await page.route("**/api/auth/invitations/complete", async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/auth/setup#token_hash=invite-cloud&type=invite");
  const password = page.getByLabel("Password", { exact: true });
  const confirmation = page.getByLabel("Confirm password", { exact: true });
  const rules = page.locator("#password-rules");
  await expect(rules.getByRole("listitem")).toHaveText([
    "12 characters or more: Not met yet",
    "A capital and a small letter: Not met yet",
    "A number: Not met yet",
  ]);
  await expect(password).toHaveAttribute("aria-describedby", "password-rules");
  await expectNoHorizontalScroll(page);
  for (const control of [
    password,
    page.getByRole("button", { name: "Set password" }),
  ]) {
    const box = await control.boundingBox();
    if (!box) throw new Error("setup control missing");
    expect(box.height).toBeGreaterThanOrEqual(44);
  }

  await password.fill("a long lowercase password");
  await expect(rules.getByRole("listitem")).toHaveText([
    "12 characters or more: Met",
    "A capital and a small letter: Not met yet",
    "A number: Not met yet",
  ]);
  await confirmation.fill("a long lowercase password");
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(
    page.getByRole("alert").filter({
      hasText: "Use a capital and a small letter, and a number.",
    }),
  ).toBeVisible();
  await expect(password).toHaveAttribute(
    "aria-describedby",
    "password-rules password-error",
  );
  await expect(password).toBeFocused();
  expect(requests).toEqual([]);

  const accepted = "A capital pass word 1";
  await password.fill(accepted);
  await expect(rules.getByRole("listitem")).toHaveText([
    "12 characters or more: Met",
    "A capital and a small letter: Met",
    "A number: Met",
  ]);
  await confirmation.fill(accepted);
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page).toHaveURL(/\/login\?completed=invitation$/);
  expect(requests).toEqual([
    { token_hash: "invite-cloud", password: accepted },
  ]);
});

test("setup keeps its present text and behavior when the rules route answers 404", async ({
  page,
}) => {
  await page.route("**/api/auth/password-rules", (route) =>
    route.fulfill({ status: 404, json: { detail: "Not Found" } }),
  );
  const requests: unknown[] = [];
  await page.route("**/api/auth/invitations/complete", async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.goto("/auth/setup#token_hash=invite-on-premise&type=invite");
  const password = page.getByLabel("Password", { exact: true });
  await expect(password).toBeEnabled();
  await expect(password).toHaveAttribute("minlength", "12");
  await expect(password).not.toHaveAttribute("maxlength");
  await expect(password).not.toHaveAttribute("aria-describedby");
  await expect(page.locator("#password-rules")).toHaveCount(0);
  await expect(page.getByText("characters or more")).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await password.fill("all lowercase password");
  await page.getByLabel("Confirm password").fill("all lowercase password");
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page).toHaveURL(/\/login\?completed=invitation$/);
  expect(requests).toEqual([
    { token_hash: "invite-on-premise", password: "all lowercase password" },
  ]);
});

test("a slow rules read never blocks setup or shows an error", async ({
  page,
}) => {
  const rulesRead = heldResponse();
  let rulesHits = 0;
  await page.route("**/api/auth/password-rules", async (route) => {
    rulesHits += 1;
    rulesRead.enter();
    await rulesRead.released;
    await route
      .fulfill({ status: 404, json: { detail: "Not Found" } })
      .catch(() => {});
  });
  try {
    const requests: unknown[] = [];
    await page.route("**/api/auth/invitations/complete", async (route) => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({ status: 204 });
    });
    await page.goto("/auth/setup#token_hash=invite-slow&type=invite");
    const password = page.getByLabel("Password", { exact: true });
    await expect(password).toBeEnabled();
    await rulesRead.entered;
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
    await password.fill("a long invited password");
    await page.getByLabel("Confirm password").fill("a long invited password");
    await page.getByRole("button", { name: "Set password" }).click();
    await expect(page).toHaveURL(/\/login\?completed=invitation$/);
    expect(rulesHits).toBe(1);
    expect(requests).toEqual([
      { token_hash: "invite-slow", password: "a long invited password" },
    ]);
  } finally {
    rulesRead.release();
  }
});
