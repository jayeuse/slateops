import { readFile } from "node:fs/promises";
import type { Route } from "@playwright/test";
import {
  expect,
  heldResponse,
  test,
  signedInAs,
  defaultOrganization,
  defaultSignedInIdentity,
  expectNoHorizontalScroll,
  type Page,
} from "./helpers/test";
import { profilePreferences } from "./helpers/profile-api";
import { installCommsLiveApi } from "./helpers/comms-live-api";
import { createMemoryCommsRuntime } from "../support/comms-memory/memory-client";
import { createMemorySeed } from "../support/comms-memory/memory/seed";
import { validateMemoryState } from "../support/comms-memory/memory/snapshot";

const freshPassword = "owned-synthetic-proof";
const longReportText =
  "First reported line\nSecond reported line with a much longer sentence that would be cut to one line before this fix, so the whole text must wrap and show every word.\nThird reported line";

/** Seeds the fixture server world, then serves it through the live /api routes. */
async function seedTools(
  page: Page,
  member = false,
  scheduledAt = "2099-12-01T12:00:00Z",
  extras?: {
    withGroup?: boolean;
    extraHistory?: boolean;
    scopedHistory?: boolean;
    failedSchedule?: boolean;
    longReport?: boolean;
  },
) {
  const owner = {
    user_id: "00000000-0000-4000-8000-000000000101",
    org_id: defaultOrganization.org_id,
  };
  const initial = createMemorySeed(owner, {
    role: "admin",
    display_name: "Tools owner",
  });
  const room = Object.values(initial.conversations)[0];
  const root = Object.values(initial.messages).find(
    (message) => message.parent_id === null,
  )!;
  const reply = Object.values(initial.messages).find(
    (message) => message.parent_id !== null,
  )!;
  let tick = 0;
  const clock = () => Date.parse("2026-10-20T00:00:00Z") + tick++;
  const seeding = createMemoryCommsRuntime({ owner, initial }, { clock });
  let snapshot;
  const scheduleIds: string[] = [];
  try {
    const client = seeding.client;
    if (extras?.withGroup) {
      const otherIds = Object.keys(initial.people).filter(
        (id) => id !== owner.user_id,
      );
      await client.createGroup({
        name: "Private dispatch",
        participant_ids: [owner.user_id, ...otherIds.slice(0, 2)],
      });
    }
    await client.reportMessage(room.id, root.id, {
      reason: "Review dispatch wording",
    });
    await client.removeMessage(room.id, reply.id, {
      if_match: (await client.getMessage(room.id, reply.id)).etag,
    });
    await client.createTemplate({
      name: "Dispatch defaults",
      description: "Owned example",
      settings: { mention_limit: 4 },
    });
    const scope = { kind: "workspace" } as const;
    await client.updateSettings(
      scope,
      { formatting: false },
      { if_match: (await client.getSettings(scope)).etag },
    );
    if (extras?.extraHistory) {
      await client.updateSettings(
        scope,
        { slow_mode_seconds: 30 },
        { if_match: (await client.getSettings(scope)).etag },
      );
    }
    if (extras?.scopedHistory) {
      const category = Object.values(initial.categories)[0];
      const categoryScope = { kind: "category" as const, id: category.id };
      await client.updateSettings(
        categoryScope,
        { slow_mode_seconds: 12 },
        { if_match: (await client.getSettings(categoryScope)).etag },
      );
      const channelScope = { kind: "channel" as const, id: room.id };
      await client.updateSettings(
        channelScope,
        { slow_mode_seconds: 45 },
        { if_match: (await client.getSettings(channelScope)).etag },
      );
    }
    for (const body of ["Deliver scheduled update", "Cancel this schedule"]) {
      const created = await client.createSchedule({
        conversation_id: room.id,
        client_key: crypto.randomUUID(),
        body,
        attachment_ids: [],
        record_ids: [],
        mention_user_ids: [],
        mentions_channel: false,
        mentions_here: false,
        reply_to_id: null,
        parent_id: null,
        also_send_to_channel: false,
        send_at: scheduledAt,
      });
      scheduleIds.push(created.data.id);
    }
    snapshot = seeding.exportSnapshot();
  } finally {
    seeding.dispose();
  }
  if (extras?.failedSchedule) {
    const failed = snapshot.state.schedules[scheduleIds[1]];
    failed.status = "failed";
    failed.failure_code = "access_lost";
    failed.message_id = null;
  }
  if (extras?.longReport)
    snapshot.state.messages[root.id].body = longReportText;
  if (member) {
    snapshot.state.people[owner.user_id].role = "member";
    // A manager row on the channel's roster (D44): manages, never an admin.
    snapshot.state.members[room.id][owner.user_id] = {
      user_id: owner.user_id,
      member_role: "manager",
      joined_at: room.created_at,
    };
  }
  validateMemoryState(snapshot.state, owner.org_id);
  const actor = owner.user_id;
  const runtime = createMemoryCommsRuntime(
    { owner: { ...owner, user_id: actor }, initial: snapshot.state },
    {
      clock,
      verifyConfirmation: async (password) => password === freshPassword,
    },
  );
  await signedInAs(page, {
    id: actor,
    role: member ? "member" : "admin",
  });
  const server = await installCommsLiveApi(page, { userId: actor, runtime });
  return { owner, conversation: room.id, clock, runtime, server };
}
async function openTool(page: Page, name: string) {
  await page
    .getByRole("button", { name: "OpenComms menu", exact: true })
    .first()
    .click();
  const admin = page.getByRole("menuitem", { name: /^Admin tools/ });
  await expect(admin).toBeVisible();
  await admin.click();
  const item = page.getByRole("menuitem", {
    name: new RegExp(`^${name}(?: |$)`),
  });
  await expect(item).toBeVisible();
  await item.click();
  const tool = page.getByRole("region", { name, exact: true });
  await expect(tool).toBeVisible();
  return tool;
}

test("admin tools use the main work region and guard a draft on Back and conversation navigation", async ({
  page,
}) => {
  await seedTools(page);
  await page.goto("/comms");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Keep the conversation draft");
  await openTool(page, "Channel templates");
  await expect(
    page.getByRole("dialog", { name: "Channel templates", exact: true }),
  ).toHaveCount(0);
  const tool = page.getByRole("region", {
    name: "Channel templates",
    exact: true,
  });
  await tool.getByRole("button", { name: /Advanced settings/ }).click();
  await tool
    .getByLabel("Template name", { exact: true })
    .fill("Unfinished template");
  await page.getByRole("button", { name: /^operations(,|$)/ }).click();
  const discard = page.getByRole("alertdialog", {
    name: "Discard changes?",
    exact: true,
  });
  await expect(discard).toBeVisible();
  await discard
    .getByRole("button", { name: "Keep editing", exact: true })
    .click();
  await expect(tool.getByLabel("Template name", { exact: true })).toHaveValue(
    "Unfinished template",
  );
  await tool
    .getByRole("button", { name: "Back to conversation", exact: true })
    .click();
  await discard
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await expect(composer).toHaveValue("Keep the conversation draft");
});

test("scheduled messages use two panes with the first pending item selected without bypassing confirmation", async ({
  page,
}) => {
  await seedTools(page);
  await page.goto("/comms");
  const tool = await openTool(page, "Scheduled messages");
  await expect(
    tool.getByRole("button", { name: /Advanced settings/ }),
  ).toHaveCount(0);
  const firstRow = tool.getByRole("button", {
    name: /^Edit scheduled message: Deliver scheduled update/,
  });
  const secondRow = tool.getByRole("button", {
    name: /^Edit scheduled message: Cancel this schedule/,
  });
  await expect(firstRow).toHaveAttribute("aria-pressed", "true");
  await expect(secondRow).toHaveAttribute("aria-pressed", "false");
  await expect(
    tool.getByRole("button", { name: "Send message now", exact: true }),
  ).toHaveCount(1);
  await expect(
    tool.getByRole("button", { name: "Cancel scheduled message", exact: true }),
  ).toHaveCount(1);
  await tool
    .getByRole("button", { name: "Send message now", exact: true })
    .click();
  await expect(
    tool.getByText("Scheduled message sent.", { exact: true }),
  ).toHaveCount(0);
  await tool
    .getByRole("button", { name: "Send this message now", exact: true })
    .click();
  await expect(
    tool.getByText("Scheduled message sent.", { exact: true }),
  ).toBeVisible();
  await secondRow.click();
  await tool
    .getByRole("button", { name: "Cancel scheduled message", exact: true })
    .click();
  await expect(
    tool.getByText("Scheduled message cancelled.", { exact: true }),
  ).toBeVisible();
});

test("moderation shows reports and posting controls in two panes without Advanced settings", async ({
  page,
}) => {
  await seedTools(page);
  await page.goto("/comms");
  const tool = await openTool(page, "Moderation");
  await expect(
    tool.getByRole("button", { name: /Advanced settings/ }),
  ).toHaveCount(0);
  await expect(
    tool.getByText("Review dispatch wording", { exact: true }),
  ).toBeVisible();
  await expect(
    tool.getByLabel("Restrict person", { exact: true }),
  ).toBeVisible();
  await tool
    .getByRole("button", { name: "Resolve report", exact: true })
    .click();
  await expect(tool.getByText("resolved", { exact: true })).toBeVisible();
  await tool
    .getByRole("button", { name: "Restore message", exact: true })
    .click();
  await expect(
    tool.getByText("Message restored.", { exact: true }),
  ).toBeVisible();
  await expect(
    tool.getByRole("button", { name: "Restore message", exact: true }),
  ).toHaveCount(0);
  await tool.getByLabel("Slow mode (seconds)", { exact: true }).fill("3");
  await tool
    .getByRole("button", { name: "Save slow mode", exact: true })
    .click();
  await expect(
    tool.getByText("Moderation settings saved.", { exact: true }),
  ).toBeVisible();
});

test("scheduled messages edit in the regional timezone then send now and cancel through the client", async ({
  page,
}) => {
  const data = await seedTools(page);
  const prefs = profilePreferences(data.owner.user_id);
  await page.route(`**/api/users/${data.owner.user_id}/preferences`, (route) =>
    route.fulfill({
      json: {
        ...prefs,
        appearance: {
          ...prefs.appearance,
          timezone: "America/New_York",
          time_format: "24h",
        },
      },
    }),
  );
  await page.goto("/comms");
  const tool = await openTool(page, "Scheduled messages");
  await tool.getByRole("button", { name: /Deliver scheduled update/ }).click();
  await expect(tool.getByLabel("Scheduled time", { exact: true })).toHaveValue(
    "2099-12-01T07:00",
  );
  await tool
    .getByLabel("Scheduled message", { exact: true })
    .fill("Updated scheduled delivery");
  await tool.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(
    tool.getByText("Scheduled message saved.", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await tool
    .getByRole("button", { name: /Updated scheduled delivery/ })
    .click();
  await expect(tool.getByLabel("Scheduled time", { exact: true })).toHaveValue(
    "2099-12-01T07:00",
  );
  await tool
    .getByRole("button", { name: "Preview scheduled message", exact: true })
    .click();
  await tool
    .getByRole("button", { name: "Send this message now", exact: true })
    .click();
  await expect(
    tool.getByText("Scheduled message sent.", { exact: true }),
  ).toBeVisible();
  await tool.getByRole("button", { name: /Cancel this schedule/ }).click();
  await tool
    .getByRole("button", { name: "Cancel scheduled message", exact: true })
    .click();
  await expect(
    tool.getByText("Scheduled message cancelled.", { exact: true }),
  ).toBeVisible();
});

async function newYorkOutbox(page: Page, scheduledAt: string) {
  const data = await seedTools(page, false, scheduledAt);
  const prefs = profilePreferences(data.owner.user_id);
  await page.route(`**/api/users/${data.owner.user_id}/preferences`, (route) =>
    route.fulfill({
      json: {
        ...prefs,
        appearance: {
          ...prefs.appearance,
          timezone: "America/New_York",
          time_format: "24h",
        },
      },
    }),
  );
  await page.goto("/comms");
  const tool = await openTool(page, "Scheduled messages");
  await tool.getByRole("button", { name: /Deliver scheduled update/ }).click();
  return { ...data, tool };
}

/** Reads the stored instant from the fixture server, not the browser. */
async function savedSchedule(
  runtime: ReturnType<typeof createMemoryCommsRuntime>,
  body: string,
) {
  const rows = Object.values(runtime.exportSnapshot().state.schedules);
  return rows.find((row) => row.request.body === body)?.request.send_at;
}

test("a body-only edit of an existing fold schedule preserves its exact original instant", async ({
  page,
}) => {
  const original = "2026-11-01T05:30:45.123Z";
  const { tool, runtime } = await newYorkOutbox(page, original);
  await expect(tool.getByLabel("Scheduled time", { exact: true })).toHaveValue(
    "2026-11-01T01:30",
  );
  await tool
    .getByLabel("Scheduled message", { exact: true })
    .fill("Body edited without changing the instant");
  await tool.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(
    tool.getByText("Scheduled message saved.", { exact: true }),
  ).toBeVisible();
  expect(
    await savedSchedule(runtime, "Body edited without changing the instant"),
  ).toBe(original);
  await expect(
    tool.getByRole("button", { name: /Deliver scheduled update/ }),
  ).toHaveCount(0);
  await page.reload();
  await tool
    .getByRole("button", { name: /Body edited without changing the instant/ })
    .click();
  await expect(tool.getByLabel("Scheduled time", { exact: true })).toHaveValue(
    "2026-11-01T01:30",
  );
});

test("editing a schedule into a fold requires an offset and a gap refuses without losing the draft", async ({
  page,
}) => {
  const { tool, runtime } = await newYorkOutbox(page, "2099-12-01T12:00:00Z");
  const input = tool.getByLabel("Scheduled time", { exact: true });
  const body = tool.getByLabel("Scheduled message", { exact: true });
  await body.fill("Explicit later fold occurrence");
  await input.fill("2026-11-01T01:45");
  const offset = tool.getByRole("combobox", {
    name: "Scheduled UTC offset",
    exact: true,
  });
  await expect(offset).toBeVisible();
  await expect(offset).toHaveValue("");
  await tool.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(tool.getByRole("alert")).toContainText("occurs twice");
  expect(await savedSchedule(runtime, "Deliver scheduled update")).toBe(
    "2099-12-01T12:00:00Z",
  );
  await offset.selectOption("-05:00");
  await tool.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(
    tool.getByText("Scheduled message saved.", { exact: true }),
  ).toBeVisible();
  expect(await savedSchedule(runtime, "Explicit later fold occurrence")).toBe(
    "2026-11-01T06:45:00Z",
  );
  await body.fill("Keep this draft after the nonexistent time");
  await input.fill("2027-03-14T02:30");
  await tool.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(tool.getByRole("alert")).toContainText("does not exist");
  await expect(input).toHaveValue("2027-03-14T02:30");
  await expect(body).toHaveValue("Keep this draft after the nonexistent time");
  expect(await savedSchedule(runtime, "Explicit later fold occurrence")).toBe(
    "2026-11-01T06:45:00Z",
  );
});

test("retention previews the org policy before applying and keeps file overrides in Advanced", async ({
  page,
}) => {
  await seedTools(page);
  await page.goto("/comms");
  const tool = await openTool(page, "Message retention");
  await expect(
    tool.getByLabel("Retention applies to", { exact: true }),
  ).toBeHidden();
  const previewImpact = tool.getByRole("button", {
    name: "Preview impact",
    exact: true,
  });
  await expect(previewImpact).toBeDisabled();
  await expect(previewImpact).toHaveAccessibleDescription(
    "Change the retention days to preview.",
  );
  // The step-up password is asked for only once there is a change to preview.
  await expect(
    tool.getByLabel("Current password", { exact: true }),
  ).toHaveCount(0);
  await tool
    .getByLabel("Retention days (0 keeps everything)", { exact: true })
    .fill("7");
  await expect(previewImpact).toHaveAccessibleDescription(
    "Enter your current password to preview.",
  );
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  await tool
    .getByRole("button", { name: "Preview impact", exact: true })
    .click();
  await expect(
    tool.getByText(/messages and .* files would be affected/),
  ).toBeVisible();
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  await tool
    .getByRole("button", { name: "Apply retention policy", exact: true })
    .click();
  await expect(
    tool.getByText("Retention policy saved.", { exact: true }),
  ).toBeVisible();
  await tool.getByRole("button", { name: /Advanced settings/ }).click();
  await tool
    .getByLabel("File retention days (0 keeps everything)", { exact: true })
    .fill("14");
  await expect(
    tool.getByRole("button", { name: "Apply retention policy", exact: true }),
  ).toHaveCount(0);
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  await tool
    .getByRole("button", { name: "Preview impact", exact: true })
    .click();
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  await tool
    .getByRole("button", { name: "Apply retention policy", exact: true })
    .click();
  await expect(
    tool.getByText("Retention policy saved.", { exact: true }),
  ).toBeVisible();
});

test("export starts a job with its format and dates and downloads its file", async ({
  page,
}) => {
  const { server } = await seedTools(page);
  await page.goto("/comms");
  const tool = await openTool(page, "Export messages");
  await tool.getByLabel("Export format", { exact: true }).selectOption("xlsx");
  await tool.getByLabel("From date", { exact: true }).fill("2026-01-01");
  await tool.getByLabel("Before date", { exact: true }).fill("2027-01-01");
  await tool.getByRole("button", { name: "Start export", exact: true }).click();
  const download = page.waitForEvent("download");
  await tool
    .getByRole("button", { name: "Download export", exact: true })
    .click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("opencomms-sample.csv");
  expect(await readFile((await file.path())!, "utf8")).toContain(
    '"OpenComms","Local sample export"',
  );
  expect(
    server.requests.filter(
      (request) => request.method === "POST" && request.path === "/exports",
    ),
  ).toHaveLength(1);
});

test("templates apply a saved preview before advanced authoring and preserve invalid JSON", async ({
  page,
}) => {
  const { server } = await seedTools(page);
  await page.goto("/comms");
  const tool = await openTool(page, "Channel templates");
  await expect(tool.getByLabel("Template name", { exact: true })).toBeHidden();
  await tool
    .getByLabel("Template", { exact: true })
    .selectOption({ label: "Dispatch defaults" });
  await expect(
    tool.getByRole("button", { name: /Advanced settings/ }),
  ).toBeVisible();
  await tool
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await expect(tool.getByText(/mention limit: Inherited → 4/)).toBeVisible();
  await tool
    .getByRole("button", { name: "Apply selected settings", exact: true })
    .click();
  await expect(
    tool.getByText("Selected settings applied.", { exact: true }),
  ).toBeVisible();
  expect(
    server.requests.find((request) =>
      /^\/templates\/[^/]+\/applications$/.test(request.path),
    )?.ifMatch,
  ).toMatch(/^"[^"]+"$/);
  await tool.getByRole("button", { name: /Advanced settings/ }).click();
  await tool
    .getByLabel("Settings JSON", { exact: true })
    .fill('{"unsupported":true}');
  await tool
    .getByRole("button", { name: "Validate import", exact: true })
    .click();
  await expect(tool.getByRole("alert")).toContainText("unsupported fields");
  await expect(tool.getByLabel("Settings JSON", { exact: true })).toHaveValue(
    '{"unsupported":true}',
  );
});

test("channel templates with no saved template say so beside a labelled channel search", async ({
  page,
}) => {
  const owner = {
    user_id: defaultSignedInIdentity.id,
    org_id: defaultOrganization.org_id,
  };
  const runtime = createMemoryCommsRuntime({
    owner,
    initial: createMemorySeed(owner, {
      role: "admin",
      display_name: "Templates owner",
    }),
  });
  const server = await installCommsLiveApi(page, { runtime });
  try {
    await page.goto("/comms?tool=templates");
    const tool = page.getByRole("region", {
      name: "Channel templates",
      exact: true,
    });
    await expect(
      tool.getByLabel("Template", { exact: true }),
    ).toHaveAccessibleDescription(
      "No templates yet. Create one in Advanced settings.",
    );
    await expect(
      tool.getByRole("textbox", { name: "Find channels", exact: true }),
    ).toBeVisible();
    const preview = tool.getByRole("button", {
      name: "Preview changes",
      exact: true,
    });
    await expect(preview).toBeDisabled();
    await expect(preview).toHaveAccessibleDescription(
      "No templates yet. Create one in Advanced settings.",
    );
  } finally {
    server.close();
  }
});

test("a template changed by someone else refuses the stale save and keeps the draft", async ({
  page,
}) => {
  const { server } = await seedTools(page);
  await page.goto("/comms");
  const tool = await openTool(page, "Channel templates");
  await tool
    .getByLabel("Template", { exact: true })
    .selectOption({ label: "Dispatch defaults" });
  await tool.getByRole("button", { name: /Advanced settings/ }).click();
  const name = tool.getByLabel("Template name", { exact: true });
  await expect(name).toHaveValue("Dispatch defaults");
  await name.fill("Dispatch defaults, revised");
  server.conflictNextWrite(/^\/templates\/[^/]+$/);
  await tool
    .getByRole("button", { name: "Save template", exact: true })
    .click();
  await expect(tool.getByRole("alert")).toContainText(
    "changed this after you opened it",
  );
  await expect(name).toHaveValue("Dispatch defaults, revised");
  const save = server.requests.find(
    (request) =>
      request.method === "PUT" && /^\/templates\/[^/]+$/.test(request.path),
  );
  expect(save?.ifMatch).toMatch(/^"[^"]+"$/);
});

test("a stale template preview is refused on apply and must be previewed again", async ({
  page,
}) => {
  const { server } = await seedTools(page);
  await page.goto("/comms");
  const tool = await openTool(page, "Channel templates");
  await tool
    .getByLabel("Template", { exact: true })
    .selectOption({ label: "Dispatch defaults" });
  await tool
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  const apply = tool.getByRole("button", {
    name: "Apply selected settings",
    exact: true,
  });
  await expect(apply).toBeVisible();
  server.conflictNextWrite(/^\/templates\/[^/]+\/applications$/);
  await apply.click();
  await expect(tool.getByRole("alert")).toContainText(
    "Preview the current state again.",
  );
  await expect(apply).toHaveCount(0);
});

test("settings history selects a row in two panes to show changes and preview restoration", async ({
  page,
}) => {
  await seedTools(page);
  await page.goto("/comms");
  const tool = await openTool(page, "Settings history");
  await expect(
    tool.getByRole("button", { name: /Advanced settings/ }),
  ).toHaveCount(0);
  await expect(
    tool.getByRole("button", { name: "Before and after", exact: true }),
  ).toHaveCount(0);
  await expect(
    tool.getByLabel("Change to restore", { exact: true }),
  ).toHaveCount(0);
  await expect(
    tool.getByText("Inherited → Disabled", { exact: true }),
  ).toBeVisible();
  const previewRestore = tool.getByRole("button", {
    name: "Preview restoration",
    exact: true,
  });
  await expect(previewRestore).toBeDisabled();
  await expect(previewRestore).toHaveAccessibleDescription(
    "Enter your current password to preview.",
  );
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  await previewRestore.click();
  await expect(
    tool.getByLabel("Restoration preview", { exact: true }),
  ).toBeVisible();
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  await tool
    .getByRole("button", { name: "Confirm restoration", exact: true })
    .click();
  await expect(
    tool.getByText("Configuration restored.", { exact: true }),
  ).toBeVisible();
});

// The browser runs in UTC; the organization works in Manila, 8 hours ahead.
test("settings history and moderation show times in the workspace time zone", async ({
  page,
}) => {
  await seedTools(page);
  await page.goto("/comms");
  const history = await openTool(page, "Settings history");
  // One time in the row and one above its changes.
  await expect(history.getByText(/Oct 20, 2026, 8:00\sam/i)).toHaveCount(2);
  const moderation = await openTool(page, "Moderation");
  await expect(moderation.getByText(/Sep 11, 2026, 9:00\sam/i)).toBeVisible();
});

test("settings history switches the right pane when another row is selected and cancels restoration preview", async ({
  page,
}) => {
  await seedTools(page, false, undefined, { extraHistory: true });
  await page.goto("/comms");
  const tool = await openTool(page, "Settings history");
  const rows = tool.locator("button[aria-pressed]");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(
    tool.getByText("Inherited → Disabled", { exact: true }),
  ).toBeVisible();
  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(tool.getByText("Inherited → 30", { exact: true })).toBeVisible();
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  await tool
    .getByRole("button", { name: "Preview restoration", exact: true })
    .click();
  await expect(
    tool.getByLabel("Restoration preview", { exact: true }),
  ).toBeVisible();
  await tool
    .getByRole("button", { name: "Cancel restoration", exact: true })
    .click();
  await expect(
    tool.getByLabel("Restoration preview", { exact: true }),
  ).toHaveCount(0);
  await expect(
    tool.getByText("Configuration restored.", { exact: true }),
  ).toHaveCount(0);
});

test("export refuses private sources until a reason, confirmation, and password are supplied", async ({
  page,
}) => {
  const { server } = await seedTools(page, false, undefined, {
    withGroup: true,
  });
  await page.goto("/comms");
  const tool = await openTool(page, "Export messages");
  await tool.getByRole("button", { name: /Advanced settings/ }).click();
  await tool.getByRole("checkbox", { name: "Private dispatch" }).check();
  await expect(
    tool.getByText(
      "Private sources selected. An administrator reason, confirmation and current password are required.",
      { exact: true },
    ),
  ).toBeVisible();
  const startExport = tool.getByRole("button", {
    name: "Start export",
    exact: true,
  });
  await expect(startExport).toBeDisabled();
  await expect(startExport).toHaveAccessibleDescription(
    "Enter a reason for the private sources.",
  );
  await tool
    .getByLabel("Recorded reason", { exact: true })
    .fill("Compliance review");
  await expect(startExport).toBeDisabled();
  await expect(startExport).toHaveAccessibleDescription(
    "Check the private sources confirmation first.",
  );
  await tool
    .getByRole("checkbox", {
      name: "I confirm these private sources are needed for the recorded reason.",
      exact: true,
    })
    .check();
  await expect(startExport).toBeDisabled();
  await expect(startExport).toHaveAccessibleDescription(
    "Enter your current password to export.",
  );
  expect(
    server.requests.filter(
      (request) => request.method === "POST" && request.path === "/exports",
    ),
  ).toHaveLength(0);
});

const mainAdminTools = [
  "Moderation",
  "Scheduled messages",
  "Message retention",
  "Export messages",
  "Channel templates",
  "Settings history",
] as const;

test("all six main admin tools split into two scrolling panes on desktop", async ({
  page,
}) => {
  await seedTools(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const name of mainAdminTools) {
    await page.goto("/comms");
    const tool = await openTool(page, name);
    await expect(tool.getByText("Loading tool", { exact: true })).toHaveCount(
      0,
    );
    const panes = await tool
      .locator('[data-slot="tool-pane"]')
      .evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
            overflowY: getComputedStyle(element).overflowY,
          };
        }),
      );
    expect(panes, `${name} panes at 1440px`).toHaveLength(2);
    expect(
      panes[0].x + panes[0].width,
      `${name} side-by-side`,
    ).toBeLessThanOrEqual(panes[1].x + 2);
    expect(["auto", "scroll"]).toContain(panes[0].overflowY);
    expect(["auto", "scroll"]).toContain(panes[1].overflowY);
    await expectNoHorizontalScroll(page);
    const wideButtons = await tool
      .locator('[data-slot="tool-pane"] button')
      .evaluateAll(
        (buttons, paneWidth) =>
          buttons
            .filter((button) => {
              if (button.getClientRects().length === 0) return false;
              if (button.getAttribute("aria-pressed") !== null) return false;
              if (button.getAttribute("aria-expanded") !== null) return false;
              return true;
            })
            .filter(
              (button) => button.getBoundingClientRect().width > paneWidth - 64,
            )
            .map((button) => button.textContent?.trim() ?? ""),
        panes[0].width,
      );
    expect(wideButtons, `${name} natural-width buttons`).toEqual([]);
  }
});

for (const viewport of [
  { label: "tablet", width: 1024, height: 768 },
  { label: "phone", width: 390, height: 844 },
]) {
  test(`all six main admin tools stack with 44px buttons on ${viewport.label}`, async ({
    page,
  }) => {
    await seedTools(page);
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    for (const name of mainAdminTools) {
      await page.goto("/comms");
      const tool = await openTool(page, name);
      await expect(tool.getByText("Loading tool", { exact: true })).toHaveCount(
        0,
      );
      const panes = await tool
        .locator('[data-slot="tool-pane"]')
        .evaluateAll((elements) =>
          elements.map((element) => {
            const rect = element.getBoundingClientRect();
            return {
              y: rect.y,
              height: rect.height,
              overflowY: getComputedStyle(element).overflowY,
            };
          }),
        );
      expect(panes, `${name} panes at ${viewport.width}px`).toHaveLength(2);
      expect(
        panes[0].y + panes[0].height,
        `${name} stacked at ${viewport.width}px`,
      ).toBeLessThanOrEqual(panes[1].y + 2);
      expect(panes[0].overflowY).not.toBe("auto");
      expect(panes[1].overflowY).not.toBe("auto");
      await expectNoHorizontalScroll(page);
      const shortButtons = await tool.locator("button").evaluateAll((buttons) =>
        buttons
          .filter((button) => button.getClientRects().length > 0)
          .filter((button) => button.getBoundingClientRect().height < 44)
          .map((button) => button.textContent?.trim() ?? ""),
      );
      expect(
        shortButtons,
        `${name} >=44px buttons at ${viewport.width}px`,
      ).toEqual([]);
    }
  });
}

test("a non-admin manager has no Admin tools menu entry", async ({ page }) => {
  await seedTools(page, true);
  await page.goto("/comms");
  await page
    .getByRole("button", { name: "OpenComms menu", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Channel settings", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: /^Admin tools/ }),
  ).toHaveCount(0);
});

for (const width of [1440, 390])
  for (const theme of ["light", "dark"] as const)
    test(`common admin tasks stay reachable at ${width}px in ${theme}`, async ({
      page,
    }, testInfo) => {
      const data = await seedTools(page);
      await page.route(
        `**/api/users/${data.owner.user_id}/preferences`,
        (route) =>
          route.fulfill({
            json: {
              ...profilePreferences(data.owner.user_id),
              theme: "system",
            },
          }),
      );
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: theme });
      for (const name of [
        "Moderation",
        "Channel templates",
        "Export messages",
      ]) {
        await page.goto("/comms");
        const tool = await openTool(page, name);
        if (name === "Moderation")
          await expect(
            tool.getByRole("button", { name: /Advanced settings/ }),
          ).toHaveCount(0);
        else
          await expect(
            tool.getByRole("button", { name: /Advanced settings/ }),
          ).toHaveAttribute("aria-expanded", "false");
        await expectNoHorizontalScroll(page);
        if (width === 390) {
          const sizes = await tool.locator("button").evaluateAll((buttons) =>
            buttons
              .filter((button) => button.getClientRects().length > 0)
              .map((button) => ({
                width: button.getBoundingClientRect().width,
                height: button.getBoundingClientRect().height,
              })),
          );
          for (const size of sizes) {
            expect(size.width).toBeGreaterThanOrEqual(44);
            expect(size.height).toBeGreaterThanOrEqual(44);
          }
          if (name !== "Moderation")
            expect(
              await tool
                .getByText("#operations", { exact: true })
                .evaluate((label) => label.getBoundingClientRect().height),
            ).toBeGreaterThanOrEqual(44);
        }
        if (theme === "dark")
          await expect(page.locator("html")).toHaveClass(/\bdark\b/);
        else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
        await page.screenshot({
          path: testInfo.outputPath(`${name}-${width}-${theme}.png`),
          animations: "disabled",
        });
      }
    });

test("export and template target checkboxes align vertically with their labels on desktop", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedTools(page);
  await page.goto("/comms");

  const expectAligned = async (
    checkbox: ReturnType<Page["getByRole"]>,
    description: string,
  ) => {
    const label = checkbox.locator("xpath=following-sibling::label[1]");
    const checkboxBox = await checkbox.boundingBox();
    const labelTextCenter = await label.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = range.getBoundingClientRect();
      return rect.y + rect.height / 2;
    });
    expect(checkboxBox, `${description} checkbox`).not.toBeNull();
    const checkboxCenter = checkboxBox!.y + checkboxBox!.height / 2;
    expect(
      Math.abs(checkboxCenter - labelTextCenter),
      `${description} center drift`,
    ).toBeLessThanOrEqual(2);
  };

  const exportTool = await openTool(page, "Export messages");
  await expectAligned(
    exportTool.getByRole("checkbox", { name: "#operations" }),
    "export channel",
  );

  const templatesTool = await openTool(page, "Channel templates");
  await expectAligned(
    templatesTool.getByRole("checkbox", { name: "#operations" }),
    "template target channel",
  );
  await templatesTool
    .getByRole("button", { name: /Advanced settings/ })
    .click();
  await expectAligned(
    templatesTool
      .locator("fieldset", { hasText: "Fields to apply" })
      .getByRole("checkbox")
      .first(),
    "template field",
  );
});

async function spyScrollIntoView(page: Page) {
  await page.evaluate(() => {
    const target = window as unknown as { __scrollCalls?: unknown[] };
    target.__scrollCalls = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (
      options?: boolean | ScrollIntoViewOptions,
    ) {
      target.__scrollCalls!.push(options ?? true);
      return original.call(this, options);
    };
  });
}

async function lastScrollCall(page: Page) {
  return page.evaluate(() =>
    (window as unknown as { __scrollCalls?: unknown[] }).__scrollCalls?.at(-1),
  );
}

test("settings history rows show two lines below xl without squeezing the person name", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedTools(page, false, undefined, { scopedHistory: true });
  await page.goto("/comms");
  const tool = await openTool(page, "Settings history");
  for (const label of [
    "Changed category settings",
    "Changed channel settings",
  ]) {
    const row = tool.getByRole("button", {
      name: new RegExp(`^${label}`),
    });
    await expect(row).toBeVisible();
    const layout = await row.evaluate((button) => {
      const leaves = [...button.querySelectorAll("span")].filter(
        (span) => span.children.length === 0,
      );
      const title = leaves.find((span) =>
        span.textContent?.startsWith("Changed "),
      )!;
      const person = leaves.find((span) => span.textContent === "Tools owner")!;
      const time = leaves.find(
        (span) =>
          span !== title &&
          span !== person &&
          /\d{1,2}:\d{2}/.test(span.textContent ?? ""),
      )!;
      const box = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return {
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
          width: rect.width,
        };
      };
      return {
        title: box(title),
        person: {
          ...box(person),
          clientWidth: person.clientWidth,
          scrollWidth: person.scrollWidth,
        },
        time: box(time),
      };
    });
    expect(layout.person.top, `${label} second line`).toBeGreaterThanOrEqual(
      layout.title.bottom - 1,
    );
    expect(layout.person.width, `${label} name width`).toBeGreaterThan(30);
    expect(
      layout.person.scrollWidth,
      `${label} name not cut`,
    ).toBeLessThanOrEqual(layout.person.clientWidth + 1);
    expect(
      Math.abs(
        layout.person.top +
          layout.person.height / 2 -
          (layout.time.top + layout.time.height / 2),
      ),
      `${label} person and time share the second line`,
    ).toBeLessThan(4);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const wide = tool.getByRole("button", {
    name: /^Changed channel settings/,
  });
  const lineDrift = await wide.evaluate((button) => {
    const leaves = [...button.querySelectorAll("span")].filter(
      (span) => span.children.length === 0,
    );
    const title = leaves
      .find((span) => span.textContent?.startsWith("Changed "))!
      .getBoundingClientRect();
    const person = leaves
      .find((span) => span.textContent === "Tools owner")!
      .getBoundingClientRect();
    return Math.abs(
      title.top + title.height / 2 - (person.top + person.height / 2),
    );
  });
  expect(lineDrift, "xl keeps one line").toBeLessThan(4);
});

test("choosing a settings history row below xl scrolls to and focuses the details heading", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await seedTools(page, false, undefined, { extraHistory: true });
  await page.goto("/comms");
  const tool = await openTool(page, "Settings history");
  const rows = tool.locator("button[aria-pressed]");
  const heading = tool.getByRole("heading", {
    level: 3,
    name: "Changed workspace settings",
    exact: true,
  });
  await expect(heading).not.toBeFocused();
  await spyScrollIntoView(page);
  await rows.nth(1).click();
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  expect(await lastScrollCall(page)).toMatchObject({
    block: "start",
    behavior: "smooth",
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await rows.nth(0).click();
  await expect(heading).toBeFocused();
  expect(await lastScrollCall(page)).toMatchObject({
    block: "start",
    behavior: "auto",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await rows.nth(1).click();
  await expect(heading).not.toBeFocused();
});

test("choosing a scheduled message row below xl scrolls to and focuses its details heading", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await seedTools(page);
  await page.goto("/comms");
  const tool = await openTool(page, "Scheduled messages");
  const rows = tool.locator("button[aria-pressed]");
  const heading = tool.getByRole("heading", {
    level: 3,
    name: "#operations",
    exact: true,
  });
  await expect(heading).not.toBeFocused();
  await spyScrollIntoView(page);
  await rows.nth(1).click();
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  expect(await lastScrollCall(page)).toMatchObject({
    block: "start",
    behavior: "smooth",
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await rows.nth(0).click();
  await expect(heading).toBeFocused();
  expect(await lastScrollCall(page)).toMatchObject({
    block: "start",
    behavior: "auto",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await rows.nth(1).click();
  await expect(heading).not.toBeFocused();
});

test("settings history disables rows while a restoration preview request runs", async ({
  page,
}) => {
  await seedTools(page, false, undefined, { extraHistory: true });
  await page.goto("/comms");
  const tool = await openTool(page, "Settings history");
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  const preview = heldResponse();
  await page.route("**/restoration-preview", async (route) => {
    preview.enter();
    await preview.released;
    await route.fallback();
  });
  try {
    await tool
      .getByRole("button", { name: "Preview restoration", exact: true })
      .click();
    await preview.entered;
    const rows = tool.locator("button[aria-pressed]");
    await expect(rows.nth(0)).toBeDisabled();
    await expect(rows.nth(1)).toBeDisabled();
    await expect(rows.nth(0)).toHaveAttribute("aria-pressed", "true");
  } finally {
    preview.release();
  }
  await expect(
    tool.getByLabel("Restoration preview", { exact: true }),
  ).toBeVisible();
  await expect(tool.locator("button[aria-pressed]").nth(1)).toBeEnabled();
});

test("settings history drops a late restoration preview after another row is shown", async ({
  page,
}) => {
  const { runtime, server } = await seedTools(page, false, undefined, {
    extraHistory: true,
  });
  const history = await runtime.client.listConfigurationHistory(
    { kind: "workspace" },
    { limit: 100, offset: 0 },
  );
  const rowA = [...history.items].sort(
    (a, b) =>
      Date.parse(a.created_at) - Date.parse(b.created_at) ||
      a.id.localeCompare(b.id),
  )[0];
  await page.goto("/comms");
  await expect(
    page.getByRole("status", {
      name: "Conversation connection",
      exact: true,
    }),
  ).toContainText("Live");
  const tool = await openTool(page, "Settings history");
  const rows = tool.locator("button[aria-pressed]");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute("aria-pressed", "true");
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  const preview = heldResponse();
  await page.route("**/restoration-preview", async (route) => {
    preview.enter();
    await preview.released;
    await route.fallback();
  });
  const filtered = async (route: Route) => {
    const result = await runtime.client.listConfigurationHistory(
      { kind: "workspace" },
      { limit: 100, offset: 0 },
    );
    const items = result.items.filter((row) => row.id !== rowA.id);
    await route.fulfill({
      json: {
        items,
        pagination: {
          ...result.pagination,
          count: items.length,
          total: items.length,
          has_more: false,
          total_is_capped: false,
        },
      },
      headers: { ETag: '"fixture-1"', "Cache-Control": "private, no-store" },
    });
  };
  await page.route(/\/api\/comms\/settings\/workspace\/history\?/, filtered);
  try {
    await tool
      .getByRole("button", { name: "Preview restoration", exact: true })
      .click();
    await preview.entered;
    await expect(rows.nth(1)).toBeDisabled();
    const refreshed = page.waitForResponse((response) =>
      response.url().includes("/api/comms/settings/workspace/history?"),
    );
    server.publishAuthorizationChange("structure");
    await refreshed;
    await expect(tool.locator("button[aria-pressed]")).toHaveCount(1);
    await expect(tool.locator("button[aria-pressed]").first()).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  } finally {
    preview.release();
  }
  const answered = page.waitForResponse((response) =>
    response.url().includes("/restoration-preview"),
  );
  await answered;
  await expect(tool.locator("button[aria-pressed]").first()).toBeEnabled();
  await expect(
    tool.getByLabel("Restoration preview", { exact: true }),
  ).toHaveCount(0);
  await expect(tool.getByRole("alert")).toHaveCount(0);
});

test("settings history shows a restoration preview only for its own row", async ({
  page,
}) => {
  await seedTools(page, false, undefined, { extraHistory: true });
  await page.goto("/comms");
  const tool = await openTool(page, "Settings history");
  const rows = tool.locator("button[aria-pressed]");
  await rows.nth(1).click();
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  await tool
    .getByRole("button", { name: "Preview restoration", exact: true })
    .click();
  await expect(
    tool.getByLabel("Restoration preview", { exact: true }),
  ).toBeVisible();
  await rows.nth(0).click();
  await expect(
    tool.getByLabel("Restoration preview", { exact: true }),
  ).toHaveCount(0);
  await expect(
    tool.getByRole("button", { name: "Confirm restoration", exact: true }),
  ).toHaveCount(0);
  await rows.nth(1).click();
  await expect(
    tool.getByLabel("Restoration preview", { exact: true }),
  ).toHaveCount(0);
});

test("scheduled rows name their channel, time, status, and failure reason and the details show them", async ({
  page,
}) => {
  await seedTools(page, false, undefined, { failedSchedule: true });
  await page.goto("/comms");
  const tool = await openTool(page, "Scheduled messages");
  const failed = tool.getByRole("button", {
    name: /Cancel this schedule/,
  });
  await expect(failed).toHaveAccessibleName(
    /^Edit scheduled message: Cancel this schedule, #operations, .*2099.*, failed · access lost$/,
  );
  await failed.click();
  const details = tool.getByRole("region", {
    name: "Scheduled message details",
    exact: true,
  });
  await expect(
    details.getByText("Status: failed · Reason: access lost", {
      exact: true,
    }),
  ).toBeVisible();
});

test("a moderation report shows the whole multiline message and wraps its buttons below", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedTools(page, false, undefined, { longReport: true });
  await page.goto("/comms");
  const tool = await openTool(page, "Moderation");
  const report = tool
    .locator("article")
    .filter({ hasText: "Review dispatch wording" });
  const text = report.getByText(/First reported line/);
  await expect(text).toHaveText(longReportText);
  const layout = await text.evaluate((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const button = element.closest("article")!.querySelector("button")!;
    return {
      whiteSpace: style.whiteSpace,
      overflowing: element.scrollWidth > element.clientWidth + 1,
      textBottom: rect.bottom,
      buttonTop: button.getBoundingClientRect().top,
    };
  });
  expect(layout.whiteSpace).toBe("pre-wrap");
  expect(layout.overflowing).toBe(false);
  expect(layout.buttonTop).toBeGreaterThanOrEqual(layout.textBottom - 1);
  await expectNoHorizontalScroll(page);
});

test("a failed scheduled row uses two lines below xl and stays inside the screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedTools(page, false, undefined, { failedSchedule: true });
  await page.goto("/comms");
  const tool = await openTool(page, "Scheduled messages");
  const failed = tool.getByRole("button", { name: /Cancel this schedule/ });
  const layout = await failed.evaluate((button) => {
    const leaves = [...button.querySelectorAll("span")].filter(
      (span) => span.children.length === 0,
    );
    const time = leaves.find((span) => /2099/.test(span.textContent ?? ""))!;
    const status = leaves.find((span) =>
      /failed · access lost/.test(span.textContent ?? ""),
    )!;
    const body = leaves.find((span) =>
      /Cancel this schedule/.test(span.textContent ?? ""),
    )!;
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
        width: rect.width,
        right: rect.right,
      };
    };
    return {
      time: box(time),
      status: box(status),
      body: box(body),
      row: box(button),
    };
  });
  expect(
    Math.abs(
      layout.time.top +
        layout.time.height / 2 -
        (layout.status.top + layout.status.height / 2),
    ),
  ).toBeLessThan(5);
  expect(layout.body.top).toBeGreaterThanOrEqual(layout.time.bottom - 1);
  expect(layout.body.width).toBeGreaterThan(80);
  expect(layout.row.right).toBeLessThanOrEqual(390);
  await expectNoHorizontalScroll(page);
});

test("a scheduled message without edits follows the reloaded text while a draft keeps its edits", async ({
  page,
}) => {
  const { runtime, server } = await seedTools(page);
  await page.goto("/comms");
  await expect(
    page.getByRole("status", {
      name: "Conversation connection",
      exact: true,
    }),
  ).toContainText("Live");
  const tool = await openTool(page, "Scheduled messages");
  const message = tool.getByLabel("Scheduled message", { exact: true });
  const save = tool.getByRole("button", {
    name: "Save changes",
    exact: true,
  });
  await expect(message).toHaveValue("Deliver scheduled update");
  await expect(save).toBeDisabled();
  const scheduleId = Object.values(
    runtime.exportSnapshot().state.schedules,
  ).find((row) => row.request.body === "Deliver scheduled update")!.id;
  async function changeElsewhere(body: string) {
    const current = await runtime.client.getSchedule(scheduleId);
    const refreshed = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url().includes("/api/comms/scheduled-messages"),
    );
    await runtime.client.updateSchedule(
      scheduleId,
      { ...current.data.request, body },
      { if_match: current.etag },
    );
    server.publishAuthorizationChange("structure");
    await refreshed;
  }
  await changeElsewhere("Changed by another admin");
  await expect(message).toHaveValue("Changed by another admin");
  await expect(save).toBeDisabled();
  await message.fill("My unsaved draft");
  await expect(save).toBeEnabled();
  await changeElsewhere("Changed again elsewhere");
  await expect(
    tool.getByRole("button", { name: /Changed again elsewhere/ }),
  ).toBeVisible();
  await expect(message).toHaveValue("My unsaved draft");
  await expect(save).toBeEnabled();
});

test("a new schedule stays selected while the list still has only the older ones", async ({
  page,
}) => {
  await seedTools(page);
  await page.goto("/comms");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Copy me for later");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const sent = page
    .getByRole("article")
    .filter({ hasText: "Copy me for later" });
  await sent.hover();
  await sent.getByRole("button", { name: /^Message actions: / }).click();
  await page
    .getByRole("menuitem", { name: "Schedule a copy", exact: true })
    .click();
  const tool = page.getByRole("region", {
    name: "Scheduled messages",
    exact: true,
  });
  const message = tool.getByLabel("Scheduled message", { exact: true });
  await expect(message).toHaveValue("Copy me for later");
  await expect(
    tool.getByRole("button", { name: /Deliver scheduled update/ }),
  ).toBeVisible();
  await page.reload();
  await expect(message).toHaveValue("Copy me for later");
  await tool
    .getByLabel("Scheduled time", { exact: true })
    .fill("2099-12-02T09:00");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/comms/scheduled-messages?*", async (route) => {
    if (route.request().method() === "GET") await held;
    await route.fallback();
  });
  await tool.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(
    tool.getByText("Scheduled message saved.", { exact: true }),
  ).toBeVisible();
  release();
  const created = tool.getByRole("button", { name: /Copy me for later/ });
  await expect(created).toHaveAttribute("aria-pressed", "true");
  await expect(message).toHaveValue("Copy me for later");
  await expect(page).toHaveURL(/[?&]message=/);
  // From the menu, the tool starts from the list again, not from a copy.
  await openTool(page, "Moderation");
  await expect(page).not.toHaveURL(/[?&]message=/);
  await openTool(page, "Scheduled messages");
  await expect(message).toHaveValue("Deliver scheduled update");
});

test("settings history moves focus to the preview heading, back to preview, and to the details heading", async ({
  page,
}) => {
  await seedTools(page);
  await page.goto("/comms");
  const tool = await openTool(page, "Settings history");
  const preview = tool.getByRole("button", {
    name: "Preview restoration",
    exact: true,
  });
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  await preview.click();
  await expect(
    tool.getByRole("heading", {
      level: 2,
      name: "Restore workspace settings",
      exact: true,
    }),
  ).toBeFocused();
  await tool
    .getByRole("button", { name: "Cancel restoration", exact: true })
    .click();
  await expect(preview).toBeFocused();
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  await preview.click();
  await expect(
    tool.getByRole("heading", {
      level: 2,
      name: "Restore workspace settings",
      exact: true,
    }),
  ).toBeVisible();
  await tool
    .getByLabel("Current password", { exact: true })
    .fill(freshPassword);
  await tool
    .getByRole("button", { name: "Confirm restoration", exact: true })
    .click();
  await expect(
    tool.getByText("Configuration restored.", { exact: true }),
  ).toBeVisible();
  await expect(
    tool.getByRole("heading", {
      level: 3,
      name: "Changed workspace settings",
      exact: true,
    }),
  ).toBeFocused();
});

test("each admin tool pane is a named section and the history and retention lists have a heading", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedTools(page);
  for (const name of mainAdminTools) {
    await page.goto("/comms");
    const tool = await openTool(page, name);
    await expect(tool.getByText("Loading tool", { exact: true })).toHaveCount(
      0,
    );
    const panes = await tool
      .locator('[data-slot="tool-pane"]')
      .evaluateAll((elements) =>
        elements.map((element) => ({
          tag: element.tagName,
          label: element.getAttribute("aria-label") ?? "",
          labelledBy: element.getAttribute("aria-labelledby") ?? "",
        })),
      );
    expect(panes, name).toHaveLength(2);
    for (const pane of panes) {
      expect(pane.tag, `${name} pane is a section`).toBe("SECTION");
      expect(
        pane.label.trim() || pane.labelledBy.trim(),
        `${name} pane has a name`,
      ).not.toBe("");
    }
    await expect(tool.getByRole("region")).toHaveCount(2);
  }
  await page.goto("/comms");
  const history = await openTool(page, "Settings history");
  await expect(
    history.getByRole("heading", { level: 3, name: "Saved changes" }),
  ).toBeVisible();
  await page.goto("/comms");
  const retention = await openTool(page, "Message retention");
  await expect(
    retention.getByRole("heading", {
      level: 3,
      name: "This organization's retention",
    }),
  ).toBeVisible();
});

test("an export load error hides the empty file message", async ({ page }) => {
  const { server } = await seedTools(page);
  server.failNext(/^\/exports$/, 500, undefined, "GET");
  await page.goto("/comms");
  const tool = await openTool(page, "Export messages");
  await expect(tool.getByRole("alert")).toContainText(
    "Exports could not be loaded.",
  );
  await expect(
    tool.getByText("The file shows here when it is ready.", { exact: true }),
  ).toHaveCount(0);
});

test("an export refusal hides the empty file message", async ({ page }) => {
  const { server } = await seedTools(page);
  server.failNext(/^\/exports$/, 403, { detail: "Forbidden" }, "GET");
  await page.goto("/comms");
  const tool = await openTool(page, "Export messages");
  await expect(tool.getByRole("alert")).toBeVisible();
  await expect(
    tool.getByText("The file shows here when it is ready.", { exact: true }),
  ).toHaveCount(0);
});
