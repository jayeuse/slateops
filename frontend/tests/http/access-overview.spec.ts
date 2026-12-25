import {
  expect,
  expectNoHorizontalScroll,
  expectNoPageScroll,
  heldResponse,
  test,
  type Locator,
  type Page,
} from "./helpers/test";

import {
  adminSession,
  at,
  created,
  DAY,
  fixtureId,
  group,
  ids,
  listPage,
  MINUTE,
  mockAccessApi,
  person,
  signInEvent,
  type Api,
} from "./helpers/access-api";

// The Overview dashboard against the mocked Access API (see
// helpers/access-api.ts). People: Rosa (the viewer) and Dee
// (administrators), Ana (guest ending in 5 days, in a group), Ben (member,
// in groups), Cy (pending, in no group) and Eli (deleted).

const empty = "00000000-0000-4000-8000-0000000000a3";

function block(page: Page, title: string) {
  return page.getByRole("region", { name: title, exact: true });
}
function attention(page: Page) {
  return block(page, "Needs attention");
}
/** A panel foot's parts sit on one line (the department count is short). */
async function expectFootOnOneLine(panel: Locator) {
  const foot = panel.locator("> div").last();
  expect(
    await foot.evaluate(
      (node) =>
        new Set(
          [...node.children].map((child) =>
            Math.round(child.getBoundingClientRect().top),
          ),
        ).size,
    ),
  ).toBe(1);
}
function activeChip(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

/** Active people by last sign-in: one in each window, one never. */
function seedActivity(api: Api) {
  const fay = fixtureId(310);
  api.users.set(
    fay,
    person({ id: fay, username: "fay", display_name: "Fay Ong" }),
  );
  const seen = (ago: number) => ({
    active_session_count: 0,
    mfa_verified_totp: true,
    mfa_observed_at: at(-ago),
    last_sign_in_at: at(-ago),
    last_active_at: at(-ago),
  });
  api.monitoring.set(ids.rosa, seen(DAY / 24));
  api.monitoring.set(ids.ben, seen(3 * DAY));
  api.monitoring.set(fay, seen(10 * DAY));
  api.monitoring.set(ids.dee, seen(40 * DAY));
  // Ana is active and never signed in; Cy is invited.
  api.adminSessions = [adminSession(0, ids.rosa, "Rosa Reyes")];
}

test("Who's here counts people by last sign-in and its legend opens the matching lists", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  seedActivity(api);
  // A disabled person is not in the bar, and the total says so.
  const gus = fixtureId(311);
  api.users.set(
    gus,
    person({
      id: gus,
      username: "gus",
      display_name: "Gus Lee",
      status: "disabled",
    }),
  );
  await page.goto("/access?view=overview");
  const who = block(page, "Who's here");

  await expect(who).toContainText(
    "1 signed in now · 1 in the last day · 2 in the last 7 days, of 6 people",
  );
  await expect(who).toContainText("of 6 people · 1 disabled not counted");
  await expect(
    who.getByRole("img", {
      name: "6 people by last sign-in: Now 1, Under a day 0, 1–7 days 1, 7–30 days 1, Older 1, Never signed in 1, Invited 1",
      exact: true,
    }),
  ).toBeVisible();
  // The people signed in now, the viewer as "You".
  const roster = who.getByRole("list", { name: "Signed in now", exact: true });
  await expect(roster.getByRole("link")).toHaveCount(1);
  await expect(
    roster.getByRole("link", { name: "You", exact: true }),
  ).toHaveAttribute("href", `/access?view=people&user=${ids.rosa}`);
  // "As of" shows once, beside Who's here.
  await expect(page.getByText(/^As of /)).toHaveCount(1);
  await expect(who.getByText(/^As of /)).toBeVisible();
  const legend = who.getByRole("list", { name: "Last sign-in", exact: true });
  await expect(legend.getByRole("listitem")).toHaveText([
    "Now 1",
    "Under a day 0",
    "1–7 days 1",
    "7–30 days 1",
    "Older 1",
    "Never signed in 1",
    "Invited 1",
  ]);
  // No People filter matches an activity window, so those stay text.
  await expect(legend.getByRole("link")).toHaveText([
    "Now 1",
    "Older 1",
    "Never signed in 1",
    "Invited 1",
  ]);

  await legend
    .getByRole("link", { name: "Never signed in 1", exact: true })
    .click();
  await expect(page).toHaveURL(/view=people&history=no-recorded-sign-in/);
  await expect(activeChip(page, "Activity: No recorded sign-in")).toBeVisible();
  const people = page.getByRole("table", { name: "People", exact: true });
  await expect(people.getByRole("row", { name: /Ana Santos/ })).toBeVisible();

  await page.goBack();
  await legend.getByRole("link", { name: "Older 1", exact: true }).click();
  await expect(page).toHaveURL(/history=inactive&inactive_days=30/);
  await expect(activeChip(page, "Activity: Inactive 30 days")).toBeVisible();
  await expect(people.getByRole("row", { name: /Dee Lim/ })).toBeVisible();

  await page.goBack();
  await legend.getByRole("link", { name: "Invited 1", exact: true }).click();
  await expect(page).toHaveURL(/view=people&status=pending/);
  await expect(people.getByRole("row")).toHaveCount(2);

  await page.goBack();
  await legend.getByRole("link", { name: "Now 1", exact: true }).click();
  await expect(page).toHaveURL(/view=security/);
});

test("on a phone the more-signed-in link is a full target in the avatar row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await mockAccessApi(page);
  api.adminSessions = [
    adminSession(0, ids.rosa, "Rosa Reyes"),
    adminSession(1, ids.ben, "Ben Cruz"),
    adminSession(2, ids.ana, "Ana Santos"),
    adminSession(3, ids.dee, "Dee Lim"),
  ];
  await page.goto("/access?view=overview");
  const roster = block(page, "Who's here").getByRole("list", {
    name: "Signed in now",
    exact: true,
  });
  const more = roster.getByRole("link", {
    name: "2 more signed in: open Security",
    exact: true,
  });
  const box = await more.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeGreaterThanOrEqual(44);
  // It sits on the avatars' line.
  const chip = await roster.getByRole("link").first().boundingBox();
  expect(
    Math.abs(
      (box?.y ?? 0) +
        (box?.height ?? 0) / 2 -
        ((chip?.y ?? 0) + (chip?.height ?? 0) / 2),
    ),
  ).toBeLessThan(1);
  await expectNoHorizontalScroll(page);
});

test("a cold Overview makes one read per block count and a revisit reads nothing", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  const accessReads = () =>
    api.calls.filter(
      (call) =>
        call.method === "GET" &&
        /^\/api\/(users|access|departments|auth\/admin-sessions|security-events)(\/|$)/.test(
          call.path,
        ) &&
        // The shell reads the viewer's preferences; they are not Access reads.
        !call.path.endsWith("/preferences"),
    );
  await page.goto("/access?view=overview");
  await expect(
    block(page, "Access by department").getByRole("link", {
      name: /^Inventory/,
    }),
  ).toBeVisible();
  await expect(
    block(page, "Recent sign-ins").getByRole("listitem"),
  ).toHaveCount(4);
  await expect(attention(page).getByRole("listitem").first()).toBeVisible();
  await expect(block(page, "Who's here")).toContainText("signed in now");
  // Summaries for 1, 7 and 30 days; six one-row user counts; groups twice
  // counted and once listed; the department catalog; one bounded guest
  // read (the Read cap); sessions; two event reads; and one lookup of the
  // people the feed and the roster name.
  await expect.poll(() => accessReads().length).toBe(18);
  expect(
    accessReads().filter((call) =>
      /^\/api\/users\/[0-9a-f-]{36}/.test(call.path),
    ),
  ).toEqual([]);

  const settled = accessReads().length;
  const sidebar = page.getByRole("navigation", { name: "Main navigation" });
  await sidebar.getByRole("link", { name: "People", exact: true }).click();
  await expect(page.getByRole("table", { name: "People" })).toBeVisible();
  const afterPeople = accessReads().length;
  await sidebar.getByRole("link", { name: "Overview", exact: true }).click();
  await expect(
    block(page, "Access by department").getByRole("link", {
      name: /^Inventory/,
    }),
  ).toBeVisible();
  expect(accessReads().length).toBe(afterPeople);
  expect(afterPeople).toBeGreaterThan(settled);
});

test("Recent sign-ins show sign-in results newest first and link to all security events", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.goto("/access?view=overview");
  const feed = block(page, "Recent sign-ins");
  // A failed sign-in names no person; its address does. The enrolment
  // event is not a sign-in and stays out.
  await expect(feed.getByRole("listitem")).toHaveText([
    /You.*198\.51\.100\.7.*Signed in$/,
    /Unknown account.*203\.0\.113\.9.*Failed$/,
    /Ben Cruz.*198\.51\.100\.7.*Signed in$/,
    /Ana Santos.*Address not recorded.*Locked$/,
  ]);
  const unknown = feed
    .getByRole("listitem")
    .filter({ hasText: "Unknown account" });
  await expect(unknown.locator('[data-slot="avatar"]')).toHaveAttribute(
    "data-person-color",
    "neutral",
  );
  await expect(unknown.locator('[data-slot="avatar-fallback"]')).toHaveText(
    "?",
  );
  await expect(unknown.locator('[data-slot="avatar"] svg')).toHaveCount(0);
  await expect(
    feed.getByRole("link", { name: "All security events", exact: true }),
  ).toHaveAttribute("href", "/manage?view=audit&audit=security-events");
});

test("an older sign-in shows its day above its time and keeps the row height", async ({
  page,
}) => {
  // Friday 23 October 2026, 18:00 UTC, the zone these pages show.
  await page.clock.setFixedTime(new Date("2026-10-23T18:00:00Z"));
  const api = await mockAccessApi(page);
  api.securityEvents = [
    ["2026-10-23T17:00:00Z", "198.51.100.1"],
    ["2026-10-22T16:12:00Z", "198.51.100.2"],
    ["2026-10-20T16:12:00Z", "198.51.100.3"],
    ["2026-10-12T16:12:00Z", "198.51.100.4"],
  ].map(([occurred_at, ip_address], index) =>
    signInEvent(200 + index, 0, { occurred_at, metadata: { ip_address } }),
  );
  for (const [width, height, rowHeight] of [
    [1280, 720, 40],
    [390, 844, 52],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/access?view=overview");
    const rows = block(page, "Recent sign-ins")
      .getByRole("list", { name: "Sign-ins", exact: true })
      .getByRole("listitem");
    await expect(rows).toHaveCount(4);
    // Today shows its time alone; older rows read day, then time.
    await expect(rows.nth(0).locator("time")).toHaveText(/^5:00\sPM$/);
    await expect(rows.nth(1).locator("time")).toHaveText(
      /^Yesterday 4:12\sPM$/,
    );
    await expect(rows.nth(2).locator("time")).toHaveText(/^Tue 4:12\sPM$/);
    await expect(rows.nth(3).locator("time")).toHaveText(/^Oct 12 4:12\sPM$/);
    // The two lines fit the row: every row keeps the one-line height.
    for (const row of await rows.all())
      expect(Math.round((await row.boundingBox())?.height ?? 0)).toBe(
        rowHeight,
      );
  }
});

test("N19-AC8: Recent sign-ins append older rows on scroll via occurred_before with no Newer/Older", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  // 30 sign-ins a minute apart, each from its own address; every fifth is a
  // lockout, so lockouts sit between sign-ins; one is Ben's.
  api.securityEvents = Array.from({ length: 30 }, (_, index) =>
    signInEvent(100 + index, -(index + 1) * MINUTE, {
      metadata: { ip_address: `198.51.100.${index + 1}` },
      ...(index % 5 === 4
        ? { event_type: "identity.lockout", outcome: "denied" as const }
        : {}),
      ...(index === 22 ? { actor_id: ids.ben, subject_id: ids.ben } : {}),
    }),
  );
  const addresses = api.securityEvents.map(
    (event) => event.metadata.ip_address,
  );
  const beforeReads: string[] = [];
  api.on("GET", "/api/security-events", (route) => {
    const before = new URL(route.request().url()).searchParams.get(
      "occurred_before",
    );
    if (before) beforeReads.push(before);
    return "next";
  });
  await page.goto("/access?view=overview");
  const feed = block(page, "Recent sign-ins");
  const rows = feed
    .getByRole("list", { name: "Sign-ins", exact: true })
    .getByRole("listitem");
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toContainText(/198\.51\.100\.1(?!\d)/);
  await expect(feed.getByRole("button", { name: /Newer|Older/ })).toHaveCount(
    0,
  );
  const body = feed.locator("[data-overview-body]");
  expect(
    await body.evaluate((el) => getComputedStyle(el).overscrollBehavior),
  ).toBe("auto");
  await body.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(rows).toHaveCount(30);
  expect(beforeReads.length).toBeGreaterThanOrEqual(2);
  const shown = await rows.allTextContents();
  expect(shown.map((text) => text.match(/198\.51\.100\.\d+/)?.[0])).toEqual(
    addresses,
  );
  // Ben's name arrives with his page, never "Former member".
  expect(shown.filter((text) => text.includes("Ben Cruz"))).toEqual([
    expect.stringContaining("198.51.100.23"),
  ]);
  await expect(feed.getByText("End of list", { exact: true })).toBeVisible();
  // Footer shows the visible date range on the left (not an empty bar).
  const footer = feed.locator('[data-slot="infinite-list-footer"]');
  const footerText = (await footer.innerText()).trim();
  expect(footerText.length).toBeGreaterThan(0);
  expect(footerText).toContain("–");
});

test("Recent sign-ins abort held continuation reads when leaving Overview", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.securityEvents = Array.from({ length: 30 }, (_, index) =>
    signInEvent(300 + index, -(index + 1) * MINUTE, {
      metadata: { ip_address: `198.51.100.${index + 1}` },
    }),
  );
  let aborted = false;
  const held = heldResponse();
  page.on("requestfailed", (request) => {
    if (request.url().includes("occurred_before=")) aborted = true;
  });
  api.on("GET", "/api/security-events", async (route) => {
    if (new URL(route.request().url()).searchParams.get("occurred_before")) {
      await held.released;
      await route.abort().catch(() => {});
      return;
    }
    return "next" as const;
  });
  await page.goto("/access?view=overview");
  const feed = block(page, "Recent sign-ins");
  await expect(
    feed
      .getByRole("list", { name: "Sign-ins", exact: true })
      .getByRole("listitem"),
  ).toHaveCount(20);
  const continuation = page.waitForRequest((req) =>
    req.url().includes("occurred_before="),
  );
  await feed.locator("[data-overview-body]").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await continuation;
  await page.getByRole("link", { name: "Groups", exact: true }).click();
  await expect.poll(() => aborted).toBe(true);
  held.release();
});

test("a refused Security events page also drops the sign-ins the Overview held", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  api.securityEvents = Array.from({ length: 5 }, (_, index) =>
    signInEvent(700 + index, -(index + 1) * MINUTE, {
      metadata: { ip_address: `198.51.100.${index + 1}` },
    }),
  );
  await page.goto("/access?view=overview");
  const signIns = block(page, "Recent sign-ins").getByRole("list", {
    name: "Sign-ins",
    exact: true,
  });
  await expect(signIns.getByRole("listitem")).toHaveCount(5);
  const held = heldResponse();
  let returning = false;
  api.on("GET", "/api/security-events", async (route) => {
    if (returning) await held.released;
    return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
  });
  await block(page, "Recent sign-ins")
    .getByRole("link", { name: /security events/i })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Only administrators" }),
  ).toBeVisible();
  returning = true;
  await page.goBack();
  await expect(
    page.getByRole("heading", { level: 1, name: "Overview" }),
  ).toBeVisible();
  await expect(signIns).toHaveCount(0);
  await expect(page.getByText("198.51.100.1")).toHaveCount(0);
  held.release();
  await expect(signIns).toHaveCount(0);
});

test("below 1280px Recent sign-ins loads only via Load more so Access by department stays reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await mockAccessApi(page);
  api.securityEvents = Array.from({ length: 40 }, (_, index) =>
    signInEvent(400 + index, -(index + 1) * MINUTE, {
      metadata: { ip_address: `198.51.100.${index + 1}` },
    }),
  );
  let cursorReads = 0;
  api.on("GET", "/api/security-events", (route) => {
    if (new URL(route.request().url()).searchParams.get("occurred_before"))
      cursorReads += 1;
    return "next";
  });
  await page.goto("/access?view=overview");
  const feed = block(page, "Recent sign-ins");
  const rows = feed
    .getByRole("list", { name: "Sign-ins", exact: true })
    .getByRole("listitem");
  await expect(rows).toHaveCount(20);
  await page.locator(".access-ui").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    page.getByRole("heading", { name: "Access by department", exact: true }),
  ).toBeVisible();
  await expect(rows).toHaveCount(20);
  expect(cursorReads).toBe(0);
  const loadMore = feed.getByRole("button", { name: "Load more", exact: true });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(40);
  expect(cursorReads).toBeGreaterThan(0);
});

test("Recent sign-ins clear rows on 404 without hiding other Overview blocks", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.securityEvents = Array.from({ length: 25 }, (_, index) =>
    signInEvent(200 + index, -(index + 1) * MINUTE, {
      metadata: { ip_address: `198.51.100.${index + 1}` },
    }),
  );
  let gone = false;
  api.on("GET", "/api/security-events", (route) => {
    if (gone)
      return route.fulfill({ status: 404, json: { detail: "Not found" } });
    return "next";
  });
  await page.goto("/access?view=overview");
  const feed = block(page, "Recent sign-ins");
  await expect(
    feed
      .getByRole("list", { name: "Sign-ins", exact: true })
      .getByRole("listitem"),
  ).toHaveCount(20);
  gone = true;
  await feed.locator("[data-overview-body]").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    feed.getByText("Sign-ins are not available.", { exact: true }),
  ).toBeVisible();
  await expect(
    feed.getByRole("list", { name: "Sign-ins", exact: true }),
  ).toHaveCount(0);
  await expect(attention(page).getByRole("listitem").first()).toBeVisible();
  // Revisiting through the sidebar keeps the refusal recorded (no stale cache restore).
  await page.getByRole("link", { name: "Groups", exact: true }).click();
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await expect(
    block(page, "Recent sign-ins").getByText("Sign-ins are not available.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    block(page, "Recent sign-ins").getByRole("list", {
      name: "Sign-ins",
      exact: true,
    }),
  ).toHaveCount(0);
});

test("Needs attention fades its lower edge while more items wait below and keeps two department rows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const api = await mockAccessApi(page);
  api.groups.set(empty, group(empty, "New hires", [], []));
  api.monitoring.set(ids.rosa, {
    active_session_count: 1,
    mfa_verified_totp: false,
    mfa_observed_at: "2026-10-01T00:00:00Z",
  });
  api.monitoring.set(ids.dee, {
    active_session_count: 0,
    mfa_verified_totp: null,
    mfa_observed_at: null,
  });
  await page.goto("/access?view=overview");
  const panel = attention(page);
  await expect(panel.getByRole("listitem")).toHaveCount(7);
  await expect(
    panel.getByRole("heading", { name: "Needs attention" }),
  ).toBeVisible();
  await expect(panel).toContainText(/Needs attention\s*7/);
  const body = panel.locator("[data-overview-body]");
  const fade = () =>
    body.evaluate((node) => getComputedStyle(node).maskImage !== "none");
  await expect.poll(fade).toBe(true);
  // An edge shadow along the body's bottom shows the cue even over blank
  // space; it is a layer after the body, not part of the faded content.
  const edge = panel.locator("[data-overview-body] + .access-scroll-edge");
  await expect(edge).toHaveCount(1);
  expect(
    await edge.evaluate((node) => getComputedStyle(node).boxShadow),
  ).not.toBe("none");

  const departments = block(page, "Access by department");
  await expect(
    departments.getByRole("heading", { name: "Access by department" }),
  ).toBeInViewport({ ratio: 1 });
  for (const row of [0, 1])
    await expect(departments.getByRole("link").nth(row)).toBeInViewport({
      ratio: 1,
    });
  await expectFootOnOneLine(departments);
  await expectNoPageScroll(page);

  // At the end of the scroll the fade and the edge go, so neither hides the
  // last row.
  await body.evaluate((node) => node.scrollTo({ top: node.scrollHeight }));
  await expect.poll(fade).toBe(false);
  await expect(edge).toHaveCount(0);
  await expect(panel.getByText(/^All clear/)).toBeInViewport({ ratio: 1 });
});

test("from 768 px tall a usual Needs attention stays whole beside two department rows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await mockAccessApi(page);
  await page.goto("/access?view=overview");
  const panel = attention(page);
  await expect(panel.getByRole("listitem")).toHaveCount(4);
  await expect(panel.getByText(/^All clear/)).toBeInViewport({ ratio: 1 });
  await expect(panel.locator(".access-scroll-edge")).toHaveCount(0);
  const departments = block(page, "Access by department");
  for (const row of [0, 1])
    await expect(departments.getByRole("link").nth(row)).toBeInViewport({
      ratio: 1,
    });
  await expectFootOnOneLine(departments);
  await expectNoPageScroll(page);
});

test("Access by department counts the rows shown, fades while more are below, and keeps the catalog order", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = await mockAccessApi(page);
  const names = [
    "Inventory",
    "Finance",
    "Sales",
    "Purchasing",
    "Warehouse",
    "Logistics",
    "Quality",
    "Maintenance",
    "Human resources",
    "Payroll",
    "Legal",
    "Marketing",
    "Support",
    "Research",
  ];
  const catalog = names.map((name, index) => ({
    id:
      index === 0
        ? ids.inventory
        : index === 1
          ? ids.finance
          : fixtureId(3000 + index),
    department_name: name,
    created_at: created,
    updated_at: created,
    deleted_at: null,
    is_deleted: false,
    performed_by: ids.rosa,
  }));
  api.on("GET", "/api/departments", (route) =>
    route.fulfill({ json: listPage(catalog, new URL(route.request().url())) }),
  );
  await page.goto("/access?view=overview");
  const departments = block(page, "Access by department");
  const rows = departments.getByRole("link");
  await expect(rows).toHaveCount(14);
  await expect(rows).toHaveText(names.map((name) => new RegExp(`^${name}`)));

  // The count names the rows that fit in full.
  const body = departments.locator("[data-overview-body]");
  const fitting = await body.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return [...node.querySelectorAll("li")].filter(
      (row) => row.getBoundingClientRect().bottom <= box.bottom + 0.5,
    ).length;
  });
  expect(fitting).toBeGreaterThanOrEqual(2);
  expect(fitting).toBeLessThan(14);
  await expect(departments).toContainText(`${fitting} of 14 shown`);
  await expect(
    departments.locator("[data-overview-body] + .access-scroll-edge"),
  ).toHaveCount(1);
  const fade = () =>
    body.evaluate((node) => getComputedStyle(node).maskImage !== "none");
  await expect.poll(fade).toBe(true);

  // A keyboard-focused row is never under the fade.
  await rows.nth(fitting - 1).focus();
  await page.keyboard.press("Tab");
  await expect(rows.nth(fitting)).toBeFocused();
  await expect.poll(fade).toBe(false);
  // The focused row scrolled into the body in full. The grid gives the
  // body a fractional height while scroll offsets are whole pixels, so up
  // to 1px may stay out of reach; that is the tolerance.
  const inBody = (row: number) =>
    body.evaluate((node, index) => {
      const box = node.getBoundingClientRect();
      const link = node.querySelectorAll("a")[index].getBoundingClientRect();
      return link.top >= box.top - 1 && link.bottom <= box.bottom + 1;
    }, row);
  expect(await inBody(fitting)).toBe(true);
  await rows.nth(fitting).blur();

  // At the end the fade goes and the last row shows in full.
  await body.evaluate((node) => node.scrollTo({ top: node.scrollHeight }));
  await expect.poll(fade).toBe(false);
  expect(await inBody(13)).toBe(true);
  await expectNoPageScroll(page);
});

test("an empty or failed sign-in feed says so inside its own panel", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.securityEvents = [];
  await page.goto("/access?view=overview");
  await expect(block(page, "Recent sign-ins")).toContainText("No sign-ins yet");

  let unavailable = true;
  api.on("GET", "/api/security-events", async (route) => {
    if (!unavailable) return "next";
    await route.fulfill({
      status: 503,
      json: { detail: "Private failure canary" },
    });
  });
  await page.reload();
  const feed = block(page, "Recent sign-ins");
  await expect(feed.getByRole("alert")).toContainText(
    "Sign-ins could not be loaded.",
  );
  await expect(feed).not.toContainText("Private failure canary");
  // The other blocks keep their content.
  await expect(attention(page).getByRole("listitem").first()).toBeVisible();
  unavailable = false;
  await feed.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(feed).toContainText("No sign-ins yet");
});

test("Needs attention lists only counts above zero, names the rest, and each verb opens the filtered list", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.groups.set(empty, group(empty, "New hires", [], []));
  api.monitoring.set(ids.dee, {
    active_session_count: 0,
    mfa_verified_totp: true,
    mfa_observed_at: "2026-10-01T00:00:00Z",
  });
  await page.goto("/access?view=overview");
  const items = attention(page).getByRole("listitem");
  await expect(items).toHaveText([
    /^1 invitation not accepted\s*Review$/,
    /^1 person in no group\s*Add to groups$/,
    /^1 group without access\s*Review$/,
    /^1 group without members\s*Show$/,
    /^1 guest's access ends soon\s*Show$/,
  ]);
  await expect(attention(page)).toContainText(
    "All clear: administrators without two-step, departments without a manager.",
  );

  await items
    .getByRole("link", { name: "Add to groups: 1 person in no group" })
    .click();
  await expect(page).toHaveURL(/view=people&group=none/);
  const people = page.getByRole("table", { name: "People" });
  await expect(people.getByRole("row")).toHaveCount(2);
  await expect(people.getByRole("row", { name: /cy/ })).toBeVisible();
  // The link lands as a chip.
  await expect(activeChip(page, "Group: In no group")).toBeVisible();

  await page.goto("/access?view=overview");
  await items
    .getByRole("link", { name: "Review: 1 group without access" })
    .click();
  await expect(page).toHaveURL(/view=groups&filter=no-access/);
  const groups = page.getByRole("table", { name: "Groups" });
  await expect(groups.getByRole("row")).toHaveCount(2);
  await expect(groups.getByRole("row", { name: /New hires/ })).toBeVisible();
  // Groups use the same chips; removing one clears it from the URL too.
  await expect(activeChip(page, "Show: Without access")).toBeVisible();
  // The header counts every group; the table footer counts the filter.
  await expect(page.getByText("3 groups", { exact: true })).toBeVisible();
  await expect(page.getByText("1 group", { exact: true })).toBeVisible();
  await activeChip(page, "Remove filter: Show").click();
  await expect(page).not.toHaveURL(/filter=/);
  await expect(groups.getByRole("row")).toHaveCount(4);

  await page.goto("/access?view=overview");
  await items
    .getByRole("link", { name: "Show: 1 guest's access ends soon" })
    .click();
  await expect(people.getByRole("row")).toHaveCount(2);
  await expect(people.getByRole("row", { name: /Ana Santos/ })).toBeVisible();
});

// SD-C14
test("a department without a manager shows in Needs attention until a manager joins its group", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  const managers = fixtureId(620);
  api.groups.set(
    managers,
    group(
      managers,
      "Finance managers",
      [],
      [{ department_id: ids.finance, module_id: null, level: "manage" }],
    ),
  );
  // Inventory has no group at manage: its verb opens Create group.
  api.departmentsWithoutManager = [ids.finance, ids.inventory];
  // The server lists Finance until a manager joins its group.
  api.on("PUT", `/api/access/groups/${managers}/members`, () => {
    api.departmentsWithoutManager = [ids.inventory];
    return "next";
  });
  await page.goto("/access?view=overview");
  const panel = attention(page);
  const items = panel.getByRole("listitem");
  // Last, in the order of the department catalog read.
  await expect(items.filter({ hasText: "has no manager" })).toHaveText([
    /^Inventory has no manager\s*Add a manager$/,
    /^Finance has no manager\s*Add a manager$/,
  ]);
  await expect(items.last()).toHaveText(/^Finance has no manager/);
  await expect(panel).toContainText(/Needs attention\s*7/);
  await expect(panel).not.toContainText("departments without a manager");

  await items
    .getByRole("button", { name: "Add a manager: Inventory has no manager" })
    .click();
  const create = page.getByRole("dialog", { name: "Create a group" });
  await expect(create).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(create).toBeHidden();

  await items
    .getByRole("link", { name: "Add a manager: Finance has no manager" })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/access\\?view=groups&group=${managers}&tab=members$`),
  );
  const sheet = page.getByRole("dialog", { name: "Finance managers" });
  await sheet.getByRole("button", { name: "Add Ben Cruz" }).click();
  await sheet.getByRole("button", { name: "Save members" }).click();
  await expect(
    sheet.getByRole("button", { name: /^(Save members|Saving…)$/ }),
  ).toHaveCount(0);
  await sheet.getByRole("button", { name: "Close" }).click();

  // Back through the sidebar, so the cache is kept: the summary is read again.
  const reads = api.summaryReads;
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Overview", exact: true })
    .click();
  await expect(items.filter({ hasText: "has no manager" })).toHaveText([
    /^Inventory has no manager/,
  ]);
  expect(api.summaryReads).toBeGreaterThan(reads);
});

test("the last active administrator is flagged first after two-step", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  const dee = api.users.get(ids.dee);
  if (dee) api.users.set(ids.dee, { ...dee, status: "disabled" });
  api.monitoring.set(ids.rosa, {
    active_session_count: 1,
    mfa_verified_totp: false,
    mfa_observed_at: "2026-10-01T00:00:00Z",
  });
  await page.goto("/access?view=overview");
  const items = attention(page).getByRole("listitem");
  await expect(items.nth(0)).toContainText("1 administrator without two-step");
  await expect(items.nth(0)).toHaveAttribute("data-tone", "warn");
  await expect(items.nth(1)).toContainText("1 active administrator");
  await expect(items.nth(1)).toContainText(
    "Make a second person an administrator.",
  );
  await expect(items.nth(1)).toHaveAttribute("data-tone", "warn");
  await items
    .getByRole("link", { name: "Show: 1 active administrator" })
    .click();
  await expect(page).toHaveURL(/role=admin&status=active/);
});

test("two-step attention keeps known absence apart from unknown and links to the same population", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.monitoring.set(ids.rosa, {
    active_session_count: 1,
    mfa_verified_totp: false,
    mfa_observed_at: "2026-10-01T00:00:00Z",
  });
  api.monitoring.set(ids.dee, {
    active_session_count: 0,
    mfa_verified_totp: null,
    mfa_observed_at: null,
  });
  await page.goto("/access?view=overview");
  const items = attention(page).getByRole("listitem");
  await items
    .getByRole("link", { name: "Review: 1 administrator without two-step" })
    .click();
  const people = page.getByRole("table", { name: "People", exact: true });
  await expect(people.getByRole("row")).toHaveCount(2);
  await expect(people.getByRole("row", { name: /Rosa Reyes/ })).toBeVisible();
  await expect.poll(() => api.listReads.at(-1)?.get("mfa")).toBe("without");
  await page.goto("/access?view=overview");
  await items
    .getByRole("link", {
      name: "Review: 1 administrator, two-step unknown",
    })
    .click();
  await expect(people.getByRole("row")).toHaveCount(2);
  await expect(people.getByRole("row", { name: /Dee Lim/ })).toBeVisible();
  await expect.poll(() => api.listReads.at(-1)?.get("mfa")).toBe("unknown");
});

test("an unavailable summary never manufactures zero, and Retry recovers each block", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  const gate = heldResponse();
  let unavailable = true;
  api.on("GET", "/api/users/summary", async (route) => {
    await gate.released;
    if (unavailable)
      await route.fulfill({
        status: 503,
        json: { detail: "Private failure canary" },
      });
    else return "next";
  });
  await page.goto("/access?view=overview");
  // The frame comes first: every block's heading, then its own skeleton.
  for (const title of [
    "Who's here",
    "Needs attention",
    "Recent sign-ins",
    "Access by department",
  ])
    await expect(
      page.getByRole("heading", { level: 2, name: title, exact: true }),
    ).toBeVisible();
  await expect(
    page.getByText("Loading who's here…", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/0 signed in now/)).toHaveCount(0);
  gate.release();
  for (const title of ["Who's here", "Needs attention"]) {
    const failed = block(page, title).getByRole("alert");
    await expect(failed).toBeVisible();
    await expect(block(page, title)).not.toContainText(
      "Private failure canary",
    );
    await expect(block(page, title).getByText(/^0\b/)).toHaveCount(0);
  }
  await expect(block(page, "Who's here").getByRole("link")).toHaveCount(0);
  unavailable = false;
  await block(page, "Who's here")
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  await expect(block(page, "Who's here")).toContainText("signed in now");
  await expect(attention(page).getByRole("alert")).toHaveCount(0);
  await expect(attention(page).getByRole("listitem").first()).toBeVisible();
});

test("the history windows count the full eligible population and drilldowns filter before page totals", async ({
  page,
}) => {
  const now = Date.parse("2026-10-07T12:00:00Z");
  const api = await mockAccessApi(page, { now });
  api.users.clear();
  api.monitoring.clear();
  api.adminSessions = [];
  const knownAt = new Date(now - 90 * DAY).toISOString();
  api.users.set(
    ids.rosa,
    person({ id: ids.rosa, username: "rosa", role: "admin" }),
  );
  api.monitoring.set(ids.rosa, {
    active_session_count: 1,
    mfa_verified_totp: true,
    mfa_observed_at: knownAt,
    last_sign_in_at: knownAt,
    last_active_at: new Date(now).toISOString(),
  });
  // Fifty-two eligible null histories exceed one 50-row page; they are not inactivity.
  for (let index = 0; index < 52; index += 1) {
    const id = fixtureId(1500 + index);
    api.users.set(
      id,
      person({
        id,
        username: `unknown${String(index).padStart(2, "0")}`,
        display_name: `No history ${String(index).padStart(2, "0")}`,
      }),
    );
  }
  for (let index = 0; index < 3; index += 1) {
    const id = fixtureId(980 + index);
    api.users.set(
      id,
      person({
        id,
        username: `known${index}`,
        display_name: `Known inactive ${index}`,
      }),
    );
    api.monitoring.set(id, {
      active_session_count: 0,
      mfa_verified_totp: null,
      mfa_observed_at: null,
      last_sign_in_at: knownAt,
      last_active_at: knownAt,
    });
  }
  for (const [index, fields] of [
    [0, { status: "pending" as const }],
    [1, { status: "disabled" as const }],
    [2, { expires_at: new Date(now - DAY).toISOString() }],
    [3, { is_deleted: true, deleted_at: knownAt }],
  ] as const) {
    const id = fixtureId(990 + index);
    api.users.set(id, person({ id, username: `excluded${index}`, ...fields }));
    api.monitoring.set(id, {
      active_session_count: 0,
      mfa_verified_totp: null,
      mfa_observed_at: null,
      last_sign_in_at: null,
      last_active_at: knownAt,
    });
  }

  await page.goto("/access?view=overview");
  const legend = block(page, "Who's here").getByRole("list", {
    name: "Last sign-in",
    exact: true,
  });
  await expect(
    legend.getByRole("link", { name: "Never signed in 52", exact: true }),
  ).toBeVisible();
  await expect(
    legend.getByRole("link", { name: "Older 3", exact: true }),
  ).toBeVisible();
  const asOf = await page.evaluate(
    (timestamp) =>
      new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(
        timestamp,
      ),
    now,
  );
  await expect(block(page, "Who's here")).toContainText(`As of ${asOf}`);
  await legend
    .getByRole("link", { name: "Never signed in 52", exact: true })
    .click();
  await expect(page).toHaveURL(/history=no-recorded-sign-in/);
  const people = page.getByRole("table", { name: "People", exact: true });
  await expect(people.getByRole("row")).toHaveCount(51);
  await expect(page.getByText("52 people", { exact: true })).toBeVisible();
  await expect(people).not.toContainText(/Known inactive|excluded/);
  await page
    .locator('[data-slot="table-container"]')
    .filter({ visible: true })
    .evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
  await expect(people.getByRole("row")).toHaveCount(53);
  await expect(page.getByText("End of list", { exact: true })).toBeVisible();
  await page
    .getByRole("searchbox", { name: "Search people", exact: true })
    .fill("No history 51");
  await expect(page.getByText("1 person", { exact: true })).toBeVisible();
  await expect
    .poll(() => Object.fromEntries(api.listReads.at(-1) ?? []))
    .toMatchObject({
      history: "no-recorded-sign-in",
      search: "No history 51",
      offset: "0",
      limit: "50",
    });

  await page.goto("/access?view=overview");
  await legend.getByRole("link", { name: "Older 3", exact: true }).click();
  await expect(page).toHaveURL(/history=inactive/);
  await expect(page).toHaveURL(/inactive_days=30/);
  await expect(page.getByText("3 people", { exact: true })).toBeVisible();
  await expect(people).not.toContainText(/No history|excluded|rosa@example/);
  await expect
    .poll(() => Object.fromEntries(api.listReads.at(-1) ?? []))
    .toMatchObject({ history: "inactive", inactive_days: "30", offset: "0" });
});

test("Access by department counts people per department and opens People filtered by it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockAccessApi(page);
  await page.goto("/access?view=overview");
  const departments = block(page, "Access by department");
  // Administrators manage every department and are counted apart.
  await expect(departments).toContainText("2 administrators manage all.");
  await expect(departments.getByRole("link")).toHaveText([
    /^Inventory\s*2/,
    /^Finance\s*1/,
  ]);
  await expect(
    departments.getByRole("link", {
      // Ana is a guest: the group gives Write, she counts at Read.
      name: "Inventory, 2 people with access: 1 Read, 1 Write, 0 Manage",
      exact: true,
    }),
  ).toBeVisible();
  await expect(departments).toContainText(/Read\s*Write\s*Manage/);
  await expect(departments).toContainText("All 2 shown");
  await departments.getByRole("link", { name: /^Finance/ }).click();
  await expect(page).toHaveURL(
    new RegExp(`view=people&department=${ids.finance}`),
  );
  await expect(activeChip(page, "Department: Finance")).toBeVisible();
  const people = page.getByRole("table", { name: "People" });
  await expect(people.getByRole("row")).toHaveCount(2);
  await expect(people.getByRole("row", { name: /Ben Cruz/ })).toBeVisible();
});

test("Overview counts use bounded filtered totals beyond the first page and say when access counts are partial", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.groups.clear();
  for (let index = 0; index < 121; index++) {
    api.groups.set(
      fixtureId(500 + index),
      group(fixtureId(500 + index), `Empty ${index}`, [], []),
    );
    api.users.set(
      fixtureId(2000 + index),
      person({ id: fixtureId(2000 + index), username: `unassigned${index}` }),
    );
  }
  await page.goto("/access?view=overview");
  const items = attention(page).getByRole("listitem");
  await expect(items.filter({ hasText: "groups without access" })).toHaveText(
    /^121 groups without access/,
  );
  await expect(items.filter({ hasText: "groups without members" })).toHaveText(
    /^121 groups without members/,
  );
  await expect(items.filter({ hasText: "in no group" })).toHaveText(
    /^124 people in no group/,
  );
  await expect(block(page, "Access by department")).toContainText(
    "Counts from the first 100 of 121 groups.",
  );
  // Counts are one-row totals; the group list is one bounded page; the
  // only ID lookup names the feed and the roster.
  const users = api.calls.filter(
    (call) => call.method === "GET" && call.path === "/api/users",
  );
  const counts = [...api.countReads];
  expect(counts.length).toBeGreaterThan(0);
  expect(
    counts.every(
      (query) => query.get("limit") === "1" && query.get("offset") === "0",
    ),
  ).toBe(true);
  // Two list reads: the ID lookup and one bounded page of guests.
  expect(users.length - counts.length).toBe(2);
  expect(
    api.listReads.map((query) =>
      query.getAll("ids").length
        ? "ids"
        : `${query.get("role")}:${query.get("limit")}`,
    ),
  ).toEqual(expect.arrayContaining(["ids", "guest:100"]));
  expect(api.listReads).toHaveLength(2);
  const groupLists = api.calls
    .filter(
      (call) => call.method === "GET" && call.path === "/api/access/groups",
    )
    .map((call) => call.path);
  expect(groupLists).toHaveLength(3);
});

test("the Overview is a still page from 1280 px and stacks for a phone", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  seedActivity(api);
  for (const size of [
    { width: 1280, height: 720 },
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(size);
    await page.goto("/access?view=overview");
    await expect(
      block(page, "Access by department").getByRole("link", {
        name: /^Inventory/,
      }),
    ).toBeVisible();
    await expect(attention(page).getByRole("listitem").first()).toBeVisible();
    await expectNoPageScroll(page);
    // From 768 px tall Needs attention stays whole; below that its body
    // may scroll. The feed and departments always may.
    if (size.height < 768) continue;
    const clipped = await attention(page).evaluate(
      (panel) =>
        [panel, ...panel.querySelectorAll("*")].filter(
          (node) => node.scrollHeight > node.clientHeight + 1,
        ).length,
    );
    expect(clipped).toBe(0);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/access?view=overview");
  await expect(attention(page).getByRole("listitem").first()).toBeVisible();
  await expectNoHorizontalScroll(page);
  const tops: number[] = [];
  // On a phone what needs attention comes before the sign-in feed.
  for (const title of [
    "Who's here",
    "Needs attention",
    "Recent sign-ins",
    "Access by department",
  ]) {
    const box = await block(page, title).boundingBox();
    tops.push(box?.y ?? -1);
  }
  expect([...tops].sort((left, right) => left - right)).toEqual(tops);
});

test("the Overview header has one primary action and no Security shortcut", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.goto("/access?view=overview");
  await expect(
    page.getByRole("heading", { level: 1, name: "Access overview" }),
  ).toBeVisible();
  const main = page.getByRole("main");
  await expect(
    main.getByRole("link", { name: "Security", exact: true }),
  ).toHaveCount(0);
  await expect(
    main.getByRole("heading", { name: "Invitation settings" }),
  ).toHaveCount(0);
  await expect(
    main.getByRole("button", { name: "Invite person", exact: true }),
  ).toHaveAttribute("data-variant", "default");
  await expect(
    main.getByRole("button", { name: "Create group", exact: true }),
  ).not.toHaveAttribute("data-variant", "default");

  await main
    .getByRole("button", { name: "Invite person", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Invite a person" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await main.getByRole("button", { name: "Create group", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Create a group" }),
  ).toBeVisible();
});

test("invitation settings open from People and save only the changed value with the revision", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  await page.goto("/access?view=people");
  await page
    .getByRole("button", { name: "Invitation settings", exact: true })
    .click();
  const settings = page.getByRole("dialog", {
    name: "Invitation settings",
    exact: true,
  });
  const expiry = settings.getByLabel("Invitation link works for (days)");
  const guest = settings.getByLabel("Guest access length (days)");
  await expect(expiry).toHaveValue("7");
  await expect(guest).toHaveValue("45");
  const save = settings.getByRole("button", { name: "Save settings" });
  await expect(save).toBeDisabled();
  await expect(save).toHaveAccessibleDescription("No changes to save.");
  // Enter in a field with nothing changed sends nothing.
  await guest.press("Enter");
  await expect(settings).toBeVisible();
  expect(api.sent("PATCH", "/api/workspace")).toHaveLength(0);

  await guest.fill("0");
  await save.click();
  await expect(
    settings.getByText("Enter a whole number from 1 to 365."),
  ).toBeVisible();
  expect(api.sent("PATCH", "/api/workspace")).toHaveLength(0);

  await guest.fill("60");
  await save.click();
  await expect(save).toBeDisabled();
  expect(api.sent("PATCH", "/api/workspace")[0]?.body).toEqual({
    revision: 3,
    guest_duration_days: 60,
  });
  await expect(guest).toHaveValue("60");
});

test("a settings save against a newer revision shows the new values and can be sent again", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  await page.goto("/access?view=people");
  await page
    .getByRole("button", { name: "Invitation settings", exact: true })
    .click();
  const settings = page.getByRole("dialog", {
    name: "Invitation settings",
    exact: true,
  });
  const guest = settings.getByLabel("Guest access length (days)");
  await expect(guest).toHaveValue("45");
  // Another administrator changed the invitation length meanwhile.
  api.workspace = {
    ...api.workspace,
    invitation_expiry_days: 10,
    revision: 4,
  };

  await guest.fill("30");
  await settings.getByRole("button", { name: "Save settings" }).click();
  const notice = settings.getByRole("alert").filter({
    hasText: "Someone else changed these settings",
  });
  await expect(notice).toContainText("invitation links work for 10 days");
  await expect(notice).toHaveAttribute("data-variant", "destructive");
  await expect(guest).toHaveValue("30");

  await settings.getByRole("button", { name: "Save again" }).click();
  await expect(notice).toBeHidden();
  const patches = api.sent("PATCH", "/api/workspace");
  expect(patches.map((call) => call.body)).toEqual([
    { revision: 3, guest_duration_days: 30 },
    { revision: 4, guest_duration_days: 30 },
  ]);
  expect(api.workspace).toMatchObject({
    invitation_expiry_days: 10,
    guest_duration_days: 30,
  });
});
