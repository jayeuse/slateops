import type { TestInfo } from "@playwright/test";
import {
  authMeBody,
  defaultOrganization,
  expect,
  signedInAs,
  test,
  type Page,
} from "./helpers/test";
import { profilePreferences } from "./helpers/profile-api";
import { createMemoryCommsRuntime } from "../support/comms-memory/memory-client";
import { createMemorySeed } from "../support/comms-memory/memory/seed";
import { validateMemoryState } from "../support/comms-memory/memory/snapshot";
import { installCommsLiveApi } from "./helpers/comms-live-api";

async function seedFinish(page: Page) {
  const owner = {
    user_id: "00000000-0000-4000-8000-000000000101",
    org_id: defaultOrganization.org_id,
  };
  await signedInAs(page, { id: owner.user_id, role: "admin" });
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: owner.user_id,
        role: "admin",
        display_name: "Sam Patel",
        memberships: [
          { ...defaultOrganization, role: "admin" },
          {
            org_id: "79000000-0000-4000-8000-000000000099",
            name: "West operations",
            slug: "west-operations",
            role: "member",
          },
        ],
      }),
    }),
  );
  await page.route(`**/api/users/${owner.user_id}/preferences`, (route) =>
    route.fulfill({
      json: { ...profilePreferences(owner.user_id), theme: "system" },
    }),
  );
  const initial = createMemorySeed(owner, {
    role: "admin",
    display_name: "Sam Patel",
  });
  const conversation = Object.values(initial.conversations)[0].id;
  const root = Object.values(initial.messages).find(
    (message) => message.parent_id === null,
  )!;
  const thread = Object.values(initial.threads)[0].id;
  const record = Object.values(initial.records)[0].id;
  const removed = "79000000-0000-4000-8000-000000000098";
  initial.messages[removed] = {
    ...root,
    id: removed,
    client_key: removed,
    seq: 3,
    body: "Earlier dispatch note",
    record_links: [],
  };
  initial.high_water_seq[conversation] = 3;
  let tick = 0;
  const runtime = createMemoryCommsRuntime(
    { owner, initial },
    { clock: () => Date.parse("2026-10-20T00:00:00Z") + tick++ },
  );
  let snapshot;
  try {
    const client = runtime.client;
    await client.reportMessage(conversation, root.id, {
      reason: "Review dispatch wording",
    });
    await client.removeMessage(conversation, removed, {
      if_match: (await client.getMessage(conversation, removed)).etag,
    });
    await client.createTemplate({
      name: "Dispatch defaults",
      description: "Local example",
      settings: { mention_limit: 4 },
    });
    const workspace = { kind: "workspace" } as const;
    await client.updateSettings(
      workspace,
      { formatting: false },
      { if_match: (await client.getSettings(workspace)).etag },
    );
    await client.createSchedule({
      conversation_id: conversation,
      client_key: "79000000-0000-4000-8000-000000000097",
      body: "Scheduled dispatch update",
      attachment_ids: [],
      record_ids: [],
      mention_user_ids: [],
      mentions_channel: false,
      mentions_here: false,
      reply_to_id: null,
      parent_id: null,
      also_send_to_channel: false,
      send_at: "2099-12-01T12:00:00Z",
    });
    snapshot = runtime.exportSnapshot();
  } finally {
    runtime.dispose();
  }
  validateMemoryState(snapshot.state, owner.org_id);
  const server = createMemoryCommsRuntime({ owner, initial, snapshot });
  // A refused snapshot falls back to the bare seed; never test that silently.
  if (server.restoration !== "restored")
    throw new Error(`Finish snapshot was ${server.restoration}`);
  await installCommsLiveApi(page, {
    userId: owner.user_id,
    organizationId: owner.org_id,
    runtime: server,
  });
  return { conversation, thread, record, root: root.id, removed };
}

async function observeMeasuredRows(page: Page) {
  await page.addInitScript(() => {
    const observed = new WeakSet<Element>();
    const NativeResizeObserver = window.ResizeObserver;
    window.ResizeObserver = class extends NativeResizeObserver {
      observe(target: Element, options?: ResizeObserverOptions) {
        observed.add(target);
        super.observe(target, options);
      }
      unobserve(target: Element) {
        observed.delete(target);
        super.unobserve(target);
      }
    };
    Reflect.set(window, "commsRowObserved", (node: Element) =>
      observed.has(node),
    );
  });
}

async function checkRows(
  page: Page,
  data: { root: string; removed: string },
  state: string,
  testInfo: TestInfo,
) {
  // The phone Thread dialog marks this background feed aria-hidden, but its
  // actual mounted geometry remains the same overlap oracle.
  const viewport = page.locator('[role="region"][aria-label="Messages"]');
  // Let the pane's layout and ResizeObserver delivery commit, not a timed sleep.
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  const measurement = await viewport.evaluate((node) => {
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect();
      return {
        top: box.top,
        bottom: box.bottom,
        left: box.left,
        right: box.right,
        height: box.height,
        width: box.width,
      };
    };
    const feed = node.querySelector('[role="feed"]')!;
    const rows = [...feed.children]
      .filter((element) => element.hasAttribute("data-index"))
      .map((wrapper) => {
        const article = wrapper.querySelector("article")!;
        return {
          index: Number(wrapper.getAttribute("data-index")),
          id: article.id,
          observerRegistered: Boolean(
            Reflect.get(window, "commsRowObserved")(wrapper),
          ),
          transform: getComputedStyle(wrapper).transform,
          wrapper: rect(wrapper),
          article: rect(article),
        };
      });
    return {
      scrollTop: node.scrollTop,
      viewport: rect(node),
      feed: rect(feed),
      renderedIndices: rows.map((row) => row.index),
      observedIndices: rows
        .filter((row) => row.observerRegistered)
        .map((row) => row.index),
      rows,
    };
  });
  await testInfo.attach(`row-rectangles-${state}`, {
    body: JSON.stringify(measurement, null, 2),
    contentType: "application/json",
  });
  console.info(`COMMS_ROW_GEOMETRY ${state} ${JSON.stringify(measurement)}`);
  expect
    .soft(
      measurement.rows.map((row) => row.id),
      state,
    )
    .toEqual([data.root, data.removed]);
  for (const row of measurement.rows) {
    expect
      .soft(row.article.height, `${state}: article ${row.id}`)
      .toBeGreaterThan(0);
    expect
      .soft(row.wrapper.height, `${state}: wrapper ${row.id}`)
      .toBeGreaterThan(0);
  }
  for (let index = 1; index < measurement.rows.length; index++) {
    const previous = measurement.rows[index - 1],
      next = measurement.rows[index];
    expect
      .soft(next.wrapper.top, `${state}: adjacent wrappers do not intersect`)
      .toBeGreaterThanOrEqual(previous.wrapper.bottom);
    expect
      .soft(next.article.top, `${state}: adjacent articles do not intersect`)
      .toBeGreaterThanOrEqual(previous.article.bottom);
  }
  return measurement;
}

test("short finish history keeps adjacent rows ordered through Members and Thread transitions", async ({
  page,
}, testInfo) => {
  const data = await seedFinish(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await observeMeasuredRows(page);
  await page.goto(`/comms?conversation=${data.conversation}`);
  await expect(
    page
      .getByRole("region", { name: "Conversation", exact: true })
      .getByRole("button", { name: /Open record:.*Riverside service visit/ }),
  ).toBeVisible();
  const check = (state: string) => checkRows(page, data, state, testInfo);
  await check("conversation");
  await page.getByRole("button", { name: "Members", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Members with access", exact: true }),
  ).toBeVisible();
  await check("members");
  await page.getByRole("button", { name: "Members", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Members with access", exact: true }),
  ).toHaveCount(0);
  await check("members-closed");
  await page
    .getByRole("button", { name: "Thread: Morning handover", exact: true })
    .click();
  const thread = page.getByRole("region", {
    name: "Thread conversation",
    exact: true,
  });
  await expect(thread).toBeVisible();
  await check("thread");
  await thread
    .getByRole("button", { name: "Back to messages", exact: true })
    .click();
  await expect(thread).toHaveCount(0);
  await check("thread-closed");
});
