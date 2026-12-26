import { expect, test, expectNoHorizontalScroll } from "./helpers/test";
import {
  seedTimeline,
  timelineId,
  timelineServer,
} from "./helpers/comms-timeline-fixture";
import { installCommsWorld } from "./helpers/comms-world";
import { profilePreferences } from "./helpers/profile-api";
test("connection feedback delays reconnecting and recovers without losing a draft or bypassing a limit", async ({
  page,
}) => {
  await seedTimeline(page, 12);
  const server = timelineServer(page);
  // The long fake-clock journey exercises normal activity renewal as well.
  await page.route("**/api/auth/refresh", (route) =>
    route.fulfill({ status: 204 }),
  );
  await page.clock.install();
  await page.goto("/comms");
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  const status = page.getByRole("status", {
    name: "Conversation connection",
    exact: true,
  });
  await expect(status.getByText("Live", { exact: true })).toBeVisible();
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Keep through client recovery");
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  server.pauseJoins(true);
  server.dropConnections();
  await expect(status).toHaveAttribute("aria-busy", "true");
  await page.clock.runFor(2999);
  await expect(status.getByText("Reconnecting", { exact: true })).toHaveCount(
    0,
  );
  await page.clock.runFor(1);
  await expect(status.getByText("Reconnecting", { exact: true })).toBeVisible();
  await expect(status).toHaveAttribute("aria-busy", "false");
  await page.clock.resume();
  server.setTokenStatus(503);
  await page.clock.runFor(240_000);
  await expect(status.getByText("Reconnecting", { exact: true })).toBeVisible();
  server.setTokenStatus(200);
  server.pauseJoins(false);
  await page.clock.fastForward(60_000);
  await expect(status.getByText("Live", { exact: true })).toBeVisible();
  server.setTokenStatus(429, 3);
  await page.clock.fastForward(240_000);
  await expect(status).toContainText("Live updates paused in this tab");
  server.setTokenStatus(200);
  await status.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(status).toContainText("Live updates paused in this tab");
  await page.clock.runFor(3_000);
  await expect(status.getByText("Live", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toHaveValue("Keep through client recovery");
});

test("feed articles have a single roving target and Page keys traverse loaded sequence without taking over native arrows", async ({
  page,
}) => {
  await seedTimeline(page, 80);
  await page.goto("/comms");
  const feed = page.getByRole("feed", {
    name: "Conversation messages",
    exact: true,
  });
  const last = page.locator(`[id="${timelineId(80)}"]`);
  await expect(last).toHaveAccessibleName(/^Message 80:/);
  await expect(feed.locator('article[tabindex="0"]')).toHaveCount(1);
  const viewport = page.getByRole("region", { name: "Messages", exact: true });
  await viewport.hover();
  await page.mouse.wheel(0, -100000);
  // Reaching the top loads the older page, which moves the view off the top
  // again to keep the message that was there in place.
  const anchor = page.locator(`[id="${timelineId(31)}"]`);
  await expect(anchor).toHaveAttribute("aria-setsize", "80");
  await expect(anchor).toBeInViewport();
  await expect(feed.locator('article[tabindex="0"]')).toHaveCount(1);
  await page
    .getByRole("button", { name: "Jump to latest", exact: true })
    .click();
  await last.focus();
  await page.keyboard.press("PageUp");
  const previous = page.locator(`[id="${timelineId(79)}"]`);
  await expect(previous).toBeFocused();
  await expect(previous).toHaveAttribute("tabindex", "0");
  await page.keyboard.press("PageDown");
  await expect(last).toBeFocused();
  for (const key of ["ArrowUp", "ArrowDown", "Home", "End"]) {
    await page.keyboard.press(key);
    await expect(last).toBeFocused();
  }
  await expect(feed.locator('article[tabindex="0"]')).toHaveCount(1);
});

test("Comms custom shortcuts are shared and profile-gated without changing composer typing", async ({
  page,
}) => {
  const data = await seedTimeline(page, 8);
  const prefs = profilePreferences(data.owner.user_id);
  let enabled = false;
  await page.route(`**/api/users/${data.owner.user_id}/preferences`, (route) =>
    route.fulfill({
      json: {
        ...prefs,
        appearance: { ...prefs.appearance, keyboard_shortcuts: enabled },
      },
    }),
  );
  await page.goto("/comms");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Keep typing");
  await composer.press("Alt+f");
  await expect(composer).toBeFocused();
  enabled = true;
  await page.reload();
  await expect(composer).toHaveValue("Keep typing");
  await composer.press("Alt+f");
  const search = page.getByRole("dialog", {
    name: "Search messages",
    exact: true,
  });
  await expect(search).toBeVisible();
  await expect(
    search.getByRole("textbox", { name: "What", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await expect(composer).toBeFocused();
  await page.keyboard.press("Alt+n");
  await expect(composer).toBeFocused();
});

test("a personal shortcut on Ctrl+K wins over Find", async ({ page }) => {
  const data = await seedTimeline(page, 8);
  const prefs = profilePreferences(data.owner.user_id);
  await page.route(`**/api/users/${data.owner.user_id}/preferences`, (route) =>
    route.fulfill({
      json: {
        ...prefs,
        appearance: { ...prefs.appearance, keyboard_shortcuts: true },
      },
    }),
  );
  const { client } = timelineServer(page).runtime;
  const saved = await client.getPersonalPreferences();
  await client.setPersonalPreferences(
    {
      ...saved.data,
      shortcuts: { ...saved.data.shortcuts, search: "Ctrl+K" },
    },
    { if_match: saved.etag },
  );
  await page.goto("/comms");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(composer).toBeEnabled();
  await composer.press("Control+k");
  const search = page.getByRole("dialog", {
    name: "Search messages",
    exact: true,
  });
  await expect(search).toBeVisible();
  await expect(
    search.getByRole("textbox", { name: "What", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  // Command K keeps opening Find.
  await page.keyboard.press("Meta+k");
  await expect(
    page.getByRole("textbox", { name: "Search conversations", exact: true }),
  ).toBeFocused();
});

test("message announcements are throttled rather than repeated for a send burst", async ({
  page,
}) => {
  await seedTimeline(page, 8);
  await page.clock.install();
  await page.goto("/comms");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(composer).toBeEnabled();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  const live = page.getByRole("status", {
    name: "Message announcements",
    exact: true,
  });
  await composer.fill("First throttled send");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(composer).toHaveValue("");
  await expect(live).toHaveText("");
  await composer.fill("Second throttled send");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(composer).toHaveValue("");
  await page.clock.runFor(500);
  await expect(live).toContainText("Message sent");
});

test("phone conversation keeps Back title and Conversation menu with reachable controls in light and dark", async ({
  page,
}, testInfo) => {
  const data = await seedTimeline(page, 12, 12, false, false, false, {
    pinnedRecord: true,
  });
  await page.route(`**/api/users/${data.owner.user_id}/preferences`, (route) =>
    route.fulfill({
      json: { ...profilePreferences(data.owner.user_id), theme: "system" },
    }),
  );
  for (const width of [1440, 390])
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto(`/comms?conversation=${data.conversationId}`);
      const conversation = page.getByRole("region", {
        name: "Conversation",
        exact: true,
      });
      await expect(
        conversation.getByRole("textbox", { name: "Message", exact: true }),
      ).toBeEnabled();
      const pinned = conversation.getByRole("link", {
        name: /^Pinned record ·/,
      });
      await expect(pinned).toBeVisible();
      await expect(pinned).toHaveAttribute(
        "href",
        `/openview?record=${data.pinnedRecordId}`,
      );
      if (process.env.S13_CAPTURE)
        await page.screenshot({
          path: testInfo.outputPath(`header-${width}-${theme}.png`),
          animations: "disabled",
        });
      if (width === 390) {
        const header = conversation.locator("header").first();
        await expect(header.getByRole("button")).toHaveCount(3);
        await expect(
          header.getByRole("button", { name: "Conversations", exact: true }),
        ).toBeVisible();
        await expect(
          header.getByRole("button", { name: "Search messages", exact: true }),
        ).toBeVisible();
        await header
          .getByRole("button", { name: "Conversation menu", exact: true })
          .click();
        for (const name of [
          "Threads",
          "Pinned messages",
          "Members",
          "Channel settings",
          "OpenComms menu",
        ])
          await expect(
            page.getByRole("menuitem", { name, exact: true }),
          ).toBeVisible();
        await page.keyboard.press("Escape");
      }
      const sizes = await conversation
        .locator('button, input:not([type="hidden"]), textarea, a[href]')
        .evaluateAll((buttons) =>
          buttons
            .filter((button) => button.getClientRects().length)
            .map((button) => ({
              name: button.getAttribute("aria-label") ?? button.textContent,
              width: button.getBoundingClientRect().width,
              height: button.getBoundingClientRect().height,
            })),
        );
      for (const size of sizes) {
        expect(size.width, size.name ?? "control").toBeGreaterThanOrEqual(
          width === 390 ? 44 : 24,
        );
        expect(size.height, size.name ?? "control").toBeGreaterThanOrEqual(
          width === 390 ? 44 : 24,
        );
      }
      await expectNoHorizontalScroll(page);
      if (process.env.S13_CAPTURE)
        await page.screenshot({
          path: testInfo.outputPath(`states-${width}-${theme}.png`),
          animations: "disabled",
        });
      await pinned.focus();
      await expect(pinned).toBeFocused();
      await pinned.press("Enter");
      await expect(page).toHaveURL(`/openview?record=${data.pinnedRecordId}`);
    }
});

test("forced colors retain message boundaries and reduced motion avoids smooth feed scrolling", async ({
  page,
}) => {
  await seedTimeline(page, 12);
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await page.goto("/comms");
  const article = page.getByRole("article").last();
  await expect(article).toBeVisible();
  const style = await article.evaluate((node) => ({
    border: getComputedStyle(node).borderTopWidth,
    color: getComputedStyle(node).borderTopColor,
  }));
  expect(parseFloat(style.border)).toBeGreaterThanOrEqual(1);
  expect(style.color).not.toBe("rgba(0, 0, 0, 0)");
  await expect(
    page.getByRole("region", { name: "Messages", exact: true }),
  ).toHaveCSS("scroll-behavior", "auto");
});

test("slim controls measure 32px with 16px composer icons on desktop and 44px below 1280px including settings tabs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const data = await seedTimeline(page, 6);
  await page.goto(`/comms?conversation=${data.conversationId}`);
  const conversation = page.getByRole("region", {
    name: "Conversation",
    exact: true,
  });
  await expect(
    conversation.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();

  for (const label of [
    "Choose files",
    "Use emotes",
    "Attach record",
    "Schedule send",
    "Send message",
  ]) {
    const button = conversation.getByRole("button", {
      name: label,
      exact: true,
    });
    const box = await button.boundingBox();
    expect(box, label).not.toBeNull();
    expect(Math.round(box!.width), `${label} width`).toBe(32);
    expect(Math.round(box!.height), `${label} height`).toBe(32);
    const svgBox = await button.locator("svg").boundingBox();
    expect(svgBox, `${label} icon`).not.toBeNull();
    expect(Math.round(svgBox!.width), `${label} icon width`).toBe(16);
    expect(Math.round(svgBox!.height), `${label} icon height`).toBe(16);
  }

  for (const control of [
    page.getByRole("textbox", { name: "Search conversations", exact: true }),
    conversation.getByRole("button", { name: "Search messages", exact: true }),
  ]) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    expect(Math.round(box!.height)).toBe(32);
  }

  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(
      conversation.getByRole("textbox", { name: "Message", exact: true }),
    ).toBeEnabled();

    const controls = await conversation
      .locator(
        'button, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), select, textarea',
      )
      .evaluateAll((nodes) =>
        nodes
          .filter((node) => node.getClientRects().length > 0)
          .map((node) => ({
            name:
              node.getAttribute("aria-label") ??
              node.textContent?.trim() ??
              node.tagName,
            height: node.getBoundingClientRect().height,
          })),
      );
    for (const control of controls) {
      expect(
        control.height,
        `${viewport.width}px ${control.name}`,
      ).toBeGreaterThanOrEqual(44);
    }

    if (viewport.width < 640) {
      await conversation
        .getByRole("button", { name: "Conversation menu", exact: true })
        .click();
    } else {
      await page
        .getByRole("button", { name: "OpenComms menu", exact: true })
        .first()
        .click();
    }
    await page
      .getByRole("menuitem", { name: "Channel settings", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Channel settings",
      exact: true,
    });
    await expect(
      dialog.getByRole("searchbox", { name: "Search settings", exact: true }),
    ).toBeVisible();

    const dialogControls = await dialog
      .locator(
        '[role="tab"], button, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), select',
      )
      .evaluateAll((nodes) =>
        nodes
          .filter((node) => node.getClientRects().length > 0)
          .map((node) => ({
            name:
              node.getAttribute("aria-label") ??
              node.textContent?.trim() ??
              node.tagName,
            height: node.getBoundingClientRect().height,
          })),
      );
    for (const control of dialogControls) {
      expect(
        control.height,
        `${viewport.width}px dialog ${control.name}`,
      ).toBeGreaterThanOrEqual(44);
    }

    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test("loading skeleton rows are 32px on desktop and 44px below 1280px", async ({
  page,
}) => {
  await seedTimeline(page, 4);
  let releaseBootstrap = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseBootstrap = resolve;
  });
  await page.route("**/api/comms/bootstrap**", async (route) => {
    await gate;
    await route.fallback();
  });
  await page.clock.install();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/comms");
  await page.clock.runFor(350);
  const loading = page.locator(
    '[data-slot="loading-region"][aria-busy="true"]',
  );
  await expect(
    loading.getByText("Direct messages", { exact: true }),
  ).toBeVisible();
  const desktopHeights = await loading
    .getByText("Direct messages", { exact: true })
    .locator("xpath=following-sibling::div")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().height),
    );
  expect(desktopHeights.length).toBeGreaterThan(0);
  for (const height of desktopHeights) expect(Math.round(height)).toBe(32);

  await page.setViewportSize({ width: 1024, height: 768 });
  const tabletHeights = await loading
    .getByText("Direct messages", { exact: true })
    .locator("xpath=following-sibling::div")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().height),
    );
  expect(tabletHeights.length).toBeGreaterThan(0);
  for (const height of tabletHeights) expect(Math.round(height)).toBe(44);

  releaseBootstrap();
  await page.clock.runFor(400);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
});

test("Alt+F opens Search messages at What and Escape restores focus at desktop and phone widths", async ({
  page,
}) => {
  const data = await seedTimeline(page, 6);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto(`/comms?conversation=${data.conversationId}`);
    const composer = page.getByRole("textbox", {
      name: "Message",
      exact: true,
    });
    await expect(composer).toBeEnabled();
    await composer.focus();
    await composer.press("Alt+f");
    const dialog = page.getByRole("dialog", {
      name: "Search messages",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("textbox", { name: "What", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(composer).toBeFocused();
  }
});

test("conversation header is 48px with words at 1440, icons at 1024, and Conversation menu at 390", async ({
  page,
}) => {
  const data = await seedTimeline(page, 6);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/comms?conversation=${data.conversationId}`);
  const conversation = page.getByRole("region", {
    name: "Conversation",
    exact: true,
  });
  const header = conversation.locator("header").first();
  await expect(
    conversation.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  expect(Math.round((await header.boundingBox())!.height)).toBe(48);
  await expect(
    header.getByRole("button", { name: "Search messages", exact: true }),
  ).toBeVisible();
  await expect(
    header.getByRole("textbox", { name: "Search messages" }),
  ).toHaveCount(0);
  for (const name of ["Threads", "Pinned messages", "Members"])
    await expect(
      header.getByRole("button", { name, exact: true }),
    ).toBeVisible();
  await expect(header.getByText("Threads", { exact: true })).toBeVisible();
  await expect(header.getByText("Pinned", { exact: true })).toBeVisible();
  await expect(header.getByText("Members", { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 768 });
  expect(Math.round((await header.boundingBox())!.height)).toBe(48);
  for (const name of ["Threads", "Pinned messages", "Members"])
    await expect(
      header.getByRole("button", { name, exact: true }),
    ).toBeVisible();
  await expect(header.getByText("Threads", { exact: true })).toBeHidden();
  await expect(header.getByText("Pinned", { exact: true })).toBeHidden();
  await expect(header.getByText("Members", { exact: true })).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/comms?conversation=${data.conversationId}`);
  await expect(
    conversation.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  expect(Math.round((await header.boundingBox())!.height)).toBe(56);
  await expect(
    header.getByRole("button", { name: "Conversation menu", exact: true }),
  ).toBeVisible();
  await expect(header.getByRole("button", { name: "Details" })).toHaveCount(0);
  await header
    .getByRole("button", { name: "Conversation menu", exact: true })
    .click();
  for (const name of [
    "Threads",
    "Pinned messages",
    "Members",
    "Channel settings",
    "OpenComms menu",
  ])
    await expect(
      page.getByRole("menuitem", { name, exact: true }),
    ).toBeVisible();
});

test("Alt+F opens message search from every list view and phone list and returns focus", async ({
  page,
}) => {
  await seedTimeline(page, 6);
  for (const view of ["inbox", "threads", "activity", "browse"]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/comms?view=${view}`);
    const find = page.getByRole("textbox", {
      name: "Search conversations",
      exact: true,
    });
    await expect(find).toBeEnabled();
    await find.focus();
    await find.press("Alt+f");
    const dialog = page.getByRole("dialog", {
      name: "Search messages",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("textbox", { name: "What", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(find).toBeFocused();
  }

  // With nothing focused, Escape returns to the visible Find input.
  await page.goto("/comms?view=inbox");
  const find = page.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await expect(find).toBeEnabled();
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.keyboard.press("Alt+f");
  const dialog = page.getByRole("dialog", {
    name: "Search messages",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(find).toBeFocused();

  // Closing search from a view never leaves it open for the next conversation.
  await find.focus();
  await find.press("Alt+f");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page
    .getByRole("complementary", { name: "Conversations", exact: true })
    .getByRole("button", { name: /^operations(,|$)/ })
    .click();
  await expect(dialog).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/comms");
  const phoneFind = page.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await expect(phoneFind).toBeEnabled();
  await phoneFind.focus();
  await phoneFind.press("Alt+f");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("textbox", { name: "What", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(phoneFind).toBeFocused();
});

test("phone Conversation menu opens this conversation's threads in a dialog and returns focus", async ({
  page,
}) => {
  const world = await installCommsWorld(page, {
    // Without a name, a thread's title is its first message.
    mutate: (initial) => {
      for (const thread of Object.values(initial.threads)) thread.name = "";
    },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/comms?conversation=${world.ids.room}`);
  const conversation = page.getByRole("region", {
    name: "Conversation",
    exact: true,
  });
  await expect(
    conversation.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  const menuButton = conversation
    .locator("header")
    .first()
    .getByRole("button", { name: "Conversation menu", exact: true });
  await menuButton.click();
  await page.getByRole("menuitem", { name: "Threads", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Threads", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/Two vans are loaded\./)).toBeVisible();
  await expect(page).not.toHaveURL(/view=threads/);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(menuButton).toBeFocused();
});

test("between 640 and 767 the Conversation menu reaches OpenComms menu without duplicate actions", async ({
  page,
}) => {
  const data = await seedTimeline(page, 6);
  await page.setViewportSize({ width: 700, height: 800 });
  await page.goto(`/comms?conversation=${data.conversationId}`);
  const conversation = page.getByRole("region", {
    name: "Conversation",
    exact: true,
  });
  await expect(
    conversation.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  const header = conversation.locator("header").first();
  const menuButton = header.getByRole("button", {
    name: "Conversation menu",
    exact: true,
  });
  await expect(menuButton).toBeVisible();
  for (const name of [
    "Threads",
    "Pinned messages",
    "Members",
    "Channel settings",
  ])
    await expect(header.getByRole("button", { name, exact: true })).toHaveCount(
      0,
    );
  await menuButton.click();
  for (const name of [
    "Threads",
    "Pinned messages",
    "Members",
    "Channel settings",
    "OpenComms menu",
  ])
    await expect(
      page.getByRole("menuitem", { name, exact: true }),
    ).toBeVisible();
  await page
    .getByRole("menuitem", { name: "OpenComms menu", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "My preferences", exact: true }),
  ).toBeVisible();
});

test("conversation header shows the channel topic from 1024px and the phone menu starts with scope and topic", async ({
  page,
}) => {
  const data = await seedTimeline(page, 6);
  const topic = "Daily coordination, handovers, and field updates.";
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/comms?conversation=${data.conversationId}`);
  const conversation = page.getByRole("region", {
    name: "Conversation",
    exact: true,
  });
  await expect(
    conversation.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  const header = conversation.locator("header").first();
  const desktopTopic = header.getByText(topic, { exact: true });
  await expect(desktopTopic).toBeVisible();
  await expect(desktopTopic).toHaveCSS("white-space", "nowrap");
  await expect(desktopTopic).toHaveCSS("text-overflow", "ellipsis");

  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(desktopTopic).toBeVisible();
  expect((await desktopTopic.boundingBox())!.height).toBeLessThanOrEqual(20);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/comms?conversation=${data.conversationId}`);
  await expect(
    conversation.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  await expect(
    conversation.locator("header").first().getByText(topic, { exact: true }),
  ).toBeHidden();
  await conversation
    .locator("header")
    .first()
    .getByRole("button", { name: "Conversation menu", exact: true })
    .click();
  const menu = page.getByRole("menu", {
    name: "Conversation menu",
    exact: true,
  });
  const menuTopic = menu.getByText(topic, { exact: true });
  await expect(menuTopic).toBeVisible();
  const threadsItem = menu.getByRole("menuitem", {
    name: "Threads",
    exact: true,
  });
  expect((await menuTopic.boundingBox())!.y).toBeLessThan(
    (await threadsItem.boundingBox())!.y,
  );
  const scopeLine = menu.getByText(/^(Organization|Department)/).first();
  await expect(scopeLine).toBeVisible();
  expect((await scopeLine.boundingBox())!.y).toBeLessThan(
    (await threadsItem.boundingBox())!.y,
  );
});
