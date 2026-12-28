import {
  expect,
  heldResponse,
  settleReact,
  test,
  expectNoHorizontalScroll,
} from "./helpers/test";
import { installCommsWorld } from "./helpers/comms-world";
import { profilePreferences } from "./helpers/profile-api";
import {
  readTimelineSnapshot,
  seedTimeline,
  timelineId,
} from "./helpers/comms-timeline-fixture";
import { holdReadMark } from "./helpers/comms-live-api";

test("Comms shows Sending until its real send receipt is released", async ({
  page,
}) => {
  await seedTimeline(page, 5);
  // Hold the server's answer to this one send: the receipt the composer awaits.
  const receipt = heldResponse();
  await page.route("**/api/comms/conversations/*/messages", async (route) => {
    const request = route.request();
    if (
      request.method() === "POST" &&
      request.postDataJSON().body === "Held send receipt"
    ) {
      receipt.enter();
      await receipt.released;
    }
    await route.fallback();
  });
  await page.goto("/comms");
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Held send receipt");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByText("Sending…", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("Held send receipt");
  receipt.release();
  await expect(input).toHaveValue("");
  await expect(page.getByText("Sending…", { exact: true })).toHaveCount(0);
});

test("Comms Mark unread on fully read history stays until new engagement", async ({
  page,
}) => {
  await page.clock.install();
  const fixture = await seedTimeline(page, 80);
  await page.goto("/comms");
  await expect(page.locator(`[id="${timelineId(80)}"]`)).toBeInViewport();
  const channelMenu = page.getByRole("button", {
    name: "Channel actions: operations",
    exact: true,
  });
  await channelMenu.locator("xpath=..").hover();
  await channelMenu.click();
  // The reminder is saved over HTTP; wait for that save, not for timers.
  await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        /^\/api\/comms\/conversations\/[^/]+\/preferences$/.test(
          new URL(response.url()).pathname,
        ),
    ),
    page.getByRole("menuitem", { name: "Mark unread", exact: true }).click(),
  ]);
  await page.clock.runFor(500);
  const reminder = () =>
    readTimelineSnapshot(page).state.users[fixture.owner.user_id].conversations[
      fixture.conversationId
    ].manual_unread;
  expect(await reminder()).toBe(true);
  // Engagement clears the reminder only once the page shows it.
  await expect(
    page
      .getByRole("complementary", { name: "Conversations", exact: true })
      .getByRole("button", { name: /^operations, marked unread/ }),
  ).toBeVisible();
  // The closing menu returns focus; a key pressed before that never reaches
  // the messages.
  await expect(channelMenu).toBeFocused();
  await page.getByLabel("Messages", { exact: true }).press("PageUp");
  await page.clock.runFor(32);
  await expect.poll(reminder).toBe(false);
});

test("Comms saves a read mark that is still on its way when the channel changes", async ({
  page,
}) => {
  const fixture = await seedTimeline(page, 80);
  await page.goto("/comms");
  await expect(page.locator(`[id="${timelineId(80)}"]`)).toBeInViewport();
  const channelMenu = page.getByRole("button", {
    name: "Channel actions: operations",
    exact: true,
  });
  const choose = async (name: string) => {
    await channelMenu.locator("xpath=..").hover();
    await channelMenu.click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const channels = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await choose("Mark unread");
  await expect(
    channels.getByRole("button", { name: /^operations, marked unread/ }),
  ).toBeVisible();
  await expect(channelMenu).toBeFocused();
  const mark = await holdReadMark(page);
  await page.getByLabel("Messages", { exact: true }).press("PageUp");
  await mark.entered;
  await choose("Add to favorites");
  await expect(
    channels.getByRole("region", { name: "Starred", exact: true }),
  ).toBeVisible();
  await settleReact(page);
  mark.release();
  await expect(
    channels.getByRole("button", { name: /^operations, marked unread/ }),
  ).toHaveCount(0);
  expect(
    readTimelineSnapshot(page).state.users[fixture.owner.user_id].conversations[
      fixture.conversationId
    ].manual_unread,
  ).toBe(false);
});

test("Comms sparse history puts the unread divider at the actual first unread sequence", async ({
  page,
}) => {
  await seedTimeline(page, 180, 30, false, false, true);
  await page.goto("/comms");
  await page
    .getByRole("button", { name: "Jump to first unread", exact: true })
    .click();
  await expect(page.locator(`[id="${timelineId(131)}"]`)).toBeInViewport();
  await expect(
    page.getByRole("separator", { name: "New messages", exact: true }),
  ).toBeInViewport();
});

test("Comms edit Save and Cancel restore focus to the message action", async ({
  page,
}) => {
  await seedTimeline(page, 5);
  await page.goto("/comms");
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("An owned message for editing");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const message = page
    .getByRole("article")
    .filter({ hasText: "An owned message for editing" });
  const action = message.getByRole("button", { name: /^Message actions:/ });
  for (const submit of ["Save message", "Cancel edit"]) {
    await message.hover();
    await action.click();
    await page
      .getByRole("menuitem", { name: "Edit message", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "Edit message", exact: true })
      .fill("An owned message for editing, changed");
    await page.getByRole("button", { name: submit, exact: true }).click();
    await expect(action).toBeFocused();
  }
});

test("Comms retains the entry unread divider after read acknowledgement and jumps to unread or latest", async ({
  page,
}) => {
  const fixture = await seedTimeline(page, 80, 30);
  await page.goto("/comms");
  await expect
    .poll(
      () =>
        readTimelineSnapshot(page).state.users[fixture.owner.user_id]
          .last_read_seq[fixture.conversationId],
    )
    .toBe(80);
  await page
    .getByRole("button", { name: "Jump to first unread", exact: true })
    .click();
  await expect(
    page.getByText("New messages", { exact: true }),
  ).toBeInViewport();
  await expect(page.locator(`[id="${timelineId(31)}"]`)).toBeInViewport();
  await expect(page.getByText("New messages", { exact: true })).toHaveCount(1);
  await page
    .getByRole("button", { name: "Jump to latest", exact: true })
    .click();
  await expect(page.locator(`[id="${timelineId(80)}"]`)).toBeInViewport();
});

test("Comms day boundaries and message times use the confirmed display region", async ({
  page,
}) => {
  const fixture = await seedTimeline(page, 12);
  const preferences = profilePreferences(fixture.owner.user_id);
  await page.route(
    `**/api/users/${fixture.owner.user_id}/preferences`,
    (route) =>
      route.fulfill({
        json: {
          ...preferences,
          appearance: {
            ...preferences.appearance,
            timezone: "America/New_York",
            time_format: "24h",
          },
        },
      }),
  );
  await page.goto("/comms");
  const feed = page.getByLabel("Messages", { exact: true });
  await expect(
    page.locator(`[id="${timelineId(10)}"]`).getByRole("button", {
      name: "Message actions: Noah Tan, 19:10",
      exact: true,
    }),
  ).toBeAttached();
  await feed.evaluate((node) => {
    node.scrollTop = 0;
  });
  await expect(feed.getByText("December 31", { exact: true })).toBeVisible();
});

test("Comms scrolling loads older and newer history and retains the visible message anchor", async ({
  page,
}) => {
  await seedTimeline(page, 180);
  await page.goto("/comms");
  const feed = page.getByLabel("Messages", { exact: true });
  await expect(feed.getByRole("article").last()).toHaveAttribute(
    "aria-setsize",
    "50",
  );
  await feed.hover();
  await page.mouse.wheel(0, -100000);
  const anchor = page.locator(`[id="${timelineId(131)}"]`);
  const scrollFreely = async (
    item: typeof anchor,
    gesture: () => Promise<void>,
    minimum = 20,
  ) => {
    await item.focus();
    const start = await feed.evaluate((node) => node.scrollTop);
    await gesture();
    await expect
      .poll(() => feed.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(start + minimum);
    // Arrow keys glide, and the browser ignores a wheel turn during a glide.
    await feed.evaluate(
      (node) =>
        new Promise<void>((resolve) => {
          let last = node.scrollTop;
          let still = 0;
          const check = () => {
            still = node.scrollTop === last ? still + 1 : 0;
            last = node.scrollTop;
            if (still >= 10) resolve();
            else requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        }),
    );
    await expect(item).toBeFocused();
  };
  // Reaching the top loads the older page and keeps the visible anchor.
  await expect
    .poll(() =>
      page.locator(`[id="${timelineId(130)}"]`).getAttribute("aria-posinset"),
    )
    .toBe("50");
  await expect(feed).toHaveAttribute("aria-busy", "false");
  await expect(anchor).toHaveAttribute("aria-setsize", "100");
  await expect(anchor).toBeInViewport();
  await scrollFreely(
    anchor,
    async () => {
      for (let step = 0; step < 10; step++)
        await page.keyboard.press("ArrowDown");
    },
    160,
  );
  await feed.hover();
  await page.mouse.wheel(0, -100000);
  await expect(page.locator(`[id="${timelineId(81)}"]`)).toHaveAttribute(
    "aria-posinset",
    "51",
  );
  await feed.hover();
  await page.mouse.wheel(0, 100000);
  const newerAnchor = page.locator(`[id="${timelineId(130)}"]`);
  await expect(newerAnchor).toBeInViewport();
  const newerTop = (await newerAnchor.boundingBox())!.y;
  await expect(newerAnchor).toHaveAttribute("aria-posinset", "50");
  await expect
    .poll(async () => Math.abs((await newerAnchor.boundingBox())!.y - newerTop))
    .toBeLessThan(2);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(
    page.getByRole("dialog", { name: "Session verification", exact: true }),
  ).toBeHidden();
  await expect(newerAnchor).toBeInViewport();
  await expect
    .poll(async () => Math.abs((await newerAnchor.boundingBox())!.y - newerTop))
    .toBeLessThan(2);
  await feed.hover();
  await scrollFreely(newerAnchor, () => page.mouse.wheel(0, 120));
  await page
    .getByRole("button", { name: "Jump to latest", exact: true })
    .click();
  await expect(page.locator(`[id="${timelineId(180)}"]`)).toBeInViewport();
});

test("Comms only acknowledges visible focused history, never the Inbox or a hidden tab", async ({
  page,
}) => {
  const fixture = await seedTimeline(page, 80, 0);
  await page.addInitScript(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    Object.defineProperty(document, "hasFocus", {
      configurable: true,
      value: () => false,
    });
  });
  const read = () =>
    readTimelineSnapshot(page).state.users[fixture.owner.user_id].last_read_seq[
      fixture.conversationId
    ];
  await page.goto("/comms?view=inbox");
  await expect(
    page.getByRole("region", { name: "Inbox", exact: true }),
  ).toBeVisible();
  expect(await read()).toBe(0);
  await page.goto(`/comms?conversation=${fixture.conversationId}`);
  await expect(page.locator(`[id="${timelineId(80)}"]`)).toBeInViewport();
  expect(await read()).toBe(0);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    Reflect.deleteProperty(document, "hasFocus");
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new FocusEvent("focus"));
  });
  await expect.poll(read).toBe(80);
});

test("Comms renders edits tombstones and reaction people while preserving old quotes and record actions", async ({
  page,
}) => {
  await seedTimeline(page, 80, 80, true);
  await page.goto("/comms");
  const latest = page.locator(`[id="${timelineId(80)}"]`);
  await expect(latest.getByText("edited", { exact: true })).toBeVisible();
  await expect(
    latest.getByRole("button", {
      name: "👍 2: Noah Tan, Sofia Garcia",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Message removed", { exact: true }),
  ).toBeVisible();
  await latest.getByRole("button", { name: /Open record:/ }).click();
  await expect(
    page.getByRole("complementary", { name: "Record", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close record", exact: true }).click();
  await latest.getByRole("button", { name: /Timeline message 1\./ }).click();
  await expect(page.locator(`[id="${timelineId(1)}"]`)).toBeFocused();
  const second = page.locator(`[id="${timelineId(2)}"]`);
  await second.hover();
  await second.getByRole("button", { name: /Message actions:/ }).click();
  await page.getByRole("menuitem", { name: "Reply", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Cancel reply", exact: true }),
  ).toBeVisible();
});

test("Comms keeps an older-reading anchor when the existing client delivers another message", async ({
  page,
}) => {
  await seedTimeline(page, 180, 180, false, true);
  await page.goto("/comms");
  const feed = page.getByLabel("Messages", { exact: true });
  await feed.hover();
  await page.mouse.wheel(0, -100000);
  await expect(feed.getByRole("article").first()).toHaveAttribute(
    "aria-setsize",
    "100",
  );
  await feed.hover();
  const beforeScroll = await feed.evaluate((node) => node.scrollTop);
  await page.mouse.wheel(0, -800);
  // wheel() queues input; sample the anchor only after that scroll has committed.
  await expect
    .poll(() => feed.evaluate((node) => node.scrollTop))
    .toBeLessThan(beforeScroll);
  const anchor = await feed.evaluate((node) => {
    const frame = node.getBoundingClientRect();
    const wrapper = [
      ...node.querySelectorAll<HTMLElement>("[data-message-id]"),
    ].find((row) => {
      const rect = row.getBoundingClientRect();
      return rect.bottom > frame.top && rect.top < frame.bottom;
    })!;
    const article = wrapper.querySelector("article")!;
    return { id: article.id, top: article.getBoundingClientRect().top };
  });
  await page
    .getByRole("button", { name: "OpenComms menu", exact: true })
    .first()
    .click();
  await page
    .getByRole("menuitem", { name: "Admin tools", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Scheduled messages", exact: true })
    .click();
  const outbox = page.getByRole("region", {
    name: "Scheduled messages",
    exact: true,
  });
  await outbox
    .getByRole("button", {
      name: /^Edit scheduled message: A newly delivered scheduled message/,
    })
    .click();
  await outbox
    .getByRole("button", { name: "Preview scheduled message", exact: true })
    .click();
  await outbox
    .getByRole("button", { name: "Send this message now", exact: true })
    .click();
  await expect(
    outbox.getByText("Scheduled message sent.", { exact: true }),
  ).toBeVisible();
  await outbox
    .getByRole("button", { name: "Back to conversation", exact: true })
    .click();
  await expect(page.locator(`[id="${anchor.id}"]`)).toBeVisible();
  await expect
    .poll(async () =>
      Math.abs(
        (await page.locator(`[id="${anchor.id}"]`).boundingBox())!.y -
          anchor.top,
      ),
    )
    .toBeLessThan(2);
  await page
    .getByRole("button", { name: "Jump to latest", exact: true })
    .click();
  await expect(
    page.getByText("A newly delivered scheduled message", { exact: true }),
  ).toBeInViewport();
});

test("Find on a phone keeps a reply and its text when the conversation stays mounted", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const data = await seedTimeline(page, 12);
  await page.goto(`/comms?conversation=${data.conversationId}`);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(input).toBeEnabled();
  const target = page.locator(`[id="${timelineId(12)}"]`);
  await target.getByRole("button", { name: /^Message actions:/ }).click();
  await page.getByRole("menuitem", { name: "Reply", exact: true }).click();
  const cancelReply = page.getByRole("button", {
    name: "Cancel reply",
    exact: true,
  });
  await expect(cancelReply).toBeVisible();
  await input.fill("Reply text kept through Find");
  await page.keyboard.press("Control+k");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await expect(list).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Search conversations", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(cancelReply).toBeVisible();
  await expect(input).toHaveValue("Reply text kept through Find");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect
    .poll(
      () =>
        Object.values(readTimelineSnapshot(page).state.messages).find(
          (row) => row.body === "Reply text kept through Find",
        )?.reply_to_id,
    )
    .toBe(timelineId(12));
});

test("Find on a phone keeps an open edit and its text when the conversation stays mounted", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const data = await seedTimeline(page, 12);
  await page.goto(`/comms?conversation=${data.conversationId}`);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(input).toBeEnabled();
  await input.fill("An owned message for editing through Find");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const message = page
    .getByRole("article")
    .filter({ hasText: "An owned message for editing through Find" });
  await expect(message).toBeVisible();
  await message.getByRole("button", { name: /^Message actions:/ }).click();
  await page
    .getByRole("menuitem", { name: "Edit message", exact: true })
    .click();
  const edit = page.getByRole("textbox", { name: "Edit message", exact: true });
  await edit.fill("Draft text kept through Find");
  await page.keyboard.press("Control+k");
  const list = page.getByRole("complementary", {
    name: "Conversations",
    exact: true,
  });
  await expect(list).toBeVisible();
  await expect(edit).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(edit).toBeVisible();
  await expect(edit).toHaveValue("Draft text kept through Find");
  await expect(edit).toBeFocused();
});

test("message hover bar exposes reaction, reply, and actions on hover and keyboard focus", async ({
  page,
}) => {
  const data = await seedTimeline(page, 6, 6);
  await page.goto(`/comms?conversation=${data.conversationId}`);
  const article = page.locator(`[id="${timelineId(6)}"]`);
  await expect(article).toBeVisible();
  const bar = article.getByRole("group", {
    name: "Message actions",
    exact: true,
  });
  await expect(bar).toHaveCSS("opacity", "0");
  await expect(bar).toHaveCSS("pointer-events", "none");
  const actions = bar.getByRole("button", { name: /^Message actions:/ });
  await expect(actions).toHaveCSS("pointer-events", "none");
  await article.hover();
  await expect(bar).toHaveCSS("opacity", "1");
  await expect(
    bar.getByRole("button", { name: "Add reaction", exact: true }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Reply", exact: true }),
  ).toBeVisible();
  await expect(actions).toBeVisible();
  await expect(actions).toHaveCSS("pointer-events", "auto");
  await page.mouse.move(0, 0);
  await expect(bar).toHaveCSS("opacity", "0");
  const addReaction = bar.getByRole("button", {
    name: "Add reaction",
    exact: true,
  });
  await expect(addReaction).toBeEnabled();
  await addReaction.focus();
  await expect(bar).toHaveCSS("opacity", "1");
  await page.keyboard.press("Tab");
  await expect(
    bar.getByRole("button", { name: "Reply", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(actions).toBeFocused();
  await bar.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Cancel reply", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel reply", exact: true }).click();
  await article.hover();
  await bar.getByRole("button", { name: "Add reaction", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "React with 👍", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menuitem", { name: "React with 👍", exact: true }),
  ).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menu", { name: /^Message actions:/ }),
  ).toBeHidden();
  await article.focus();
  await page.keyboard.press("Shift+F10");
  await expect(
    page.getByRole("menu", { name: /^Message actions:/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(article).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/comms?conversation=${data.conversationId}`);
  const phoneArticle = page.locator(`[id="${timelineId(6)}"]`);
  await expect(phoneArticle).toBeVisible();
  await expect(
    phoneArticle.getByRole("button", { name: /^Message actions:/ }),
  ).toBeVisible();
  await expect(
    phoneArticle.getByRole("button", { name: "Add reaction" }),
  ).toHaveCount(0);
  const phoneActions = await phoneArticle
    .getByRole("button", { name: /^Message actions:/ })
    .boundingBox();
  expect(Math.round(phoneActions!.height)).toBe(44);
});

test("grouped messages align their body under the name and show gutter time on hover and focus", async ({
  page,
}) => {
  await seedTimeline(page, 6, 6);
  await page.goto("/comms");
  const first = page.locator(`[id="${timelineId(1)}"]`);
  const grouped = page.locator(`[id="${timelineId(3)}"]`);
  await expect(first).toBeVisible();
  await expect(grouped).toBeVisible();
  const nameBox = (await first.locator("strong bdi").boundingBox())!;
  const bodyBox = (await grouped
    .getByText(/^Timeline message 3\./)
    .boundingBox())!;
  expect(
    Math.abs(Math.round(nameBox.x) - Math.round(bodyBox.x)),
  ).toBeLessThanOrEqual(2);
  await expect(grouped).toHaveAttribute("aria-label", /^Message 3: Noah Tan, /);
  const gutter = grouped.locator('time[aria-hidden="true"]');
  await expect(gutter).toHaveCount(1);
  await expect(gutter).toHaveCSS("opacity", "0");
  await grouped.hover();
  await expect(gutter).toHaveCSS("opacity", "1");
  await page.mouse.move(0, 0);
  await expect(gutter).toHaveCSS("opacity", "0");
  await grouped.focus();
  await expect(gutter).toHaveCSS("opacity", "1");
});

test("one-line file buttons download and one-line record cards open the record pane", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const world = await installCommsWorld(page);
  await page.goto("/comms");
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(input).toBeEnabled();
  await input.fill("Here is the route note");
  await page.getByLabel("Upload files", { exact: true }).setInputFiles({
    name: "route-note.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4 owned synthetic route note"),
  });
  await expect
    .poll(() => Object.values(world.snapshot().files).map((file) => file.state))
    .toEqual(["ready"]);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const download = page.getByRole("button", {
    name: "Download route-note.pdf",
    exact: true,
  });
  await expect(download).toBeVisible();
  expect(Math.round((await download.boundingBox())!.height)).toBe(32);
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    download.click(),
  ]);
  expect(file.suggestedFilename()).toBe("route-note.pdf");

  const record = page.getByRole("button", {
    name: /Open record:.*Riverside service visit/,
  });
  await expect(record).toBeVisible();
  expect(Math.round((await record.boundingBox())!.height)).toBe(32);
  await expect(
    page.getByRole("link", {
      name: "Open in OpenView: Riverside service visit",
      exact: true,
    }),
  ).toHaveAttribute("href", `/openview?record=${world.ids.record}`);
  await record.click();
  await expect(
    page.getByRole("complementary", { name: "Record", exact: true }),
  ).toBeVisible();
});

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6+SYAAAAASUVORK5CYII=";

test("link previews stay 44px tall below 1280 and shorten a long site name without hiding the title", async ({
  page,
}) => {
  const site =
    "A very long site name that must shorten instead of hiding the title";
  const world = await installCommsWorld(page, {
    mutate(state, ids) {
      state.messages[ids.root].link_previews = [
        {
          url: "https://example.org/handover",
          title: "Shift handover guide",
          description: "Steps for the next team.",
          site_name: site,
        },
      ];
      state.configuration.workspace = {
        settings: { link_previews: true },
        capabilities: {
          scope: { kind: "workspace" },
          everyone: {},
          group_grants: [],
        },
      };
    },
  });
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(`/comms?conversation=${world.ids.room}`);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeEnabled();
  const link = page.getByRole("link", { name: /Shift handover guide/ });
  await expect(link).toBeVisible();
  const linkBox = (await link.boundingBox())!;
  expect(Math.round(linkBox.height)).toBeGreaterThanOrEqual(44);
  const title = link.getByText("Shift handover guide", { exact: true });
  const siteName = link.getByText(site, { exact: true });
  await expect(title).toBeVisible();
  await expect(siteName).toBeVisible();
  const titleBox = (await title.boundingBox())!;
  const siteBox = (await siteName.boundingBox())!;
  expect(titleBox.width).toBeGreaterThan(50);
  expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(
    linkBox.x + linkBox.width + 1,
  );
  expect(siteBox.x + siteBox.width).toBeLessThanOrEqual(
    linkBox.x + linkBox.width + 1,
  );
  expect(
    await siteName.evaluate((node) => node.scrollWidth > node.clientWidth),
  ).toBe(true);
  await expectNoHorizontalScroll(page);
});

test("blocked file downloads keep the name readable and wrap the reason below on a phone", async ({
  page,
}) => {
  const filename =
    "handover-schedule-for-the-field-team-and-depot-coordination.pdf";
  const world = await installCommsWorld(page, {
    mutate(state) {
      state.configuration.workspace = {
        settings: { file_downloads: false },
        capabilities: {
          scope: { kind: "workspace" },
          everyone: {},
          group_grants: [],
        },
      };
    },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/comms?conversation=${world.ids.room}`);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(input).toBeEnabled();
  await input.fill("Blocked file note");
  await page.getByLabel("Upload files", { exact: true }).setInputFiles({
    name: filename,
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4 owned synthetic route note"),
  });
  await expect
    .poll(() => Object.values(world.snapshot().files).map((file) => file.state))
    .toEqual(["ready"]);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const article = page
    .getByRole("article")
    .filter({ hasText: "Blocked file note" });
  await expect(article).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const name = article.getByText(filename, { exact: true });
  const reason = article.getByText("Downloads disabled by channel policy.", {
    exact: true,
  });
  await expect(name).toBeVisible();
  await expect(reason).toBeVisible();
  const nameBox = (await name.boundingBox())!;
  const reasonBox = (await reason.boundingBox())!;
  expect(nameBox.x).toBeGreaterThanOrEqual(0);
  expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(390);
  expect(reasonBox.x).toBeGreaterThanOrEqual(0);
  expect(reasonBox.x + reasonBox.width).toBeLessThanOrEqual(390);
  expect(reasonBox.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height - 2);
  expect(
    await name.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
  ).toBe(true);
  await expectNoHorizontalScroll(page);
});

test("file previews show a 24px rounded image in place of the paperclip", async ({
  page,
}) => {
  const world = await installCommsWorld(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/comms");
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(input).toBeEnabled();
  await input.fill("Photo attached");
  await page.getByLabel("Upload files", { exact: true }).setInputFiles({
    name: "depot-photo.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  await expect
    .poll(() => Object.values(world.snapshot().files).map((file) => file.state))
    .toEqual(["ready"]);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const article = page
    .getByRole("article")
    .filter({ hasText: "Photo attached" });
  await expect(article).toBeVisible();
  const download = article.getByRole("button", {
    name: "Download depot-photo.png",
    exact: true,
  });
  await expect(download).toBeVisible();
  const preview = download.getByRole("img", {
    name: "Preview of depot-photo.png",
    exact: true,
  });
  await expect(preview).toBeVisible();
  const box = (await preview.boundingBox())!;
  expect(Math.round(box.width)).toBe(24);
  expect(Math.round(box.height)).toBe(24);
  expect(
    await preview.evaluate(
      (node) => parseFloat(getComputedStyle(node).borderTopLeftRadius) > 0,
    ),
  ).toBe(true);
  await expect(download.locator("svg")).toHaveCount(0);
});

test("grouped messages hide the margin time when timestamps are off", async ({
  page,
}) => {
  const data = await seedTimeline(page, 6, 6);
  const saved = await data.runtime.client.getPersonalPreferences();
  await data.runtime.client.setPersonalPreferences(
    { ...saved.data, timestamps: "none" },
    { if_match: saved.etag },
  );
  await page.goto(`/comms?conversation=${data.conversationId}`);
  const grouped = page.locator(`[id="${timelineId(3)}"]`);
  await expect(grouped).toBeVisible();
  await expect(grouped.locator('time[aria-hidden="true"]')).toHaveCount(0);
  await grouped.hover();
  await expect(grouped.locator("time")).toHaveCount(0);
});

test.describe("on a touch laptop", () => {
  test.use({ hasTouch: true, viewport: { width: 1440, height: 900 } });

  test("message actions bar stays visible and usable at a coarse pointer", async ({
    page,
  }) => {
    const data = await seedTimeline(page, 4);
    await page.goto(`/comms?conversation=${data.conversationId}`);
    const article = page.locator(`[id="${timelineId(4)}"]`);
    await expect(article).toBeVisible();
    const bar = article.getByRole("group", {
      name: "Message actions",
      exact: true,
    });
    await expect(bar).toHaveCSS("opacity", "1");
    await expect(bar).toHaveCSS("pointer-events", "auto");
    const actions = bar.getByRole("button", {
      name: /^Message actions:/,
    });
    await expect(actions).toHaveCSS("pointer-events", "auto");
    await actions.tap();
    await expect(
      page.getByRole("menu", { name: /^Message actions:/ }),
    ).toBeVisible();
  });
});

test("the Load older messages button still loads one older page by keyboard", async ({
  page,
}) => {
  const data = await seedTimeline(page, 180);
  await page.goto(`/comms?conversation=${data.conversationId}`);
  const feed = page.getByLabel("Messages", { exact: true });
  await expect(page.locator(`[id="${timelineId(180)}"]`)).toBeInViewport();
  const more = feed.getByRole("button", {
    name: "Load older messages",
    exact: true,
  });
  await more.focus();
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(feed.getByRole("article").first()).toHaveAttribute(
    "aria-setsize",
    "100",
  );
  await feed.evaluate((node) => {
    node.scrollTop = 0;
  });
  await expect(page.locator(`[id="${timelineId(81)}"]`)).toHaveAttribute(
    "aria-setsize",
    "100",
  );
});
