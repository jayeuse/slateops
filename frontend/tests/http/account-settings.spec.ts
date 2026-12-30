import {
  expect,
  heldResponse,
  signedInAsServerAdmin,
  test,
  type Page,
} from "./helpers/test";
import {
  avatarFileId,
  avatarPng,
  installProfileApi,
  profileSelf,
  profileUserA,
} from "./helpers/profile-api";
import { settled, smallTargets } from "./helpers/layout";
import { mockMfa } from "./helpers/mfa";
import { wireWorkspace } from "../helpers/wire";

// Account settings layout and saving (docs/specs/profile-sidebar-relayout.md,
// PD9-PD15, PD36 onward). The rules behind these journeys (the draft count,
// the timezone options, the session words, the two-step word) are owned by
// tests/isolated/shell/account-settings.spec.ts.

test.use({ trace: "off", screenshot: "off", video: "off" });

const stamp = "2026-10-24T09:47:00Z";
const session = (
  id: number,
  userAgent: string,
  ip: string,
  current = false,
) => ({
  id: `00000000-0000-4000-8000-${String(800 + id).padStart(12, "0")}`,
  created_at: stamp,
  refreshed_at: stamp,
  expires_at: "2099-10-01T00:00:00Z",
  user_agent: userAgent,
  ip_address: ip,
  current,
});
const safariMac =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const chromeWindows =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";

/** Several sessions, so the settings panel is longer than the viewport. */
async function installSessions(page: Page, count = 3) {
  const sessions = [
    session(1, safariMac, "127.0.0.1", true),
    session(2, chromeWindows, "10.0.4.21"),
    ...Array.from({ length: count - 2 }, (_, index) =>
      session(3 + index, safariMac, `10.0.4.${30 + index}`),
    ),
  ];
  const ended: string[] = [];
  await page.route("**/api/auth/sessions", (route) =>
    route.fulfill({ json: sessions }),
  );
  await page.route("**/api/auth/sessions/*", (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    ended.push(new URL(route.request().url()).pathname.split("/").at(-1)!);
    return route.fulfill({ status: 204, body: "" });
  });
  return { ended };
}

const settingsPanel = (page: Page) =>
  page.getByRole("region", { name: "Settings", exact: true });
const footer = (page: Page) =>
  page.getByRole("group", { name: "Profile actions", exact: true });

const identityPanel = (page: Page) =>
  page.getByRole("region", { name: "Identity", exact: true });
const signInPanel = (page: Page) =>
  page.getByRole("region", { name: "Sign-in", exact: true });
const preferencesPanel = (page: Page) =>
  page.getByRole("region", { name: "Preferences", exact: true });

test("from 1280px the page is still, rows are label-left, and Save profile is the one primary action", async ({
  page,
}) => {
  await installProfileApi(page);
  await installSessions(page, 9);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/settings");
  const phone = page.getByLabel("Phone", { exact: true });
  await expect(phone).toHaveValue("+1 555 0101");
  await expect(
    page.getByRole("heading", { name: "Account settings", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "View your profile", exact: true }),
  ).toHaveAttribute("href", "/profile");
  await expect(
    page.getByRole("navigation", { name: "Profile sections" }),
  ).toHaveCount(0);
  // Only the panels scroll; the document fits the viewport.
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollHeight,
      innerHeight,
    ]),
  ).toEqual([720, 720]);
  for (const name of ["Identity", "Sign-in"])
    await expect(
      settingsPanel(page).getByRole("region", { name, exact: true }),
    ).toBeVisible();
  for (const name of ["Appearance", "Regional"])
    await expect(
      settingsPanel(page).getByRole("region", { name, exact: true }),
    ).toHaveCount(0);
  // The label sits left of its field, on the same 32px line.
  const label = settingsPanel(page).locator("label", { hasText: /^Phone$/ });
  const [labelBox, fieldBox] = await Promise.all([
    label.boundingBox(),
    phone.boundingBox(),
  ]);
  if (!labelBox || !fieldBox) throw new Error("Phone row geometry missing");
  expect(labelBox.x + labelBox.width).toBeLessThan(fieldBox.x);
  expect(
    Math.abs(
      labelBox.y + labelBox.height / 2 - (fieldBox.y + fieldBox.height / 2),
    ),
  ).toBeLessThan(4);
  expect(fieldBox.height).toBe(32);
  // The visible word is the start of the field's name (PD36, PD58).
  await expect(
    settingsPanel(page).locator("label", { hasText: /^Display name$/ }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("main")
      .locator(
        'button[data-variant="default"]:visible, a[data-variant="default"]:visible',
      ),
    // innerText leaves out the hidden busy label ("Saving…").
  ).toHaveText(["Save profile"], { useInnerText: true });
});

test("the footer says why Save waits, counts unsaved changes, discards, and saves", async ({
  page,
}) => {
  const api = await installProfileApi(page);
  await page.goto("/settings");
  const title = page.getByLabel("Job title", { exact: true });
  await expect(title).toHaveValue("Equipment coordinator");
  const save = footer(page).getByRole("button", {
    name: "Save profile",
    exact: true,
  });
  await expect(save).toBeDisabled();
  await expect(save).toHaveAccessibleDescription("No changes to save.");
  // Blocked, only its fill and text fade: the element stays opaque, so a
  // keyboard focus ring keeps its full strength (TASK-0061, rule 5).
  expect(await save.evaluate((node) => getComputedStyle(node).opacity)).toBe(
    "1",
  );
  await expect(footer(page).getByRole("status")).toHaveText("Saved");
  await expect(
    footer(page).getByRole("button", { name: "Discard changes" }),
  ).toHaveCount(0);

  await title.fill("Operations lead");
  await page.getByLabel("Phone", { exact: true }).fill("");
  await expect(footer(page).getByRole("status")).toHaveText(
    "2 unsaved changes",
  );
  await footer(page)
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await expect(title).toHaveValue("Equipment coordinator");
  await expect(page.getByLabel("Phone", { exact: true })).toHaveValue(
    "+1 555 0101",
  );
  await expect(footer(page).getByRole("status")).toHaveText("Saved");
  expect(api.writes).toEqual([]);

  await title.fill("Operations lead");
  await expect(footer(page).getByRole("status")).toHaveText("1 unsaved change");
  await save.click();
  await expect(footer(page).getByRole("status")).toHaveText("Profile saved.");
  await expect(save).toBeDisabled();
  expect(api.writes.map(({ path, body }) => ({ path, body }))).toEqual([
    { path: "/api/auth/me/profile", body: { job_title: "Operations lead" } },
  ]);
});

// TASK-0061, the primary button rules (Human Owner, 2026-11-14): rule 4, a
// busy primary shows its pendingLabel while its request runs; rule 6, a
// blocked primary's reason is its accessible description.
test("a running Save profile reads Saving… and a blocked Send confirmation emails says what is missing", async ({
  page,
}) => {
  const api = await installProfileApi(page);
  await page.goto("/settings");
  const title = page.getByLabel("Job title", { exact: true });
  await expect(title).toHaveValue("Equipment coordinator");
  const hold = heldResponse();
  api.holdPatch = hold;
  try {
    await title.fill("Operations lead");
    await footer(page)
      .getByRole("button", { name: "Save profile", exact: true })
      .click();
    await hold.entered;
    // Rule 4: busy, not disabled for a reason.
    const saving = footer(page).getByRole("button", {
      name: "Saving…",
      exact: true,
    });
    await expect(saving).toHaveAttribute("aria-busy", "true");
    await expect(saving).toHaveAccessibleDescription("");
  } finally {
    hold.release();
  }
  await expect(footer(page).getByRole("status")).toHaveText("Profile saved.");
  await expect(
    footer(page).getByRole("button", { name: "Save profile", exact: true }),
  ).toHaveAccessibleDescription("No changes to save.");

  // Rule 6: the dialog's primary says what is missing, one field at a time.
  await page.getByRole("button", { name: "Change email", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "Change email",
    exact: true,
  });
  const send = dialog.getByRole("button", {
    name: "Send confirmation emails",
    exact: true,
  });
  await expect(send).toHaveAttribute("aria-disabled", "true");
  await expect(send).toHaveAccessibleDescription(
    "Enter the new email address first.",
  );
  await dialog.getByLabel("New email").fill("new@example.test");
  await expect(send).toHaveAccessibleDescription(
    "Enter your current password first.",
  );
  await dialog.getByLabel("Current password").fill("generated-test-value");
  await expect(send).not.toHaveAttribute("aria-disabled", "true");
  await expect(send).toHaveAccessibleDescription("");
});

test("the timezone select lists the organization timezone first and saves each choice at once", async ({
  page,
}) => {
  const api = await installProfileApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/preferences#regional");
  const timezone = page.getByRole("combobox", {
    name: "Timezone",
    exact: true,
  });
  await expect(timezone).toHaveText("Organization timezone (Asia/Manila)");
  await expect(page.getByRole("textbox", { name: "Timezone" })).toHaveCount(0);
  await timezone.click();
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options.first()).toHaveText(
    "Organization timezone (Asia/Manila)",
  );
  // The open list covers at most 20rem, wherever it opens (read at rest).
  await settled(page);
  expect(
    (await page.locator('[data-slot="combobox-popup"]').boundingBox())?.height,
  ).toBeLessThanOrEqual(320);
  // From 1280px the options are slim rows, and the chosen one has a check.
  expect((await options.nth(1).boundingBox())?.height).toBe(32);
  await expect(
    options.first().locator('[data-slot="combobox-item-indicator"] svg'),
  ).toBeVisible();
  await expect(
    options.nth(1).locator('[data-slot="combobox-item-indicator"]'),
  ).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Search timezone", exact: true })
    .fill("Los Angeles");
  await page.getByRole("option", { name: /America\/Los Angeles$/ }).click();
  await expect(timezone).toContainText("America/Los Angeles");
  await expect
    .poll(() => api.writes.map(({ body }) => body))
    .toEqual([{ appearance: { timezone: "America/Los_Angeles" } }]);
  await timezone.click();
  await page
    .getByRole("option", { name: "Organization timezone (Asia/Manila)" })
    .click();
  await expect
    .poll(() => api.writes.map(({ body }) => body))
    .toEqual([
      { appearance: { timezone: "America/Los_Angeles" } },
      { appearance: { timezone: null } },
    ]);
  await expect(page.getByRole("button", { name: "Save timezone" })).toHaveCount(
    0,
  );
});

test("the password dialog is framed, closes by name, and says other devices sign out before the action", async ({
  page,
}) => {
  await installProfileApi(page);
  await page.goto("/settings#security");
  await page
    .getByRole("button", { name: "Change password", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Change password",
    exact: true,
  });
  await expect(dialog.getByLabel("Current password")).toBeVisible();
  await expect(dialog.getByLabel("New password")).toBeVisible();
  // The dialog opens on its first field.
  await expect(dialog.getByLabel("Current password")).toBeFocused();
  const notice = dialog.getByText("Other devices sign out after the change.", {
    exact: true,
  });
  const submit = dialog.getByRole("button", {
    name: "Change password",
    exact: true,
  });
  await expect(notice).toBeVisible();
  expect(
    await notice.evaluate(
      (element, button) =>
        Boolean(
          button &&
          element.compareDocumentPosition(button) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      await submit.elementHandle(),
    ),
  ).toBe(true);
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "Close password", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Change password", exact: true }),
  ).toBeFocused();
});

test("the email dialog is framed with a named close and Cancel beside its action", async ({
  page,
}) => {
  await installProfileApi(page);
  await page.goto("/settings");
  await expect(
    page.getByText("person@example.test", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Change email", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "Change email",
    exact: true,
  });
  await expect(dialog.getByLabel("New email")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Send confirmation emails" }),
  ).toBeVisible();
  // The dialog opens on its first field.
  await expect(dialog.getByLabel("New email")).toBeFocused();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Change email", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Change email", exact: true }).click();
  await dialog
    .getByRole("button", { name: "Close email", exact: true })
    .click();
  await expect(dialog).toBeHidden();
});

test("sessions are one-line rows with This device and an End session named for the device", async ({
  page,
}) => {
  await installProfileApi(page);
  const sessions = await installSessions(page);
  await page.goto("/settings#security");
  const list = page.getByRole("list", { name: "Active sessions", exact: true });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  const here = list.getByRole("listitem").filter({ hasText: "This device" });
  await expect(here).toHaveCount(1);
  await expect(here).toContainText("Safari on macOS");
  await expect(here).toContainText("127.0.0.1");
  await list
    .getByRole("button", {
      name: "Session actions, Chrome on Windows",
      exact: true,
    })
    .click();
  await page
    .getByRole("menuitem", {
      name: "End session, Chrome on Windows",
      exact: true,
    })
    .click();
  const confirm = page.getByRole("alertdialog", {
    name: "End session?",
    exact: true,
  });
  await confirm
    .getByRole("button", { name: "End session", exact: true })
    .click();
  await expect(confirm).toBeHidden();
  expect(sessions.ended).toEqual(["00000000-0000-4000-8000-000000000802"]);
  await expect(
    page.getByRole("button", { name: "Sign out other sessions", exact: true }),
  ).toBeEnabled();
});

test("the two-step status shows On from one read on load", async ({ page }) => {
  const mfa = await mockMfa(page, { verified: true, aal2: true });
  await installProfileApi(page, { session: false, mfa: false });
  await page.goto("/settings#security");
  const row = page
    .getByRole("region", { name: "Sign-in", exact: true })
    .getByRole("group", { name: "Two-step", exact: true });
  await expect(row).toContainText("On");
  await expect(
    row.getByRole("button", {
      name: "Manage two-step verification",
      exact: true,
    }),
  ).toBeEnabled();
  expect(
    mfa.calls.filter(
      ({ method, path }) => method === "GET" && path === "/auth/mfa",
    ),
  ).toHaveLength(1);
  await row
    .getByRole("button", { name: "Manage two-step verification" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Two-step verification",
    exact: true,
  });
  await expect(
    dialog.getByRole("heading", { name: "Authenticator verified" }),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "Close two-step", exact: true })
    .click();
  await expect(dialog).toBeHidden();
});

test("Color is one segmented row of Light, Dark and System", async ({
  page,
}) => {
  await installProfileApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/preferences#look");
  const group = page.getByRole("radiogroup", {
    name: "Color mode",
    exact: true,
  });
  const radios = group.getByRole("radio");
  await expect(radios).toHaveText(["Light", "Dark", "System"]);
  // Measure the three segments in one frame. Three boundingBox() calls are
  // three round trips; a scroll to #look or a layout shift between them moved
  // one segment's viewport top in CI (PR #72, run 40987763554).
  const boxes = await radios.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { y: rect.top, height: rect.height };
    }),
  );
  const tops = boxes.map((box) => Math.round(box?.y ?? -1));
  expect(new Set(tops).size).toBe(1);
  // A slim segment, not a 97×127 tile.
  for (const box of boxes) expect(box?.height).toBeLessThanOrEqual(32);
  await group.getByRole("radio", { name: "Dark", exact: true }).click();
  await expect(
    group.getByRole("radio", { name: "Dark", exact: true }),
  ).toBeChecked();
  await expect(page.locator("html")).toHaveClass(/dark/);
  // Arrow keys move the choice, as in any radio group.
  await page.keyboard.press("ArrowRight");
  await expect(
    group.getByRole("radio", { name: "System", exact: true }),
  ).toBeChecked();
});

test("on a phone each switch row is a 44px target that toggles its switch", async ({
  page,
}) => {
  await installProfileApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/preferences#look");
  for (const name of ["Reduce motion", "Use shortcuts"]) {
    const toggle = page.getByRole("switch", { name, exact: true });
    await expect(toggle).toBeEnabled();
    const checked = await toggle.isChecked();
    const label = page.locator("label", { hasText: new RegExp(`^${name}$`) });
    const box = await label.boundingBox();
    if (!box) throw new Error(`${name} row missing`);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await label.click();
    await expect(toggle).toBeChecked({ checked: !checked });
  }
});

test("Preferences preview shows formats and sample record, and updates when time format changes", async ({
  page,
}) => {
  const api = await installProfileApi(page);
  await page.clock.setFixedTime(new Date("2026-10-24T13:05:00Z"));
  await page.goto("/preferences");
  const preview = page.getByRole("complementary", {
    name: "Preview",
    exact: true,
  });
  await expect(preview.getByText("Amount", { exact: true })).toBeVisible();
  await expect(preview).toContainText(/9:05\sPM/);
  await expect(
    preview.getByRole("region", { name: "Appearance preview", exact: true }),
  ).toContainText("Equipment request");
  await page.getByLabel("Time format", { exact: true }).selectOption("24h");
  await expect
    .poll(() => api.writes.at(-1)?.body)
    .toEqual({
      appearance: { time_format: "24h" },
    });
  await expect(preview).toContainText("21:05");
});

test("old preference links open Preferences at the matching group", async ({
  page,
}) => {
  await installProfileApi(page);
  for (const [entry, target] of [
    ["/settings#look", /\/preferences#look$/],
    ["/settings#regional", /\/preferences#regional$/],
    ["/settings/appearance", /\/preferences#look$/],
    ["/profile#look", /\/preferences#look$/],
    ["/profile#regional", /\/preferences#regional$/],
  ] as const) {
    await page.goto(entry);
    await expect(page, entry).toHaveURL(target);
    await expect(
      page.getByRole("heading", { name: "Preferences", exact: true }),
    ).toBeVisible();
  }
  await page.goto("/settings#identity");
  await expect(page).toHaveURL(/\/settings#identity$/);
  await expect(identityPanel(page)).toBeVisible();
  await page.goto("/settings#security");
  await expect(page).toHaveURL(/\/settings#security$/);
  await expect(signInPanel(page)).toBeVisible();
  await page.goto("/settings#sessions");
  await expect(page).toHaveURL(/\/settings#sessions$/);
  await expect(
    page.getByRole("heading", { name: "Active sessions", exact: true }),
  ).toBeVisible();
});

test("leaving Account settings with an unsaved job title asks before opening Preferences", async ({
  page,
}) => {
  await installProfileApi(page);
  await page.goto("/settings");
  const title = page.getByLabel("Job title", { exact: true });
  await expect(title).toHaveValue("Equipment coordinator");
  await title.fill("Operations lead");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Preferences", exact: true })
    .click();
  const dialog = page.getByRole("alertdialog", {
    name: "Discard unsaved profile changes?",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("button", { name: "Keep editing", exact: true })
    .click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(title).toHaveValue("Operations lead");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Preferences", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await expect(page).toHaveURL(/\/preferences$/);
});

test("without an organization Account settings and Preferences keep both panes beside each other from 1280px", async ({
  page,
}) => {
  await installProfileApi(page, { role: null });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/settings");
  await expect(page.getByLabel("Display name", { exact: true })).toHaveValue(
    "Maya Chen",
  );
  await expect(
    page.getByRole("navigation", { name: "Main navigation" }),
  ).toHaveCount(0);
  const [identity, signIn] = await Promise.all([
    identityPanel(page).boundingBox(),
    signInPanel(page).boundingBox(),
  ]);
  if (!identity || !signIn) throw new Error("Pane geometry missing");
  expect(signIn.x).toBeGreaterThanOrEqual(identity.x + identity.width);
  expect(Math.abs(signIn.y - identity.y)).toBeLessThan(2);
  // The frame widens to 75rem (1200px at 100% text) to hold both panes.
  await expect(
    page.getByRole("link", { name: "Your organizations" }).locator(".."),
  ).toHaveCSS("max-width", "1200px");

  await page.goto("/preferences");
  await expect(
    page.getByRole("combobox", { name: "Timezone", exact: true }),
  ).toHaveText("Organization timezone");
  const [prefs, preview] = await Promise.all([
    preferencesPanel(page).boundingBox(),
    page.getByRole("complementary", { name: "Preview" }).boundingBox(),
  ]);
  if (!prefs || !preview) throw new Error("Preferences pane geometry missing");
  expect(preview.x).toBeGreaterThanOrEqual(prefs.x + prefs.width);
  expect(Math.abs(preview.y - prefs.y)).toBeLessThan(2);
  expect(prefs.width).toBeGreaterThanOrEqual(800);
});

test("Account settings and Preferences keep control sizes and no sideways scroll at 1440, 1024 and 390", async ({
  page,
}) => {
  await installProfileApi(page);
  await installSessions(page);
  for (const [width, height, expectedHeight] of [
    [1440, 900, 32],
    [1024, 768, 44],
    [390, 844, 44],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const path of ["/settings", "/preferences"]) {
      await page.goto(path);
      if (path === "/settings")
        await expect(page.getByLabel("Phone", { exact: true })).toBeVisible();
      else
        await expect(
          page.getByRole("switch", { name: "Reduce motion" }),
        ).toBeEnabled();
      expect(await documentSize(page), `${path} ${width}`).toEqual([
        width,
        width === 1440 ? height : expect.any(Number),
      ]);
      const control =
        path === "/settings"
          ? page.getByLabel("Phone", { exact: true })
          : page.getByLabel("Text size", { exact: true });
      expect((await control.boundingBox())?.height, `${path} ${width}`).toBe(
        expectedHeight,
      );
    }
  }
});

test("the settings panel has at most 60 helper words", async ({ page }) => {
  await installProfileApi(page);
  await installSessions(page);
  await page.goto("/settings");
  await expect(page.getByLabel("Phone", { exact: true })).toHaveValue(
    "+1 555 0101",
  );
  // EXIT-3 method: the visible text of every <p> in the settings panel, plus
  // each description that a control in it names with aria-describedby.
  const words = await settingsPanel(page).evaluate((panel) => {
    const texts = new Set<Element>();
    for (const element of panel.querySelectorAll("p"))
      if (element.checkVisibility()) texts.add(element);
    for (const control of panel.querySelectorAll("[aria-describedby]"))
      for (const id of control.getAttribute("aria-describedby")!.split(/\s+/)) {
        const description = document.getElementById(id);
        if (description) texts.add(description);
      }
    return [...texts]
      .map((element) => element.textContent ?? "")
      .join(" ")
      .split(/\s+/)
      .filter(Boolean).length;
  });
  expect(words).toBeLessThanOrEqual(60);
});

const documentSize = (page: Page) =>
  page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.scrollHeight,
  ]);

test("Account settings does not scroll the document at 1440×900 and 1920×1080 either", async ({
  page,
}) => {
  await installProfileApi(page);
  await installSessions(page, 9);
  for (const [width, height] of [
    [1440, 900],
    [1920, 1080],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto("/settings");
    await expect(page.getByLabel("Phone", { exact: true })).toHaveValue(
      "+1 555 0101",
    );
    expect(await documentSize(page), `${width}×${height}`).toEqual([
      width,
      height,
    ]);
  }
});

test("on a phone every target in the settings panel, its footer, Preferences and the session menu is at least 44px", async ({
  page,
}) => {
  await installProfileApi(page);
  await installSessions(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings");
  const phone = page.getByLabel("Phone", { exact: true });
  await expect(phone).toHaveValue("+1 555 0101");
  await expect(
    settingsPanel(page).getByRole("button", {
      name: "Session actions, Chrome on Windows",
      exact: true,
    }),
  ).toBeVisible();
  // With a change, so the footer also shows Discard changes.
  await phone.fill("+1 555 0102");
  await expect(
    footer(page).getByRole("button", { name: "Discard changes" }),
  ).toBeVisible();
  expect(
    await smallTargets(page.locator("#main-content"), '[role="radio"]'),
  ).toEqual([]);
  await settingsPanel(page)
    .getByRole("button", {
      name: "Session actions, Chrome on Windows",
      exact: true,
    })
    .click();
  const menu = page.getByRole("menu");
  await expect(
    menu.getByRole("menuitem", { name: "End session, Chrome on Windows" }),
  ).toBeVisible();
  expect(await smallTargets(menu, '[role="menuitem"]')).toEqual([]);

  await footer(page)
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await page.goto("/preferences");
  await expect(
    page.getByRole("switch", { name: "Reduce motion" }),
  ).toBeEnabled();
  expect(
    await smallTargets(page.locator("#main-content"), '[role="radio"]'),
  ).toEqual([]);
});

test("on a phone Account settings and Preferences are one column, and the pinned footer never covers a focused row", async ({
  page,
}) => {
  await installProfileApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings");
  await expect(page.getByLabel("Phone", { exact: true })).toHaveValue(
    "+1 555 0101",
  );
  const bar = footer(page);
  const [identity, signIn] = await identityPanel(page)
    .or(signInPanel(page))
    .evaluateAll((elements) =>
      elements.map((element) => {
        const { x, y, height } = element.getBoundingClientRect();
        return { x, y, height };
      }),
    );
  expect(signIn!.x).toBe(identity!.x);
  expect(signIn!.y).toBeGreaterThanOrEqual(identity!.y + identity!.height);
  const bio = identityPanel(page).getByLabel("Bio", { exact: true });
  await bio.focus();
  const [row, cover] = await Promise.all([
    bio.boundingBox(),
    bar.boundingBox(),
  ]);
  expect(row!.y + row!.height).toBeLessThanOrEqual(cover!.y);
  expect((await documentSize(page))[0]).toBe(390);
  // 16px text, so iOS Safari does not zoom the page when a field takes focus.
  for (const name of ["Display name", "Job title", "Phone", "Bio"])
    await expect(page.getByLabel(name, { exact: true }), name).toHaveCSS(
      "font-size",
      "16px",
    );

  await page.goto("/preferences");
  await expect(
    page.getByRole("switch", { name: "Reduce motion" }),
  ).toBeEnabled();
  const [prefs, preview] = await preferencesPanel(page)
    .or(page.getByRole("complementary", { name: "Preview" }))
    .evaluateAll((elements) =>
      elements.map((element) => {
        const { x, y, height } = element.getBoundingClientRect();
        return { x, y, height };
      }),
    );
  expect(preview!.x).toBe(prefs!.x);
  expect(preview!.y).toBeGreaterThanOrEqual(prefs!.y + prefs!.height);
  expect((await documentSize(page))[0]).toBe(390);
  for (const name of [
    "Text size",
    "Page spacing",
    "Start page after sign-in",
    "Date format",
    "Time format",
    "Week starts",
  ])
    await expect(page.getByLabel(name, { exact: true }), name).toHaveCSS(
      "font-size",
      "16px",
    );
  await page.getByRole("combobox", { name: "Timezone", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "Search timezone", exact: true }),
  ).toHaveCSS("font-size", "16px");
});

// The shared settings row (ui/settings-row): on a phone the label sits above
// its control; from 768px it sits beside it on both settings screens.
test("Account settings and Organization put the row label above at 390 and beside at 1440", async ({
  page,
}) => {
  await installProfileApi(page, { role: "admin" });
  await page.route("**/api/workspace", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: wireWorkspace({
            id: "00000000-0000-4000-8000-000000000901",
            locale: "en-PH",
            timezone: "Asia/Manila",
            currency: "PHP",
            today: "2026-10-06",
            purge_enabled: false,
          }),
        })
      : route.fallback(),
  );
  for (const screen of [
    {
      path: "/settings",
      control: () => page.getByLabel("Phone", { exact: true }),
      label: () => settingsPanel(page).locator("label", { hasText: /^Phone$/ }),
    },
    {
      path: "/manage?view=organization",
      control: () =>
        page.getByRole("textbox", {
          name: "Business hours",
          exact: true,
        }),
      // Beside the logo the labels stay above their fields, so a Region row.
      label: () =>
        page
          .getByRole("region", {
            name: "Organization settings",
            exact: true,
          })
          .locator("label", { hasText: /^Business hours$/ }),
    },
  ] as const) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(screen.path);
    const control = screen.control();
    await expect(control).toBeVisible();
    const label = screen.label();
    await expect(label).toBeVisible();
    const [labelBox, controlBox] = await Promise.all([
      label.boundingBox(),
      control.boundingBox(),
    ]);
    if (!labelBox || !controlBox)
      throw new Error(`${screen.path} row geometry missing`);
    expect(labelBox.y + labelBox.height, screen.path).toBeLessThanOrEqual(
      controlBox.y,
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    await settled(page);
    const [wideLabel, wideControl] = await Promise.all([
      screen.label().boundingBox(),
      screen.control().boundingBox(),
    ]);
    if (!wideLabel || !wideControl)
      throw new Error(`${screen.path} wide row geometry missing`);
    expect(wideLabel.x + wideLabel.width, screen.path).toBeLessThan(
      wideControl.x,
    );
  }
});

test("on a phone the framed dialogs fill the width inside the 16px gutter and keep their footers in view", async ({
  page,
}) => {
  await installProfileApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings");
  await expect(page.getByLabel("Phone", { exact: true })).toHaveValue(
    "+1 555 0101",
  );
  for (const [opener, title, action, close] of [
    ["Change password", "Change password", "Change password", "Close password"],
    ["Change email", "Change email", "Send confirmation emails", "Close email"],
  ]) {
    await page.getByRole("button", { name: opener, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await expect(dialog).toBeVisible();
    const box = (await dialog.boundingBox())!;
    expect([Math.round(box.x), Math.round(box.width)], title).toEqual([
      16, 358,
    ]);
    const button = dialog.getByRole("button", { name: action, exact: true });
    await expect(button).toBeInViewport({ ratio: 1 });
    expect(await smallTargets(dialog)).toEqual([]);
    await dialog.getByRole("button", { name: close, exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test("without an organization Account settings is still at 1280×720 and one column at 390", async ({
  page,
}) => {
  await installProfileApi(page, { role: null });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/settings");
  await expect(page.getByLabel("Display name", { exact: true })).toHaveValue(
    "Maya Chen",
  );
  expect(await documentSize(page)).toEqual([1280, 720]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("heading", { level: 1, name: "Account settings" }),
  ).toBeVisible();
  expect((await documentSize(page))[0]).toBe(390);
  const [identity, signIn] = await Promise.all([
    identityPanel(page).boundingBox(),
    signInPanel(page).boundingBox(),
  ]);
  expect(signIn!.y).toBeGreaterThanOrEqual(identity!.y + identity!.height);
  expect(await smallTargets(page.locator("main"), '[role="radio"]')).toEqual(
    [],
  );
});

test("Sign out other sessions says why it waits when no other device is signed in", async ({
  page,
}) => {
  await installProfileApi(page);
  await page.route("**/api/auth/sessions", (route) =>
    route.fulfill({ json: [session(1, safariMac, "127.0.0.1", true)] }),
  );
  await page.goto("/settings#security");
  await expect(
    settingsPanel(page)
      .getByRole("list", { name: "Active sessions", exact: true })
      .getByRole("listitem"),
  ).toHaveCount(1);
  const others = settingsPanel(page).getByRole("button", {
    name: "Sign out other sessions",
    exact: true,
  });
  await expect(others).toHaveAttribute("aria-disabled", "true");
  await expect(others).toHaveAccessibleDescription("No other sessions.");
  // It stays focusable, so a keyboard user reaches the reason; it does nothing.
  await others.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("ending a session names the device and reads Ending… while it runs", async ({
  page,
}) => {
  await installProfileApi(page);
  await installSessions(page);
  const hold = heldResponse();
  await page.route("**/api/auth/sessions/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    hold.enter();
    await hold.released;
    await route.fulfill({ status: 204, body: "" });
  });
  await page.goto("/settings#security");
  await settingsPanel(page)
    .getByRole("button", {
      name: "Session actions, Chrome on Windows",
      exact: true,
    })
    .click();
  await page
    .getByRole("menuitem", {
      name: "End session, Chrome on Windows",
      exact: true,
    })
    .click();
  const confirm = page.getByRole("alertdialog", {
    name: "End session?",
    exact: true,
  });
  await expect(confirm).toContainText("Chrome on Windows signs out.");
  await confirm
    .getByRole("button", { name: "End session", exact: true })
    .click();
  await hold.entered;
  await expect(
    confirm.getByRole("button", { name: "Ending…", exact: true }),
  ).toBeDisabled();
  hold.release();
  await expect(confirm).toBeHidden();
});

/** Sign-in events for Sign-in history, newest first (N11, D9). */
function signInEvent(
  index: number,
  kind = "signed_in",
  ipAddress = `10.0.5.${index}`,
) {
  return {
    id: `00000000-0000-4000-8000-${String(900 + index).padStart(12, "0")}`,
    kind,
    occurred_at: new Date(
      Date.UTC(2026, 9, 24, 23, 0) - index * 60 * 60 * 1000,
    ).toISOString(),
    user_agent: chromeWindows,
    ip_address: ipAddress,
  };
}

function signInEventPage(
  items: ReturnType<typeof signInEvent>[],
  offset: number,
  total: number,
) {
  return {
    items,
    pagination: {
      limit: 20,
      offset,
      count: items.length,
      total,
      has_more: offset + items.length < total,
      total_is_capped: false,
    },
  };
}

test("N19-AC6: Sign-in history appends events on scroll in a fixed box with no Newer/Older and overscroll auto", async ({
  page,
}) => {
  await installProfileApi(page);
  await installSessions(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const events = Array.from({ length: 25 }, (_, index) =>
    signInEvent(index + 1),
  );
  const offsets: string[] = [];
  await page.route("**/api/auth/sign-in-events?**", (route) => {
    const url = new URL(route.request().url());
    const limit = Number(url.searchParams.get("limit"));
    const offset = Number(url.searchParams.get("offset"));
    offsets.push(`${limit}:${offset}`);
    return route.fulfill({
      json: signInEventPage(events.slice(offset, offset + limit), offset, 25),
    });
  });
  await page.goto("/settings#security");
  const panel = signInPanel(page);
  const history = panel.getByRole("table", {
    name: "Sign-in history",
    exact: true,
  });
  await expect(history.locator("tbody tr")).toHaveCount(20);
  await expect(panel.getByText("25 events", { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: /Newer|Older/ })).toHaveCount(
    0,
  );
  const container = panel.getByRole("region", {
    name: "Sign-in history",
    exact: true,
  });
  const firstHeight = (await container.boundingBox())!.height;
  expect(
    await container.evaluate((el) => getComputedStyle(el).overscrollBehavior),
  ).toBe("auto");
  await container.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(history.locator("tbody tr")).toHaveCount(25);
  await expect(history.locator("tbody tr").nth(20)).toContainText("10.0.5.21");
  await expect(history.locator("tbody tr").last()).toContainText("10.0.5.25");
  await expect(panel.getByText("End of list", { exact: true })).toBeVisible();
  expect((await container.boundingBox())!.height).toBe(firstHeight);
  expect(offsets).toEqual(["20:0", "20:20"]);
});

test("Sign-in history keeps loaded pages on session end, retries failed continuation, and clears rows on 403 across revisits", async ({
  page,
}) => {
  await installProfileApi(page);
  await installSessions(page);
  const events = Array.from({ length: 45 }, (_, index) =>
    signInEvent(index + 1),
  );
  let failMore = true;
  let denied = false;
  await page.route("**/api/auth/sign-in-events?**", (route) => {
    const url = new URL(route.request().url());
    const limit = Number(url.searchParams.get("limit"));
    const offset = Number(url.searchParams.get("offset"));
    if (denied)
      return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
    if (offset === 20 && failMore)
      return route.fulfill({
        status: 503,
        headers: { "X-Request-Id": "019a4c2e-7b1d-7c3e-9f00-4f9c2e1a0b2c" },
        json: { detail: "Unavailable" },
      });
    return route.fulfill({
      json: signInEventPage(
        events.slice(offset, offset + limit),
        offset,
        events.length,
      ),
    });
  });
  await page.goto("/settings#security");
  const panel = signInPanel(page);
  const history = panel.getByRole("table", {
    name: "Sign-in history",
    exact: true,
  });
  const container = panel.getByRole("region", {
    name: "Sign-in history",
    exact: true,
  });
  await expect(history.locator("tbody tr")).toHaveCount(20);
  await container.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(panel.getByRole("alert")).toContainText(
    "More sign-in events could not be loaded.",
  );
  await expect(history.locator("tbody tr")).toHaveCount(20);
  failMore = false;
  await panel.getByRole("button", { name: "Try again", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(history.locator("tbody tr")).toHaveCount(40);

  // A new sign-in arrives and ending a session invalidates page 1; loaded
  // rows stay pinned with no jump.
  events.unshift(signInEvent(0, "session_ended", "10.0.9.99"));
  await panel
    .getByRole("button", {
      name: "Session actions, Chrome on Windows",
      exact: true,
    })
    .click();
  await page
    .getByRole("menuitem", {
      name: "End session, Chrome on Windows",
      exact: true,
    })
    .click();
  await page
    .getByRole("alertdialog", { name: "End session?" })
    .getByRole("button", { name: "End session", exact: true })
    .click();
  await expect(
    panel.getByText("Session ended. That device signs out."),
  ).toBeVisible();
  await expect(history.locator("tbody tr")).toHaveCount(40);
  await expect(history.locator("tbody tr").first()).toContainText("10.0.5.1");
  const updates = panel
    .getByRole("status")
    .filter({ hasText: "New updates available" });
  await expect(updates).toBeVisible();
  await updates.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(history.locator("tbody tr").first()).toContainText("10.0.9.99");

  // A 403 on a continuation clears every row and persists across client revisit.
  denied = true;
  await container.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    panel.getByText("Sign-in history is not available.", { exact: true }),
  ).toBeVisible();
  await expect(history).toHaveCount(0);
  await page
    .getByRole("link", { name: "View your profile", exact: true })
    .click();
  await expect(page).toHaveURL(/\/profile/);
  await page.goBack();
  await expect(
    panel.getByText("Sign-in history is not available.", { exact: true }),
  ).toBeVisible();
  await expect(history).toHaveCount(0);
});

test("N11: failed and paused sign-ins use distinct colors, full sentence tooltip/SR, and truncated address tooltip", async ({
  page,
}) => {
  await installProfileApi(page);
  await installSessions(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  const ipv6 = "2001:4450:81a2:6f00:9c1d:44ff:fe21:7b3e";
  const events = [
    signInEvent(1, "signed_in", "192.168.1.20"),
    signInEvent(2, "sign_in_failed", ipv6),
    signInEvent(3, "locked_out", ipv6),
  ];
  await page.route("**/api/auth/sign-in-events?**", (route) =>
    route.fulfill({ json: signInEventPage(events, 0, events.length) }),
  );
  await page.goto("/settings#security");
  const rows = signInPanel(page)
    .getByRole("table", { name: "Sign-in history", exact: true })
    .locator("tbody tr");
  await expect(rows).toHaveCount(3);
  const normalColor = await rows
    .nth(0)
    .locator("td")
    .first()
    .evaluate((el) => getComputedStyle(el).color);
  const failedCell = rows.nth(1).locator("td").first();
  const pausedCell = rows.nth(2).locator("td").first();
  expect(
    await failedCell.evaluate((el) => getComputedStyle(el).color),
  ).not.toBe(normalColor);
  expect(
    await pausedCell.evaluate((el) => getComputedStyle(el).color),
  ).not.toBe(normalColor);
  expect(
    await pausedCell.evaluate((el) => getComputedStyle(el).color),
  ).not.toBe(await failedCell.evaluate((el) => getComputedStyle(el).color));
  await expect(pausedCell).toHaveAttribute(
    "title",
    "Sign-in paused after too many failed attempts",
  );
  await expect(pausedCell).toContainText("Sign-in paused");
  await expect(pausedCell.locator(".sr-only")).toHaveText(
    "Sign-in paused after too many failed attempts",
  );
  const addressCell = rows.nth(2).locator("td").nth(2);
  await expect(addressCell).toHaveAttribute("title", ipv6);
  expect(
    await addressCell.evaluate((el) => el.scrollWidth > el.clientWidth),
  ).toBe(true);
});

test("N11: at 1280×720 the history table gives way, so its footer is never cut off", async ({
  page,
}) => {
  await installProfileApi(page);
  await installSessions(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  const events = Array.from({ length: 48 }, (_, index) =>
    signInEvent(index + 1),
  );
  await page.route("**/api/auth/sign-in-events?**", (route) =>
    route.fulfill({ json: signInEventPage(events.slice(0, 20), 0, 48) }),
  );
  await page.goto("/settings#security");
  const panel = signInPanel(page);
  const footerEl = panel.locator('[data-slot="infinite-list-footer"]');
  await expect(footerEl).toContainText("48 events");
  const [panelBox, footerBox, tableBox] = await Promise.all([
    panel.boundingBox(),
    footerEl.boundingBox(),
    panel
      .getByRole("region", { name: "Sign-in history", exact: true })
      .boundingBox(),
  ]);
  if (!panelBox || !footerBox || !tableBox)
    throw new Error("Sign-in history geometry missing");
  const bottom = panelBox.y + panelBox.height;
  expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(bottom);
  // The table fills the room above the footer; it does not stop at its rows.
  expect(bottom - (footerBox.y + footerBox.height)).toBeLessThan(32);
  expect(tableBox.y + tableBox.height).toBeLessThanOrEqual(footerBox.y);
});

test("without an organization the old Appearance link still opens Preferences", async ({
  page,
}) => {
  await installProfileApi(page, { role: null });
  await page.goto("/settings/appearance");
  await expect(page).toHaveURL(/\/preferences#look$/);
  await expect(
    page.getByRole("combobox", { name: "Timezone", exact: true }),
  ).toBeVisible();
});

test("N11: on a phone each sign-in history event has two lines and the page does not scroll sideways", async ({
  page,
}) => {
  await installProfileApi(page);
  await installSessions(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const events = Array.from({ length: 12 }, (_, index) =>
    signInEvent(index + 1, index === 1 ? "locked_out" : "signed_in"),
  );
  await page.route("**/api/auth/sign-in-events?**", (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get("offset"));
    return route.fulfill({
      json: signInEventPage(events.slice(offset, offset + 20), offset, 12),
    });
  });
  await page.goto("/settings#security");
  const table = signInPanel(page).getByRole("table", {
    name: "Sign-in history",
    exact: true,
  });
  await expect(table.locator("tbody tr")).toHaveCount(12);
  await expect(table.locator("thead")).toBeHidden();
  const rowBox = await table.locator("tbody tr").first().boundingBox();
  expect(rowBox!.height).toBeGreaterThanOrEqual(48);
  expect((await documentSize(page))[0]).toBe(390);
});

test("S4-C2: an empty sign-in history says so, and ending a session reads it again", async ({
  page,
}) => {
  await installProfileApi(page);
  const { ended } = await installSessions(page);
  let reads = 0;
  await page.route("**/api/auth/sign-in-events?**", (route) => {
    reads += 1;
    return route.fulfill({
      json:
        ended.length === 0
          ? signInEventPage([], 0, 0)
          : signInEventPage([signInEvent(1, "session_ended")], 0, 1),
    });
  });
  await page.goto("/settings#security");
  await expect(
    settingsPanel(page).getByText("No sign-in events are recorded yet.", {
      exact: true,
    }),
  ).toBeVisible();
  await settingsPanel(page)
    .getByRole("button", {
      name: "Session actions, Chrome on Windows",
      exact: true,
    })
    .click();
  await page
    .getByRole("menuitem", {
      name: "End session, Chrome on Windows",
      exact: true,
    })
    .click();
  await page
    .getByRole("alertdialog", { name: "End session?" })
    .getByRole("button", { name: "End session", exact: true })
    .click();
  await expect(
    signInPanel(page)
      .getByRole("table", { name: "Sign-in history", exact: true })
      .locator("tbody tr"),
  ).toHaveText([/^Session ended/]);
  expect(reads).toBe(2);
});

test("the photo saves at once, with its own status words beside it", async ({
  page,
}) => {
  const api = await installProfileApi(page);
  const hold = heldResponse();
  api.holdUpload = hold;
  await page.goto("/settings");
  await expect(page.getByLabel("Display name", { exact: true })).toHaveValue(
    "Maya Chen",
  );
  const identity = settingsPanel(page).getByRole("region", {
    name: "Identity",
    exact: true,
  });
  await page.getByLabel("Upload photo", { exact: true }).setInputFiles({
    name: "portrait.png",
    mimeType: "image/png",
    buffer: avatarPng,
  });
  await hold.entered;
  await expect(
    identity.getByRole("button", { name: "Uploading…", exact: true }),
  ).toBeDisabled();
  const photoStatus = identity
    .locator("[data-settings-scroll]")
    .getByRole("status");
  await expect(photoStatus).toHaveText("Uploading…");
  hold.release();
  await expect(photoStatus).toHaveText("Photo saved");
  // The photo is not a draft field, so the Save profile chip stays at rest.
  await expect(footer(page).getByRole("status")).toHaveText("Saved");
  expect(api.writes.at(-1)?.body).toEqual({ avatar_file_id: avatarFileId });
  await identity
    .getByRole("button", { name: "Remove photo", exact: true })
    .click();
  await expect(photoStatus).toHaveText("Photo removed");
  await expect(footer(page).getByRole("status")).toHaveText("Saved");
});

test("the Appearance status says nothing at rest and Saved after a change", async ({
  page,
}) => {
  await installProfileApi(page);
  await page.goto("/preferences#look");
  const appearance = preferencesPanel(page).getByRole("region", {
    name: "Appearance",
    exact: true,
  });
  const motion = appearance.getByRole("switch", { name: "Reduce motion" });
  await expect(motion).toBeEnabled();
  await expect(appearance.getByText("Saved", { exact: true })).toHaveCount(0);
  await motion.click();
  await expect(appearance.getByRole("status")).toHaveText("Saved");
});

test("Start page lists only the sections this account can open, and keeps a hidden saved one readable", async ({
  page,
}) => {
  const api = await installProfileApi(page, { role: "member" });
  api.appearance.start_page = "sandbox";
  await page.goto("/preferences#look");
  const start = page.getByRole("combobox", {
    name: "Start page after sign-in",
    exact: true,
  });
  await expect(start).toBeEnabled();
  await expect(start).toHaveValue("sandbox");
  await expect(start.getByRole("option")).toHaveText([
    "Automatic",
    "Sandbox (not available)",
    "Boards",
    "OpenComms",
    "OpenView",
    "Manage",
  ]);
  await expect(
    start.getByRole("option", { name: "Sandbox (not available)" }),
  ).toBeDisabled();
});

// docs/specs/ux-friction-pass.md DR-7.8 and D-4 (a): the sidebar has no
// Platform group, so a saved "Platform" reads as not available and is kept.
// It still opens Search at sign-in (isolated/auth/workspace-start.spec.ts).
test("UF-C7.5 a saved Start page Platform stays chosen, marked not available, and unchanged", async ({
  page,
}) => {
  const api = await installProfileApi(page, { role: "member" });
  api.appearance.start_page = "platform";
  await page.goto("/preferences#look");
  const start = page.getByRole("combobox", {
    name: "Start page after sign-in",
    exact: true,
  });
  await expect(start).toBeEnabled();
  await expect(start).toHaveValue("platform");
  await expect(start.getByRole("option")).toHaveText([
    "Automatic",
    "Boards",
    "OpenComms",
    "OpenView",
    "Manage",
    "Platform (not available)",
  ]);
  await expect(
    start.getByRole("option", { name: "Platform (not available)" }),
  ).toBeDisabled();
  expect(api.writes).toEqual([]);
});

test("cloud account settings shows the server's session and password rules, read-only", async ({
  page,
}) => {
  await installProfileApi(page, { role: "member" });
  await installSessions(page);
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        ...profileSelf(profileUserA, "member"),
        deployment_mode: "cloud",
      },
    }),
  );
  const changes: unknown[] = [];
  await page.route("**/api/auth/password/change", (route) => {
    changes.push(route.request().postDataJSON());
    return route.fulfill({
      json: { authenticated: true, setup_required: false },
    });
  });
  await page.route("**/api/auth/password-rules", (route) =>
    route.fulfill({
      headers: { "Cache-Control": "no-store" },
      json: { min_length: 14, max_length: 128, mixed_case: true, number: true },
    }),
  );
  await page.route("**/api/auth/session-rules", (route) =>
    route.fulfill({
      headers: { "Cache-Control": "no-store" },
      json: { quiet_minutes: 60, longest_minutes: 43200, most_sessions: 5 },
    }),
  );
  await page.goto("/settings#security");
  const panel = signInPanel(page);
  const rulesRow = panel.getByRole("group", {
    name: "Session rules",
    exact: true,
  });
  await expect(rulesRow.getByRole("listitem")).toHaveText([
    "You are signed out after 1 hour without activity.",
    "A sign-in ends after 30 days.",
    "You can have 5 sign-ins at the same time.",
  ]);
  await expect(
    rulesRow.getByText("These rules are the same for everyone.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(rulesRow.locator("button, input, select, textarea")).toHaveCount(
    0,
  );

  await panel
    .getByRole("button", { name: "Change password", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Change password",
    exact: true,
  });
  const newPassword = dialog.getByLabel("New password", { exact: true });
  await expect(
    dialog.locator("#new-password-guidance").getByRole("listitem"),
  ).toHaveText([
    "14 characters or more: Not met yet",
    "A capital and a small letter: Not met yet",
    "A number: Not met yet",
  ]);
  await expect(newPassword).toHaveAttribute(
    "aria-describedby",
    "new-password-guidance",
  );
  // Both fields are checked together; focus goes to the first problem.
  const currentPassword = dialog.getByLabel("Current password", {
    exact: true,
  });
  await dialog
    .getByRole("button", { name: "Change password", exact: true })
    .click();
  await expect(currentPassword).toBeFocused();
  await expect(currentPassword).toHaveAttribute("aria-invalid", "true");
  await expect(newPassword).toHaveAttribute("aria-invalid", "true");
  await currentPassword.fill("current password value");
  await newPassword.fill("lowercase password only");
  await dialog
    .getByRole("button", { name: "Change password", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "Use a capital and a small letter, and a number.",
  );
  expect(changes).toEqual([]);

  const accepted = "A capital pass word 1";
  await newPassword.fill(accepted);
  await dialog
    .getByRole("button", { name: "Change password", exact: true })
    .click();
  await expect
    .poll(() => changes)
    .toEqual([
      {
        current_password: "current password value",
        password: accepted,
      },
    ]);
});

test("cloud account settings shows a quiet retry when the session rules read fails", async ({
  page,
}) => {
  await installProfileApi(page, { role: "member" });
  await installSessions(page);
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        ...profileSelf(profileUserA, "member"),
        deployment_mode: "cloud",
      },
    }),
  );
  await page.route("**/api/auth/password-rules", (route) =>
    route.fulfill({
      json: { min_length: 12, max_length: 128, mixed_case: true, number: true },
    }),
  );
  let attempts = 0;
  await page.route("**/api/auth/session-rules", (route) => {
    attempts += 1;
    if (attempts === 1)
      return route.fulfill({
        status: 503,
        json: { detail: "The rules are unavailable" },
      });
    return route.fulfill({
      json: { quiet_minutes: 45, longest_minutes: null, most_sessions: null },
    });
  });
  await page.goto("/settings#security");
  const rulesRow = signInPanel(page).getByRole("group", {
    name: "Session rules",
    exact: true,
  });
  await expect(
    rulesRow.getByText("Session rules could not be loaded.", { exact: true }),
  ).toBeVisible();
  await expect(rulesRow.getByRole("alert")).toHaveCount(0);
  await rulesRow
    .getByRole("button", { name: "Try again: session rules", exact: true })
    .click();
  await expect(rulesRow.getByRole("listitem")).toHaveText([
    "You are signed out after 45 minutes without activity.",
  ]);
  expect(attempts).toBe(2);
});

test("cloud server admin also sees the session and password rules in Account settings", async ({
  page,
}) => {
  const serverAdminId = "00000000-0000-4000-8000-000000000901";
  await signedInAsServerAdmin(page);
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        ...profileSelf(serverAdminId, null),
        operator: true,
        deployment_mode: "cloud",
      },
    }),
  );
  await page.route("**/api/auth/sessions", (route) =>
    route.fulfill({
      headers: { "Cache-Control": "no-store" },
      json: [],
    }),
  );
  await page.route("**/api/auth/password-rules", (route) =>
    route.fulfill({
      json: { min_length: 12, max_length: 128, mixed_case: true, number: true },
    }),
  );
  await page.route("**/api/auth/session-rules", (route) =>
    route.fulfill({
      json: { quiet_minutes: 60, longest_minutes: null, most_sessions: null },
    }),
  );
  await page.goto("/settings");
  const panel = signInPanel(page);
  await expect(
    panel
      .getByRole("group", { name: "Session rules", exact: true })
      .getByRole("listitem"),
  ).toHaveText(["You are signed out after 1 hour without activity."]);
  await panel
    .getByRole("button", { name: "Change password", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Change password",
    exact: true,
  });
  await expect(
    dialog.locator("#new-password-guidance").getByRole("listitem"),
  ).toHaveText([
    "12 characters or more: Not met yet",
    "A capital and a small letter: Not met yet",
    "A number: Not met yet",
  ]);
});

test("on-premise account settings sends neither rules request and keeps the present password text", async ({
  page,
}) => {
  await installProfileApi(page, { role: "member" });
  await installSessions(page);
  const ruleReads: string[] = [];
  await page.route(
    (url) =>
      url.pathname === "/api/auth/password-rules" ||
      url.pathname === "/api/auth/session-rules",
    (route) => {
      ruleReads.push(new URL(route.request().url()).pathname);
      return route.fulfill({ status: 404, json: { detail: "Not Found" } });
    },
  );
  await page.goto("/settings#security");
  await expect(page.getByLabel("Phone", { exact: true })).toHaveValue(
    "+1 555 0101",
  );
  const panel = signInPanel(page);
  await expect(
    panel.getByRole("group", { name: "Session rules", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("Session rules", { exact: true })).toHaveCount(0);
  await panel
    .getByRole("button", { name: "Change password", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Change password",
    exact: true,
  });
  const newPassword = dialog.getByLabel("New password", { exact: true });
  await expect(newPassword).toHaveAttribute(
    "aria-describedby",
    "new-password-guidance",
  );
  await expect(dialog.locator("#new-password-guidance")).toHaveText(
    "Use 12 to 128 characters.",
  );
  expect(ruleReads).toEqual([]);
});
