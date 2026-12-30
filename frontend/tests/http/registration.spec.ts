import {
  expect,
  expectNoHorizontalScroll,
  heldResponse,
  signedOut,
  test,
  type Page,
} from "./helpers/test";

test.use({ trace: "off", screenshot: "off", video: "off" });

const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };

const codeConfig = {
  mode: "code",
  terms: { url: "https://example.com/terms", version: "2027-01" },
  support_email: "help@example.com",
};

async function mockRegistration(
  page: Page,
  config: () => unknown = () => codeConfig,
) {
  await signedOut(page);
  await page.route("**/api/auth/registration", (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        headers: { "Cache-Control": "no-store" },
        json: config(),
      });
    }
    return route.fallback();
  });
}

for (const viewport of [desktop, phone]) {
  test(`sign-in shows the create account link without shifting and registers with a code at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const held = heldResponse();
    await signedOut(page);
    let submitCount = 0;
    const bodies: unknown[] = [];
    await page.route("**/api/auth/registration", async (route) => {
      if (route.request().method() === "GET") {
        held.enter();
        await held.released;
        return route.fulfill({
          headers: { "Cache-Control": "no-store" },
          json: codeConfig,
        });
      }
      submitCount += 1;
      bodies.push(route.request().postDataJSON());
      if (submitCount === 1) {
        return route.fulfill({
          status: 403,
          json: {
            detail: {
              code: "registration_code_invalid",
              message: "This code does not work.",
            },
          },
        });
      }
      return route.fulfill({
        status: 202,
        headers: { "Cache-Control": "no-store" },
        json: { status: "accepted" },
      });
    });

    await page.goto("/login");
    const signInButton = page.getByRole("button", { name: "Sign in" });
    await expect(signInButton).toBeVisible();
    await held.entered;
    const guideLink = page.getByRole("link", { name: "Read the setup guide" });
    await expect(guideLink).toBeVisible();
    const before = await signInButton.boundingBox();
    held.release();
    const createLink = page.getByRole("link", { name: "Create an account" });
    await expect(createLink).toBeVisible();
    await expect(guideLink).toHaveCount(0);
    const after = await signInButton.boundingBox();
    expect(before).not.toBeNull();
    expect(after).not.toBeNull();
    expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1);
    await expectNoHorizontalScroll(page);

    await createLink.click();
    await expect(page).toHaveURL(/\/register$/);
    await expect(
      page.getByRole("heading", { name: "Create an account" }),
    ).toBeVisible();
    await expect(
      page.getByText("You get the code from Slate Operations."),
    ).toBeVisible();
    const termsLink = page.getByRole("link", { name: "Read the terms" });
    await expect(termsLink).toHaveAttribute(
      "href",
      "https://example.com/terms",
    );
    await expect(termsLink).toHaveAttribute("target", "_blank");
    await expectNoHorizontalScroll(page);

    await page.getByLabel("Email").fill("ana@example.com");
    await page.getByLabel("Your name").fill("Ana Reyes");
    const codeInput = page.getByLabel("Code");
    await codeInput.fill("WRONG-CODE");
    await page.getByRole("checkbox", { name: "I accept the terms" }).check();

    await page.getByRole("button", { name: "Create account" }).click();
    // Only the field says it, and names it for the code input.
    await expect(page.getByText("This code does not work.")).toHaveCount(1);
    await expect(codeInput).toHaveAccessibleDescription(
      /This code does not work\./,
    );
    await expect(codeInput).toBeFocused();
    await expect(page.getByLabel("Email")).toHaveValue("ana@example.com");
    await expect(page.getByLabel("Your name")).toHaveValue("Ana Reyes");
    await expect(codeInput).toHaveValue("WRONG-CODE");

    await codeInput.fill("ABCD-EFGH-JKLM");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(
      page.getByRole("heading", { name: "Check your email" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Open the link in the email to choose your password. The link works for 24 hours.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/login",
    );
    await expect(
      page.getByRole("link", { name: "recover your password" }),
    ).toHaveAttribute("href", "/auth/recovery");
    await expect(page).toHaveURL(/\/register$/);
    // The browser keeps nothing that the person typed.
    const stored = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
    );
    expect(stored).not.toMatch(/ana|reyes|code|abcd/i);
    expect(bodies).toEqual([
      {
        email: "ana@example.com",
        name: "Ana Reyes",
        code: "WRONG-CODE",
        terms_version: "2027-01",
      },
      {
        email: "ana@example.com",
        name: "Ana Reyes",
        code: "ABCD-EFGH-JKLM",
        terms_version: "2027-01",
      },
    ]);
    await expectNoHorizontalScroll(page);

    await page.getByRole("button", { name: "Use another email" }).click();
    await expect(page.getByLabel("Email")).toHaveValue("");
  });
}

test("closed registration shows the closed message and a link to sign in", async ({
  page,
}) => {
  await mockRegistration(page, () => ({
    mode: "closed",
    terms: null,
    support_email: "help@example.com",
  }));
  await page.goto("/register");
  await expect(
    page.getByRole("heading", { name: "Registration is closed." }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Ask an administrator of your organization for an invitation.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute(
    "href",
    "/login",
  );
  await expect(
    page.getByRole("button", { name: "Create account" }),
  ).toHaveCount(0);
});

test("terms changed reloads the latest terms and unchecks acceptance while keeping typed values", async ({
  page,
}) => {
  let version = "2027-01";
  await mockRegistration(page, () => ({
    mode: "open",
    terms: { url: `https://example.com/terms/${version}`, version },
    support_email: null,
  }));
  await page.route("**/api/auth/registration", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    version = "2027-02";
    return route.fulfill({
      status: 409,
      json: {
        detail: {
          code: "terms_changed",
          message: "The terms changed. Read them and try again.",
        },
      },
    });
  });

  await page.goto("/register");
  await page.getByLabel("Email").fill("ben@example.com");
  await page.getByLabel("Your name").fill("Ben Cruz");
  const termsCheckbox = page.getByRole("checkbox", {
    name: "I accept the terms",
  });
  await termsCheckbox.check();
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.locator('[data-slot="alert"]')).toContainText(
    "The terms changed. Read the terms again, accept them, and try again.",
  );
  await expect(termsCheckbox).not.toBeChecked();
  await expect(termsCheckbox).toBeFocused();
  await expect(
    page.getByRole("link", { name: "Read the terms" }),
  ).toHaveAttribute("href", "https://example.com/terms/2027-02");
  await expect(page.getByLabel("Email")).toHaveValue("ben@example.com");
  await expect(page.getByLabel("Your name")).toHaveValue("Ben Cruz");
});

test("terms changed shows the error state with retry when reloading terms fails", async ({
  page,
}) => {
  let failNextGet = false;
  let version = "2027-01";
  await signedOut(page);
  await page.route("**/api/auth/registration", (route) => {
    if (route.request().method() === "GET") {
      if (failNextGet) {
        failNextGet = false;
        return route.fulfill({ status: 500, json: { detail: "Server error" } });
      }
      return route.fulfill({
        headers: { "Cache-Control": "no-store" },
        json: {
          mode: "open",
          terms: { url: `https://example.com/terms/${version}`, version },
          support_email: null,
        },
      });
    }
    failNextGet = true;
    version = "2027-02";
    return route.fulfill({
      status: 409,
      json: {
        detail: {
          code: "terms_changed",
          message: "The terms changed. Read them and try again.",
        },
      },
    });
  });

  await page.goto("/register");
  await page.getByLabel("Email").fill("ben@example.com");
  await page.getByLabel("Your name").fill("Ben Cruz");
  await page.getByRole("checkbox", { name: "I accept the terms" }).check();
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(
    page.getByText("Registration could not be loaded."),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Read the terms" })).toHaveCount(
    0,
  );

  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("link", { name: "Read the terms" }),
  ).toHaveAttribute("href", "https://example.com/terms/2027-02");
  await expect(
    page.getByRole("checkbox", { name: "I accept the terms" }),
  ).not.toBeChecked();
  await expect(page.getByLabel("Email")).toHaveValue("ben@example.com");
  await expect(page.getByLabel("Your name")).toHaveValue("Ben Cruz");
});

test("too many tries shows the wait time in minutes from Retry-After", async ({
  page,
}) => {
  await mockRegistration(page, () => ({
    mode: "open",
    terms: null,
    support_email: null,
  }));
  await page.route("**/api/auth/registration", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({
      status: 429,
      headers: { "Retry-After": "120" },
      json: {
        detail: {
          code: "registration_limited",
          message: "Too many tries. Wait, then try again.",
        },
      },
    });
  });

  await page.goto("/register");
  await page.getByLabel("Email").fill("ben@example.com");
  await page.getByLabel("Your name").fill("Ben Cruz");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.locator('[data-slot="alert"]')).toContainText(
    "Too many tries. Wait 2 minutes, then try again.",
  );
  await expect(page.getByLabel("Email")).toHaveValue("ben@example.com");
});

test("on premise shows not found on register and keeps sign-in without a registration link", async ({
  page,
}) => {
  await signedOut(page);
  await page.route("**/api/auth/registration", (route) =>
    route.fulfill({ status: 404, json: { detail: "Not Found" } }),
  );
  await page.goto("/register");
  await expect(
    page.getByRole("heading", { name: "This slate is blank." }),
  ).toBeVisible();

  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Create an account" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Read the setup guide" }),
  ).toHaveAttribute("href", "/setup");
});
