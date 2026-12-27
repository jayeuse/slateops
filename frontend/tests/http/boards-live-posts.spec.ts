import {
  authMeBody,
  defaultOrganization,
  expect,
  expectNoHorizontalScroll,
  expectNoPageScroll,
  settleReact,
  test,
  type Locator,
  type Page,
  isEventStream,
  answeredCode,
  answeredHeaders,
  expectAnsweredReference,
  heldResponse,
} from "./helpers/test";
import {
  installOpenViewEventSource,
  sendOpenViewEvent,
} from "./helpers/openview-event-source";
import { applyAppearancePreferences } from "../../src/lib/appearance-preferences";
import { pageOf } from "../helpers/pagination";
import { wireBoard, wireWorkspace } from "../helpers/wire";

const boardId = "00000000-0000-4000-8000-000000000001";
const otherBoardId = "00000000-0000-4000-8000-000000000002";
const otherUserId = "00000000-0000-4000-8000-000000000007";
const postId = "00000000-0000-4000-8000-000000000003";
const authorId = "00000000-0000-4000-8000-000000000004";
const viewerId = otherUserId;
const publishedAt = "2026-09-23T00:00:00Z";

const wirePost = {
  id: postId,
  board_id: boardId,
  author_id: authorId,
  title: "Published safety update",
  body: "Use the new entrance.",
  links: [],
  status: "published",
  publish_at: publishedAt,
  expires_at: null,
  pinned: true,
  important: false,
  has_file: false,
  has_image: false,
  post_revision: null,
  board_revision: 4,
  publication_number: 1,
  published_at: publishedAt,
  edited: false,
  created_at: publishedAt,
  updated_at: publishedAt,
};

const browserPost = {
  ...wirePost,
  body: "Use the new entrance.\n<script>not markup</script>",
};

const browserBoard = wireBoard({
  id: boardId,
  name: "Operations board",
  description: "Current authorized workspace content",
  revision: 4,
  level: "write",
  created_at: publishedAt,
  updated_at: publishedAt,
});

function wirePage(items: unknown[]) {
  return { ...pageOf(items, { limit: 25 }), board_revision: 4 };
}

/** The Posts list panel, a row's open button, and the reading pane. */
function postList(page: Page) {
  return page.getByRole("region", { name: "Posts", exact: true });
}
/** The list behind an open dialog, which hides it from the role tree. */
function hiddenPostList(page: Page) {
  return page.getByRole("region", {
    name: "Posts",
    exact: true,
    includeHidden: true,
  });
}
function postRow(page: Page, title: string) {
  return postList(page).getByRole("article", { name: title, exact: true });
}
function headlineButton(page: Page, title: string) {
  return postList(page).getByRole("button", {
    name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`),
  });
}
function postPane(page: Page, title: string) {
  return page.getByRole("article", { name: title, exact: true });
}

function versionRow(history: Locator, number: number) {
  return history.getByRole("listitem").filter({
    has: history
      .page()
      .getByRole("button", { name: new RegExp(`Version ${number}`) }),
  });
}

async function expectPostAppearanceMatrix(
  page: Page,
  assertState: () => Promise<void>,
) {
  const previous = await page.evaluate(() => ({
    mode: document.documentElement.classList.contains("dark")
      ? ("dark" as const)
      : ("light" as const),
    reduceMotion: document.documentElement.dataset.motion === "reduced",
  }));
  try {
    for (const mode of ["light", "dark"] as const) {
      await page.evaluate(applyAppearancePreferences, {
        mode,
        reduceMotion: true,
      });
      const originalViewport = page.viewportSize();
      const originalScrollY = await page.evaluate(() => window.scrollY);
      try {
        await page.evaluate(() => window.scrollTo(0, 0));
        for (const viewport of [
          { width: 1440, height: 900 },
          { width: 390, height: 844 },
        ]) {
          await page.setViewportSize(viewport);
          await assertState();
        }
      } finally {
        if (originalViewport) await page.setViewportSize(originalViewport);
        await page.evaluate((y) => window.scrollTo(0, y), originalScrollY);
      }
    }
  } finally {
    await page.evaluate(applyAppearancePreferences, previous);
  }
}

async function expectPostMotionMatrix(page: Page, anchor?: Locator) {
  await page.evaluate(() => document.fonts.ready);
  await expectPostAppearanceMatrix(page, async () => {
    if (anchor) {
      await anchor.evaluate((element) =>
        element.scrollIntoView({ block: "center", behavior: "instant" }),
      );
      await expect(anchor).toBeInViewport();
    }
    await expect(page.locator("html")).toHaveAttribute(
      "data-motion",
      "reduced",
    );
  });
}

async function installPostBrowserApi(page: Page) {
  let authorChoices = [{ id: authorId, label: "Avery" }];
  let currentViewerId = viewerId;
  const authorRequests: string[] = [];
  let authorFailure = 0;
  let publishedItems: Record<string, unknown>[] = [browserPost];
  let detailPost: Record<string, unknown> = browserPost;
  const revisionIds = [
    "00000000-0000-4000-8000-000000000011",
    "00000000-0000-4000-8000-000000000012",
  ];
  const revision = (number: 1 | 2) => ({
    id: revisionIds[number - 1],
    post_id: postId,
    publication_number: number,
    author_id: authorId,
    title: number === 2 ? "Published safety update" : "Safety update draft",
    published_at: publishedAt,
  });

  await page.route("**/api/**", (route) =>
    isEventStream(route)
      ? route.fallback()
      : route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Unmocked post test API route" }),
        }),
  );
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        organization_id: defaultOrganization.org_id,
        user_id: currentViewerId,
        default_organization_blocked: null,
        setup_required: false,
      }),
    }),
  );
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: currentViewerId,
        role: "member",
        access: [],
        default_organization_blocked: null,
      }),
    }),
  );
  await page.route("**/api/workspace", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        wireWorkspace({
          today: "2026-09-23",
        }),
      ),
    }),
  );
  await page.route("**/api/views/data-sources**", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(pageOf([], { limit: 25 })),
    }),
  );
  await page.route("**/api/boards**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const prefix = `/api/boards/${boardId}`;
    const reply = (status: number, body: unknown) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (path === "/api/boards")
      return reply(
        200,
        pageOf(
          [
            browserBoard,
            {
              ...browserBoard,
              id: otherBoardId,
              name: "Second operations board",
            },
          ],
          { limit: 25 },
        ),
      );
    const secondPrefix = `/api/boards/${otherBoardId}`;
    if (path === secondPrefix)
      return reply(200, {
        ...browserBoard,
        id: otherBoardId,
        name: "Second operations board",
      });
    if (path === `${secondPrefix}/my-access`)
      return reply(200, {
        level: "write",
        read: true,
        write: true,
        manage: false,
      });
    if (path === `${secondPrefix}/posts`)
      return reply(
        200,
        wirePage([
          {
            ...browserPost,
            board_id: otherBoardId,
            title: "Second published update",
          },
        ]),
      );
    if (path === `${secondPrefix}/post-authors`) {
      const ids = url.searchParams.getAll("ids");
      const items =
        ids.length === 0 || ids.includes(authorId)
          ? [{ id: authorId, label: "Morgan second board" }]
          : [];
      return reply(
        200,
        pageOf(items, { limit: Number(url.searchParams.get("limit") ?? 25) }),
      );
    }
    if (path === `${prefix}/my-access`)
      return reply(200, {
        level: "write",
        read: true,
        write: true,
        manage: false,
      });
    if (path === `${prefix}/post-authors`) {
      authorRequests.push(url.search);
      if (authorFailure) return reply(authorFailure, { detail: "Unavailable" });
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const search = (url.searchParams.get("search") ?? "").toLocaleLowerCase();
      const ids = url.searchParams.getAll("ids");
      const filtered = authorChoices.filter(
        (choice) =>
          choice.label.toLocaleLowerCase().includes(search) &&
          (ids.length === 0 || ids.includes(choice.id)),
      );
      const items = filtered.slice(offset, offset + limit);
      return reply(
        200,
        pageOf(items, {
          limit,
          offset,
          total: filtered.length,
          hasMore: offset + items.length < filtered.length,
        }),
      );
    }
    if (path === `${prefix}/posts`) {
      const view = url.searchParams.get("view");
      const author = url.searchParams.get("author_id");
      const search = (url.searchParams.get("search") ?? "")
        .trim()
        .toLocaleLowerCase();
      const authorNameById = new Map(
        authorChoices.map((choice) => [
          choice.id,
          choice.label.toLocaleLowerCase(),
        ]),
      );
      const items =
        view === "published"
          ? publishedItems.filter(
              (post) =>
                (!author || post.author_id === author) &&
                (!search ||
                  String(post.title ?? "")
                    .toLocaleLowerCase()
                    .includes(search) ||
                  String(post.body ?? "")
                    .toLocaleLowerCase()
                    .includes(search) ||
                  (
                    authorNameById.get(String(post.author_id ?? "")) ?? ""
                  ).includes(search)),
            )
          : [];
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const visible = items.slice(offset, offset + limit);
      return reply(200, {
        ...wirePage(visible),
        pagination: {
          limit,
          offset,
          count: visible.length,
          total: items.length,
          has_more: offset + visible.length < items.length,
          total_is_capped: false,
        },
      });
    }
    if (
      path === `${prefix}/posts/${postId}` &&
      url.searchParams.get("view") === "published"
    )
      return reply(200, detailPost);
    if (path === `${prefix}/posts/${postId}/revisions`)
      return reply(200, { post_id: postId, items: [revision(2), revision(1)] });
    for (const number of [1, 2] as const)
      if (
        path ===
        `${prefix}/posts/${postId}/revisions/${revisionIds[number - 1]}`
      )
        return reply(200, {
          ...revision(number),
          body:
            number === 2 ? "Use the new entrance." : "Use the old entrance.",
          links: [],
          expires_at: null,
        });
    if (path.endsWith("/attachments") || path.endsWith("/record-links"))
      return reply(200, {
        items: [],
        limit: Number(url.searchParams.get("limit") ?? 25),
        offset: Number(url.searchParams.get("offset") ?? 0),
        has_more: false,
      });
    if (path === prefix) return reply(200, browserBoard);
    return reply(404, { detail: "Unmocked post test API route" });
  });

  return {
    authorRequests,
    setAuthorFailure(status: number) {
      authorFailure = status;
    },
    setAuthorChoices(choices: typeof authorChoices) {
      authorChoices = choices;
    },
    setPublishedItems(items: typeof publishedItems) {
      publishedItems = items;
    },
    setDetailPost(post: typeof detailPost) {
      detailPost = post;
    },
    setViewerId(id: string) {
      currentViewerId = id;
    },
  };
}

test("a ?post= link opens the post in the reading pane, survives reload, and keeps other parameters", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  api.setPublishedItems([]);
  const href = `/boards?board=${boardId}&section=posts&post=${postId}&event=${otherBoardId}&keep=chosen`;
  await page.goto(href);
  const reader = postPane(page, browserPost.title);
  await expect(reader).toBeVisible();
  await expect(
    reader.getByText(browserPost.body, { exact: true }),
  ).toBeVisible();
  await expect(reader.locator("script")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.reload();
  await expect(reader).toBeVisible();
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("post") === postId &&
      url.searchParams.get("board") === boardId &&
      url.searchParams.get("section") === "posts" &&
      url.searchParams.get("event") === otherBoardId &&
      url.searchParams.get("keep") === "chosen",
  );
  await expect(
    postList(page).getByRole("heading", { name: "No published posts yet" }),
  ).toBeVisible();
});

test("a ?post= link to an invalid, missing, or denied post shows one unavailable state without private content", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  api.setPublishedItems([]);
  const reads: string[] = [];
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname.startsWith(
        `/api/boards/${boardId}/posts/`,
      )
    )
      reads.push(request.url());
  });
  await page.goto(`/boards?board=${boardId}&section=posts&post=invalid`);
  const unavailable = page.getByRole("article", {
    name: "This post is not available.",
    exact: true,
  });
  await expect(unavailable).toBeVisible();
  expect(reads).toEqual([]);
  for (const status of [403, 404]) {
    await page.route(
      `**/api/boards/${boardId}/posts/${postId}?view=published`,
      (route) =>
        route.fulfill({ status, json: { detail: "Private post title" } }),
    );
    await page.goto(`/boards?board=${boardId}&section=posts&post=${postId}`);
    await expect(unavailable).toBeVisible();
    await expect(unavailable).toContainText(
      "It may have been removed, or you may not have access.",
    );
    await expect(page.getByText("Private post title")).toHaveCount(0);
    await expect(page.getByText(browserPost.body)).toHaveCount(0);
    await expect(
      unavailable.getByRole("button", { name: "Try again" }),
    ).toHaveCount(0);
  }
});

test("a failed post read retries in the pane", async ({ page }) => {
  const api = await installPostBrowserApi(page);
  api.setPublishedItems([]);
  let available = false;
  await page.route(
    `**/api/boards/${boardId}/posts/${postId}?view=published`,
    (route) =>
      route.fulfill(
        available
          ? { json: browserPost }
          : { status: 503, json: { detail: "Unavailable" } },
      ),
  );
  await page.goto(`/boards?board=${boardId}&section=posts&post=${postId}`);
  const unavailable = page.getByRole("article", {
    name: "This post is not available.",
  });
  await expect(unavailable).toBeVisible();
  available = true;
  await unavailable.getByRole("button", { name: "Try again" }).click();
  await expect(postPane(page, browserPost.title)).toBeVisible();
});

test("a late read of a post that is no longer open never replaces the open post", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  const nextPost = {
    ...browserPost,
    id: otherBoardId,
    title: "Second public update",
    body: "Use the west entrance.",
  };
  api.setPublishedItems([nextPost]);
  await page.route(
    `**/api/boards/${boardId}/posts/${otherBoardId}?view=published`,
    (route) => route.fulfill({ json: nextPost }),
  );
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    `**/api/boards/${boardId}/posts/${postId}?view=published`,
    async (route) => {
      await held;
      await route.fulfill({ json: browserPost });
    },
  );
  const requested = page.waitForRequest(
    `**/api/boards/${boardId}/posts/${postId}?view=published`,
  );
  await page.goto(`/boards?board=${boardId}&section=posts&post=${postId}`);
  await requested;
  await page.goto(
    `/boards?board=${boardId}&section=posts&post=${otherBoardId}`,
  );
  const nextReader = postPane(page, nextPost.title);
  await expect(nextReader).toBeVisible();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("post") === otherBoardId,
  );
  release();
  await expect(
    nextReader.getByText(nextPost.body, { exact: true }),
  ).toBeVisible();
  await expect(postPane(page, browserPost.title)).toHaveCount(0);
});

test("announcement wall orders pinned lead, pinned recent, three recent, and date-grouped headlines", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  const make = (
    id: number,
    title: string,
    date: string,
    pinned = false,
    extra = {},
  ) => ({
    ...browserPost,
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    title,
    pinned,
    published_at: date,
    updated_at: date,
    ...extra,
  });
  api.setPublishedItems([
    make(1, "Newest regular post", "2026-11-18T10:00:00Z"),
    make(2, "Newest pinned post", "2026-11-17T10:00:00Z", true, {
      important: true,
    }),
    make(3, "Second regular post", "2026-11-16T10:00:00Z", false, {
      has_file: true,
    }),
    make(4, "Older pinned post", "2026-11-15T10:00:00Z", true, {
      has_image: true,
    }),
    make(5, "Headline one", "2026-11-14T10:00:00Z"),
    make(6, "Headline two", "2026-11-13T10:00:00Z"),
    make(7, "Headline three", "2026-10-29T10:00:00Z", false, {
      expires_at: "2026-10-30T10:00:00Z",
    }),
  ]);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const wall = postList(page);
  const articles = wall.getByRole("article");
  await expect(articles).toHaveCount(7);
  await expect(articles.nth(0)).toContainText("Newest pinned post");
  await expect(articles.nth(0)).toContainText("Pinned");
  await expect(articles.nth(0)).toContainText("Important");
  await expect(articles.nth(0)).toContainText("Avery");
  await expect(articles.nth(1)).toContainText("Older pinned post");
  await expect(articles.nth(1)).toContainText("Has picture");
  await expect(articles.nth(2)).toContainText("Newest regular post");
  await expect(articles.nth(3)).toContainText("Second regular post");
  await expect(articles.nth(3)).toContainText("Has file");
  await expect(
    wall.getByRole("heading", { name: "Earlier in November" }),
  ).toBeVisible();
  await expect(wall.getByRole("heading", { name: "October" })).toBeVisible();
  await expect(headlineButton(page, "Headline three")).toContainText("Expired");
  await expect(wall).not.toContainText("UTC");
  await expect(page.getByRole("button", { name: "Back to posts" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: /^Filters/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Sort:/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "More filters" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: /^Search$/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Manage posts" })).toHaveCount(
    0,
  );
  await expect(wall.getByText("Rows per page")).toHaveCount(0);
  await expect(articles.nth(0).locator("script")).toHaveCount(0);

  // Two opened headlines both stay open, and focus stays on the toggled button.
  const h1 = headlineButton(page, "Headline one");
  const h2 = headlineButton(page, "Headline two");
  await h1.click();
  await expect(h1).toHaveAttribute("aria-expanded", "true");
  await expect(h1).toBeFocused();
  await h2.click();
  await expect(h2).toHaveAttribute("aria-expanded", "true");
  await expect(h1).toHaveAttribute("aria-expanded", "true");
  await expect(h2).toBeFocused();

  api.setPublishedItems([]);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  await expect(
    wall.getByRole("heading", { name: "No published posts yet" }),
  ).toBeVisible();
  await expect(articles).toHaveCount(0);
});

test("a row's author uses only an authorized label or a generic fallback", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  await expect(
    postList(page).getByText("Avery", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(authorId, { exact: true })).toHaveCount(0);

  api.setAuthorChoices([]);
  await page.reload();
  await expect(
    postList(page).getByText("Author unavailable", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(authorId, { exact: true })).toHaveCount(0);
});

test("an edited post opens its edit history and each earlier version", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  const edited = { ...browserPost, publication_number: 2, edited: true };
  api.setPublishedItems([edited]);
  api.setDetailPost(edited);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const reader = postPane(page, browserPost.title);
  await reader.getByRole("button", { name: "Edited", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit history" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: /Version 2 · current/ }),
  ).toHaveAttribute("aria-current", "true");
  await expect(dialog.getByText("Use the new entrance.")).toBeVisible();
  await dialog.getByRole("button", { name: /Version 1/ }).click();
  await expect(dialog.getByText("Use the old entrance.")).toBeVisible();
  await expect(
    dialog.getByRole("heading", { name: "Safety update draft" }),
  ).toBeVisible();
});

test.describe("Boards workspace regional post dates", () => {
  test.use({ locale: "en-US", timezoneId: "UTC" });
  test("rows, the reading pane and edit history use the workspace date and timezone", async ({
    page,
  }) => {
    const api = await installPostBrowserApi(page);
    const edited = { ...browserPost, publication_number: 2, edited: true };
    api.setPublishedItems([edited]);
    api.setDetailPost(edited);
    await page.route("**/api/workspace", (route) =>
      route.fulfill({
        json: wireWorkspace({
          today: "2026-09-23",
          locale: "fr-FR",
          timezone: "America/Los_Angeles",
        }),
      }),
    );
    await page.goto(`/boards?board=${boardId}&section=posts`);
    const reader = postPane(page, "Published safety update");
    await expect(reader.locator("time").first()).toContainText("22 sept.");
    await expect(reader.locator("time").first()).toHaveAttribute(
      "title",
      /22 sept(?:embre|\.) 2026.*17:00/,
    );
    await reader.getByRole("button", { name: "Edited", exact: true }).click();
    const history = page.getByRole("dialog", {
      name: "Edit history",
      exact: true,
    });
    await expect(
      history.getByRole("button", { name: /Version 2/ }),
    ).toContainText(/22 sept\. 2026.*17:00/);
  });
});

test("a post published once shows no edit history", async ({ page }) => {
  await installPostBrowserApi(page);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const reader = postPane(page, "Published safety update");
  await expect(reader).toBeVisible();
  await expect(reader.getByRole("button", { name: "Edited" })).toHaveCount(0);
  await reader.getByRole("button", { name: "More post actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Edit history" }),
  ).toHaveCount(0);
});

test("search shows a plain result list with marked words and count, and Load more appends page two", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  api.setAuthorChoices([
    { id: authorId, label: "Avery" },
    { id: "00000000-0000-4000-8000-000000000099", label: "Zora" },
  ]);
  api.setPublishedItems([
    browserPost,
    ...Array.from({ length: 50 }, (_, index) => ({
      ...browserPost,
      id: `00000000-0000-4000-8000-${String(index + 200).padStart(12, "0")}`,
      author_id: "00000000-0000-4000-8000-000000000099",
      title: `Daily update ${index + 1}`,
      pinned: false,
    })),
  ]);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  await expect(postList(page).getByRole("article")).toHaveCount(50);
  await postList(page)
    .getByRole("button", { name: "Load more", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(postList(page).getByRole("article")).toHaveCount(51);

  await postList(page)
    .getByRole("searchbox", { name: "Search posts" })
    .fill("safety");
  await expect(postList(page).getByText("1 post matches")).toBeVisible();
  await expect(postList(page).locator("mark").first()).toHaveText("safety");
  await expect(postList(page).getByRole("article")).toHaveCount(1);
});

/** A board of `count` posts whose list reads the test can hold or fail. */
async function installLongPostList(page: Page, count: number) {
  const api = await installPostBrowserApi(page);
  api.setPublishedItems(
    Array.from({ length: count }, (_, index) => ({
      ...browserPost,
      id: `00000000-0000-4000-8000-${String(index + 200).padStart(12, "0")}`,
      title: `Daily update ${index + 1}`,
      pinned: false,
    })),
  );
  const reads: string[] = [];
  const control = {
    status: 200,
    gate: Promise.resolve(),
  };
  await page.route(`**/api/boards/${boardId}/posts?**`, async (route) => {
    const url = new URL(route.request().url());
    reads.push(
      `${url.searchParams.get("offset")}:${url.searchParams.get("limit")}`,
    );
    const { status, gate } = control;
    await gate;
    if (status !== 200)
      return route.fulfill({ status, json: { detail: "Unavailable" } });
    return route.fallback();
  });
  return {
    api,
    reads,
    control,
    hold() {
      let release = () => {};
      control.gate = new Promise<void>((resolve) => {
        release = () => {
          control.gate = Promise.resolve();
          resolve();
        };
      });
      return () => release();
    },
  };
}

test("Load more keeps the loaded posts on screen while the next page loads or fails", async ({
  page,
}) => {
  const list = await installLongPostList(page, 60);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const wall = postList(page);
  const articles = wall.getByRole("article");
  const more = wall.getByRole("button", { name: "Load more", exact: true });
  await expect(articles).toHaveCount(50);

  const release = list.hold();
  list.control.status = 503;
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(wall.getByText("Loading more…", { exact: true })).toBeVisible();
  await expect(articles).toHaveCount(50);
  release();
  await expect(
    wall.getByText("Could not refresh posts. Try again.", { exact: true }),
  ).toBeVisible();
  await expect(articles).toHaveCount(50);

  list.control.status = 200;
  await wall.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(articles).toHaveCount(60);
  await expect(wall.getByText("End of list", { exact: true })).toBeVisible();
});

test("a live update keeps every loaded post frozen and reads page 1 once", async ({
  page,
}) => {
  await installOpenViewEventSource(page);
  const list = await installLongPostList(page, 60);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const wall = postList(page);
  const articles = wall.getByRole("article");
  await wall.getByRole("button", { name: "Load more", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(articles).toHaveCount(60);

  const release = list.hold();
  const before = list.reads.length;
  await sendOpenViewEvent(page, "invalidate", {
    entity: "board_posts",
    board_id: boardId,
  });
  await expect
    .poll(() => list.reads.slice(before).filter((entry) => entry !== "0:1"))
    .toEqual(["0:50"]);
  await expect(articles).toHaveCount(60);
  release();
  await expect(
    wall.getByText("New updates available", { exact: true }),
  ).toBeVisible();
  await expect(articles).toHaveCount(60);
  await wall.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(articles).toHaveCount(50);
});

test("a failed first read shows its reference, and a failed refresh keeps the loaded posts", async ({
  page,
}) => {
  await installOpenViewEventSource(page);
  const list = await installLongPostList(page, 3);
  let failing = true;
  await page.route(`**/api/boards/${boardId}/posts?**`, (route) =>
    failing
      ? route.fulfill({
          status: 500,
          headers: answeredHeaders,
          json: { detail: "Private failure" },
        })
      : route.fallback(),
  );
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const wall = postList(page);
  const articles = wall.getByRole("article");
  await expectAnsweredReference(wall);
  await expect(page.getByText("Private failure")).toHaveCount(0);
  failing = false;
  await wall.getByRole("button", { name: /^(Retry|Try again)/ }).click();
  await expect(articles).toHaveCount(3);
  await expect(answeredCode(wall)).toHaveCount(0);

  list.control.status = 503;
  const refused = page.waitForResponse(
    (response) =>
      response.url().includes(`/api/boards/${boardId}/posts?`) &&
      response.status() === 503,
  );
  await sendOpenViewEvent(page, "invalidate", {
    entity: "board_posts",
    board_id: boardId,
  });
  await (await refused).finished();
  await settleReact(page);
  await expect(articles).toHaveCount(3);
  await expect(wall.getByText("Daily update 1", { exact: true })).toBeVisible();
});

test("a late answer for an earlier search never replaces the current results", async ({
  page,
}) => {
  await installLongPostList(page, 3);
  const late = heldResponse();
  const settled = heldResponse();
  await page.route(`**/api/boards/${boardId}/posts?**`, async (route) => {
    const search = new URL(route.request().url()).searchParams.get("search");
    if (!search) return route.fallback();
    if (search === "safety") {
      late.enter();
      await late.released;
    }
    await route
      .fulfill({
        json: {
          ...wirePage([{ ...browserPost, title: `Result for ${search}` }]),
          board_revision: 4,
        },
      })
      .catch(() => undefined);
    if (search === "safety") settled.enter();
  });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const wall = postList(page);
  await expect(wall.getByRole("article")).toHaveCount(3);
  const search = wall.getByRole("searchbox", {
    name: "Search posts",
    exact: true,
  });
  await search.fill("safety");
  await late.entered;
  // The posts of the earlier list are not results of this search.
  await expect(wall.getByText("Daily update 1", { exact: true })).toHaveCount(
    0,
  );
  await search.fill("policy");
  await expect(wall.getByText(/^Result for/)).toHaveText("Result for policy");
  late.release();
  await settled.entered;
  await expect(wall.getByText(/^Result for/)).toHaveText("Result for policy");
});

test("another verified account never sees the posts of the account before it", async ({
  page,
}) => {
  const list = await installLongPostList(page, 3);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const wall = postList(page);
  await expect(wall.getByText("Daily update 1", { exact: true })).toBeVisible();
  const release = list.hold();
  const before = list.reads.length;
  list.api.setViewerId("00000000-0000-4000-8000-000000000008");
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  await expect.poll(() => list.reads.length).toBeGreaterThan(before);
  await expect(page.getByText("Daily update 1", { exact: true })).toHaveCount(
    0,
  );
  release();
  await expect(wall.getByText("Daily update 1", { exact: true })).toBeVisible();
});

test("a refused Load more clears every loaded post, and Retry reads the first page", async ({
  page,
}) => {
  const list = await installLongPostList(page, 60);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const wall = postList(page);
  const articles = wall.getByRole("article");
  await expect(articles).toHaveCount(50);
  list.control.status = 403;
  await wall.getByRole("button", { name: "Load more", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(
    wall.getByText("Posts unavailable. Check your access or try again.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(articles).toHaveCount(0);
  await expect(page.getByText("Daily update 1", { exact: true })).toHaveCount(
    0,
  );
  list.control.status = 200;
  await wall.getByRole("button", { name: /^(Retry|Try again)/ }).click();
  await expect(articles).toHaveCount(50);
  expect(list.reads.at(-1)).toBe("0:50");
});

test("a refused Load more also hides an off-page post opened by its link", async ({
  page,
}) => {
  const list = await installLongPostList(page, 60);
  list.api.setDetailPost(browserPost);
  await page.goto(`/boards?board=${boardId}&section=posts&post=${postId}`);
  const wall = postList(page);
  await expect(postPane(page, browserPost.title)).toBeVisible();
  list.control.status = 403;
  await wall.getByRole("button", { name: "Load more", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(
    wall.getByText("Posts unavailable. Check your access or try again.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(postPane(page, browserPost.title)).toHaveCount(0);
  await expect(page.getByText(browserPost.title, { exact: true })).toHaveCount(
    0,
  );
});

test("archiving a post on page 2 takes out that post and keeps the other loaded posts", async ({
  page,
}) => {
  await installOpenViewEventSource(page);
  const api = await installS05PostApi(page);
  const others = Array.from({ length: 59 }, (_, index) => ({
    ...browserPost,
    id: `00000000-0000-4000-8000-${String(index + 200).padStart(12, "0")}`,
    title: `Daily update ${index + 1}`,
    pinned: false,
    board_revision: 4,
  }));
  const last = { ...browserPost, pinned: false, board_revision: 4 };
  await page.route(`**/api/boards/${boardId}/posts?**`, (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("view") !== "published") return route.fallback();
    const limit = Number(url.searchParams.get("limit"));
    const offset = Number(url.searchParams.get("offset"));
    const all = api.writes.length > 0 ? others : [...others, last];
    return route.fulfill({
      json: {
        ...pageOf(all.slice(offset, offset + limit), {
          limit,
          offset,
          total: all.length,
        }),
        board_revision: 4,
      },
    });
  });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const wall = postList(page);
  await expect(wall.getByRole("article")).toHaveCount(50);
  await wall.getByRole("button", { name: "Load more", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(wall.getByRole("article")).toHaveCount(60);

  await wall
    .getByRole("article", { name: browserPost.title, exact: true })
    .getByRole("button", { name: "More post actions" })
    .click();
  await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "Archive post?" })
    .getByRole("button", { name: "Archive post", exact: true })
    .click();
  await expect(page.getByText("Post archived", { exact: true })).toBeVisible();
  await expect(wall.getByRole("article")).toHaveCount(59);
  await expect(postPane(page, browserPost.title)).toHaveCount(0);
  await expect(
    wall.getByText("New updates available", { exact: true }),
  ).toHaveCount(0);
});

test("off-page authors keep their labels on the wall and in history", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  const label = "Zora published author";
  api.setAuthorChoices([
    ...Array.from({ length: 26 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}`,
      label: `First author ${index}`,
    })),
    { id: authorId, label },
  ]);
  const editedPost = { ...browserPost, publication_number: 2, edited: true };
  api.setPublishedItems([
    editedPost,
    ...Array.from({ length: 26 }, (_, index) => ({
      ...browserPost,
      id: `00000000-0000-4000-8000-${String(index + 200).padStart(12, "0")}`,
      author_id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}`,
      title: `First author ${index} update`,
    })),
  ]);
  api.setDetailPost(editedPost);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const list = postList(page);
  await expect(list.getByText(label, { exact: true }).first()).toBeVisible();

  const lookupQueries = () =>
    api.authorRequests
      .map((query) => new URLSearchParams(query))
      .filter((query) => query.has("ids"));
  expect(lookupQueries().length).toBeGreaterThan(0);
  for (const query of lookupQueries()) {
    expect(query.getAll("ids")).toContain(authorId);
    expect(Number(query.get("limit"))).toBeLessThanOrEqual(100);
    expect(query.get("offset")).toBe("0");
    expect(query.has("search")).toBe(false);
  }

  const reader = postPane(page, browserPost.title);
  await expect(reader.getByText(label, { exact: true })).toBeVisible();
  await expectPostAppearanceMatrix(page, async () => {
    if ((page.viewportSize()?.width ?? 0) >= 1024)
      await expect(reader.getByText(label, { exact: true })).toBeVisible();
  });
  await reader.getByRole("button", { name: "Edited", exact: true }).click();
  const history = page.getByRole("dialog", {
    name: "Edit history",
    exact: true,
  });
  await expect(versionRow(history, 2)).toContainText(label);
  await expect(versionRow(history, 1)).toContainText(label);
});

test("an open edit history keeps its author after a held list refresh replaces the rows", async ({
  page,
}) => {
  await installOpenViewEventSource(page);
  const api = await installPostBrowserApi(page);
  const replacementAuthorId = "00000000-0000-4000-8000-000000000008";
  const editedPost = { ...browserPost, publication_number: 2, edited: true };
  const otherPosts = Array.from({ length: 25 }, (_, index) => ({
    ...browserPost,
    id: `00000000-0000-4000-8000-${String(index + 300).padStart(12, "0")}`,
    author_id: replacementAuthorId,
    title: `Replacement author update ${index + 1}`,
    pinned: false,
  }));
  api.setAuthorChoices([
    { id: authorId, label: "Avery" },
    { id: replacementAuthorId, label: "Bailey" },
  ]);
  api.setPublishedItems([editedPost]);
  api.setDetailPost(editedPost);
  let holdFeed = false;
  let releaseFeed: () => void = () => {};
  const heldFeed = new Promise<void>((resolve) => {
    releaseFeed = resolve;
  });
  let feedStarted: () => void = () => {};
  const feedEntered = new Promise<void>((resolve) => {
    feedStarted = resolve;
  });
  let feedReads = 0;
  await page.route(
    (url) =>
      url.pathname === `/api/boards/${boardId}/posts` &&
      url.searchParams.get("view") === "published",
    async (route) => {
      feedReads += 1;
      if (!holdFeed) return route.fallback();
      feedStarted();
      await heldFeed;
      await route.fallback();
    },
  );
  try {
    await page.goto(`/boards?board=${boardId}&section=posts`);
    const reader = postPane(page, browserPost.title);
    await expect(reader.getByText("Avery", { exact: true })).toBeVisible();
    const readsBeforeRefresh = feedReads;
    holdFeed = true;
    await sendOpenViewEvent(page, "invalidate", {
      entity: "board_posts",
      board_id: boardId,
    });
    await feedEntered;
    await reader.getByRole("button", { name: "Edited", exact: true }).click();
    const history = page.getByRole("dialog", {
      name: "Edit history",
      exact: true,
    });
    await expect(versionRow(history, 2)).toContainText("Avery");
    api.setPublishedItems([...otherPosts, editedPost]);
    const replaced = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === `/api/boards/${boardId}/posts` &&
        url.searchParams.get("view") === "published"
      );
    });
    releaseFeed();
    expect((await replaced).status()).toBe(200);
    await expect(
      hiddenPostList(page).getByText("Replacement author update 1", {
        exact: true,
      }),
    ).toHaveCount(1);
    await expect(history).toBeVisible();
    await expect(versionRow(history, 2)).toContainText("Avery");
    await expect(versionRow(history, 1)).toContainText("Avery");
    await expect(history).not.toContainText("Author unavailable");
    expect(feedReads - readsBeforeRefresh).toBe(1);
  } finally {
    releaseFeed();
  }
});

test("an author refusal clears names and an older label response cannot restore them", async ({
  page,
}) => {
  await installPostBrowserApi(page);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started: () => void = () => {};
  const labelStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let settled: () => void = () => {};
  const labelSettled = new Promise<void>((resolve) => {
    settled = resolve;
  });
  await page.route(`**/api/boards/${boardId}/post-authors**`, async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.has("ids")) {
      started();
      await held;
      try {
        await route.fulfill({
          status: 403,
          json: { detail: "Private denial detail" },
        });
      } finally {
        settled();
      }
      return;
    }
    return route.fallback();
  });
  try {
    await page.goto(`/boards?board=${boardId}&section=posts`);
    await labelStarted;
    release();
    await labelSettled;
    await expect(
      page
        .getByText("Author labels unavailable. Check your access or retry.")
        .first(),
    ).toBeVisible();
    await expect(page.getByText("Private author", { exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByText("Avery", { exact: true })).toHaveCount(0);
    await expect(
      page.getByText("Private denial detail", { exact: true }),
    ).toHaveCount(0);
  } finally {
    release();
  }
});

test("switching Boards ignores the previous Board's late author label read", async ({
  page,
}) => {
  await installPostBrowserApi(page);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started: () => void = () => {};
  const labelStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let settled: () => void = () => {};
  const labelSettled = new Promise<void>((resolve) => {
    settled = resolve;
  });
  await page.route(`**/api/boards/${boardId}/post-authors**`, async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (!query.has("ids")) return route.fallback();
    started();
    await held;
    try {
      await route.fulfill({
        json: pageOf([{ id: authorId, label: "Old Board private author" }], {
          limit: Number(query.get("limit")),
        }),
      });
    } finally {
      settled();
    }
  });
  try {
    await page.goto(`/boards?board=${boardId}&section=posts`);
    await labelStarted;
    await page
      .getByRole("navigation", { name: "Main navigation", exact: true })
      .getByRole("link", { name: "Second operations board", exact: true })
      .click();
    await expect(
      page.getByRole("heading", {
        name: "Second operations board announcements",
        level: 1,
      }),
    ).toBeVisible();
    const list = postList(page);
    await expect(postRow(page, "Second published update")).toBeVisible();
    await expect(
      list.getByText("Morgan second board", { exact: true }),
    ).toBeVisible();
    release();
    await labelSettled;
    await expect(
      page.getByText("Old Board private author", { exact: true }),
    ).toHaveCount(0);
    await expect(
      list.getByText("Morgan second board", { exact: true }),
    ).toBeVisible();
  } finally {
    release();
  }
});

test("switching verified accounts hides previous author names while new labels load", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  let hold = false;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started: () => void = () => {};
  const labelStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  await page.route(`**/api/boards/${boardId}/post-authors**`, async (route) => {
    if (hold && new URL(route.request().url()).searchParams.has("ids")) {
      started();
      await held;
    }
    await route.fallback();
  });
  try {
    await page.goto(`/boards?board=${boardId}&section=posts`);
    const list = postList(page);
    await expect(list.getByText("Avery", { exact: true })).toBeVisible();
    hold = true;
    api.setViewerId("00000000-0000-4000-8000-000000000008");
    api.setAuthorChoices([{ id: authorId, label: "Morgan new account" }]);
    await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
    await labelStarted;
    await expect(page.getByText("Avery", { exact: true })).toHaveCount(0);
    release();
    await expect(
      list.getByText("Morgan new account", { exact: true }),
    ).toBeVisible();
  } finally {
    release();
  }
});

for (const status of [403, 404]) {
  test(`known-author label refusal ${status} hides stored names until an authorized retry`, async ({
    page,
  }) => {
    await installOpenViewEventSource(page);
    await installPostBrowserApi(page);
    let refused = false;
    let recoveryArmed = false;
    let activeReads = 0;
    let deniedEnded: () => void = () => {};
    const deniedComplete = new Promise<void>((resolve) => {
      deniedEnded = resolve;
    });
    let recoveryStarted: () => void = () => {};
    const recoveryObserved = new Promise<void>((resolve) => {
      recoveryStarted = resolve;
    });
    let recoveryEnded: () => void = () => {};
    const recoveryComplete = new Promise<void>((resolve) => {
      recoveryEnded = resolve;
    });
    let releaseRecovery: () => void = () => {};
    const heldRecovery = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    await page.route(
      `**/api/boards/${boardId}/post-authors**`,
      async (route) => {
        const query = new URL(route.request().url()).searchParams;
        if (!query.has("ids")) return route.fallback();
        const phase = recoveryArmed
          ? "recovery"
          : refused
            ? "denied"
            : "authorized";
        activeReads += 1;
        try {
          if (phase === "recovery") {
            recoveryStarted();
            await heldRecovery;
            await route.fallback();
          } else if (phase === "denied") {
            await route.fulfill({
              status,
              json: { detail: "Private refusal detail" },
            });
          } else {
            await route.fallback();
          }
        } finally {
          activeReads -= 1;
          if (phase === "denied") deniedEnded();
          if (phase === "recovery") recoveryEnded();
        }
      },
    );
    try {
      await page.goto(`/boards?board=${boardId}&section=posts`);
      const list = postList(page);
      await expect(list.getByText("Avery", { exact: true })).toBeVisible();
      await expect.poll(() => activeReads).toBe(0);
      refused = true;
      await sendOpenViewEvent(page, "invalidate", {
        entity: "board_posts",
        board_id: boardId,
      });
      await deniedComplete;
      await expect(
        list.getByText(
          "Author labels unavailable. Check your access or retry.",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(page.getByText("Avery", { exact: true })).toHaveCount(0);
      await expect(
        page.getByText("Private refusal detail", { exact: true }),
      ).toHaveCount(0);
      await expect.poll(() => activeReads).toBe(0);
      recoveryArmed = true;
      await Promise.all([
        recoveryObserved,
        list.getByRole("button", { name: "Try again", exact: true }).click(),
      ]);
      await expect(page.getByText("Avery", { exact: true })).toHaveCount(0);
      releaseRecovery();
      await recoveryComplete;
      await expect(list.getByText("Avery", { exact: true })).toBeVisible();
    } finally {
      releaseRecovery();
    }
  });
}

test("a transient label refresh retains the current byline and retries its bounded lookup", async ({
  page,
}) => {
  await installOpenViewEventSource(page);
  const api = await installPostBrowserApi(page);
  let failed = false;
  await page.route(`**/api/boards/${boardId}/post-authors**`, (route) =>
    failed && new URL(route.request().url()).searchParams.has("ids")
      ? route.fulfill({
          status: 503,
          json: { detail: "Internal failure detail" },
        })
      : route.fallback(),
  );
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const list = postList(page);
  await expect(list.getByText("Avery", { exact: true })).toBeVisible();
  failed = true;
  await sendOpenViewEvent(page, "invalidate", {
    entity: "board_posts",
    board_id: boardId,
  });
  await expect(
    list.getByText(
      "Could not refresh author labels. Showing the last loaded labels.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(list.getByText("Avery", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Internal failure detail", { exact: true }),
  ).toHaveCount(0);
  failed = false;
  api.setAuthorChoices([{ id: authorId, label: "Avery renamed" }]);
  await list.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(list.getByText("Avery renamed", { exact: true })).toBeVisible();
  await expect(page.getByText("Avery", { exact: true })).toHaveCount(0);
});

// S05 uses the existing rendered Board and a stateful client boundary. The
// editable parent can be scheduled while the independently displayed version
// remains published; revisions always come from the current server read.
async function installS05PostApi(page: Page, manage = true, timezone = "UTC") {
  await installOpenViewEventSource(page);
  const reader = await installPostBrowserApi(page);
  reader.setViewerId(authorId);
  await page.route("**/api/workspace", (route) =>
    route.fulfill({
      json: wireWorkspace({
        id: "00000000-0000-4000-8000-000000000102",
        locale: "en-US",
        timezone,
        currency: "PHP",
        today: "2035-06-01",
        purge_enabled: false,
      }),
    }),
  );
  let boardRevision = 4;
  let working: Record<string, unknown> | null = null;
  let published: Record<string, unknown>[] = [];
  let failure = 0;
  let manageStatus = "scheduled";
  let publishedBefore = true;
  const writes: {
    method: string;
    path: string;
    body: Record<string, unknown>;
  }[] = [];
  const prefix = `/api/boards/${boardId}`;
  await page.route(`**/api/users/${authorId}/preferences`, (route) =>
    route.fulfill({
      json: {
        user_id: authorId,
        theme: "light",
        appearance: { motion: "reduce", keyboard_shortcuts: true },
      },
    }),
  );
  await page.route("**/api/boards**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const reply = (json: unknown, status = 200) =>
      route.fulfill({ status, json });
    const board = {
      ...browserBoard,
      revision: boardRevision,
      level: manage ? "manage" : "write",
    };
    if (path === "/api/boards") return reply(pageOf([board], { limit: 25 }));
    if (path === prefix) return reply(board);
    if (path === `${prefix}/my-access`)
      return reply({ level: board.level, read: true, write: true, manage });
    if (path === `${prefix}/posts` && request.method() === "GET") {
      const view = url.searchParams.get("view");
      const status = working?.status;
      const items =
        view === "published"
          ? published
          : working &&
              (view === "editable" ||
                (view === "archive"
                  ? status === "archived"
                  : status === "draft" || status === "scheduled"))
            ? [working]
            : [];
      return reply({ ...wirePage(items), board_revision: boardRevision });
    }
    if (path === `${prefix}/posts/${postId}/manage-state`)
      return reply({
        id: postId,
        status: manageStatus,
        post_revision: 9,
        board_revision: boardRevision,
        published_before: publishedBefore,
      });
    if (path === `${prefix}/posts/${postId}` && request.method() === "GET")
      return reply(
        url.searchParams.get("view") === "published" ? published[0] : working,
      );
    if (path.endsWith("/attachments") || path.endsWith("/record-links"))
      return reply({
        items: [],
        limit: Number(url.searchParams.get("limit") ?? 25),
        offset: Number(url.searchParams.get("offset") ?? 0),
        has_more: false,
      });
    if (
      ["POST", "PATCH"].includes(request.method()) &&
      path.startsWith(`${prefix}/posts`)
    ) {
      const body = request.postDataJSON() as Record<string, unknown>;
      writes.push({ method: request.method(), path, body });
      if (failure)
        return reply(
          {
            detail: {
              code: failure === 409 ? "stale_post_revision" : "post_expired",
              message: "Unavailable",
            },
          },
          failure,
        );
      boardRevision += 1;
      if (path.endsWith("/publish")) {
        const key = (body as { publication_key: string }).publication_key;
        published = [
          {
            ...browserPost,
            ...working,
            status: "published",
            post_revision: null,
            publication_number: 1,
            published_at: "2035-06-01T00:00:00Z",
            publish_at: "2035-06-01T00:00:00Z",
            board_revision: boardRevision,
          },
        ];
        working = null;
        return reply({
          id: "00000000-0000-4000-8000-000000000071",
          post_id: postId,
          publication_number: 1,
          publication_key: key,
          published_at: "2035-06-01T00:00:00Z",
        });
      }
      if (path.endsWith("/pin")) {
        const pinned = Boolean(body.pinned);
        const replacePinned = Boolean(body.replace_pinned);
        published = published.map((item) => {
          if (item.id === postId)
            return { ...item, pinned, board_revision: boardRevision };
          if (pinned && replacePinned && item.pinned)
            return { ...item, pinned: false, board_revision: boardRevision };
          return { ...item, board_revision: boardRevision };
        });
        if (working && working.id === postId)
          working = {
            ...working,
            pinned,
            post_revision: Number(working.post_revision ?? 9) + 1,
            board_revision: boardRevision,
          };
        return reply({
          id: postId,
          post_revision: Number(working?.post_revision ?? 10),
          board_revision: boardRevision,
        });
      }
      if (path.endsWith("/archive") || path.endsWith("/restore")) {
        const archiving = path.endsWith("/archive");
        manageStatus = archiving ? "archived" : "published";
        working = archiving
          ? {
              ...browserPost,
              status: "archived",
              publication_number: null,
              published_at: null,
              post_revision: 9,
              board_revision: boardRevision,
            }
          : null;
        if (archiving) published = [];
        else published = [{ ...browserPost, board_revision: boardRevision }];
        return reply({
          id: postId,
          post_revision: 10,
          board_revision: boardRevision,
        });
      }
      if (path.endsWith("/unpublish")) {
        published = [];
        working = {
          ...browserPost,
          author_id: authorId,
          status: "draft",
          publication_number: null,
          published_at: null,
          publish_at: null,
          post_revision: 10,
          board_revision: boardRevision,
        };
      } else {
        working = {
          ...browserPost,
          author_id: authorId,
          status: "draft",
          publication_number: null,
          published_at: null,
          publish_at: null,
          pinned: false,
          ...working,
          ...body,
          ...(path.endsWith("/schedule") ? { status: "scheduled" } : {}),
          id: postId,
          board_id: boardId,
          post_revision: Number(working?.post_revision ?? 0) + 1,
          board_revision: boardRevision,
          updated_at: "2035-06-01T00:00:00Z",
        };
        delete working.boardRevision;
      }
      return reply(
        {
          id: postId,
          post_revision: working?.post_revision,
          board_revision: boardRevision,
        },
        request.method() === "POST" && path === `${prefix}/posts` ? 201 : 200,
      );
    }
    return route.fallback();
  });
  return {
    writes,
    setFailure(status: number) {
      failure = status;
    },
    setWorking(post: Record<string, unknown>) {
      working = post;
      boardRevision = Number(post.board_revision ?? boardRevision);
    },
    setPublished(post: Record<string, unknown>) {
      published = [post];
    },
    setManageStatus(status: "draft" | "scheduled" | "published" | "archived") {
      manageStatus = status;
    },
    setPublishedBefore(value: boolean) {
      publishedBefore = value;
    },
  };
}

test("matching post burst refreshes the bounded list without wrong-scope reads or reload", async ({
  page,
}) => {
  await page.clock.install();
  const api = await installS05PostApi(page);
  api.setPublished(browserPost);
  const reads: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === `/api/boards/${boardId}/posts` &&
      url.searchParams.get("view") === "published"
    )
      reads.push(url.search);
  });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  await expect(postRow(page, browserPost.title)).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset.s11Document = "retained";
  });
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  const before = reads.length;
  for (const data of [
    { entity: "board_posts", board_id: otherBoardId },
    { entity: "board_posts", board_id: "invalid" },
    { entity: "board_posts" },
    { entity: "board_posts", board_id: boardId, module_id: otherBoardId },
    { entity: "boards", board_id: otherBoardId },
  ] as Record<string, string>[])
    await sendOpenViewEvent(page, "invalidate", data);
  await page.clock.runFor(301);
  expect(reads).toHaveLength(before);
  api.setPublished({
    ...browserPost,
    title: "Remote safety notice",
    publication_number: 2,
  });
  for (let index = 0; index < 3; index += 1)
    await sendOpenViewEvent(page, "invalidate", {
      entity: "board_posts",
      board_id: boardId,
    });
  await page.clock.runFor(299);
  expect(reads).toHaveLength(before);
  await page.clock.runFor(2);
  await expect
    .poll(async () => {
      await page.clock.runFor(1);
      return postRow(page, "Remote safety notice").count();
    })
    .toBe(1);
  expect(reads).toHaveLength(before + 1);
  expect(new URLSearchParams(reads.at(-1)).get("limit")).toBe("50");
  expect(new URLSearchParams(reads.at(-1)).get("offset")).toBe("0");
  await expect(page.locator("html")).toHaveAttribute(
    "data-s11-document",
    "retained",
  );
  expect(api.writes).toHaveLength(0);
});

/** Opens a draft from the Drafts headline list in the post editor. */
async function editDraft(page: Page, title: string) {
  await page.goto(`/boards?board=${boardId}&section=posts&show=drafts`);
  await postPane(page, title)
    .getByRole("button", { name: "More post actions" })
    .click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  return page.getByRole("dialog", { name: "Edit post", exact: true });
}

/** Opens the editor's Advanced block (Pin to top, Expires on) if closed. */
async function openAdvanced(editor: Locator) {
  const opener = editor.getByRole("button", { name: /^Advanced/ });
  if ((await opener.getAttribute("aria-expanded")) !== "true")
    await opener.click();
}

const s05Draft = {
  ...browserPost,
  author_id: authorId,
  title: "Pinned working draft",
  body: "Original working text",
  status: "draft",
  publish_at: null,
  published_at: null,
  publication_number: null,
  post_revision: 2,
  pinned: true,
  expires_at: "2035-06-02T04:30:00Z",
};

for (const dirty of [false, true]) {
  test(`newer selected post ${dirty ? "retains the complete dirty draft with a review notice" : "updates a clean draft"}`, async ({
    page,
  }) => {
    const api = await installS05PostApi(page);
    api.setWorking({
      ...s05Draft,
      links: [{ label: "Original guide", url: "https://example.org/original" }],
    });
    await page.clock.setFixedTime(new Date("2035-06-01T00:00:00Z"));
    const editor = await editDraft(page, s05Draft.title);
    await expect(editor.getByLabel("Title", { exact: true })).toHaveValue(
      s05Draft.title,
    );
    await openAdvanced(editor);
    if (dirty) {
      await editor
        .getByLabel("Title", { exact: true })
        .fill("My local safety draft");
      await editor
        .getByLabel("Message", { exact: true })
        .fill("Retain this local message");
      await editor
        .getByLabel("Link 1 label", { exact: true })
        .fill("My local guide");
      await editor
        .getByLabel("Expires on", { exact: true })
        .fill("2035-06-03T10:30");
    }
    api.setWorking({
      ...s05Draft,
      title: "Remote working draft",
      body: "Remote message",
      pinned: false,
      expires_at: null,
      post_revision: 3,
      board_revision: 5,
      links: [{ label: "Remote guide", url: "https://example.org/remote" }],
    });
    await sendOpenViewEvent(page, "invalidate", {
      entity: "board_posts",
      board_id: boardId,
    });
    if (dirty) {
      const notice = editor.getByText("Someone changed this post first.", {
        exact: true,
      });
      await expect(notice).toBeVisible();
      await expect(editor.getByLabel("Title", { exact: true })).toHaveValue(
        "My local safety draft",
      );
      await expect(editor.getByLabel("Message", { exact: true })).toHaveValue(
        "Retain this local message",
      );
      await expect(
        editor.getByLabel("Link 1 label", { exact: true }),
      ).toHaveValue("My local guide");
      await expect(
        editor.getByRole("checkbox", { name: "Pin to top" }),
      ).toBeChecked();
      await expect(
        editor.getByLabel("Expires on", { exact: true }),
      ).toHaveValue("2035-06-03T10:30");
      await expect(
        editor.getByRole("button", { name: "Save draft", exact: true }),
      ).toBeDisabled();
      await expectPostMotionMatrix(page, notice);
    } else {
      await expect(editor.getByLabel("Title", { exact: true })).toHaveValue(
        "Remote working draft",
      );
      await expect(editor.getByLabel("Message", { exact: true })).toHaveValue(
        "Remote message",
      );
      await expect(
        editor.getByRole("checkbox", { name: "Pin to top" }),
      ).not.toBeChecked();
      await expect(
        editor.getByText("Someone changed this post first.", { exact: true }),
      ).toHaveCount(0);
    }
    expect(api.writes).toHaveLength(0);
  });
}

test("post invalidation keeps a held Save in its editor while the list updates", async ({
  page,
}) => {
  const api = await installS05PostApi(page);
  api.setWorking(s05Draft);
  api.setPublished(browserPost);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    `**/api/boards/${boardId}/posts/${postId}`,
    async (route) => {
      if (route.request().method() === "PATCH") await held;
      return route.fallback();
    },
  );
  await page.clock.setFixedTime(new Date("2035-06-01T00:00:00Z"));
  const editor = await editDraft(page, s05Draft.title);
  await editor
    .getByLabel("Message", { exact: true })
    .fill("Pending local save");
  try {
    await editor
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    await expect(
      editor.getByRole("button", { name: "Saving…", exact: true }),
    ).toBeDisabled();
    api.setWorking({ ...s05Draft, title: "Live draft during Save" });
    await sendOpenViewEvent(page, "invalidate", {
      entity: "board_posts",
      board_id: boardId,
    });
    await expect(
      hiddenPostList(page).getByText("Live draft during Save", { exact: true }),
    ).toHaveCount(1);
    await expect(
      editor.getByRole("button", { name: "Saving…", exact: true }),
    ).toBeDisabled();
    await expect(editor.getByLabel("Message", { exact: true })).toHaveValue(
      "Pending local save",
    );
    release();
    await expect(
      editor.getByRole("status").getByText("Draft saved", { exact: true }),
    ).toBeVisible();
    expect(api.writes).toHaveLength(1);
  } finally {
    release();
  }
});

test("a list refresh keeps a held Unpublish and its confirmation", async ({
  page,
}) => {
  const api = await installS05PostApi(page);
  api.setPublished(browserPost);
  api.setManageStatus("published");
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const reader = postPane(page, browserPost.title);
  await reader.getByRole("button", { name: "More post actions" }).click();
  await page.getByRole("menuitem", { name: "Unpublish", exact: true }).click();
  const confirmation = page.getByRole("alertdialog", {
    name: "Unpublish post?",
    exact: true,
  });
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    `**/api/boards/${boardId}/posts/${postId}/unpublish`,
    async (route) => {
      await held;
      return route.fallback();
    },
  );
  try {
    await confirmation
      .getByRole("button", { name: "Unpublish post", exact: true })
      .click();
    api.setPublished({ ...browserPost, title: "Feed update during Unpublish" });
    await sendOpenViewEvent(page, "invalidate", {
      entity: "board_posts",
      board_id: boardId,
    });
    await expect(
      hiddenPostList(page).getByText("Feed update during Unpublish", {
        exact: true,
      }),
    ).toHaveCount(1);
    await expect(
      // Busy, the confirm says so at the same width (TASK-0061, rule 4).
      confirmation.getByRole("button", { name: "Unpublishing…", exact: true }),
    ).toBeDisabled();
    release();
    await expect(
      page.getByText("Post unpublished", { exact: true }),
    ).toBeVisible();
    expect(api.writes).toHaveLength(1);
    expect(api.writes[0]?.body).toEqual({
      board_revision: 4,
      post_revision: 9,
    });
  } finally {
    release();
  }
});

for (const phase of ["timer", "read"] as const) {
  test(`Board switch cancels the old ${phase} without refreshing or restoring its list`, async ({
    page,
  }) => {
    await page.clock.install();
    const api = await installS05PostApi(page);
    api.setPublished(browserPost);
    const partner = {
      ...browserBoard,
      id: otherBoardId,
      name: "Partner Board",
      level: "manage",
    };
    const partnerPost = {
      ...browserPost,
      board_id: otherBoardId,
      id: "00000000-0000-4000-8000-000000000098",
      title: "Partner update",
    };
    await page.route(
      (url) => url.pathname === "/api/boards",
      (route) =>
        route.fulfill({
          json: pageOf([{ ...browserBoard, level: "manage" }, partner], {
            limit: 25,
          }),
        }),
    );
    await page.route(`**/api/boards/${otherBoardId}**`, (route) => {
      const url = new URL(route.request().url());
      const prefix = `/api/boards/${otherBoardId}`;
      if (url.pathname === prefix) return route.fulfill({ json: partner });
      if (url.pathname === `${prefix}/my-access`)
        return route.fulfill({
          json: { level: "manage", read: true, write: true, manage: true },
        });
      if (url.pathname === `${prefix}/post-authors`)
        return route.fulfill({
          json: pageOf([{ id: authorId, label: "Avery" }], {
            limit: Number(url.searchParams.get("limit") ?? 25),
            offset: Number(url.searchParams.get("offset") ?? 0),
          }),
        });
      if (url.pathname === `${prefix}/posts/${partnerPost.id}`)
        return route.fulfill({ json: partnerPost });
      if (
        url.pathname.endsWith("/attachments") ||
        url.pathname.endsWith("/record-links")
      )
        return route.fulfill({
          json: { items: [], limit: 25, offset: 0, has_more: false },
        });
      const items =
        url.pathname.endsWith("/posts") &&
        url.searchParams.get("view") === "published"
          ? [partnerPost]
          : [];
      return route.fulfill({ json: { ...wirePage(items), board_revision: 4 } });
    });
    let oldReads = 0;
    let partnerReads = 0;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.pathname === `/api/boards/${boardId}/posts` &&
        url.searchParams.get("view") === "published"
      )
        oldReads += 1;
      if (
        url.pathname === `/api/boards/${otherBoardId}/posts` &&
        url.searchParams.get("view") === "published"
      )
        partnerReads += 1;
    });
    await page.goto(`/boards?board=${boardId}&section=posts`);
    await expect(postRow(page, browserPost.title)).toBeVisible();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    if (phase === "read")
      await page.route(
        (url) =>
          url.pathname === `/api/boards/${boardId}/posts` &&
          url.searchParams.get("view") === "published",
        async (route) => {
          await held;
          return route.fallback();
        },
      );
    api.setPublished({ ...browserPost, title: "Old Board private update" });
    const entered =
      phase === "read"
        ? page.waitForRequest(
            (request) =>
              new URL(request.url()).pathname ===
                `/api/boards/${boardId}/posts` &&
              new URL(request.url()).searchParams.get("view") === "published",
          )
        : null;
    await sendOpenViewEvent(page, "invalidate", {
      entity: "board_posts",
      board_id: boardId,
    });
    if (entered) {
      await page.clock.runFor(301);
      await entered;
    }
    const beforeSwitch = oldReads;
    try {
      const completed =
        phase === "read"
          ? Promise.race([
              page.waitForResponse(
                (response) =>
                  new URL(response.url()).pathname ===
                    `/api/boards/${boardId}/posts` &&
                  new URL(response.url()).searchParams.get("view") ===
                    "published",
              ),
              page.waitForEvent(
                "requestfailed",
                (request) =>
                  new URL(request.url()).pathname ===
                    `/api/boards/${boardId}/posts` &&
                  new URL(request.url()).searchParams.get("view") ===
                    "published",
              ),
            ])
          : null;
      const partnerReply = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === `/api/boards/${otherBoardId}/posts` &&
          url.searchParams.get("view") === "published"
        );
      });
      await page
        .getByRole("navigation", { name: "Main navigation", exact: true })
        .getByRole("link", { name: /Partner Board/ })
        .click();
      await expect
        .poll(async () => {
          await page.clock.runFor(1);
          return page.getByRole("heading", { level: 1 }).textContent();
        })
        .toContain("Partner Board");
      await expect
        .poll(async () => {
          await page.clock.runFor(1);
          return postRow(page, "Partner update").count();
        })
        .toBe(1);
      await partnerReply;
      const partnerBefore = partnerReads;
      release();
      if (completed) await completed;
      await page.clock.runFor(301);
      await expect
        .poll(async () => {
          await page.clock.runFor(1);
          return postRow(page, "Partner update").count();
        })
        .toBe(1);
      expect(oldReads).toBe(beforeSwitch);
      expect(partnerReads).toBe(partnerBefore);
      await expect(
        page.getByText("Old Board private update", { exact: true }),
      ).toHaveCount(0);
      expect(api.writes).toHaveLength(0);
    } finally {
      release();
    }
  });
}

// A post's times are typed and shown in the workspace's zone (here Manila),
// as the list and the pane show them, never in the browser's.
test.describe("workspace-zone post times", () => {
  test.use({ timezoneId: "America/Los_Angeles" });
  test("manager creates, reloads, edits and clears pin and local expiry", async ({
    page,
  }) => {
    const api = await installS05PostApi(page, true, "Asia/Manila");
    await page.clock.setFixedTime(new Date("2035-06-01T00:00:00Z"));
    await page.goto(`/boards?board=${boardId}&section=posts`);
    await page
      .getByRole("button", { name: "New post", exact: true })
      .first()
      .click();
    const editor = page.getByRole("dialog", { name: "New post", exact: true });
    await editor
      .getByLabel("Title", { exact: true })
      .fill("Pinned working draft");
    await editor
      .getByLabel("Message", { exact: true })
      .fill("Original working text");
    await openAdvanced(editor);
    await editor.getByRole("checkbox", { name: "Pin to top" }).check();
    await editor
      .getByLabel("Expires on", { exact: true })
      .fill("2035-06-02T12:30");
    await editor
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    await expect(
      editor.getByRole("status").getByText("Draft saved", { exact: true }),
    ).toBeVisible();
    expect(api.writes[0]?.body).toMatchObject({
      pinned: true,
      expires_at: "2035-06-02T04:30:00.000Z",
    });
    await editor
      .getByRole("button", { name: "Close post editor", exact: true })
      .click();
    await expect(editor).toHaveCount(0);
    const reopened = await editDraft(page, "Pinned working draft");
    await openAdvanced(reopened);
    await expect(
      reopened.getByRole("checkbox", { name: "Pin to top" }),
    ).toBeChecked();
    await expect(
      reopened.getByLabel("Expires on", { exact: true }),
    ).toHaveValue("2035-06-02T12:30");
    await expectPostMotionMatrix(
      page,
      reopened.getByLabel("Expires on", { exact: true }),
    );
    await reopened.getByRole("checkbox", { name: "Pin to top" }).uncheck();
    await reopened.getByLabel("Expires on", { exact: true }).fill("");
    await reopened
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    await expect(
      reopened.getByRole("status").getByText("Draft saved", { exact: true }),
    ).toBeVisible();
    expect(api.writes[1]?.body).toMatchObject({
      pinned: false,
      expires_at: null,
    });
    await expect(
      reopened.getByLabel("Expires on", { exact: true }),
    ).toHaveValue("");
  });
  test("a writer keeps an existing pin while editing their own post", async ({
    page,
  }) => {
    const api = await installS05PostApi(page, false, "Asia/Manila");
    api.setWorking(s05Draft);
    const editor = await editDraft(page, s05Draft.title);
    await openAdvanced(editor);
    const pin = editor.getByRole("checkbox", { name: "Pin to top" });
    await expect(pin).toBeDisabled();
    await expect(pin).toBeChecked();
    await expect(editor).toContainText("Only board managers pin posts.");
    await editor.getByLabel("Message", { exact: true }).fill("Own edited text");
    await editor
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    await expect(
      editor.getByRole("status").getByText("Draft saved", { exact: true }),
    ).toBeVisible();
    expect(api.writes[0]?.body).not.toHaveProperty("pinned");
    expect(api.writes[0]?.body).not.toHaveProperty("expires_at");
  });
  for (const failure of [409, 503]) {
    test(`pin and expiry survive save refusal ${failure}`, async ({ page }) => {
      const api = await installS05PostApi(page, true, "Asia/Manila");
      api.setWorking(s05Draft);
      api.setFailure(failure);
      const editor = await editDraft(page, s05Draft.title);
      await openAdvanced(editor);
      await editor.getByRole("checkbox", { name: "Pin to top" }).uncheck();
      await editor
        .getByLabel("Expires on", { exact: true })
        .fill("2035-06-03T12:30");
      await editor
        .getByRole("button", { name: "Save draft", exact: true })
        .click();
      await expect(editor.getByRole("alert").first()).toBeVisible();
      await expect(
        editor.getByLabel("Expires on", { exact: true }),
      ).toHaveValue("2035-06-03T12:30");
      await expect(
        editor.getByRole("checkbox", { name: "Pin to top" }),
      ).not.toBeChecked();
      await expect(
        editor.getByRole("status").getByText("Draft saved", { exact: true }),
      ).toHaveCount(0);
    });
  }
  test("schedule at expiry is refused and a refused publish keeps the draft open", async ({
    page,
  }) => {
    const api = await installS05PostApi(page, true, "Asia/Manila");
    api.setWorking(s05Draft);
    await page.clock.setFixedTime(new Date("2035-06-01T00:00:00Z"));
    const editor = await editDraft(page, s05Draft.title);
    await editor
      .getByRole("button", { name: "Schedule…", exact: true })
      .click();
    await editor.getByLabel("Publish at").fill("2035-06-02T12:30");
    await expect(editor).toContainText("Asia/Manila");
    await editor.getByRole("button", { name: "Schedule", exact: true }).click();
    await expect(
      editor.getByText("Choose a publication time before this post expires."),
    ).toBeVisible();
    expect(api.writes).toHaveLength(0);
    api.setFailure(422);
    await editor
      .getByRole("button", { name: "Publish post", exact: true })
      .click();
    await expect(editor.getByRole("alert").first()).toBeVisible();
    await openAdvanced(editor);
    await expect(editor.getByLabel("Expires on", { exact: true })).toHaveValue(
      "2035-06-02T12:30",
    );
    await expect(page.getByText("Post published", { exact: true })).toHaveCount(
      0,
    );
  });
  test("a scheduled time is read and shown in the workspace zone, once", async ({
    page,
  }) => {
    const api = await installS05PostApi(page, true, "Asia/Manila");
    api.setWorking({ ...s05Draft, expires_at: null });
    await page.clock.setFixedTime(new Date("2035-06-01T00:00:00Z"));
    const editor = await editDraft(page, s05Draft.title);
    await editor
      .getByRole("button", { name: "Schedule…", exact: true })
      .click();
    await editor.getByLabel("Publish at").fill("2035-06-02T09:00");
    await expect(editor.getByLabel("Publish at")).toHaveAccessibleDescription(
      "Asia/Manila",
    );
    await editor.getByRole("button", { name: "Schedule", exact: true }).click();
    await expect(
      editor.getByText("Publishes Sat, Jun 2, 9:00 AM", { exact: true }),
    ).toBeVisible();
    expect(api.writes.at(-1)).toMatchObject({
      path: `/api/boards/${boardId}/posts/${postId}/schedule`,
      body: { publish_at: "2035-06-02T01:00:00.000Z" },
    });
    // Reopened, the field shows the time as it was typed.
    await expect(editor.getByLabel("Publish at")).toHaveValue(
      "2035-06-02T09:00",
    );
  });
});

test.describe("unavailable workspace-local expiry", () => {
  // 02:30 on 2035-03-11 does not exist in New York, the workspace's zone;
  // the browser's zone (UTC) has it.
  test.use({ timezoneId: "UTC" });
  test("skipped local clock time has a linked error and sends no save", async ({
    page,
  }) => {
    const api = await installS05PostApi(page, true, "America/New_York");
    await page.goto(`/boards?board=${boardId}&section=posts`);
    await page
      .getByRole("button", { name: "New post", exact: true })
      .first()
      .click();
    const editor = page.getByRole("dialog", { name: "New post", exact: true });
    await editor
      .getByLabel("Title", { exact: true })
      .fill("Clock change draft");
    await editor
      .getByLabel("Message", { exact: true })
      .fill("Keep these unsaved fields.");
    await openAdvanced(editor);
    const expiry = editor.getByLabel("Expires on", { exact: true });
    await expiry.fill("2035-03-11T02:30");
    await editor
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    await expect(expiry).toHaveAttribute("aria-invalid", "true");
    const errorId = await expiry.getAttribute("aria-describedby");
    expect(errorId).toContain("board-post-expiry-error");
    await expect(
      editor.getByText(
        "Choose a valid local expiry time. Clock changes can make some local times unavailable.",
      ),
    ).toBeVisible();
    expect(api.writes).toHaveLength(0);
  });
});

test("an expired publication shows Expired in its row and its pane", async ({
  page,
}) => {
  const api = await installS05PostApi(page);
  await page.clock.setFixedTime(new Date("2035-06-03T00:00:00Z"));
  api.setPublished({ ...browserPost, expires_at: "2035-06-02T04:30:00Z" });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  await expect(postList(page).getByText(/Expired .*Jun 2, 2035/)).toBeVisible();
  await expectPostMotionMatrix(page);
  await expect(postPane(page, browserPost.title)).toContainText(
    /Expired .*Jun 2, 2035/,
  );
});

for (const replacement of ["draft", "scheduled"] as const) {
  test(`a manager unpublishes the displayed version with a ${replacement} replacement`, async ({
    page,
  }) => {
    const api = await installS05PostApi(page);
    api.setPublished(browserPost);
    api.setManageStatus(replacement);
    await page.goto(`/boards?board=${boardId}&section=posts`);
    await postPane(page, browserPost.title)
      .getByRole("button", { name: "More post actions" })
      .click();
    await page
      .getByRole("menuitem", { name: "Unpublish", exact: true })
      .click();
    const confirmation = page.getByRole("alertdialog", {
      name: "Unpublish post?",
      exact: true,
    });
    await expect(confirmation).toContainText("scheduled replacement");
    await expectPostMotionMatrix(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      `**/api/boards/${boardId}/posts/${postId}/unpublish`,
      async (route) => {
        await held;
        await route.fallback();
      },
    );
    const entered = page.waitForRequest(
      `**/api/boards/${boardId}/posts/${postId}/unpublish`,
    );
    await confirmation
      .getByRole("button", { name: "Unpublish post", exact: true })
      .click();
    await entered;
    await expect(
      // Busy, the confirm says so at the same width (TASK-0061, rule 4).
      confirmation.getByRole("button", { name: "Unpublishing…", exact: true }),
    ).toBeDisabled();
    release();
    await expect(
      page.getByText("Post unpublished", { exact: true }),
    ).toBeVisible();
    expect(api.writes).toHaveLength(1);
    expect(api.writes[0]?.body).toEqual({
      board_revision: 4,
      post_revision: 9,
    });
    await expect(postRow(page, browserPost.title)).toHaveCount(0);
  });
}
for (const failure of [409, 403, 503]) {
  test(`unpublish refusal ${failure} never claims success`, async ({
    page,
  }) => {
    const api = await installS05PostApi(page);
    api.setPublished(browserPost);
    api.setFailure(failure);
    await page.goto(`/boards?board=${boardId}&section=posts`);
    await postPane(page, browserPost.title)
      .getByRole("button", { name: "More post actions" })
      .click();
    await page
      .getByRole("menuitem", { name: "Unpublish", exact: true })
      .click();
    await page
      .getByRole("alertdialog", { name: "Unpublish post?", exact: true })
      .getByRole("button", { name: "Unpublish post", exact: true })
      .click();
    await expect(
      page
        .getByText(
          failure === 403
            ? "This post is not available."
            : failure === 409
              ? "This post changed elsewhere. Refresh posts before trying again."
              : "Post request failed. Try again.",
          { exact: true },
        )
        .first(),
    ).toBeVisible();
    await expect(
      page.getByText("Post unpublished", { exact: true }),
    ).toHaveCount(0);
    expect(api.writes).toHaveLength(1);
  });
}

test("the state filter follows the viewer's level and keeps its state in the address", async ({
  page,
}) => {
  const api = await installS05PostApi(page, false);
  api.setPublished(browserPost);
  api.setWorking({
    ...s05Draft,
    title: "Shift change next week",
    status: "scheduled",
    publish_at: "2035-06-05T01:00:00Z",
    pinned: false,
  });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const states = postList(page).getByRole("group", { name: "Post state" });
  await expect(states.getByRole("button")).toHaveText([
    "Published",
    "Scheduled",
    "Drafts",
  ]);
  await states.getByRole("button", { name: "Scheduled" }).click();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("show") === "scheduled",
  );
  await expect(postRow(page, "Shift change next week")).toContainText(
    "Publishes",
  );
  await expect(postRow(page, browserPost.title)).toHaveCount(0);
  await page.reload();
  await expect(
    states.getByRole("button", { name: "Scheduled" }),
  ).toHaveAttribute("aria-pressed", "true");
  await headlineButton(page, "Shift change next week").click();
  await expect(postPane(page, "Shift change next week")).toBeVisible();
  await states.getByRole("button", { name: "Drafts" }).click();
  await expect(
    postList(page).getByRole("heading", { name: "No drafts" }),
  ).toBeVisible();

  const manager = await page.context().newPage();
  const managerApi = await installS05PostApi(manager);
  managerApi.setPublished(browserPost);
  await manager.goto(`/boards?board=${boardId}&section=posts&show=archived`);
  await expect(
    postList(manager)
      .getByRole("group", { name: "Post state" })
      .getByRole("button"),
  ).toHaveText(["Published", "Scheduled", "Drafts", "Archived"]);
  await expect(
    postList(manager).getByRole("heading", { name: "No archived posts" }),
  ).toBeVisible();
});

test("a reader sees published posts only, a clean pane, and the board's reason when it is empty", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  await page.route(`**/api/boards/${boardId}`, (route) =>
    route.fulfill({ json: { ...browserBoard, level: "read" } }),
  );
  await page.route(`**/api/boards/${boardId}/my-access`, (route) =>
    route.fulfill({
      json: { level: "read", read: true, write: false, manage: false },
    }),
  );
  // A reader's menu offers no Delete draft, so it reads no manage state
  // (which the server refuses with 403).
  const manageReads: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/manage-state"))
      manageReads.push(request.url());
  });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const reader = postPane(page, browserPost.title);
  await expect(reader).toBeVisible();
  await expect(reader.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await expect(
    postList(page).getByRole("group", { name: "Post state" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New post" })).toHaveCount(0);
  await expect(page.getByText(/Post editing is unavailable/)).toHaveCount(0);
  await expect(
    page.locator('[data-slot="badge"]', { hasText: /^Read$/ }),
  ).toBeVisible();
  await reader.getByRole("button", { name: "More post actions" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Copy link"]);
  // Request events can arrive after the menu renders: two polls in a row
  // see no manage-state read.
  let previous = -1;
  await expect
    .poll(
      () => {
        const settled = manageReads.length === previous;
        previous = manageReads.length;
        return settled;
      },
      { intervals: [250] },
    )
    .toBe(true);
  expect(manageReads).toEqual([]);
  await page.keyboard.press("Escape");

  api.setPublishedItems([]);
  await page.reload();
  const list = postList(page);
  await expect(
    list.getByRole("heading", { name: "No published posts yet" }),
  ).toBeVisible();
  await expect(list).toContainText(
    "Posting needs write access through one of this board's groups.",
  );
  await expect(list.getByRole("button", { name: "New post" })).toHaveCount(0);
});

test("the pane shows Links and Files only when the post has them, at the reading measure", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  const linked = {
    ...browserPost,
    has_file: true,
    body: "Supplier costs went up. ".repeat(20),
    links: [{ label: "Supplier notice", url: "https://example.org/notice" }],
  };
  api.setPublishedItems([linked]);
  api.setDetailPost(linked);
  await page.route(
    `**/api/boards/${boardId}/posts/${postId}/attachments**`,
    (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: "00000000-0000-4000-8000-000000000081",
              purpose: "board_attachment",
              record_id: null,
              department_id: null,
              board_id: boardId,
              creator_id: authorId,
              filename: "Price list.pdf",
              media_type: "application/pdf",
              expected_size: 1200,
              actual_size: 1200,
              state: "ready",
              failure_code: null,
              is_deleted: false,
              created_at: publishedAt,
              updated_at: publishedAt,
            },
          ],
          limit: 25,
          offset: 0,
          has_more: false,
        },
      }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const reader = postPane(page, browserPost.title);
  await expect(
    reader.getByRole("link", { name: /Supplier notice/ }),
  ).toBeVisible();
  await expect(
    reader.getByRole("button", { name: "Download Price list.pdf" }),
  ).toBeVisible();
  await expect(
    reader.getByRole("heading", { name: "Files", exact: true }),
  ).toBeVisible();
  await expect(
    reader.getByRole("heading", { name: "Linked records" }),
  ).toHaveCount(0);
  await expect(reader.getByText("No attachments yet.")).toHaveCount(0);
  await expect(reader.getByText("No linked records.")).toHaveCount(0);
  const message = reader.getByText(linked.body.trim(), { exact: false });
  const box = await message.boundingBox();
  expect(box?.width ?? 0).toBeLessThanOrEqual(672);
  await expect(message).toHaveCSS("line-height", "28px");
});

test("a failed regional settings read shows in the post dialog, and its Retry opens the editor", async ({
  page,
}) => {
  await installS05PostApi(page);
  // The regional settings read fails until Retry.
  let failing = true;
  const reads: number[] = [];
  await page.route("**/api/workspace", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    reads.push(failing ? 500 : 200);
    return failing
      ? route.fulfill({
          status: 500,
          headers: answeredHeaders,
          json: { detail: "Unavailable" },
        })
      : route.fallback();
  });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  await expect(
    page.getByText("Could not load regional settings. Dates are unavailable."),
  ).toBeVisible();
  await expectAnsweredReference(
    page.getByRole("alert").filter({
      hasText: "Could not load regional settings. Dates are unavailable.",
    }),
  );
  const newPost = page
    .getByRole("button", { name: "New post", exact: true })
    .first();
  await expect(newPost).toBeEnabled();
  await newPost.click();
  const editor = page.getByRole("dialog", { name: "New post", exact: true });
  // Not "Opening the post…" with no way out: the failure, and a Retry that
  // reruns the page's read.
  await expect(
    editor.getByText("Regional settings could not be loaded.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(editor.getByText("Opening the post…")).toHaveCount(0);
  failing = false;
  const before = reads.length;
  await editor.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(editor.getByLabel("Title", { exact: true })).toBeVisible();
  expect(reads.slice(before)).toEqual([200]);
  await expect(
    page.getByText("Could not load regional settings. Dates are unavailable."),
  ).toHaveCount(0);
});

test("New post publishes from the editor dialog with one consequence line and a toast", async ({
  page,
}) => {
  const api = await installS05PostApi(page);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  await expect(
    page.getByRole("button", { name: "More post actions" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "New post", exact: true })
    .first()
    .click();
  const editor = page.getByRole("dialog", { name: "New post", exact: true });
  await expect(editor).toContainText(
    "Everyone who reads Operations board sees this post.",
  );
  await expect(editor).not.toContainText("sent to the server in UTC");
  await editor
    .getByLabel("Title", { exact: true })
    .fill("Dock 3 closes Friday");
  await editor
    .getByLabel("Message", { exact: true })
    .fill("Use Dock 4 for all loading.");
  // Publish saves the draft and publishes it in one step: the draft's Files
  // and Linked records are not read for a draft that is about to be
  // published (the read would race the publish and fail with 404).
  const draftReads: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      /\/(attachments|record-links)$/.test(url.pathname) &&
      url.searchParams.get("view") === "draft"
    )
      draftReads.push(`${url.pathname}${url.search}`);
  });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    `**/api/boards/${boardId}/posts/${postId}/publish`,
    async (route) => {
      await held;
      await route.fallback();
    },
  );
  try {
    await editor
      .getByRole("button", { name: "Publish post", exact: true })
      .click();
    await expect(
      editor.getByRole("button", { name: "Publishing…", exact: true }),
    ).toBeVisible();
    await settleReact(page);
    release();
    await expect(
      page.getByText("Post published", { exact: true }),
    ).toBeVisible();
    await expect(editor).toHaveCount(0);
  } finally {
    release();
  }
  expect(api.writes.map(({ method, path }) => `${method} ${path}`)).toEqual([
    `POST /api/boards/${boardId}/posts`,
    `POST /api/boards/${boardId}/posts/${postId}/publish`,
  ]);
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("post") === postId && !url.searchParams.has("show"),
  );
  await expect(postPane(page, "Dock 3 closes Friday")).toBeVisible();
  expect(draftReads).toEqual([]);
});

test("archiving asks once with its consequence; restore acts at once with Undo", async ({
  page,
}) => {
  const api = await installS05PostApi(page);
  api.setPublished(browserPost);
  api.setManageStatus("published");
  await page.goto(`/boards?board=${boardId}&section=posts`);
  await postPane(page, browserPost.title)
    .getByRole("button", { name: "More post actions" })
    .click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Edit",
    "Unpin",
    "Copy link",
    "Unpublish",
    "Archive",
  ]);
  await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
  const confirmation = page.getByRole("alertdialog", {
    name: "Archive post?",
    exact: true,
  });
  await expect(confirmation).toContainText(
    /Readers no longer see “.+”\. A board manager can restore it\./,
  );
  await confirmation
    .getByRole("button", { name: "Archive post", exact: true })
    .click();
  await expect(page.getByText("Post archived", { exact: true })).toBeVisible();
  await expect(postRow(page, browserPost.title)).toHaveCount(0);

  await postList(page)
    .getByRole("group", { name: "Post state" })
    .getByRole("button", { name: "Archived" })
    .click();
  const archived = postPane(page, browserPost.title);
  await headlineButton(page, browserPost.title).click();
  await archived.getByRole("button", { name: "More post actions" }).click();
  const writesBefore = api.writes.length;
  await page.getByRole("menuitem", { name: "Restore", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByText("Post restored", { exact: true })).toBeVisible();
  expect(api.writes.slice(writesBefore).map(({ path }) => path)).toEqual([
    `/api/boards/${boardId}/posts/${postId}/restore`,
  ]);
  await page
    .getByText("Post restored", { exact: true })
    .first()
    .locator("xpath=ancestor::*[.//button[normalize-space()='Undo']][1]")
    .getByRole("button", { name: "Undo", exact: true })
    .click();
  await expect
    .poll(() => api.writes.slice(writesBefore).map(({ path }) => path))
    .toEqual([
      `/api/boards/${boardId}/posts/${postId}/restore`,
      `/api/boards/${boardId}/posts/${postId}/archive`,
    ]);
});

test.describe("still page", () => {
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
  ])
    test(`only the wall scrolls at ${viewport.width}×${viewport.height}`, async ({
      page,
    }) => {
      const api = await installPostBrowserApi(page);
      api.setPublishedItems(
        Array.from({ length: 25 }, (_, index) => ({
          ...browserPost,
          id: `00000000-0000-4000-8000-${String(index + 400).padStart(12, "0")}`,
          title: `Yard notice ${index + 1}`,
          pinned: false,
        })),
      );
      await page.setViewportSize(viewport);
      await page.goto(`/boards?board=${boardId}&section=posts`);
      await expect(postPane(page, "Yard notice 1")).toBeVisible();
      await expectNoPageScroll(page);
      const wall = postList(page);
      expect(
        await wall.evaluate((element) => {
          let node: HTMLElement | null = element.parentElement;
          while (node && node.tagName !== "MAIN") {
            if (
              node.scrollHeight > node.clientHeight + 1 &&
              ["auto", "scroll"].includes(getComputedStyle(node).overflowY)
            )
              return true;
            node = node.parentElement;
          }
          return false;
        }),
      ).toBe(true);
      const search = wall.getByRole("searchbox", { name: "Search posts" });
      expect(
        (
          await search
            .locator("xpath=ancestor::*[@data-slot='input-group'][1]")
            .boundingBox()
        )?.height,
      ).toBeLessThanOrEqual(32);
      const headline = headlineButton(page, "Yard notice 5");
      expect((await headline.boundingBox())?.height).toBeGreaterThanOrEqual(40);
    });

  test("a phone keeps 44px targets and expands headlines in place with focus retained", async ({
    page,
  }) => {
    const api = await installPostBrowserApi(page);
    api.setPublishedItems(
      Array.from({ length: 6 }, (_, index) => ({
        ...browserPost,
        id: `00000000-0000-4000-8000-${String(index + 500).padStart(12, "0")}`,
        title: `Notice ${index + 1}`,
        pinned: false,
      })),
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/boards?board=${boardId}&section=posts`);
    const headline = headlineButton(page, "Notice 5");
    await expect(headline).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Back to posts" }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Filters/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Sort:/ })).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    for (const target of [
      headline,
      postList(page).getByRole("searchbox", { name: "Search posts" }),
      postPane(page, "Notice 1").getByRole("button", {
        name: "More post actions",
      }),
    ])
      expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await headline.click();
    await expect(headline).toHaveAttribute("aria-expanded", "true");
    await expect(headline).toBeFocused();
    await expect(
      postPane(page, "Notice 5").getByRole("button", {
        name: "Person card: Avery",
      }),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);
    await headline.click();
    await expect(headline).toHaveAttribute("aria-expanded", "false");
    await expect(headline).toBeFocused();
  });
});

test("a blank new post closes at once, and typed text asks before it is discarded", async ({
  page,
}) => {
  await installS05PostApi(page);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const newPost = page
    .getByRole("button", { name: "New post", exact: true })
    .first();
  await newPost.click();
  const editor = page.getByRole("dialog", { name: "New post", exact: true });
  await expect(editor).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  // A click outside closes a blank post too.
  await newPost.click();
  await expect(editor).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  await newPost.click();
  await editor.getByLabel("Title", { exact: true }).fill("Dock 3 closes");
  await page.keyboard.press("Escape");
  const discard = page.getByRole("alertdialog", {
    name: "Discard unsaved post changes?",
    exact: true,
  });
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor.getByLabel("Title", { exact: true })).toHaveValue(
    "Dock 3 closes",
  );
  await expect(discard).toHaveCount(0);
  // A click outside asks the same question.
  await page.mouse.click(4, 4);
  await expect(discard).toBeVisible();
  await discard
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await expect(editor).toHaveCount(0);
});

test("Delete draft shows only for a draft that was never published, and asks once", async ({
  page,
}) => {
  const api = await installS05PostApi(page);
  // The manage state reads revision 9, so the draft holds it too.
  api.setWorking({ ...s05Draft, post_revision: 9 });
  api.setManageStatus("draft");
  api.setPublishedBefore(true);
  await page.goto(`/boards?board=${boardId}&section=posts&show=drafts`);
  const pane = postPane(page, s05Draft.title);
  await headlineButton(page, s05Draft.title).click();
  const more = pane.getByRole("button", { name: "More post actions" });
  await more.click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Edit",
    "Unpin",
    "Archive",
  ]);
  await page.keyboard.press("Escape");

  api.setPublishedBefore(false);
  await more.click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Edit",
    "Unpin",
    "Archive",
    "Delete draft",
  ]);
  await page
    .getByRole("menuitem", { name: "Delete draft", exact: true })
    .click();
  const confirmation = page.getByRole("alertdialog", {
    name: "Delete draft?",
    exact: true,
  });
  await expect(confirmation).toContainText(
    "was never published, so it goes with its files and record links.",
  );
  await expect(confirmation.getByRole("textbox")).toHaveCount(0);
  await expect(
    confirmation.getByRole("button", { name: "Delete draft", exact: true }),
  ).toBeEnabled();
});

test("the post list announces loading, then how many posts it holds", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  api.setPublishedItems([
    browserPost,
    {
      ...browserPost,
      id: "00000000-0000-4000-8000-000000000031",
      title: "Second yard notice",
    },
  ]);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === `/api/boards/${boardId}/posts`,
    async (route) => {
      await held;
      await route.fallback();
    },
  );
  try {
    await page.goto(`/boards?board=${boardId}&section=posts`);
    const status = postList(page).getByRole("status");
    await expect(status).toHaveText("Loading posts");
    release();
    await expect(status).toHaveText("2 posts");
  } finally {
    release();
  }
  api.setPublishedItems([]);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  await expect(postList(page).getByRole("status")).toHaveText(
    "No published posts yet",
  );
  // Beside an empty list, the pane holds no hint.
  await expect(page.getByText("Choose a post to read it.")).toHaveCount(0);
});

test("a post's body lines stop at 65 characters in a wide reading pane", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installPostBrowserApi(page);
  api.setPublishedItems([]);
  await page.goto(`/boards?board=${boardId}&section=posts&post=${postId}`);
  const body = postPane(page, browserPost.title).getByText(browserPost.body, {
    exact: true,
  });
  await expect(body).toBeVisible();
  // The measure is in characters of the body's own font (BR38).
  const characters = await body.evaluate((node) => {
    const zero = document.createElement("span");
    zero.style.font = getComputedStyle(node).font;
    zero.style.position = "absolute";
    zero.textContent = "0";
    document.body.append(zero);
    const ch = zero.getBoundingClientRect().width;
    zero.remove();
    return node.getBoundingClientRect().width / ch;
  });
  expect(characters).toBeLessThanOrEqual(65.5);
});

test("long lead message shows Read all, 390px opened headline shows author, and no sideways scroll occurs", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  const make = (id: number, title: string, date: string, extra = {}) => ({
    ...browserPost,
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    title,
    pinned: false,
    published_at: date,
    updated_at: date,
    ...extra,
  });
  api.setPublishedItems([
    make(1, "Lead notice", "2026-11-18T10:00:00Z", {
      body: "Long lead update text. ".repeat(30),
    }),
    make(2, "Recent one", "2026-11-17T10:00:00Z"),
    make(3, "Recent two", "2026-11-16T10:00:00Z"),
    make(4, "Recent three", "2026-11-15T10:00:00Z"),
    make(5, "Older headline", "2026-11-14T10:00:00Z"),
  ]);
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(`/boards?board=${boardId}&section=posts`);
    await expect(postPane(page, "Lead notice")).toBeVisible();
    await expectNoHorizontalScroll(page);
  }
  await expect(
    postPane(page, "Lead notice").getByRole("button", { name: "Read all" }),
  ).toBeVisible();
  await headlineButton(page, "Older headline").click();
  await expect(
    postPane(page, "Older headline").getByText("Avery", { exact: true }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test("a short recent post shows Edit and its linked records without Read all, and the state tabs sit beside the search", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await installPostBrowserApi(page);
  api.setViewerId(authorId);
  const recentId = "00000000-0000-4000-8000-000000000002";
  api.setPublishedItems([
    { ...browserPost, title: "Lead notice" },
    {
      ...browserPost,
      id: recentId,
      title: "Short recent post",
      body: "One line.",
      links: [],
      published_at: "2026-09-01T10:00:00Z",
    },
  ]);
  const records = page.waitForRequest((request) =>
    new URL(request.url()).pathname.endsWith(`/${recentId}/record-links`),
  );
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const recent = postPane(page, "Short recent post");
  await expect(
    recent.getByRole("button", { name: "Edit", exact: true }),
  ).toHaveCount(0);
  await expect(
    recent.getByRole("button", { name: "More post actions" }),
  ).toBeVisible();
  await expect(recent.getByRole("button", { name: "Read all" })).toHaveCount(0);
  await records;
  await expect(
    postPane(page, "Lead notice")
      .getByText("A", { exact: true })
      .filter({ visible: true }),
  ).toHaveCount(1);

  const search = (await page
    .getByRole("searchbox", { name: "Search posts" })
    .boundingBox())!;
  const states = (await page
    .getByRole("group", { name: "Post state" })
    .boundingBox())!;
  expect(states.x).toBeGreaterThan(search.x + search.width);
  expect(Math.abs(states.y - search.y)).toBeLessThan(16);
});

test("writer toggles Important in the post editor without manage access", async ({
  page,
}) => {
  await installS05PostApi(page, false);
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const newPost = page
    .getByRole("button", { name: "New post", exact: true })
    .first();
  await expect(newPost).not.toHaveAttribute("aria-disabled", "true");
  await newPost.click();
  const editor = page.getByRole("dialog", { name: "New post", exact: true });
  await editor.getByLabel("Title", { exact: true }).fill("Important notice");
  await editor.getByLabel("Message", { exact: true }).fill("Read this today.");
  await openAdvanced(editor);
  const important = editor.getByRole("switch", { name: "Important" });
  await expect(important).toBeEnabled();
  await important.click();
  await expect(important).toBeChecked();
  await expect(
    editor.getByRole("checkbox", { name: "Pin to top" }),
  ).toBeDisabled();
  const saved = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === `/api/boards/${boardId}/posts`,
  );
  await editor.getByRole("button", { name: "Save draft", exact: true }).click();
  const request = await saved;
  expect(request.postDataJSON()).toMatchObject({
    title: "Important notice",
    body: "Read this today.",
    important: true,
  });
});

test("closed recent post and collapsed headline share one More post actions button with no Edit button", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  api.setViewerId(authorId);
  const make = (id: number, title: string, date: string, extra = {}) => ({
    ...browserPost,
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    title,
    pinned: false,
    published_at: date,
    updated_at: date,
    ...extra,
  });
  const items = [
    make(1, "Lead notice", "2026-11-18T10:00:00Z"),
    make(2, "Closed recent post", "2026-11-17T10:00:00Z", {
      body: "Long recent update text. ".repeat(30),
    }),
    make(3, "Recent two", "2026-11-16T10:00:00Z"),
    make(4, "Recent three", "2026-11-15T10:00:00Z"),
    make(5, "Collapsed headline", "2026-11-14T10:00:00Z", { edited: true }),
  ];
  api.setPublishedItems(items);
  await page.goto(`/boards?board=${boardId}&section=posts`);

  await expect(
    postList(page).getByRole("button", { name: "Edit", exact: true }),
  ).toHaveCount(0);
  const recent = postPane(page, "Closed recent post");
  await expect(recent.getByRole("button", { name: "Read all" })).toBeVisible();
  await recent.getByRole("button", { name: "More post actions" }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Edit",
    "Copy link",
    "Unpublish",
    "Archive",
  ]);
  await page.keyboard.press("Escape");

  const headline = postPane(page, "Collapsed headline");
  const toggle = headlineButton(page, "Collapsed headline");
  const more = headline.getByRole("button", { name: "More post actions" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(more).toBeVisible();
  await expect(toggle.getByRole("button")).toHaveCount(0);
  await more.click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Edit",
    "Copy link",
    "Edit history",
    "Unpublish",
    "Archive",
  ]);
  await expect(page.getByRole("menu").getByRole("separator")).toHaveCount(1);
});

test("pinning another post asks whether to replace or keep both and sends replace_pinned", async ({
  page,
}) => {
  const api = await installS05PostApi(page, true);
  const otherPinnedId = "00000000-0000-4000-8000-000000000055";
  const otherPinned = {
    ...browserPost,
    id: otherPinnedId,
    title: "Currently pinned",
    pinned: true,
    published_at: "2026-11-18T10:00:00Z",
    updated_at: "2026-11-18T10:00:00Z",
  };
  const unpinnedTarget = {
    ...browserPost,
    id: postId,
    title: "Target post",
    pinned: false,
    published_at: "2026-11-17T10:00:00Z",
    updated_at: "2026-11-17T10:00:00Z",
  };
  await page.route(`**/api/boards/${boardId}/posts**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === `/api/boards/${boardId}/posts` &&
      url.searchParams.get("view") === "published"
    ) {
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const items = [otherPinned, unpinnedTarget].slice(0, limit);
      return route.fulfill({
        json: {
          ...wirePage(items),
          pagination: {
            limit,
            offset: 0,
            count: items.length,
            total: 2,
            has_more: items.length < 2,
            total_is_capped: false,
          },
        },
      });
    }
    return route.fallback();
  });
  api.setManageStatus("published");
  // A slow answer: the menu is closed before the question opens.
  await page.route(`**/posts/${postId}/manage-state`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return route.fallback();
  });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const target = postPane(page, "Target post");
  await target.getByRole("button", { name: "More post actions" }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Edit",
    "Pin to top",
    "Copy link",
    "Unpublish",
    "Archive",
  ]);
  await page.getByRole("menuitem", { name: "Pin to top", exact: true }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Replace the pinned post, or keep both?",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    "If you keep both, the newer post is first.",
  );
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(
    target.getByRole("button", { name: "More post actions" }),
  ).toBeFocused();
  expect(api.writes).toHaveLength(0);

  await target.getByRole("button", { name: "More post actions" }).click();
  await page.getByRole("menuitem", { name: "Pin to top", exact: true }).click();
  await dialog.getByRole("button", { name: "Keep both", exact: true }).click();
  await expect(page.getByText("Post pinned", { exact: true })).toBeVisible();
  expect(api.writes.at(-1)).toMatchObject({
    method: "POST",
    path: `/api/boards/${boardId}/posts/${postId}/pin`,
    body: {
      board_revision: 4,
      post_revision: 9,
      pinned: true,
      replace_pinned: false,
    },
  });

  await target.getByRole("button", { name: "More post actions" }).click();
  await page.getByRole("menuitem", { name: "Pin to top", exact: true }).click();
  await dialog
    .getByRole("button", { name: "Replace pinned post", exact: true })
    .dblclick();
  await expect
    .poll(() => api.writes.at(-1)?.body)
    .toEqual({
      board_revision: 5,
      post_revision: 9,
      pinned: true,
      replace_pinned: true,
    });
  await expect(dialog).toHaveCount(0);
  // Keep both, then one Replace: the second click of the pair sends nothing.
  expect(api.writes).toHaveLength(2);
});

test("a manager who lost the role gets a refused pin and then no Pin action", async ({
  page,
}) => {
  const api = await installS05PostApi(page, true);
  api.setPublished({ ...browserPost, pinned: false });
  api.setManageStatus("published");
  let level = "manage";
  await page.route(`**/api/boards/${boardId}/my-access`, (route) =>
    route.fulfill({
      json: { level, read: true, write: true, manage: level === "manage" },
    }),
  );
  await page.route(/\/api\/boards(\/[^/]+)?(\?.*)?$/, async (route) => {
    const board = { ...browserBoard, revision: 4, level };
    await route.fulfill({
      json: new URL(route.request().url()).pathname.endsWith("/boards")
        ? pageOf([board], { limit: 25 })
        : board,
    });
  });
  await page.route(`**/posts/${postId}/pin`, (route) => {
    level = "write";
    return route.fulfill({
      status: 403,
      json: { detail: "Manage access required" },
    });
  });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const more = page.getByRole("button", { name: "More post actions" }).first();
  await more.click();
  await page.getByRole("menuitem", { name: "Pin to top", exact: true }).click();
  await expect(
    page.getByText("This post is not available.", { exact: true }).first(),
  ).toBeVisible();
  await more.click();
  await expect(page.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Pin to top" })).toHaveCount(
    0,
  );
});

test("right-clicking and Shift+F10 on a post open the same menu as More post actions and keep native menus for selections and links", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  api.setViewerId(authorId);
  const linked = {
    ...browserPost,
    pinned: false,
    edited: true,
    links: [{ label: "Site map", url: "https://example.com/map" }],
  };
  api.setPublishedItems([
    linked,
    {
      ...browserPost,
      id: "00000000-0000-4000-8000-000000000211",
      title: "Second post",
      pinned: false,
    },
    {
      ...browserPost,
      id: "00000000-0000-4000-8000-000000000212",
      title: "Third post",
      pinned: false,
    },
    {
      ...browserPost,
      id: "00000000-0000-4000-8000-000000000213",
      title: "Fourth post",
      pinned: false,
    },
    {
      ...browserPost,
      id: "00000000-0000-4000-8000-000000000214",
      title: "Headline post",
      pinned: false,
      edited: true,
    },
  ]);
  await installOpenViewEventSource(page);
  await page.goto(`/boards?board=${boardId}&section=posts`);

  const lead = postPane(page, linked.title);
  await lead.getByRole("heading", { name: linked.title }).click({
    button: "right",
  });
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Edit",
    "Copy link",
    "Edit history",
    "Unpublish",
    "Archive",
  ]);
  await expect(page.getByRole("menu").getByRole("separator")).toHaveCount(1);
  await page.keyboard.press("Escape");

  const headline = headlineButton(page, "Headline post");
  await headline.focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Edit",
    "Copy link",
    "Edit history",
    "Unpublish",
    "Archive",
  ]);
  await page.keyboard.press("Escape");
  await expect(headline).toBeFocused();

  // Links and selected text keep the browser's own menu.
  const linkEvent = await lead
    .getByRole("link", { name: /Site map/ })
    .evaluate((el) => {
      const event = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
      });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    });
  expect(linkEvent).toBe(false);
  await expect(page.getByRole("menu")).toHaveCount(0);

  const selectionEvent = await lead
    .locator("p")
    .first()
    .evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      const event = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
      });
      el.dispatchEvent(event);
      sel?.removeAllRanges();
      return event.defaultPrevented;
    });
  expect(selectionEvent).toBe(false);
  await expect(page.getByRole("menu")).toHaveCount(0);

  // Live removal while the menu is open closes it and keeps focus off body.
  await lead.getByRole("heading", { name: linked.title }).click({
    button: "right",
  });
  await expect(page.getByRole("menu")).toBeVisible();
  api.setPublishedItems([
    {
      ...browserPost,
      id: "00000000-0000-4000-8000-000000000211",
      title: "Second post",
      pinned: false,
    },
  ]);
  await sendOpenViewEvent(page, "invalidate", {
    entity: "board_posts",
    board_id: boardId,
  });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(
    page.evaluate(() => document.activeElement !== document.body),
  ).resolves.toBe(true);

  await expectPostAppearanceMatrix(page, async () => {
    await expectNoHorizontalScroll(page);
    await expect(
      postPane(page, "Second post").getByRole("button", {
        name: "More post actions",
      }),
    ).toBeVisible();
  });
});

test("a reader right-clicking a post sees Copy link only without reading manage state", async ({
  page,
}) => {
  await installPostBrowserApi(page);
  await page.route(`**/api/boards/${boardId}`, (route) =>
    route.fulfill({ json: { ...browserBoard, level: "read" } }),
  );
  await page.route(`**/api/boards/${boardId}/my-access`, (route) =>
    route.fulfill({
      json: { level: "read", read: true, write: false, manage: false },
    }),
  );
  await page.route(`**/api/boards`, (route) =>
    route.fulfill({
      json: pageOf([{ ...browserBoard, level: "read" }], { limit: 25 }),
    }),
  );
  let manageReads = 0;
  await page.route(`**/posts/${postId}/manage-state`, (route) => {
    manageReads += 1;
    return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
  });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  await postPane(page, browserPost.title)
    .getByRole("heading", { name: browserPost.title })
    .click({ button: "right" });
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Copy link",
  ]);
  expect(manageReads).toBe(0);
});

test("right-clicking a post heading to open Edit history returns focus to its ... button on close", async ({
  page,
}) => {
  const api = await installPostBrowserApi(page);
  api.setViewerId(authorId);
  const edited = { ...browserPost, publication_number: 2, edited: true };
  api.setPublishedItems([edited]);
  api.setDetailPost(edited);
  await page.goto(`/boards?board=${boardId}&section=posts`);

  const post = postPane(page, browserPost.title);
  await post
    .getByRole("heading", { name: browserPost.title })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Edit history", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Edit history" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close edit history" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    post.getByRole("button", { name: "More post actions" }),
  ).toBeFocused();
});

test("Posts wall scrolls 120 posts with overlap, virtualizes above 100 rows, freezes on live updates, and clears on access loss", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOpenViewEventSource(page);
  const list = await installLongPostList(page, 120);
  const loops: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Maximum update depth"))
      loops.push(message.text());
  });
  await page.goto(`/boards?board=${boardId}&section=posts`);
  const wall = postList(page);
  await expect(wall.getByRole("article")).toHaveCount(50);
  expect(list.reads[0]).toBe("0:50");
  await expect(
    wall.getByRole("paragraph").filter({ hasText: /^120 posts$/ }),
  ).toBeVisible();
  await expect(
    wall.getByRole("button", { name: "Load more posts" }),
  ).toHaveCount(0);

  const loadMore = wall.getByRole("button", { name: "Load more", exact: true });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => wall.getByRole("article").count()).toBe(95);
  expect(list.reads.some((entry) => entry === "45:50")).toBe(true);

  const beforeLive = list.reads.length;
  await sendOpenViewEvent(page, "invalidate", {
    entity: "board_posts",
    board_id: boardId,
  });
  await expect(
    wall.getByText("New updates available", { exact: true }),
  ).toBeVisible();
  expect(
    list.reads.slice(beforeLive).filter((entry) => entry !== "0:1"),
  ).toEqual(["0:50"]);
  await wall.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(wall.getByRole("article")).toHaveCount(50);

  // Load pages 2 and 3 to cross 100 rows and verify virtualization.
  await wall.getByRole("button", { name: "Load more", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => wall.getByRole("article").count()).toBe(95);
  await wall.getByRole("button", { name: "Load more", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(wall.getByText("End of list", { exact: true })).toBeVisible();
  expect(await wall.getByRole("article").count()).toBeLessThan(40);
  expect(loops).toEqual([]);

  // Refusal on a filter switch clears all cached posts even with reads held.
  list.control.status = 403;
  await wall
    .getByRole("searchbox", { name: "Search posts", exact: true })
    .fill("Daily");
  await expect(
    wall.getByText("Posts unavailable. Check your access or try again.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(wall.getByRole("article")).toHaveCount(0);
  await wall
    .getByRole("searchbox", { name: "Search posts", exact: true })
    .fill("");
  await expect(wall.getByRole("article")).toHaveCount(0);
});
