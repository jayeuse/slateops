import { expect, test, expectNoHorizontalScroll } from "./helpers/test";
import {
  installCommsSearchApi,
  searchIdentity,
} from "./helpers/comms-search-api";

async function openSearch(page: import("@playwright/test").Page) {
  await page
    .getByRole("button", { name: "Search messages", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Search messages",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function addFilter(
  page: import("@playwright/test").Page,
  dialog: import("@playwright/test").Locator,
  name: string,
) {
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Add filter", exact: true });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name, exact: true }).click();
  await expect(menu).toBeHidden();
}

test("search sends current/all scopes and added filters to HTTP and safely highlights code points", async ({
  page,
}) => {
  const server = await installCommsSearchApi(page);
  const directories: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/users")
      directories.push(request.url());
  });
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    const dialog = await openSearch(page);
    await dialog
      .getByRole("textbox", { name: "What", exact: true })
      .fill("comet");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect.poll(() => server.searchRequests.length).toBe(1);
    expect(server.searchRequests[0].searchParams.get("in")).toBe(server.room);
    const result = dialog.getByRole("button", {
      name: "Open message from Search owner in Search dispatch",
    });
    await expect(result).toContainText("😀 İ comet <b>plain</b>");
    await expect(result.locator("mark")).toHaveText("comet");
    await expect(result.locator("b")).toHaveCount(0);
    await expect(dialog.getByLabel("Where", { exact: true })).toHaveValue(
      "current",
    );
    await expect(
      dialog.getByRole("button", { name: "Clear filters", exact: true }),
    ).toBeVisible();
    await dialog
      .getByRole("button", { name: "Add filter", exact: true })
      .click();
    const filterMenu = page.getByRole("menu", {
      name: "Add filter",
      exact: true,
    });
    for (const name of ["Who", "When", "Has", "Is"])
      await expect(
        filterMenu.getByRole("menuitem", { name, exact: true }),
      ).toBeVisible();
    await filterMenu
      .getByRole("menuitem", { name: "Who", exact: true })
      .click();
    await expect(filterMenu).toBeHidden();
    await dialog.getByLabel("Where", { exact: true }).selectOption("all");
    await dialog
      .getByLabel("Who", { exact: true })
      .selectOption(server.owner.user_id);
    await addFilter(page, dialog, "When");
    await dialog.getByLabel("After", { exact: true }).fill("2026-10-20");
    await dialog.getByLabel("Before", { exact: true }).fill("2026-10-18");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(dialog.getByRole("alert")).toContainText(
      /After.*before.*Before/,
    );
    expect(server.searchRequests).toHaveLength(1);
    await dialog.getByLabel("After", { exact: true }).fill("2026-10-18");
    await dialog.getByLabel("Before", { exact: true }).fill("2026-10-20");
    await dialog.getByLabel("On", { exact: true }).fill("2026-10-19");
    await addFilter(page, dialog, "Has");
    await dialog.getByLabel("Has", { exact: true }).selectOption("file");
    await addFilter(page, dialog, "Is");
    await dialog.getByLabel("Is", { exact: true }).selectOption("thread");
    await expect(
      dialog.getByRole("button", { name: /Open message from/ }),
    ).toHaveCount(0);
    for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({
        width,
        height: width < 768 ? 844 : 900,
      });
      await expectNoHorizontalScroll(page);
      for (const control of await dialog.getByRole("button").all())
        await expect(control).toHaveAccessibleName(/\S/);
      for (const control of await dialog.locator("input, select").all())
        await expect(control).toHaveAccessibleName(/\S/);
    }
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect.poll(() => server.searchRequests.length).toBe(2);
    expect(
      Object.fromEntries(server.searchRequests[1].searchParams),
    ).toMatchObject({
      q: "comet",
      from: server.owner.user_id,
      after: "2026-10-18",
      before: "2026-10-20",
      on: "2026-10-19",
      has: "file",
      is: "thread",
    });
    expect(server.searchRequests[1].searchParams.has("in")).toBe(false);
    expect(directories).toEqual([]);
  } finally {
    server.close();
  }
});

test("search adds and removes inline filters and resets removed values", async ({
  page,
}) => {
  const server = await installCommsSearchApi(page);
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    const dialog = await openSearch(page);
    await expect(dialog.getByLabel("Who", { exact: true })).toHaveCount(0);
    await addFilter(page, dialog, "Who");
    // The focus follows the filter that was added.
    await expect(dialog.getByLabel("Who", { exact: true })).toBeFocused();
    await dialog
      .getByLabel("Who", { exact: true })
      .selectOption(server.owner.user_id);
    await addFilter(page, dialog, "Has");
    await dialog.getByLabel("Has", { exact: true }).selectOption("file");
    await addFilter(page, dialog, "When");
    await expect(dialog.getByLabel("On", { exact: true })).toBeFocused();
    await addFilter(page, dialog, "Is");
    await expect(dialog.getByLabel("Is", { exact: true })).toBeFocused();
    await dialog
      .getByRole("button", { name: "Remove Is", exact: true })
      .click();
    await expect(
      dialog.getByRole("button", { name: "Remove Has", exact: true }),
    ).toBeFocused();
    await dialog.getByLabel("After", { exact: true }).fill("2026-10-18");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect.poll(() => server.searchRequests.length).toBe(1);
    expect(
      Object.fromEntries(server.searchRequests[0].searchParams),
    ).toMatchObject({
      from: server.owner.user_id,
      has: "file",
      after: "2026-10-18",
    });
    await dialog
      .getByRole("button", { name: "Remove Who", exact: true })
      .click();
    await dialog
      .getByRole("button", { name: "Remove Has", exact: true })
      .click();
    await dialog
      .getByRole("button", { name: "Remove When", exact: true })
      .click();
    await expect(
      dialog.getByRole("button", { name: "Add filter", exact: true }),
    ).toBeFocused();
    await expect(dialog.getByLabel("Who", { exact: true })).toHaveCount(0);
    await expect(dialog.getByLabel("Has", { exact: true })).toHaveCount(0);
    await expect(dialog.getByLabel("After", { exact: true })).toHaveCount(0);
    await addFilter(page, dialog, "When");
    await expect(dialog.getByLabel("After", { exact: true })).toHaveValue("");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect.poll(() => server.searchRequests.length).toBe(2);
    const next = server.searchRequests[1].searchParams;
    expect(next.get("from")).toBeNull();
    expect(next.get("has")).toBeNull();
    expect(next.get("after")).toBeNull();
    expect(next.get("in")).toBe(server.room);
  } finally {
    server.close();
  }
});

test("a search from a list view covers all conversations, not one that is out of sight", async ({
  page,
}) => {
  const server = await installCommsSearchApi(page);
  try {
    await page.goto(`/comms?conversation=${server.room}&view=inbox`);
    await expect(
      page.getByRole("region", { name: "Inbox", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Alt+f");
    const dialog = page.getByRole("dialog", {
      name: "Search messages",
      exact: true,
    });
    await expect(dialog.getByLabel("Where", { exact: true })).toHaveValue(
      "all",
    );
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect.poll(() => server.searchRequests.length).toBe(1);
    expect(server.searchRequests[0].searchParams.get("in")).toBeNull();
  } finally {
    server.close();
  }
});

test("Clear filters resets scope, inline filters and search words", async ({
  page,
}) => {
  const server = await installCommsSearchApi(page);
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    const dialog = await openSearch(page);
    await dialog
      .getByRole("textbox", { name: "What", exact: true })
      .fill("comet");
    await dialog.getByLabel("Where", { exact: true }).selectOption("all");
    await addFilter(page, dialog, "Who");
    await dialog
      .getByLabel("Who", { exact: true })
      .selectOption(server.owner.user_id);
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(
      dialog.getByRole("button", { name: /Open message from/ }),
    ).toBeVisible();
    await dialog
      .getByRole("button", { name: "Clear filters", exact: true })
      .click();
    await expect(dialog.getByLabel("Where", { exact: true })).toHaveValue(
      "current",
    );
    await expect(dialog.getByLabel("Who", { exact: true })).toHaveCount(0);
    await expect(
      dialog.getByRole("textbox", { name: "What", exact: true }),
    ).toHaveValue("");
    await expect(
      dialog.getByRole("button", { name: /Open message from/ }),
    ).toHaveCount(0);
    await expect(
      dialog.getByText("Choose filters, then search messages you can read.", {
        exact: true,
      }),
    ).toBeVisible();
    expect(server.searchRequests).toHaveLength(1);
  } finally {
    server.close();
  }
});

test("search reads people only after the Who filter is added", async ({
  page,
}) => {
  const server = await installCommsSearchApi(page);
  const reads: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === `/api/comms/conversations/${server.otherRoom}/members`)
      reads.push(path);
  });
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    await expect(
      page.getByRole("textbox", { name: "Message", exact: true }),
    ).toBeEnabled();
    const dialog = await openSearch(page);
    await expect(
      dialog.getByRole("button", { name: "Add filter", exact: true }),
    ).toBeVisible();
    expect(reads).toEqual([]);
    await addFilter(page, dialog, "Who");
    await expect(dialog.getByLabel("Who", { exact: true })).toBeVisible();
    await expect.poll(() => reads.length).toBeGreaterThan(0);
  } finally {
    server.close();
  }
});

test("search opens another conversation in place, preserves the draft and clears its target highlight", async ({
  page,
}) => {
  await page.clock.install();
  const server = await installCommsSearchApi(page);
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    `**/api/comms/conversations/${server.otherRoom}/messages?*`,
    async (route) => {
      enter();
      await held;
      await route.fallback();
    },
  );
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    await page
      .getByRole("textbox", { name: "Message", exact: true })
      .fill("Keep this conversation draft");
    await page.evaluate(() => {
      document.documentElement.dataset.searchDocument = "same";
    });
    const dialog = await openSearch(page);
    await dialog
      .getByRole("textbox", { name: "What", exact: true })
      .fill("needle");
    await dialog.getByLabel("Where", { exact: true }).selectOption("all");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await dialog
      .getByRole("button", {
        name: "Open message from Search owner in Search archive",
      })
      .click();
    await entered;
    await page.clock.runFor(3000);
    release();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get("conversation") === server.otherRoom &&
        url.searchParams.get("message") === server.otherHit.message_id,
    );
    const target = page
      .getByRole("article")
      .filter({ hasText: "Archive needle target" });
    await expect(target).toBeVisible();
    await expect(target).toHaveAttribute("data-highlighted", "true");
    await page.clock.runFor(3000);
    await expect(target).not.toHaveAttribute("data-highlighted", "true");
    expect(
      await page.evaluate(
        () => document.documentElement.dataset.searchDocument,
      ),
    ).toBe("same");
    await page
      .getByRole("button", { name: "Search dispatch", exact: true })
      .click();
    await expect(
      page.getByRole("textbox", { name: "Message", exact: true }),
    ).toHaveValue("Keep this conversation draft");
  } finally {
    release();
    server.close();
  }
});

function fortyHits(server: Awaited<ReturnType<typeof installCommsSearchApi>>) {
  return Array.from({ length: 40 }, (_, index) => ({
    ...server.primaryHit,
    message_id: `7c000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    seq: index + 1,
    excerpt: `Server result ${index + 1}`,
    matches: [],
  }));
}

test("search scrolls 40 hits with overlap, retries a failed page, and resets on changed words", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const server = await installCommsSearchApi(page);
  const hits = fortyHits(server);
  const offsets: string[] = [];
  let failNext = false;
  server.setSearchReply((url) => {
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 25);
    if (
      url.searchParams.get("has") === "record" &&
      limit === 100 &&
      url.searchParams.get("q") === ""
    )
      return { items: [] };
    offsets.push(`${offset}:${limit}`);
    if (failNext) {
      failNext = false;
      return { status: 503 };
    }
    return { items: hits.slice(offset, offset + limit), total: hits.length };
  });
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    const dialog = await openSearch(page);
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    const results = dialog.getByRole("button", {
      name: /Open message from/,
    });
    await expect(results).toHaveCount(25);
    expect(offsets).toEqual(["0:25"]);
    await expect(
      dialog.getByRole("button", { name: "Next results", exact: true }),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "Previous results", exact: true }),
    ).toHaveCount(0);

    failNext = true;
    const scroll = dialog.locator('[data-slot="search-results-scroll"]');
    await scroll.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(
      dialog.getByText("More results could not be loaded.", { exact: true }),
    ).toBeVisible();
    await expect(results).toHaveCount(25);
    await dialog
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    await expect(results).toHaveCount(40);
    await expect(
      dialog.getByText("End of list", { exact: true }),
    ).toBeVisible();
    expect(offsets).toEqual(["0:25", "20:25", "20:25"]);
    await expect(
      dialog.getByText("Server result 40", { exact: true }),
    ).toBeVisible();

    await dialog
      .getByRole("textbox", { name: "What", exact: true })
      .fill("changed");
    await expect(results).toHaveCount(0);
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(results).toHaveCount(25);
    expect(offsets.at(-1)).toBe("0:25");
    expect(server.searchRequests.at(-1)?.searchParams.get("q")).toBe("changed");
  } finally {
    server.close();
  }
});

test("on a phone search loads its next page with Load more and focuses the first new hit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const server = await installCommsSearchApi(page);
  const hits = fortyHits(server);
  const offsets: string[] = [];
  server.setSearchReply((url) => {
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 25);
    if (
      url.searchParams.get("has") === "record" &&
      limit === 100 &&
      url.searchParams.get("q") === ""
    )
      return { items: [] };
    offsets.push(`${offset}:${limit}`);
    return { items: hits.slice(offset, offset + limit), total: hits.length };
  });
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    const dialog = await openSearch(page);
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    const results = dialog.getByRole("button", {
      name: /Open message from/,
    });
    await expect(results).toHaveCount(25);
    const loadMore = dialog.getByRole("button", {
      name: "Load more",
      exact: true,
    });
    await expect(loadMore).toBeVisible();
    await loadMore.focus();
    await page.keyboard.press("Enter");
    await expect(results).toHaveCount(40);
    expect(offsets).toEqual(["0:25", "20:25"]);
    await expect(
      dialog
        .locator('[data-hit-id="7c000000-0000-4000-8000-000000000026"] button')
        .first(),
    ).toBeFocused();
    await expect(
      dialog.getByText("End of list", { exact: true }),
    ).toBeVisible();
  } finally {
    server.close();
  }
});

test("a 404 on a later search page keeps another search's cached rows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const server = await installCommsSearchApi(page);
  const alpha = {
    ...server.primaryHit,
    message_id: "7c000000-0000-4000-8000-0000000000a1",
    excerpt: "Alpha result",
    matches: [],
  };
  const hits = fortyHits(server);
  let alphaRequests = 0;
  server.setSearchReply(async (url) => {
    const q = url.searchParams.get("q");
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 25);
    if (q === "alpha") {
      alphaRequests += 1;
      return { items: [alpha], total: 1 };
    }
    if (q === "beta" && offset > 0) return { status: 404 };
    return { items: hits.slice(offset, offset + limit), total: hits.length };
  });
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    const dialog = await openSearch(page);
    const what = dialog.getByRole("textbox", { name: "What", exact: true });
    await what.fill("alpha");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(
      dialog.getByText("Alpha result", { exact: true }),
    ).toBeVisible();
    expect(alphaRequests).toBe(1);

    await what.fill("beta");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    const results = dialog.getByRole("button", {
      name: /Open message from/,
    });
    await expect(results).toHaveCount(25);
    const scroll = dialog.locator('[data-slot="search-results-scroll"]');
    await scroll.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(
      dialog.getByText("Search could not be loaded. Try again."),
    ).toBeVisible();
    await expect(results).toHaveCount(0);

    // A 404 on one search does not deny another search's cached rows.
    await what.fill("alpha");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(
      dialog.getByText("Alpha result", { exact: true }),
    ).toBeVisible();
    expect(alphaRequests).toBe(1);
  } finally {
    server.close();
  }
});

test("a 403 on a cold first search clears other cached searches until Try again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const server = await installCommsSearchApi(page);
  const alpha = {
    ...server.primaryHit,
    message_id: "7c000000-0000-4000-8000-0000000000a1",
    excerpt: "Alpha result",
    matches: [],
  };
  let alphaRequests = 0;
  let holdAlpha: Promise<void> | null = null;
  let releaseAlpha = () => {};
  server.setSearchReply(async (url) => {
    const q = url.searchParams.get("q");
    if (q === "alpha") {
      alphaRequests += 1;
      if (holdAlpha) await holdAlpha;
      return { items: [alpha], total: 1 };
    }
    if (q === "gamma") return { status: 403 };
    return { items: [], total: 0 };
  });
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    const dialog = await openSearch(page);
    const what = dialog.getByRole("textbox", { name: "What", exact: true });
    await what.fill("alpha");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(
      dialog.getByText("Alpha result", { exact: true }),
    ).toBeVisible();
    expect(alphaRequests).toBe(1);

    await what.fill("gamma");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(
      dialog.getByText("Search could not be loaded. Try again."),
    ).toBeVisible();
    await expect(dialog.getByText("Alpha result", { exact: true })).toHaveCount(
      0,
    );

    const gate = new Promise<void>((resolve) => {
      releaseAlpha = resolve;
    });
    holdAlpha = gate;
    await what.fill("alpha");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(dialog.getByText("Alpha result", { exact: true })).toHaveCount(
      0,
    );
    expect(alphaRequests).toBeGreaterThan(1);
    releaseAlpha();
    await expect(
      dialog.getByText("Alpha result", { exact: true }),
    ).toBeVisible();
  } finally {
    releaseAlpha();
    server.close();
  }
});

test("search opens a reply through existing message/thread navigation", async ({
  page,
}) => {
  const server = await installCommsSearchApi(page);
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    const dialog = await openSearch(page);
    await dialog
      .getByRole("textbox", { name: "What", exact: true })
      .fill("thread");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await dialog
      .getByRole("button", {
        name: "Open message from Search owner in Search dispatch",
      })
      .click();
    await expect(page).toHaveURL(
      (url) => url.searchParams.get("message") === server.replyHit.message_id,
    );
    const thread = page.getByRole("region", {
      name: "Thread conversation",
    });
    await expect(thread).toBeVisible();
    await expect(
      thread.getByText("Thread needle reply", { exact: true }),
    ).toBeVisible();
  } finally {
    server.close();
  }
});

test("search refusal hides cached excerpts and distinguishes retry from an empty result", async ({
  page,
}) => {
  const server = await installCommsSearchApi(page);
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    const dialog = await openSearch(page);
    await dialog
      .getByRole("textbox", { name: "What", exact: true })
      .fill("comet");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(
      dialog.getByRole("button", { name: /Open message from/ }),
    ).toHaveCount(1);
    server.setSearchReply(() => ({ status: 403 }));
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(dialog.getByRole("alert")).toContainText(
      "Search could not be loaded",
    );
    await expect(
      dialog.getByRole("button", { name: /Open message from/ }),
    ).toHaveCount(0);
    await expect(
      dialog.getByText("PRIVATE FAILURE TEXT MUST NOT BE SHOWN"),
    ).toHaveCount(0);
    await expect(
      dialog.getByText("No messages match these filters."),
    ).toHaveCount(0);
    server.setSearchReply(() => ({ items: [] }));
    await dialog
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    await expect(
      dialog.getByText("No messages match these filters."),
    ).toBeVisible();
  } finally {
    server.close();
  }
});

test("a late search response cannot replace newer criteria", async ({
  page,
}) => {
  const server = await installCommsSearchApi(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.setSearchReply(async (url) => {
    if (url.searchParams.get("q") === "slow") {
      await held;
      return {
        items: [
          { ...server.primaryHit, excerpt: "Old query canary", matches: [] },
        ],
      };
    }
    return {
      items: [
        {
          ...server.primaryHit,
          excerpt:
            url.searchParams.get("q") === "needle"
              ? "Needle query result"
              : "Comet query result",
          matches: [],
        },
      ],
    };
  });
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    const dialog = await openSearch(page);
    await dialog
      .getByRole("textbox", { name: "What", exact: true })
      .fill("slow");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect.poll(() => server.searchRequests.length).toBe(1);
    await dialog
      .getByRole("textbox", { name: "What", exact: true })
      .fill("comet");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(
      dialog.getByText("Comet query result", { exact: true }),
    ).toBeVisible();
    release();
    await expect(dialog.getByText("Old query canary")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole("textbox", { name: "What", exact: true })
      .fill("needle");
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("textbox", { name: "What", exact: true }),
    ).toHaveValue("needle");
    await expect(
      dialog.getByRole("button", { name: /Open message from/ }),
    ).toHaveCount(0);
    expect(server.searchRequests).toHaveLength(2);
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(
      dialog.getByText("Needle query result", { exact: true }),
    ).toBeVisible();
    expect(server.searchRequests.at(-1)?.searchParams.get("q")).toBe("needle");
  } finally {
    release();
    server.close();
  }
});

for (const boundary of ["account", "organization"] as const)
  test(`search state and delayed bytes do not cross the ${boundary} boundary`, async ({
    page,
  }) => {
    const identity = await searchIdentity(page);
    const old = await installCommsSearchApi(page, {
      prefix: "Old identity canary",
    });
    const nextUser =
      boundary === "account"
        ? "7a000000-0000-4000-8000-000000000003"
        : identity.state.userId;
    const nextOrg =
      boundary === "organization"
        ? identity.other.org_id
        : identity.primary.org_id;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    old.setSearchReply(async () => {
      await waiting;
      return { items: [old.primaryHit] };
    });
    let next: Awaited<ReturnType<typeof installCommsSearchApi>> | undefined;
    try {
      await page.goto(`/comms?conversation=${old.room}`);
      const dialog = await openSearch(page);
      await dialog
        .getByRole("textbox", { name: "What", exact: true })
        .fill("old private query");
      await dialog
        .getByRole("button", { name: "Search messages", exact: true })
        .click();
      await expect.poll(() => old.searchRequests.length).toBe(1);
      next = await installCommsSearchApi(page, {
        userId: nextUser,
        orgId: nextOrg,
        prefix: "New identity content",
        workspaceEvents: false,
      });
      if (boundary === "account") {
        identity.state.userId = nextUser;
        await page.evaluate(() =>
          window.dispatchEvent(new FocusEvent("focus")),
        );
      } else {
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: /^Organization:/ }).click();
        await page.getByRole("menuitem", { name: /^Search partner/ }).click();
      }
      await expect(dialog).toBeHidden();
      release();
      if (boundary === "organization")
        await page
          .getByRole("link", { name: "OpenComms", exact: true })
          .click();
      await expect(
        page.getByRole("button", { name: "Search messages", exact: true }),
      ).toBeVisible();
      const fresh = await openSearch(page);
      await expect(
        fresh.getByRole("textbox", { name: "What", exact: true }),
      ).toHaveValue("");
      await expect(fresh.getByText("Old identity canary")).toHaveCount(0);
      await expect(fresh.getByText("old private query")).toHaveCount(0);
    } finally {
      release();
      old.close();
      next?.close();
    }
  });

test("search keeps shortcut focus, phone Conversation menu and readable light/dark results", async ({
  page,
}, info) => {
  const server = await installCommsSearchApi(page);
  try {
    await page.goto(`/comms?conversation=${server.room}`);
    // Focus is the existing shortcut contract; no second shortcut listener is introduced.
    const entry = page.getByRole("button", {
      name: "Search messages",
      exact: true,
    });
    await expect(entry).toBeEnabled();
    await entry.focus();
    await expect(entry).toBeFocused();
    await entry.press("Enter");
    const dialog = page.getByRole("dialog", {
      name: "Search messages",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("textbox", { name: "What", exact: true }),
    ).toBeFocused();
    await dialog
      .getByRole("textbox", { name: "What", exact: true })
      .fill("comet");
    await dialog
      .getByRole("button", { name: "Search messages", exact: true })
      .click();
    await expect(
      dialog.getByRole("button", { name: /Open message from/ }),
    ).toBeVisible();
    for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({
        width,
        height: width < 768 ? 844 : 900,
      });
      for (const dark of [false, true]) {
        await page.evaluate(
          (dark) => document.documentElement.classList.toggle("dark", dark),
          dark,
        );
        await expectNoHorizontalScroll(page);
        if (process.env.SLATEOPS_S30_VISUAL === "1")
          await dialog.screenshot({
            path: info.outputPath(
              `search-${width}-${dark ? "dark" : "light"}.png`,
            ),
          });
      }
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Conversation menu", exact: true }),
    ).toBeFocused();
    await page
      .getByRole("button", { name: "Conversation menu", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Search messages", exact: true }),
    ).toBeVisible();
  } finally {
    server.close();
  }
});
