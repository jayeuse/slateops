import { personColorIndex } from "../../src/lib/person-color";
import {
  expect,
  test,
  signedInAs,
  defaultOrganization,
  expectNoHorizontalScroll,
  heldResponse,
  type Page,
} from "./helpers/test";
import { avatarPng, profilePreferences } from "./helpers/profile-api";
import { createMemorySeed } from "../support/comms-memory/memory/seed";
import { createMemoryCommsRuntime } from "../support/comms-memory/memory-client";
import { validateMemoryState } from "../support/comms-memory/memory/snapshot";
import { serializeSampleSessionSnapshot } from "../../src/components/systems/shared/runtime/sample-state";
import { workspaceSessionSnapshotStorageKey } from "../../src/components/systems/shared/runtime/workspace-identity";
import { installCommsLiveApi } from "./helpers/comms-live-api";
import { memberListRequestSchema } from "../../src/components/systems/comms/contract/schemas";

const changedAvatarPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGM4IScHQQxwFgBBAAYZPEVBlgAAAABJRU5ErkJggg==",
  "base64",
);

async function seedDetails(
  page: Page,
  options: {
    long?: boolean;
    deniedRecord?: boolean;
    replyRecord?: boolean;
    crosspostUnread?: boolean;
  } = {},
) {
  const owner = {
    user_id: "00000000-0000-4000-8000-000000000101",
    org_id: defaultOrganization.org_id,
  };
  const role = options.deniedRecord ? "member" : "admin";
  await signedInAs(page, { id: owner.user_id, role });
  const state = createMemorySeed(owner, {
    role,
    display_name: "Details owner",
  });
  const thread = Object.values(state.threads)[0],
    root = state.messages[thread.root_message_id];
  const reply = Object.values(state.messages).find(
    (message) => message.parent_id === root.id,
  )!;
  const record = Object.values(state.records)[0];
  const field = "79000000-0000-4000-8000-000000000001";
  state.fields[field] = {
    id: field,
    org_id: owner.org_id,
    module_id: record.module_id,
  };
  record.fields.push({
    field_id: field,
    label: "Priority",
    display_value: "High",
  });
  const blank = "79000000-0000-4000-8000-000000000002";
  state.fields[blank] = { ...state.fields[field], id: blank };
  record.fields.push({
    field_id: blank,
    label: "Reference",
    display_value: " ",
  });
  state.configuration.workspace = {
    settings: { record_card_fields: [field, blank] },
    capabilities: {
      scope: { kind: "workspace" },
      everyone: {},
      group_grants: [],
    },
  };
  if (options.replyRecord) {
    reply.record_links = root.record_links;
    root.record_links = [];
  }
  if (options.deniedRecord)
    state.people[owner.user_id].readable_module_ids = [];
  if (options.crosspostUnread) {
    reply.also_send_to_channel = true;
    state.users[owner.user_id].last_read_seq[root.conversation_id] = 1;
  }
  if (options.long) {
    for (let seq = 3; seq <= 140; seq++) {
      const id = `79000000-0000-4000-8000-${seq.toString(16).padStart(12, "0")}`;
      state.messages[id] = {
        ...root,
        id,
        seq,
        client_key: id,
        record_links: [],
        body: `Later message ${seq}. ${"Later conversation context. ".repeat(4)}`,
      };
    }
    state.high_water_seq[root.conversation_id] = 140;
  }
  validateMemoryState(state, owner.org_id);
  const key = workspaceSessionSnapshotStorageKey(owner.user_id, owner.org_id);
  const value = serializeSampleSessionSnapshot(
    owner.user_id,
    { "comms-memory-v1": { format: 1, owner, state } },
    owner.org_id,
  );
  await page.addInitScript(
    ({ key, value }) => {
      if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, value);
    },
    { key, value },
  );
  return {
    owner,
    initial: state,
    key,
    thread: thread.id,
    root: root.id,
    conversation: root.conversation_id,
    record: record.id,
    noah: root.author_id,
    sofia: reply.author_id,
  };
}

/** Serves the seeded details world through the live Comms routes. */
function serveDetails(
  page: Page,
  data: Awaited<ReturnType<typeof seedDetails>>,
) {
  return installCommsLiveApi(page, {
    userId: data.owner.user_id,
    organizationId: data.owner.org_id,
    runtime: createMemoryCommsRuntime({
      owner: data.owner,
      initial: data.initial,
    }),
  });
}

async function seedPhotoDetails(
  page: Page,
  options: {
    photos?: "noah" | "noah-and-owner" | "none";
    avatarsOff?: boolean;
  } = {},
) {
  const owner = {
    user_id: "00000000-0000-4000-8000-000000000101",
    org_id: defaultOrganization.org_id,
  };
  await signedInAs(page, { id: owner.user_id, role: "admin" });
  const state = createMemorySeed(owner, {
    role: "admin",
    display_name: "Details owner",
  });
  const person = (name: string) => {
    const found = Object.values(state.people).find(
      (row) => row.display_name === name,
    );
    if (!found) throw new Error(`Missing person ${name}`);
    return found;
  };
  const noah = person("Noah Tan");
  const sofia = person("Sofia Garcia");
  if ((options.photos ?? "noah") !== "none")
    noah.avatar_url = `/api/users/${noah.user_id}/avatar`;
  if (options.photos === "noah-and-owner")
    state.people[owner.user_id].avatar_url =
      `/api/users/${owner.user_id}/avatar`;
  if (options.avatarsOff) state.users[owner.user_id].personal.avatars = false;
  validateMemoryState(state, owner.org_id);
  const key = workspaceSessionSnapshotStorageKey(owner.user_id, owner.org_id);
  const value = serializeSampleSessionSnapshot(
    owner.user_id,
    { "comms-memory-v1": { format: 1, owner, state } },
    owner.org_id,
  );
  await page.addInitScript(
    ({ key, value }) => {
      if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, value);
    },
    { key, value },
  );
  const thread = Object.values(state.threads)[0];
  const root = state.messages[thread.root_message_id];
  const reply = Object.values(state.messages).find(
    (message) => message.parent_id === root.id,
  )!;
  const runtime = createMemoryCommsRuntime({ owner, initial: state });
  const server = await installCommsLiveApi(page, {
    userId: owner.user_id,
    organizationId: owner.org_id,
    runtime,
  });
  return {
    owner,
    state,
    runtime,
    server,
    noah,
    sofia,
    thread: thread.id,
    root: root.id,
    reply: reply.id,
    conversation: root.conversation_id,
  };
}

function serveAvatar(
  page: Page,
  userId: string,
  options: {
    status?: number;
    bytes?: () => Buffer;
    reads?: string[];
  } = {},
) {
  return page.route(
    (url) => url.pathname === `/api/users/${userId}/avatar`,
    (route) => {
      options.reads?.push(route.request().url());
      if (options.status && options.status !== 200)
        return route.fulfill({
          status: options.status,
          json: { detail: "Forbidden" },
        });
      return route.fulfill({
        status: 200,
        contentType: "image/png",
        headers: {
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
        body: options.bytes?.() ?? avatarPng,
      });
    },
  );
}

test("thread focus returns to its older virtualized parent after close", async ({
  page,
}) => {
  const data = await seedDetails(page, { long: true });
  const server = await installCommsLiveApi(page, {
    userId: data.owner.user_id,
    organizationId: data.owner.org_id,
    runtime: createMemoryCommsRuntime({
      owner: data.owner,
      initial: data.initial,
    }),
  });
  try {
    await page.goto("/comms");
    await expect(
      page.getByRole("article").filter({ hasText: "Later message 140." }),
    ).toBeVisible();
    await expect(page.locator(`[id="${data.root}"]`)).toHaveCount(0);
    await page
      .getByRole("button", { name: "Thread: Morning handover", exact: true })
      .click();
    const thread = page.getByRole("region", {
      name: "Thread conversation",
      exact: true,
    });
    await expect(
      thread.getByRole("heading", { name: "Morning handover", exact: true }),
    ).toBeFocused();
    await thread
      .getByRole("button", { name: "Back to messages", exact: true })
      .click();
    await expect(thread).toHaveCount(0);
    await expect(page.locator(`[id="${data.root}"]`)).toBeFocused();
    await expect(page.locator(`[id="${data.root}"]`)).toBeInViewport();
  } finally {
    server.close();
  }
});

test("thread follow copy resolve reopen and also-send use the existing client", async ({
  page,
}) => {
  const data = await seedDetails(page);
  const server = await serveDetails(page, data);
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          document.documentElement.dataset.copiedThread = text;
        },
      },
    }),
  );
  await page.goto(
    `/comms?conversation=${data.conversation}&thread=${data.thread}`,
  );
  const thread = page.getByRole("region", {
    name: "Thread conversation",
    exact: true,
  });
  await thread
    .getByRole("button", { name: "Thread actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Follow thread", exact: true })
    .click();
  const threadActions = thread.getByRole("button", {
    name: "Thread actions",
    exact: true,
  });
  await expect(threadActions).toBeFocused();
  await threadActions.click();
  await expect(
    page.getByRole("menuitem", { name: "Unfollow thread", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("menuitem", { name: "Copy thread link", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.dataset.copiedThread),
    )
    .toContain(`thread=${data.thread}`);
  await thread
    .getByRole("button", { name: "Thread actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Resolve thread", exact: true })
    .click();
  await expect(
    thread.locator("header").getByText("Resolved", { exact: true }),
  ).toBeVisible();
  const reply = thread.getByRole("textbox", {
    name: "Thread reply",
    exact: true,
  });
  await expect(reply).toBeEnabled();
  await thread
    .getByRole("button", { name: "Thread actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Reopen thread", exact: true })
    .click();
  await reply.fill("Also visible in the channel");
  await thread
    .getByRole("checkbox", { name: "Also send to channel", exact: true })
    .check();
  await thread.getByRole("button", { name: "Send reply", exact: true }).click();
  await expect(reply).toHaveValue("");
  // The draft clears only after the server accepted the reply.
  const posted = Object.values(server.snapshot().messages)
    .filter((message) => message.body === "Also visible in the channel")
    .map(({ parent_id, also_send_to_channel }) => ({
      parent_id,
      also_send_to_channel,
    }));
  expect(posted).toEqual([
    { parent_id: data.root, also_send_to_channel: true },
  ]);
  const inThread = thread
    .getByRole("article")
    .filter({ hasText: "Also visible in the channel" });
  const inChannel = page
    .getByLabel("Messages", { exact: true })
    .getByRole("article")
    .filter({ hasText: "Also visible in the channel" });
  await expect(inThread).toHaveCount(1);
  await expect(inChannel).toHaveCount(1);
  await expect(inChannel).not.toHaveAttribute(
    "id",
    (await inThread.getAttribute("id"))!,
  );
  await inThread.hover();
  await inThread.getByRole("button", { name: /^Message actions:/ }).click();
  await expect(
    page.getByRole("menuitem", { name: "Create thread", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.reload();
  await thread
    .getByRole("button", { name: "Thread actions", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Unfollow thread", exact: true }),
  ).toBeVisible();
});

test("jump to first unread follows a crossposted reply into its one-level thread", async ({
  page,
}) => {
  const data = await seedDetails(page, { long: true, crosspostUnread: true });
  await installCommsLiveApi(page, {
    userId: data.owner.user_id,
    organizationId: data.owner.org_id,
    runtime: createMemoryCommsRuntime({
      owner: data.owner,
      initial: data.initial,
    }),
  });
  await page.goto("/comms");
  await page
    .getByRole("button", { name: "Jump to first unread", exact: true })
    .click();
  const thread = page.getByRole("region", {
    name: "Thread conversation",
    exact: true,
  });
  const reply = thread.getByRole("article").filter({
    hasText: "Thanks. I will confirm the next update with Riverside.",
  });
  await expect(reply).toBeFocused();
  await expect(reply).toBeInViewport();
});

test("thread settings keep the draft while locked and show archived state independently", async ({
  page,
}) => {
  const data = await seedDetails(page);
  await installCommsLiveApi(page, {
    userId: data.owner.user_id,
    organizationId: data.owner.org_id,
    runtime: createMemoryCommsRuntime({
      owner: data.owner,
      initial: data.initial,
    }),
  });
  await page.goto(
    `/comms?conversation=${data.conversation}&thread=${data.thread}`,
  );
  const thread = page.getByRole("region", {
    name: "Thread conversation",
    exact: true,
  });
  const reply = thread.getByRole("textbox", {
    name: "Thread reply",
    exact: true,
  });
  await reply.fill("Retained while locked");
  await thread
    .getByRole("button", { name: "Thread actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Thread settings", exact: true })
    .click();
  const settings = page.getByRole("dialog", {
    name: "Thread settings",
    exact: true,
  });
  await settings
    .getByLabel("Thread name", { exact: true })
    .fill("Updated handover");
  await settings.getByRole("checkbox", { name: "Locked", exact: true }).check();
  await settings
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(reply).toBeDisabled();
  await expect(reply).toHaveValue("Retained while locked");
  await expect(
    thread.locator("header").getByText("Locked", { exact: true }),
  ).toBeVisible();
  await thread
    .getByRole("button", { name: "Thread actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Thread settings", exact: true })
    .click();
  await settings
    .getByRole("checkbox", { name: "Locked", exact: true })
    .uncheck();
  await settings
    .getByRole("checkbox", { name: "Archived", exact: true })
    .check();
  await settings
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(
    thread.locator("header").getByText("Archived", { exact: true }),
  ).toBeVisible();
  await expect(reply).toBeDisabled();
  await thread
    .getByRole("button", { name: "Thread actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Thread settings", exact: true })
    .click();
  await settings
    .getByRole("checkbox", { name: "Archived", exact: true })
    .uncheck();
  await settings
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(reply).toBeEnabled();
  await expect(
    thread.getByRole("heading", { name: "Updated handover", exact: true }),
  ).toBeVisible();
});

test("member presence has three named groups and verified person cards stay scoped", async ({
  page,
}) => {
  const server = await installCommsLiveApi(page);
  const noah = server.members.find(
    (member) => member.display_name === "Noah Tan",
  )!;
  const sofia = server.members.find(
    (member) => member.display_name === "Sofia Garcia",
  )!;
  server.setPresence(noah.user_id, "online");
  server.setPresence(sofia.user_id, "away");
  const reads: string[] = [];
  await page.route("**/api/users/*/card", (route) => {
    reads.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
  });
  try {
    await page.goto("/comms?panel=members");
    const members = page.getByRole("region", {
      name: "Members with access",
      exact: true,
    });
    await expect(
      members.getByRole("region", { name: "Online members", exact: true }),
    ).toContainText("Noah Tan");
    const noahOpener = members.getByRole("button", {
      name: "Person card: Noah Tan",
      exact: true,
    });
    await expect(noahOpener.locator('[data-slot="avatar"]')).toHaveAttribute(
      "data-person-color",
      String(personColorIndex(noah.user_id)),
    );
    await expect(
      noahOpener.locator('[data-slot="avatar-fallback"]'),
    ).toHaveText("NT");
    await expect(
      members.getByRole("region", { name: "Away members", exact: true }),
    ).toContainText("Sofia Garcia");
    await expect(
      members.getByRole("region", { name: "Offline members", exact: true }),
    ).toContainText("Mara Santos");
    await members
      .getByRole("button", { name: "Person card: Noah Tan", exact: true })
      .click();
    await expect(
      page
        .getByRole("dialog", { name: "Person card", exact: true })
        .getByRole("alert"),
    ).toContainText("Person unavailable");
    expect(reads).toEqual([`/api/users/${noah.user_id}/card`]);
  } finally {
    await page.close();
    server.close();
  }
});

test("record detail and recent linked records include thread-only references and authorized fields", async ({
  page,
}) => {
  await serveDetails(page, await seedDetails(page, { replyRecord: true }));
  await page.goto("/comms");
  const followed = page
    .getByRole("list", { name: "Records you follow", exact: true })
    .getByRole("button", { name: /Riverside service visit/ });
  // One reply is "1 reply", not "1 replies".
  await expect(
    page.getByRole("button", { name: "1 reply", exact: true }),
  ).toBeVisible();
  // A record without a status names only its module: no dangling separator.
  await expect(followed).toHaveText("Riverside service visitService requests");
  await followed.click();
  const record = page.getByRole("complementary", {
    name: "Record",
    exact: true,
  });
  await expect(record.getByText("Priority", { exact: true })).toBeVisible();
  await expect(record.getByText("High", { exact: true })).toBeVisible();
  await record.getByRole("button", { name: /Thanks. I will confirm/ }).click();
  await expect(
    page.getByRole("region", { name: "Thread conversation", exact: true }),
  ).toBeVisible();
});

test("thread management and record detail do not broaden read-only source permissions", async ({
  page,
}) => {
  const data = await seedDetails(page, { deniedRecord: true });
  await serveDetails(page, data);
  await page.goto(
    `/comms?conversation=${data.conversation}&thread=${data.thread}`,
  );
  const thread = page.getByRole("region", {
    name: "Thread conversation",
    exact: true,
  });
  await thread
    .getByRole("button", { name: "Thread actions", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Thread settings", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("menuitem", { name: "Resolve thread", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.goto(
    `/comms?conversation=${data.conversation}&panel=record:${data.record}`,
  );
  // The Same Answer Rule: an unreadable record reads like an unavailable conversation.
  await expect(
    page.getByText("This record is not available.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("It may have been removed, or you may not have access.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: "not available" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Close record", exact: true }).click();
  await expect(
    page.getByText("This record is not available.", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Riverside service visit", { exact: true }),
  ).toHaveCount(0);
});

test("thread replies that fail to load show a destructive alert with Retry replies", async ({
  page,
}) => {
  const data = await seedDetails(page);
  const api = await serveDetails(page, data);
  for (let attempt = 0; attempt < 4; attempt += 1)
    api.failNext(/\/threads\/[^/]+\/replies$/, 500, undefined, "GET");
  await page.goto(
    `/comms?conversation=${data.conversation}&thread=${data.thread}`,
  );
  const failure = page
    .getByRole("region", { name: "Thread conversation", exact: true })
    .getByRole("alert")
    .filter({
      has: page.getByRole("button", { name: "Try again", exact: true }),
    });
  await expect(failure).toHaveAttribute("data-variant", "destructive");
});

test("phone record cards keep their title readable with inline context and a separate OpenView action", async ({
  page,
}) => {
  const data = await seedDetails(page);
  await serveDetails(page, data);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/comms?conversation=${data.conversation}`);
  const card = page.getByRole("button", {
    name: /Open record:.*Riverside service visit/,
  });
  await expect(card).toHaveAccessibleName(
    /Open record: .*Riverside service visit/,
  );
  const title = card.getByText("Riverside service visit", { exact: true });
  await expect(title).toBeVisible();
  await expect(title).toHaveCSS("white-space", "nowrap");
  await expect(title).toHaveCSS("text-overflow", "ellipsis");
  expect(
    await title.evaluate((node) => node.scrollWidth > node.clientWidth),
  ).toBe(true);
  const titleBox = (await title.boundingBox())!;
  const cardBox = (await card.boundingBox())!;
  expect(Math.round(cardBox.height)).toBe(44);
  expect(titleBox.height).toBeLessThanOrEqual(20);
  expect(titleBox.y).toBeGreaterThanOrEqual(cardBox.y);
  expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(
    cardBox.y + cardBox.height,
  );
  const icon = await card.locator("svg").boundingBox();
  const context = await card
    .getByText("Service requests", { exact: true })
    .boundingBox();
  expect(Math.abs(icon!.y - context!.y)).toBeLessThan(12);
  await expect(
    page.getByRole("link", {
      name: "Open in OpenView: Riverside service visit",
      exact: true,
    }),
  ).toHaveAttribute("href", `/openview?record=${data.record}`);
  await card.click();
  await expect(
    page.getByRole("dialog", { name: "Record", exact: true }),
  ).toBeVisible();
});

test("detail panes retain usable light and dark desktop and phone layouts", async ({
  page,
}, testInfo) => {
  const data = await seedDetails(page);
  await serveDetails(page, data);
  await page.route(`**/api/users/${data.owner.user_id}/preferences`, (route) =>
    route.fulfill({
      json: { ...profilePreferences(data.owner.user_id), theme: "system" },
    }),
  );
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const width of [1440, 390])
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: theme });
      for (const panel of ["thread", "members", "record"] as const) {
        await page.goto(
          `/comms?conversation=${data.conversation}&${panel === "thread" ? `thread=${data.thread}` : `panel=${panel === "record" ? `record:${data.record}` : "members"}`}`,
        );
        const region =
          panel === "thread"
            ? page.getByRole("region", {
                name: "Thread conversation",
                exact: true,
              })
            : panel === "members"
              ? page.getByRole("region", {
                  name: "Members with access",
                  exact: true,
                })
              : page.getByRole(width === 390 ? "dialog" : "complementary", {
                  name: "Record",
                  exact: true,
                });
        await expect(region).toBeVisible();
        if (panel === "thread")
          await expect(
            region.getByRole("textbox", { name: "Thread reply", exact: true }),
          ).toBeEnabled();
        if (theme === "dark")
          await expect(page.locator("html")).toHaveClass(/\bdark\b/);
        else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
        await expectNoHorizontalScroll(page);
        const geometry = await region.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            overflow: element.scrollWidth > element.clientWidth + 1,
          };
        });
        expect(geometry.left).toBeGreaterThanOrEqual(0);
        expect(geometry.right).toBeLessThanOrEqual(width);
        expect(geometry.overflow).toBe(false);
        await page.mouse.move(0, 0);
        await page.screenshot({
          path: testInfo.outputPath(`${panel}-${width}-${theme}.png`),
          animations: "disabled",
        });
        if (panel === "thread") {
          await region
            .getByRole("button", { name: "Back to messages", exact: true })
            .click();
          await expect(page.locator(`[id="${data.root}"]`)).toBeFocused();
        }
      }
    }
  expect(errors).toEqual([]);
});

test("a message with only a linked record keeps a name in lists, and its thread box opens at one line", async ({
  page,
}) => {
  const data = await seedDetails(page);
  data.initial.messages[data.root].body = "";
  data.initial.messages[data.root].pinned_by = data.owner.user_id;
  data.initial.messages[data.root].pinned_at = "2026-09-11T09:05:00.000Z";
  await serveDetails(page, data);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/comms?conversation=${data.conversation}`);
  await page
    .getByRole("button", { name: "Pinned messages", exact: true })
    .click();
  await expect(
    page
      .getByRole("dialog", { name: "Pinned messages", exact: true })
      .getByRole("button", { name: /Linked record/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "1 reply", exact: true }).click();
  const thread = page.getByRole("region", {
    name: "Thread conversation",
    exact: true,
  });
  await expect(
    thread.getByText("Linked record", { exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () => {
      const box = await thread
        .getByRole("textbox", { name: "Thread reply", exact: true })
        .boundingBox();
      return box && Math.round(box.height);
    })
    .toBe(32);
});

test("members panel starts closed, hides empty groups, and renders 32px one-line rows at 1440px", async ({
  page,
}) => {
  const server = await installCommsLiveApi(page);
  const noah = server.members.find(
    (member) => member.display_name === "Noah Tan",
  )!;
  server.setPresence(noah.user_id, "online");
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/comms");
    await expect(
      page.getByRole("textbox", { name: "Message", exact: true }),
    ).toBeEnabled();
    await expect(
      page.getByRole("region", { name: "Members with access", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Members", exact: true }).click();
    const members = page.getByRole("region", {
      name: "Members with access",
      exact: true,
    });
    const online = members.getByRole("region", {
      name: "Online members",
      exact: true,
    });
    await expect(online).toContainText("Noah Tan");
    await expect(
      members.getByRole("region", { name: "Away members", exact: true }),
    ).toHaveCount(0);
    await expect(
      members.getByRole("region", { name: "Offline members", exact: true }),
    ).toBeVisible();
    await expect(members).not.toContainText("Operations");
    const rowButton = online.getByRole("button", {
      name: "Person card: Noah Tan",
      exact: true,
    });
    const rowBox = (await rowButton.locator("..").boundingBox())!;
    expect(Math.round(rowBox.height)).toBe(32);
    await expect(
      rowButton.locator("..").getByText(/^(Manager|Post|Read)$/),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.setViewportSize({ width: 1024, height: 768 });
    await expectNoHorizontalScroll(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalScroll(page);
  } finally {
    await page.close();
    server.close();
  }
});

test("thread header is 48px with Resolved state, Thread actions menu, and slim Also send checkbox", async ({
  page,
}) => {
  const data = await seedDetails(page);
  data.initial.threads[data.thread].resolved = true;
  await serveDetails(page, data);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(
    `/comms?conversation=${data.conversation}&thread=${data.thread}`,
  );
  const thread = page.getByRole("region", {
    name: "Thread conversation",
    exact: true,
  });
  const header = thread.locator("header");
  await expect(header.getByText("Resolved", { exact: true })).toBeVisible();
  expect(Math.round((await header.boundingBox())!.height)).toBe(48);
  const reply = thread.getByRole("textbox", {
    name: "Thread reply",
    exact: true,
  });
  const alsoSend = thread.getByRole("checkbox", {
    name: "Also send to channel",
    exact: true,
  });
  const replyBox = (await reply.boundingBox())!;
  const alsoSendBox = (await alsoSend.boundingBox())!;
  expect(alsoSendBox.y).toBeGreaterThanOrEqual(replyBox.y + replyBox.height);
  expect(Math.round(alsoSendBox.height)).toBe(14);
  await thread
    .getByRole("button", { name: "Thread actions", exact: true })
    .click();
  for (const name of [
    "Follow thread",
    "Reopen thread",
    "Copy thread link",
    "Thread settings",
  ])
    await expect(
      page.getByRole("menuitem", { name, exact: true }),
    ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    thread.getByRole("button", { name: "Thread actions", exact: true }),
  ).toBeFocused();
  await expectNoHorizontalScroll(page);
});

test("header Threads and Pinned messages popovers load lazily with w-fit rails, 40px rows, and return focus", async ({
  page,
}) => {
  const data = await seedDetails(page);
  data.initial.messages[data.root].pinned_by = data.owner.user_id;
  data.initial.messages[data.root].pinned_at = "2026-09-11T09:05:00.000Z";
  await serveDetails(page, data);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/comms?conversation=${data.conversation}`);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();

  const hold = heldResponse();
  const routePattern = "**/_next/static/chunks/*.js";
  await page.route(routePattern, async (route) => {
    hold.enter();
    await hold.released;
    await route.abort("failed");
  });

  const header = page
    .getByRole("region", { name: "Conversation", exact: true })
    .locator("header")
    .first();
  const threadsOpener = header.getByRole("button", {
    name: "Threads",
    exact: true,
  });
  await threadsOpener.click();
  const threadsDialog = page.getByRole("dialog", {
    name: "Threads",
    exact: true,
  });
  await expect(
    threadsDialog.getByRole("status").filter({ hasText: "Loading threads" }),
  ).toBeVisible();
  await hold.entered;
  hold.release();
  await expect(threadsDialog.getByRole("alert")).toContainText(
    "Could not load threads",
  );
  await expect(threadsDialog.getByRole("alert")).toHaveAttribute(
    "data-variant",
    "destructive",
  );
  await page.unroute(routePattern);
  await threadsDialog
    .getByRole("button", { name: "Try again", exact: true })
    .click();

  const rail = threadsDialog.locator("[data-pill-rail]");
  await expect(rail).toBeVisible();
  const dialogBox = (await threadsDialog.boundingBox())!;
  const railBox = (await rail.boundingBox())!;
  expect(railBox.width).toBeLessThan(dialogBox.width - 80);
  const threadRow = threadsDialog
    .getByRole("button")
    .filter({ hasText: "1 reply ·" })
    .first();
  await expect(threadRow).toBeVisible();
  await expect
    .poll(async () => Math.round((await threadRow.boundingBox())!.height))
    .toBe(40);
  // A long first message leaves room for the reply count.
  expect(
    (await threadRow
      .getByText("1 reply · Active", { exact: true })
      .boundingBox())!.width,
  ).toBeGreaterThan(60);
  await page.keyboard.press("Escape");
  await expect(threadsOpener).toBeFocused();
  // A click on another control keeps the focus there.
  await threadsOpener.click();
  await expect(threadRow).toBeVisible();
  const messageBox = page.getByRole("textbox", {
    name: "Message",
    exact: true,
  });
  await messageBox.click();
  await expect(threadsDialog).toBeHidden();
  await expect(messageBox).toBeFocused();

  const pinnedOpener = header.getByRole("button", {
    name: "Pinned messages",
    exact: true,
  });
  await pinnedOpener.click();
  const pinnedDialog = page.getByRole("dialog", {
    name: "Pinned messages",
    exact: true,
  });
  const pinnedRow = pinnedDialog
    .getByRole("button")
    .filter({ hasText: "Two vans are loaded" })
    .first();
  await expect(pinnedRow).toBeVisible();
  await expect
    .poll(async () => Math.round((await pinnedRow.boundingBox())!.height))
    .toBe(40);
  await pinnedDialog
    .getByRole("button", { name: "Close pinned messages", exact: true })
    .click();
  await expect(pinnedOpener).toBeFocused();

  await page.setViewportSize({ width: 1024, height: 768 });
  await threadsOpener.click();
  await expect(threadRow).toBeVisible();
  await expect
    .poll(async () => (await threadRow.boundingBox())!.height)
    .toBeGreaterThanOrEqual(44);
  await expectNoHorizontalScroll(page);
  await page.keyboard.press("Escape");
  await expect(threadsOpener).toBeFocused();
});

test("a reopened Comms person card reads the person again before it shows their details", async ({
  page,
}) => {
  const server = await installCommsLiveApi(page);
  const noah = server.members.find(
    (member) => member.display_name === "Noah Tan",
  )!;
  const avatar = `/api/users/${noah.user_id}/avatar`;
  let title = "Dispatcher";
  const denied = heldResponse();
  let ended = false;
  await page.route(`**${avatar}`, (route) =>
    route.fulfill({
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Type": "image/png",
        "X-Content-Type-Options": "nosniff",
      },
      body: avatarPng,
    }),
  );
  await page.route(`**/api/users/${noah.user_id}/card`, async (route) => {
    if (ended) {
      denied.enter();
      await denied.released;
      return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
    }
    return route.fulfill({
      json: {
        display_name: "Noah Tan",
        job_title: title,
        avatar_url: avatar,
        email: "noah@example.test",
        phone: null,
        bio: null,
      },
    });
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/comms?panel=members");
    const opener = page
      .getByRole("region", { name: "Members with access", exact: true })
      .getByRole("button", { name: "Person card: Noah Tan", exact: true });
    const card = page.getByRole("dialog", { name: "Person card", exact: true });
    for (const next of ["Dispatcher", "Lead dispatcher"]) {
      title = next;
      await opener.click();
      await expect(card.getByText(next, { exact: true })).toBeVisible();
      await expect(
        card.getByRole("img", { name: "Noah Tan photo", exact: true }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(card).toBeHidden();
    }
    // Access ended while the card was closed: nothing old shows meanwhile.
    ended = true;
    // The last read is old by now, so the pointer alone starts a new one.
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 31_000;
    });
    await page.mouse.move(0, 0);
    await opener.hover();
    await denied.entered;
    await opener.click();
    await expect(card).toBeVisible();
    await expect(card.getByText("noah@example.test")).toHaveCount(0);
    denied.release();
    await expect(card.getByRole("alert")).toContainText("Person unavailable");
  } finally {
    await page.close();
    server.close();
  }
});

test("Comms person card hides empty facts and Reload at rest, keeps Try again on error, and uses label-left rows", async ({
  page,
}) => {
  const server = await installCommsLiveApi(page);
  const noah = server.members.find(
    (member) => member.display_name === "Noah Tan",
  )!;
  const sofia = server.members.find(
    (member) => member.display_name === "Sofia Garcia",
  )!;
  await page.route(`**/api/users/${noah.user_id}/card`, (route) =>
    route.fulfill({
      json: {
        display_name: "Noah Tan",
        job_title: null,
        avatar_url: null,
        email: "noah@example.test",
        phone: "",
        bio: null,
      },
    }),
  );
  await page.route(`**/api/users/${sofia.user_id}/card`, (route) =>
    route.fulfill({ status: 403, json: { detail: "Forbidden" } }),
  );
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/comms?panel=members");
    const members = page.getByRole("region", {
      name: "Members with access",
      exact: true,
    });
    await members
      .getByRole("button", { name: "Person card: Noah Tan", exact: true })
      .click();
    const card = page.getByRole("dialog", { name: "Person card", exact: true });
    await expect(
      card.getByText("noah@example.test", { exact: true }),
    ).toBeVisible();
    await expect(card).not.toContainText("Not provided");
    await expect(card.getByText("Phone", { exact: true })).toHaveCount(0);
    await expect(card.getByText("Bio", { exact: true })).toHaveCount(0);
    await expect(
      card.getByRole("button", { name: "Reload person card", exact: true }),
    ).toHaveCount(0);
    await expect(
      card.getByRole("link", { name: "View profile", exact: true }),
    ).toBeVisible();
    const dtBox = (await card
      .locator("dt")
      .filter({ hasText: "Email" })
      .boundingBox())!;
    const ddBox = (await card
      .locator("dd")
      .filter({ hasText: "noah@example.test" })
      .boundingBox())!;
    expect(Math.abs(dtBox.y - ddBox.y)).toBeLessThan(8);
    expect(ddBox.x).toBeGreaterThan(dtBox.x);
    await page.keyboard.press("Escape");

    await members
      .getByRole("button", { name: "Person card: Sofia Garcia", exact: true })
      .click();
    await expect(card.getByRole("alert")).toContainText("Person unavailable");
    await expect(
      card.getByRole("button", { name: "Try again: person card", exact: true }),
    ).toBeVisible();
  } finally {
    await page.close();
    server.close();
  }
});

test("record pane uses a 48px header, label-left facts, slim Mentioned in rows, and a 32px Open in OpenView link", async ({
  page,
}) => {
  const data = await seedDetails(page);
  await serveDetails(page, data);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(
    `/comms?conversation=${data.conversation}&panel=record:${data.record}`,
  );
  const record = page.getByRole("complementary", {
    name: "Record",
    exact: true,
  });
  await expect(record).toBeVisible();
  expect(
    Math.round((await record.locator("header").boundingBox())!.height),
  ).toBe(48);
  const dt = record.locator("dt").filter({ hasText: "Priority" });
  await expect(dt).toBeVisible();
  await expect(record.getByText("Reference", { exact: true })).toHaveCount(0);
  const dd = record.locator("dd").filter({ hasText: "High" });
  const dtBox = (await dt.boundingBox())!;
  const ddBox = (await dd.boundingBox())!;
  expect(Math.abs(dtBox.y - ddBox.y)).toBeLessThan(8);
  expect(ddBox.x).toBeGreaterThan(dtBox.x);
  await expect(dd).toHaveCSS("text-align", "left");
  const openView = record.getByRole("link", {
    name: "Open in OpenView",
    exact: true,
  });
  expect(Math.round((await openView.boundingBox())!.height)).toBe(32);
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 1024, height: 768 });
  const dialog = page.getByRole("dialog", { name: "Record", exact: true });
  await expect(dialog).toBeVisible();
  expect(
    Math.round((await dialog.locator("header").boundingBox())!.height),
  ).toBe(48);
  expect(
    (await dialog
      .getByRole("link", { name: "Open in OpenView", exact: true })
      .boundingBox())!.height,
  ).toBeGreaterThanOrEqual(44);
  await expectNoHorizontalScroll(page);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    Math.round((await dialog.locator("header").boundingBox())!.height),
  ).toBe(56);
  await expectNoHorizontalScroll(page);
});

test("member photos show in messages, threads, members and search, and live or sent messages keep them", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const data = await seedPhotoDetails(page, { photos: "noah-and-owner" });
  const { server, noah, owner, conversation } = data;
  try {
    await serveAvatar(page, noah.user_id);
    await serveAvatar(page, owner.user_id);
    await page.goto("/comms");
    const rootArticle = page
      .getByRole("article")
      .filter({ hasText: "Two vans are loaded" });
    await expect(rootArticle).toBeVisible();
    const rootPhoto = rootArticle.locator("img");
    await expect(rootPhoto).toBeVisible();
    await expect(rootPhoto).toHaveAttribute(
      "src",
      new RegExp(`^/api/users/${noah.user_id}/avatar\\?size=64`),
    );

    // The thread root shows its author's photo; a reply without one shows initials.
    await page.getByRole("button", { name: "1 reply", exact: true }).click();
    const thread = page.getByRole("region", {
      name: "Thread conversation",
      exact: true,
    });
    await expect(
      thread.locator(`img[src^="/api/users/${noah.user_id}/avatar"]`),
    ).toBeVisible();
    const replyArticle = thread
      .getByRole("article")
      .filter({ hasText: "Thanks. I will confirm" });
    await expect(
      replyArticle.locator('[data-slot="avatar-fallback"]'),
    ).toHaveText("SG");
    await expect(replyArticle.locator("img")).toBeHidden();

    // Members shows the photo and initials the same way.
    await page.goto(`/comms?conversation=${conversation}&panel=members`);
    const members = page.getByRole("region", {
      name: "Members with access",
      exact: true,
    });
    const noahRow = members.getByRole("button", {
      name: "Person card: Noah Tan",
      exact: true,
    });
    await expect(noahRow.locator("img")).toBeVisible();
    await expect(noahRow.locator("img")).toHaveAttribute(
      "src",
      new RegExp(`^/api/users/${noah.user_id}/avatar\\?size=64`),
    );
    const sofiaRow = members.getByRole("button", {
      name: "Person card: Sofia Garcia",
      exact: true,
    });
    await expect(sofiaRow.locator('[data-slot="avatar-fallback"]')).toHaveText(
      "SG",
    );
    await expect(sofiaRow.locator("img")).toBeHidden();

    // Message search results carry the author's photo or initials.
    await page.goto(`/comms?conversation=${conversation}`);
    await page
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    const search = page.getByRole("dialog", {
      name: "Search messages",
      exact: true,
    });
    await expect(search).toBeVisible();
    await search
      .getByRole("textbox", { name: "What", exact: true })
      .fill("vans");
    await search
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    const noahHit = search.getByRole("button", {
      name: "Open message from Noah Tan in operations",
      exact: true,
    });
    await expect(noahHit.locator("img")).toBeVisible();
    await expect(noahHit.locator("img")).toHaveAttribute(
      "src",
      new RegExp(`^/api/users/${noah.user_id}/avatar\\?size=64`),
    );
    await search
      .getByRole("textbox", { name: "What", exact: true })
      .fill("confirm");
    await search
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    const sofiaHit = search.getByRole("button", {
      name: "Open message from Sofia Garcia in operations",
      exact: true,
    });
    await expect(sofiaHit.locator('[data-slot="avatar-fallback"]')).toHaveText(
      "SG",
    );
    await expect(sofiaHit.locator("img")).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(search).toBeHidden();

    // A live message from a member with a photo keeps that photo.
    await server.runtime.controls
      .clientFor(noah.user_id)
      .sendMessage(conversation, {
        client_key: crypto.randomUUID(),
        body: "Live photo message",
      });
    const liveArticle = page
      .getByRole("article")
      .filter({ hasText: "Live photo message" });
    await expect(liveArticle).toBeVisible();
    await expect(liveArticle.locator("img")).toBeVisible();

    // A message the viewer sends keeps their photo from the send receipt.
    await page
      .getByRole("textbox", { name: "Message", exact: true })
      .fill("Sent photo message");
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    const sentArticle = page
      .getByRole("article")
      .filter({ hasText: "Sent photo message" });
    await expect(sentArticle).toBeVisible();
    await expect(sentArticle.locator("img")).toBeVisible();
    await expect(sentArticle.locator("img")).toHaveAttribute(
      "src",
      new RegExp(`^/api/users/${owner.user_id}/avatar\\?size=64`),
    );
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    server.close();
  }
});

test("a member's changed or removed photo shows after a refresh", async ({
  page,
}) => {
  let version = 1;
  let removed = false;
  const data = await seedPhotoDetails(page, { photos: "noah" });
  const { server, noah, conversation } = data;
  try {
    await serveAvatar(page, noah.user_id, {
      bytes: () => (version === 1 ? avatarPng : changedAvatarPng),
    });
    await page.route(
      (url) =>
        /^\/api\/comms\/conversations\/[^/]+\/members$/.test(url.pathname),
      async (route) => {
        if (!removed) return route.fallback();
        const url = new URL(route.request().url());
        const conversationId = url.pathname.split("/")[4];
        const query = Object.fromEntries(url.searchParams);
        const request = memberListRequestSchema.parse({
          limit: query.limit ? Number(query.limit) : 25,
          offset: query.offset ? Number(query.offset) : 0,
          sort_by: "display_name",
          sort_order: query.sort_order === "desc" ? "desc" : "asc",
          ...(query.search ? { search: query.search } : {}),
        });
        const listed = await server.runtime.client.listMembers(
          conversationId,
          request,
        );
        await route.fulfill({
          status: 200,
          headers: { "Cache-Control": "private, no-store" },
          json: {
            ...listed,
            items: listed.items.map((item) =>
              item.user_id === noah.user_id
                ? { ...item, avatar_url: null }
                : item,
            ),
          },
        });
      },
    );
    await page.goto(`/comms?conversation=${conversation}`);
    const rootArticle = page
      .getByRole("article")
      .filter({ hasText: "Two vans are loaded" });
    const photo = rootArticle.locator("img");
    await expect(photo).toBeVisible();
    await expect
      .poll(() => photo.evaluate((node: HTMLImageElement) => node.naturalWidth))
      .toBe(1);

    version = 2;
    await page.reload();
    const refreshed = page
      .getByRole("article")
      .filter({ hasText: "Two vans are loaded" });
    await expect(refreshed.locator("img")).toBeVisible();
    await expect
      .poll(() =>
        refreshed
          .locator("img")
          .evaluate((node: HTMLImageElement) => node.naturalWidth),
      )
      .toBe(3);

    removed = true;
    await page.reload();
    const gone = page
      .getByRole("article")
      .filter({ hasText: "Two vans are loaded" });
    await expect(gone.locator('[data-slot="avatar-fallback"]')).toHaveText(
      "NT",
    );
    await expect(gone.locator("img")).toBeHidden();
  } finally {
    await page.close();
    server.close();
  }
});

test("a photo the viewer may not open shows initials without an error", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const reads: string[] = [];
  const data = await seedPhotoDetails(page, { photos: "noah" });
  const { server, noah, conversation } = data;
  try {
    await serveAvatar(page, noah.user_id, { status: 403, reads });
    await page.goto(`/comms?conversation=${conversation}`);
    const rootArticle = page
      .getByRole("article")
      .filter({ hasText: "Two vans are loaded" });
    await expect(
      rootArticle.locator('[data-slot="avatar-fallback"]'),
    ).toHaveText("NT");
    await expect(rootArticle.locator("img")).toBeHidden();
    await expect(
      page.locator('[data-slot="alert"][data-variant="destructive"]'),
    ).toHaveCount(0);
    // The failed photo is tried once more, then stays on the initials.
    await expect.poll(() => reads.length).toBeGreaterThanOrEqual(2);

    await page.getByRole("button", { name: "1 reply", exact: true }).click();
    const thread = page.getByRole("region", {
      name: "Thread conversation",
      exact: true,
    });
    await expect(
      thread
        .locator('[data-slot="avatar-fallback"]')
        .filter({ hasText: "NT" })
        .first(),
    ).toBeVisible();

    await page.goto(`/comms?conversation=${conversation}&panel=members`);
    const members = page.getByRole("region", {
      name: "Members with access",
      exact: true,
    });
    const row = members.getByRole("button", {
      name: "Person card: Noah Tan",
      exact: true,
    });
    await expect(row.locator('[data-slot="avatar-fallback"]')).toHaveText("NT");
    await expect(row.locator("img")).toBeHidden();
    await expect(
      page.locator('[data-slot="alert"][data-variant="destructive"]'),
    ).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    server.close();
  }
});

test("a person card that says the photo is gone clears it from the row that opened it", async ({
  page,
}) => {
  const data = await seedPhotoDetails(page, { photos: "noah" });
  const { server, noah, conversation } = data;
  try {
    await serveAvatar(page, noah.user_id);
    await page.route(`**/api/users/${noah.user_id}/card`, (route) =>
      route.fulfill({
        json: {
          display_name: "Noah Tan",
          job_title: null,
          avatar_url: null,
          email: null,
          phone: null,
          bio: null,
        },
      }),
    );
    await page.goto(`/comms?conversation=${conversation}&panel=members`);
    const row = page
      .getByRole("region", { name: "Members with access", exact: true })
      .getByRole("button", { name: "Person card: Noah Tan", exact: true });
    await expect(row.locator("img")).toBeVisible();
    await row.click();
    await expect(
      page.getByRole("dialog", { name: "Person card", exact: true }),
    ).toBeVisible();
    await expect(row.locator("img")).toHaveCount(0);
    await expect(row.locator('[data-slot="avatar-fallback"]')).toHaveText("NT");
  } finally {
    await page.close();
    server.close();
  }
});

test("the Show avatars setting keeps avatars hidden with photos", async ({
  page,
}) => {
  const data = await seedPhotoDetails(page, {
    photos: "noah-and-owner",
    avatarsOff: true,
  });
  const { server, noah, conversation } = data;
  const reads: string[] = [];
  try {
    await serveAvatar(page, noah.user_id, { reads });
    await page.goto(`/comms?conversation=${conversation}`);
    const rootArticle = page
      .getByRole("article")
      .filter({ hasText: "Two vans are loaded" });
    await expect(rootArticle).toBeVisible();
    await expect(rootArticle.locator('[data-slot="avatar"]')).toHaveCount(0);
    await expect(rootArticle.locator("img")).toHaveCount(0);
    await page.getByRole("button", { name: "1 reply", exact: true }).click();
    const thread = page.getByRole("region", {
      name: "Thread conversation",
      exact: true,
    });
    await expect(thread.locator('[data-slot="avatar"]')).toHaveCount(0);
    await page.goto(`/comms?conversation=${conversation}&panel=members`);
    const members = page.getByRole("region", {
      name: "Members with access",
      exact: true,
    });
    const noahRow = members.getByRole("button", {
      name: "Person card: Noah Tan",
      exact: true,
    });
    await expect(noahRow).toBeVisible();
    await expect(noahRow.locator('[data-slot="avatar"]')).toHaveCount(0);

    await page.goto(`/comms?conversation=${conversation}`);
    await page
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    const search = page.getByRole("dialog", {
      name: "Search messages",
      exact: true,
    });
    await search
      .getByRole("textbox", { name: "What", exact: true })
      .fill("vans");
    await search
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(
      search.getByRole("button", { name: /^Open message from Noah Tan/ }),
    ).toBeVisible();
    await expect(search.locator('[data-slot="avatar"]')).toHaveCount(0);
    // Hidden means not read at all.
    expect(reads).toEqual([]);
  } finally {
    await page.close();
    server.close();
  }
});
