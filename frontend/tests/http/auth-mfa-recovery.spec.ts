import {
  expect,
  recheckSession,
  signedInAs,
  signedOut,
  test,
  authMeBody,
  defaultOrganization,
  type Page,
} from "./helpers/test";
import { documentScrolls, smallTargets } from "./helpers/layout";
import {
  installOpenViewEventSource,
  sendOpenViewEvent,
} from "./helpers/openview-event-source";
import { concealMfaTestCredentials, mockMfa, mfaUserA } from "./helpers/mfa";
import { installProfileApi, profileUserA } from "./helpers/profile-api";
import { pageOf } from "../helpers/pagination";

test.use({ trace: "off", screenshot: "off", video: "off" });
test.afterEach(async ({ page }) => {
  await concealMfaTestCredentials(page);
});

const recoveryCodes = Array.from(
  { length: 10 },
  (_, index) => `ABCD${"23456789AB"[index]}-EFGH${"23456789AB"[index]}`,
);
const readyAt = "2026-10-08T08:30:00Z";
const alert = (page: Page) => page.locator('[data-slot="alert"]');

function watchBrowserLeaks(page: Page) {
  const consoleMessages: string[] = [];
  page.on("console", (msg) => consoleMessages.push(msg.text()));
  return {
    async expectClean(secrets: string[]) {
      const state = await page.evaluate(() => ({
        href: window.location.href,
        local: Object.entries(window.localStorage),
        session: Object.entries(window.sessionStorage),
      }));
      const haystack = JSON.stringify({
        href: state.href,
        local: state.local,
        session: state.session,
        consoleMessages,
      });
      for (const secret of secrets) {
        expect(haystack).not.toContain(secret);
      }
    },
  };
}

test("first device in the gate shows ten recovery codes once on desktop and phone", async ({
  page,
}) => {
  const leaks = watchBrowserLeaks(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const mfa = await mockMfa(page, { required: true });
  await page.route("**/api/auth/mfa", (route) => {
    const actor = mfa.actors.get(mfaUserA)!;
    const hasVerified = actor.factors.some((f) => f.status === "verified");
    return route.fulfill({
      json: {
        user_id: mfaUserA,
        assurance_level: actor.assurance,
        required: true,
        policy_required: true,
        required_since: null,
        enrollment_deadline: null,
        factors: actor.factors,
        recovery_codes_left: hasVerified ? 10 : null,
        recovery: null,
      },
    });
  });
  await page.route("**/api/auth/mfa/factors/*/verification", (route) => {
    const actor = mfa.actors.get(mfaUserA)!;
    const factor = actor.factors.at(-1);
    if (factor) factor.status = "verified";
    actor.assurance = "aal2";
    return route.fulfill({
      json: {
        verified: true,
        access_token: null,
        recovery_codes: recoveryCodes,
      },
    });
  });

  await page.goto("/platform?section=search");
  const gate = page.getByRole("region", {
    name: "Two-step verification",
    exact: true,
  });
  await gate
    .getByRole("button", { name: "Set up authenticator", exact: true })
    .click();
  await gate.getByLabel("Verification code", { exact: true }).fill("123456");
  await gate.getByRole("button", { name: "Verify code", exact: true }).click();

  await expect(
    gate.getByRole("heading", {
      name: "Save your recovery codes",
      exact: true,
    }),
  ).toBeVisible();
  await expect(gate).toContainText(
    "Each code works one time. Use one when you lose your device.",
  );
  const codeList = gate.getByRole("list", {
    name: "Recovery codes",
    exact: true,
  });
  await expect(codeList.getByRole("listitem")).toHaveCount(10);
  const phoneColumns = await codeList.evaluate(
    (node) => getComputedStyle(node).gridTemplateColumns.split(" ").length,
  );
  expect(phoneColumns).toBe(1);
  expect((await documentScrolls(page)).across).toBe(false);
  expect(await smallTargets(gate)).toEqual([]);

  // Break: the person goes to a password manager, and the return opens the
  // workspace over codes that never show again.
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(codeList).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(codeList.getByRole("listitem")).toHaveCount(10);

  await page.setViewportSize({ width: 1440, height: 900 });
  const desktopColumns = await codeList.evaluate(
    (node) => getComputedStyle(node).gridTemplateColumns.split(" ").length,
  );
  expect(desktopColumns).toBe(2);
  expect((await documentScrolls(page)).across).toBe(false);

  const continueButton = gate.getByRole("button", {
    name: "Continue",
    exact: true,
  });
  await expect(continueButton).toHaveAttribute("aria-disabled", "true");
  await gate.getByRole("checkbox", { name: "I saved these codes" }).check();
  await expect(continueButton).not.toHaveAttribute("aria-disabled", "true");
  await leaks.expectClean(recoveryCodes);

  await continueButton.click();
  await expect(
    gate.getByRole("heading", {
      name: "Save your recovery codes",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(recoveryCodes[0]!);
  await expect(gate).toHaveCount(0);
});

test("Account settings shows low recovery codes warning and replaces codes after password check", async ({
  page,
}) => {
  const leaks = watchBrowserLeaks(page);
  let codesLeft = 2;
  let createCalls = 0;
  await installProfileApi(page, { mfa: false, session: false });
  await mockMfa(page, { verified: true, aal2: true });
  await page.unroute("**/api/auth/me");
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: profileUserA,
        role: "admin",
        deployment_mode: "cloud",
      }),
    }),
  );
  await page.unroute("**/api/auth/mfa");
  await page.route("**/api/auth/mfa", (route) =>
    route.fulfill({
      json: {
        user_id: profileUserA,
        assurance_level: "aal2",
        required: true,
        policy_required: true,
        required_since: null,
        enrollment_deadline: null,
        factors: [
          {
            id: "00000000-0000-4000-8000-000000000501",
            factor_type: "totp",
            status: "verified",
          },
        ],
        recovery_codes_left: codesLeft,
        recovery: null,
      },
    }),
  );
  await page.route("**/api/auth/mfa/recovery-codes", async (route) => {
    createCalls += 1;
    const body = route.request().postDataJSON() as { password: string };
    if (body.password !== "correct-horse-battery") {
      return route.fulfill({
        status: 403,
        json: {
          detail: {
            code: "password_incorrect",
            message: "The password is not correct.",
          },
        },
      });
    }
    codesLeft = 10;
    return route.fulfill({ json: { recovery_codes: recoveryCodes } });
  });

  await page.goto("/settings#security");
  await expect(page.getByText("Recovery codes: 2 of 10 left")).toBeVisible();
  const opener = page.getByRole("button", {
    name: "Make new codes",
    exact: true,
  });
  await opener.click();
  const dialog = page.getByRole("dialog", {
    name: "Make new recovery codes",
    exact: true,
  });
  await expect(dialog).toContainText("Your old codes stop.");
  const passwordInput = dialog.getByLabel("Password", { exact: true });
  await passwordInput.fill("wrong-password");
  await dialog
    .getByRole("button", { name: "Make new codes", exact: true })
    .click();
  await expect(dialog).toContainText("The password is not correct.");
  await expect(passwordInput).toHaveAttribute("aria-invalid", "true");

  await passwordInput.fill("correct-horse-battery");
  await dialog
    .getByRole("button", { name: "Make new codes", exact: true })
    .click();
  await expect(
    dialog.getByRole("heading", {
      name: "Save your recovery codes",
      exact: true,
    }),
  ).toBeVisible();
  await expect(dialog.locator('input[type="password"]')).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: "I saved these codes" }).check();
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(page.getByText("Recovery codes: 10 of 10 left")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(recoveryCodes[0]!);
  expect(createCalls).toBe(2);
  await leaks.expectClean(["correct-horse-battery", ...recoveryCodes]);
});

test("lost device gate supports recovery code, email wait, ready sign-out, and server admin limits", async ({
  page,
}) => {
  const leaks = watchBrowserLeaks(page);
  const mfa = await mockMfa(page, { required: true, verified: true });
  let recoveryState: {
    state: "sent" | "waiting" | "ready";
    ready_at: string | null;
  } | null = null;
  let codesLeft: number | null = 4;
  let usedCodePayload: { password: string; code: string } | null = null;
  let signOutCalls = 0;

  await page.unroute("**/api/auth/logout");
  await page.route("**/api/auth/logout", (route) => {
    signOutCalls += 1;
    mfa.authenticated = false;
    return route.fulfill({ status: 204 });
  });
  await page.unroute("**/api/auth/mfa");
  await page.route("**/api/auth/mfa", (route) => {
    const actor = mfa.actors.get(mfaUserA)!;
    return route.fulfill({
      json: {
        user_id: mfaUserA,
        assurance_level: actor.assurance,
        required: true,
        policy_required: true,
        required_since: null,
        enrollment_deadline: null,
        factors: actor.factors,
        recovery_codes_left: codesLeft,
        recovery: recoveryState,
      },
    });
  });
  await page.route("**/api/auth/mfa/lost-device", (route) => {
    recoveryState = { state: "sent", ready_at: null };
    return route.fulfill({ status: 202, json: { state: "sent" } });
  });
  await page.route("**/api/auth/mfa/recovery-code", (route) => {
    usedCodePayload = route.request().postDataJSON() as {
      password: string;
      code: string;
    };
    const actor = mfa.actors.get(mfaUserA)!;
    actor.factors = [];
    codesLeft = null;
    recoveryState = null;
    return route.fulfill({ json: { removed: true } });
  });

  await page.goto("/platform?section=search");
  const gate = page.getByRole("region", {
    name: "Two-step verification",
    exact: true,
  });
  await gate
    .getByRole("button", { name: "Lost your device?", exact: true })
    .click();
  await gate
    .getByRole("button", { name: "I have no code", exact: true })
    .click();
  await gate.getByLabel("Password", { exact: true }).fill("my-secret-pw");
  await gate
    .getByRole("button", { name: "Send confirmation email", exact: true })
    .click();
  await expect(
    alert(page).filter({ hasText: "Check your email." }),
  ).toBeVisible();
  await expect(gate.locator('input[type="password"]')).toHaveCount(0);

  recoveryState = { state: "waiting", ready_at: readyAt };
  await recheckSession(page);
  await expect(gate).toContainText("Wait until");
  await expect(gate).toContainText("To stop this, sign in with your device.");
  await gate
    .getByRole("button", { name: "Back to verification code", exact: true })
    .click();
  await expect(
    gate.getByLabel("Verification code", { exact: true }),
  ).toBeVisible();

  recoveryState = { state: "ready", ready_at: readyAt };
  await recheckSession(page);
  await expect(
    gate.getByRole("button", { name: "Sign in again", exact: true }),
  ).toBeVisible();
  await gate
    .getByRole("button", { name: "Back to verification code", exact: true })
    .click();
  await gate
    .getByRole("button", { name: "Lost your device?", exact: true })
    .click();
  await gate
    .getByRole("button", { name: "Use a recovery code", exact: true })
    .click();
  await gate.getByLabel("Password", { exact: true }).fill("my-secret-pw");
  await gate.getByLabel("Recovery code", { exact: true }).fill("abcde fghjk");
  await gate
    .getByRole("button", { name: "Remove device", exact: true })
    .click();
  expect(usedCodePayload).toEqual({
    password: "my-secret-pw",
    code: "ABCDE-FGHJK",
  });
  await expect(
    gate.getByRole("button", { name: "Set up authenticator", exact: true }),
  ).toBeVisible();
  await leaks.expectClean(["my-secret-pw", "ABCDE-FGHJK"]);

  // Ready state Sign in again signs out cleanly.
  recoveryState = { state: "ready", ready_at: readyAt };
  mfa.actors.get(mfaUserA)!.factors = [
    {
      id: "00000000-0000-4000-8000-000000000501",
      factor_type: "totp",
      status: "verified",
    },
  ];
  await recheckSession(page);
  await gate
    .getByRole("button", { name: "Sign in again", exact: true })
    .click();
  await expect(page).toHaveURL(/\/login$/);
  expect(signOutCalls).toBe(1);
});

test("the server admin without a code learns that only the server helps", async ({
  page,
}) => {
  await mockMfa(page, { required: true, verified: true });
  await page.unroute("**/api/auth/mfa");
  await page.route("**/api/auth/mfa", (route) =>
    route.fulfill({
      json: {
        user_id: mfaUserA,
        assurance_level: "aal1",
        required: true,
        policy_required: true,
        required_since: null,
        enrollment_deadline: null,
        factors: [
          {
            id: "00000000-0000-4000-8000-000000000501",
            factor_type: "totp",
            status: "verified",
          },
        ],
        recovery_codes_left: 5,
        recovery: null,
      },
    }),
  );
  await page.route("**/api/auth/mfa/lost-device", (route) =>
    route.fulfill({
      status: 409,
      json: {
        detail: {
          code: "recovery_command_only",
          message: "This account is recovered on the server.",
        },
      },
    }),
  );
  await page.goto("/server");
  const gate = page.getByRole("region", {
    name: "Two-step verification",
    exact: true,
  });
  await gate
    .getByRole("button", { name: "Lost your device?", exact: true })
    .click();
  await gate
    .getByRole("button", { name: "I have no code", exact: true })
    .click();
  await gate.getByLabel("Password", { exact: true }).fill("my-secret-pw");
  await gate
    .getByRole("button", { name: "Send confirmation email", exact: true })
    .click();
  await expect(alert(page)).toHaveText(
    "This account needs a recovery code, or the recovery command on the server.",
  );
});

test("device confirmation page scrubs the token, waits for Confirm, and shows plain invalid copy", async ({
  page,
}) => {
  const leaks = watchBrowserLeaks(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await signedOut(page);
  let confirmCalls = 0;
  let seenToken = "";
  await page.route("**/api/auth/mfa/lost-device/confirm", (route) => {
    confirmCalls += 1;
    seenToken = (route.request().postDataJSON() as { token_hash: string })
      .token_hash;
    return route.fulfill({ json: { ready_at: readyAt } });
  });

  await page.goto("/auth/device#token_hash=opaque-device-token&type=magiclink");
  await expect(page).toHaveURL(/\/auth\/device$/);
  expect(confirmCalls).toBe(0);
  expect((await documentScrolls(page)).across).toBe(false);
  expect(await smallTargets(page.locator("main"))).toEqual([]);
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  expect(confirmCalls).toBe(1);
  expect(seenToken).toBe("opaque-device-token");
  await expect(
    alert(page).filter({
      hasText: "Confirmed. Wait until",
    }),
  ).toBeVisible();
  await leaks.expectClean(["opaque-device-token"]);

  await page.goto("/auth/device?token_hash=query-token");
  await expect(page).toHaveURL(/\/auth\/device$/);
  await expect(
    alert(page).filter({
      hasText: "This link does not work. Ask for a new one.",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Confirm", exact: true }),
  ).toHaveCount(0);
});

test("shell banner shows live lost-device wait, stops after confirmation, and links to sign-in settings", async ({
  page,
}) => {
  await installOpenViewEventSource(page);
  let recoveryAt: string | null = null;
  let stopCalls = 0;
  await signedInAs(page, {
    id: mfaUserA,
    role: "admin",
    deployment_mode: "cloud",
  });
  await page.unroute("**/api/auth/me");
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        ...authMeBody({
          id: mfaUserA,
          role: "admin",
          deployment_mode: "cloud",
          current_organization: {
            ...defaultOrganization,
            role: "admin",
            owner: true,
            access: [],
          },
        }),
        device_recovery_at: recoveryAt,
      },
    }),
  );
  await page.route("**/api/auth/mfa/lost-device/stop", (route) => {
    stopCalls += 1;
    recoveryAt = null;
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/notifications**", (route) =>
    route.fulfill({
      json: route.request().url().endsWith("unread-count")
        ? { unread_count: 0 }
        : pageOf([], { limit: 25, offset: 0 }),
    }),
  );

  await page.goto("/platform?section=notifications");
  await expect(
    page.getByText("Someone asked to remove your two-step device."),
  ).toHaveCount(0);

  recoveryAt = readyAt;
  await sendOpenViewEvent(page, "resync");
  await expect(
    alert(page).filter({
      hasText: "Someone asked to remove your two-step device.",
    }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "This was not me", exact: true })
    .click();
  const dialog = page.getByRole("alertdialog", {
    name: "Stop device removal?",
    exact: true,
  });
  await dialog
    .getByRole("button", { name: "Stop removal", exact: true })
    .click();
  expect(stopCalls).toBe(1);
  await expect(
    alert(page).filter({ hasText: "Stopped. Change your password now." }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Change password", exact: true }),
  ).toHaveAttribute("href", "/settings#security");
});

test("on premise shows no recovery controls and makes no new recovery requests", async ({
  page,
}) => {
  const newRequests: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/auth\/mfa\/(recovery|lost-device)/.test(request.url())) {
      newRequests.push(request.url());
    }
  });
  await mockMfa(page, { required: true, verified: true });
  await page.goto("/platform?section=search");
  const gate = page.getByRole("region", {
    name: "Two-step verification",
    exact: true,
  });
  await expect(
    gate.getByLabel("Verification code", { exact: true }),
  ).toBeVisible();
  await expect(
    gate.getByRole("button", { name: "Lost your device?", exact: true }),
  ).toHaveCount(0);
  await expect(gate).not.toContainText("Recovery codes:");
  expect(newRequests).toEqual([]);
});
