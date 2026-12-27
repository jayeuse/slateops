import {
  answeredHeaders,
  answeredReference,
  expect,
  expectNoHorizontalScroll,
  heldResponse,
  signedInAs,
  defaultOrganization,
  test,
} from "./helpers/test";
import { profilePreferences } from "./helpers/profile-api";
import { wireWorkspace } from "../helpers/wire";
import type { Locator, Page } from "@playwright/test";
import { createMemorySeed } from "../support/comms-memory/memory/seed";
import { createMemoryCommsRuntime } from "../support/comms-memory/memory-client";
import { installCommsLiveApi } from "./helpers/comms-live-api";
import {
  createCommsTestClock,
  type CommsTestClock,
} from "./helpers/comms-world";

const userId = "00000000-0000-4000-8000-000000000101";
async function seedSidebar(
  page: Page,
  role: "admin" | "member" | "guest" = "admin",
  directAllowed = true,
  scenario?: "nonmembers" | "empty",
  options: {
    clock?: CommsTestClock;
    notifications?: boolean;
    /** More categories, each with one channel, to fill a first screen. */
    extraCategories?: number;
    /** One more category with no channel, so "No channels here." shows. */
    emptyCategory?: boolean;
    /** The member manages the seed department. */
    manageDepartment?: boolean;
  } = {},
) {
  const owner = { user_id: userId, org_id: defaultOrganization.org_id };
  const initial = createMemorySeed(owner, {
    role,
    display_name: "Sidebar owner",
  });
  if (!directAllowed) initial.dm_rule = "none";
  const category = Object.values(initial.categories)[0];
  const channel = Object.values(initial.conversations)[0];
  if (channel.kind !== "channel") throw new Error("Expected the seed channel");
  const root = Object.values(initial.messages).find(
    (message) => !message.parent_id,
  )!;
  const second = "76000000-0000-4000-8000-000000000001";
  const secondCategory = "76000000-0000-4000-8000-000000000002";
  initial.categories[secondCategory] = {
    ...category,
    id: secondCategory,
    name: "Planning",
    position: 1,
  };
  initial.conversations[second] = {
    ...channel,
    id: second,
    name: "deliveries",
    category_id: secondCategory,
    position: 1,
  };
  initial.members[second] = structuredClone(initial.members[channel.id]);
  initial.high_water_seq[second] = 1;
  for (let index = 1; index <= (options.extraCategories ?? 0); index += 1) {
    const suffix = String(index).padStart(2, "0");
    const extraCategory = `76000000-0000-4000-8000-0000000001${suffix}`;
    const extraChannel = `76000000-0000-4000-8000-0000000002${suffix}`;
    initial.categories[extraCategory] = {
      ...category,
      id: extraCategory,
      name: `Yard ${index}`,
      position: 1 + index,
    };
    initial.conversations[extraChannel] = {
      ...channel,
      id: extraChannel,
      name: `yard-lane-${index}`,
      category_id: extraCategory,
      position: 0,
    };
    initial.members[extraChannel] = structuredClone(
      initial.members[channel.id],
    );
    initial.high_water_seq[extraChannel] = 0;
  }
  if (options.emptyCategory) {
    const emptyCategory = "76000000-0000-4000-8000-000000000199";
    initial.categories[emptyCategory] = {
      ...category,
      id: emptyCategory,
      name: "Yard empty",
      position: 2 + (options.extraCategories ?? 0),
    };
  }
  const secondMessage = {
    ...root,
    id: "76000000-0000-4000-8000-000000000003",
    client_key: "76000000-0000-4000-8000-000000000004",
    conversation_id: second,
    seq: 1,
    body: "Planning tomorrow's deliveries",
    record_links: [],
    mention_user_ids: [userId],
  };
  initial.messages[secondMessage.id] = secondMessage;
  initial.users[userId].notifications = [
    {
      id: "76000000-0000-4000-8000-000000000005",
      org_id: owner.org_id,
      subject_type: "comms_message",
      subject_id: secondMessage.id,
      kind: "comms-mention",
      conversation_id: second,
      message_id: secondMessage.id,
      status: "unread",
      scheduled_for: null,
      created_at: secondMessage.created_at,
      read_at: null,
    },
  ];
  if (scenario === "nonmembers") {
    // Department channels whose read roles alone make readers (D44).
    for (const person of Object.values(initial.people))
      for (const department of Object.keys(person.department_levels))
        person.department_levels[department] = "read";
    for (const id of Object.keys(initial.conversations))
      initial.members[id] = {};
    const hiddenId = "76000000-0000-4000-8000-000000000090";
    initial.people[hiddenId] = {
      ...initial.people[userId],
      user_id: hiddenId,
      display_name: "Hidden person",
      group_ids: [],
      department_levels: {},
    };
  } else if (scenario === "empty") {
    initial.conversations = {};
    initial.members = {};
    initial.messages = {};
    initial.threads = {};
    initial.high_water_seq = {};
    initial.users[userId].notifications = [];
  }
  await signedInAs(page, {
    id: userId,
    role,
    ...(options.manageDepartment && category.department_id
      ? {
          access: [
            {
              department_id: category.department_id,
              module_id: null,
              level: "manage" as const,
            },
          ],
        }
      : {}),
  });
  const server = await installCommsLiveApi(page, {
    userId,
    organizationId: owner.org_id,
    runtime: createMemoryCommsRuntime(
      { owner, initial },
      options.clock ? { clock: options.clock.now } : {},
    ),
    clock: options.clock?.now,
    notifications: options.notifications,
  });
  return { channel: channel.id, second, server };
}
async function openRowMenu(page: Page, label: string) {
  const menu = page.getByRole("button", { name: label, exact: true });
  await menu.locator("xpath=..").hover();
  await menu.click();
}
async function countUnnamedControls(scope: Locator) {
  return scope
    .locator('button, input:not([type="hidden"]), select, textarea')
    .evaluateAll(
      (nodes) =>
        nodes
          .filter((node) => node.getClientRects().length > 0)
          .filter((node) => !node.closest('[aria-hidden="true"]'))
          .filter((node) => {
            if (node.getAttribute("aria-label")?.trim()) return false;
            if (node.textContent?.trim()) return false;
            return !(
              (node instanceof HTMLInputElement ||
                node instanceof HTMLSelectElement ||
                node instanceof HTMLTextAreaElement) &&
              node.labels &&
              node.labels.length > 0
            );
          }).length,
    );
}
async function rowAction(page: Page, name: string, action: string) {
  await openRowMenu(page, `Channel actions: ${name}`);
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

for (const scenario of ["nonmembers", "empty"] as const) {
  test(`S06 correction starts a group with ${scenario} conversation membership`, async ({
    page,
  }) => {
    await seedSidebar(
      page,
      scenario === "empty" ? "admin" : "member",
      true,
      scenario,
    );
    await page.goto("/comms");
    await page
      .getByRole("button", { name: "Start direct message", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Start direct message",
      exact: true,
    });
    await dialog
      .getByRole("button", { name: "Group message", exact: true })
      .click();
    const picker = dialog.getByRole("combobox", {
      name: "Add person",
      exact: true,
    });
    await expect(picker).toBeEnabled();
    for (const name of ["Noah Tan", "Sofia Garcia"]) {
      await picker.click();
      await page
        .getByRole("combobox", { name: "Search add person", exact: true })
        .fill(name);
      await expect(
        page.getByRole("option", { name: "Hidden person", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("option", { name: "Mara Santos", exact: true }),
      ).toHaveCount(0);
      await page.getByRole("option", { name, exact: true }).click();
    }
    await dialog
      .getByRole("textbox", { name: "Group name", exact: true })
      .fill("Eligible group");
    await dialog
      .getByRole("button", { name: "Start conversation", exact: true })
      .click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("heading", { name: "Eligible group", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Members", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Members 3", exact: true }),
    ).toBeVisible();
  });
}

test("S06 correction tomorrow mute uses organization midnight rather than device or personal zone", async ({
  page,
}) => {
  // The fake server reads mutes on the same fixed time as the page.
  const clock = createCommsTestClock(page, "2026-10-19T12:00:00Z");
  await seedSidebar(page, "admin", true, undefined, { clock });
  await page.clock.setFixedTime(new Date("2026-10-19T12:00:00Z"));
  await page.route("**/api/workspace", (route) =>
    route.fulfill({
      json: wireWorkspace({
        id: defaultOrganization.org_id,
        display_name: "Slate Operations",
        locale: "en-US",
        timezone: "Asia/Manila",
        currency: "USD",
        today: "2026-10-19",
        purge_enabled: true,
      }),
    }),
  );
  const preferences = profilePreferences(userId);
  await page.route(`**/api/users/${userId}/preferences`, (route) =>
    route.fulfill({
      json: {
        ...preferences,
        appearance: { ...preferences.appearance, timezone: "America/New_York" },
      },
    }),
  );
  await page.goto("/comms");
  await openRowMenu(page, "Channel actions: operations");
  await page
    .getByRole("menuitem", { name: "Mute channel", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Until tomorrow", exact: true })
    .click();
  await openRowMenu(page, "Category actions: Planning");
  await page
    .getByRole("menuitem", { name: "Mute category", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Until tomorrow", exact: true })
    .click();
  // Both mutes are saved and shown before any reload cuts a write short.
  for (const name of ["operations", "deliveries"])
    await expect(
      page.getByRole("button", { name: new RegExp(`^${name},`) }),
    ).toHaveAccessibleName(/muted/);
  for (const instant of ["2026-10-19T15:59:00Z", "2026-10-19T16:01:00Z"]) {
    await page.clock.setFixedTime(new Date(instant));
    clock.set(instant);
    await page.reload();
    for (const name of ["operations", "deliveries"]) {
      const row = page.getByRole("button", { name: new RegExp(`^${name},`) });
      if (instant.includes("15:59"))
        await expect(row).toHaveAccessibleName(/muted/);
      else await expect(row).not.toHaveAccessibleName(/muted/);
    }
  }
});

for (const surface of ["direct", "search"] as const) {
  test(`S06 correction mobile ${surface} portal controls meet 44px targets`, async ({
    page,
  }, testInfo) => {
    await seedSidebar(page);
    await page.route(`**/api/users/${userId}/preferences`, (route) =>
      route.fulfill({
        json: { ...profilePreferences(userId), theme: "system" },
      }),
    );
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/comms");
    if (surface === "direct") {
      await page
        .getByRole("button", { name: "Start direct message", exact: true })
        .click();
    } else {
      await page
        .getByRole("textbox", { name: "Search conversations", exact: true })
        .fill("deliver");
      await page
        .getByRole("button", {
          name: "Search messages for “deliver”",
          exact: true,
        })
        .click();
    }
    const dialog = page.getByRole("dialog", {
      name: surface === "direct" ? "Start direct message" : "Search messages",
      exact: true,
    });
    if (surface === "direct") {
      await dialog
        .getByRole("button", { name: "Group message", exact: true })
        .click();
      await dialog
        .getByRole("combobox", { name: "Add person", exact: true })
        .click();
      await page
        .getByRole("combobox", { name: "Search add person", exact: true })
        .fill("Noah Tan");
      await page.getByRole("option", { name: "Noah Tan", exact: true }).click();
    } else {
      await expect(dialog).toBeVisible();
    }
    const sizes = await dialog
      .getByRole("button")
      .or(dialog.getByRole("textbox"))
      .or(dialog.getByRole("combobox"))
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.getBoundingClientRect();
          return {
            name: node.getAttribute("aria-label") ?? node.textContent,
            width: box.width,
            height: box.height,
          };
        }),
      );
    expect(sizes.filter((size) => size.width < 44 || size.height < 44)).toEqual(
      [],
    );
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      if (theme === "dark")
        await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
      const path = testInfo.outputPath(
        `s06-correction-${surface}-${theme}.png`,
      );
      await page.screenshot({ path, animations: "disabled" });
      await testInfo.attach(`${surface} ${theme}`, {
        path,
        contentType: "image/png",
      });
    }
  });
}

// An insecure address (http on the office network) has no clipboard at all.
test("Copy link on a channel says when this browser has no clipboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    }),
  );
  await seedSidebar(page);
  await page.goto("/comms");
  await rowAction(page, "operations", "Copy channel link");
  await expect(
    page
      .getByRole("region", { name: "Status messages" })
      .getByText("The browser could not copy the link.", { exact: true }),
  ).toBeVisible();
});

test("S06 correction Threads destination opens the selected thread", async ({
  page,
}) => {
  const ids = await seedSidebar(page);
  await page.goto("/comms");
  await page
    .getByRole("navigation", { name: "OpenComms views", exact: true })
    .getByRole("button", { name: "Threads", exact: true })
    .click();
  const threads = page.getByRole("region", { name: "Threads", exact: true });
  await threads.getByRole("button", { name: /Morning handover/ }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("conversation") === ids.channel &&
      url.searchParams.has("thread") &&
      !url.searchParams.has("view"),
  );
  await expect(
    page
      .getByRole("region", { name: "Thread conversation", exact: true })
      .getByText("Thanks. I will confirm the next update with Riverside.", {
        exact: true,
      }),
  ).toBeVisible();
  // The header list gives the thread the same title (bug V6B5).
  await page
    .getByRole("region", { name: "Conversation", exact: true })
    .getByRole("button", { name: "Threads", exact: true })
    .click();
  await expect(
    page
      .getByRole("dialog", { name: "Threads", exact: true })
      .getByRole("button", { name: /^Morning handover/ }),
  ).toBeVisible();
});

test("Comms sidebar remains usable on desktop and phone in light and dark", async ({
  page,
}, testInfo) => {
  await seedSidebar(page);
  await page.route(`**/api/users/${userId}/preferences`, (route) =>
    route.fulfill({ json: { ...profilePreferences(userId), theme: "system" } }),
  );
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: theme });
      await page.goto(viewport.width < 640 ? "/comms" : "/comms?view=inbox");
      const sidebar = page.getByRole("complementary", {
        name: "Conversations",
        exact: true,
      });
      await expect(
        sidebar.getByRole("button", { name: /^operations, 2 unread/ }),
      ).toBeVisible();
      await expect(
        sidebar.getByLabel("1 mention", { exact: true }),
      ).toBeVisible();
      if (theme === "dark")
        await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
      await expectNoHorizontalScroll(page);
      const path = testInfo.outputPath(
        `s06-sidebar-${viewport.width}-${theme}.png`,
      );
      await page.screenshot({ path, animations: "disabled" });
      await testInfo.attach(`Sidebar ${viewport.width} ${theme}`, {
        path,
        contentType: "image/png",
      });
    }
  }
  expect(errors).toEqual([]);
});

test("Comms Find searches authorized conversations and Starred keeps a real saved preference (UF-C5.1 empty text)", async ({
  page,
}) => {
  const ids = await seedSidebar(page);
  await page.goto("/comms");
  await rowAction(page, "deliveries", "Add to favorites");
  const starred = page.getByRole("region", { name: "Starred", exact: true });
  await expect(
    starred.getByRole("button", { name: /^deliveries(,|$)/ }),
  ).toBeVisible();
  await page.keyboard.press("Control+k");
  const find = page.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await expect(find).toBeFocused();
  await find.fill("does-not-exist");
  await expect(
    page.getByText("No conversations or people match.", { exact: true }),
  ).toBeVisible();
  await find.fill("deliver");
  await page
    .getByRole("complementary", { name: "Conversations", exact: true })
    .getByRole("button", { name: /^deliveries(,|$)/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`conversation=${ids.second}`));
  await page.reload();
  await expect(
    starred.getByRole("button", { name: /^deliveries(,|$)/ }),
  ).toBeVisible();
  await page.keyboard.press("Meta+k");
  await expect(find).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(find).not.toBeFocused();
});

test("UF-C5.1 UF-C5.2 Find a conversation lists a person and a pick opens one direct message with the composer focused", async ({
  page,
}) => {
  await seedSidebar(page, "member");
  const starts: string[] = [];
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/comms/directs"))
      starts.push(request.url());
    if (request.url().includes("/comms/direct-candidates?"))
      reads.push(new URL(request.url()).search);
  });
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await expect(
    list.getByRole("button", { name: /^operations,/ }),
  ).toBeVisible();
  // The candidate read runs only after text is typed, never on a cold load.
  expect(reads).toEqual([]);
  await list
    .getByRole("textbox", { name: "Search conversations", exact: true })
    .fill("Noah");
  const people = list.getByRole("region", { name: "People", exact: true });
  const noah = people.getByRole("button", { name: "Noah Tan", exact: true });
  await expect(noah).toBeVisible();
  // One read for the typed text, at most five people, shared by both slots.
  expect(reads).toEqual(["?q=Noah&limit=5"]);
  await noah.click();
  await expect(page).toHaveURL(/conversation=/);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeFocused();
  expect(starts).toHaveLength(1);
  // UF-C5.2: the new direct now matches the text, so Noah shows once, as it.
  await expect(list.getByRole("button", { name: /^Noah Tan/ })).toHaveCount(1);
  await expect(people).toHaveCount(0);
});

test("UF-C5.1 the switcher lists a person under People and a pick opens the direct message with the composer focused", async ({
  page,
}) => {
  await seedSidebar(page, "member");
  await page.goto("/comms");
  await expect(
    page.getByRole("button", { name: /^operations,/ }),
  ).toBeVisible();
  await page.keyboard.press("Control+k");
  const find = page.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await expect(find).toBeFocused();
  await find.fill("Sofia");
  await page
    .getByRole("region", { name: "People", exact: true })
    .getByRole("button", { name: "Sofia Garcia", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeFocused();
  await expect(
    page
      .getByRole("complementary", { name: "Conversations", exact: true })
      .getByRole("button", { name: /^Sofia Garcia/ }),
  ).toHaveCount(1);
});

test("UF-C5.1 a failed start keeps the person and the typed name, shows why, and a second pick opens the direct message", async ({
  page,
}) => {
  await seedSidebar(page, "member");
  let failNext = true;
  await page.route(
    (url) => url.pathname === "/api/comms/directs",
    (route) => {
      if (!failNext) return route.fallback();
      failNext = false;
      return route.fulfill({
        status: 500,
        headers: answeredHeaders,
        json: { detail: "direct insert failed on replica-7" },
      });
    },
  );
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  const search = list.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await search.fill("Noah");
  const people = list.getByRole("region", { name: "People", exact: true });
  const noah = people.getByRole("button", { name: "Noah Tan", exact: true });
  await noah.click();
  const failure = people.getByRole("alert");
  await expect(failure).toContainText(
    "The conversation did not start. Try again.",
  );
  await expect(failure).toContainText(answeredReference);
  await expect(list.getByText("replica-7")).toHaveCount(0);
  await expect(noah).toBeEnabled();
  await expect(search).toHaveValue("Noah");
  await expect(page).not.toHaveURL(/conversation=/);
  await noah.click();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeFocused();
  await expect(page).toHaveURL(/conversation=/);
  await expect(people.getByRole("alert")).toHaveCount(0);
});

test("UF-C5.3 a refused or failed people read hides People and shows no server words", async ({
  page,
}) => {
  await seedSidebar(page, "member");
  const answers = [
    { status: 403, detail: "candidate policy refused for org-17" },
    { status: 500, detail: "candidate query timeout on replica-7" },
  ];
  await page.route(
    (url) => url.pathname === "/api/comms/direct-candidates",
    (route) => {
      const answer = answers.shift();
      if (!answer) return route.fallback();
      return route.fulfill({
        status: answer.status,
        headers: answeredHeaders,
        json: { detail: answer.detail },
      });
    },
  );
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  const search = list.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  for (const [text, status] of [
    ["zz", 403],
    ["zzy", 500],
  ] as const) {
    const answered = page.waitForResponse(
      (response) =>
        response.url().includes(`/comms/direct-candidates?q=${text}&`) &&
        response.status() === status,
    );
    await search.fill(text);
    await answered;
    await expect(
      list.getByText("No conversations match.", { exact: true }),
    ).toBeVisible();
    await expect(list.getByRole("region", { name: "People" })).toHaveCount(0);
    await expect(list.getByRole("alert")).toHaveCount(0);
    await expect(list.getByText(/org-17|replica-7/)).toHaveCount(0);
  }
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const) {
  test(`FX-D1-1 FX-D1-4 UF-C5.1 at ${viewport.width}px a typed name shows only matches with the person on the first screen, and cleared text restores the list`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await seedSidebar(page, "member", true, undefined, {
      extraCategories: 6,
      emptyCategory: true,
    });
    await page.goto("/comms");
    const list = page.getByRole("complementary", {
      name: "Conversations",
      exact: true,
    });
    const yards = [1, 2, 3, 4, 5, 6];
    // The unfiltered list, by name: every shown heading, category menu,
    // channel row and followed record (unread counts may change).
    const expectFullList = async () => {
      for (const name of ["Records you follow", "Direct messages"])
        await expect(
          list.getByRole("heading", { name, exact: true }),
        ).toBeVisible();
      for (const hint of [
        "Star conversations to find them here.",
        "No channels here.",
        "Start a direct or group conversation.",
      ])
        await expect(list.getByText(hint, { exact: true })).toHaveCount(0);
      for (const name of [
        "Service delivery",
        "Planning",
        ...yards.map((index) => `Yard ${index}`),
      ])
        await expect(
          list.getByRole("button", {
            name: `Category actions: ${name}`,
            exact: true,
          }),
        ).toBeVisible();
      for (const name of [
        "operations",
        "deliveries",
        ...yards.map((index) => `yard-lane-${index}`),
      ])
        await expect(
          list.getByRole("button", { name: new RegExp(`^${name}(,|$)`) }),
        ).toBeVisible();
      await expect(
        list
          .getByRole("list", { name: "Records you follow", exact: true })
          .getByRole("button", { name: /^Riverside service visit/ }),
      ).toBeVisible();
    };
    await expectFullList();
    const search = list.getByRole("textbox", {
      name: "Search conversations",
      exact: true,
    });
    await search.fill("Noah");
    const noah = list
      .getByRole("region", { name: "People", exact: true })
      .getByRole("button", { name: "Noah Tan", exact: true });
    await expect(noah).toBeVisible();
    const box = await noah.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
    for (const hint of [
      "No channels here.",
      "Star conversations to find them here.",
      "Start a direct or group conversation.",
    ])
      await expect(list.getByText(hint, { exact: true })).toHaveCount(0);
    await search.fill("");
    await expectFullList();
  });
}

test("FX-D1-2 FX-D1-3 a typed text opens a collapsed category's matches without saving it, and filters Records you follow by title", async ({
  page,
}) => {
  await seedSidebar(page, "member");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      /\/comms\/categories\/[^/]+\/preferences$/.test(request.url())
    )
      writes.push(request.url());
  });
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  const deliveries = list.getByRole("button", { name: /^deliveries(,|$)/ });
  await expect(deliveries).toBeVisible();
  await rowAction(page, "deliveries", "Mark read");
  await list
    .getByRole("button", { name: /^Planning/ })
    .first()
    .click();
  await expect(deliveries).toBeHidden();
  await expect.poll(() => writes.length).toBe(1);
  const search = list.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await search.fill("deliver");
  await expect(deliveries).toBeVisible();
  await expect(
    list.getByRole("button", {
      name: "Category actions: Planning",
      exact: true,
    }),
  ).toBeVisible();
  await expect(list.getByRole("button", { name: /^operations,/ })).toHaveCount(
    0,
  );
  await expect(
    list.getByRole("button", {
      name: "Category actions: Service delivery",
      exact: true,
    }),
  ).toHaveCount(0);
  await search.fill("");
  await expect(deliveries).toBeHidden();
  expect(writes).toHaveLength(1);
  const followed = list.getByRole("list", {
    name: "Records you follow",
    exact: true,
  });
  await expect(followed.getByRole("button")).toHaveCount(1);
  await search.fill("riverside");
  await expect(
    followed.getByRole("button", { name: /^Riverside service visit/ }),
  ).toBeVisible();
  await search.fill("operations");
  await expect(
    list.getByRole("button", { name: /^operations,/ }),
  ).toBeVisible();
  await expect(followed).toHaveCount(0);
});

test("FX-D1-5 with nothing matching, a member sees only the no-match words and no section", async ({
  page,
}) => {
  await seedSidebar(page, "member");
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await expect(
    list.getByRole("button", { name: /^operations,/ }),
  ).toBeVisible();
  await list
    .getByRole("textbox", { name: "Search conversations", exact: true })
    .fill("zzqx");
  await expect(
    list.getByText("No conversations or people match.", { exact: true }),
  ).toBeVisible();
  // Only the OpenComms title (h1) stays; no section heading shows.
  await expect(list.getByRole("heading", { level: 2 })).toHaveCount(0);
  await expect(
    list.getByRole("button", { name: /^Category actions/ }),
  ).toHaveCount(0);
  await expect(
    list.getByRole("list", { name: "Records you follow" }),
  ).toHaveCount(0);
});

test("FX-D1-5 a guest's typed text shows only matching rows, no People, and the old no-match words", async ({
  page,
}) => {
  const { server } = await seedSidebar(page, "guest");
  const roleCheck = page.waitForResponse((response) =>
    response.url().includes("/api/comms/capabilities/channel-creation"),
  );
  await page.goto("/comms");
  expect((await roleCheck).ok()).toBe(true);
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  const search = list.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await search.fill("oper");
  await expect(
    list.getByRole("button", { name: /^operations,/ }),
  ).toBeVisible();
  await expect(
    list.getByRole("button", { name: /^deliveries(,|$)/ }),
  ).toHaveCount(0);
  await expect(list.getByText("Starred", { exact: true })).toHaveCount(0);
  await search.fill("zzqx");
  await expect(
    list.getByText("No conversations match.", { exact: true }),
  ).toBeVisible();
  // Only the OpenComms title (h1) stays; no section heading shows.
  await expect(list.getByRole("heading", { level: 2 })).toHaveCount(0);
  await expect(list.getByRole("region", { name: "People" })).toHaveCount(0);
  expect(server.candidateQueries).toEqual([]);
});

test("FX-N2-1 a trailing space keeps a person with a direct message once, as that conversation, not under People", async ({
  page,
}) => {
  await seedSidebar(page, "member");
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  const search = list.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await search.fill("Noah");
  await list
    .getByRole("region", { name: "People", exact: true })
    .getByRole("button", { name: "Noah Tan", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeFocused();
  const read = page.waitForResponse((response) =>
    response.url().includes("/comms/direct-candidates?q=Noah+Tan&"),
  );
  await search.fill("Noah Tan ");
  await read;
  await expect(
    list.getByRole("heading", { name: "Direct messages", exact: true }),
  ).toBeVisible();
  await expect(list.getByRole("button", { name: /^Noah Tan/ })).toHaveCount(1);
  await expect(list.getByRole("region", { name: "People" })).toHaveCount(0);
});

test("FX-N2-3 in Find a trailing space keeps a person with a direct message once, as that conversation, not under People", async ({
  page,
}) => {
  await seedSidebar(page, "member");
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  const find = list.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await find.fill("Noah");
  await list
    .getByRole("region", { name: "People", exact: true })
    .getByRole("button", { name: "Noah Tan", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Control+k");
  await expect(find).toBeFocused();
  const read = page.waitForResponse((response) =>
    response.url().includes("/comms/direct-candidates?q=Noah+Tan&"),
  );
  await find.fill("Noah Tan ");
  await read;
  await expect(
    list.getByRole("heading", { name: "Direct messages", exact: true }),
  ).toBeVisible();
  await expect(list.getByRole("button", { name: /^Noah Tan/ })).toHaveCount(1);
  await expect(list.getByRole("region", { name: "People" })).toHaveCount(0);
});

test("FX-N2-2 a filter of only spaces shows the full list with its hints", async ({
  page,
}) => {
  await seedSidebar(page, "member");
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await expect(
    list.getByRole("button", { name: /^operations,/ }),
  ).toBeVisible();
  await list
    .getByRole("textbox", { name: "Search conversations", exact: true })
    .fill("   ");
  // Empty sections and hints stay absent; the rest of the unfiltered list stays.
  for (const hint of [
    "Star conversations to find them here.",
    "Start a direct or group conversation.",
  ])
    await expect(list.getByText(hint, { exact: true })).toHaveCount(0);
  for (const name of ["Records you follow", "Direct messages"])
    await expect(
      list.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
  await expect(
    list.getByRole("heading", { name: "Starred", exact: true }),
  ).toHaveCount(0);
  for (const name of ["Service delivery", "Planning"])
    await expect(
      list.getByRole("button", { name: `Category actions: ${name}` }),
    ).toBeVisible();
  await expect(
    list.getByText("No conversations match.", { exact: true }),
  ).toHaveCount(0);
});

test("FX-D2-1 on a phone a picked person opens the direct message with the composer focused", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedSidebar(page, "member");
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await list
    .getByRole("textbox", { name: "Search conversations", exact: true })
    .fill("Noah");
  await list
    .getByRole("region", { name: "People", exact: true })
    .getByRole("button", { name: "Noah Tan", exact: true })
    .click();
  await expect(page).toHaveURL(/conversation=/);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeFocused();
});

test("UF-C5.3 a guest's Find a conversation lists no people and sends no candidate read", async ({
  page,
}) => {
  const { server } = await seedSidebar(page, "guest");
  const roleCheck = page.waitForResponse((response) =>
    response.url().includes("/api/comms/capabilities/channel-creation"),
  );
  await page.goto("/comms");
  expect((await roleCheck).ok()).toBe(true);
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await list
    .getByRole("textbox", { name: "Search conversations", exact: true })
    .fill("Noah");
  await expect(
    list.getByText("No conversations match.", { exact: true }),
  ).toBeVisible();
  await expect(list.getByRole("region", { name: "People" })).toHaveCount(0);
  expect(server.candidateQueries).toEqual([]);
});

test("Comms Inbox groups authoritative unread counts and category mute preserves mentions until unmuted", async ({
  page,
}) => {
  await seedSidebar(page);
  await page.clock.setFixedTime(new Date("2026-10-19T12:00:00Z"));
  await page.goto("/comms?view=inbox");
  const inbox = page.getByRole("region", { name: "Inbox", exact: true });
  await expect(
    inbox.getByRole("button", { name: /^operations, 2 unread/ }),
  ).toHaveCount(1);
  await expect(
    inbox.getByRole("button", { name: /^deliveries, 1 unread, 1 mention/ }),
  ).toHaveCount(1);
  await openRowMenu(page, "Category actions: Planning");
  await page
    .getByRole("menuitem", { name: "Mute category", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "For 8 hours", exact: true })
    .click();
  const sidebar = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await expect(
    sidebar.getByRole("button", { name: /deliveries,.*muted/ }),
  ).toBeVisible();
  await expect(sidebar.getByLabel("1 mention", { exact: true })).toBeVisible();
  await openRowMenu(page, "Category actions: Service delivery");
  await page
    .getByRole("menuitem", { name: "Mute category", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Until turned back on", exact: true })
    .click();
  await expect(
    sidebar.getByRole("button", { name: /operations,.*muted/ }),
  ).toBeVisible();
  await expect(sidebar.getByLabel("2 unread", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(
    sidebar.getByRole("button", { name: /operations,.*muted/ }),
  ).toBeVisible();
  await openRowMenu(page, "Category actions: Service delivery");
  await page
    .getByRole("menuitem", { name: "Unmute category", exact: true })
    .click();
  await expect(sidebar.getByLabel("2 unread", { exact: true })).toBeVisible();
  await rowAction(page, "operations", "Mark read");
  await expect(
    inbox.getByRole("button", { name: /^operations(,|$)/ }),
  ).toHaveCount(0);
  await rowAction(page, "operations", "Mark unread");
  await expect(
    inbox.getByRole("button", { name: /operations, marked unread/ }),
  ).toBeVisible();
});

test("Comms starts a group from visible people, keeps the actor, and persists category order", async ({
  page,
}) => {
  await seedSidebar(page);
  await page.goto("/comms");
  await page
    .getByRole("button", { name: "Start direct message", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Start direct message",
    exact: true,
  });
  await dialog
    .getByRole("button", { name: "Group message", exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "Group name", exact: true })
    .fill("Dispatch planning");
  await expect(
    dialog.getByRole("button", { name: "Start conversation", exact: true }),
  ).toBeDisabled();
  const start = dialog.getByRole("button", {
    name: "Start conversation",
    exact: true,
  });
  // TASK-0061 rule 6: a blocked primary says why, as its description.
  await expect(start).toHaveAccessibleDescription(
    "Choose at least two other people.",
  );
  for (const name of ["Noah Tan", "Sofia Garcia"]) {
    await dialog
      .getByRole("combobox", { name: "Add person", exact: true })
      .click();
    await page
      .getByRole("combobox", { name: "Search add person", exact: true })
      .fill(name);
    await page.getByRole("option", { name, exact: true }).click();
  }
  await expect(start).not.toHaveAccessibleDescription(
    "Choose at least two other people.",
  );
  // TASK-0061 rule 4: while the create request runs, the button says it is
  // busy in place and keeps the keyboard focus.
  const create = heldResponse();
  await page.route(
    (url) => url.pathname.endsWith("/api/comms/groups"),
    async (route) => {
      if (route.request().method() === "POST") {
        create.enter();
        await create.released;
      }
      await route.fallback();
    },
  );
  await start.click();
  await create.entered;
  const starting = dialog.getByRole("button", {
    name: "Starting…",
    exact: true,
  });
  await expect(starting).toHaveAttribute("aria-busy", "true");
  await expect(starting).toBeDisabled();
  await expect(starting).toBeFocused();
  create.release();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Dispatch planning", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Members", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Members 3", exact: true }),
  ).toBeVisible();
  await openRowMenu(page, "Category actions: Planning");
  await page
    .getByRole("menuitem", { name: "Move category up", exact: true })
    .click();
  const categories = page
    .getByRole("complementary", { name: "Conversations", exact: true })
    .getByRole("button", { name: /^(Planning|Service delivery).*Operations/ });
  // The move saves over HTTP; reload only after the saved order is shown.
  await expect(categories).toHaveText([/Planning/, /Service delivery/]);
  await page.reload();
  await expect(categories).toHaveText([/Planning/, /Service delivery/]);
  await expect(
    page.getByRole("heading", { name: "Dispatch planning", exact: true }),
  ).toBeVisible();
});

test("Comms Activity reads real stored notifications and removes a deleted source", async ({
  page,
}) => {
  await seedSidebar(page, "admin", true, undefined, { notifications: true });
  await page.goto("/comms");
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const activity = page.getByRole("region", { name: "Activity", exact: true });
  await activity
    .getByRole("button", { name: "Mention in deliveries", exact: true })
    .click();
  const message = page
    .getByRole("article")
    .filter({ hasText: "Planning tomorrow's deliveries" });
  await expect(message).toBeInViewport();
  await message.getByRole("button", { name: /^Message actions:/ }).click();
  await page
    .getByRole("menuitem", { name: "Delete message", exact: true })
    .click();
  await expect(
    page.getByText("Message removed", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  await expect(
    activity.getByText("No activity yet.", { exact: true }),
  ).toBeVisible();
});

test("Comms keeps a refused group draft and applies a newly admitted guest role", async ({
  page,
}) => {
  const { server } = await seedSidebar(page, "admin", true, "empty");
  await page.goto("/comms");
  await page
    .getByRole("button", { name: "Start direct message", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Start direct message",
    exact: true,
  });
  await dialog
    .getByRole("button", { name: "Group message", exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "Group name", exact: true })
    .fill("Keep this group draft");
  for (const name of ["Noah Tan", "Sofia Garcia"]) {
    await dialog
      .getByRole("combobox", { name: "Add person", exact: true })
      .click();
    await page
      .getByRole("combobox", { name: "Search add person", exact: true })
      .fill(name);
    await page.getByRole("option", { name, exact: true }).click();
  }
  // An administrator can choose these people without shared conversations.
  // Fresh member admission removes that eligibility while preserving the draft;
  // the search-first picker keeps the names it showed at selection.
  await signedInAs(page, { id: userId, role: "member" });
  server.setRole("member");
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  await expect(
    dialog.getByRole("button", { name: /^Remove (Noah Tan|Sofia Garcia)$/ }),
  ).toHaveCount(2);
  await dialog
    .getByRole("button", { name: "Start conversation", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(
    dialog.getByRole("textbox", { name: "Group name", exact: true }),
  ).toHaveValue("Keep this group draft");
  await expect(
    dialog.getByRole("button", { name: /^Remove (Noah Tan|Sofia Garcia)$/ }),
  ).toHaveCount(2);
  await expect(
    page.getByRole("heading", { name: "Keep this group draft", exact: true }),
  ).toHaveCount(0);
  await signedInAs(page, { id: userId, role: "admin" });
  server.setRole("admin");
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  await expect(
    dialog.getByRole("button", { name: "Remove Noah Tan", exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Remove Sofia Garcia", exact: true }),
  ).toBeVisible();
  // A guest admission while the dialog is open refuses the draft in place.
  await signedInAs(page, { id: userId, role: "guest" });
  server.setRole("guest");
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  await expect(
    dialog.getByText("Guests cannot start conversations.", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Start conversation", exact: true }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  // After a reload the guest is never offered the dialog again.
  await page.reload();
  await expect(
    page.getByRole("region", { name: "No conversations yet", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start direct message", exact: true }),
  ).toHaveCount(0);
});

test("Comms guest cannot create a group and the channel browser has useful no-match state", async ({
  page,
}) => {
  await seedSidebar(page, "guest");
  // The start actions wait for the role check, so absence counts only after it.
  const roleCheck = page.waitForResponse((response) =>
    response.url().includes("/api/comms/capabilities/channel-creation"),
  );
  await page.goto("/comms");
  expect((await roleCheck).ok()).toBe(true);
  await expect(
    page.getByRole("button", { name: /^operations,/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start direct message", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Browse or create a channel", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Browse channels", exact: true })
    .click();
  const browser = page.getByRole("region", {
    name: "Browse channels",
    exact: true,
  });
  await browser
    .getByRole("textbox", { name: "Find a channel", exact: true })
    .fill("does-not-exist");
  await expect(
    browser.getByText("No channels match.", { exact: true }),
  ).toBeVisible();
});

test("connection strip takes no height while live and shows a 32px bar for problems and refreshes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { server } = await seedSidebar(page);
  await page.goto("/comms");
  const status = page.getByRole("status", {
    name: "Conversation connection",
    exact: true,
  });
  await expect(status.getByText("Live", { exact: true })).toBeVisible();
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  const livePosition = await status.evaluate(
    (node) => getComputedStyle(node).position,
  );
  expect(livePosition).toBe("absolute");
  expect((await status.boundingBox())!.height).toBeLessThanOrEqual(1);
  const frameTop = (await list
    .locator("xpath=ancestor::div[contains(@class,'slim-ui')][1]")
    .boundingBox())!.y;
  expect(Math.round((await list.boundingBox())!.y)).toBe(Math.round(frameTop));

  let holdRefresh: ReturnType<typeof heldResponse> | null = heldResponse();
  let failBootstrap = false;
  await page.route("**/api/comms/bootstrap**", async (route) => {
    if (failBootstrap)
      return route.fulfill({
        status: 500,
        headers: answeredHeaders,
        json: { detail: "Unavailable" },
      });
    if (holdRefresh) {
      holdRefresh.enter();
      await holdRefresh.released;
    }
    await route.fallback();
  });
  server.publishAuthorizationChange("structure");
  await holdRefresh.entered;
  const refreshing = page.getByText("Refreshing conversations…", {
    exact: true,
  });
  // A background repair keeps the frame still and shows no notice.
  await expect(refreshing).toHaveCount(0);
  expect(Math.round((await list.boundingBox())!.y)).toBe(Math.round(frameTop));
  const settled = page.waitForResponse((response) =>
    response.url().includes("/api/comms/bootstrap"),
  );
  holdRefresh.release();
  holdRefresh = null;
  await settled;

  failBootstrap = true;
  server.publishAuthorizationChange("structure");
  await expect(status.getByText("Offline", { exact: true })).toBeVisible();
  await expect(
    status.getByRole("button", { name: "Try again", exact: true }),
  ).toBeVisible();
  expect(
    await status.evaluate((node) => getComputedStyle(node).position),
  ).not.toBe("absolute");
  expect(Math.round((await status.boundingBox())!.height)).toBe(32);
  expect(Math.round((await list.boundingBox())!.y)).toBeGreaterThanOrEqual(
    Math.round(frameTop) + 32,
  );
});

test("a person-started Try again shows the 32px refresh line in flow without the error band", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedSidebar(page);
  let lastRead = Date.now();
  page.on("request", (request) => {
    if (request.url().includes("/api/comms/")) lastRead = Date.now();
  });
  let fail = true;
  let hold: ReturnType<typeof heldResponse> | null = null;
  await page.route("**/api/comms/threads?**", async (route) => {
    if (fail)
      return route.fulfill({
        status: 500,
        headers: answeredHeaders,
        json: { detail: "Unavailable" },
      });
    if (hold) {
      hold.enter();
      await hold.released;
    }
    await route.fallback();
  });
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  const frameTop = Math.round(
    (await list
      .locator("xpath=ancestor::div[contains(@class,'slim-ui')][1]")
      .boundingBox())!.y,
  );
  const band = page
    .getByRole("alert")
    .filter({ hasText: "Showing the last saved conversations." })
    .locator("..");
  await expect(band).toBeVisible();
  // The live connection reads everything again when it opens. Wait for the end
  // of that, or it replaces the read that the button starts.
  await expect.poll(() => Date.now() - lastRead).toBeGreaterThan(1_000);
  fail = false;
  hold = heldResponse();
  await band
    .getByRole("button", { name: "Try again", exact: true })
    .evaluate((button) => (button as HTMLButtonElement).click());
  await hold.entered;
  const refreshing = page.getByText("Refreshing conversations…", {
    exact: true,
  });
  await expect(refreshing).toBeVisible();
  expect(
    await refreshing.evaluate((node) => getComputedStyle(node).position),
  ).not.toBe("absolute");
  expect(Math.round((await refreshing.boundingBox())!.height)).toBe(32);
  await expect(band).toHaveCount(0);
  expect(Math.round((await list.boundingBox())!.y)).toBeGreaterThanOrEqual(
    frameTop + 32,
  );
  hold.release();
  hold = null;
  await expect(refreshing).toBeHidden();
  await expect(band).toHaveCount(0);
});

test("Control+K focuses Find, opens submitted message search, and restores prior focus on Escape", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const ids = await seedSidebar(page, "member");
  const searches: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/comms/search?"))
      searches.push(new URL(request.url()).search);
  });
  await page.goto(`/comms?conversation=${ids.channel}`);
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  // The box is disabled, and takes no focus, until the access is loaded.
  await expect(composer).toBeEnabled();
  await composer.focus();
  await page.keyboard.press("Control+k");
  const find = page.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await expect(find).toBeFocused();
  await expect(find).toHaveAttribute("placeholder", "Find");
  await find.fill("deliver");
  await page.keyboard.press("Control+k");
  expect(
    await find.evaluate((node) =>
      node instanceof HTMLInputElement
        ? node.value.slice(node.selectionStart ?? 0, node.selectionEnd ?? 0)
        : "",
    ),
  ).toBe("deliver");
  const searchMessages = page.getByRole("button", {
    name: "Search messages for “deliver”",
    exact: true,
  });
  await expect(searchMessages).toBeVisible();
  const [searchResponse] = await Promise.all([
    page.waitForResponse((response) =>
      response.url().includes("/api/comms/search?"),
    ),
    searchMessages.click(),
  ]);
  expect(searchResponse.ok()).toBe(true);
  const dialog = page.getByRole("dialog", {
    name: "Search messages",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("textbox", { name: "What", exact: true }),
  ).toHaveValue("deliver");
  expect(searches.some((search) => search.includes("q=deliver"))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(find).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(find).toHaveValue("");
  await expect(find).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(composer).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/comms?conversation=${ids.channel}`);
  const phoneComposer = page.getByRole("textbox", {
    name: "Message",
    exact: true,
  });
  await expect(phoneComposer).toBeEnabled();
  await phoneComposer.focus();
  await page.keyboard.press("Control+k");
  await expect(find).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(new RegExp(`conversation=${ids.channel}`));
  await expect(phoneComposer).toBeFocused();
});

test("nav rows and Browse channels entry stay slim at 1440px and accessible across widths", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedSidebar(page, "admin", true, undefined, { emptyCategory: true });
  await page.goto("/comms");
  const nav = page.getByRole("navigation", {
    name: "OpenComms views",
    exact: true,
  });
  const navButtons = nav.getByRole("button");
  await expect(navButtons).toHaveText(["Inbox", "Threads", "Activity"]);
  for (const name of ["Inbox", "Threads", "Activity"]) {
    const box = await nav
      .getByRole("button", { name, exact: true })
      .boundingBox();
    expect(Math.round(box!.height), name).toBe(32);
  }
  await page
    .getByRole("button", { name: "Browse or create a channel", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Browse channels", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Browse channels", exact: true }),
  ).toBeVisible();

  await page.goto("/comms");
  await page
    .getByRole("button", { name: "OpenComms menu", exact: true })
    .first()
    .click();
  const menu = page.getByRole("menu", { name: "OpenComms menu" });
  expect(
    Math.round(
      await menu.evaluate((node) => (node as HTMLElement).offsetWidth),
    ),
  ).toBe(240);
  await expect(
    menu.getByRole("menuitem", { name: "Browse threads", exact: true }),
  ).toHaveCount(0);
  await menu
    .getByRole("menuitem", { name: "Browse channels", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Browse channels", exact: true }),
  ).toBeVisible();
});

test("list pages use a 48px back header and 40px hairline rows at 1440px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedSidebar(page, "admin", true, undefined, { notifications: true });
  const pages = [
    { view: "inbox", region: "Inbox", row: /^operations/ },
    { view: "activity", region: "Activity", row: /^Mention in deliveries$/ },
    { view: "threads", region: "Threads", row: /Morning handover/ },
    { view: "browse", region: "Browse channels", row: /^operations$/ },
  ] as const;
  for (const entry of pages) {
    await page.goto(`/comms?view=${entry.view}`);
    const region = page.getByRole("region", {
      name: entry.region,
      exact: true,
    });
    const row = region.getByRole("button", { name: entry.row });
    await expect(row).toBeVisible();
    expect(
      Math.round((await region.locator("header").boundingBox())!.height),
      entry.region,
    ).toBe(48);
    const back = region.getByRole("button", {
      name: "Back to conversation",
      exact: true,
    });
    await expect(back).toBeVisible();
    expect(Math.round((await back.boundingBox())!.width), entry.region).toBe(
      32,
    );
    expect(Math.round((await back.boundingBox())!.height), entry.region).toBe(
      32,
    );
    expect(Math.round((await row.boundingBox())!.height), entry.region).toBe(
      40,
    );
    if (entry.view === "threads")
      expect(
        Math.round(
          (await region
            .getByRole("button", { name: "Active", exact: true })
            .boundingBox())!.height,
        ),
      ).toBe(28);
    expect(await countUnnamedControls(region), entry.region).toBe(0);
    await expectNoHorizontalScroll(page);
  }
});

test("list pages keep 44px rows and controls with no sideways scroll at 1024px and 390px", async ({
  page,
}) => {
  await seedSidebar(page, "admin", true, undefined, { notifications: true });
  const pages = [
    { view: "inbox", region: "Inbox", row: /^operations/ },
    { view: "activity", region: "Activity", row: /^Mention in deliveries$/ },
    { view: "threads", region: "Threads", row: /Morning handover/ },
    { view: "browse", region: "Browse channels", row: /^operations$/ },
  ] as const;
  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const entry of pages) {
      await page.goto(`/comms?view=${entry.view}`);
      const region = page.getByRole("region", {
        name: entry.region,
        exact: true,
      });
      const row = region.getByRole("button", { name: entry.row });
      await expect(row).toBeVisible();
      expect(
        Math.round((await region.locator("header").boundingBox())!.height),
        `${entry.region} ${width}px`,
      ).toBe(48);
      const back = region.getByRole("button", {
        name: "Back to conversation",
        exact: true,
      });
      expect(
        Math.round((await back.boundingBox())!.width),
        `${entry.region} ${width}px`,
      ).toBe(44);
      expect(
        Math.round((await back.boundingBox())!.height),
        `${entry.region} ${width}px`,
      ).toBe(44);
      expect(
        Math.round((await row.boundingBox())!.height),
        `${entry.region} ${width}px`,
      ).toBe(44);
      if (entry.view === "threads")
        for (const name of ["Active", "Resolved"])
          expect(
            Math.round(
              (await region
                .getByRole("button", { name, exact: true })
                .boundingBox())!.height,
            ),
            `${entry.region} ${width}px ${name}`,
          ).toBe(44);
      expect(
        await countUnnamedControls(region),
        `${entry.region} ${width}px`,
      ).toBe(0);
      await expectNoHorizontalScroll(page);
    }
  }
});

test("Browse channels shows scope and topic and restores a hidden channel to the sidebar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const ids = await seedSidebar(page, "admin");
  await ids.server.runtime.client.updateMemberPreferences(ids.second, {
    hidden: true,
  });
  await page.goto("/comms?view=browse");
  const browser = page.getByRole("region", {
    name: "Browse channels",
    exact: true,
  });
  const operations = browser.getByRole("button", {
    name: "operations",
    exact: true,
  });
  await expect(operations).toBeVisible();
  await expect(operations).toContainText("Department · Operations");
  await expect(operations).toContainText(
    "Daily coordination, handovers, and field updates.",
  );
  await expect(operations).toHaveAccessibleDescription(
    "Department · Operations Daily coordination, handovers, and field updates.",
  );
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await expect(
    list.getByRole("button", { name: /^deliveries(,|$)/ }),
  ).toHaveCount(0);
  const show = browser.getByRole("button", {
    name: "Show in sidebar",
    exact: true,
  });
  await expect(show).toBeVisible();
  await show.click();
  await expect(show).toHaveCount(0);
  await expect(
    list.getByRole("button", { name: /^deliveries(,|$)/ }),
  ).toBeVisible();
});

test("Start direct message uses a segmented pill and slim people rows", async ({
  page,
}) => {
  await seedSidebar(page, "admin");
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto("/comms");
    await page
      .getByRole("button", { name: "Start direct message", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Start direct message",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.locator('[data-slot="toggle-group"][data-variant="segmented"]'),
    ).toBeVisible();
    const direct = dialog.getByRole("button", {
      name: "Direct message",
      exact: true,
    });
    const group = dialog.getByRole("button", {
      name: "Group message",
      exact: true,
    });
    await expect(direct).toHaveAttribute("aria-pressed", "true");
    await expect(group).toHaveAttribute("aria-pressed", "false");
    expect(Math.round((await direct.boundingBox())!.height)).toBe(
      width === 1440 ? 28 : 44,
    );
    expect(Math.round((await group.boundingBox())!.height)).toBe(
      width === 1440 ? 28 : 44,
    );
    await group.click();
    await expect(group).toHaveAttribute("aria-pressed", "true");
    await expect(direct).toHaveAttribute("aria-pressed", "false");
    const person = dialog.getByRole("combobox", {
      name: "Add person",
      exact: true,
    });
    await expect(person).toBeVisible();
    expect(Math.round((await person.boundingBox())!.height)).toBe(
      width === 1440 ? 32 : 44,
    );
    await person.click();
    await page
      .getByRole("combobox", { name: "Search add person", exact: true })
      .fill("Noah Tan");
    const option = page.getByRole("option", {
      name: "Noah Tan",
      exact: true,
    });
    await expect(option).toBeVisible();
    expect(
      await option.evaluate((node) => (node as HTMLElement).offsetHeight),
    ).toBe(width === 1440 ? 32 : 44);
    expect(
      await countUnnamedControls(dialog),
      `unnamed direct controls at ${width}px`,
    ).toBe(0);
    await expectNoHorizontalScroll(page);
  }
});

test("collapsed categories keep unread and active channels visible and empty sections hide by role", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const ids = await seedSidebar(page, "member", true, undefined, {
    emptyCategory: true,
  });
  await page.goto(`/comms?conversation=${ids.channel}`);
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await expect(list.getByRole("region", { name: "Starred" })).toHaveCount(0);
  for (const hint of [
    "Star conversations to find them here.",
    "No channels here.",
    "Start a direct or group conversation.",
  ])
    await expect(list.getByText(hint, { exact: true })).toHaveCount(0);
  await expect(
    list.getByRole("button", { name: "Category actions: Yard empty" }),
  ).toHaveCount(0);

  await rowAction(page, "operations", "Mark read");
  const ops = list.getByRole("button", { name: /^operations(,|$)/ });
  await expect(ops).toBeVisible();
  await list
    .getByRole("button", { name: /^Service delivery/ })
    .first()
    .click();
  await expect(ops).toBeVisible();
  await list.getByRole("button", { name: /^deliveries(,|$)/ }).click();
  await expect(ops).toBeHidden();

  const deliveries = list.getByRole("button", { name: /^deliveries(,|$)/ });
  await list
    .getByRole("button", { name: /^Planning/ })
    .first()
    .click();
  await expect(deliveries).toBeVisible();
  // The reload below must not cut off the save.
  await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        /\/conversations\/[^/]+\/preferences$/.test(response.url()),
    ),
    rowAction(page, "deliveries", "Mark unread"),
  ]);
  await page.goto(`/comms?conversation=${ids.channel}`);
  await expect(deliveries).toBeVisible();
});

test("sidebar rows are 32px with hover/focus actions, 9-item menu, and no sideways scroll at 1440, 1024, and 390", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedSidebar(page, "admin", true, undefined, { emptyCategory: true });
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await expect(
    list.getByRole("button", { name: "Category actions: Yard empty" }),
  ).toBeVisible();
  await expect(
    list.getByText("No channels here.", { exact: true }),
  ).toHaveCount(0);

  const ops = list.getByRole("button", { name: /^operations(,|$)/ });
  const followed = list
    .getByRole("list", { name: "Records you follow", exact: true })
    .getByRole("button", { name: /^Riverside service visit/ });
  expect(Math.round((await ops.boundingBox())!.height)).toBe(32);
  expect(Math.round((await followed.boundingBox())!.height)).toBe(32);

  const more = list.getByRole("button", {
    name: "Channel actions: operations",
    exact: true,
  });
  const badge = ops.locator('[aria-label$="unread"]');
  await expect(badge).toHaveCount(1);
  expect(await more.evaluate((node) => getComputedStyle(node).opacity)).toBe(
    "0",
  );
  expect(
    await more.evaluate((node) => getComputedStyle(node).pointerEvents),
  ).toBe("none");
  await ops.hover();
  await expect(more).toHaveCSS("opacity", "1");
  await expect(more).toHaveCSS("pointer-events", "auto");
  await expect(badge).toHaveCSS("visibility", "hidden");
  await page.mouse.move(0, 0);
  await more.focus();
  await expect(more).toHaveCSS("opacity", "1");
  await page.keyboard.press("Shift+F10");
  const menu = page.getByRole("menu", {
    name: "Channel actions: operations",
    exact: true,
  });
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveCount(9);
  await expect(items.last()).toHaveText("Archive channel");
  await menu
    .getByRole("menuitem", { name: "Mute channel", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "For 1 hour", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "For 8 hours", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Until tomorrow", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Until turned back on", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();

  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await expectNoHorizontalScroll(page);
    if (width === 390) {
      await expect(more).toHaveCSS("opacity", "1");
      await expect(more).toHaveCSS("pointer-events", "auto");
    }
    const unnamed = await list
      .locator("button, input")
      .evaluateAll(
        (nodes) =>
          nodes
            .filter((node) => node.getClientRects().length > 0)
            .filter(
              (node) =>
                !(node.getAttribute("aria-label") || node.textContent?.trim()),
            ).length,
      );
    expect(unnamed, `unnamed controls at ${width}px`).toBe(0);
  }
});

test("Find opens one submitted search and keeps focus while typing until the next submit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const ids = await seedSidebar(page, "member");
  const searches: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/comms/search" && url.searchParams.get("q"))
      searches.push(url.search);
  });
  await page.goto(`/comms?conversation=${ids.channel}`);
  await page
    .getByRole("textbox", { name: "Search conversations", exact: true })
    .fill("deliver");
  const [first] = await Promise.all([
    page.waitForResponse((response) =>
      response.url().includes("/api/comms/search?"),
    ),
    page
      .getByRole("button", {
        name: "Search messages for “deliver”",
        exact: true,
      })
      .click(),
  ]);
  expect(first.ok()).toBe(true);
  const dialog = page.getByRole("dialog", {
    name: "Search messages",
    exact: true,
  });
  const what = dialog.getByRole("textbox", { name: "What", exact: true });
  await expect(what).toHaveValue("deliver");
  await expect(what).toBeFocused();
  expect(searches).toHaveLength(1);
  await page.keyboard.type("ing");
  await expect(what).toHaveValue("delivering");
  await expect(what).toBeFocused();
  expect(searches).toHaveLength(1);
  await Promise.all([
    page.waitForResponse((response) =>
      response.url().includes("/api/comms/search?"),
    ),
    dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click(),
  ]);
  expect(searches).toHaveLength(2);
  expect(searches[1]).toContain("q=delivering");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  const [reopened] = await Promise.all([
    page.waitForResponse((response) =>
      response.url().includes("/api/comms/search?"),
    ),
    page
      .getByRole("button", {
        name: "Search messages for “deliver”",
        exact: true,
      })
      .click(),
  ]);
  expect(reopened.ok()).toBe(true);
  await expect(dialog).toBeVisible();
  const reopenedWhat = dialog.getByRole("textbox", {
    name: "What",
    exact: true,
  });
  await expect(reopenedWhat).toHaveValue("deliver");
  await expect(reopenedWhat).toBeFocused();
  expect(searches).toHaveLength(3);
});

test("Search messages from Find starts with all conversations and shows a match in another conversation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const ids = await seedSidebar(page, "member");
  const searches: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/comms/search" && url.searchParams.get("q"))
      searches.push(url.search);
  });
  await page.goto(`/comms?conversation=${ids.channel}`);
  await page
    .getByRole("textbox", { name: "Search conversations", exact: true })
    .fill("deliveries");
  const [response] = await Promise.all([
    page.waitForResponse((answer) =>
      answer.url().includes("/api/comms/search?"),
    ),
    page
      .getByRole("button", {
        name: "Search messages for “deliveries”",
        exact: true,
      })
      .click(),
  ]);
  expect(response.ok()).toBe(true);
  const dialog = page.getByRole("dialog", {
    name: "Search messages",
    exact: true,
  });
  await expect(dialog.getByLabel("Where", { exact: true })).toHaveValue("all");
  await expect(
    dialog.getByRole("button", {
      name: /Open message from .* in deliveries/,
    }),
  ).toBeVisible();
  expect(searches[0]).not.toContain("in=");
});

test("Search messages from Find starts with all conversations when no conversation is open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedSidebar(page, "member");
  await page.goto("/comms?view=inbox");
  await page
    .getByRole("textbox", { name: "Search conversations", exact: true })
    .fill("deliveries");
  const [response] = await Promise.all([
    page.waitForResponse((answer) =>
      answer.url().includes("/api/comms/search?"),
    ),
    page
      .getByRole("button", {
        name: "Search messages for “deliveries”",
        exact: true,
      })
      .click(),
  ]);
  expect(response.ok()).toBe(true);
  const dialog = page.getByRole("dialog", {
    name: "Search messages",
    exact: true,
  });
  await expect(dialog.getByLabel("Where", { exact: true })).toHaveValue("all");
  await expect(
    dialog.getByRole("button", {
      name: /Open message from .* in deliveries/,
    }),
  ).toBeVisible();
});

test("People rows under Find are 32px on desktop and 44px below 1280px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedSidebar(page, "member");
  await page.goto("/comms");
  await page
    .getByRole("textbox", { name: "Search conversations", exact: true })
    .fill("Noah");
  const noah = page
    .getByRole("region", { name: "People", exact: true })
    .getByRole("button", { name: "Noah Tan", exact: true });
  await expect(noah).toBeVisible();
  expect(Math.round((await noah.boundingBox())!.height)).toBe(32);
  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await expect(noah).toBeVisible();
    expect(Math.round((await noah.boundingBox())!.height), `${width}px`).toBe(
      44,
    );
  }
});

test("a background read keeps the frame still without a refresh notice", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { server } = await seedSidebar(page);
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  const top = Math.round((await list.boundingBox())!.y);
  const gate = heldResponse();
  await page.route("**/api/comms/threads?**", async (route) => {
    gate.enter();
    await gate.released;
    await route.fallback();
  });
  server.publishAuthorizationChange("structure");
  await gate.entered;
  await expect(
    page.getByText("Refreshing conversations…", { exact: true }),
  ).toHaveCount(0);
  expect(Math.round((await list.boundingBox())!.y)).toBe(top);
  const settled = page.waitForResponse((response) =>
    response.url().includes("/api/comms/threads?"),
  );
  gate.release();
  await settled;
});

test("a live event keeps the frame still without a refresh notice", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const ids = await seedSidebar(page);
  await page.goto(`/comms?conversation=${ids.channel}`);
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  const top = Math.round((await list.boundingBox())!.y);
  const people = Object.values(ids.server.snapshot().people);
  const author = people.find((person) => person.display_name === "Noah Tan")!;
  await ids.server.runtime.controls
    .clientFor(author.user_id)
    .sendMessage(ids.channel, {
      client_key: crypto.randomUUID(),
      body: "A live event keeps the frame still",
      attachment_ids: [],
      record_ids: [],
      mention_user_ids: [],
      mentions_channel: false,
      mentions_here: false,
      reply_to_id: null,
    });
  await expect(
    page.getByText("A live event keeps the frame still", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Refreshing conversations…", { exact: true }),
  ).toHaveCount(0);
  expect(Math.round((await list.boundingBox())!.y)).toBe(top);
});

test("on a phone a pick or a view change ends Find and shows the conversation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const ids = await seedSidebar(page, "member");
  await page.goto(`/comms?conversation=${ids.channel}`);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  await page.getByRole("textbox", { name: "Message", exact: true }).focus();
  await page.keyboard.press("Control+k");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await expect(list).toBeVisible();
  await list.getByRole("button", { name: /^deliveries(,|$)/ }).click();
  await expect(page).toHaveURL(new RegExp(`conversation=${ids.second}`));
  await expect(list).toBeHidden();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Conversations", exact: true }),
  ).toBeFocused();
  // The conversation that is already open: the address stays the same.
  await page.keyboard.press("Control+k");
  await list.getByRole("button", { name: /^deliveries(,|$)/ }).click();
  await expect(
    page.getByRole("button", { name: "Conversations", exact: true }),
  ).toBeFocused();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  await page.getByRole("textbox", { name: "Message", exact: true }).focus();
  await page.keyboard.press("Control+k");
  await expect(list).toBeVisible();
  await list
    .getByRole("navigation", { name: "OpenComms views", exact: true })
    .getByRole("button", { name: "Inbox", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Inbox", exact: true }),
  ).toBeVisible();
  await expect(list).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Back to conversation", exact: true }),
  ).toBeFocused();
});

test("picking another conversation clears the Find return target and pending focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const ids = await seedSidebar(page, "member");
  await page.goto(`/comms?conversation=${ids.channel}`);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  await page.getByRole("textbox", { name: "Message", exact: true }).focus();
  await page.keyboard.press("Control+k");
  const find = page.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await expect(find).toBeFocused();
  await page
    .getByRole("complementary", { name: "Conversations", exact: true })
    .getByRole("button", { name: /^deliveries(,|$)/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`conversation=${ids.second}`));
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).not.toBeFocused();
  await find.focus();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(new RegExp(`conversation=${ids.second}`));
  await expect(find).toBeFocused();
  await page.getByRole("button", { name: /^operations(,|$)/ }).click();
  await expect(page).toHaveURL(new RegExp(`conversation=${ids.channel}`));
  const shellSearch = page.getByRole("button", {
    name: "Search workspace",
    exact: true,
  });
  await shellSearch.focus();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(shellSearch).toBeFocused();
});

test("a pending Find focus wait stops when focus moves elsewhere", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const ids = await seedSidebar(page, "member");
  await page.goto(`/comms?conversation=${ids.channel}`);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  await page.evaluate(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "k",
        code: "KeyK",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    (
      document.querySelector(
        'button[aria-label="Search workspace"]',
      ) as HTMLElement
    ).focus();
  });
  const find = page.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await expect(find).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Search workspace", exact: true }),
  ).toBeFocused();
});

test("Control+K does nothing while a confirmation is open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedSidebar(page);
  await page.goto("/comms");
  await openRowMenu(page, "Channel actions: operations");
  await page
    .getByRole("menuitem", { name: "Archive channel", exact: true })
    .click();
  const confirm = page.getByRole("alertdialog", {
    name: "Archive channel?",
  });
  await expect(confirm).toBeVisible();
  await page.evaluate(() => {
    window.addEventListener(
      "keydown",
      (event) => {
        Reflect.set(window, "__commsFindPrevented", event.defaultPrevented);
      },
      { once: true },
    );
  });
  await page.keyboard.press("Control+k");
  expect(
    await page.evaluate(() => Reflect.get(window, "__commsFindPrevented")),
  ).toBe(false);
  await expect(confirm).toBeVisible();
  expect(
    await page.evaluate(
      () => document.activeElement?.closest('[role="alertdialog"]') !== null,
    ),
  ).toBe(true);
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("empty categories stay for a department manager", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const ids = await seedSidebar(page, "member", true, undefined, {
    emptyCategory: true,
    manageDepartment: true,
  });
  await page.goto(`/comms?conversation=${ids.channel}`);
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await expect(
    list.getByRole("button", {
      name: "Category actions: Yard empty",
      exact: true,
    }),
  ).toBeVisible();
});

test("a muted empty category stays visible for a member", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedSidebar(page, "member");
  await page.goto("/comms");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await openRowMenu(page, "Category actions: Planning");
  await page
    .getByRole("menuitem", { name: "Mute category", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Until turned back on", exact: true })
    .click();
  await rowAction(page, "deliveries", "Add to favorites");
  await expect(
    list.getByRole("button", { name: /^deliveries(,|$)/ }),
  ).toHaveCount(1);
  await expect(
    list.getByRole("button", {
      name: "Category actions: Planning",
      exact: true,
    }),
  ).toBeVisible();
});

test("row actions that do not open a dialog return focus to the row menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedSidebar(page);
  await page.goto("/comms");
  const menuButton = page.getByRole("button", {
    name: "Channel actions: operations",
    exact: true,
  });
  await openRowMenu(page, "Channel actions: operations");
  await page
    .getByRole("menuitem", { name: "Mute channel", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "For 1 hour", exact: true }).click();
  await expect(
    page.getByRole("menu", {
      name: "Channel actions: operations",
      exact: true,
    }),
  ).toBeHidden();
  await expect(menuButton).toBeFocused();

  await openRowMenu(page, "Channel actions: operations");
  await page
    .getByRole("menuitem", { name: "Archive channel", exact: true })
    .click();
  const confirm = page.getByRole("alertdialog", {
    name: "Archive channel?",
  });
  await confirm
    .getByRole("button", { name: "Archive channel", exact: true })
    .click();
  await expect(
    page.getByText("#operations archived.", { exact: true }),
  ).toBeVisible();
  await openRowMenu(page, "Channel actions: operations");
  await page
    .getByRole("menuitem", { name: "Restore channel", exact: true })
    .click();
  await expect(
    page.getByRole("menu", {
      name: "Channel actions: operations",
      exact: true,
    }),
  ).toBeHidden();
  await expect(menuButton).toBeFocused();
});

test("New channel and New category from the plus menu return focus to its button", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedSidebar(page);
  await page.goto("/comms");
  const plus = page.getByRole("button", {
    name: "Browse or create a channel",
    exact: true,
  });
  await plus.click();
  await page
    .getByRole("menuitem", { name: "New channel", exact: true })
    .click();
  const channelDialog = page.getByRole("dialog", {
    name: "Create channel",
    exact: true,
  });
  await expect(channelDialog).toBeVisible();
  await channelDialog
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect(channelDialog).toBeHidden();
  await expect(plus).toBeFocused();
  await plus.click();
  await page
    .getByRole("menuitem", { name: "New category", exact: true })
    .click();
  const categoryDialog = page.getByRole("dialog", {
    name: "Create category",
    exact: true,
  });
  await expect(categoryDialog).toBeVisible();
  await categoryDialog
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect(categoryDialog).toBeHidden();
  await expect(plus).toBeFocused();
});

test("Find leaves room for its shortcut hint and open rows hide their marks", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedSidebar(page);
  await page.goto("/comms?view=inbox");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  const input = list.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  const kbd = list.locator("kbd").first();
  await expect(kbd).toBeVisible();
  const inputBox = (await input.boundingBox())!;
  const kbdBox = (await kbd.boundingBox())!;
  const paddingRight = await input.evaluate((node) =>
    Number.parseFloat(getComputedStyle(node).paddingRight),
  );
  expect(paddingRight).toBeGreaterThanOrEqual(48);
  expect(inputBox.x + inputBox.width - paddingRight).toBeLessThanOrEqual(
    kbdBox.x + 1,
  );

  const badge = page.locator(
    'aside[aria-label="Conversations"] span[aria-label$="unread"]',
  );
  await expect(badge).toBeVisible();
  const more = list.getByRole("button", {
    name: "Channel actions: operations",
    exact: true,
  });
  await more.focus();
  await page.keyboard.press("Shift+F10");
  await expect(
    page.getByRole("menu", {
      name: "Channel actions: operations",
      exact: true,
    }),
  ).toBeVisible();
  await expect(badge).toHaveCSS("visibility", "hidden");
  await page.keyboard.press("Escape");
});

test("the OpenComms menu truncates Count unavailable", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedSidebar(page);
  await page.route(
    (url) => url.pathname.endsWith("/removed-messages"),
    (route) =>
      route.fulfill({
        status: 500,
        headers: answeredHeaders,
        json: { detail: "Unavailable" },
      }),
  );
  await page.goto("/comms");
  await page
    .getByRole("button", { name: "OpenComms menu", exact: true })
    .first()
    .click();
  const menu = page.getByRole("menu", { name: "OpenComms menu" });
  const unavailable = menu.getByText("Count unavailable", { exact: true });
  await expect(unavailable).toBeVisible();
  await expect
    .poll(async () => Math.round((await menu.boundingBox())!.width))
    .toBe(240);
  const menuBox = (await menu.boundingBox())!;
  const spanBox = (await unavailable.boundingBox())!;
  expect(Math.round(menuBox.width)).toBe(240);
  expect(spanBox.x + spanBox.width).toBeLessThanOrEqual(
    menuBox.x + menuBox.width - 8 + 1,
  );
  expect(
    await unavailable.evaluate((node) => getComputedStyle(node).textOverflow),
  ).toBe("ellipsis");
});

test.describe("on a touch laptop", () => {
  test.use({ hasTouch: true, viewport: { width: 1440, height: 900 } });

  test("row actions and unread marks sit side by side", async ({ page }) => {
    await seedSidebar(page);
    await page.goto("/comms?view=inbox");
    const list = page.getByRole("complementary", {
      name: "Conversations",
      exact: true,
    });
    const row = list.getByRole("button", { name: /^operations,/ });
    const badge = row.locator('[aria-label$="unread"]');
    const more = list.getByRole("button", {
      name: "Channel actions: operations",
      exact: true,
    });
    await expect(more).toHaveCSS("opacity", "1");
    await expect(badge).toBeVisible();
    await expect(badge).toHaveCSS("visibility", "visible");
    const badgeBox = (await badge.boundingBox())!;
    const moreBox = (await more.boundingBox())!;
    expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(moreBox.x);
  });
});
