import {
  expect,
  test,
  signedInAs,
  defaultOrganization,
  expectNoHorizontalScroll,
  menuRowHeights,
  type Page,
} from "./helpers/test";
import { profilePreferences } from "./helpers/profile-api";
import { installCommsLiveApi } from "./helpers/comms-live-api";
import { createMemoryCommsRuntime } from "../support/comms-memory/memory-client";
import { createMemorySeed } from "../support/comms-memory/memory/seed";
import { validateMemoryState } from "../support/comms-memory/memory/snapshot";

async function seedSettings(
  page: Page,
  mode: "admin" | "manager" | "member" = "admin",
  userId = "00000000-0000-4000-8000-000000000101",
  prepare?: (state: ReturnType<typeof createMemorySeed>, room: string) => void,
) {
  const owner = { user_id: userId, org_id: defaultOrganization.org_id };
  const role = mode === "admin" ? "admin" : "member";
  const state = createMemorySeed(owner, {
    role,
    display_name: "Settings owner",
  });
  // A live manager reads the group catalog through department management.
  await signedInAs(page, {
    id: userId,
    role,
    access:
      mode === "manager"
        ? Object.keys(state.departments).map((department_id) => ({
            department_id,
            module_id: null,
            level: "manage" as const,
          }))
        : [],
  });
  const room = Object.values(state.conversations)[0];
  if (room.kind !== "channel") throw new Error("Expected channel fixture");
  const group = Object.values(state.groups)[0];
  // The seed room is a department channel (D44); a manager manages it through
  // a manage role in that department.
  if (mode === "manager")
    for (const department of Object.keys(state.departments))
      state.people[userId].department_levels[department] = "manage";
  state.configuration.workspace = {
    settings: {},
    capabilities: {
      scope: { kind: "workspace" },
      everyone: {},
      group_grants: [{ group_id: group.id, capability: "pin" }],
    },
  };
  prepare?.(state, room.id);
  validateMemoryState(state, owner.org_id);
  const runtime = createMemoryCommsRuntime({ owner, initial: state });
  const server = await installCommsLiveApi(page, { userId, runtime });
  return {
    owner,
    runtime,
    server,
    conversation: room.id,
    category: room.category_id!,
    group: group.id,
    sofia: Object.values(state.people).find(
      (person) => person.display_name === "Sofia Garcia",
    )!.user_id,
    guest: Object.values(state.people).find(
      (person) => person.role === "guest",
    )!.user_id,
  };
}
const settings = (page: Page) =>
  page.getByRole("dialog", { name: "Channel settings", exact: true });
async function openChannel(page: Page) {
  // Phones keep it in the conversation menu.
  if (page.viewportSize()!.width < 640) {
    await page
      .getByRole("button", { name: "Conversation menu", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "Channel settings", exact: true })
      .click();
    return;
  }
  await page
    .getByRole("button", { name: "Channel settings", exact: true })
    .click();
}
async function workspaceSettings(page: Page) {
  await page
    .getByRole("button", { name: "OpenComms menu", exact: true })
    .first()
    .click();
  await page
    .getByRole("menuitem", { name: "Admin tools", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Workspace settings", exact: true })
    .click();
  return page.getByRole("dialog", { name: "Workspace settings", exact: true });
}

test("settings Advanced is collapsed, counts customized fields, and persists only for its owner and tab", async ({
  page,
}) => {
  await seedSettings(page);
  await page.goto("/comms");
  await openChannel(page);
  const dialog = settings(page);
  await dialog.getByRole("tab", { name: "Messaging", exact: true }).click();
  const advanced = dialog.getByRole("button", { name: /Advanced settings/ });
  await expect(advanced).toHaveAttribute("aria-expanded", "false");
  await expect(
    dialog.getByLabel("Channel mode", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByLabel("Slow mode (seconds)", { exact: true }),
  ).toBeHidden();
  await advanced.click();
  await dialog.getByLabel("Slow mode (seconds)", { exact: true }).fill("5");
  await expect(advanced).toContainText("1 changed");
  await dialog.getByLabel("Search settings", { exact: true }).fill("slow mode");
  await expect(
    dialog.getByLabel("Slow mode (seconds)", { exact: true }),
  ).toBeVisible();
  await dialog.getByLabel("Search settings", { exact: true }).fill("");
  await dialog
    .getByRole("checkbox", { name: "Modified only", exact: true })
    .check();
  await expect(
    dialog.getByLabel("Slow mode (seconds)", { exact: true }),
  ).toHaveValue("5");
  await dialog
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await openChannel(page);
  await dialog.getByRole("tab", { name: "Messaging", exact: true }).click();
  await expect(advanced).toHaveAttribute("aria-expanded", "true");
  await expect(advanced).toContainText("1 changed");
  await dialog.getByRole("tab", { name: "Notifications", exact: true }).click();
  await expect(advanced).toHaveAttribute("aria-expanded", "false");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await seedSettings(page, "admin", "00000000-0000-4000-8000-000000000102");
  await page.goto("/comms");
  await openChannel(page);
  await dialog.getByRole("tab", { name: "Messaging", exact: true }).click();
  await expect(advanced).toHaveAttribute("aria-expanded", "false");
});

for (const { label, value, advanced } of [
  { label: "Message density", value: "compact", advanced: false },
  { label: "Timestamps", value: "full", advanced: true },
]) {
  test(`personal global search finds ${label} from Notifications`, async ({
    page,
  }) => {
    await seedSettings(page);
    await page.goto("/comms");
    await page
      .getByRole("button", { name: "OpenComms menu", exact: true })
      .first()
      .click();
    await page
      .getByRole("menuitem", { name: "My preferences", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "My preferences",
      exact: true,
    });
    await dialog
      .getByRole("tab", { name: "Notifications", exact: true })
      .click();
    const field = dialog.getByRole("combobox", { name: label, exact: true });
    const search = dialog.getByRole("searchbox", {
      name: "Search settings",
      exact: true,
    });
    const disclosure = dialog.getByRole("button", {
      name: /Advanced settings/,
    });
    await expect(field).toHaveCount(0);
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await search.fill(label);
    await expect(field).toHaveCount(1);
    await expect(field).toBeVisible();
    await field.selectOption(value);
    if (advanced) await expect(disclosure).toContainText("1 changed");
    await search.fill("Notify me about");
    const notifications = dialog.getByRole("combobox", {
      name: "Notify me about",
      exact: true,
    });
    await expect(notifications).toHaveCount(1);
    await expect(notifications).toBeVisible();
    await search.fill("");
    await expect(field).toHaveCount(0);
    await expect(notifications).toHaveCount(1);
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await dialog.getByRole("tab", { name: "Appearance", exact: true }).click();
    if (advanced) {
      await expect(field).toHaveCount(0);
      await expect(disclosure).toContainText("1 changed");
      await disclosure.click();
    }
    await expect(field).toHaveValue(value);
  });
}

test("turning on link previews saves with If-Match and shows the server's preview card", async ({
  page,
}) => {
  const data = await seedSettings(page, "admin", undefined, (state, room) => {
    const latest = Object.values(state.messages)
      .filter(
        (message) =>
          message.conversation_id === room && message.parent_id === null,
      )
      .sort((a, b) => b.seq - a.seq)[0];
    latest.link_previews = [
      {
        url: "https://example.org/handover",
        title: "Shift handover guide",
        description: "Steps for the next team.",
        site_name: "Example Handbook",
      },
    ];
  });
  await page.goto(`/comms?conversation=${data.conversation}`);
  const card = page.getByRole("link", { name: /Shift handover guide/ });
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  await expect(card).toHaveCount(0);
  await openChannel(page);
  const dialog = settings(page);
  await dialog.getByRole("tab", { name: "Messaging", exact: true }).click();
  await dialog.getByRole("button", { name: /Advanced settings/ }).click();
  await dialog
    .getByRole("switch", { name: "Show link previews", exact: true })
    .check();
  await dialog
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("href", "https://example.org/handover");
  const write = data.server.requests.find(
    (request) =>
      request.method === "PATCH" &&
      request.path === `/settings/channel/${data.conversation}`,
  );
  expect(write?.ifMatch).toMatch(/^"[^"]+"$/);
});

test("a workspace capability grant for a group saves with If-Match", async ({
  page,
}) => {
  const data = await seedSettings(page);
  await page.goto("/comms");
  const workspace = await workspaceSettings(page);
  await workspace.getByRole("tab", { name: "Access", exact: true }).click();
  await workspace.getByRole("button", { name: /Advanced settings/ }).click();
  await workspace
    .getByLabel("Capabilities for", { exact: true })
    .selectOption({ label: "Dispatch team" });
  await expect(
    workspace.getByRole("checkbox", { name: "Pin messages", exact: true }),
  ).toBeChecked();
  await workspace
    .getByRole("checkbox", { name: "Moderate conversations", exact: true })
    .check();
  await workspace
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(workspace).toBeHidden();
  const write = data.server.requests.find(
    (request) =>
      request.method === "PUT" &&
      request.path === "/settings/workspace/capabilities",
  );
  expect(write?.ifMatch).toMatch(/^"[^"]+"$/);
  const saved = await data.runtime.client.getCapabilityConfiguration({
    kind: "workspace",
  });
  expect(saved.data.group_grants).toEqual(
    expect.arrayContaining([{ group_id: data.group, capability: "moderate" }]),
  );
});

test("workspace locks live in Advanced and keep lower-scope common values locked", async ({
  page,
}) => {
  await seedSettings(page);
  await page.goto("/comms");
  const workspace = await workspaceSettings(page);
  await workspace.getByRole("tab", { name: "Messaging", exact: true }).click();
  await expect(
    workspace.getByLabel("Lock Channel mode for categories and channels", {
      exact: true,
    }),
  ).toBeHidden();
  await workspace
    .getByLabel("Channel mode", { exact: true })
    .selectOption("announcements");
  await workspace.getByRole("button", { name: /Advanced settings/ }).click();
  await workspace
    .getByRole("switch", {
      name: "Lock Channel mode for categories and channels",
      exact: true,
    })
    .check();
  await workspace
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await openChannel(page);
  const dialog = settings(page);
  await dialog.getByRole("tab", { name: "Messaging", exact: true }).click();
  await expect(
    dialog.getByLabel("Channel mode", { exact: true }),
  ).toBeDisabled();
  await expect(dialog.getByLabel("Channel mode", { exact: true })).toHaveValue(
    "announcements",
  );
  await expect(
    dialog.getByText("Locked by workspace", { exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  const again = await workspaceSettings(page);
  await again
    .getByRole("tab", { name: "Posting and history", exact: true })
    .click();
  await again.getByRole("button", { name: /Advanced settings/ }).click();
  await expect(again.getByText(/Lock Lock channel/)).toHaveCount(0);
});

test("a manager sees the channel's department read-only and who can use it, then checks one person without losing Advanced", async ({
  page,
}) => {
  const data = await seedSettings(page, "manager");
  await page.goto("/comms");
  await openChannel(page);
  const dialog = settings(page);
  await expect(
    dialog.getByText("Who can use this channel:", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByText("Department ·", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Operations", { exact: true })).toBeVisible();
  // Read-only text, never a disabled scope control.
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await dialog.getByRole("tab", { name: "Access", exact: true }).click();
  const access = dialog.getByRole("region", {
    name: "Who can use it",
    exact: true,
  });
  await expect(access.getByRole("definition")).toHaveText([
    "can read",
    "can post",
    "can manage this channel",
    "manage every channel",
  ]);
  await expect(access.getByRole("term")).toHaveText([
    "Read role",
    "Write role",
    "Manage role",
    "Admins",
  ]);
  await expect(access.getByRole("radiogroup")).toHaveCount(0);
  // Only an admin changes department roles, in Access → Groups.
  await expect(
    dialog.getByRole("link", { name: /Access → Groups/ }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: /Advanced settings/ }).click();
  await dialog
    .getByRole("button", { name: "Check one person", exact: true })
    .click();
  const inspector = page.getByRole("dialog", {
    name: "Effective access",
    exact: true,
  });
  await inspector
    .getByLabel("Check access for", { exact: true })
    .selectOption(data.sofia);
  await expect(inspector.getByText(/Dispatch team/)).toBeVisible();
  await inspector
    .getByLabel("Check access for", { exact: true })
    .selectOption(data.guest);
  await expect(
    inspector
      .getByText("Guests are read-only; group grants cannot enable writing.")
      .first(),
  ).toBeVisible();
  await inspector
    .getByRole("button", { name: "Back to settings", exact: true })
    .last()
    .click();
  await expect(
    dialog.getByRole("button", { name: /Advanced settings/ }),
  ).toHaveAttribute("aria-expanded", "true");
});

test("a member has no shared settings controls even through a settings URL", async ({
  page,
}) => {
  const data = await seedSettings(page, "member");
  await page.goto("/comms");
  await expect(
    page.getByRole("button", { name: "Channel settings", exact: true }),
  ).toHaveCount(0);
  await page.goto(`/comms?settings=permissions&channel=${data.conversation}`);
  await expect(
    page.getByText("You cannot manage these settings.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save changes", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByLabel("Capabilities for", { exact: true }),
  ).toHaveCount(0);
});

test("create channel validates and focuses its name without a bare hash subtitle", async ({
  page,
}) => {
  await seedSettings(page);
  await page.goto("/comms");
  await page
    .getByRole("button", { name: "Create channel", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Create channel",
    exact: true,
  });
  await expect(
    dialog.getByText("Settings for # only.", { exact: true }),
  ).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "Create channel", exact: true })
    .click();
  const name = dialog.getByLabel("Channel name", { exact: true });
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(name).toBeFocused();
  await expect(name).toHaveAccessibleDescription("Enter a name.");
  // The error stands under its field, like every other field error.
  const field = (await name.boundingBox())!;
  const error = (await dialog.getByText("Enter a name.").boundingBox())!;
  expect(error.y).toBeGreaterThanOrEqual(field.y + field.height);
});

test("settings content comes first with one phone footer in light and dark", async ({
  page,
}, testInfo) => {
  const data = await seedSettings(page);
  await page.route(`**/api/users/${data.owner.user_id}/preferences`, (route) =>
    route.fulfill({
      json: { ...profilePreferences(data.owner.user_id), theme: "system" },
    }),
  );
  for (const width of [1440, 390])
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto(`/comms?conversation=${data.conversation}`);
      await openChannel(page);
      const dialog = settings(page);
      await expect(
        dialog.getByLabel("Channel name", { exact: true }),
      ).toBeVisible();
      if (width === 390) {
        // Polled: the field can be swapped from its loading row after it shows.
        await expect
          .poll(
            async () =>
              (
                await dialog
                  .getByLabel("Channel name", { exact: true })
                  .boundingBox()
              )?.y ?? Infinity,
          )
          .toBeLessThan(844 * 0.6);
        await expect(
          dialog.getByRole("combobox", {
            name: "Settings section",
            exact: true,
          }),
        ).toBeVisible();
        await expect(dialog.locator("footer")).toHaveCount(1);
      }
      await expectNoHorizontalScroll(page);
      if (theme === "dark")
        await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
      await page.screenshot({
        path: testInfo.outputPath(`settings-${width}-${theme}.png`),
        animations: "disabled",
      });
      if (width === 390)
        await dialog
          .getByLabel("Settings section", { exact: true })
          .selectOption("permissions");
      else
        await dialog.getByRole("tab", { name: "Access", exact: true }).click();
      await expect(
        dialog.getByRole("region", { name: "Who can use it", exact: true }),
      ).toBeVisible();
      await expectNoHorizontalScroll(page);
      await page.screenshot({
        path: testInfo.outputPath(`access-${width}-${theme}.png`),
        animations: "disabled",
      });
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      if (width === 390) {
        await page
          .getByRole("button", { name: "Conversation menu", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "OpenComms menu", exact: true })
          .click();
      } else
        await page
          .getByRole("button", { name: "OpenComms menu", exact: true })
          .first()
          .click();
      await page
        .getByRole("menuitem", { name: "My preferences", exact: true })
        .click();
      const personal = page.getByRole("dialog", {
        name: "My preferences",
        exact: true,
      });
      const density = personal.getByLabel("Message density", { exact: true });
      await expect(density).toBeVisible();
      if (width === 390)
        expect((await density.boundingBox())!.y).toBeLessThan(844 * 0.6);
      await expectNoHorizontalScroll(page);
      await page.screenshot({
        path: testInfo.outputPath(`personal-${width}-${theme}.png`),
        animations: "disabled",
      });
    }
});

for (const { width, height } of [
  { width: 1440, height: 32 },
  { width: 1024, height: 44 },
] as const) {
  test(`the rows of the Comms menus are ${height}px tall at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await seedSettings(page);
    await page.goto("/comms");
    await page
      .getByRole("button", { name: "OpenComms menu", exact: true })
      .first()
      .click();
    // The nested menu is open too, so both menus are measured.
    await page
      .getByRole("menuitem", { name: "Admin tools", exact: true })
      .click();
    await expect(
      page.getByRole("menuitem", { name: "Workspace settings", exact: true }),
    ).toBeVisible();
    expect(await menuRowHeights(page)).toEqual([height]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    const message = page
      .getByLabel("Messages", { exact: true })
      .getByRole("article")
      .first();
    await message.focus();
    await page.keyboard.press("Shift+F10");
    expect(await menuRowHeights(page)).toEqual([height]);
  });
}

test("all four settings dialogs stay within 860 by 640 with rail search and label-left rows", async ({
  page,
}) => {
  await seedSettings(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/comms");

  async function checkDialog(name: string, sectionTab: string) {
    const dialog = page.getByRole("dialog", { name, exact: true });
    await expect(dialog).toBeVisible();
    const rail = dialog.getByRole("tablist", {
      name: "Settings sections",
      exact: true,
    });
    await expect(rail.getByRole("tab").first()).toBeEnabled();
    const box = (await dialog.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(860);
    expect(box.height).toBeLessThanOrEqual(640);
    const railBox = (await rail.boundingBox())!;
    const search = dialog.getByRole("searchbox", {
      name: "Search settings",
      exact: true,
    });
    const modified = dialog.getByRole("checkbox", {
      name: "Modified only",
      exact: true,
    });
    const searchBox = (await search.boundingBox())!;
    const modifiedBox = (await modified.boundingBox())!;
    // Search sits above the tabs and Modified only sits below them in the 200px rail.
    expect(searchBox.x).toBeGreaterThanOrEqual(railBox.x - 16);
    expect(searchBox.x + searchBox.width).toBeLessThanOrEqual(
      railBox.x + railBox.width + 16,
    );
    expect(searchBox.y).toBeLessThan(railBox.y);
    expect(modifiedBox.y).toBeGreaterThanOrEqual(railBox.y + railBox.height);
    expect(railBox.width).toBeLessThanOrEqual(200);
    await expectNoHorizontalScroll(page);
    await dialog.getByRole("tab", { name: sectionTab, exact: true }).click();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
  }

  await openChannel(page);
  await checkDialog("Channel settings", "Messaging");

  await page
    .getByRole("button", { name: "OpenComms menu", exact: true })
    .first()
    .click();
  await page
    .getByRole("menuitem", { name: "Category settings", exact: true })
    .click();
  await checkDialog("Category settings", "Messaging");

  await workspaceSettings(page);
  await checkDialog("Workspace settings", "Messaging");

  await page
    .getByRole("button", { name: "OpenComms menu", exact: true })
    .first()
    .click();
  await page
    .getByRole("menuitem", { name: "My preferences", exact: true })
    .click();
  await checkDialog("My preferences", "Appearance");

  // Label-left rows at 1440px; stacked inputs and inline switches at 390px.
  await openChannel(page);
  const dialog = settings(page);
  await dialog.getByRole("tab", { name: "Messaging", exact: true }).click();
  const modeLabel = dialog
    .locator("label")
    .filter({ hasText: /^Channel mode$/ });
  const modeSelect = dialog.getByLabel("Channel mode", { exact: true });
  const lBox = (await modeLabel.boundingBox())!;
  const cBox = (await modeSelect.boundingBox())!;
  expect(lBox.x + lBox.width).toBeLessThanOrEqual(cBox.x);
  expect(
    Math.abs(lBox.y + lBox.height / 2 - (cBox.y + cBox.height / 2)),
  ).toBeLessThanOrEqual(6);

  await page.setViewportSize({ width: 1024, height: 768 });
  await expectNoHorizontalScroll(page);
  const messagingTab = dialog.getByRole("tab", {
    name: "Messaging",
    exact: true,
  });
  expect((await messagingTab.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const unnamed = await dialog.getByRole("button").evaluateAll((elements) =>
    elements
      .filter((el) => el.getClientRects().length > 0)
      .filter(
        (el) =>
          !(el.getAttribute("aria-label") || el.textContent?.trim() || ""),
      )
      .map((el) => el.outerHTML.slice(0, 80)),
  );
  expect(unnamed).toEqual([]);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    dialog.getByRole("combobox", { name: "Settings section", exact: true }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
  const stacked = await modeLabel.evaluate((label) => {
    const control = document.getElementById(label.getAttribute("for") ?? "");
    const lb = label.getBoundingClientRect();
    const cb = control!.getBoundingClientRect();
    return { labelBottom: lb.y + lb.height, controlTop: cb.y };
  });
  expect(stacked.labelBottom).toBeLessThanOrEqual(stacked.controlTop + 1);
  await dialog.getByRole("button", { name: /Advanced settings/ }).click();
  const fmtSwitch = dialog.getByRole("switch", {
    name: "Allow message formatting",
    exact: true,
  });
  const fmtLabel = dialog
    .locator("label")
    .filter({ hasText: /^Allow message formatting$/ });
  await expect(fmtSwitch).toBeVisible();
  const inlineSwitch = await fmtLabel.evaluate((label) => {
    const control = label.parentElement!.querySelector('[role="switch"]')!;
    const lb = label.getBoundingClientRect();
    const cb = control.getBoundingClientRect();
    return {
      centerDelta: Math.abs(lb.y + lb.height / 2 - (cb.y + cb.height / 2)),
      controlLeft: cb.x,
      labelLeft: lb.x,
    };
  });
  expect(inlineSwitch.centerDelta).toBeLessThanOrEqual(8);
  expect(inlineSwitch.controlLeft).toBeGreaterThan(inlineSwitch.labelLeft);
});

test("sections without common controls render fields directly and Advanced hides zero count", async ({
  page,
}) => {
  await seedSettings(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/comms");

  const workspace = await workspaceSettings(page);
  await expect(
    workspace.getByRole("button", { name: /Advanced settings/ }),
  ).toHaveCount(0);
  await workspace.getByRole("tab", { name: "Members", exact: true }).click();
  await expect(
    workspace.getByLabel("Direct message access", { exact: true }),
  ).toBeVisible();
  await expect(
    workspace.getByRole("button", { name: /Advanced settings/ }),
  ).toHaveCount(0);
  await workspace.getByRole("tab", { name: "Threads", exact: true }).click();
  await expect(
    workspace.getByLabel("Auto-archive after (days)", { exact: true }),
  ).toBeVisible();
  await expect(
    workspace.getByRole("button", { name: /Advanced settings/ }),
  ).toHaveCount(0);
  await workspace.getByRole("tab", { name: "Messaging", exact: true }).click();
  const zeroAdv = workspace.getByRole("button", {
    name: "Advanced settings",
    exact: true,
  });
  await expect(zeroAdv).toBeVisible();
  await expect(zeroAdv).not.toContainText("0 changed");
  await zeroAdv.click();
  await workspace.getByLabel("Slow mode (seconds)", { exact: true }).fill("5");
  await expect(
    workspace.getByRole("button", {
      name: "Advanced settings 1 changed",
      exact: true,
    }),
  ).toBeVisible();
  await workspace.getByRole("button", { name: "Cancel", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "Discard changes?" })
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();

  await openChannel(page);
  const channel = settings(page);
  await channel.getByRole("tab", { name: "Threads", exact: true }).click();
  await expect(
    channel.getByLabel("Auto-archive after (days)", { exact: true }),
  ).toBeVisible();
  await expect(
    channel.getByRole("button", { name: /Advanced settings/ }),
  ).toHaveCount(0);
  await channel.getByRole("tab", { name: "Members", exact: true }).click();
  await expect(
    channel.getByRole("button", { name: /Advanced settings/ }),
  ).toHaveCount(0);
});

test("create channel and category open with basics only and More settings keeps edits", async ({
  page,
}) => {
  await seedSettings(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/comms");

  await page
    .getByRole("button", { name: "Create channel", exact: true })
    .click();
  const createChannel = page.getByRole("dialog", {
    name: "Create channel",
    exact: true,
  });
  await expect(
    createChannel.getByLabel("Channel name", { exact: true }),
  ).toBeEnabled();
  // The loading window gives way to the real one; measure when it stands.
  await expect
    .poll(async () => (await createChannel.boundingBox())?.width ?? Infinity)
    .toBeLessThanOrEqual(560);
  await expect(createChannel.getByRole("tablist")).toHaveCount(0);
  await expect(
    createChannel.getByRole("button", {
      name: "Reset to default",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    createChannel.getByLabel("Channel name", { exact: true }),
  ).toBeVisible();
  await expect(
    createChannel.getByRole("radiogroup", {
      name: "Who can use this channel",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    createChannel.getByRole("button", { name: /Advanced settings/ }),
  ).toHaveCount(0);
  await expect(
    createChannel.getByLabel("Search settings", { exact: true }),
  ).toHaveCount(0);
  await expect(
    createChannel.getByRole("checkbox", { name: "Modified only", exact: true }),
  ).toHaveCount(0);
  await createChannel.getByRole("radio", { name: /^Department/ }).click();
  await expect(
    createChannel.getByRole("combobox", { name: "Department", exact: true }),
  ).toBeVisible();
  await createChannel.getByRole("radio", { name: /^Organization/ }).click();
  await expect(
    createChannel.getByRole("combobox", { name: "Department", exact: true }),
  ).toHaveCount(0);
  await expect(
    createChannel.getByLabel("Category", { exact: true }),
  ).toBeVisible();
  await expect(
    createChannel.getByLabel("Channel topic", { exact: true }),
  ).toBeVisible();
  await expect(
    createChannel.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeVisible();
  await expect(
    createChannel.getByRole("button", { name: "Create channel", exact: true }),
  ).toBeVisible();

  await createChannel
    .getByLabel("Channel name", { exact: true })
    .fill("yard-brief");
  await createChannel
    .getByLabel("Channel topic", { exact: true })
    .fill("Morning handover notes");
  await createChannel
    .getByRole("button", { name: "More settings", exact: true })
    .click();
  await expect(createChannel.getByRole("tablist")).toBeVisible();
  await expect(
    createChannel.getByRole("button", {
      name: "Reset to default",
      exact: true,
    }),
  ).toBeVisible();
  const expandedBox = (await createChannel.boundingBox())!;
  expect(expandedBox.width).toBeLessThanOrEqual(860);
  expect(expandedBox.height).toBeLessThanOrEqual(640);
  await expect(
    createChannel.getByLabel("Channel name", { exact: true }),
  ).toHaveValue("yard-brief");
  await expect(
    createChannel.getByLabel("Channel topic", { exact: true }),
  ).toHaveValue("Morning handover notes");
  await createChannel
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await page
    .getByRole("alertdialog", { name: "Discard changes?" })
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();

  await page
    .getByRole("button", { name: "OpenComms menu", exact: true })
    .first()
    .click();
  await page
    .getByRole("menuitem", { name: "New category", exact: true })
    .click();
  const createCategory = page.getByRole("dialog", {
    name: "Create category",
    exact: true,
  });
  await expect(
    createCategory.getByLabel("Category name", { exact: true }),
  ).toBeEnabled();
  await expect
    .poll(async () => (await createCategory.boundingBox())?.width ?? Infinity)
    .toBeLessThanOrEqual(560);
  await expect(createCategory.getByRole("tablist")).toHaveCount(0);
  await expect(
    createCategory.getByRole("button", {
      name: "Reset to default",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    createCategory.getByLabel("Category name", { exact: true }),
  ).toBeVisible();
  await expect(
    createCategory.getByLabel("Department", { exact: true }),
  ).toBeVisible();
  await createCategory
    .getByLabel("Category name", { exact: true })
    .fill("Dockyard");
  await createCategory
    .getByRole("button", { name: "More settings", exact: true })
    .click();
  await expect(createCategory.getByRole("tablist")).toBeVisible();
  await expect(
    createCategory.getByRole("button", {
      name: "Reset to default",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    createCategory.getByLabel("Category name", { exact: true }),
  ).toHaveValue("Dockyard");
});

test("personal channels use one table and settings members and access rows are 32px with inline actions", async ({
  page,
}) => {
  await seedSettings(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/comms");

  await page
    .getByRole("button", { name: "OpenComms menu", exact: true })
    .first()
    .click();
  await page
    .getByRole("menuitem", { name: "My preferences", exact: true })
    .click();
  const personal = page.getByRole("dialog", {
    name: "My preferences",
    exact: true,
  });
  await personal
    .getByRole("tab", { name: "Navigation & panels", exact: true })
    .click();
  await expect(
    personal.getByRole("group", { name: "Favorite channels", exact: true }),
  ).toHaveCount(0);
  await expect(
    personal.getByRole("group", { name: "Hidden channels", exact: true }),
  ).toHaveCount(0);
  const table = personal.getByRole("table");
  await expect(table).toBeVisible();
  await expect(
    table.getByRole("checkbox", { name: /^Favorite: #operations$/ }),
  ).toBeVisible();
  await expect(
    table.getByRole("checkbox", { name: /^Hidden: #operations$/ }),
  ).toBeVisible();
  await personal.getByRole("button", { name: "Cancel", exact: true }).click();

  await openChannel(page);
  const dialog = settings(page);
  await dialog.getByRole("tab", { name: "Members", exact: true }).click();
  const memberList = dialog.getByRole("list", {
    name: "People who can use this channel",
    exact: true,
  });
  await expect(memberList.getByRole("listitem").first()).toBeVisible();
  expect(
    (await memberList.getByRole("listitem").first().boundingBox())!.height,
  ).toBeLessThanOrEqual(34);

  await dialog.getByRole("tab", { name: "Access", exact: true }).click();
  const accessHeading = dialog.getByRole("heading", {
    name: "Access",
    exact: true,
  });
  const checkBtn = dialog.getByRole("button", {
    name: "Check one person",
    exact: true,
  });
  const ahBox = (await accessHeading.boundingBox())!;
  const cbBox = (await checkBtn.boundingBox())!;
  expect(
    Math.abs(ahBox.y + ahBox.height / 2 - (cbBox.y + cbBox.height / 2)),
  ).toBeLessThanOrEqual(12);
  expect(cbBox.x).toBeGreaterThan(ahBox.x);

  const alsoHeading = dialog.getByRole("heading", {
    name: "Also has access",
    exact: true,
  });
  const giveBtn = dialog.getByRole("button", {
    name: "Give access",
    exact: true,
  });
  const alBox = (await alsoHeading.boundingBox())!;
  const gbBox = (await giveBtn.boundingBox())!;
  expect(
    Math.abs(alBox.y + alBox.height / 2 - (gbBox.y + gbBox.height / 2)),
  ).toBeLessThanOrEqual(12);
  expect(gbBox.x).toBeGreaterThan(alBox.x);

  const summaryTerms = dialog
    .getByRole("region", { name: "Who can use it", exact: true })
    .getByRole("term");
  expect(
    (await summaryTerms.first().boundingBox())!.height,
  ).toBeLessThanOrEqual(34);

  await checkBtn.click();
  const inspector = page.getByRole("dialog", {
    name: "Effective access",
    exact: true,
  });
  await expect(
    inspector.getByText("Allowed", { exact: true }).first(),
  ).toBeVisible();
  const effectiveRows = inspector.getByRole("listitem");
  await expect(effectiveRows.first()).toBeVisible();
  const effectiveHeights = await effectiveRows.evaluateAll((items) =>
    items.map((item) => Math.round(item.getBoundingClientRect().height)),
  );
  for (const height of effectiveHeights) {
    expect(height).toBeLessThanOrEqual(34);
  }
});

for (const { width, minHeight, maxHeight } of [
  { width: 1440, minHeight: 32, maxHeight: 32 },
  { width: 1024, minHeight: 44, maxHeight: 80 },
  { width: 390, minHeight: 44, maxHeight: 80 },
] as const) {
  test(`discard, reset and archive confirmation buttons are slim at ${width}px`, async ({
    page,
  }) => {
    const data = await seedSettings(page);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto(`/comms?conversation=${data.conversation}`);

    async function checkButtons(dialogName: RegExp | string, names: string[]) {
      const alert = page.getByRole("alertdialog", { name: dialogName });
      await expect(alert).toBeVisible();
      for (const name of names) {
        const box = (await alert
          .getByRole("button", { name, exact: true })
          .boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(minHeight);
        expect(box.height).toBeLessThanOrEqual(maxHeight);
      }
    }

    await openChannel(page);
    const dialog = settings(page);
    await dialog.getByLabel("Channel name", { exact: true }).fill("renamed");
    await dialog
      .getByRole("button", { name: "Reset to default", exact: true })
      .click();
    await checkButtons("Reset channel settings?", [
      "Cancel",
      "Reset to default",
    ]);
    await page
      .getByRole("alertdialog", { name: "Reset channel settings?" })
      .getByRole("button", { name: "Cancel", exact: true })
      .click();

    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await checkButtons("Discard changes?", ["Keep editing", "Discard changes"]);
    await page
      .getByRole("alertdialog", { name: "Discard changes?" })
      .getByRole("button", { name: "Discard changes", exact: true })
      .click();

    if (width === 390)
      await page
        .getByRole("button", { name: "Conversations", exact: true })
        .click();
    const rowMenu = page.getByRole("button", {
      name: "Channel actions: operations",
      exact: true,
    });
    if (width >= 768) await rowMenu.locator("xpath=..").hover();
    await rowMenu.click();
    await page
      .getByRole("menuitem", { name: "Archive channel", exact: true })
      .click();
    await checkButtons("Archive channel?", ["Cancel", "Archive channel"]);
  });
}

test("Comms and its settings never draw the phone layout first on a desktop", async ({
  page,
}) => {
  // Notes each phone-only state that reaches the page, also for one frame.
  await page.addInitScript(() => {
    const seen = new Set<string>();
    new MutationObserver(() => {
      if (
        document.getElementById("channels") &&
        !document.querySelector('[aria-label="Resize channels"]')
      )
        seen.add("one Comms panel");
      for (const label of document.querySelectorAll("label"))
        if (label.textContent === "Settings section")
          seen.add("settings section list");
      document.documentElement.dataset.phoneLayouts = [...seen].join(", ");
    }).observe(document, { childList: true, subtree: true });
  });
  await seedSettings(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/comms");
  const workspace = await workspaceSettings(page);
  await expect(
    workspace.getByRole("tab", { name: "Messaging", exact: true }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-phone-layouts", "");
});

test("searching capabilities finds them from other sections without showing empty state, and personal preferences omit them", async ({
  page,
}) => {
  await seedSettings(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/comms");

  const workspace = await workspaceSettings(page);
  await workspace.getByRole("tab", { name: "Messaging", exact: true }).click();
  const search = workspace.getByRole("searchbox", {
    name: "Search settings",
    exact: true,
  });
  for (const [query, label] of [
    ["attach files", "Attach files"],
    ["moderate", "Moderate conversations"],
    ["link records", "Link records"],
  ] as const) {
    await search.fill(query);
    await expect(
      workspace.getByText(label, { exact: true }).first(),
    ).toBeVisible();
    await expect(
      workspace.getByText("No settings match these filters.", { exact: true }),
    ).toHaveCount(0);
  }
  // "Modified only" also filters the capabilities, so a search can end with nothing.
  await workspace
    .getByRole("checkbox", { name: "Modified only", exact: true })
    .click();
  await expect(
    workspace.getByText("No settings match these filters.", { exact: true }),
  ).toBeVisible();
  await expect(
    workspace.getByLabel("Capabilities for", { exact: true }),
  ).toHaveCount(0);
  // A group holds this one: the list says that Everyone does not.
  await search.fill("pin");
  await expect(
    workspace.getByText("No matching capabilities for Everyone.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    workspace.getByText("No settings match these filters.", { exact: true }),
  ).toHaveCount(0);
  await workspace.getByRole("button", { name: "Cancel", exact: true }).click();

  await page
    .getByRole("button", { name: "OpenComms menu", exact: true })
    .first()
    .click();
  await page
    .getByRole("menuitem", { name: "My preferences", exact: true })
    .click();
  const personal = page.getByRole("dialog", {
    name: "My preferences",
    exact: true,
  });
  await personal
    .getByRole("searchbox", { name: "Search settings", exact: true })
    .fill("attach files");
  await expect(personal.getByText("Attach files", { exact: true })).toHaveCount(
    0,
  );
});

test("panel width sliders expose accessible names from their row labels", async ({
  page,
}) => {
  await seedSettings(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/comms");

  await page
    .getByRole("button", { name: "OpenComms menu", exact: true })
    .first()
    .click();
  await page
    .getByRole("menuitem", { name: "My preferences", exact: true })
    .click();
  const personal = page.getByRole("dialog", {
    name: "My preferences",
    exact: true,
  });
  await personal
    .getByRole("tab", { name: "Navigation & panels", exact: true })
    .click();
  await personal.getByRole("button", { name: /Advanced settings/ }).click();
  for (const name of [
    "Channel panel width (pixels)",
    "Member panel width (pixels)",
    "Thread panel width (pixels)",
  ]) {
    await expect(
      personal.getByRole("slider", { name, exact: true }),
    ).toBeVisible();
  }
});

test("locked non-grantable capabilities show Locked by workspace, effective access names scope and stays readable on phones", async ({
  page,
}) => {
  const data = await seedSettings(page, "admin", undefined, (state, room) => {
    const conversation = state.conversations[room];
    if (conversation.kind !== "channel" || !conversation.category_id)
      throw new Error("Expected categorized channel fixture");
    const categoryId = conversation.category_id;
    state.capability_locks = ["attachFiles"];
    state.configuration[`category:${categoryId}`] = {
      settings: {},
      capabilities: {
        scope: { kind: "category", id: categoryId },
        everyone: { react: false },
        group_grants: [],
      },
    };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/comms?conversation=${data.conversation}`);

  await openChannel(page);
  const dialog = settings(page);
  await dialog.getByRole("tab", { name: "Access", exact: true }).click();
  await dialog.getByRole("button", { name: /Advanced settings/ }).click();
  await dialog
    .getByRole("combobox", { name: "Capabilities for", exact: true })
    .selectOption({ label: "Dispatch team" });
  const attachRow = dialog
    .getByRole("group", { name: "Attach files", exact: true })
    .filter({ hasText: "Not grantable here." });
  await expect(
    attachRow.getByText("Locked by workspace", { exact: true }),
  ).toBeVisible();
  await expect(attachRow).toHaveClass(/opacity-60/);

  await dialog
    .getByRole("button", { name: "Check one person", exact: true })
    .click();
  const inspector = page.getByRole("dialog", {
    name: "Effective access",
    exact: true,
  });
  await inspector
    .getByRole("combobox", { name: "Check access for", exact: true })
    .selectOption(data.sofia);
  const pinRow = inspector
    .getByRole("listitem")
    .filter({ hasText: "Pin messages" });
  await expect(pinRow).toContainText("the workspace");
  const reactRow = inspector
    .getByRole("listitem")
    .filter({ hasText: "Add reactions" });
  await expect(reactRow).toContainText("the category");

  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalScroll(page);
  const layout = await reactRow.evaluate((item) => {
    const label = item.children[0].getBoundingClientRect();
    const badge = item
      .querySelector('[data-slot="badge"]')!
      .getBoundingClientRect();
    const reason = [...item.querySelectorAll("span")].find((el) =>
      el.textContent?.includes("the category"),
    )!;
    const reasonBox = reason.getBoundingClientRect();
    return {
      rowWidth: item.getBoundingClientRect().width,
      reasonWidth: reasonBox.width,
      reasonTop: reasonBox.y,
      firstLineBottom: Math.max(label.y + label.height, badge.y + badge.height),
    };
  });
  expect(layout.reasonWidth).toBeGreaterThanOrEqual(layout.rowWidth - 40);
  expect(layout.reasonTop).toBeGreaterThanOrEqual(layout.firstLineBottom - 1);
});

for (const viewport of [
  { label: "tablet", width: 1024, height: 768 },
  { label: "phone", width: 390, height: 844 },
]) {
  test(`long member names keep the access badge inside the row on ${viewport.label}`, async ({
    page,
  }) => {
    await seedSettings(page, "admin", undefined, (state) => {
      const member = Object.values(state.people).find(
        (person) => person.display_name === "Noah Tan",
      )!;
      member.display_name =
        "Alexandria Bartholomew-Wellington III Senior Coordinator";
    });
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await page.goto("/comms");

    if (viewport.width === 390)
      await page.getByRole("button", { name: /^operations(,|$)/ }).click();
    await openChannel(page);
    const dialog = settings(page);
    if (viewport.width === 390)
      await dialog
        .getByRole("combobox", { name: "Settings section", exact: true })
        .selectOption({ label: "Members" });
    else
      await dialog.getByRole("tab", { name: "Members", exact: true }).click();
    const row = dialog
      .getByRole("list", {
        name: "People who can use this channel",
        exact: true,
      })
      .getByRole("listitem")
      .filter({
        hasText: "Alexandria Bartholomew-Wellington III Senior Coordinator",
      });
    await expect(row).toBeVisible();
    const bounds = await row.evaluate((item) => {
      const rowRect = item.getBoundingClientRect();
      const badge = item
        .querySelector('[data-slot="badge"]')!
        .getBoundingClientRect();
      return {
        rowRight: rowRect.x + rowRect.width,
        badgeRight: badge.x + badge.width,
      };
    });
    expect(bounds.badgeRight).toBeLessThanOrEqual(bounds.rowRight + 1);
  });
}

for (const viewport of [
  { label: "desktop", width: 1440, height: 900 },
  { label: "phone", width: 390, height: 844 },
]) {
  test(`More settings moves keyboard focus to Search settings without refocusing name on ${viewport.label}`, async ({
    page,
  }) => {
    await seedSettings(page);
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await page.goto("/comms");

    if (viewport.width === 390) {
      await page
        .getByRole("button", { name: "OpenComms menu", exact: true })
        .first()
        .click();
      await page
        .getByRole("menuitem", { name: "New channel", exact: true })
        .click();
    } else {
      await page
        .getByRole("button", { name: "Create channel", exact: true })
        .click();
    }
    const dialog = page.getByRole("dialog", {
      name: "Create channel",
      exact: true,
    });
    const nameInput = dialog.getByLabel("Channel name", { exact: true });
    await expect(nameInput).toBeEnabled();
    await nameInput.fill("keyboard-room");
    const more = dialog.getByRole("button", {
      name: "More settings",
      exact: true,
    });
    await more.focus();
    await page.keyboard.press("Enter");
    const search = dialog.getByRole("searchbox", {
      name: "Search settings",
      exact: true,
    });
    await expect(search).toBeFocused();
    await expect(nameInput).not.toBeFocused();
    await expect(
      dialog.getByRole("button", { name: "Reset to default", exact: true }),
    ).not.toBeFocused();
  });
}

test("Workspace settings Members hides the empty Workspace locks heading", async ({
  page,
}) => {
  await seedSettings(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/comms");

  const workspace = await workspaceSettings(page);
  await workspace.getByRole("tab", { name: "Members", exact: true }).click();
  await expect(
    workspace.getByLabel("Direct message access", { exact: true }),
  ).toBeVisible();
  await expect(
    workspace.getByText("Workspace locks", { exact: true }),
  ).toHaveCount(0);
});
