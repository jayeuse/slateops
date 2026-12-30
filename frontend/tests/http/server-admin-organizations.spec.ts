import {
  expect,
  expectNoHorizontalScroll,
  signedInAsServerAdmin,
  test,
  type Page,
} from "./helpers/test";
import { smallTargets } from "./helpers/layout";
import { pageOf } from "../helpers/pagination";

const password = "synthetic acting password";
const serverAdminId = "00000000-0000-4000-8000-000000000901";
const activeOrgId = "00000000-0000-4000-8000-000000000811";
const pausedOrgId = "00000000-0000-4000-8000-000000000812";

type OrganizationBody = Record<string, unknown> & {
  id: string;
  name: string;
  status: "active" | "paused";
  level: "free" | "office" | "headquarters";
  owner: { id: string; email: string; display_name: string | null } | null;
};

function organization(overrides: Partial<OrganizationBody>): OrganizationBody {
  return {
    id: activeOrgId,
    name: "Reyes Trading",
    status: "active",
    paused_at: null,
    pause_reason: null,
    owner: {
      id: "00000000-0000-4000-8000-000000000821",
      email: "ana@example.test",
      display_name: "Ana Reyes",
    },
    level: "office",
    people: 9,
    guests: 2,
    last_activity_at: "2026-12-29T08:30:00Z",
    created_at: "2026-12-10T00:00:00Z",
    ...overrides,
  };
}

type Write = { method: string; path: string; body: unknown };

async function installOrganizations(
  page: Page,
  options: { failFirstRead?: boolean; initial?: OrganizationBody[] } = {},
) {
  await signedInAsServerAdmin(page);
  await page.route("**/api/server/notifications/unread-count", (route) =>
    route.fulfill({ json: { unread_count: 0 } }),
  );
  let failedRead = false;
  const disallowedRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return;
    const allowed =
      url.pathname.startsWith("/api/server/") ||
      url.pathname.startsWith("/api/auth/") ||
      url.pathname === `/api/users/${serverAdminId}/preferences` ||
      url.pathname === "/api/workspace/appearance";
    if (!allowed)
      disallowedRequests.push(`${request.method()} ${url.pathname}`);
  });

  const state = {
    organizations: options.initial ?? [
      organization({}),
      organization({
        id: pausedOrgId,
        name: "North Harbor Logistics",
        status: "paused",
        paused_at: "2026-12-30T04:00:00Z",
        pause_reason: "Unpaid invoice",
        owner: {
          id: "00000000-0000-4000-8000-000000000822",
          email: "ben@example.test",
          display_name: null,
        },
        level: "free",
        people: 2,
        guests: 0,
        last_activity_at: null,
        created_at: "2026-12-01T00:00:00Z",
      }),
    ],
    reads: [] as string[],
    writes: [] as Write[],
    refuse: null as { status: number; code: string } | null,
    disallowedRequests,
  };

  await page.route("**/api/server/organizations**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET") {
      state.reads.push(url.search);
      if (options.failFirstRead && !failedRead) {
        failedRead = true;
        return route.fulfill({
          status: 500,
          json: { detail: "Server error" },
        });
      }
      const search = (url.searchParams.get("search") ?? "").toLowerCase();
      const status = url.searchParams.get("status");
      const level = url.searchParams.get("level");
      const sortBy = url.searchParams.get("sort_by");
      const items = state.organizations
        .filter((item) => {
          if (status && item.status !== status) return false;
          if (level && item.level !== level) return false;
          if (search) {
            const haystack =
              `${item.name} ${item.owner?.email ?? ""}`.toLowerCase();
            if (!haystack.includes(search)) return false;
          }
          return true;
        })
        .sort((left, right) => {
          if (sortBy === "name") return left.name.localeCompare(right.name);
          return String(right.created_at).localeCompare(
            String(left.created_at),
          );
        });
      return route.fulfill({
        json: pageOf(items, { limit: 25, offset: 0, total: items.length }),
      });
    }

    state.writes.push({
      method: request.method(),
      path: url.pathname,
      body: request.postDataJSON(),
    });
    if (state.refuse) {
      const { status, code } = state.refuse;
      state.refuse = null;
      return route.fulfill({
        status,
        json: { detail: { code, message: "refused" } },
      });
    }
    if (url.pathname.endsWith("/pause")) {
      const body = request.postDataJSON() as { reason: string };
      const pausedAt = "2026-12-30T10:00:00Z";
      state.organizations = state.organizations.map((item) =>
        url.pathname.includes(item.id)
          ? {
              ...item,
              status: "paused",
              paused_at: pausedAt,
              pause_reason: body.reason,
            }
          : item,
      );
      return route.fulfill({
        json: { id: activeOrgId, status: "paused", paused_at: pausedAt },
      });
    }
    state.organizations = state.organizations.map((item) =>
      url.pathname.includes(item.id)
        ? { ...item, status: "active", paused_at: null, pause_reason: null }
        : item,
    );
    return route.fulfill({
      json: { id: activeOrgId, status: "active", paused_at: null },
    });
  });

  return state;
}

test("the server admin filters, pauses with a refused then accepted password, and resumes an organization at 1440", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await installOrganizations(page);
  await page.goto("/server?view=organizations");

  const table = page.getByRole("table", { name: "Organizations" });
  await expect(table.getByRole("row", { name: /Reyes Trading/ })).toHaveText(
    /Reyes Trading.*ana@example\.test.*Ana Reyes.*Office.*9.*2 guests.*Dec 29, 2026.*Active.*Pause/,
  );
  await expect(
    table.getByRole("row", { name: /North Harbor Logistics/ }),
  ).toHaveText(
    /North Harbor Logistics.*Paused Dec 30, 2026 · Unpaid invoice.*ben@example\.test.*Free.*2.*None yet.*Paused.*Resume/,
  );
  await expect(table.getByRole("button", { name: /^More for / })).toHaveCount(
    0,
  );
  await expectNoHorizontalScroll(page);

  await page.getByRole("button", { name: "Status: all" }).click();
  await page.getByRole("radio", { name: "Paused" }).click();
  await expect(table.getByRole("row", { name: /Reyes Trading/ })).toHaveCount(
    0,
  );
  await expect(
    table.getByRole("row", { name: /North Harbor Logistics/ }),
  ).toBeVisible();
  expect(state.reads.at(-1)).toBe(
    "?limit=25&offset=0&status=paused&sort_by=created_at&sort_order=desc",
  );

  await page.getByRole("button", { name: "Remove filter: Status" }).click();
  await page
    .getByRole("searchbox", { name: "Search organizations" })
    .fill("reyes");
  await expect(
    table.getByRole("row", { name: /North Harbor Logistics/ }),
  ).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Sort organizations" })
    .selectOption("name");
  await expect
    .poll(() => state.reads.at(-1))
    .toBe("?limit=25&offset=0&search=reyes&sort_by=name&sort_order=asc");
  await expect(table.getByRole("row", { name: /Reyes Trading/ })).toBeVisible();

  await page.getByRole("button", { name: "Pause Reyes Trading" }).click();
  const pauseDialog = page.getByRole("dialog", {
    name: "Pause Reyes Trading?",
  });
  await expect(pauseDialog).toContainText(
    "People in this organization cannot open it until you resume it. Its background work stops. Nothing is deleted.",
  );
  await expect(
    pauseDialog.getByText("Only the server admin sees it."),
  ).toBeVisible();
  await pauseDialog.getByLabel("Reason").fill("Payment overdue");
  await pauseDialog.getByLabel("Your password").fill(password);

  state.refuse = { status: 403, code: "password_invalid" };
  await pauseDialog.getByRole("button", { name: "Pause organization" }).click();
  await expect(pauseDialog.getByRole("alert")).toContainText(
    "Your password is not correct.",
  );
  await expect(pauseDialog.getByLabel("Reason")).toHaveValue("Payment overdue");

  await pauseDialog.getByRole("button", { name: "Pause organization" }).click();
  await expect(pauseDialog).toHaveCount(0);
  await expect(page.getByText("Reyes Trading is paused")).toBeVisible();
  const resumeButton = page.getByRole("button", {
    name: "Resume Reyes Trading",
  });
  await expect(resumeButton).toBeFocused();
  await expect(table.getByRole("row", { name: /Reyes Trading/ })).toHaveText(
    /Paused Dec 30, 2026 · Payment overdue.*Paused.*Resume/,
  );

  await resumeButton.click();
  const resumeDialog = page.getByRole("dialog", {
    name: "Resume Reyes Trading?",
  });
  await expect(resumeDialog).toContainText("People can open it again at once.");
  await resumeDialog.getByLabel("Your password").fill(password);

  state.refuse = { status: 409, code: "owner_disabled" };
  await resumeDialog
    .getByRole("button", { name: "Resume organization" })
    .click();
  await expect(resumeDialog.getByRole("alert")).toContainText(
    "Turn on the owner's account first.",
  );

  const readsBeforeConflict = state.reads.length;
  state.refuse = { status: 409, code: "organization_state" };
  await resumeDialog
    .getByRole("button", { name: "Resume organization" })
    .click();
  await expect(resumeDialog.getByRole("alert")).toContainText(
    "This organization is not paused. The list was updated.",
  );
  await expect
    .poll(() => state.reads.length)
    .toBeGreaterThan(readsBeforeConflict);

  await resumeDialog
    .getByRole("button", { name: "Resume organization" })
    .click();
  await expect(resumeDialog).toHaveCount(0);
  await expect(page.getByText("Reyes Trading is active again")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Pause Reyes Trading" }),
  ).toBeFocused();

  expect(state.writes).toEqual([
    {
      method: "POST",
      path: `/api/server/organizations/${activeOrgId}/pause`,
      body: { reason: "Payment overdue", password },
    },
    {
      method: "POST",
      path: `/api/server/organizations/${activeOrgId}/pause`,
      body: { reason: "Payment overdue", password },
    },
    {
      method: "POST",
      path: `/api/server/organizations/${activeOrgId}/resume`,
      body: { password },
    },
    {
      method: "POST",
      path: `/api/server/organizations/${activeOrgId}/resume`,
      body: { password },
    },
    {
      method: "POST",
      path: `/api/server/organizations/${activeOrgId}/resume`,
      body: { password },
    },
  ]);
  expect(state.disallowedRequests).toEqual([]);
});

test("Organizations fits 390 phone width and handles error, retry, and empty states", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installOrganizations(page, { failFirstRead: true });
  await page.goto("/server?view=organizations");

  await expect(
    page.getByText("Organizations could not be loaded."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();

  const list = page.getByRole("list", { name: "Organizations" });
  await expect(list).toContainText("Reyes Trading");
  await expect(list).toContainText("North Harbor Logistics");
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page.getByRole("main"))).toEqual([]);

  await page.getByRole("button", { name: "Pause Reyes Trading" }).click();
  await expect(
    page.getByRole("dialog", { name: "Pause Reyes Trading?" }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.keyboard.press("Escape");

  await page
    .getByRole("searchbox", { name: "Search organizations" })
    .fill("missing-org");
  await expect(
    page.getByText("No organizations match these filters"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(list).toContainText("Reyes Trading");
});

test("Organizations shows an empty state when there are no organizations yet", async ({
  page,
}) => {
  await installOrganizations(page, { initial: [] });
  await page.goto("/server?view=organizations");
  await expect(page.getByText("No organizations yet")).toBeVisible();
});
