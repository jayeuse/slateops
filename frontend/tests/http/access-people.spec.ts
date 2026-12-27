import { personColorIndex } from "../../src/lib/person-color";
import {
  defaultOrganization,
  expect,
  expectNoHorizontalScroll,
  heldResponse,
  test,
  type Page,
  answeredHeaders,
  serverBanner,
  expectAnsweredReference,
} from "./helpers/test";

import {
  addPeople,
  DAY,
  created,
  fixtureId,
  group,
  ids,
  listPage,
  mockAccessApi,
  openSheetAdvanced,
  person,
} from "./helpers/access-api";
import {
  expectOpenEventStream,
  installOpenViewEventSource,
  sendOpenViewEvent,
} from "./helpers/openview-event-source";
import { openedSheet } from "./helpers/settled";

// The People tab against the mocked Access API (see helpers/access-api.ts).

function panel(page: Page, name: string) {
  return page.getByRole("dialog", { name });
}

async function openPerson(page: Page, name: string) {
  await page
    .getByRole("table", { name: "People" })
    .getByRole("button", { name: `Manage ${name}`, exact: true })
    .click();
  await expect(panel(page, name)).toBeVisible();
  await openedSheet(panel(page, name));
}

async function recordedTime(page: Page, value: string) {
  return page.evaluate(
    (instant) =>
      new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(instant)),
    value,
  );
}

/**
 * A recorded fact in the open person sheet's Details tab. The 40px row keeps
 * relative last activity and two-step On or Off; the sheet keeps the
 * recorded times, the session count and the recorded two-step status.
 */
async function expectRecordedFact(
  page: Page,
  name: string,
  label: string,
  expected: string | RegExp,
) {
  const sheet = await openedSheet(panel(page, name));
  await sheet.getByRole("tab", { name: "Details", exact: true }).click();
  await expect(
    sheet
      .getByRole("region", { name: "Recorded activity", exact: true })
      .getByText(label, { exact: true })
      .locator("+ dd"),
  ).toHaveText(expected);
}

test("the directory shows role, status, groups and derived departments, and searches", async ({
  page,
}) => {
  // The Departments column shows from 1440px.
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockAccessApi(page);
  await page.goto("/access?view=people");

  const table = page.getByRole("table", { name: "People" });
  const ben = table.getByRole("row", { name: /Ben Cruz/ });
  await expect(ben).toContainText("Member");
  await expect(ben).toContainText("Active");
  await expect(ben).toContainText("Finance readers+1 more group");
  await expect(ben).toContainText("Inventory, Finance");

  const ana = table.getByRole("row", { name: /Ana Santos/ });
  await expect(ana).toContainText("Guest");
  await expect(ana).toContainText(/Ends /);
  await expect(table.getByRole("row", { name: /cy/ })).toContainText("Invited");
  await expect(table.getByRole("row", { name: /Rosa Reyes/ })).toContainText(
    "All departments",
  );

  await page.getByRole("searchbox", { name: "Search people" }).fill("clerk");
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table.getByRole("row", { name: /Ben Cruz/ })).toBeVisible();
});

test("a person link opens their panel, and the old identities link still works", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.goto(`/access?view=people&user=${ids.ben}`);
  await expect(panel(page, "Ben Cruz")).toBeVisible();
  await openedSheet(panel(page, "Ben Cruz"));
  await page.getByRole("button", { name: "Close" }).click();
  await expect(panel(page, "Ben Cruz")).toBeHidden();
  await expect(page).toHaveURL(/\/access\?view=people$/);

  await page.goto(`/access?view=identities&user=${ids.ana}`);
  // The open panel hides the page from the accessibility tree.
  await expect(page.locator('[data-slot="page-title"]')).toHaveText("People");
  await expect(panel(page, "Ana Santos")).toBeVisible();
});

test("the whole row opens a person, and the name reads as body text, not a link", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.goto("/access?view=people");
  const row = page
    .getByRole("table", { name: "People" })
    .getByRole("row", { name: /Ben Cruz/ });
  await expect(row.locator('[data-slot="avatar"]')).toHaveAttribute(
    "data-person-color",
    String(personColorIndex(ids.ben)),
  );
  await expect(row.locator('[data-slot="avatar-fallback"]')).toHaveText("BC");
  const name = row.getByText("Ben Cruz", { exact: true });
  await name.hover();
  const ink = await name.evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, underline: style.textDecorationLine };
  });
  const body = await row
    .getByText("Member", { exact: true })
    .evaluate((element) => getComputedStyle(element).color);
  expect(ink).toEqual({ color: body, underline: "none" });

  // The open button's hit area covers the row, so click the row where the
  // email sits; the button receives the click.
  await expect(row).toBeVisible();
  const rowBox = (await row.boundingBox())!;
  const emailBox = (await row.getByText("ben@example.com").boundingBox())!;
  await row.click({
    position: {
      x: emailBox.x - rowBox.x + emailBox.width / 2,
      y: emailBox.y - rowBox.y + emailBox.height / 2,
    },
  });
  await expect(panel(page, "Ben Cruz")).toBeVisible();
});

test("a group chip opens that group's members", async ({ page }) => {
  await mockAccessApi(page);
  await page.goto(`/access?view=people&user=${ids.ben}`);
  await openedSheet(panel(page, "Ben Cruz"));
  await panel(page, "Ben Cruz")
    .getByRole("list", { name: "Groups" })
    .getByRole("link", { name: "Finance readers" })
    .click();

  await expect(page).toHaveURL(
    new RegExp(`/access\\?view=groups&group=${ids.readers}&tab=members$`),
  );
  const sheet = page.getByRole("dialog", { name: "Finance readers" });
  await expect(sheet.getByRole("tab", { name: "Members" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(page).toHaveURL(/\/access\?view=groups$/);
});

test("inviting a member sends the chosen groups", async ({ page }) => {
  const api = await mockAccessApi(page);
  await page.goto("/access?view=people");

  await page.getByRole("button", { name: "Invite person" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite a person" });
  await dialog.getByLabel("Email").fill("eve.stone@example.com");
  await expect(dialog.getByLabel("Username")).toHaveValue("eve_stone");
  await dialog.getByLabel("Name", { exact: true }).fill("Eve Stone");
  // The group search shows what it searches, under a name of its own.
  await expect(
    dialog.getByRole("searchbox", {
      name: "Search invitation groups",
      exact: true,
    }),
  ).toHaveAttribute("placeholder", "Search groups");
  await dialog.getByRole("checkbox", { name: "Finance readers" }).click();
  await dialog.getByRole("button", { name: "Send invitation" }).click();

  await expect(dialog).toBeHidden();
  expect(api.sent("POST", "/api/auth/invitations")[0]?.body).toEqual({
    email: "eve.stone@example.com",
    username: "eve_stone",
    role: "member",
    display_name: "Eve Stone",
    group_ids: [ids.readers],
  });
  await expect(
    page.getByRole("table", { name: "People" }).getByRole("row", {
      name: /eve_stone/,
    }),
  ).toContainText("Invited");
});

test("UF-C10.1 Invite says what each group gives under its name on a phone, and still sends group IDs only", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await mockAccessApi(page);
  const committee = group(
    fixtureId(171),
    "Regional operations and finance oversight committee",
    [],
    [
      { department_id: ids.finance, module_id: null, level: "read" },
      { department_id: ids.inventory, module_id: null, level: "write" },
      {
        department_id: fixtureId(201),
        module_id: null,
        level: "manage",
        department_name: "Operations",
      },
      {
        department_id: fixtureId(202),
        module_id: null,
        level: "read",
        department_name: "Sales",
      },
    ],
  );
  api.groups.set(committee.id, committee);
  const starters = group(fixtureId(172), "New starters", [], []);
  api.groups.set(starters.id, starters);
  await page.goto("/access?view=people");

  await page.getByRole("button", { name: "Invite person" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite a person" });
  await dialog.getByLabel("Email").fill("eve.stone@example.com");
  const readers = dialog.getByRole("checkbox", {
    name: "Finance readers",
    exact: true,
  });
  await expect(readers).toHaveAccessibleDescription("Finance · Read");
  const clerks = dialog.getByRole("checkbox", {
    name: "Inventory clerks",
    exact: true,
  });
  await expect(clerks).toHaveAccessibleDescription("Inventory · Write");
  await expect(
    dialog.getByRole("checkbox", { name: "New starters", exact: true }),
  ).toHaveAccessibleDescription("Gives no access yet");
  const line = dialog.getByText("Finance · Read, Inventory · Write +2 more", {
    exact: true,
  });
  await expect(
    dialog.getByRole("checkbox", {
      name: "Regional operations and finance oversight committee",
      exact: true,
    }),
  ).toHaveAccessibleDescription("Finance · Read, Inventory · Write +2 more");
  // The long line wraps inside the phone dialog instead of running off it.
  await line.scrollIntoViewIfNeeded();
  const box = (await line.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await expectNoHorizontalScroll(page);

  await dialog.getByLabel("Role").selectOption("guest");
  await expect(clerks).toHaveAccessibleDescription(
    "Inventory · Read (guest limit)",
  );
  await dialog.getByLabel("Role").selectOption("member");
  await readers.click();
  await dialog.getByRole("button", { name: "Send invitation" }).click();
  await expect(dialog).toBeHidden();
  expect(api.sent("POST", "/api/auth/invitations")[0]?.body).toEqual({
    email: "eve.stone@example.com",
    username: "eve_stone",
    role: "member",
    group_ids: [ids.readers],
  });
});

test("the invitation shows the username rule only with a username error", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  await page.goto("/access?view=people");
  await page.getByRole("button", { name: "Invite person" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite a person" });
  const username = dialog.getByLabel("Username");
  await expect(dialog.getByText("Access comes from groups.")).toBeVisible();
  await expect(dialog).not.toContainText("3 to 100 letters");
  await expect(username).toHaveAccessibleDescription("");

  await dialog.getByLabel("Email").fill("eve.stone@example.com");
  await username.fill("e!");
  await dialog.getByRole("button", { name: "Send invitation" }).click();
  await expect(username).toHaveAccessibleDescription(
    "Use 3 to 100 letters, numbers, hyphens, or underscores.",
  );
  await username.fill("");
  await dialog.getByRole("button", { name: "Send invitation" }).click();
  await expect(username).toHaveAccessibleDescription(
    "Enter a username of 3 to 100 letters, numbers, hyphens, or underscores.",
  );
  expect(api.sent("POST", "/api/auth/invitations")).toHaveLength(0);
});

test("an existing account invitation reports in-app delivery without promising email", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.route("**/api/auth/invitations", async (route) => {
    await route.fulfill({
      status: 201,
      json: {
        user: person({
          id: ids.ben,
          username: "ben",
          email: "ben@example.com",
          status: "pending",
        }),
        delivery: "in_app",
      },
    });
  });
  await page.goto("/access?view=people");
  await page.getByRole("button", { name: "Invite person" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite a person" });
  await dialog.getByLabel("Email").fill("ben@example.com");
  await dialog.getByRole("button", { name: "Send invitation" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByText(
      "ben@example.com can accept this invitation when signed in.",
    ),
  ).toBeVisible();
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    for (const theme of ["light", "dark"]) {
      await page.evaluate((mode) => {
        document.documentElement.classList.toggle("dark", mode === "dark");
      }, theme);
      await expectNoHorizontalScroll(page);
      await expect(
        page.getByText(
          "ben@example.com can accept this invitation when signed in.",
        ),
      ).toBeVisible();
      await page.screenshot({
        animations: "disabled",
        path: test
          .info()
          .outputPath(`in-app-invitation-${viewport.width}-${theme}.png`),
      });
    }
  }
});

test("a guest invitation needs a sponsor and starts from the workspace guest length", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  await page.goto("/access?view=people");

  await page.getByRole("button", { name: "Invite person" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite a person" });
  await dialog.getByLabel("Email").fill("gus@example.com");
  await dialog.getByLabel("Role").selectOption("guest");
  const days = dialog.getByLabel("Access length in days");
  await expect(days).toHaveValue("45");

  await dialog.getByRole("button", { name: "Send invitation" }).click();
  await expect(dialog.getByText("Choose a sponsor.")).toBeVisible();
  expect(api.sent("POST", "/api/auth/invitations")).toHaveLength(0);

  await days.fill("400");
  await dialog.getByRole("combobox", { name: "Sponsor", exact: true }).click();
  await page.getByRole("option", { name: "Ben Cruz", exact: true }).click();
  await dialog.getByRole("button", { name: "Send invitation" }).click();
  await expect(
    dialog.getByText("Enter a whole number from 1 to 365."),
  ).toBeVisible();

  await days.fill("45");
  const before = Date.now();
  await dialog.getByRole("button", { name: "Send invitation" }).click();
  await expect(dialog).toBeHidden();
  const body = api.sent("POST", "/api/auth/invitations")[0]?.body as {
    role: string;
    sponsor_user_id: string;
    expires_at: string;
    group_ids?: string[];
  };
  expect(body).toMatchObject({ role: "guest", sponsor_user_id: ids.ben });
  const expires = Date.parse(body.expires_at) - before;
  expect(expires).toBeGreaterThan(45 * DAY - 60_000);
  expect(expires).toBeLessThan(45 * DAY + 60_000);
});

test("a role change that meets a newer save asks which value to keep", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  await page.goto(`/access?view=people&user=${ids.ben}`);
  const sheet = await openedSheet(panel(page, "Ben Cruz"));

  await sheet.getByLabel("Role").selectOption("admin");
  await sheet.getByLabel("Job title").fill("Lead");
  // Someone else renamed the job title after this panel opened.
  const ben = api.users.get(ids.ben);
  if (ben) api.users.set(ids.ben, { ...ben, job_title: "Manager" });
  await sheet.getByRole("button", { name: "Save changes" }).click();

  const conflict = page.getByRole("dialog", { name: "This person changed" });
  await expect(conflict).toContainText("Manager");
  await expect(conflict).toContainText("Lead");
  expect(api.sent("PATCH", `/api/users/${ids.ben}`)).toHaveLength(0);
  await conflict.getByRole("button", { name: "Use draft" }).click();
  await conflict.getByRole("button", { name: "Use these versions" }).click();

  await expect(conflict).toBeHidden();
  expect(api.sent("PATCH", `/api/users/${ids.ben}`)[0]?.body).toEqual({
    job_title: "Lead",
    role: "admin",
  });
  // Nothing is left to save, so Save goes.
  await expect(
    sheet.getByRole("button", { name: /^(Save changes|Saving…)$/ }),
  ).toHaveCount(0);
});

test("a save refused as stale re-reads the person before asking again", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  let refused = false;
  api.on("PATCH", `/api/users/${ids.ben}`, async (route) => {
    if (refused) return "next";
    refused = true;
    // The server saw a newer version: someone set another job title.
    const ben = api.users.get(ids.ben);
    if (ben) api.users.set(ids.ben, { ...ben, job_title: "Manager" });
    await route.fulfill({
      status: 412,
      json: { detail: "Precondition failed" },
    });
  });
  await page.goto(`/access?view=people&user=${ids.ben}`);
  const sheet = await openedSheet(panel(page, "Ben Cruz"));
  await sheet.getByLabel("Job title").fill("Lead");
  await sheet.getByRole("button", { name: "Save changes" }).click();

  const conflict = page.getByRole("dialog", { name: "This person changed" });
  await expect(conflict).toContainText("Manager");
  await conflict.getByRole("button", { name: "Keep current" }).click();
  await conflict.getByRole("button", { name: "Use these versions" }).click();
  await expect(conflict).toBeHidden();
  // Keeping the saved value leaves nothing to send.
  expect(api.sent("PATCH", `/api/users/${ids.ben}`)).toHaveLength(1);
  await expect(sheet.getByLabel("Job title")).toHaveValue("Manager");
});

test("disabling sends the status and a refusal shows the server's reason", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.on("PATCH", `/api/users/${ids.dee}`, (route) =>
    route.fulfill({
      status: 409,
      json: { detail: "At least one active administrator must remain" },
    }),
  );
  const disabling = heldResponse();
  api.on("PATCH", `/api/users/${ids.ben}`, async () => {
    disabling.enter();
    await disabling.released;
    return "next" as const;
  });
  await page.goto(`/access?view=people&user=${ids.ben}`);
  const sheet = await openedSheet(panel(page, "Ben Cruz"));
  await openSheetAdvanced(sheet);
  await sheet.getByRole("button", { name: "Disable" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Disable account?" });
  await confirm.getByRole("button", { name: "Disable account" }).click();
  // The dialog names what is running until the server answers.
  await disabling.entered;
  await expect(
    confirm.getByRole("button", { name: "Disabling…", exact: true }),
  ).toHaveAttribute("aria-busy", "true");
  disabling.release();
  await expect(confirm).toBeHidden();
  expect(api.sent("PATCH", `/api/users/${ids.ben}`)[0]?.body).toEqual({
    status: "disabled",
  });
  // Focus lands on the action that replaced Disable.
  await expect(sheet.getByRole("button", { name: "Enable" })).toBeFocused();
  await sheet.getByRole("button", { name: "Close" }).click();

  await openPerson(page, "Dee Lim");
  await panel(page, "Dee Lim").getByRole("button", { name: "Disable" }).click();
  const refused = page.getByRole("alertdialog", { name: "Disable account?" });
  await refused.getByRole("button", { name: "Disable account" }).click();
  await expect(refused.getByRole("alert")).toContainText(
    "At least one active administrator must remain.",
  );
});

test("the disable and delete confirmations count the private sheets that will open, never blocking on the count", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  let answer: { status: number; json: unknown } = {
    status: 200,
    json: { opening_count: 3 },
  };
  const impactReads: string[] = [];
  api.on("GET", `/api/users/${ids.ben}/worksheet-impact`, (route) => {
    impactReads.push(route.request().url());
    return route.fulfill(answer);
  });
  await page.goto(`/access?view=people&user=${ids.ben}`);
  const sheet = await openedSheet(panel(page, "Ben Cruz"));
  await openSheetAdvanced(sheet);

  await sheet.getByRole("button", { name: "Disable" }).click();
  const disable = page.getByRole("alertdialog", { name: "Disable account?" });
  await expect(disable).toContainText("Ben Cruz is signed out everywhere");
  await expect(disable).toContainText(
    "3 private sheets will open read-only to everyone who can read their records or modules.",
  );
  await disable.getByRole("button", { name: "Cancel" }).click();

  // The removal confirmation counts them too (L5, SH-15).
  answer = { status: 200, json: { opening_count: 1 } };
  await sheet.getByRole("button", { name: "Delete" }).click();
  const remove = page.getByRole("alertdialog", { name: "Delete account?" });
  await expect(remove).toContainText("Ben Cruz is signed out everywhere");
  await expect(remove).toContainText(
    "1 private sheet will open read-only to everyone who can read its record or module.",
  );
  await remove.getByRole("button", { name: "Cancel" }).click();

  // Zero sheets: the line does not show.
  answer = { status: 200, json: { opening_count: 0 } };
  const zero = page.waitForResponse(/worksheet-impact/);
  await sheet.getByRole("button", { name: "Delete" }).click();
  await zero;
  await expect(remove).toContainText("signed out everywhere");
  await expect(remove.getByText(/private sheet/)).toHaveCount(0);
  await remove.getByRole("button", { name: "Cancel" }).click();

  // A failed count shows nothing and the action still runs.
  answer = { status: 503, json: { detail: "Service unavailable" } };
  const failed = page.waitForResponse(/worksheet-impact/);
  await sheet.getByRole("button", { name: "Disable" }).click();
  await failed;
  await expect(disable.getByText(/private sheet/)).toHaveCount(0);
  await disable.getByRole("button", { name: "Disable account" }).click();
  await expect(disable).toBeHidden();
  expect(api.sent("PATCH", `/api/users/${ids.ben}`)[0]?.body).toEqual({
    status: "disabled",
  });
  expect(impactReads).toHaveLength(4);
});

test("the signed-in administrator cannot disable or delete themselves", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.goto(`/access?view=people&user=${ids.rosa}`);
  const sheet = panel(page, "Rosa Reyes");
  await expect(sheet).toContainText("This is your account.");
  await expect(sheet.getByRole("button", { name: "Disable" })).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await expect(sheet).toContainText("are not members of groups");
});

test("the access panel names the level and its groups, full access for administrators, and the guest limit", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.goto(`/access?view=people&user=${ids.ben}`);
  let sheet = await openedSheet(panel(page, "Ben Cruz"));
  await sheet.getByRole("tab", { name: "Access" }).click();
  const entries = sheet.getByRole("list", { name: "Access by department" });
  await expect(entries.getByRole("listitem")).toHaveCount(1);
  await expect(entries).toContainText("Inventory");
  await expect(entries).toContainText("Prices");
  await expect(entries).toContainText("Write");
  await expect(entries).toContainText("From Inventory clerks (Write)");
  await sheet.getByRole("button", { name: "Close" }).click();

  await openPerson(page, "Ana Santos");
  sheet = panel(page, "Ana Santos");
  await sheet.getByRole("tab", { name: "Access" }).click();
  await expect(
    sheet.getByRole("list", { name: "Access by department" }),
  ).toContainText("All modules");
  await expect(sheet.getByText("Guest limit")).toBeVisible();
  await expect(sheet).toContainText("Guests can only read.");
  await sheet.getByRole("button", { name: "Close" }).click();

  await openPerson(page, "Dee Lim");
  sheet = panel(page, "Dee Lim");
  await sheet.getByRole("tab", { name: "Access" }).click();
  await expect(sheet.getByText("Full access", { exact: true })).toBeVisible();
});

test("a deleted person shows no access and offers a restore", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  await page.goto(`/access?view=people&user=${ids.eli}`);
  const sheet = await openedSheet(panel(page, "Eli Tan"));
  await expect(sheet.getByText("Deleted", { exact: true })).toBeVisible();
  await openSheetAdvanced(sheet);
  await expect(sheet.getByRole("button", { name: "Restore" })).toBeVisible();
  await sheet.getByRole("tab", { name: "Access" }).click();
  await expect(sheet).toContainText("Deleted people have no access.");
  expect(api.sent("GET", `/api/users/${ids.eli}/access`)).toHaveLength(0);
});

test("unsaved details warn before a reload, survive it, and ask before they are discarded", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.goto(`/access?view=people&user=${ids.ben}`);
  await openedSheet(panel(page, "Ben Cruz"));
  const details = panel(page, "Ben Cruz").getByRole("tab", {
    name: "Details",
  });
  await expect(details).toHaveAccessibleName("Details");
  await panel(page, "Ben Cruz").getByLabel("Job title").fill("Team lead");
  await expect(details).toHaveAccessibleName(/^Details\s*, unsaved changes$/);

  // A reload or tab close gets the browser's warning while the draft is open.
  const warns = () =>
    page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
  expect(await warns()).toBe(true);
  await page.reload();
  const sheet = await openedSheet(panel(page, "Ben Cruz"));
  await expect(sheet.getByLabel("Job title")).toHaveValue("Team lead");

  // Closing the panel, by button or Escape, asks first.
  await sheet.getByRole("button", { name: "Close" }).click();
  const discard = page.getByRole("alertdialog", {
    name: "Discard unsaved changes?",
  });
  await discard.getByRole("button", { name: "Keep editing" }).click();
  await expect(sheet.getByLabel("Job title")).toHaveValue("Team lead");
  await page.keyboard.press("Escape");
  await discard.getByRole("button", { name: "Discard changes" }).click();
  await expect(sheet).toBeHidden();
  expect(await warns()).toBe(false);

  // The discarded draft does not come back.
  await openPerson(page, "Ben Cruz");
  await expect(panel(page, "Ben Cruz").getByLabel("Job title")).toHaveValue(
    "Clerk",
  );
});

test("a save that got no answer is held for review instead of being sent again", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.on("PATCH", `/api/users/${ids.ben}`, (route) => route.abort());
  await page.goto(`/access?view=people&user=${ids.ben}`);
  let sheet = await openedSheet(panel(page, "Ben Cruz"));
  await sheet.getByLabel("Job title").fill("Team lead");
  await sheet.getByRole("button", { name: "Save changes" }).click();

  await expect(sheet.getByRole("alert")).toContainText(
    "This change to the person may have completed.",
  );
  // No answer at all: the shell says the server cannot be reached.
  await expect(serverBanner(page)).toBeVisible();
  // The request may still land, so this tab cannot clear it yet.
  await expect(
    sheet.getByRole("button", { name: "Reload Access to review" }),
  ).toBeVisible();
  await expect(
    sheet.getByRole("button", { name: /^(Save changes|Saving…)$/ }),
  ).toHaveCount(0);

  await page.reload();
  sheet = await openedSheet(panel(page, "Ben Cruz"));
  await expect(
    sheet.getByRole("region", { name: "Saved person draft" }),
  ).toContainText("Team lead");
  await sheet.getByRole("button", { name: "Discard after review" }).click();
  await expect(sheet.getByLabel("Job title")).toHaveValue("Clerk");
  expect(api.sent("PATCH", `/api/users/${ids.ben}`)).toHaveLength(1);
});

test("the directory offers a retry after a failed load and explains a refusal", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  let failing = true;
  api.on("GET", "/api/users", async (route) => {
    if (!failing) return "next";
    await route.fulfill({
      status: 500,
      headers: answeredHeaders,
      json: { detail: "boom" },
    });
  });
  await page.goto("/access?view=people");
  const failed = page.getByRole("alert").filter({
    hasText: "People could not be loaded",
  });
  await expect(failed).toBeVisible();
  await expect(failed).not.toContainText("boom");
  await expectAnsweredReference(failed);
  failing = false;
  await failed.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("table", { name: "People" }).getByRole("row", {
      name: /Ben Cruz/,
    }),
  ).toBeVisible();

  api.on("GET", "/api/users", (route) =>
    route.fulfill({ status: 403, json: { detail: "Forbidden" } }),
  );
  await page.reload();
  await expect(
    page.getByText("Only administrators can see people"),
  ).toBeVisible();
});

test("closing an invitation with details asks before discarding them", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  await page.goto("/access?view=people");
  await page.getByRole("button", { name: "Invite person" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite a person" });
  await dialog.getByLabel("Email").fill("zed@example.com");

  await page.keyboard.press("Escape");
  const discard = page.getByRole("alertdialog", {
    name: "Discard invitation?",
  });
  await discard.getByRole("button", { name: "Keep editing" }).click();
  await expect(dialog.getByLabel("Email")).toHaveValue("zed@example.com");

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await discard.getByRole("button", { name: "Discard changes" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Invite person" }).click();
  await expect(dialog.getByLabel("Email")).toHaveValue("");
  expect(api.sent("POST", "/api/auth/invitations")).toHaveLength(0);
});

for (const width of [1440, 390])
  test(`the People tab fits a ${width}px screen without sideways scrolling`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width > 400 ? 900 : 844 });
    await mockAccessApi(page);
    await page.goto(`/access?view=people`);
    await expect(
      page
        .getByRole("region", {
          name: "Search people controls",
          exact: true,
        })
        .getByRole("button", { name: /^Status:/ }),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);

    await page
      .getByRole("button", { name: "Manage Ben Cruz", exact: true })
      .filter({ visible: true })
      .click();
    const sheet = await openedSheet(panel(page, "Ben Cruz"));
    await expect(sheet).toBeVisible();
    const box = await sheet.boundingBox();
    if (width === 390) expect(box?.width).toBeCloseTo(390, 0);
    else expect(box?.width).toBeLessThan(width / 2);
    await expectNoHorizontalScroll(page);
  });

test("a live users update with two pages loaded runs one page-1 fetch, keeps rows still, and clears all rows on 403", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page, { autoResync: true });
  const api = await mockAccessApi(page);
  api.on("GET", "/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: ids.rosa,
        organization_id: defaultOrganization.org_id,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  api.users.clear();
  addPeople(api, 120, 700);
  const firstId = fixtureId(700);

  await page.goto("/access?view=people");
  await expectOpenEventStream(page);
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);

  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table.locator("tbody tr")).toHaveCount(95);

  const focusedRow = table.getByRole("button", {
    name: "Manage Later 050",
    exact: true,
  });
  await focusedRow.focus();
  const scrollBefore = await scroller.evaluate((el) => el.scrollTop);
  const readsBefore = api.listReads.length;

  api.users.set(firstId, {
    ...api.users.get(firstId)!,
    display_name: "Aaa Updated First Person",
  });
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  await expect.poll(() => api.listReads.length).toBe(readsBefore + 1);
  expect(api.listReads.at(-1)?.get("offset")).toBe("0");
  expect(api.listReads.at(-1)?.get("limit")).toBe("50");

  const notice = page
    .getByRole("status")
    .filter({ hasText: "New updates available" });
  await expect(notice).toBeVisible();
  await expect(
    notice.getByRole("button", { name: "Refresh", exact: true }),
  ).toBeVisible();
  // Rows, scroll position and focus stay completely still until Refresh.
  await expect(table.locator("tbody tr")).toHaveCount(95);
  await expect(table).not.toContainText("Aaa Updated First Person");
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(scrollBefore);
  await expect(focusedRow).toBeFocused();

  // Open a sheet draft and verify another live update preserves it.
  await focusedRow.click();
  const sheet = await openedSheet(panel(page, "Later 050"));
  const jobTitle = sheet.getByLabel("Job title", { exact: true });
  await jobTitle.fill("Unsaved draft title");
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  await expect(jobTitle).toHaveValue("Unsaved draft title");
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "Discard unsaved changes?" })
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await expect(sheet).toBeHidden();

  await notice.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(notice).toHaveCount(0);
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await expect(table).toContainText("Aaa Updated First Person");
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(
    page.getByRole("searchbox", { name: "Search people", exact: true }),
  ).toBeFocused();

  // Load 2 pages again, then answer 403 to the live page-1 check: all rows go.
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table.locator("tbody tr")).toHaveCount(95);
  api.on("GET", "/api/users", (route) =>
    route.fulfill({ status: 403, json: { detail: "Forbidden" } }),
  );
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  await expect(table).toHaveCount(0);
  await expect(
    page.getByText("Only administrators can see people", { exact: true }),
  ).toBeVisible();
});

test("a live users update at the top of page 1 refreshes silently without showing the notice", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page, { autoResync: true });
  const api = await mockAccessApi(page);
  api.on("GET", "/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: ids.rosa,
        organization_id: defaultOrganization.org_id,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  api.users.clear();
  addPeople(api, 60, 700);
  const firstId = fixtureId(700);

  await page.goto("/access?view=people");
  await expectOpenEventStream(page);
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const readsBefore = api.listReads.length;

  api.users.set(firstId, {
    ...api.users.get(firstId)!,
    display_name: "Aaa Silent Updated Person",
  });
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  await expect.poll(() => api.listReads.length).toBe(readsBefore + 1);
  await expect(table).toContainText("Aaa Silent Updated Person");
  await expect(
    page.getByRole("status").filter({ hasText: "New updates available" }),
  ).toHaveCount(0);
});

for (const order of ["before", "after"] as const) {
  test(`own edit, disable, two-step reset, and delete on page 3 keep pages loaded and keep the updates notice when the event arrives ${order} the answer`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installOpenViewEventSource(page, { autoResync: true });
    const api = await mockAccessApi(page);
    api.on("GET", "/api/auth/session", (route) =>
      route.fulfill({
        json: {
          authenticated: true,
          user_id: ids.rosa,
          organization_id: defaultOrganization.org_id,
          default_organization_blocked: null,
          setup_required: false,
        },
      }),
    );
    let mfaResetDone = false;
    api.on("GET", "/api/auth/mfa", (route) =>
      route.fulfill({
        json: {
          user_id: ids.rosa,
          assurance_level: "aal2",
          required: false,
          policy_required: false,
          required_since: null,
          enrollment_deadline: null,
          factors: [],
        },
      }),
    );
    api.users.clear();
    addPeople(api, 150, 700);
    const targetId = fixtureId(700 + 119);
    const nextId = fixtureId(700 + 120);
    const targetSessions = [
      {
        id: fixtureId(1600),
        created_at: created,
        refreshed_at: created,
        expires_at: "2026-11-01T00:00:00Z",
        user_agent: "Work laptop",
        ip_address: "198.51.100.42",
        current: false,
      },
      {
        id: fixtureId(1601),
        created_at: created,
        refreshed_at: created,
        expires_at: "2026-11-01T00:00:00Z",
        user_agent: "Phone browser",
        ip_address: "198.51.100.43",
        current: false,
      },
    ];
    api.monitoring.set(targetId, {
      active_session_count: 2,
      mfa_verified_totp: true,
      mfa_observed_at: created,
      last_sign_in_at: created,
      last_active_at: created,
    });
    api.on("GET", `/api/users/${targetId}/sessions`, (route) =>
      route.fulfill({
        json: {
          items: targetSessions,
          pagination: {
            limit: 10,
            offset: 0,
            count: targetSessions.length,
            total: targetSessions.length,
            has_more: false,
            total_is_capped: false,
          },
        },
      }),
    );
    api.on(
      "DELETE",
      `/api/users/${targetId}/sessions/${fixtureId(1600)}`,
      async (route) => {
        targetSessions.splice(0, 1);
        const current = api.monitoring.get(targetId)!;
        api.monitoring.set(targetId, {
          ...current,
          active_session_count: targetSessions.length,
        });
        if (order === "before") {
          await sendOpenViewEvent(page, "invalidate", { entity: "users" });
        }
        await route.fulfill({ status: 204, body: "" });
        if (order === "after") {
          await sendOpenViewEvent(page, "invalidate", { entity: "users" });
        }
      },
    );
    api.on("GET", `/api/users/${targetId}/security`, (route) =>
      route.fulfill({
        json: {
          user_id: targetId,
          target_eligible: true,
          smtp_configured: true,
          verified_factor_count: mfaResetDone ? 0 : 1,
        },
      }),
    );
    api.on("POST", `/api/users/${targetId}/mfa/reset`, async (route) => {
      mfaResetDone = true;
      api.monitoring.set(targetId, {
        active_session_count: 0,
        mfa_verified_totp: false,
        mfa_observed_at: "2026-10-02T00:00:00Z",
        last_sign_in_at: created,
        last_active_at: created,
      });
      if (order === "before") {
        await sendOpenViewEvent(page, "invalidate", { entity: "users" });
      }
      await route.fulfill({
        json: {
          operation_id: fixtureId(1900),
          user_id: targetId,
          factors_cleared: true,
          local_revocation: "committed",
          revoked_sessions: 1,
        },
      });
      if (order === "after") {
        await sendOpenViewEvent(page, "invalidate", { entity: "users" });
      }
    });
    api.on("PATCH", `/api/users/${targetId}`, async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      const updated = { ...api.users.get(targetId)!, ...body };
      api.users.set(targetId, updated);
      if (order === "before") {
        await sendOpenViewEvent(page, "invalidate", { entity: "users" });
      }
      await route.fulfill({ json: updated });
      if (order === "after") {
        await sendOpenViewEvent(page, "invalidate", { entity: "users" });
      }
    });
    api.on("DELETE", `/api/users/${targetId}`, async (route) => {
      const current = api.users.get(targetId)!;
      api.users.set(targetId, {
        ...current,
        status: "disabled",
        is_deleted: true,
        deleted_at: created,
      });
      if (order === "before") {
        await sendOpenViewEvent(page, "invalidate", { entity: "users" });
      }
      await route.fulfill({ status: 204, body: "" });
      if (order === "after") {
        await sendOpenViewEvent(page, "invalidate", { entity: "users" });
      }
    });

    await page.goto("/access?view=people");
    await expectOpenEventStream(page);
    const table = page.getByRole("table", { name: "People", exact: true });
    await expect(table.locator("tbody tr")).toHaveCount(50);
    const scroller = page
      .locator('[data-slot="table-container"]')
      .filter({ visible: true });
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(
      page.getByRole("button", { name: "Manage Later 094", exact: true }),
    ).toBeAttached();
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(table).toHaveAttribute("aria-rowcount", "151");
    await scroller.evaluate((el) => {
      el.scrollTop = Math.round(el.scrollHeight * 0.8);
    });
    const targetButton = table.getByRole("button", {
      name: "Manage Later 119",
      exact: true,
    });
    await expect(targetButton).toBeVisible();

    // 1. Edit on page 3 (with a prior foreign hold to confirm release).
    await sendOpenViewEvent(page, "invalidate", { entity: "users" });
    const notice = page
      .getByRole("status")
      .filter({ hasText: "New updates available" });
    await expect(notice).toBeVisible();
    const sheetDialog = page.getByRole("dialog", {
      name: "Later 119",
      exact: true,
    });
    await targetButton.click();
    const sheet = await openedSheet(sheetDialog);
    await sheet.getByLabel("Job title", { exact: true }).fill("Page 3 Lead");
    await sheet
      .getByRole("button", { name: "Save changes", exact: true })
      .click();
    // The sheet does not close while it saves, and its button then says "Saving…".
    await expect(
      sheet.getByRole("button", { name: /^(Save changes|Saving…)$/ }),
    ).toHaveCount(0);
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(targetButton).toBeFocused();
    await expect(notice).toBeVisible();
    await expect(table).toHaveAttribute("aria-rowcount", "151");

    // 2. Ending a session on page 3 keeps pages 2-3 loaded and updates Recorded activity.
    await targetButton.click();
    await openedSheet(sheetDialog);
    await sheet.getByRole("tab", { name: "Sessions", exact: true }).click();
    await sheet.getByRole("button", { name: /^Sign out Work laptop/ }).click();
    await page
      .getByRole("alertdialog", { name: "Sign out session?" })
      .getByRole("button", { name: "Sign out session", exact: true })
      .click();
    await expect(
      sheet.getByRole("button", { name: /^Sign out Work laptop/ }),
    ).toHaveCount(0);
    await sheet.getByRole("tab", { name: "Details", exact: true }).click();
    await expectRecordedFact(page, "Later 119", "Active sessions", "1");
    await expect(notice).toBeVisible();
    const tableDom = page.locator('table[aria-label="People"]');
    await expect(tableDom).toHaveAttribute("aria-rowcount", "151");

    // 3. Opening Security tab and resetting two-step keeps pages 2-3 loaded.
    await sheet.getByRole("tab", { name: "Security", exact: true }).click();
    await openSheetAdvanced(sheet);
    await expect(
      sheet.getByRole("button", {
        name: "Reset two-step verification",
        exact: true,
      }),
    ).toBeVisible();
    await sheet
      .getByRole("button", {
        name: "Reset two-step verification",
        exact: true,
      })
      .click();
    await page
      .getByRole("alertdialog", { name: "Reset two-step verification?" })
      .getByRole("button", {
        name: "Reset two-step verification",
        exact: true,
      })
      .click();
    await expect(
      sheet.getByRole("status").filter({ hasText: /reset/i }),
    ).toBeVisible();
    await sheet.getByRole("tab", { name: "Details", exact: true }).click();
    await expectRecordedFact(page, "Later 119", "Active sessions", "0");
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(notice).toBeVisible();
    await expect(table).toHaveAttribute("aria-rowcount", "151");

    // 4. Disable on page 3.
    await targetButton.click();
    await openedSheet(sheetDialog);
    await openSheetAdvanced(sheet);
    await sheet.getByRole("button", { name: "Disable", exact: true }).click();
    await page
      .getByRole("alertdialog", { name: "Disable account?" })
      .getByRole("button", { name: "Disable account", exact: true })
      .click();
    await expect(sheet.getByRole("button", { name: "Enable" })).toBeVisible();
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(
      table.getByRole("row").filter({ hasText: "Later 119" }),
    ).toContainText("Disabled");
    await expect(notice).toBeVisible();

    // 5. Delete on page 3 removes the row and moves focus to the next row.
    await targetButton.click();
    await openedSheet(sheetDialog);
    await openSheetAdvanced(sheet);
    await sheet.getByRole("button", { name: "Delete", exact: true }).click();
    await page
      .getByRole("alertdialog", { name: "Delete account?" })
      .getByRole("button", { name: "Delete account", exact: true })
      .click();
    await expect(sheet).toBeHidden();
    await expect(
      table.getByRole("button", { name: "Manage Later 120", exact: true }),
    ).toBeFocused();
    await expect(table).toHaveAttribute("aria-rowcount", "150");
    await expect(notice).toBeVisible();
    expect(nextId).toBe(fixtureId(700 + 120));
  });
}

for (const order of ["before", "after"] as const) {
  test(`an own edit far down the list shows no updates notice when its event arrives ${order} the answer`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installOpenViewEventSource(page, { autoResync: true });
    const api = await mockAccessApi(page);
    api.on("GET", "/api/auth/session", (route) =>
      route.fulfill({
        json: {
          authenticated: true,
          user_id: ids.rosa,
          organization_id: defaultOrganization.org_id,
          default_organization_blocked: null,
          setup_required: false,
        },
      }),
    );
    api.users.clear();
    addPeople(api, 90, 700);
    const targetId = fixtureId(700 + 80);
    let firstPageReads = 0;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.pathname === "/api/users" &&
        url.searchParams.get("offset") === "0"
      )
        firstPageReads += 1;
    });
    api.on("PATCH", `/api/users/${targetId}`, async (route) => {
      const updated = {
        ...api.users.get(targetId)!,
        ...(route.request().postDataJSON() as Record<string, unknown>),
      };
      api.users.set(targetId, updated);
      if (order === "before")
        await sendOpenViewEvent(page, "invalidate", { entity: "users" });
      await route.fulfill({ json: updated });
      if (order === "after")
        await sendOpenViewEvent(page, "invalidate", { entity: "users" });
    });

    await page.goto("/access?view=people");
    await expectOpenEventStream(page);
    const table = page.getByRole("table", { name: "People", exact: true });
    await expect(table.locator("tbody tr")).toHaveCount(50);
    await page
      .locator('[data-slot="table-container"]')
      .filter({ visible: true })
      .evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
    await expect(table.locator("tbody tr")).toHaveCount(90);
    const target = table.getByRole("button", {
      name: "Manage Later 080",
      exact: true,
    });
    await target.click();
    const sheet = await openedSheet(
      page.getByRole("dialog", { name: "Later 080", exact: true }),
    );
    await sheet.getByLabel("Job title", { exact: true }).fill("Lead");
    await sheet
      .getByRole("button", { name: "Save changes", exact: true })
      .click();
    // The sheet does not close while it saves, and its button then says "Saving…".
    await expect(
      sheet.getByRole("button", { name: /^(Save changes|Saving…)$/ }),
    ).toHaveCount(0);
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(target).toBeFocused();
    const notice = page
      .getByRole("status")
      .filter({ hasText: "New updates available" });
    await expect(notice).toHaveCount(0);
    await expect(table.locator("tbody tr")).toHaveCount(90);

    // The next event belongs to somebody else and must be announced.
    const before = firstPageReads;
    await sendOpenViewEvent(page, "invalidate", { entity: "users" });
    await expect(notice).toBeVisible();
    expect(firstPageReads).toBeGreaterThan(before);
  });
}

for (const order of ["before", "after"] as const) {
  test(`invite from page 3 refreshes from top without notice when the event arrives ${order} the answer`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installOpenViewEventSource(page, { autoResync: true });
    const api = await mockAccessApi(page);
    api.on("GET", "/api/auth/session", (route) =>
      route.fulfill({
        json: {
          authenticated: true,
          user_id: ids.rosa,
          organization_id: defaultOrganization.org_id,
          default_organization_blocked: null,
          setup_required: false,
        },
      }),
    );
    api.users.clear();
    addPeople(api, 120, 700);
    api.on("POST", "/api/auth/invitations", async (route) => {
      const input = route.request().postDataJSON() as {
        email: string;
        username: string;
        display_name?: string;
        role?: "admin" | "member" | "guest";
      };
      const invited = person({
        id: "00000000-0000-4000-8000-000000000199",
        username: input.username,
        display_name: input.display_name ?? null,
        email: input.email,
        role: input.role ?? "member",
        status: "pending",
      });
      api.users.set(invited.id, invited);
      if (order === "before") {
        await sendOpenViewEvent(page, "invalidate", { entity: "users" });
      }
      await route.fulfill({
        status: 201,
        json: { user: invited, delivery: "email" },
      });
      if (order === "after") {
        await sendOpenViewEvent(page, "invalidate", { entity: "users" });
      }
    });
    await page.goto("/access?view=people");
    await expectOpenEventStream(page);
    await expect(
      page
        .getByRole("table", { name: "People", exact: true })
        .locator("tbody tr"),
    ).toHaveCount(50);
    const scroller = page
      .locator('[data-slot="table-container"]')
      .filter({ visible: true });
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(
      page.getByRole("button", { name: "Manage Later 094", exact: true }),
    ).toBeAttached();
    await sendOpenViewEvent(page, "invalidate", { entity: "users" });
    const notice = page
      .getByRole("status")
      .filter({ hasText: "New updates available" });
    await expect(notice).toBeVisible();

    await page
      .getByRole("button", { name: "Invite person", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Invite a person" });
    await dialog.getByLabel("Email").fill("aaa.new@example.com");
    await dialog.getByLabel("Name", { exact: true }).fill("Aaa New Person");
    await dialog.getByRole("button", { name: "Send invitation" }).click();
    await expect(dialog).toBeHidden();
    await expect(notice).toHaveCount(0);
    await expect(
      page.getByRole("table", { name: "People", exact: true }),
    ).toContainText("Aaa New Person");
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
  });
}

test("a change made before the live stream connects is seen once connected", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page, { autoResync: true });
  let releaseStream!: () => void;
  const streamReady = new Promise<void>((resolve) => {
    releaseStream = resolve;
  });
  let streamRequested!: () => void;
  const streamStarted = new Promise<void>((resolve) => {
    streamRequested = resolve;
  });
  await page.exposeFunction("__releaseStreamHook", () => {
    streamRequested();
    return streamReady;
  });
  await page.addInitScript(() => {
    Reflect.set(window, "__onWorkspaceStreamRequest", () =>
      Reflect.get(window, "__releaseStreamHook")(),
    );
  });
  const api = await mockAccessApi(page);
  api.on("GET", "/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: ids.rosa,
        organization_id: defaultOrganization.org_id,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  api.users.clear();
  addPeople(api, 60, 700);
  const firstId = fixtureId(700);

  await page.goto("/access?view=people");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await streamStarted;

  // Update the server before the stream connects.
  api.users.set(firstId, {
    ...api.users.get(firstId)!,
    display_name: "Aaa Before Connect Person",
  });
  releaseStream();
  await expectOpenEventStream(page);
  await expect(table).toContainText("Aaa Before Connect Person");
});

test("live update during an in-flight check runs one trailing read, handles memberships, and shows notice on failed check or refresh", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page, { autoResync: true });
  const api = await mockAccessApi(page);
  api.on("GET", "/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: ids.rosa,
        organization_id: defaultOrganization.org_id,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  api.users.clear();
  addPeople(api, 120, 700);
  const holdCheck = heldResponse();
  let holdOnce = false;
  let failCheck = false;
  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("offset") === "0" && holdOnce) {
      holdOnce = false;
      holdCheck.enter();
      await holdCheck.released;
    }
    if (failCheck && query.get("offset") === "0") {
      return route.fulfill({
        status: 503,
        headers: answeredHeaders,
        json: { detail: "Unavailable" },
      });
    }
    return "next" as const;
  });

  await page.goto("/access?view=people");
  await expectOpenEventStream(page);
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table.locator("tbody tr")).toHaveCount(95);

  // Failed live check shows the notice even before any prior notice exists.
  const readsBeforeFailedCheck = api.listReads.length;
  failCheck = true;
  await sendOpenViewEvent(page, "invalidate", { entity: "memberships" });
  await expect
    .poll(() => api.listReads.length)
    .toBe(readsBeforeFailedCheck + 1);
  const notice = page
    .getByRole("status")
    .filter({ hasText: "New updates available" });
  await expect(notice).toBeVisible();
  await expect(table.locator("tbody tr")).toHaveCount(95);

  // Failed Refresh keeps old rows and keeps the notice visible.
  const readsBeforeFailedRefresh = api.listReads.length;
  await notice.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect
    .poll(() => api.listReads.length)
    .toBe(readsBeforeFailedRefresh + 1);
  await expect(table.locator("tbody tr")).toHaveCount(95);
  await expect(notice).toBeVisible();

  // Event during an in-flight check runs one trailing read.
  failCheck = false;
  const readsBeforeTrailing = api.listReads.length;
  holdOnce = true;
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  await holdCheck.entered;
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  holdCheck.release();
  await expect.poll(() => api.listReads.length).toBe(readsBeforeTrailing + 2);
  await expect(notice).toBeVisible();
});

test("late continuation response arriving after live 403 access loss restores nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page, { autoResync: true });
  const api = await mockAccessApi(page);
  api.on("GET", "/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: ids.rosa,
        organization_id: defaultOrganization.org_id,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  api.users.clear();
  addPeople(api, 120, 700);
  const holdPage2 = heldResponse();
  let page2Done!: () => void;
  const lateDone = new Promise<void>((resolve) => {
    page2Done = resolve;
  });
  let deny = false;
  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("offset") === "45") {
      holdPage2.enter();
      await holdPage2.released;
      await route
        .fulfill({
          json: {
            items: [
              {
                ...person({
                  id: fixtureId(9992),
                  username: "late_secret",
                  display_name: "Late Secret Person",
                }),
                avatar_url: null,
                active_session_count: 0,
                mfa_verified_totp: null,
                mfa_observed_at: null,
                last_sign_in_at: null,
                last_active_at: null,
              },
            ],
            pagination: {
              limit: 50,
              offset: 45,
              count: 1,
              total: 120,
              has_more: false,
              total_is_capped: false,
            },
          },
        })
        .catch(() => {});
      page2Done();
      return;
    }
    if (deny) return route.fulfill({ status: 403, json: { detail: "Denied" } });
    return "next" as const;
  });

  await page.goto("/access?view=people");
  await expectOpenEventStream(page);
  await expect(
    page
      .getByRole("table", { name: "People", exact: true })
      .locator("tbody tr"),
  ).toHaveCount(50);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await holdPage2.entered;
  deny = true;
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  await expect(
    page.getByText("Only administrators can see people", { exact: true }),
  ).toBeVisible();
  holdPage2.release();
  await lateDone;
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
  );
  await expect(
    page.getByRole("table", { name: "People", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("Late Secret Person")).toHaveCount(0);
});

test("a refusal on a fact re-read clears loaded pages and recovers when a new page 1 succeeds", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 120, 700);
  const targetId = fixtureId(700 + 1);
  const sessionId = fixtureId(1650);
  api.monitoring.set(targetId, {
    active_session_count: 1,
    mfa_verified_totp: false,
    mfa_observed_at: null,
    last_sign_in_at: created,
    last_active_at: created,
  });
  api.on("GET", `/api/users/${targetId}/sessions`, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: sessionId,
            created_at: created,
            refreshed_at: created,
            expires_at: "2026-11-01T00:00:00Z",
            user_agent: "Work laptop",
            ip_address: "198.51.100.42",
            current: false,
          },
        ],
        pagination: {
          limit: 10,
          offset: 0,
          count: 1,
          total: 1,
          has_more: false,
          total_is_capped: false,
        },
      },
    }),
  );
  api.on("DELETE", `/api/users/${targetId}/sessions/${sessionId}`, (route) =>
    route.fulfill({ status: 204, body: "" }),
  );
  let denyReads = false;
  let holdReturn = false;
  const returnHold = heldResponse();
  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (denyReads) {
      return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
    }
    if (holdReturn && query.get("offset") === "0") {
      holdReturn = false;
      returnHold.enter();
      await returnHold.released;
    }
    return "next" as const;
  });

  await page.goto("/access?view=people");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table.locator("tbody tr")).toHaveCount(95);

  await table.getByRole("button", { name: "Manage Later 001" }).click();
  const sheet = await openedSheet(panel(page, "Later 001"));
  await sheet.getByRole("tab", { name: "Sessions", exact: true }).click();
  denyReads = true;
  await sheet.getByRole("button", { name: /^Sign out Work laptop/ }).click();
  await page
    .getByRole("alertdialog", { name: "Sign out session?" })
    .getByRole("button", { name: "Sign out session", exact: true })
    .click();

  await expect(
    page.getByText("Only administrators can see people", { exact: true }),
  ).toBeVisible();
  await expect(table).toHaveCount(0);

  // Access returns without a reload: old page 2 must not reappear while loading.
  denyReads = false;
  holdReturn = true;
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Groups", exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Groups" }),
  ).toBeVisible();
  await nav.getByRole("link", { name: "People", exact: true }).click();
  await returnHold.entered;
  await expect(table.locator("tbody tr")).toHaveCount(0);
  await expect(page.getByText("Later 094")).toHaveCount(0);
  returnHold.release();
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table.locator("tbody tr")).toHaveCount(95);
});

test("a failed own edit does not swallow a foreign users event that arrived during the save", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page, { autoResync: true });
  const api = await mockAccessApi(page);
  api.on("GET", "/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: ids.rosa,
        organization_id: defaultOrganization.org_id,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  api.users.clear();
  addPeople(api, 120, 700);
  const targetId = fixtureId(700 + 1);
  const patchHold = heldResponse();
  api.on("PATCH", `/api/users/${targetId}`, async (route) => {
    patchHold.enter();
    await patchHold.released;
    return route.fulfill({
      status: 500,
      headers: answeredHeaders,
      json: { detail: "Server error" },
    });
  });

  await page.goto("/access?view=people");
  await expectOpenEventStream(page);
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table.locator("tbody tr")).toHaveCount(95);

  await table.getByRole("button", { name: "Manage Later 001" }).click();
  const sheet = await openedSheet(panel(page, "Later 001"));
  await sheet.getByLabel("Job title", { exact: true }).fill("Attempted Title");
  const page1Reads = () =>
    api.listReads.filter(
      (query) =>
        query.get("offset") === "0" &&
        query.get("limit") === "50" &&
        !query.get("ids"),
    ).length;
  const page1ReadsBefore = page1Reads();
  await sheet
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await patchHold.entered;
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  patchHold.release();

  await expect(
    page.getByRole("status").filter({ hasText: "New updates available" }),
  ).toBeVisible();
  expect(page1Reads()).toBeGreaterThan(page1ReadsBefore);
});

test("ending a session does not suppress a foreign users event right afterward", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page, { autoResync: true });
  const api = await mockAccessApi(page);
  api.on("GET", "/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: ids.rosa,
        organization_id: defaultOrganization.org_id,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  api.users.clear();
  addPeople(api, 120, 700);
  const targetId = fixtureId(700 + 1);
  const sessionId = fixtureId(1660);
  const sessions = [
    {
      id: sessionId,
      created_at: created,
      refreshed_at: created,
      expires_at: "2026-11-01T00:00:00Z",
      user_agent: "Work laptop",
      ip_address: "198.51.100.42",
      current: false,
    },
  ];
  api.monitoring.set(targetId, {
    active_session_count: 1,
    mfa_verified_totp: false,
    mfa_observed_at: null,
    last_sign_in_at: created,
    last_active_at: created,
  });
  api.on("GET", `/api/users/${targetId}/sessions`, (route) =>
    route.fulfill({
      json: {
        items: sessions,
        pagination: {
          limit: 10,
          offset: 0,
          count: sessions.length,
          total: sessions.length,
          has_more: false,
          total_is_capped: false,
        },
      },
    }),
  );
  api.on("DELETE", `/api/users/${targetId}/sessions/${sessionId}`, (route) => {
    sessions.length = 0;
    api.monitoring.set(targetId, {
      ...api.monitoring.get(targetId)!,
      active_session_count: 0,
    });
    return route.fulfill({ status: 204, body: "" });
  });

  await page.goto("/access?view=people");
  await expectOpenEventStream(page);
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table.locator("tbody tr")).toHaveCount(95);

  await table.getByRole("button", { name: "Manage Later 001" }).click();
  const sheet = await openedSheet(panel(page, "Later 001"));
  await sheet.getByRole("tab", { name: "Sessions", exact: true }).click();
  await sheet.getByRole("button", { name: /^Sign out Work laptop/ }).click();
  await page
    .getByRole("alertdialog", { name: "Sign out session?" })
    .getByRole("button", { name: "Sign out session", exact: true })
    .click();
  await expect(
    sheet.getByRole("button", { name: /^Sign out Work laptop/ }),
  ).toHaveCount(0);
  await sheet.getByRole("tab", { name: "Details", exact: true }).click();
  await expectRecordedFact(page, "Later 001", "Active sessions", "0");

  // Immediately after the fact read (well under 2s), a foreign event must run.
  const readsBefore = api.listReads.length;
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  await expect.poll(() => api.listReads.length).toBe(readsBefore + 1);
  await expect(
    page.getByRole("status").filter({ hasText: "New updates available" }),
  ).toBeVisible();
});

test("two users events during an own edit run one trailing check", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page, { autoResync: true });
  const api = await mockAccessApi(page);
  api.on("GET", "/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: ids.rosa,
        organization_id: defaultOrganization.org_id,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  api.users.clear();
  addPeople(api, 120, 700);
  const targetId = fixtureId(700 + 1);
  const patchHold = heldResponse();
  api.on("PATCH", `/api/users/${targetId}`, async (route) => {
    patchHold.enter();
    await patchHold.released;
    const body = route.request().postDataJSON() as Record<string, unknown>;
    const updated = { ...api.users.get(targetId)!, ...body };
    api.users.set(targetId, updated);
    return route.fulfill({ json: updated });
  });

  await page.goto("/access?view=people");
  await expectOpenEventStream(page);
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table.locator("tbody tr")).toHaveCount(95);

  await table.getByRole("button", { name: "Manage Later 001" }).click();
  const sheet = await openedSheet(panel(page, "Later 001"));
  await sheet.getByLabel("Job title", { exact: true }).fill("Updated Lead");
  const page1Reads = () =>
    api.listReads.filter(
      (query) =>
        query.get("offset") === "0" &&
        query.get("limit") === "50" &&
        !query.get("ids"),
    ).length;
  const page1ReadsBefore = page1Reads();
  await sheet
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await patchHold.entered;
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  patchHold.release();

  await expect(sheet.getByRole("button", { name: "Save changes" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("status").filter({ hasText: "New updates available" }),
  ).toBeVisible();
  // One trailing live check runs (plus the post-save directory invalidation at most once).
  expect(page1Reads() - page1ReadsBefore).toBeGreaterThanOrEqual(1);
  expect(page1Reads() - page1ReadsBefore).toBeLessThanOrEqual(2);
});

test("page 2 finishing during a silent check shows New updates available, and finishing after merges into fresh page 1", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page, { autoResync: true });
  const api = await mockAccessApi(page);
  api.on("GET", "/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: ids.rosa,
        organization_id: defaultOrganization.org_id,
        default_organization_blocked: null,
        setup_required: false,
      },
    }),
  );
  api.users.clear();
  addPeople(api, 120, 700);
  const holdSilent = heldResponse();
  let holdSilentArmed = false;
  const holdPage2 = heldResponse();
  let holdPage2Armed = false;
  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("offset") === "0" && holdSilentArmed) {
      holdSilentArmed = false;
      holdSilent.enter();
      await holdSilent.released;
    }
    if (query.get("offset") === "45" && holdPage2Armed) {
      holdPage2Armed = false;
      holdPage2.enter();
      await holdPage2.released;
    }
    return "next" as const;
  });

  // Scenario A: page 2 finishes while a silent top-of-page-1 check is in flight.
  await page.goto("/access?view=people");
  await expectOpenEventStream(page);
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);

  holdSilentArmed = true;
  holdPage2Armed = true;
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  await holdSilent.entered;
  const scrollerA = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scrollerA.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await holdPage2.entered;
  holdPage2.release();
  await expect(table.locator("tbody tr")).toHaveCount(95);
  holdSilent.release();
  await expect(
    page.getByRole("status").filter({ hasText: "New updates available" }),
  ).toBeVisible();

  // Scenario B: silent check finishes while page 2 is in flight -> page 2 merges into fresh page 1.
  const holdPage2B = heldResponse();
  let holdPage2BArmed = true;
  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("offset") === "45" && holdPage2BArmed) {
      holdPage2BArmed = false;
      holdPage2B.enter();
      await holdPage2B.released;
    }
    return "next" as const;
  });
  await page.goto("/access?view=people");
  await expectOpenEventStream(page);
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scrollerB = page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true });
  await scrollerB.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await holdPage2B.entered;
  // Scroll back to the top so the live check is a silent page-1 refresh.
  await scrollerB.evaluate((el) => {
    el.scrollTop = 0;
  });
  api.users.set(fixtureId(700), {
    ...api.users.get(fixtureId(700))!,
    display_name: "Aaa Silent Newer",
  });
  await sendOpenViewEvent(page, "invalidate", { entity: "users" });
  await expect(table).toContainText("Aaa Silent Newer");
  holdPage2B.release();
  await expect(table.locator("tbody tr")).toHaveCount(95);
  await expect(table).toContainText("Aaa Silent Newer");
});

test("a fact re-read that finishes after changing filters does not patch the new filter list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 60, 700);
  const targetId = fixtureId(700 + 1);
  const sessionId = fixtureId(1670);
  api.monitoring.set(targetId, {
    active_session_count: 1,
    mfa_verified_totp: false,
    mfa_observed_at: null,
    last_sign_in_at: created,
    last_active_at: created,
  });
  api.on("GET", `/api/users/${targetId}/sessions`, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: sessionId,
            created_at: created,
            refreshed_at: created,
            expires_at: "2026-11-01T00:00:00Z",
            user_agent: "Work laptop",
            ip_address: "198.51.100.42",
            current: false,
          },
        ],
        pagination: {
          limit: 10,
          offset: 0,
          count: 1,
          total: 1,
          has_more: false,
          total_is_capped: false,
        },
      },
    }),
  );
  api.on("DELETE", `/api/users/${targetId}/sessions/${sessionId}`, (route) =>
    route.fulfill({ status: 204, body: "" }),
  );
  const holdFact = heldResponse();
  let holdFactArmed = false;
  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("ids") === targetId && holdFactArmed) {
      holdFactArmed = false;
      holdFact.enter();
      await holdFact.released;
      return route.fulfill({
        json: listPage(
          [
            {
              ...api.users.get(targetId)!,
              display_name: "Stale Fact Row",
            },
          ],
          new URL(route.request().url()),
        ),
      });
    }
    return "next" as const;
  });

  await page.goto("/access?view=people");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await table.getByRole("button", { name: "Manage Later 001" }).click();
  const sheet = await openedSheet(panel(page, "Later 001"));
  await sheet.getByRole("tab", { name: "Sessions", exact: true }).click();
  holdFactArmed = true;
  await sheet.getByRole("button", { name: /^Sign out Work laptop/ }).click();
  await page
    .getByRole("alertdialog", { name: "Sign out session?" })
    .getByRole("button", { name: "Sign out session", exact: true })
    .click();
  await holdFact.entered;
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("searchbox", { name: "Search people", exact: true })
    .fill("Later 005");
  await expect(page.getByText("1 person", { exact: true })).toBeVisible();
  holdFact.release();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await expect(table.locator("tbody tr")).toHaveCount(1);
  await expect(table).toContainText("Later 005");
  await expect(table).not.toContainText("Stale Fact Row");
});

// These HTTP journeys exercise the adopted list boundary and rendered controls.
// Eligibility, provider completeness, and persisted observations are backend proofs.
test("the closed directory requests server pages and searches before paging", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 110, 700);
  api.users.set(
    ids.ben,
    person({
      id: ids.ben,
      username: "zzben",
      display_name: "Zzz Ben",
      job_title: "Unique clerk",
    }),
  );
  await page.goto("/access?view=people");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.getByRole("row")).toHaveCount(51);
  await expect(page.getByText("111 people", { exact: true })).toBeVisible();
  expect(
    api.listReads.every(
      (query) => query.get("limit") === "50" && query.get("offset") === "0",
    ),
  ).toBe(true);
  expect(
    api.listReads.some((query) => query.get("deleted") === "include"),
  ).toBe(false);
  await page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true })
    .evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
  await expect(table.getByRole("row")).toHaveCount(96);
  await expect.poll(() => api.listReads.at(-1)?.get("offset")).toBe("45");
  await page
    .getByRole("searchbox", { name: "Search people", exact: true })
    .fill("Unique clerk");
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table.getByRole("row", { name: /Zzz Ben/ })).toBeVisible();
  await expect(page.getByText("1 person", { exact: true })).toBeVisible();
  await expect
    .poll(() => Object.fromEntries(api.listReads.at(-1) ?? []))
    .toMatchObject({ search: "Unique clerk", offset: "0", limit: "50" });
  await expect(page.getByLabel("Rows per page", { exact: true })).toHaveCount(
    0,
  );
});

test("choosing the status that is already chosen keeps the page", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  addPeople(api, 110, 700);
  await page.goto("/access?view=people");
  const table = page.getByRole("table", { name: "People", exact: true });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true })
    .evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
  await expect(table.locator("tbody tr")).toHaveCount(95);
  await page.getByRole("button", { name: /^Status:/ }).click();
  const all = page
    .getByRole("dialog", { name: "Status filter", exact: true })
    .getByRole("radio", { name: /^All/ });
  await expect(all).toBeChecked();
  await all.click();
  await page.keyboard.press("Escape");
  await expect(table.locator("tbody tr")).toHaveCount(95);
  expect(api.listReads.at(-1)?.get("offset")).toBe("45");
});

test("combined directory filters and sort aliases reach the server with the matching total", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  addPeople(api, 110, 700);
  for (const [sort, field, order] of [
    ["expiry", "expires_at", "asc"],
    ["newest", "created_at", "desc"],
    ["name", "name", "asc"],
    ["email", "email", "asc"],
  ]) {
    await page.goto(
      `/access?view=people&role=member&status=active&group=${ids.clerks}&department=${ids.finance}&sort=${sort}`,
    );
    const table = page.getByRole("table", { name: "People", exact: true });
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(table.getByRole("row", { name: /Ben Cruz/ })).toBeVisible();
    await expect
      .poll(() => Object.fromEntries(api.listReads.at(-1) ?? []))
      .toMatchObject({
        role: "member",
        status: "active",
        deleted: "exclude",
        group_id: ids.clerks,
        department_id: ids.finance,
        sort_by: field,
        sort_order: order,
        limit: "50",
        offset: "0",
      });
  }
});

// From 768px the row shows relative last activity (the later of the recorded
// sign-in and activity) and, from 1280px, two-step as On or Off. The person
// sheet keeps the recorded times, the session count and the recorded status.
for (const width of [1440, 390])
  test(`recorded history, two-step verification and active counts remain truthful at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const api = await mockAccessApi(page);
    api.monitoring.set(ids.rosa, {
      active_session_count: 1,
      mfa_verified_totp: true,
      mfa_observed_at: created,
      last_sign_in_at: "2026-09-12T09:15:00Z",
      last_active_at: "2026-10-01T07:45:00Z",
    });
    api.monitoring.set(ids.ben, {
      active_session_count: 2,
      mfa_verified_totp: false,
      mfa_observed_at: created,
      last_sign_in_at: null,
      last_active_at: "2026-10-02T08:30:00Z",
    });
    api.monitoring.set(ids.ana, {
      active_session_count: 0,
      mfa_verified_totp: null,
      mfa_observed_at: null,
      last_sign_in_at: null,
      last_active_at: null,
    });
    await page.goto("/access?view=people");
    if (width === 1440) {
      const row = (name: string) =>
        page
          .getByRole("table", { name: "People", exact: true })
          .getByRole("row")
          .filter({ hasText: name });
      await expect(
        row("Rosa Reyes").getByText("On", { exact: true }),
      ).toBeVisible();
      await expect(
        row("Ben Cruz").getByText("Off", { exact: true }),
      ).toBeVisible();
      await expect(
        row("Ana Santos").getByText("Unknown", { exact: true }),
      ).toBeVisible();
      await expect(row("Rosa Reyes").locator("time")).toHaveAttribute(
        "datetime",
        "2026-10-01T07:45:00Z",
      );
      await expect(row("Ben Cruz").locator("time")).toHaveAttribute(
        "datetime",
        "2026-10-02T08:30:00Z",
      );
      await expect(row("Ana Santos")).toContainText("Not recorded");
    }
    for (const [name, facts] of [
      [
        "Rosa Reyes",
        [
          ["Two-step verification", /^On/],
          ["Active sessions", "1"],
          ["Last sign-in", "2026-09-12T09:15:00Z"],
          ["Last activity", "2026-10-01T07:45:00Z"],
        ],
      ],
      [
        "Ben Cruz",
        [
          ["Two-step verification", /^Off/],
          ["Active sessions", "2"],
          ["Last sign-in", "No recorded sign-in"],
          ["Last activity", "2026-10-02T08:30:00Z"],
        ],
      ],
      [
        "Ana Santos",
        [
          ["Two-step verification", "Unknown"],
          ["Active sessions", "0"],
          ["Last sign-in", "No recorded sign-in"],
          ["Last activity", "No recorded activity"],
        ],
      ],
    ] as const) {
      await page
        .getByRole("button", { name: `Manage ${name}`, exact: true })
        .click();
      for (const [label, expected] of facts)
        await expectRecordedFact(
          page,
          name,
          label,
          typeof expected === "string" && expected.startsWith("2026")
            ? await recordedTime(page, expected)
            : expected,
        );
      await expect(
        panel(page, name).getByRole("region", {
          name: "Recorded activity",
          exact: true,
        }),
      ).toContainText(/Recorded|Unknown/);
      await page.keyboard.press("Escape");
      await expect(panel(page, name)).toBeHidden();
    }
    await expect(page.getByRole("main")).not.toContainText(
      /never signed in|provider live/i,
    );
    await expectNoHorizontalScroll(page);
  });

test("inactivity days validate drafts in the People history filter and reach the directory read", async ({
  page,
}) => {
  const now = Date.parse("2026-10-07T12:00:00Z");
  const api = await mockAccessApi(page, { now });
  api.users.clear();
  api.monitoring.clear();
  // Independent expected populations: 30→2, 60→1, 1→3, 3650→0; null is separate.
  for (const [id, username, age] of [
    [ids.rosa, "recent", 10],
    [ids.ben, "middle", 45],
    [ids.dee, "older", 90],
  ] as const) {
    const recorded = new Date(now - age * DAY).toISOString();
    api.users.set(
      id,
      person({ id, username, role: id === ids.rosa ? "admin" : "member" }),
    );
    api.monitoring.set(id, {
      active_session_count: 0,
      mfa_verified_totp: true,
      mfa_observed_at: recorded,
      last_sign_in_at: recorded,
      last_active_at: recorded,
    });
  }
  api.users.set(ids.ana, person({ id: ids.ana, username: "unknown" }));
  await page.goto("/access?view=people&history=inactive&inactive_days=30");
  const rows = page
    .getByRole("table", { name: "People", exact: true })
    .locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await page
    .getByRole("region", { name: "Search people controls", exact: true })
    .getByRole("button", { name: /^Activity:/ })
    .click();
  const days = page.getByLabel("Inactive for (days)", { exact: true });
  await expect(days).toHaveValue("30");
  const beforeInvalidDrafts = api.listReads.length;

  // The isolated inactive-days cases also cover the pure rule.
  for (const [value, message] of [
    ["", "Enter the number of days."],
    ["0", "Enter a whole number from 1 to 3650."],
    ["3651", "Enter a whole number from 1 to 3650."],
    ["1.5", "Enter a whole number from 1 to 3650."],
    ["-1", "Enter a whole number from 1 to 3650."],
  ] as const) {
    await days.fill(value);
    await expect(days).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    await expect(rows).toHaveCount(2);
    await expect(page).toHaveURL(/inactive_days=30/);
    expect(api.listReads).toHaveLength(beforeInvalidDrafts);
  }

  for (const [value, count] of [
    ["60", 1],
    ["1", 3],
  ] as const) {
    await days.fill(value);
    await expect(days).not.toHaveAttribute("aria-invalid", "true");
    await expect(rows).toHaveCount(count);
    await expect(page).toHaveURL(new RegExp(`inactive_days=${value}(&|$)`));
    await expect
      .poll(() => api.listReads.at(-1)?.get("inactive_days"))
      .toBe(value);
  }
  await expect(
    page.getByRole("button", {
      name: "Activity: Inactive 1 day",
      exact: true,
    }),
  ).toBeVisible();
  // A period read before comes from the cache.
  await days.fill("30");
  await expect(rows).toHaveCount(2);
  await days.fill("3650");
  await expect(page.getByText("No one matches", { exact: true })).toBeVisible();
  await expect
    .poll(() => api.listReads.at(-1)?.get("inactive_days"))
    .toBe("3650");
});

test("offpage deleted deep link survives bounded ID loading and Restore", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  addPeople(api, 110, 700);
  const gate = heldResponse();
  api.on("GET", "/api/users", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("deleted") === "include") await gate.released;
    return "next" as const;
  });
  await page.goto(`/access?view=people&role=guest&user=${ids.eli}`);
  await expect
    .poll(() =>
      api.listReads.some((query) => query.get("deleted") === "include"),
    )
    .toBe(true);
  await expect(page).toHaveURL(new RegExp(`user=${ids.eli}`));
  await expect(panel(page, "Eli Tan")).toBeHidden();
  gate.release();
  const sheet = page.getByRole("dialog", { name: "Eli Tan", exact: true });
  await expect(sheet).toBeVisible();
  expect(api.sent("GET", `/api/users/${ids.eli}`)).toHaveLength(0);
  await expect
    .poll(() =>
      api.listReads.some(
        (query) =>
          query.get("deleted") === "include" &&
          query.getAll("ids").includes(ids.eli) &&
          query.get("offset") === "0",
      ),
    )
    .toBe(true);
  await openSheetAdvanced(sheet);
  await sheet.getByRole("button", { name: "Restore", exact: true }).click();
  const confirmation = page.getByRole("alertdialog", {
    name: "Restore account?",
    exact: true,
  });
  await confirmation
    .getByRole("button", { name: "Restore account", exact: true })
    .click();
  await expect(sheet).toContainText("Disabled");
  await expect(
    sheet.getByRole("button", { name: "Restore", exact: true }),
  ).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`user=${ids.eli}`));
  await page.reload();
  await expect(
    page.getByRole("dialog", { name: "Eli Tan", exact: true }),
  ).toBeVisible();
});

test("an invitation searches later-page sponsor choices without changing base invitation responses", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  addPeople(api, 110, 700);
  const sponsor = "00000000-0000-4000-8000-000000000999";
  api.users.set(
    sponsor,
    person({
      id: sponsor,
      username: "zzz_sponsor",
      display_name: "Zzz Sponsor",
      role: "admin",
    }),
  );
  await page.goto("/access?view=people");
  await expect(
    page.getByRole("table", { name: "People", exact: true }),
  ).toBeVisible();
  expect(
    api.listReads.some((query) => query.get("deleted") === "include"),
  ).toBe(false);
  await page
    .getByRole("button", { name: "Invite person", exact: true })
    .click();
  const dialog = await openedSheet(
    page.getByRole("dialog", { name: "Invite a person", exact: true }),
  );
  await dialog
    .getByLabel("Email", { exact: true })
    .fill("newguest@example.com");
  await dialog.getByLabel("Role", { exact: true }).selectOption("guest");
  await dialog.getByRole("combobox", { name: "Sponsor", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Search sponsor", exact: true })
    .fill("Zzz Sponsor");
  await page.getByRole("option", { name: "Zzz Sponsor", exact: true }).click();
  await dialog
    .getByRole("button", { name: "Send invitation", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  expect(api.sent("POST", "/api/auth/invitations")[0]?.body).toMatchObject({
    role: "guest",
    sponsor_user_id: sponsor,
  });
});

// The other unsupported facts (fractional or missing counts, times that are
// not instants) are the isolated table in isolated/access/directory-list.spec.ts.
test("a malformed monitoring count stays unavailable and a fresh Retry returns supported facts", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  let malformed = true;
  api.on("GET", "/api/users", (route) =>
    malformed
      ? route.fulfill({
          json: listPage(
            [
              {
                ...api.users.get(ids.ben),
                mfa_verified_totp: false,
                mfa_observed_at: created,
                last_active_at: null,
                active_session_count: -1,
                last_sign_in_at: null,
              },
            ],
            new URL(route.request().url()),
          ),
        })
      : "next",
  );
  await page.goto("/access?view=people");
  await expect(
    page.getByRole("alert").filter({ hasText: "People could not be loaded" }),
  ).toBeVisible();
  await expect(
    page.getByRole("table", { name: "People", exact: true }),
  ).toHaveCount(0);
  malformed = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    page
      .getByRole("table", { name: "People", exact: true })
      .getByRole("row", { name: /Ben Cruz/ }),
  ).toContainText("Off");
});

test("person sessions show sign-in addresses and accepted revocation refreshes the directory count", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.sessions.push({
    id: "00000000-0000-4000-8000-0000000000f3",
    created_at: created,
    refreshed_at: created,
    expires_at: "2099-01-01T00:00:00Z",
    user_agent: "Unknown client",
    current: false,
    ip_address: null,
  });
  api.monitoring.set(ids.ben, {
    active_session_count: 3,
    mfa_verified_totp: false,
    mfa_observed_at: created,
    last_sign_in_at: "2026-09-12T09:15:00Z",
    last_active_at: "2026-10-01T07:45:00Z",
  });
  await page.goto(`/access?view=people&user=${ids.ben}`);
  let sheet = await openedSheet(panel(page, "Ben Cruz"));
  await sheet.getByRole("tab", { name: "Sessions", exact: true }).click();
  const sessions = sheet.getByRole("list", { name: "Sessions", exact: true });
  await expect(sessions).toContainText("Sign-in address: 198.51.100.101");
  await expect(sessions).toContainText("Sign-in address: 2001:db8::102");
  await expect(sessions).toContainText("Sign-in address: Unknown");
  await expect(sessions.getByRole("listitem")).toHaveCount(3);
  await sessions
    .getByRole("button", { name: /^Sign out Laptop browser/ })
    .click();
  await page
    .getByRole("alertdialog", { name: "Sign out session?" })
    .getByRole("button", { name: "Sign out session", exact: true })
    .click();
  await expect(sessions).not.toContainText("198.51.100.101");
  await expect(sessions).toContainText("Sign-in address: 2001:db8::102");
  expect(
    api.sent("DELETE", `/api/users/${ids.ben}/sessions/${ids.laptop}`),
  ).toHaveLength(1);
  // The recorded session count follows the accepted revocation.
  await expectRecordedFact(page, "Ben Cruz", "Active sessions", "2");
  await expectRecordedFact(
    page,
    "Ben Cruz",
    "Last sign-in",
    await recordedTime(page, "2026-09-12T09:15:00Z"),
  );
  await expectRecordedFact(
    page,
    "Ben Cruz",
    "Last activity",
    await recordedTime(page, "2026-10-01T07:45:00Z"),
  );
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await openPerson(page, "Ben Cruz");
  sheet = panel(page, "Ben Cruz");
  await sheet.getByRole("tab", { name: "Sessions", exact: true }).click();
  await sheet
    .getByRole("button", { name: "Sign out everywhere", exact: true })
    .click();
  await page
    .getByRole("alertdialog", { name: "Sign out everywhere?" })
    .getByRole("button", { name: "Sign out everywhere", exact: true })
    .click();
  await expect(
    sheet.getByRole("list", { name: "Sessions", exact: true }),
  ).toHaveCount(0);
  expect(api.sent("DELETE", `/api/users/${ids.ben}/sessions`)).toHaveLength(1);
  await expectRecordedFact(page, "Ben Cruz", "Active sessions", "0");
  await expectRecordedFact(
    page,
    "Ben Cruz",
    "Last sign-in",
    await recordedTime(page, "2026-09-12T09:15:00Z"),
  );
  await expectRecordedFact(
    page,
    "Ben Cruz",
    "Last activity",
    await recordedTime(page, "2026-10-01T07:45:00Z"),
  );
});

test("an accepted person edit refreshes loaded rows and keeps the open draft", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.users.clear();
  addPeople(api, 51, 700);
  let holdSecondPage = false;
  const gate = heldResponse();
  api.on("GET", "/api/users", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (
      holdSecondPage &&
      query.get("role") === "member" &&
      query.get("offset") === "45"
    )
      await gate.released;
    return "next" as const;
  });
  await page.goto("/access?view=people&role=member");
  await expect(page.getByText("51 people", { exact: true })).toBeVisible();
  await page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true })
    .evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
  await expect(page.getByText("End of list", { exact: true })).toBeVisible();
  await openPerson(page, "Later 050");
  const sheet = panel(page, "Later 050");
  holdSecondPage = true;
  await sheet.getByLabel("Role", { exact: true }).selectOption("admin");
  await sheet
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(
    sheet.getByRole("button", { name: /^(Save changes|Saving…)$/ }),
  ).toHaveCount(0);
  await sheet
    .getByLabel("Job title", { exact: true })
    .fill("Kept while paging adjusts");
  gate.release();
  await expect
    .poll(() =>
      api.listReads
        .filter((query) => query.get("role") === "member")
        .at(-1)
        ?.get("offset"),
    )
    .toBe("0");
  await expect(page).toHaveURL(/user=00000000-0000-4000-8000-000000000750/);
  await expect(sheet.getByLabel("Job title", { exact: true })).toHaveValue(
    "Kept while paging adjusts",
  );
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await expect(page.getByText("50 people", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("table", { name: "People", exact: true }).getByRole("row"),
  ).toHaveCount(51);
});

for (const failure of [0, 503]) {
  test(`unsent invitation finishes through direct user response with ${failure ? "recoverable failure" : "pending protection"}`, async ({
    page,
  }) => {
    const api = await mockAccessApi(page);
    const path = `/api/auth/invitations/${ids.cy}/reconcile`;
    const held = heldResponse();
    api.on("POST", path, async (route) => {
      await held.released;
      if (failure) {
        await route.fulfill({
          status: failure,
          json: { detail: "Email service unavailable" },
        });
        return;
      }
      const current = api.users.get(ids.cy)!;
      const sent = { ...current, invitation_sent_at: "2035-06-01T00:00:00Z" };
      api.users.set(ids.cy, sent);
      await route.fulfill({ json: sent });
    });
    await page.goto(`/access?view=people&user=${ids.cy}`);
    const sheet = await openedSheet(panel(page, "cy"));
    await expect(
      sheet.getByRole("button", {
        name: "Finish sending invitation",
        exact: true,
      }),
    ).toBeVisible();
    await sheet
      .getByRole("button", { name: "Finish sending invitation", exact: true })
      .click();
    const confirmation = page.getByRole("alertdialog", {
      name: "Send invitation?",
      exact: true,
    });
    await expect(confirmation).toContainText("cy@example.com");
    const requested = page.waitForRequest(
      (request) => new URL(request.url()).pathname === path,
    );
    await confirmation
      .getByRole("button", { name: "Send invitation", exact: true })
      .click();
    await requested;
    await expect(
      confirmation.getByRole("button", { name: "Sending…", exact: true }),
    ).toBeDisabled();
    held.release();
    if (failure) {
      await expect(confirmation.getByRole("alert")).toBeVisible();
      await expect(confirmation).toBeVisible();
      expect(api.users.get(ids.cy)?.invitation_sent_at).toBeNull();
      await confirmation
        .getByRole("button", { name: "Cancel", exact: true })
        .click();
      await expect(
        sheet.getByRole("button", {
          name: "Finish sending invitation",
          exact: true,
        }),
      ).toBeVisible();
    } else {
      await expect(confirmation).toBeHidden();
      await expect(
        sheet.getByRole("button", { name: "Resend invitation", exact: true }),
      ).toBeVisible();
      await openSheetAdvanced(sheet);
      await expect(
        sheet.getByRole("button", { name: "Revoke invitation", exact: true }),
      ).toBeVisible();
      await expect(
        sheet.getByRole("button", {
          name: "Finish sending invitation",
          exact: true,
        }),
      ).toHaveCount(0);
    }
    expect(api.sent("POST", path)).toHaveLength(1);
  });
}

test("reconcile is offered only for nondeleted pending unsent people", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  for (const fields of [
    { id: ids.ben, status: "active" as const, invitation_sent_at: null },
    { id: ids.cy, status: "pending" as const, invitation_sent_at: created },
    {
      id: ids.eli,
      status: "disabled" as const,
      is_deleted: true,
      deleted_at: created,
      invitation_sent_at: null,
    },
  ]) {
    const current = api.users.get(fields.id)!;
    api.users.set(fields.id, { ...current, ...fields });
    await page.goto(`/access?view=people&user=${fields.id}`);
    const sheet = panel(
      page,
      fields.id === ids.ben
        ? "Ben Cruz"
        : fields.id === ids.cy
          ? "cy"
          : "Eli Tan",
    );
    await expect(sheet).toBeVisible();
    // Disable and Restore wait in Advanced; Resend stays in view.
    await openSheetAdvanced(sheet);
    await expect(
      sheet.getByRole("button", {
        name:
          fields.id === ids.ben
            ? "Disable"
            : fields.id === ids.cy
              ? "Resend invitation"
              : "Restore",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Finish sending invitation",
        exact: true,
      }),
    ).toHaveCount(0);
  }
});
