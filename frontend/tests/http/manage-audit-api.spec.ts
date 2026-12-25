import { readFile } from "node:fs/promises";

import { personColorIndex } from "../../src/lib/person-color";
import {
  answeredHeaders,
  expect,
  expectAnsweredReference,
  expectNoHorizontalScroll,
  heldResponse,
  signedInAs,
  signedInSession,
  test,
  type Route,
  type Page,
} from "./helpers/test";
import { fixtureId } from "./helpers/access-api";
import { mockMfa } from "./helpers/mfa";
import { profilePreferences, profileSelf } from "./helpers/profile-api";
import { keysetPageOf, keysetStart, pageOf } from "../helpers/pagination";

const ACTOR_ID = "00000000-0000-4000-8000-000000000201";
const NULL_LABEL_ACTOR_ID = "00000000-0000-4000-8000-000000000202";
const UNKNOWN_ACTOR_ID = "00000000-0000-4000-8000-000000000203";

type AuditLogFixture = {
  id: string;
  created_at: string;
  performed_by: string | null;
  action: "create" | "update" | "delete";
  entity_type: string;
  entity_id: string | null;
  department_id: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  request_id: string | null;
  request_method: string | null;
  request_path: string | null;
  actor_label: string | null;
  actor_name: string | null;
  note: string | null;
  target_label?: string;
};

const CSV_HEADER =
  '"Date","User","Entity","Action","Target","Before","After"\r\n';

function wireAuditLog(log: AuditLogFixture) {
  const snapshot = [
    log.after?.name,
    log.after?.title,
    log.before?.name,
    log.before?.title,
  ].find(
    (value): value is string =>
      typeof value === "string" && Boolean(value.trim()),
  );
  return {
    ...log,
    target_label:
      log.target_label ??
      snapshot ??
      `${humanize(log.entity_type)} · name unavailable`,
  };
}

function humanize(value: string): string {
  return value
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function fixtureCsv(logs: AuditLogFixture[]): string {
  function quote(value: string) {
    const neutral = /^\s*[=+\-@]/.test(value) ? `'${value}` : value;
    return `"${neutral.replaceAll('"', '""')}"`;
  }
  function values(
    value: Record<string, unknown> | null,
    empty: string,
  ): string {
    if (!value || !Object.keys(value).length) return empty;
    return Object.entries(value)
      .map(
        ([key, item]) =>
          `${humanize(key)}: ${typeof item === "object" ? JSON.stringify(item) : String(item)}`,
      )
      .join("\n");
  }
  const rows = logs.map((log) =>
    [
      log.created_at,
      log.actor_name?.trim() || "Unknown person",
      humanize(log.entity_type),
      humanize(log.action),
      wireAuditLog(log).target_label,
      values(log.before, "No previous values recorded."),
      values(log.after, "No updated values recorded."),
    ]
      .map(quote)
      .join(","),
  );
  return [CSV_HEADER.slice(0, -2), ...rows].join("\r\n");
}

function makeAuditLogs(count = 12): AuditLogFixture[] {
  return Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    const performer = number % 2 === 0 ? NULL_LABEL_ACTOR_ID : ACTOR_ID;
    return {
      id: fixtureId(1000 + number),
      created_at: `2026-09-${String(12 - (index % 12)).padStart(2, "0")}T12:30:00Z`,
      performed_by: number % 7 === 0 ? null : performer,
      action: (["create", "update", "delete"] as const)[number % 3],
      entity_type: number % 2 === 0 ? "users" : "records",
      // Distinct leading digits: a target without a name reads as its kind
      // and the first 8 characters of its id.
      entity_id: `${String(2000 + number).padStart(8, "0")}-0000-4000-8000-000000000000`,
      department_id: null,
      before: number % 3 === 0 ? { status: "assigned" } : null,
      after: { status: number % 3 === 0 ? "in progress" : "active" },
      request_id: null,
      request_method: "PATCH",
      request_path: `/api/records/${fixtureId(2000 + number)}`,
      actor_label: null,
      actor_name:
        number % 7 === 0
          ? null
          : number % 2 === 0
            ? "Tara Reyes"
            : "Mara Santos",
      note: null,
    };
  });
}

function matchesDate(value: string, bound: string | null): boolean {
  return !bound || Date.parse(value) >= Date.parse(bound);
}

function createAuditRoute(logs: AuditLogFixture[]) {
  const requests: URL[] = [];
  const details: URL[] = [];
  const exports: URL[] = [];
  const exportBodies: string[] = [];
  let listDenied = false;
  let listUnavailable = false;
  let detailDenied = false;

  return {
    requests,
    details,
    exports,
    exportBodies,
    denyList() {
      listDenied = true;
    },
    allowList() {
      listDenied = false;
      listUnavailable = false;
    },
    failList() {
      listUnavailable = true;
    },
    denyDetails() {
      detailDenied = true;
    },
    allowDetails() {
      detailDenied = false;
    },
    async handle(route: Route) {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/audit-logs/options") {
        const latestEntityUse = new Map<string, string>();
        const latestActorUse = new Map<string, AuditLogFixture>();
        for (const log of logs) {
          const latestEntityDate = latestEntityUse.get(log.entity_type);
          if (!latestEntityDate || log.created_at > latestEntityDate)
            latestEntityUse.set(log.entity_type, log.created_at);
          if (!log.performed_by) continue;
          const latestActor = latestActorUse.get(log.performed_by);
          if (
            !latestActor ||
            log.created_at > latestActor.created_at ||
            (log.created_at === latestActor.created_at &&
              log.id > latestActor.id)
          )
            latestActorUse.set(log.performed_by, log);
        }
        const needle = (url.searchParams.get("search") ?? "").toLowerCase();
        const entityTypes = [...latestEntityUse.entries()]
          .filter(([type]) => !needle || type.toLowerCase().includes(needle))
          .sort(
            ([leftType, leftDate], [rightType, rightDate]) =>
              rightDate.localeCompare(leftDate) ||
              leftType.localeCompare(rightType),
          )
          .slice(0, 200)
          .map(([entityType]) => entityType);
        const actors = [...latestActorUse.entries()]
          .filter(
            ([, log]) =>
              !needle ||
              [log.actor_name ?? "", log.actor_label ?? ""].some((label) =>
                label.toLowerCase().includes(needle),
              ),
          )
          .sort(
            ([leftId, leftLog], [rightId, rightLog]) =>
              rightLog.created_at.localeCompare(leftLog.created_at) ||
              leftId.localeCompare(rightId),
          )
          .slice(0, 200)
          .map(([performed_by, log]) => ({
            performed_by,
            actor_label: log.actor_label,
            actor_name: log.actor_name,
          }));
        await route.fulfill({
          json: { entity_types: entityTypes, actors },
        });
        return;
      }
      if (
        url.pathname !== "/api/audit-logs" &&
        url.pathname !== "/api/audit-logs/export"
      ) {
        details.push(url);
        if (detailDenied) {
          await route.fulfill({
            status: 403,
            json: { detail: "Forbidden" },
          });
          return;
        }
        const selected = logs.find(
          (log) => log.id === url.pathname.split("/").pop(),
        );
        await route.fulfill({
          status: selected ? 200 : 404,
          json: selected
            ? wireAuditLog(selected)
            : { detail: "Audit log not found" },
        });
        return;
      }

      const exporting = url.pathname === "/api/audit-logs/export";
      (exporting ? exports : requests).push(url);
      if (listDenied || listUnavailable) {
        await route.fulfill({
          status: listDenied ? 403 : 503,
          json: { detail: listDenied ? "Forbidden" : "Unavailable" },
        });
        return;
      }

      const params = url.searchParams;
      const search = (params.get("search") ?? "").trim().toLocaleLowerCase();
      const filtered = logs
        .filter(
          (log) =>
            !params.get("performed_by") ||
            log.performed_by === params.get("performed_by"),
        )
        .filter(
          (log) =>
            !params.get("entity_type") ||
            log.entity_type === params.get("entity_type"),
        )
        .filter(
          (log) =>
            !params.get("department_id") ||
            log.department_id === params.get("department_id"),
        )
        .filter(
          (log) => !params.get("action") || log.action === params.get("action"),
        )
        .filter((log) =>
          matchesDate(log.created_at, params.get("created_after")),
        )
        .filter(
          (log) =>
            !params.get("created_before") ||
            Date.parse(log.created_at) <=
              Date.parse(params.get("created_before")!),
        )
        .filter(
          (log) =>
            !search ||
            [
              log.action,
              log.actor_label,
              log.entity_type,
              log.entity_id,
              JSON.stringify(log.before),
              JSON.stringify(log.after),
            ].some((value) => value?.toLocaleLowerCase().includes(search)),
        );
      const sortOrder = params.get("sort_order") === "asc" ? 1 : -1;
      filtered.sort(
        (left, right) =>
          sortOrder * left.created_at.localeCompare(right.created_at),
      );

      if (exporting) {
        if (filtered.length > 10_000) {
          await route.fulfill({
            status: 409,
            json: {
              detail: {
                code: "audit_export_limit",
                message:
                  "Audit exports support up to 10,000 entries. Narrow your filters and try again.",
              },
            },
          });
          return;
        }
        const csv = fixtureCsv(filtered);
        exportBodies.push(csv);
        await route.fulfill({
          body: csv,
          headers: {
            "Content-Type": "text/csv;charset=utf-8",
            "Content-Disposition": 'attachment; filename="slateops-audit.csv"',
            "Cache-Control": "no-store",
            "X-Audit-Export-Count": String(filtered.length),
          },
        });
        return;
      }

      const limit = Number(params.get("limit") ?? 20);
      const { offset, cursorPage } = keysetStart(params);
      const items = filtered.slice(offset, offset + limit);
      // Like the server, the list counts at most 10,000 entries; above that
      // the total is 10,000 with the capped flag, and has_more stays exact.
      await route.fulfill({
        json: keysetPageOf(items.map(wireAuditLog), {
          limit,
          offset,
          total: Math.min(filtered.length, 10_000),
          hasMore: offset + items.length < filtered.length,
          totalIsCapped: filtered.length > 10_000,
          cursorPage,
        }),
      });
    },
  };
}

const SALES_ID = "00000000-0000-4000-8000-0000000003a1";
const SERVICE_ID = "00000000-0000-4000-8000-0000000003a2";

function department(id: string, name: string) {
  return {
    id,
    department_name: name,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    deleted_at: null,
    is_deleted: false,
    performed_by: null,
  };
}

test.beforeEach(async ({ page }) => {
  await page.route("**/api/departments?*", (route) =>
    route.fulfill({
      json: pageOf(
        [department(SALES_ID, "Sales"), department(SERVICE_ID, "Service")],
        { limit: 100, offset: 0, total: 2 },
      ),
    }),
  );
  await page.route("**/api/workspace", (route) =>
    route.fulfill({
      json: {
        id: fixtureId(77),
        display_name: "Harbor workspace",
        legal_name: null,
        description: null,
        contact_email: null,
        contact_phone: null,
        postal_address: null,
        locale: "fr-FR",
        timezone: "Asia/Manila",
        logo_file_id: null,
        mark: "RS",
        currency: "PHP",
        week_start: "monday",
        business_hours: "09:00–18:00",
        theme: "slate",
        department_setup_defaults: {
          groups: true,
          dashboard: true,
          category: true,
          channel: true,
        },
        revision: 4,
      },
    }),
  );
});

test("D7-C1: Audit finds an entry by the reference an error message shows", async ({
  page,
}) => {
  const api = createAuditRoute(makeAuditLogs());
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  await expect(
    page.getByRole("table", { name: "Activity history table", exact: true }),
  ).toBeVisible();
  const dialog = await openAuditChip(page, "Error code");
  const field = dialog.getByLabel("Error code", { exact: true });
  await expect(field).toHaveAttribute("placeholder", "4f9c2e1a");
  // D13 item 3: typing shows no error and changes nothing; Enter checks it.
  await field.fill("4F9C2E");
  await expect(field).not.toHaveAttribute("aria-invalid");
  await field.press("Enter");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(dialog).toContainText(
    "Enter the 8 characters of an error code, or its full ID.",
  );
  const before = api.requests.length;
  await field.fill("4F9C2E1A");
  // A valid value clears the error at once, but applies only when checked.
  await expect(field).not.toHaveAttribute("aria-invalid");
  expect(api.requests.length).toBe(before);
  await field.press("Enter");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("reference"))
    .toBe("4f9c2e1a");
  expect(
    api.requests.map((url) => url.searchParams.get("reference")),
  ).not.toContain("4f9c2e");
  await page.keyboard.press("Escape");
  const bar = auditControls(page);
  await expect(
    bar.getByRole("button", { name: "Error code: 4f9c2e1a", exact: true }),
  ).toBeVisible();
  await bar
    .getByRole("button", { name: "Remove filter: Error code", exact: true })
    .click();
  await expect(bar.getByRole("button", { name: /^Error code:/ })).toHaveCount(
    0,
  );
  await expect(
    (await openAuditChip(page, "Error code")).getByLabel("Error code", {
      exact: true,
    }),
  ).toHaveValue("");
});

test("Audit uses server filters, sort and page requests, with server-named actor options", async ({
  page,
}) => {
  const api = createAuditRoute(makeAuditLogs());
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");

  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  await expect(table).toBeVisible();
  await expect(table.locator("tbody tr")).toHaveCount(12);
  await expect(
    table.getByText("Mara Santos", { exact: true }).first(),
  ).toBeVisible();
  const maraRow = table.locator("tbody tr", { hasText: "Mara Santos" }).first();
  await expect(maraRow.locator('[data-slot="avatar"]')).toHaveAttribute(
    "data-person-color",
    String(personColorIndex(ACTOR_ID)),
  );
  await expect(maraRow.locator('[data-slot="avatar-fallback"]')).toHaveText(
    "MS",
  );
  const unknownRow = table
    .locator("tbody tr", { hasText: "Unknown person" })
    .first();
  await expect(unknownRow.locator('[data-slot="avatar"]')).toHaveAttribute(
    "data-person-color",
    "neutral",
  );
  await expect(unknownRow.locator('[data-slot="avatar-fallback"]')).toHaveText(
    "?",
  );
  const bar = auditControls(page);
  await expect(bar.locator('[data-slot="toggle-group"]')).toHaveCount(0);
  const personDialog = await openAuditChip(page, "Person");
  await expect(
    personDialog.getByRole("radio", { name: "Tara Reyes", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(personDialog).toBeHidden();
  await expect(
    table.getByText("Unknown person", { exact: true }).first(),
  ).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "Source" })).toHaveCount(
    0,
  );
  await expect(
    page.getByText("See who changed what, then inspect the details.", {
      exact: true,
    }),
  ).toBeVisible();

  expect(api.requests[0]?.searchParams.get("limit")).toBe("50");
  expect(api.requests[0]?.searchParams.get("offset")).toBe("0");
  expect(api.requests[0]?.searchParams.get("sort_by")).toBe("created_at");
  expect(api.requests[0]?.searchParams.get("sort_order")).toBe("desc");

  await page
    .getByRole("combobox", { name: "Sort activity" })
    .selectOption("oldest");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("sort_order"))
    .toBe("asc");

  // Event type is the action filter chip (N20); it shows no counts.
  const kindDialog = await openAuditChip(page, "Event type");
  await expect(kindDialog.getByRole("radio")).toHaveText([
    "All",
    "Changes",
    "Created",
    "Deleted",
  ]);
  await kindDialog.getByRole("radio", { name: "Deleted", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("action"))
    .toBe("delete");
  await expect(table.locator("tbody tr")).toHaveCount(4);

  await page
    .getByRole("searchbox", { name: "Search activity", exact: true })
    .fill("active");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("search"))
    .toBe("active");
  const nextKindDialog = await openAuditChip(page, "Event type");
  await nextKindDialog
    .getByRole("radio", { name: "Changes", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("action"))
    .toBe("update");

  await chooseAuditFilter(page, "Person", "Tara Reyes");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("performed_by"))
    .toBe(NULL_LABEL_ACTOR_ID);
  await chooseAuditFilter(page, "Area", "People · Access");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("entity_type"))
    .toBe("users");
  await enterAuditDay(page, "From", "2026-09-04");
  await enterAuditDay(page, "To", "2026-09-10");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("created_after"))
    .toBe("2026-09-03T16:00:00.000Z");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("created_before"))
    .toBe("2026-09-10T15:59:59.999Z");
  await page.keyboard.press("Escape");

  // Active filters show as blue removable chips in the shared FilterBar.
  await expect(
    bar.getByRole("button", { name: "Person: Tara Reyes", exact: true }),
  ).toHaveClass(/bg-action-tint/);
  await expect(
    bar.getByRole("button", { name: "Area: People · Access", exact: true }),
  ).toHaveClass(/bg-action-tint/);
  await expect(
    bar.getByRole("button", {
      name: "Date: 4 sept. 2026 – 10 sept. 2026",
      exact: true,
    }),
  ).toHaveClass(/bg-action-tint/);
  await bar
    .getByRole("button", { name: "Remove filter: Area", exact: true })
    .click();
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.has("entity_type"))
    .toBe(false);
  await expect(
    bar.getByRole("button", { name: "Area: any", exact: true }),
  ).toBeVisible();

  await bar.getByRole("button", { name: "Clear all", exact: true }).click();
  await expect(
    bar.getByRole("button", { name: "Clear all", exact: true }),
  ).toHaveCount(0);
  // Clear all clears search and every filter while keeping Sort.
  await expect(
    page.getByRole("searchbox", { name: "Search activity", exact: true }),
  ).toHaveValue("");
  await expect(
    bar.getByRole("button", { name: "Event type: all", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Sort activity" }),
  ).toHaveValue("oldest");
  const reopenedPerson = await openAuditChip(page, "Person");
  await expect(
    reopenedPerson.getByRole("radio", { name: "Anyone", exact: true }),
  ).toBeChecked();
  await page.keyboard.press("Escape");

  await page
    .getByRole("searchbox", { name: "Search activity", exact: true })
    .fill("no matching activity");
  await expect(
    page.getByText("No audit entries match these filters", { exact: true }),
  ).toBeVisible();
});

function virtualAuditLogs(count = 150) {
  const logs = makeAuditLogs(count);
  logs.forEach((log, index) => {
    log.created_at = new Date(
      Date.UTC(2026, 0, 1, 0, count - index),
    ).toISOString();
    log.target_label = `Audit row ${index + 1}`;
  });
  return logs;
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const) {
  test(`Audit virtualizes 150 rows at ${viewport.width}px across scrolling, opening and printing`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const logs = virtualAuditLogs(150);
    const api = createAuditRoute(logs);
    const holdPage3 = heldResponse();
    let holdOnce = true;
    await page.route("**/api/audit-logs**", async (route) => {
      const url = new URL(route.request().url());
      if (
        url.pathname === "/api/audit-logs" &&
        url.searchParams.get("cursor") === "after-100" &&
        holdOnce
      ) {
        holdOnce = false;
        holdPage3.enter();
        await holdPage3.released;
      }
      await api.handle(route);
    });
    await page.goto("/manage?view=audit");
    const desktop = viewport.width === 1440;
    const table = page.getByRole("table", {
      name: "Activity history table",
      exact: true,
    });
    const rows = desktop
      ? table.locator("tbody tr[data-audit-id]")
      : page
          .getByRole("list", { name: "Activity history", exact: true })
          .locator("li[data-audit-id]");
    const scroller = desktop
      ? page.locator(".manage-scroll").filter({ visible: true })
      : null;
    const scrollToEnd = async () => {
      if (scroller)
        await scroller.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
      else
        await page.evaluate(() =>
          window.scrollTo(0, document.documentElement.scrollHeight),
        );
    };
    const scrollTop = async () =>
      scroller
        ? scroller.evaluate((el) => el.scrollTop)
        : page.evaluate(() => window.scrollY);
    await expect(rows).toHaveCount(50);
    await expect(page.getByText("150 entries", { exact: true })).toBeVisible();

    // Page 2 reaches 100 rows: still plain DOM, so row 90 is attached.
    await scrollToEnd();
    await expect
      .poll(() => api.requests.at(-1)?.searchParams.get("cursor"))
      .toBe("after-50");
    await expect(rows).toHaveCount(100);
    const row90 = rows.filter({ hasText: "Audit row 90" });
    const row90Button = row90.getByRole("button");
    await row90Button.focus();
    await expect(row90Button).toBeFocused();
    if (scroller) {
      const box = (await scroller.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    } else {
      await page.mouse.move(viewport.width / 2, viewport.height / 2);
    }
    await page.mouse.wheel(0, 2400);
    await holdPage3.entered;
    const before = await scrollTop();
    expect(before).toBeGreaterThan(0);
    holdPage3.release();
    await expect
      .poll(() => api.requests.at(-1)?.searchParams.get("cursor"))
      .toBe("after-100");
    await expect.poll(() => rows.count()).toBeLessThan(60);
    expect(await scrollTop()).toBeGreaterThanOrEqual(before - 1);
    await expect(row90Button).toBeFocused();

    // Reach the end by wheel on a phone: the last row shows and the list
    // stays virtualized.
    if (!scroller) {
      // A middle row shows as the wheel scrolls further down the page.
      await expect
        .poll(
          async () => {
            await page.mouse.wheel(0, 300);
            return rows.filter({ hasText: "Audit row 120" }).isVisible();
          },
          { timeout: 8_000 },
        )
        .toBe(true);
    }

    await expect
      .poll(
        async () => {
          if (scroller) await scrollToEnd();
          else await page.mouse.wheel(0, 2400);
          return page.getByText("End of list", { exact: true }).isVisible();
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(await rows.count()).toBeLessThan(60);
    const last = rows.filter({ hasText: "Audit row 150" });
    await expect(last).toBeVisible();
    const lastButton = last.getByRole("button");
    await lastButton.click();
    const sheet = page.getByRole("dialog").filter({
      has: page.getByRole("button", {
        name: "Close event details",
        exact: true,
      }),
    });
    await expect(sheet).toBeVisible();
    await sheet
      .getByRole("button", { name: "Close event details", exact: true })
      .click();
    await expect(sheet).toBeHidden();
    await expect(lastButton).toBeFocused();
    if (!scroller) {
      await expect(
        page
          .getByRole("list", { name: "Activity history", exact: true })
          .locator('li[role="presentation"]'),
      ).toHaveCount(0);
    }

    await page.emulateMedia({ media: "print" });
    await expect(rows).toHaveCount(150);
  });
}

test("a new Audit row focused from Load more scrolls below the page header at 390px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const logs = virtualAuditLogs(150);
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const rows = page
    .getByRole("list", { name: "Activity history", exact: true })
    .locator("li[data-audit-id]");
  await expect(rows).toHaveCount(50);
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("cursor"))
    .toBe("after-50");
  await expect(rows).toHaveCount(100);
  const loadMore = page.getByRole("button", {
    name: "Load more",
    exact: true,
  });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("cursor"))
    .toBe("after-100");
  await expect.poll(() => rows.count()).toBeLessThan(60);
  const row101 = rows.filter({ hasText: "Audit row 101" });
  const row101Button = row101.getByRole("button");
  await expect(row101Button).toBeFocused();
  const box = (await row101Button.boundingBox())!;
  const headerBox = (await page
    .locator('header[data-skin="topbar"]')
    .boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
});

test("Audit stays mounted while scrolling 400 mixed-height rows across 8 pages at 390px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const logs = virtualAuditLogs(400);
  logs.forEach((log, index) => {
    log.target_label =
      index % 2 === 1
        ? `Audit row ${index + 1} with a long wrapped sentence that takes several lines on a narrow phone viewport so row heights vary sharply`
        : `Row ${index + 1}`;
  });
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const rows = page
    .getByRole("list", { name: "Activity history", exact: true })
    .locator("li[data-audit-id]");
  await expect(rows).toHaveCount(50);
  await page.mouse.move(195, 420);
  for (let pageNumber = 2; pageNumber <= 8; pageNumber++) {
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    await expect
      .poll(() => api.requests.length)
      .toBeGreaterThanOrEqual(pageNumber);
    await page.mouse.wheel(0, 240);
    await expect(
      page.getByText("Something went wrong.", { exact: true }),
    ).toHaveCount(0);
  }
  await expect.poll(() => rows.count()).toBeLessThan(80);
  for (const fraction of [0.15, 0.3, 0.45, 0.6, 0.75, 0.9]) {
    await page.evaluate((f) => {
      window.scrollTo(0, Math.round(document.documentElement.scrollHeight * f));
    }, fraction);
    await page.mouse.wheel(0, 120);
    await expect(
      page.getByText("Something went wrong.", { exact: true }),
    ).toHaveCount(0);
  }
  await expect(rows.first()).toBeVisible();
  expect(
    errors.filter((text) => /Maximum update depth|#185/.test(text)),
  ).toEqual([]);
});

test("Audit table keeps aria-rowindex within aria-rowcount when system rows are expanded", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const logs = virtualAuditLogs(150);
  for (let index = 0; index < 10; index++) {
    const log = logs[index]!;
    log.entity_type = "in_app_notifications";
    log.action = "update";
    log.target_label = `System event ${index + 1}`;
    log.before = { read_at: null };
    log.after = { read_at: "2026-09-12T12:30:00Z" };
  }
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  await expect(table.locator("tbody tr[data-audit-id]")).toHaveCount(40);
  await expect
    .poll(
      async () => {
        await scroller.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        return page.getByText("End of list", { exact: true }).isVisible();
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.getByRole("button", { name: "Show system events" }).click();
  await expect(
    page.getByRole("button", { name: "Hide system events" }),
  ).toBeVisible();
  await expect
    .poll(
      async () => {
        await scroller.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        return table
          .locator("tbody tr[data-audit-id]")
          .filter({ hasText: "Audit row 150" })
          .isVisible();
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  const { rowCount, maxRowIndex } = await table.evaluate((el) => {
    const count = Number(el.getAttribute("aria-rowcount"));
    const indices = [...el.querySelectorAll("tbody tr[aria-rowindex]")].map(
      (row) => Number(row.getAttribute("aria-rowindex")),
    );
    return { rowCount: count, maxRowIndex: Math.max(...indices) };
  });
  expect(maxRowIndex).toBeLessThanOrEqual(rowCount);
});

test("Audit Load more focuses the folded system row button when the first new row is a system event", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const logs = virtualAuditLogs(80);
  const systemLog = logs[50]!;
  systemLog.entity_type = "in_app_notifications";
  systemLog.action = "update";
  systemLog.target_label = "First new system event";
  systemLog.before = { read_at: null };
  systemLog.after = { read_at: "2026-09-12T12:30:00Z" };
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  await expect(table.locator("tbody tr[data-audit-id]")).toHaveCount(50);
  const loadMore = page.getByRole("button", { name: "Load more", exact: true });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("cursor"))
    .toBe("after-50");
  await expect(
    page.getByRole("button", { name: "Show system events" }),
  ).toBeFocused();
});

test("Closing an Audit sheet whose opener unmounted returns focus to that row, never the body", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const logs = virtualAuditLogs(150);
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  await expect(table.locator("tbody tr[data-audit-id]")).toHaveCount(50);
  const row1 = table
    .locator("tbody tr[data-audit-id]")
    .filter({ has: page.getByRole("button", { name: /Audit row 1,/ }) });
  await row1.getByRole("button").click();
  const sheet = page.getByRole("dialog").filter({
    has: page.getByRole("button", {
      name: "Close event details",
      exact: true,
    }),
  });
  await expect(sheet).toBeVisible();
  // Switching below 1280px unmounts the table opener and mounts the phone list.
  await page.setViewportSize({ width: 390, height: 844 });
  await sheet
    .getByRole("button", { name: "Close event details", exact: true })
    .click();
  await expect(sheet).toBeHidden();
  await expect(
    page
      .getByRole("list", { name: "Activity history", exact: true })
      .locator("li[data-audit-id]")
      .filter({ has: page.getByRole("button", { name: /Audit row 1,/ }) })
      .getByRole("button"),
  ).toBeFocused();
});

test("Audit renders the desktop table on first frame without flashing the phone list at 1440px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    const record = { sawPhoneList: false };
    (window as unknown as { __auditFlash?: typeof record }).__auditFlash =
      record;
    new MutationObserver(() => {
      if (document.querySelector('ul[aria-label="Activity history"]')) {
        record.sawPhoneList = true;
      }
    }).observe(document, { childList: true, subtree: true });
  });
  const api = createAuditRoute(virtualAuditLogs(20));
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  await expect(
    page.getByRole("table", { name: "Activity history table", exact: true }),
  ).toBeVisible();
  const sawPhoneList = await page.evaluate(
    () =>
      (window as unknown as { __auditFlash?: { sawPhoneList: boolean } })
        .__auditFlash?.sawPhoneList ?? false,
  );
  expect(sawPhoneList).toBe(false);
});

test("Audit's virtual list keeps the folded system row and expands it across 150 entries", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const logs = virtualAuditLogs(150);
  for (let index = 0; index < 10; index++) {
    const log = logs[index]!;
    log.entity_type = "in_app_notifications";
    log.action = "update";
    log.target_label = `System event ${index + 1}`;
    log.before = { read_at: null };
    log.after = { read_at: "2026-09-12T12:30:00Z" };
  }
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  const rows = table.locator("tbody tr[data-audit-id]");
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  const scrollToEnd = async () =>
    scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
  await expect(rows).toHaveCount(40);
  await expect
    .poll(
      async () => {
        await scrollToEnd();
        return page.getByText("End of list", { exact: true }).isVisible();
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  expect(await rows.count()).toBeLessThan(60);
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  const show = page.getByRole("button", { name: "Show system events" });
  await expect(show).toBeVisible();
  await show.click();
  await expect(
    page.getByRole("button", { name: "Hide system events" }),
  ).toBeVisible();
  await expect(
    rows.filter({ hasText: "System event 2" }).first(),
  ).toBeVisible();
  expect(await rows.count()).toBeLessThan(60);
  await expect
    .poll(
      async () => {
        await scrollToEnd();
        return rows.filter({ hasText: "Audit row 150" }).isVisible();
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  expect(await rows.count()).toBeLessThan(60);
  await page.emulateMedia({ media: "print" });
  await expect(rows).toHaveCount(150);
});

test("Audit rows are 40px sentences, each whole row opens its event, and the list reads 50 rows at a time", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const logs = makeAuditLogs();
  logs[0]!.before = { status: "assigned" };
  logs[0]!.after = { status: "in progress" };
  logs[5]!.after = { title: "Paged detail target", status: "in progress" };
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");

  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  const first = table.locator("tbody tr").first();
  await expect(first).toContainText("Changed Status · Record");
  expect((await first.boundingBox())?.height).toBe(40);
  // One open target per row, named by the sentence and made unique by the
  // person and time; no per-row "View details" button.
  await expect(table.getByRole("button", { name: "View details" })).toHaveCount(
    0,
  );
  const open = first.getByRole("button");
  await expect(open).toHaveCount(1);
  await expect(open).toHaveAccessibleName(
    // MD16: a period for the dot, and seconds keep names unique.
    /^Changed Status\. Record, Mara Santos, .+ \d{1,2}:\d{2}:\d{2}$/,
  );
  // The target covers the row: a click on the area cell opens the event.
  const area = first.getByRole("cell").last();
  const box = (await area.boundingBox())!;
  await page.mouse.click(box.x + 8, box.y + box.height / 2);
  const sheet = page.getByRole("dialog", {
    name: "Changed Record",
    exact: true,
  });
  await expect(sheet).toBeVisible();
  await sheet
    .getByRole("button", { name: "Close event details", exact: true })
    .click();
  await expect(sheet).toBeHidden();
  await expect(open).toBeFocused();

  await expect(page.getByText("12 entries", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Rows per page" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Activity pages" }),
  ).toHaveCount(0);
  expect(api.requests.at(-1)?.searchParams.get("limit")).toBe("50");

  // A row past the old row 10 opens its event.
  await table
    .getByRole("button", { name: /^Created\. Person Paged detail target, / })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Created Person Paged detail target" }),
  ).toBeVisible();
  // The sheet reads the list row; there is no detail request.
  expect(api.details).toHaveLength(0);
  await page.keyboard.press("Escape");
  await chooseAuditFilter(page, "Area", "Records · Sandbox");
  await expect
    .poll(() => ({
      entity: api.requests.at(-1)?.searchParams.get("entity_type"),
      offset: api.requests.at(-1)?.searchParams.get("offset"),
    }))
    .toEqual({ entity: "records", offset: "0" });
  await expect(page.getByText("6 entries", { exact: true })).toBeVisible();
});

test("Audit loads the next 50 rows by the server cursor and reaches the end of the list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = createAuditRoute(makeAuditLogs(80));
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await expect(page.getByText("80 entries", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Load more", exact: true }),
  ).toBeVisible();
  expect(api.requests[0]?.searchParams.get("limit")).toBe("50");
  expect(api.requests[0]?.searchParams.get("offset")).toBe("0");
  expect(api.requests[0]?.searchParams.has("cursor")).toBe(false);

  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("cursor"))
    .toBe("after-50");
  expect(api.requests.at(-1)?.searchParams.has("offset")).toBe(false);
  expect(api.requests.at(-1)?.searchParams.get("limit")).toBe("50");
  await expect(table.locator("tbody tr")).toHaveCount(80);
  await expect(page.getByText("80 entries", { exact: true })).toBeVisible();
  await expect(page.getByText("End of list", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Load more", exact: true }),
  ).toHaveCount(0);
  await expect(table.locator("tbody button[aria-label]")).toHaveCount(80);
  const footer = page.locator('[data-slot="infinite-list-footer"]');
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const backToTop = footer.getByRole("button", {
    name: "Back to top",
    exact: true,
  });
  await expect(backToTop).toBeVisible();
  await backToTop.click();
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(
    page.getByRole("searchbox", { name: "Search activity", exact: true }),
  ).toBeFocused();
});

test("Audit counts a capped list and loads its next cursor page without page buttons", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = createAuditRoute(makeAuditLogs(10_001));
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await expect(
    page.getByText("10,000+ entries", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Activity pages" }),
  ).toHaveCount(0);
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("cursor"))
    .toBe("after-50");
  expect(api.requests.at(-1)?.searchParams.has("offset")).toBe(false);
  await expect(table.locator("tbody tr")).toHaveCount(100);
  await expect(
    page.getByText("10,000+ entries", { exact: true }),
  ).toBeVisible();
});

test("a failed Audit continuation keeps the loaded rows and Try again appends the cursor page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = createAuditRoute(makeAuditLogs(80));
  let fail = true;
  await page.route("**/api/audit-logs**", async (route) => {
    const url = new URL(route.request().url());
    if (
      url.pathname === "/api/audit-logs" &&
      url.searchParams.get("cursor") === "after-50" &&
      fail
    ) {
      fail = false;
      await route.fulfill({
        status: 503,
        headers: answeredHeaders,
        json: { detail: "Unavailable" },
      });
      return;
    }
    await api.handle(route);
  });
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const alert = scroller.getByRole("alert").filter({
    hasText: "More audit entries could not be loaded.",
  });
  await expect(alert).toBeVisible();
  await expectAnsweredReference(alert);
  await expect(table.locator("tbody tr")).toHaveCount(50);

  // Auto-load pauses while the failed page waits for Try again.
  const readsBefore = api.requests.length;
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
  );
  expect(api.requests).toHaveLength(readsBefore);

  const retry = alert.getByRole("button", { name: "Try again", exact: true });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(alert).toHaveCount(0);
  await expect(table.locator("tbody tr")).toHaveCount(80);
  // Focus moves to the open control of the first new row.
  await expect(table.locator("tbody button:focus")).toHaveCount(1);
});

test("an Audit continuation with no new rows stops at New updates available and Refresh starts at the top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const logs = makeAuditLogs(80);
  const api = createAuditRoute(logs);
  let stalled = true;
  await page.route("**/api/audit-logs**", async (route) => {
    const url = new URL(route.request().url());
    if (
      url.pathname === "/api/audit-logs" &&
      url.searchParams.get("cursor") === "after-50" &&
      stalled
    ) {
      stalled = false;
      await route.fulfill({
        json: keysetPageOf([], {
          limit: 50,
          offset: 0,
          total: 80,
          hasMore: true,
          cursorPage: true,
        }),
      });
      return;
    }
    await api.handle(route);
  });
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const notice = scroller
    .getByRole("status")
    .filter({ hasText: "New updates available" });
  await expect(notice).toBeVisible();
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await notice.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(notice).toHaveCount(0);
  await expect(table.locator("tbody tr")).toHaveCount(50);
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(page.getByText("80 entries", { exact: true })).toBeVisible();
});

for (const status of [403, 404] as const)
  test(`Audit shows no rows or open sheet after a ${status} continuation refusal, including on a prior filter`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const logs = makeAuditLogs(80);
    logs[0]!.action = "create";
    const api = createAuditRoute(logs);
    let deny = false;
    const holdPage2 = heldResponse();
    let holdOnce = true;
    await page.route("**/api/audit-logs**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/audit-logs") {
        if (deny) {
          await route.fulfill({ status, json: { detail: "Access ended" } });
          return;
        }
        if (url.searchParams.get("cursor") === "after-50" && holdOnce) {
          holdOnce = false;
          holdPage2.enter();
          await holdPage2.released;
          await route.fulfill({ status, json: { detail: "Access ended" } });
          return;
        }
      }
      await api.handle(route);
    });
    await page.goto("/manage?view=audit");
    const table = page.getByRole("table", {
      name: "Activity history table",
      exact: true,
    });
    await expect(table.locator("tbody tr")).toHaveCount(50);
    // Load a second filter first so its page 1 is in cache.
    const kindDialog = await openAuditChip(page, "Event type");
    await kindDialog
      .getByRole("radio", { name: "Created", exact: true })
      .click();
    await page.keyboard.press("Escape");
    await expect(table.locator("tbody tr").first()).toBeVisible();
    const backDialog = await openAuditChip(page, "Event type");
    await backDialog.getByRole("radio", { name: "All", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(table.locator("tbody tr")).toHaveCount(50);

    // Start page 2, open an entry sheet while page 2 is held, then refuse page 2.
    const scroller = page.locator(".manage-scroll").filter({ visible: true });
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await holdPage2.entered;
    await table
      .locator("tbody tr[data-audit-id]")
      .first()
      .getByRole("button")
      .click();
    const sheet = page.getByRole("dialog").filter({
      has: page.getByRole("button", {
        name: "Close event details",
        exact: true,
      }),
    });
    await expect(sheet).toBeVisible();
    deny = true;
    holdPage2.release();

    await expect(sheet).toBeHidden();
    await expect(table).toHaveCount(0);
    const refusalText =
      status === 403
        ? "Only administrators can view audit history."
        : "Audit history could not be loaded. Try again.";
    const failure = page.getByRole("alert").filter({ hasText: refusalText });
    await expect(failure).toBeVisible();

    // Switching back to the previously loaded filter shows 0 rows and the refusal;
    // on 403 the filter chip itself stays disabled while access is refused.
    if (status === 404) {
      const reopenDialog = await openAuditChip(page, "Event type");
      await reopenDialog
        .getByRole("radio", { name: "Created", exact: true })
        .click();
      await page.keyboard.press("Escape");
      await expect(table).toHaveCount(0);
      await expect(failure).toBeVisible();
    } else {
      await expect(
        page
          .getByRole("region", {
            name: "Search activity controls",
            exact: true,
          })
          .getByRole("button", { name: /^Event type:/ })
          .first(),
      ).toBeDisabled();
      await expect(table).toHaveCount(0);
    }

    deny = false;
    await failure.getByRole("button", { name: "Try again" }).click();
    await expect(
      page.getByRole("table", { name: "Activity history table", exact: true }),
    ).toBeVisible();
  });

test("changing Audit sort clears loaded pages and scrolls to the top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = createAuditRoute(makeAuditLogs(80));
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const scroller = page.locator(".manage-scroll").filter({ visible: true });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(table.locator("tbody tr")).toHaveCount(80);
  await page
    .getByRole("combobox", { name: "Sort activity" })
    .selectOption("oldest");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("sort_order"))
    .toBe("asc");
  await expect(table.locator("tbody tr")).toHaveCount(50);
  expect(api.requests.at(-1)?.searchParams.has("cursor")).toBe(false);
  expect(api.requests.at(-1)?.searchParams.get("offset")).toBe("0");
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(page.getByText("80 entries", { exact: true })).toBeVisible();
});

test("the event sheet lists changed values only, as words, then the record and raw values", async ({
  page,
}) => {
  const logs = makeAuditLogs(1);
  logs[0]!.department_id = SALES_ID;
  logs[0]!.entity_type = "records";
  logs[0]!.target_label = "Q-1042";
  logs[0]!.before = {
    status: "draft",
    sent_at: null,
    is_pinned: false,
    owner: "[REDACTED]",
  };
  logs[0]!.after = {
    status: "sent",
    sent_at: "2026-09-12T12:30:00Z",
    is_pinned: true,
    owner: "[REDACTED]",
  };
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const row = page
    .getByRole("table", { name: "Activity history table", exact: true })
    .getByRole("row")
    .filter({ hasText: "Q-1042" });
  await expect(row).toContainText("Changed Status, Sent at +2 · Q-1042");
  await expect(row.getByRole("cell").last()).toHaveText("Sales");
  await row.getByRole("button").click();

  const sheet = page.getByRole("dialog", { name: "Changed Q-1042" });
  const changed = sheet.getByRole("region", { name: "What changed" });
  // Old → new for each changed value: null reads "Not set", booleans read
  // as words, times use the organization format, and a redacted value is
  // "Hidden" on both sides.
  await expect(changed.getByRole("listitem")).toHaveText([
    "Status draft to sent",
    "Sent at Not set to 12 sept. 2026, 20:30",
    "Pinned No to Yes",
    "Owner Hidden to Hidden",
  ]);
  await expect(changed).not.toContainText("null");
  await expect(changed).not.toContainText("REDACTED");
  const record = sheet.getByRole("region", { name: "Record" });
  await expect(record).toContainText("Q-1042");
  await expect(record).toContainText("Records · Sales");
  await expect(record).toContainText(logs[0]!.id);
  await expect(
    record.getByRole("link", { name: "Open Q-1042", exact: true }),
  ).toHaveAttribute("href", `/openview?record=${logs[0]!.entity_id}`);
  // Advanced holds the raw values, closed by default.
  await expect(sheet.getByText('"sent_at": null')).toBeHidden();
  await sheet.getByRole("button", { name: /^Advanced/ }).click();
  await expect(sheet.getByText(/"sent_at": null/)).toBeVisible();
  // The record id is in Advanced, never in the row or the title.
  await expect(
    sheet.getByText(logs[0]!.entity_id!, { exact: true }),
  ).toBeVisible();
});

test("bookkeeping values stay in Advanced, and the organization reads as its name", async ({
  page,
}) => {
  const logs = makeAuditLogs(1);
  logs[0]!.entity_type = "organizations";
  logs[0]!.entity_id = fixtureId(77);
  logs[0]!.target_label = "Organizations · name unavailable";
  logs[0]!.before = { revision: 8, updated_at: "2026-09-12T12:00:00Z" };
  logs[0]!.after = { revision: 9, updated_at: "2026-09-12T12:30:00Z" };
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const row = page
    .getByRole("table", { name: "Activity history table", exact: true })
    .getByRole("row")
    .filter({ hasText: "Organization" });
  await expect(row).toContainText(
    "Changed settings · Organization Harbor workspace",
  );
  await row.getByRole("button").click();
  const sheet = page.getByRole("dialog", {
    name: "Changed Organization Harbor workspace",
  });
  const changed = sheet.getByRole("region", { name: "What changed" });
  await expect(changed).toHaveText(
    "What changedOnly system values changed. Advanced shows them.",
  );
  await expect(changed).not.toContainText("Revision");
  await sheet.getByRole("button", { name: /^Advanced/ }).click();
  await expect(sheet.getByText(/"revision": 9/)).toBeVisible();
});

test("record values read by field name, a deleted field keeps its name, and an unreadable field keeps its short id", async ({
  page,
}) => {
  const quantity = "9e8d7c01-0000-4000-8000-000000000001";
  const oldNotes = "9e8d7c02-0000-4000-8000-000000000002";
  const hidden = "9e8d7c03-0000-4000-8000-000000000003";
  const logs = makeAuditLogs(2);
  for (const log of logs) {
    log.entity_type = "records";
    log.action = "update";
  }
  logs[0]!.target_label = "SC-118";
  logs[0]!.before = {
    data: { [quantity]: 40, [oldNotes]: "Count", [hidden]: 1 },
  };
  logs[0]!.after = { data: { [quantity]: 36, [oldNotes]: null, [hidden]: 2 } };
  logs[1]!.target_label = "SC-119";
  logs[1]!.before = { data: { [quantity]: 5 } };
  logs[1]!.after = { data: { [quantity]: 6 } };
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  const fieldReads: string[] = [];
  await page.route("**/api/fields/*", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop()!;
    fieldReads.push(id);
    if (id === hidden)
      return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
    const deleted = id === oldNotes;
    await route.fulfill({
      json: {
        id,
        module_id: "00000000-0000-4000-8000-000000000301",
        name: deleted ? "Old notes" : "Quantity",
        type: "text",
        required: false,
        position: 0,
        audit_redacted: false,
        config: {},
        relationship_target_module_id: null,
        relationship_multiple_targets: null,
        relationship_multiple_sources: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
        deleted_at: deleted ? "2026-10-01T00:00:00Z" : null,
        is_deleted: deleted,
        performed_by: null,
      },
    });
  });
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  await expect(
    table.getByRole("row").filter({ hasText: "SC-118" }),
  ).toContainText("Changed Quantity, Old notes +1 · SC-118");
  await expect(
    table.getByRole("row").filter({ hasText: "SC-119" }),
  ).toContainText("Changed Quantity · SC-119");
  // One read per distinct field on the page; the refusal touches nothing else.
  expect([...fieldReads].sort()).toEqual([quantity, oldNotes, hidden].sort());
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await table
    .getByRole("row")
    .filter({ hasText: "SC-118" })
    .getByRole("button")
    .click();
  const sheet = page.getByRole("dialog", { name: "Changed SC-118" });
  await expect(
    sheet.getByRole("region", { name: "What changed" }).getByRole("listitem"),
  ).toHaveText([
    "Quantity 40 to 36",
    "Old notes Count to Not set",
    "Field 9e8d7c03 1 to 2",
  ]);
});

test("a select value reads its option label, and a person without a loaded name reads Set, never an id", async ({
  page,
}) => {
  const status = "9e8d7c01-0000-4000-8000-00000000000a";
  const owner = "9e8d7c01-0000-4000-8000-00000000000b";
  const open = "0b0b0b0b-0000-4000-8000-000000000001";
  const logs = makeAuditLogs(1);
  logs[0]!.entity_type = "records";
  logs[0]!.action = "create";
  logs[0]!.target_label = "SC-120";
  logs[0]!.before = null;
  logs[0]!.after = {
    data: { [status]: open, [owner]: "01a15e0a-0444-7650-bab2-d6f9d32fa48a" },
  };
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.route("**/api/fields/*", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop()!;
    const select = id === status;
    await route.fulfill({
      json: {
        id,
        module_id: "00000000-0000-4000-8000-000000000301",
        name: select ? "Status" : "Assigned to",
        type: select ? "select" : "user",
        required: false,
        position: 0,
        audit_redacted: false,
        config: select ? { options: [{ id: open, label: "Open" }] } : {},
        relationship_target_module_id: null,
        relationship_multiple_targets: null,
        relationship_multiple_sources: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
        deleted_at: null,
        is_deleted: false,
        performed_by: null,
      },
    });
  });
  await page.goto("/manage?view=audit");
  await page
    .getByRole("table", { name: "Activity history table", exact: true })
    .getByRole("row")
    .filter({ hasText: "SC-120" })
    .getByRole("button")
    .click();
  const changed = page
    .getByRole("dialog", { name: "Created SC-120" })
    .getByRole("region", { name: "What changed" });
  await expect(changed.getByRole("listitem")).toHaveText([
    "Status Not set to Open",
    "Assigned to Set",
  ]);
  await expect(changed).not.toContainText("01a15e0a");
  await expect(changed).not.toContainText(open);
});

test("a system kind chosen as the Area lists its events instead of one fold row", async ({
  page,
}) => {
  const logs = makeAuditLogs(5);
  for (const log of logs.slice(0, 4)) {
    log.entity_type = "in_app_notifications";
    log.action = "update";
    log.before = { read_at: null };
    log.after = { read_at: "2026-09-12T12:30:00Z" };
    log.target_label = "In App Notifications · name unavailable";
  }
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  const fold = table.getByRole("row").filter({ hasText: "system events" });
  await expect(fold).toContainText("4 system events hidden on this page");
  await chooseAuditFilter(page, "Area", "Notifications");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("entity_type"))
    .toBe("in_app_notifications");
  await expect(fold).toHaveCount(0);
  await expect(
    table.getByRole("button", { name: /^Changed Read at\. Notification, / }),
  ).toHaveCount(4);
});

test("system events fold into one row with Show, the choice is remembered, and a search lists every match", async ({
  page,
}) => {
  const logs = makeAuditLogs(6);
  for (const index of [1, 2, 4]) {
    logs[index]!.entity_type = "in_app_notifications";
    logs[index]!.action = "update";
    logs[index]!.before = { read_at: null };
    logs[index]!.after = { read_at: "2026-09-12T12:30:00Z" };
    logs[index]!.target_label = "In App Notifications · name unavailable";
  }
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  const fold = table.getByRole("row").filter({ hasText: "system events" });
  await expect(fold).toHaveText(
    "3 system events hidden on this page, such as read receipts.Show system events",
  );
  await expect(table.locator("tbody tr")).toHaveCount(4);
  await expect(table).not.toContainText("Notification");

  await fold.getByRole("button", { name: "Show system events" }).click();
  await expect(table.locator("tbody tr")).toHaveCount(7);
  await expect(
    table.getByRole("button", { name: /^Changed Read at\. Notification, / }),
  ).toHaveCount(3);
  await expect(table).not.toContainText("name unavailable");

  // The viewer's choice survives a reload.
  await page.reload();
  await expect(table.locator("tbody tr")).toHaveCount(7);
  await fold.getByRole("button", { name: "Hide system events" }).click();
  await expect(table.locator("tbody tr")).toHaveCount(4);

  // A search always lists its matches, fold or not.
  await page
    .getByRole("searchbox", { name: "Search activity", exact: true })
    .fill("read_at");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("search"))
    .toBe("read_at");
  await expect(table.locator("tbody tr")).toHaveCount(3);
  await expect(fold).toHaveCount(0);
});

test("a department manager reads Audit for the departments they manage, with no Security events, no Export and no refused request", async ({
  page,
}) => {
  const managerId = "00000000-0000-4000-8000-000000000301";
  await signedInAs(page, {
    id: managerId,
    role: "member",
    // Service comes first here; the picker sorts by name (MD16).
    access: [
      { department_id: SERVICE_ID, module_id: null, level: "manage" },
      { department_id: SALES_ID, module_id: null, level: "manage" },
    ],
  });
  const logs = makeAuditLogs(6).map((log, index) => ({
    ...log,
    department_id: index < 4 ? SALES_ID : SERVICE_ID,
  }));
  const api = createAuditRoute(logs);
  const refused: string[] = [];
  let revoked = false;
  // The department names arrive late; the default waits for them.
  const names = heldResponse();
  await page.route("**/api/departments?*", async (route) => {
    names.enter();
    await names.released;
    await route.fallback();
  });
  // The server rule (audit/router.py): a member reads only with the
  // department_id of a department they manage; everything else is refused.
  await page.route("**/api/audit-logs**", async (route) => {
    const url = new URL(route.request().url());
    const scoped =
      !revoked &&
      (url.pathname === "/api/audit-logs" ||
        url.pathname === "/api/audit-logs/options") &&
      [SALES_ID, SERVICE_ID].includes(
        url.searchParams.get("department_id") ?? "",
      );
    if (!scoped) {
      refused.push(url.pathname + url.search);
      await route.fulfill({ status: 403, json: { detail: "Forbidden" } });
      return;
    }
    await api.handle(route);
  });
  await page.route("**/api/security-events**", async (route) => {
    refused.push(new URL(route.request().url()).pathname);
    await route.fulfill({ status: 403, json: { detail: "Forbidden" } });
  });
  await page.goto("/manage?view=organization");
  await page.getByRole("link", { name: "Audit", exact: true }).click();
  await expect(page).toHaveURL(/view=audit/);
  await names.entered;
  expect(api.requests).toEqual([]);
  names.release();

  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  await expect(table.locator("tbody tr")).toHaveCount(4);
  await expect(table.getByRole("cell", { name: "Sales" })).toHaveCount(4);
  expect(api.requests.at(-1)?.searchParams.get("department_id")).toBe(SALES_ID);
  await expect(page.getByRole("tab", { name: "Security events" })).toHaveCount(
    0,
  );
  await expect(page.locator('[data-slot="page-subpages"]')).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Export audit preview" }),
  ).toHaveCount(0);

  // Two managed departments: a Department picker sorted by name, the
  // first by name by default.
  const picker = page.getByRole("combobox", { name: "Department" });
  await expect(picker.locator("option")).toHaveText(["Sales", "Service"]);
  await expect(picker).toHaveValue(SALES_ID);
  await expect(
    auditControls(page).locator('[data-slot="toggle-group"]'),
  ).toHaveCount(0);
  await expect(
    auditControls(page).getByRole("button", {
      name: "Event type: all",
      exact: true,
    }),
  ).toBeVisible();
  expect(
    api.requests.every(
      (url) => url.searchParams.get("department_id") === SALES_ID,
    ),
  ).toBe(true);
  await picker.selectOption({ label: "Service" });
  await expect(table.locator("tbody tr")).toHaveCount(2);
  expect(api.requests.at(-1)?.searchParams.get("department_id")).toBe(
    SERVICE_ID,
  );
  // The sheet reads the row, since the single-event read is admin-only.
  await table.locator("tbody tr").first().getByRole("button").click();
  await expect(
    page.getByRole("dialog").getByRole("heading", { name: "What changed" }),
  ).toBeVisible();
  expect(api.details).toHaveLength(0);
  expect(refused).toEqual([]);

  // A manager who loses the department is told so, not "Only administrators".
  await page.keyboard.press("Escape");
  revoked = true;
  // A fresh sort is a new read, which the server now refuses.
  await page
    .getByRole("combobox", { name: "Sort activity" })
    .selectOption("oldest");
  await expect(
    page.getByRole("alert").filter({
      hasText: "You no longer have access to this audit history.",
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Only administrators can view audit history."),
  ).toHaveCount(0);
});

test("a manager of one department sees which department Audit reads", async ({
  page,
}) => {
  await signedInAs(page, {
    id: "00000000-0000-4000-8000-000000000301",
    role: "member",
    access: [{ department_id: SALES_ID, module_id: null, level: "manage" }],
  });
  const logs = makeAuditLogs(2).map((log) => ({
    ...log,
    department_id: SALES_ID,
  }));
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  await expect(
    page
      .getByRole("table", { name: "Activity history table", exact: true })
      .locator("tbody tr"),
  ).toHaveCount(2);
  await expect(
    page.getByRole("main").getByText("Department: Sales", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Department" })).toHaveCount(
    0,
  );
});

test("on a phone Activity is a list of two-line rows, and a row opens its event as a full sheet", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const logs = makeAuditLogs(3);
  logs[0]!.department_id = SALES_ID;
  logs[0]!.before = { status: "assigned" };
  logs[0]!.after = { status: "in progress" };
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const list = page.getByRole("list", { name: "Activity history" });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  const first = list.getByRole("listitem").first();
  await expect(first).toContainText("Changed Status · Record");
  await expect(first).toContainText("Mara Santos · Sales");
  expect((await first.boundingBox())!.height).toBeGreaterThanOrEqual(56);
  await first.getByRole("button").click();
  const sheet = page.getByRole("dialog", {
    name: "Changed Record",
    exact: true,
  });
  await expect(sheet).toBeVisible();
  expect((await sheet.boundingBox())!.width).toBeCloseTo(390, 0);
  await expect(sheet.getByRole("listitem")).toHaveText([
    "Status assigned to in progress",
  ]);
  await expectNoHorizontalScroll(page);
});

test("Audit export downloads server CSV beyond one page and blocks a failed stale preview until Retry succeeds", async ({
  page,
}, testInfo) => {
  await page.clock.install({ time: new Date("2026-10-01T09:00:00Z") });
  const logs = makeAuditLogs(123);
  logs[0]!.target_label = "  =SUM(1,2)";
  logs[0]!.actor_name = 'Export person, "quoted"';
  const api = createAuditRoute(logs);
  let retryResponseGate = Promise.resolve();
  await page.route("**/api/audit-logs**", async (route) => {
    const url = new URL(route.request().url());
    if (
      url.pathname === "/api/audit-logs" &&
      url.searchParams.has("created_before")
    )
      await retryResponseGate;
    await api.handle(route);
  });
  let downloads = 0;
  page.on("download", () => {
    downloads += 1;
  });
  await page.goto("/manage?view=audit");
  await expect(page.getByText("123 entries", { exact: true })).toBeVisible();

  await enterAuditDay(page, "From", "2026-09-01");
  await enterAuditDay(page, "To", "2026-09-12");
  await page.keyboard.press("Escape");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("created_after"))
    .toBe("2026-08-31T16:00:00.000Z");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("created_before"))
    .toBe("2026-09-12T15:59:59.999Z");

  await page.getByRole("button", { name: "Export audit preview" }).click();
  const preview = page.getByRole("dialog", {
    name: "Audit export preview",
    exact: true,
  });
  await expect(preview).toContainText("123 filtered entries");
  await expect(preview.getByLabel("CSV preview")).toContainText("Mara Santos");
  await expect(preview.getByLabel("CSV preview")).not.toContainText("Source");
  await expect(preview).toContainText("Showing the first 10 of 123 entries");
  // The description already says the download holds every entry.
  await expect(preview).not.toContainText("The CSV download includes");
  await expect(preview.getByLabel("CSV preview")).not.toContainText(
    logs[122]!.entity_id!,
  );
  expect(
    api.requests.every((url) => Number(url.searchParams.get("limit")) <= 50),
  ).toBe(true);
  expect(api.exports).toHaveLength(0);

  const downloadStarted = page.waitForEvent("download");
  await preview
    .getByRole("button", { name: "Download CSV", exact: true })
    .click();
  const download = await downloadStarted;
  expect(download.suggestedFilename()).toBe("slateops-audit.csv");
  const csvPath = testInfo.outputPath("audit-filtered.csv");
  await download.saveAs(csvPath);
  const csv = await readFile(csvPath, "utf8");
  expect(csv.trimEnd().split(/\r?\n/)).toHaveLength(124);
  expect(csv).toBe(api.exportBodies[0]);
  expect(csv).toContain('"Export person, ""quoted"""');
  expect(csv).toContain('"\'  =SUM(1,2)"');
  expect(api.exports).toHaveLength(1);
  const exported = api.exports[0]!.searchParams;
  expect(exported.get("created_after")).toBe("2026-08-31T16:00:00.000Z");
  expect(exported.get("created_before")).toBe("2026-09-12T15:59:59.999Z");
  expect(exported.get("sort_order")).toBe("desc");
  expect(exported.has("limit")).toBe(false);
  expect(exported.has("offset")).toBe(false);

  await expect(preview).toBeHidden();
  api.failList();
  // Reopening the same export after its cache goes stale refetches while
  // retaining the successful preparation; no query internals are injected.
  await page.clock.setSystemTime(new Date("2026-10-01T09:01:00Z"));
  await page.getByRole("button", { name: "Export audit preview" }).click();
  const preparationError = preview.getByRole("alert");
  await expect(preparationError).toContainText(
    "Audit export preview could not be loaded. Try again.",
  );
  const downloadCsv = preview.getByRole("button", {
    name: "Download CSV",
    exact: true,
  });
  await expect(downloadCsv).toBeDisabled();
  expect(downloads).toBe(1);

  api.allowList();
  logs[0]!.after = { status: "retry succeeded" };
  const retryHold = heldResponse();
  retryResponseGate = retryHold.released;
  try {
    const retryStarted = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/audit-logs" &&
        url.searchParams.get("limit") === "10" &&
        url.searchParams.get("offset") === "0"
      );
    });
    await preparationError.getByRole("button", { name: "Try again" }).click();
    await retryStarted;
    await expect(downloadCsv).toBeDisabled();
    expect(downloads).toBe(1);
    retryHold.release();
    await expect(preparationError).toBeHidden();
    await expect(preview.getByLabel("CSV preview")).toContainText(
      "retry succeeded",
    );
    await expect(downloadCsv).toBeEnabled();

    const recoveredDownloadStarted = page.waitForEvent("download");
    await downloadCsv.click();
    const recoveredDownload = await recoveredDownloadStarted;
    const recoveredCsvPath = testInfo.outputPath("audit-recovered.csv");
    await recoveredDownload.saveAs(recoveredCsvPath);
    const recoveredCsv = await readFile(recoveredCsvPath, "utf8");
    expect(recoveredCsv.trimEnd().split(/\r?\n/)).toHaveLength(124);
    expect(recoveredCsv).toContain("retry succeeded");
    expect(recoveredCsv).toBe(api.exportBodies[1]);
    expect(downloads).toBe(2);
  } finally {
    retryHold.release();
  }
});

test("Audit unscoped reads and export hide cached data on refusal until explicit fresh Retry", async ({
  page,
}) => {
  const logs = makeAuditLogs();
  const api = createAuditRoute(logs);
  api.denyList();
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");

  const listDenied = page.getByRole("alert").filter({
    hasText: "Only administrators can view audit history.",
  });
  await expect(listDenied).toBeVisible();
  api.allowList();
  await listDenied.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("table", { name: "Activity history table", exact: true }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Export audit preview" }).click();
  const preview = page.getByRole("dialog", {
    name: "Audit export preview",
    exact: true,
  });
  await expect(
    preview.getByRole("button", { name: "Download CSV", exact: true }),
  ).toBeEnabled();
  api.denyList();
  let downloads = 0;
  page.on("download", () => {
    downloads += 1;
  });
  await preview
    .getByRole("button", { name: "Download CSV", exact: true })
    .click();
  await expect(listDenied).toBeVisible();
  await expect(preview).toBeHidden();
  await expect(
    page.getByRole("table", { name: "Activity history table" }),
  ).toBeHidden();
  await page
    .getByRole("combobox", { name: "Sort activity" })
    .selectOption("oldest");
  await expect(listDenied).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Activity history table" }),
  ).toBeHidden();
  expect(downloads).toBe(0);
  api.allowList();
  await page.getByRole("link", { name: "Organization", exact: true }).click();
  await expect(page).toHaveURL(/view=organization/);
  await expect(
    page.getByRole("heading", { name: "Organization", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Audit", exact: true }).click();
  await expect(page).toHaveURL(/view=audit/);
  await expect(listDenied).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Activity history table" }),
  ).toBeHidden();
  await page
    .getByRole("combobox", { name: "Sort activity" })
    .selectOption("oldest");
  await listDenied.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("table", { name: "Activity history table" }),
  ).toBeVisible();
  expect(api.requests.at(-1)?.searchParams.get("sort_order")).toBe("asc");
});

for (const code of ["mfa_required", "ip_not_allowed"] as const) {
  test(`Audit coded export refusal ${code} delegates to the existing session gate and resumes without an admin latch`, async ({
    page,
  }) => {
    const state = await mockMfa(page, { verified: true, aal2: true });
    const api = createAuditRoute(makeAuditLogs());
    let blocked = true;
    await page.route("**/api/audit-logs**", async (route) => {
      if (
        new URL(route.request().url()).pathname === "/api/audit-logs/export" &&
        blocked
      ) {
        await route.fulfill({
          status: 403,
          json: {
            detail: {
              code,
              message:
                code === "mfa_required"
                  ? "Complete multi-factor authentication to continue"
                  : "Access from this address is not allowed",
            },
          },
        });
        return;
      }
      await api.handle(route);
    });
    await page.goto("/manage?view=audit");
    const table = page.getByRole("table", { name: "Activity history table" });
    await expect(table).toBeVisible();
    await page.getByRole("button", { name: "Export audit preview" }).click();
    const preview = page.getByRole("dialog", {
      name: "Audit export preview",
      exact: true,
    });
    await expect(
      preview.getByRole("button", { name: "Download CSV", exact: true }),
    ).toBeEnabled();
    if (code === "mfa_required")
      state.actors.get(state.userId)!.assurance = "aal1";
    else state.networkDenied = true;
    const sessionCheck = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/auth/session",
    );
    await preview
      .getByRole("button", { name: "Download CSV", exact: true })
      .click();
    const curtain = page.getByRole("dialog", {
      name: "Session verification",
      exact: true,
    });
    await expect(curtain).toBeVisible();
    if (code === "mfa_required")
      await expect(
        curtain.getByRole("heading", {
          name: "Complete two-step verification",
          exact: true,
        }),
      ).toBeVisible();
    else
      await expect(
        curtain
          .getByRole("alert")
          .filter({ hasText: "address is not allowed" }),
      ).toBeVisible();
    await expect(table).toBeHidden();
    await expect(preview).toBeHidden();
    await sessionCheck;
    blocked = false;
    state.actors.get(state.userId)!.assurance = "aal2";
    state.networkDenied = false;
    await curtain
      .getByRole("button", {
        name: code === "mfa_required" ? "Check again" : "Try again",
        exact: true,
      })
      .click();
    await expect(curtain).toBeHidden();
    await expect(table).toBeVisible();
    await expect(
      page.getByText("Only administrators can view audit history.", {
        exact: true,
      }),
    ).toBeHidden();
    expect(state.calls.filter((call) => call.method === "POST")).toHaveLength(
      0,
    );
    await page.getByRole("button", { name: "Export audit preview" }).click();
    await expect(
      preview.getByRole("button", { name: "Download CSV", exact: true }),
    ).toBeEnabled();
    const downloaded = page.waitForEvent("download");
    await preview
      .getByRole("button", { name: "Download CSV", exact: true })
      .click();
    expect((await downloaded).suggestedFilename()).toBe("slateops-audit.csv");
  });
}

test("Audit CSV failure retains its pinned preview and Retry refuses malformed or oversized responses", async ({
  page,
}, testInfo) => {
  await page.clock.install({ time: new Date("2026-10-01T09:00:00Z") });
  const api = createAuditRoute(makeAuditLogs(12));
  let failure: "unavailable" | "media" | "cap" | null = "unavailable";
  const downloads: string[] = [];
  const requests: URL[] = [];
  page.on("download", (download) =>
    downloads.push(download.suggestedFilename()),
  );
  await page.route("**/api/audit-logs**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/audit-logs/export") {
      requests.push(url);
      if (failure === "unavailable")
        return route.fulfill({
          status: 503,
          json: { detail: "Private upstream diagnostic" },
        });
      if (failure === "cap")
        return route.fulfill({
          status: 409,
          json: {
            detail: {
              code: "audit_export_limit",
              message:
                "Audit exports support up to 10,000 entries. Narrow your filters and try again.",
            },
          },
        });
      if (failure)
        return route.fulfill({
          body: CSV_HEADER,
          headers: {
            "Content-Type":
              failure === "media" ? "text/html" : "text/csv;charset=utf-8",
            "Content-Disposition": 'attachment; filename="slateops-audit.csv"',
            "Cache-Control": "no-store",
            "X-Audit-Export-Count": "10001",
          },
        });
    }
    await api.handle(route);
  });
  await page.goto("/manage?view=audit");
  await expect(
    page.getByRole("table", { name: "Activity history table" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Export audit preview" }).click();
  const preview = page.getByRole("dialog", {
    name: "Audit export preview",
    exact: true,
  });
  await expect(
    preview.getByRole("button", { name: "Download CSV", exact: true }),
  ).toBeEnabled();
  await preview
    .getByRole("button", { name: "Download CSV", exact: true })
    .click();
  const alert = preview.getByRole("alert");
  await expect(alert).toContainText(
    "Audit CSV could not be downloaded. Try again.",
  );
  await expect(preview.getByLabel("CSV preview")).toContainText("Mara Santos");
  await expect(preview).not.toContainText("Private upstream diagnostic");
  const cutoff = requests[0]!.searchParams.get("created_before");
  await page.clock.setSystemTime(new Date("2026-10-01T09:05:00Z"));
  for (const next of ["media", "cap"] as const) {
    failure = next;
    await alert.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(alert).toContainText(
      next === "cap"
        ? "Audit exports support up to 10,000 entries. Narrow your filters and try again."
        : "Audit CSV could not be downloaded. Try again.",
    );
    expect(downloads).toHaveLength(0);
  }
  failure = null;
  const downloaded = page.waitForEvent("download");
  await alert.getByRole("button", { name: "Try again", exact: true }).click();
  const download = await downloaded;
  const path = testInfo.outputPath("audit-retried.csv");
  await download.saveAs(path);
  expect(await readFile(path, "utf8")).toBe(api.exportBodies[0]);
  expect(downloads).toEqual(["slateops-audit.csv"]);
  expect(requests).toHaveLength(4);
  expect(
    requests.every((url) => url.searchParams.get("created_before") === cutoff),
  ).toBe(true);
  await expect(preview).toBeHidden();
});

test("Audit Close, Escape, route leave and another tab's sign-in suppress pending CSV downloads", async ({
  page,
  context,
}) => {
  const api = createAuditRoute(makeAuditLogs());
  // Another tab's sign-in reloads this tab into the next account (PD68).
  const otherTab = await context.newPage();
  await otherTab.goto("/openview-print.css");
  // `response` holds the export answer; `handled` is entered once it is sent.
  let hold: {
    response: ReturnType<typeof heldResponse>;
    handled: ReturnType<typeof heldResponse>;
  } | null = null;
  let started = 0;
  let downloads = 0;
  page.on("download", () => {
    downloads += 1;
  });
  await page.route("**/api/audit-logs**", async (route) => {
    if (
      new URL(route.request().url()).pathname === "/api/audit-logs/export" &&
      hold
    ) {
      const captured = hold;
      started += 1;
      captured.response.enter();
      await captured.response.released;
      try {
        await api.handle(route);
      } finally {
        captured.handled.enter();
      }
      return;
    }
    await api.handle(route);
  });
  for (const method of ["Close", "Escape", "leave", "reload"] as const) {
    await page.goto("/manage?view=organization");
    await expect(
      page.getByRole("heading", { name: "Organization", exact: true }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Audit", exact: true }).click();
    await expect(page).toHaveURL(/view=audit/);
    await expect(
      page.getByRole("table", { name: "Activity history table" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Export audit preview" }).click();
    const preview = page.getByRole("dialog", {
      name: "Audit export preview",
      exact: true,
    });
    await expect(
      preview.getByRole("button", { name: "Download CSV", exact: true }),
    ).toBeEnabled();
    hold = { response: heldResponse(), handled: heldResponse() };
    const barrier = hold;
    const before = started;
    try {
      await preview
        .getByRole("button", { name: "Download CSV", exact: true })
        .click();
      await barrier.response.entered;
      expect(started).toBe(before + 1);
      // TASK-0061 rule 4: the running download is busy under its own words.
      await expect(
        preview.getByRole("button", { name: "Downloading…", exact: true }),
      ).toBeDisabled();
      if (method === "Close")
        await preview
          .getByRole("button", { name: "Close export", exact: true })
          .click();
      if (method === "Escape") await page.keyboard.press("Escape");
      if (method === "reload") {
        const reloaded = page.waitForEvent("load");
        await otherTab.evaluate(() =>
          new BroadcastChannel("slateops-session").postMessage({
            tabId: "another-tab",
          }),
        );
        await reloaded;
      }
      if (method === "leave") {
        await page.goBack();
        await expect(page).toHaveURL(/view=organization/);
        await expect(
          page.getByRole("heading", { name: "Organization", exact: true }),
        ).toBeVisible();
      }
      await expect(preview).toBeHidden();
      barrier.response.release();
      await barrier.handled.entered;
      expect(downloads).toBe(0);
      await expect(
        page.getByText(/Downloaded \d+ filtered audit/),
      ).toBeHidden();
    } finally {
      barrier.response.release();
      hold = null;
    }
  }
  await page.getByRole("link", { name: "Audit", exact: true }).click();
  await expect(page).toHaveURL(/view=audit/);
  await page.getByRole("button", { name: "Export audit preview" }).click();
  const preview = page.getByRole("dialog", {
    name: "Audit export preview",
    exact: true,
  });
  await expect(
    preview.getByRole("button", { name: "Download CSV", exact: true }),
  ).toBeEnabled();
  const downloaded = page.waitForEvent("download");
  await preview
    .getByRole("button", { name: "Download CSV", exact: true })
    .click();
  await downloaded;
  await expect(preview).toBeHidden();
  expect(downloads).toBe(1);
});

test("Audit shows server actor names, meaningful targets and workspace-local date and time", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-09-12T14:00:00Z"));
  let allowDateSettings = false;
  await page.route("**/api/workspace", (route) =>
    allowDateSettings
      ? route.fulfill({
          json: {
            id: fixtureId(77),
            display_name: "Harbor workspace",
            legal_name: null,
            description: null,
            contact_email: null,
            contact_phone: null,
            postal_address: null,
            locale: "fr-FR",
            timezone: "Asia/Manila",
            logo_file_id: null,
            mark: "RS",
            currency: "PHP",
            week_start: "monday",
            business_hours: "09:00–18:00",
            theme: "slate",
            department_setup_defaults: {
              groups: true,
              dashboard: true,
              category: true,
              channel: true,
            },
            revision: 4,
          },
        })
      : route.fulfill({ status: 503, json: { detail: "Unavailable" } }),
  );
  const logs = makeAuditLogs(4);
  logs[1]!.actor_label = "Historical person label";
  logs[1]!.actor_name = null;
  logs[2]!.performed_by = UNKNOWN_ACTOR_ID;
  logs[2]!.actor_label = null;
  logs[2]!.actor_name = null;
  logs[0]!.actor_label = "historical import metadata";
  logs[0]!.actor_name = "Server display name";
  logs[0]!.before = { title: "Old record title" };
  logs[0]!.after = { title: "New record title" };
  logs[1]!.actor_label = "Historical person label";
  logs[1]!.before = { name: "Closed team" };
  logs[1]!.after = null;
  logs[1]!.entity_type = "groups";
  logs[2]!.after = { data: { title_field: "[REDACTED]" } };
  logs[2]!.target_label = "Records · name unavailable";
  logs[3]!.target_label = "Authorized current person";
  const api = createAuditRoute(logs);
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  const namedRow = table
    .getByRole("row")
    .filter({ hasText: "New record title" });
  await expect(namedRow).toContainText("Server display name");
  await expect(namedRow.getByRole("cell").first()).toHaveText(
    "Date format unavailable",
  );
  allowDateSettings = true;
  await page
    .getByRole("button", { name: "Try again: date settings", exact: true })
    .click();
  // 12:30 UTC is 20:30 in Manila: today, in the organization's zone.
  await expect(namedRow.getByRole("cell").first()).toHaveText("Today 20:30");
  await expect(
    table.getByText("Unknown person", { exact: true }).first(),
  ).toBeVisible();
  // MD13: a name reads with its kind; without one, the kind and short id.
  await expect(
    table.getByRole("button", { name: /^Deleted\. Group Closed team, / }),
  ).toBeVisible();
  await expect(
    table.getByRole("button", {
      name: /^Created\. Record, Unknown person, /,
    }),
  ).toBeVisible();
  await expect(
    table.getByRole("button", {
      name: /^Changed Status\. Person Authorized current person, /,
    }),
  ).toBeVisible();
  await expect(table).not.toContainText("name unavailable");
  await expect(table).not.toContainText(logs[2]!.entity_id!);
  const personDialog = await openAuditChip(page, "Person");
  for (const name of [
    "Server display name",
    "Historical person label",
    "Unknown person",
  ])
    await expect(
      personDialog.getByRole("radio", { name, exact: true }),
    ).toBeVisible();
  await page.keyboard.press("Escape");
  await namedRow.getByRole("button").click();
  const detail = page.getByRole("dialog", {
    name: "Changed New record title",
    exact: true,
  });
  await expect(detail).toContainText("Server display name");
  await expect(detail).toContainText("12 sept. 2026, 20:30");
  await expect(detail).not.toContainText("2026-09-12T12:30:00Z");
  await detail
    .getByRole("button", { name: "Close event details", exact: true })
    .click();
});

test("Audit search waits for typing to settle before sending its server query", async ({
  page,
}) => {
  const api = createAuditRoute(makeAuditLogs());
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  await expect(
    page.getByRole("table", { name: "Activity history table", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("searchbox", { name: "Search activity", exact: true })
    .pressSequentially("delete", { delay: 20 });
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("search"))
    .toBe("delete");
  expect(
    api.requests.map((url) => url.searchParams.get("search")).filter(Boolean),
  ).toEqual(["delete"]);
});

for (const [personal, title] of [
  [
    false,
    "Audit date filters use workspace-local day bounds across a daylight-saving change",
  ],
  [
    true,
    "Audit personal display preserves workspace DST day bounds and server CSV",
  ],
] as const) {
  test(title, async ({ page }, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-03-10T12:00:00Z"));
    if (personal) {
      const userId = "00000000-0000-4000-8000-000000000101";
      await signedInSession(page, userId);
      await page.route("**/api/auth/me", (route) =>
        route.fulfill({ json: profileSelf(userId, "admin") }),
      );
      await page.route(`**/api/users/${userId}/preferences`, (route) =>
        route.fulfill({
          json: profilePreferences(userId, {
            timezone: "America/Los_Angeles",
            date_format: "ymd",
            time_format: "24h",
          }),
        }),
      );
    }
    await page.route("**/api/workspace", (route) =>
      route.fulfill({
        json: {
          id: fixtureId(77),
          display_name: "Harbor workspace",
          legal_name: null,
          description: null,
          contact_email: null,
          contact_phone: null,
          postal_address: null,
          locale: "en-US",
          timezone: "America/New_York",
          logo_file_id: null,
          mark: "RS",
          currency: "PHP",
          week_start: "monday",
          business_hours: "09:00–18:00",
          theme: "slate",
          department_setup_defaults: {
            groups: true,
            dashboard: true,
            category: true,
            channel: true,
          },
          revision: 4,
        },
      }),
    );
    const logs = makeAuditLogs(5);
    const localDayRows = [
      ["2026-03-08T04:59:59.999Z", "Before local day"],
      ["2026-03-08T05:00:00.000Z", "At local day start"],
      ["2026-03-08T07:00:00.000Z", "After clock change"],
      ["2026-03-09T03:59:59.999Z", "At local day end"],
      ["2026-03-09T04:00:00.000Z", "After local day"],
    ] as const;
    logs.forEach((log, index) => {
      log.created_at = localDayRows[index]![0];
      log.after = { name: localDayRows[index]![1] };
    });
    const api = createAuditRoute(logs);
    await page.route("**/api/audit-logs**", (route) => api.handle(route));
    await page.goto("/manage?view=audit");
    const table = page.getByRole("table", {
      name: "Activity history table",
      exact: true,
    });
    await expect(table).toBeVisible();
    await enterAuditDay(page, "From", "2026-03-08");
    await enterAuditDay(page, "To", "2026-03-08");
    await page.keyboard.press("Escape");

    await expect
      .poll(() => api.requests.at(-1)?.searchParams.get("created_after"))
      .toBe("2026-03-08T05:00:00.000Z");
    await expect
      .poll(() => api.requests.at(-1)?.searchParams.get("created_before"))
      .toBe("2026-03-09T03:59:59.999Z");
    await expect(page.getByText("3 entries", { exact: true })).toBeVisible();
    await expect(table).toContainText("At local day start");
    await expect(table).toContainText("After clock change");
    await expect(table).toContainText("At local day end");
    await expect(table).not.toContainText("Before local day");
    await expect(table).not.toContainText("After local day");
    if (personal) {
      const row = table
        .getByRole("row")
        .filter({ hasText: "At local day start" });
      await expect(row).toContainText("2026-03-07");
      await expect(row).toContainText("21:00");
      await page
        .getByRole("button", { name: "Export audit preview", exact: true })
        .click();
      const preview = page.getByRole("dialog", {
        name: "Audit export preview",
        exact: true,
      });
      await expect(preview).toContainText("3 filtered entries");
      const downloaded = page.waitForEvent("download");
      await preview
        .getByRole("button", { name: "Download CSV", exact: true })
        .click();
      const download = await downloaded;
      const path = testInfo.outputPath("audit-workspace-day.csv");
      await download.saveAs(path);
      const csv = await readFile(path, "utf8");
      expect(csv).toContain('"2026-03-08T05:00:00.000Z"');
      expect(csv).toContain('"2026-03-09T03:59:59.999Z"');
      expect(csv).toBe(api.exportBodies[0]);
      expect(api.exports).toHaveLength(1);
      expect(api.exports[0]?.searchParams.get("created_after")).toBe(
        "2026-03-08T05:00:00.000Z",
      );
      expect(api.exports[0]?.searchParams.get("created_before")).toBe(
        "2026-03-09T03:59:59.999Z",
      );
    }
  });
}

test("Audit export uses the last settled search while a newer search is debouncing", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-10-01T09:00:00Z") });
  const api = createAuditRoute(makeAuditLogs());
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const table = page.getByRole("table", {
    name: "Activity history table",
    exact: true,
  });
  await expect(table).toBeVisible();
  const search = page.getByRole("searchbox", {
    name: "Search activity",
    exact: true,
  });
  await search.fill("delete");
  await page.clock.runFor(300);
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("search"))
    .toBe("delete");
  // Hold time still: the newer search must stay inside its 300 ms debounce
  // until the export opens, however slowly the browser runs.
  await page.clock.pauseAt(new Date("2026-10-01T09:01:00Z"));
  await search.fill("assigned");
  await page.getByRole("button", { name: "Export audit preview" }).click();
  const preview = page.getByRole("dialog", {
    name: "Audit export preview",
    exact: true,
  });
  await expect(preview).toBeVisible();
  await expect
    .poll(() =>
      api.requests
        .find((url) => url.searchParams.get("created_before"))
        ?.searchParams.get("search"),
    )
    .toBe("delete");
});

test("Audit export pins the opening horizon through preview retry and server CSV download", async ({
  page,
}, testInfo) => {
  await page.clock.install({ time: new Date("2026-10-01T09:00:00Z") });
  const logs = makeAuditLogs(102);
  logs[0]!.actor_label = "import metadata";
  logs[0]!.actor_name = "Export person";
  const api = createAuditRoute(logs);
  let failExport = true;
  let addedConcurrentEntry = false;
  const exportRequests: URL[] = [];
  await page.route("**/api/audit-logs**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("created_before") === "2026-10-01T09:00:00.000Z") {
      exportRequests.push(url);
      if (failExport) {
        await route.fulfill({ status: 503, json: { detail: "Unavailable" } });
        return;
      }
      if (url.pathname === "/api/audit-logs/export" && !addedConcurrentEntry) {
        addedConcurrentEntry = true;
        logs.push({
          ...logs[0]!,
          id: fixtureId(9999),
          created_at: "2026-10-01T09:00:01Z",
          after: { title: "Concurrent future entry" },
        });
      }
    }
    await api.handle(route);
  });
  await page.goto("/manage?view=audit");
  await expect(page.getByText("102 entries", { exact: true })).toBeVisible();
  await enterAuditDay(page, "To", "2026-10-02");
  await page.keyboard.press("Escape");
  await expect
    .poll(() => api.requests.at(-1)?.searchParams.get("created_before"))
    .toBe("2026-10-02T15:59:59.999Z");
  // Freeze the user's opening instant, independent of browser/test duration.
  await page.clock.setFixedTime(new Date("2026-10-01T09:00:00Z"));
  await page.getByRole("button", { name: "Export audit preview" }).click();
  const preview = page.getByRole("dialog", {
    name: "Audit export preview",
    exact: true,
  });
  await expect(preview.getByRole("alert")).toBeVisible();
  expect(exportRequests[0]?.searchParams.get("created_before")).toBe(
    "2026-10-01T09:00:00.000Z",
  );
  failExport = false;
  await page.clock.setFixedTime(new Date("2026-10-01T09:05:00Z"));
  await preview.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    preview.getByRole("button", { name: "Download CSV", exact: true }),
  ).toBeEnabled();
  await expect(preview).toContainText("102 filtered entries");
  const downloaded = page.waitForEvent("download");
  await preview
    .getByRole("button", { name: "Download CSV", exact: true })
    .click();
  const download = await downloaded;
  const csvPath = testInfo.outputPath("audit-pinned.csv");
  await download.saveAs(csvPath);
  const csv = await readFile(csvPath, "utf8");
  expect(csv.trimEnd().split(/\r?\n/)).toHaveLength(103);
  expect(csv).toContain("Export person");
  expect(csv).toBe(api.exportBodies[0]);
  expect(
    exportRequests.filter((url) => url.pathname === "/api/audit-logs/export"),
  ).toHaveLength(1);
  expect(
    exportRequests.every(
      (url) =>
        url.searchParams.get("created_before") === "2026-10-01T09:00:00.000Z",
    ),
  ).toBe(true);
  expect(
    api.requests.every((url) => Number(url.searchParams.get("limit")) <= 50),
  ).toBe(true);
});

test("Audit Export is disabled with its reason above 10,000 events and exports the header after filters narrow to zero", async ({
  page,
}, testInfo) => {
  const api = createAuditRoute(makeAuditLogs(10001));
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  await expect(
    page.getByText("10,000+ entries", { exact: true }),
  ).toBeVisible();
  // MD7: the list total says why before anything opens.
  const exportButton = page.getByRole("button", {
    name: "Export audit preview",
    exact: true,
  });
  await expect(exportButton).toHaveAttribute("aria-disabled", "true");
  await expect(exportButton).toHaveAccessibleDescription(
    "Narrow the filters to 10,000 events or fewer to export.",
  );
  await exportButton.focus();
  await page.keyboard.press("Enter");
  const preview = page.getByRole("dialog", {
    name: "Audit export preview",
    exact: true,
  });
  await expect(preview).toBeHidden();
  expect(
    api.requests.every((url) => Number(url.searchParams.get("limit")) <= 50),
  ).toBe(true);
  expect(api.exports).toHaveLength(0);
  await page
    .getByRole("searchbox", { name: "Search activity", exact: true })
    .fill("no matching activity");
  await expect(
    page.getByText("No audit entries match these filters", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Export audit preview" }).click();
  await expect(preview).toContainText("0 filtered entries");
  await expect(
    preview.getByRole("button", { name: "Download CSV", exact: true }),
  ).toBeEnabled();
  const downloaded = page.waitForEvent("download", { timeout: 5000 });
  await preview
    .getByRole("button", { name: "Download CSV", exact: true })
    .click();
  const download = await downloaded;
  const path = testInfo.outputPath("audit-empty.csv");
  await download.saveAs(path);
  expect(await readFile(path, "utf8")).toBe(
    '"Date","User","Entity","Action","Target","Before","After"',
  );
  expect(api.exports).toHaveLength(1);
  expect(api.exports[0]!.searchParams.get("search")).toBe(
    "no matching activity",
  );
  await expect(preview).toBeHidden();
  await expect(
    page.getByText("Downloaded 0 filtered audit entries.", { exact: true }),
  ).toBeVisible();
});

test("Audit option search finds actors outside the capped first result and preserves selection", async ({
  page,
}) => {
  const api = createAuditRoute(makeAuditLogs());
  const reads: URL[] = [];
  await page.route("**/api/audit-logs**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== "/api/audit-logs/options") return api.handle(route);
    reads.push(url);
    await route.fulfill({
      json:
        url.searchParams.get("search") === "Remote actor"
          ? {
              actors: [
                {
                  performed_by: ACTOR_ID,
                  actor_name: "Remote actor",
                  actor_label: null,
                },
              ],
              entity_types: [],
            }
          : {
              actors: [
                {
                  performed_by: NULL_LABEL_ACTOR_ID,
                  actor_name: "Tara Reyes",
                  actor_label: null,
                },
              ],
              entity_types: ["record"],
            },
    });
  });
  await page.goto("/manage?view=audit");
  await expect(
    page.getByRole("table", { name: "Activity history table", exact: true }),
  ).toBeVisible();
  let personDialog = await openAuditChip(page, "Person");
  await personDialog
    .getByRole("searchbox", { name: "Search person", exact: true })
    .fill("Remote actor");
  await personDialog
    .getByRole("radio", { name: "Remote actor", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    auditControls(page).getByRole("button", {
      name: "Person: Remote actor",
      exact: true,
    }),
  ).toBeVisible();
  personDialog = await openAuditChip(page, "Person");
  await personDialog
    .getByRole("searchbox", { name: "Search person", exact: true })
    .fill("Tara");
  await expect(
    personDialog.getByRole("radio", { name: "Tara Reyes", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    auditControls(page).getByRole("button", {
      name: "Person: Remote actor",
      exact: true,
    }),
  ).toBeVisible();
  expect(
    reads.some((url) => url.searchParams.get("search") === "Remote actor"),
  ).toBe(true);
  expect(api.requests.at(-1)?.searchParams.get("performed_by")).toBe(ACTOR_ID);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const) {
  test(`Audit subpage pills sit under the header at the left with Export placed cleanly and stay still at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const api = createAuditRoute(makeAuditLogs(3));
    await page.route("**/api/audit-logs**", (route) => api.handle(route));
    await page.route("**/api/security-events**", (route) =>
      route.fulfill({
        json: keysetPageOf([], { limit: 25, total: 0 }),
      }),
    );
    await page.goto("/manage?view=audit");
    const subpages = page.locator('[data-slot="page-subpages"]');
    const tabs = subpages.getByRole("tablist", { name: "Audit view" });
    await expect(tabs.getByRole("tab")).toHaveText([
      "Activity",
      "Security events",
    ]);
    const title = page.getByRole("heading", {
      level: 1,
      name: "Audit",
      exact: true,
    });
    const description = page
      .locator('header:has([data-slot="page-title"]) p')
      .first();
    const exportButton = page
      .locator('[data-slot="page-actions"]')
      .getByRole("button", { name: "Export audit preview", exact: true });
    await expect(exportButton).toBeVisible();
    const [titleBox, descBox, tabsBox, exportBox] = await Promise.all([
      title.boundingBox(),
      description.boundingBox(),
      tabs.boundingBox(),
      exportButton.boundingBox(),
    ]);
    expect(tabsBox!.y).toBeGreaterThanOrEqual(descBox!.y + descBox!.height);
    expect(Math.abs(tabsBox!.x - titleBox!.x)).toBeLessThanOrEqual(0.5);
    if (viewport.width >= 640) {
      expect(exportBox!.x).toBeGreaterThan(titleBox!.x);
      expect(exportBox!.y).toBeLessThan(tabsBox!.y);
    } else {
      // On phones the pills sit before Export, so hiding Export moves them 0px.
      expect(exportBox!.y).toBeGreaterThanOrEqual(tabsBox!.y + tabsBox!.height);
    }

    // Switching to Security events hides Export; the pills stay put.
    await tabs
      .getByRole("tab", { name: "Security events", exact: true })
      .click();
    await expect(exportButton).toHaveCount(0);
    const securityTabsBox = await tabs.boundingBox();
    expect(Math.abs(securityTabsBox!.x - tabsBox!.x)).toBe(0);
    expect(Math.abs(securityTabsBox!.y - tabsBox!.y)).toBe(0);

    // Switching back to Activity restores Export; the pills stay put.
    await tabs.getByRole("tab", { name: "Activity", exact: true }).click();
    await expect(exportButton).toBeVisible();
    const activityAgainBox = await tabs.boundingBox();
    expect(Math.abs(activityAgainBox!.x - tabsBox!.x)).toBe(0);
    expect(Math.abs(activityAgainBox!.y - tabsBox!.y)).toBe(0);
  });
}

function auditControls(page: Page) {
  return page.getByRole("region", {
    name: "Search activity controls",
    exact: true,
  });
}

async function openAuditChip(page: Page, label: string) {
  const bar = auditControls(page);
  await expect(bar).toBeVisible();
  const dialog = page.getByRole("dialog", {
    name: `${label} filter`,
    exact: true,
  });
  if (!(await dialog.isVisible())) {
    const chip = bar.getByRole("button", { name: new RegExp(`^${label}:`) });
    if ((await chip.count()) > 0 && (await chip.first().isVisible()))
      await chip.first().click();
    else {
      await bar.getByRole("button", { name: "Filter", exact: true }).click();
      await page.getByRole("menuitem", { name: label, exact: true }).click();
    }
  }
  await expect(dialog).toBeVisible();
  return dialog;
}

async function enterAuditDay(page: Page, label: string, day: string) {
  const dialog = await openAuditChip(page, "Date");
  await dialog.getByLabel(label, { exact: true }).fill(day);
}

async function chooseAuditFilter(page: Page, label: string, option: string) {
  const dialog = await openAuditChip(page, label);
  await dialog.getByRole("radio", { name: option, exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

test("Audit shows Event type, Person and Area chips with + Filter overflow, no ToggleGroup, and fits desktop and phone in light and dark", async ({
  page,
}) => {
  const api = createAuditRoute(makeAuditLogs());
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.route("**/api/users/*/preferences", (route) =>
      route.fulfill({
        json: {
          user_id: new URL(route.request().url()).pathname.split("/")[3],
          theme,
          appearance: { motion: "reduce", keyboard_shortcuts: true },
        },
      }),
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/manage?view=audit");
    const bar = auditControls(page);
    await expect(bar).toBeVisible();
    await expect(bar.locator('[data-slot="toggle-group"]')).toHaveCount(0);
    await expect(
      bar.getByRole("button", { name: "Event type: all", exact: true }),
    ).toBeVisible();
    await expect(
      bar.getByRole("button", { name: "Person: any", exact: true }),
    ).toBeVisible();
    await expect(
      bar.getByRole("button", { name: "Area: any", exact: true }),
    ).toBeVisible();
    await expect(
      bar.getByRole("button", { name: "Clear all", exact: true }),
    ).toHaveCount(0);
    await bar.getByRole("button", { name: "Filter", exact: true }).click();
    const menu = page.getByRole("menu", { name: "Add filter", exact: true });
    await expect(menu.getByRole("menuitem")).toHaveText(["Date", "Error code"]);
    await expect(menu.getByText("Condition", { exact: true })).toHaveCount(0);
    await expect(menu.getByText("More options", { exact: true })).toHaveCount(
      0,
    );
    await page.keyboard.press("Escape");
    await expectNoHorizontalScroll(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      bar.getByRole("button", { name: "Event type: all", exact: true }),
    ).toBeVisible();
    await expect(
      bar.getByRole("button", { name: "Person: any", exact: true }),
    ).toHaveCount(0);
    await expect(
      bar.getByRole("button", { name: "Area: any", exact: true }),
    ).toHaveCount(0);
    const kindDialog = await openAuditChip(page, "Event type");
    for (const label of ["All", "Changes", "Created", "Deleted"]) {
      await expect(
        kindDialog.getByRole("radio", { name: label, exact: true }),
      ).toBeInViewport();
    }
    await page.keyboard.press("Escape");
    await expect(
      bar.getByRole("button", { name: "Event type: all", exact: true }),
    ).toBeFocused();
    await bar.getByRole("button", { name: "Filter", exact: true }).click();
    await expect(page.getByRole("menuitem")).toHaveText([
      "Person",
      "Area",
      "Date",
      "Error code",
    ]);
    await page.keyboard.press("Escape");
    await expectNoHorizontalScroll(page);
  }
});

test("Audit failed options list shows the error, reference and Retry instead of empty matches", async ({
  page,
}) => {
  const api = createAuditRoute(makeAuditLogs());
  let failOptions = true;
  await page.route("**/api/audit-logs**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/audit-logs/options" && failOptions) {
      await route.fulfill({
        status: 500,
        headers: { "X-Request-Id": "deadbeef-1111-4000-8000-000000000001" },
        json: { detail: "Unavailable" },
      });
      return;
    }
    await api.handle(route);
  });
  await page.goto("/manage?view=audit");
  const personDialog = await openAuditChip(page, "Person");
  await expect(personDialog.getByRole("alert")).toContainText(
    "People filters could not be loaded. Try again.",
  );
  await expect(personDialog.getByRole("alert")).toContainText("00000001");
  await expect(personDialog.getByText("No one matches.")).toHaveCount(0);
  await page.keyboard.press("Escape");

  const areaDialog = await openAuditChip(page, "Area");
  await expect(areaDialog.getByRole("alert")).toContainText(
    "Areas could not be loaded. Try again.",
  );
  await expect(areaDialog.getByRole("alert")).toContainText("00000001");
  await expect(areaDialog.getByText("No area matches.")).toHaveCount(0);

  failOptions = false;
  await areaDialog.getByRole("button", { name: "Try again" }).click();
  await expect(areaDialog.getByRole("alert")).toHaveCount(0);
  await expect(
    areaDialog.getByRole("radio", { name: "People · Access", exact: true }),
  ).toBeVisible();
});

test("Audit Person and Area search text resets on close, X, and Clear all", async ({
  page,
}) => {
  const api = createAuditRoute(makeAuditLogs());
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const bar = auditControls(page);

  let areaDialog = await openAuditChip(page, "Area");
  await areaDialog
    .getByRole("searchbox", { name: "Search area", exact: true })
    .fill("People");
  await page.keyboard.press("Escape");
  areaDialog = await openAuditChip(page, "Area");
  await expect(
    areaDialog.getByRole("searchbox", { name: "Search area", exact: true }),
  ).toHaveValue("");
  await areaDialog
    .getByRole("searchbox", { name: "Search area", exact: true })
    .fill("People");
  await areaDialog
    .getByRole("radio", { name: "People · Access", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await bar
    .getByRole("button", { name: "Remove filter: Area", exact: true })
    .click();
  areaDialog = await openAuditChip(page, "Area");
  await expect(
    areaDialog.getByRole("searchbox", { name: "Search area", exact: true }),
  ).toHaveValue("");
  await page.keyboard.press("Escape");

  let personDialog = await openAuditChip(page, "Person");
  await personDialog
    .getByRole("searchbox", { name: "Search person", exact: true })
    .fill("Tara");
  await page.keyboard.press("Escape");
  personDialog = await openAuditChip(page, "Person");
  await expect(
    personDialog.getByRole("searchbox", { name: "Search person", exact: true }),
  ).toHaveValue("");
  await personDialog
    .getByRole("searchbox", { name: "Search person", exact: true })
    .fill("Tara");
  await personDialog
    .getByRole("radio", { name: "Tara Reyes", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await page
    .getByRole("searchbox", { name: "Search activity", exact: true })
    .fill("active");
  await bar.getByRole("button", { name: "Clear all", exact: true }).click();
  personDialog = await openAuditChip(page, "Person");
  await expect(
    personDialog.getByRole("searchbox", { name: "Search person", exact: true }),
  ).toHaveValue("");
});

test("Audit Error code and Date error states, Escape, click another chip, and Clear all keep focus and drafts clean", async ({
  page,
}) => {
  const api = createAuditRoute(makeAuditLogs());
  await page.route("**/api/audit-logs**", (route) => api.handle(route));
  await page.goto("/manage?view=audit");
  const bar = auditControls(page);
  const addFilter = bar.getByRole("button", { name: "Filter", exact: true });

  // Escape on wrong Error code drops the draft and returns focus to + Filter.
  let dialog = await openAuditChip(page, "Error code");
  await dialog.getByLabel("Error code", { exact: true }).fill("not-a-ref");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(bar.getByRole("button", { name: /^Error code:/ })).toHaveCount(
    0,
  );
  await expect(addFilter).toBeFocused();
  dialog = await openAuditChip(page, "Error code");
  await expect(dialog.getByLabel("Error code", { exact: true })).toHaveValue(
    "",
  );

  // Clicking another chip applies a valid Error code draft and opens that chip.
  const fullId = "019A4C2E-7B1D-7C3E-9F00-4F9C2E1A0B2C";
  await dialog.getByLabel("Error code", { exact: true }).fill(fullId);
  await bar
    .getByRole("button", { name: "Event type: all", exact: true })
    .click();
  await expect(
    bar.getByRole("button", {
      name: `Error code: ${fullId.toLowerCase()}`,
      exact: true,
    }),
  ).toHaveClass(/bg-action-tint/);
  await page.keyboard.press("Escape");

  // Date chip shows error state when From is after To.
  await enterAuditDay(page, "From", "2026-09-12");
  await enterAuditDay(page, "To", "2026-09-04");
  await page.keyboard.press("Escape");
  await expect(
    bar.getByRole("button", {
      name: "Date: 12 sept. 2026 – 4 sept. 2026",
      exact: true,
    }),
  ).toHaveClass(/border-destructive/);

  // Real mouse press on Clear all clears everything while a valid code is typed and keeps Sort.
  await page
    .getByRole("combobox", { name: "Sort activity" })
    .selectOption("oldest");
  await page
    .getByRole("searchbox", { name: "Search activity", exact: true })
    .fill("active");
  dialog = await openAuditChip(page, "Error code");
  await dialog.getByLabel("Error code", { exact: true }).fill("4f9c2e1a");
  const clearAll = bar.getByRole("button", { name: "Clear all", exact: true });
  const box = await clearAll.boundingBox();
  if (!box) throw new Error("Clear all has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await expect(
    page.getByRole("searchbox", { name: "Search activity", exact: true }),
  ).toHaveValue("");
  await expect(bar.getByRole("button", { name: /^Error code:/ })).toHaveCount(
    0,
  );
  await expect(bar.getByRole("button", { name: /^Date:/ })).toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: "Sort activity" }),
  ).toHaveValue("oldest");
  await expect(addFilter).toBeFocused();
});

test.describe("Audit Error code on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("tapping outside keeps a wrong Error code open with its message and applies a valid one", async ({
    page,
  }) => {
    const api = createAuditRoute(makeAuditLogs());
    await page.route("**/api/audit-logs**", (route) => api.handle(route));
    await page.goto("/manage?view=audit");
    await expect(auditControls(page)).toBeVisible();
    const heading = page.getByRole("heading", { name: "Audit", exact: true });
    await heading.scrollIntoViewIfNeeded();
    const box = await heading.boundingBox();
    if (!box) throw new Error("The Audit heading has no box");
    const tapOutside = () =>
      page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    const dialog = await openAuditChip(page, "Error code");
    const field = dialog.getByLabel("Error code", { exact: true });
    await field.fill("not-a-ref");
    await tapOutside();
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText(
        "Enter the 8 characters of an error code, or its full ID.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      auditControls(page).getByRole("button", {
        name: "Error code: not-a-ref",
        exact: true,
      }),
    ).toHaveClass(/border-destructive/);
    await field.fill("4f9c2e1a");
    await tapOutside();
    await expect(dialog).toBeHidden();
    await expect(
      auditControls(page).getByRole("button", {
        name: "Error code: 4f9c2e1a",
        exact: true,
      }),
    ).toHaveClass(/bg-action-tint/);
  });
});
