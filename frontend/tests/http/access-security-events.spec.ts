import {
  authMeBody,
  expect,
  expectNoHorizontalScroll,
  expectNoPageScroll,
  test,
  type Locator,
  type Page,
} from "./helpers/test";
import { person } from "./helpers/access-api";
import { profilePreferences } from "./helpers/profile-api";
import { cutTexts, smallTargets } from "./helpers/layout";
import { eventLabels } from "../../src/components/systems/access/helpers/security-event-sentences";
import { deferredMfaResponse, mfaUserA, mfaUserB } from "./helpers/mfa";
import {
  eventOperationId,
  historicalPersonId,
  matchingPageEvents,
  mockSecurityEvents as mockAccessSecurityEvents,
  securityEvent,
  unsafeEventCanary,
} from "./helpers/security-events";
import { openedPanel } from "./helpers/settled";

test.use({ trace: "off", screenshot: "off", video: "off" });

function feed(page: Page) {
  return page.getByRole("region", { name: "Security events", exact: true });
}
function eventRows(page: Page) {
  return feed(page).getByRole("list", { name: "Security events", exact: true });
}
async function openFeed(page: Page) {
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  await expect(eventRows(page).getByText(/sign-in was accepted/)).toBeVisible();
}
function controls(page: Page) {
  return feed(page).getByRole("region", {
    name: "Search security events controls",
    exact: true,
  });
}
async function openEventChip(page: Page, label: string) {
  const bar = controls(page);
  await expect(bar).toBeVisible();
  const dialog = page.getByRole("dialog", {
    name: `${label} filter`,
    exact: true,
  });
  if (!(await dialog.isVisible())) {
    const chip = bar.getByRole("button", {
      name: new RegExp(`^${label}:`),
    });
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
/** Chooses an event type in the searchable Event type list (MD6). */
async function chooseEventType(page: Page, type: string, keepOpen = false) {
  const dialog = await openEventChip(page, "Event type");
  await dialog
    .getByRole("radio", {
      name: type === "other" ? "Other event type" : eventLabels[type],
      exact: true,
    })
    .click();
  if (!keepOpen) {
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
  return dialog;
}
async function chooseOutcome(page: Page, outcome: string) {
  const dialog = await openEventChip(page, "Outcome");
  await dialog.getByRole("radio", { name: outcome, exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}
async function enterDay(
  dialog: Locator,
  label: string,
  day: string,
): Promise<void> {
  await dialog.getByLabel(label, { exact: true }).fill(day);
}
async function details(page: Page, event: string) {
  await feed(page)
    .getByRole("button", { name: new RegExp(`^Details for ${event}`) })
    .first()
    .click();
  return page.getByRole("dialog", {
    name: "Security event details",
    exact: true,
  });
}

test("Events person picker uses server search and keeps its selected label outside results", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  const remoteId = "00000000-0000-4000-8000-000000000998";
  state.directory.push(
    person({
      id: remoteId,
      email: "lookup-target@example.invalid",
      username: "lookup-target",
      display_name: "Server-selected person",
    }),
  );
  await openFeed(page);
  const personDialog = await openEventChip(page, "Person");
  // One click opens the chip with the search box and people list directly.
  const search = personDialog.getByRole("searchbox", {
    name: "Search person",
    exact: true,
  });
  await expect(search).toBeVisible();
  await expect(
    personDialog.getByRole("radio", { name: "Mara", exact: true }),
  ).toBeVisible();
  await search.fill("lookup-target");
  await expect
    .poll(() => state.userQueries.at(-1)?.get("search"))
    .toBe("lookup-target");
  await personDialog
    .getByRole("radio", { name: "Server-selected person", exact: true })
    .click();
  await expect(
    controls(page).getByRole("button", {
      name: "Person: Server-selected person",
      exact: true,
    }),
  ).toBeVisible();
  await search.fill("mara");
  await expect(
    personDialog.getByRole("radio", { name: "Mara", exact: true }),
  ).toBeVisible();
  await expect(
    personDialog.getByRole("radio", {
      name: "Server-selected person",
      exact: true,
    }),
  ).toBeVisible();
  // One Escape closes the person filter.
  await page.keyboard.press("Escape");
  await expect(personDialog).toBeHidden();
  expect(state.commands).toEqual([]);
  expect(
    state.userQueries.some((query) => Number(query.get("offset") ?? 0) > 0),
  ).toBe(false);
});

test("Events mixed nullable feed and details explain representative and partial outcomes without raw metadata", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  await openFeed(page);
  // Times are workspace-local (Asia/Manila); UTC stays out of visible text.
  await expect(feed(page)).not.toContainText("UTC");
  await expect(feed(page)).toContainText(
    "Failed sign-in attempts were recorded",
  );
  await expect(feed(page)).toContainText("unknown address");
  await expect(feed(page)).toContainText("Other security event");
  await expect(feed(page)).not.toContainText("internal.controlled_check");
  await expect(feed(page)).not.toContainText(unsafeEventCanary);
  await expect(feed(page)).not.toContainText("unshown-person@example.invalid");
  let dialog = await details(page, "Sign-in failure");
  await expect(dialog).toContainText(
    "Sign-in failures from this address during this hour",
  );
  await expect(dialog).toContainText("198.51.100.42");
  await expect(dialog).toContainText(/7:00\sPM/);
  await expect(dialog).toContainText(/8:00\sPM/);
  await expect(dialog).toContainText(
    "Repeated attempts are grouped. The time shows the first one.",
  );
  await expect(dialog.locator('dt:text-is("Done by") + dd')).toHaveText("—");
  await expect(dialog).not.toContainText(unsafeEventCanary);
  await expect(dialog).not.toContainText(/last seen|attempt count/i);
  await page.keyboard.press("Escape");
  dialog = await details(page, "Password change");
  await expect(dialog).toContainText("Partial");
  await expect(dialog).toContainText("This change may be only partly saved");
  await expect(dialog).toContainText(eventOperationId);
  await expect(dialog).not.toContainText(/producer|revision/i);
  await expect(dialog).not.toContainText(unsafeEventCanary);
  expect(state.commands).toEqual([]);
  expect(state.security.writes).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test("D7-C1: Events find an entry by the reference an error message shows", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await openFeed(page);
  const referenceDialog = await openEventChip(page, "Error code");
  const field = referenceDialog.getByLabel("Error code", { exact: true });
  await expect(field).toHaveAttribute("placeholder", "4f9c2e1a");
  // D13 item 3: typing shows no error and keeps the list; blur checks it,
  // and an invalid value is left out of the request (no 422).
  const reads = state.reads.length;
  await field.fill("not-a-ref");
  await expect(field).not.toHaveAttribute("aria-invalid");
  await field.blur();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(referenceDialog).toContainText(
    "Enter the 8 characters of an error code, or its full ID.",
  );
  await expect(eventRows(page).getByText(/sign-in was accepted/)).toBeVisible();
  const fullId = "019A4C2E-7B1D-7C3E-9F00-4F9C2E1A0B2C";
  await field.fill(fullId);
  await field.press("Enter");
  await expect
    .poll(() => Object.fromEntries(state.reads.at(-1) ?? []))
    .toMatchObject({ reference: fullId.toLowerCase(), offset: "0" });
  expect(
    state.reads.slice(reads).map((query) => query.get("reference")),
  ).not.toContain("not-a-ref");
  await page.keyboard.press("Escape");
  await expect(referenceDialog).toBeHidden();
  await expect(
    controls(page).getByRole("button", {
      name: `Error code: ${fullId.toLowerCase()}`,
      exact: true,
    }),
  ).toHaveClass(/bg-action-tint/);
});

test("a wrong Error code stays open with its message and a valid one applies on clicking outside", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  const dialog = await openEventChip(page, "Error code");
  const field = dialog.getByLabel("Error code", { exact: true });
  await field.fill("not-a-ref");
  await page.getByRole("heading", { name: "Audit", exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText(
      "Enter the 8 characters of an error code, or its full ID.",
      { exact: true },
    ),
  ).toBeVisible();
  const invalidChip = controls(page).getByRole("button", {
    name: "Error code: not-a-ref",
    exact: true,
  });
  await expect(invalidChip).toHaveClass(/border-destructive/);
  expect(
    state.reads.some((query) => query.get("reference") === "not-a-ref"),
  ).toBe(false);
  const fullId = "019A4C2E-7B1D-7C3E-9F00-4F9C2E1A0B2C";
  await field.fill(fullId);
  await page.getByRole("heading", { name: "Audit", exact: true }).click();
  await expect(dialog).toBeHidden();
  const chip = controls(page).getByRole("button", {
    name: `Error code: ${fullId.toLowerCase()}`,
    exact: true,
  });
  await expect(chip).toHaveClass(/bg-action-tint/);
  await expect
    .poll(() => state.reads.at(-1)?.get("reference"))
    .toBe(fullId.toLowerCase());
});

test("Event type shows its error state for Other event type with an empty exact type", async ({
  page,
}) => {
  await mockSecurityEvents(page);
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  const dialog = await openEventChip(page, "Event type");
  await dialog
    .getByRole("radio", { name: "Other event type", exact: true })
    .click();
  await expect(
    dialog.getByText("Enter an exact event type.", { exact: true }),
  ).toBeVisible();
  const chip = controls(page).getByRole("button", {
    name: "Event type: Other event type",
    exact: true,
  });
  await expect(chip).toHaveClass(/border-destructive/);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(chip).toHaveClass(/border-destructive/);
  await chip.click();
  const reopened = page.getByRole("dialog", {
    name: "Event type filter",
    exact: true,
  });
  await reopened
    .getByLabel("Exact event type", { exact: true })
    .fill("internal.controlled_check");
  await expect(
    controls(page).getByRole("button", {
      name: "Event type: internal.controlled_check",
      exact: true,
    }),
  ).not.toHaveClass(/border-destructive/);
});

test("security event personal display preserves UTC diagnostics and workspace filter bounds", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  state.events = [securityEvent(0, { occurred_at: "2026-10-01T00:30:00Z" })];
  await page.route(`**/api/users/${mfaUserA}/preferences`, (route) =>
    route.fulfill({
      json: profilePreferences(mfaUserA, {
        timezone: "America/Los_Angeles",
        date_format: "ymd",
        time_format: "24h",
      }),
    }),
  );
  await openFeed(page);
  await expect(eventRows(page)).toContainText("2026-09-30");
  await expect(eventRows(page)).toContainText("17:30");
  const machineTime = eventRows(page).locator(
    'time[datetime="2026-10-01T00:30:00Z"]',
  );
  await expect(machineTime).toHaveAttribute("title", /12:30.*UTC$/);
  const dialog = await details(page, "Sign-in accepted");
  await expect(dialog).toContainText("2026-09-30");
  await expect(dialog).toContainText("17:30");
  await page.keyboard.press("Escape");
  const dateDialog = await openEventChip(page, "Date");
  await expect(dateDialog).toBeVisible();
  await enterDay(dateDialog, "From", "2026-10-01");
  await enterDay(dateDialog, "Through", "2026-10-01");
  await expect
    .poll(() => Object.fromEntries(state.reads.at(-1) ?? []))
    .toMatchObject({
      occurred_after: "2026-09-30T16:00:00Z",
      occurred_before: "2026-10-01T16:00:00Z",
      offset: "0",
    });
  await expect(eventRows(page)).toContainText("sign-in was accepted");
  await expect(machineTime).toHaveAttribute("datetime", "2026-10-01T00:30:00Z");
  expect(state.commands).toEqual([]);
  expect(state.security.writes).toEqual([]);
});

test("Events filters serialize workspace-local day bounds and person values before server paging and reset offset", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  state.events = matchingPageEvents();
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(eventRows(page)).toBeVisible();
  // Event type is a searchable list (MD6), not a 37-option native select.
  const eventTypeDialog = await openEventChip(page, "Event type");
  await eventTypeDialog
    .getByRole("searchbox", { name: "Search event type", exact: true })
    .fill("sign");
  await expect(
    eventTypeDialog.getByRole("radio", {
      name: "Sign-in failure",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    eventTypeDialog.getByRole("radio", { name: "Invitation", exact: true }),
  ).toHaveCount(0);
  await eventTypeDialog
    .getByRole("radio", { name: "Sign-in", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(eventTypeDialog).toBeHidden();
  const personDialog = await openEventChip(page, "Person");
  await personDialog.getByRole("radio", { name: "Mara", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(personDialog).toBeHidden();
  const dateDialog = await openEventChip(page, "Date");
  await enterDay(dateDialog, "From", "2026-10-06");
  await enterDay(dateDialog, "Through", "2026-10-06");
  await page.keyboard.press("Escape");
  await expect(dateDialog).toBeHidden();
  await chooseOutcome(page, "Success");
  await expect
    .poll(() => Object.fromEntries(state.reads.at(-1) ?? []))
    .toMatchObject({
      event_type: "identity.sign_in",
      outcome: "success",
      person_id: mfaUserA,
      // One Asia/Manila (UTC+8) calendar day.
      occurred_after: "2026-10-05T16:00:00Z",
      occurred_before: "2026-10-06T16:00:00Z",
      offset: "0",
    });
  await expect(feed(page)).toContainText("25 events");
  await expect(
    feed(page).getByLabel("Rows per page", { exact: true }),
  ).toHaveCount(0);
  expect(state.reads.at(-1)?.get("limit")).toBe("50");
  await feed(page)
    .getByLabel("Sort security events", { exact: true })
    .selectOption("oldest");
  await expect
    .poll(() => Object.fromEntries(state.reads.at(-1) ?? []))
    .toMatchObject({ offset: "0", sort_by: "occurred_at", sort_order: "asc" });
  await feed(page)
    .getByRole("searchbox", { name: "Search security events", exact: true })
    .fill("identity");
  await expect.poll(() => state.reads.at(-1)?.get("search")).toBe("identity");
  // Clear all clears the search and every chip filter; Sort stays.
  await controls(page)
    .getByRole("button", { name: "Clear all", exact: true })
    .click();
  await expect(
    feed(page).getByRole("searchbox", {
      name: "Search security events",
      exact: true,
    }),
  ).toHaveValue("");
  await expect(
    controls(page).getByRole("button", {
      name: "Outcome: all",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    controls(page).getByRole("button", { name: /^Remove filter:/ }),
  ).toHaveCount(0);
  await feed(page)
    .getByRole("button", { name: "Refresh security events", exact: true })
    .click();
  await expect
    .poll(() => Object.fromEntries(state.reads.at(-1) ?? []))
    .toMatchObject({ search: "", offset: "0" });
  for (const key of [
    "event_type",
    "outcome",
    "person_id",
    "occurred_after",
    "occurred_before",
  ])
    expect(state.reads.at(-1)?.has(key)).toBe(false);
  expect(state.commands).toEqual([]);
});

test("Events unknown exact type and historical person UUID work independently of directory availability", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  state.usersStatus = 503;
  await openFeed(page);
  const personDialog = await openEventChip(page, "Person");
  const personSearch = personDialog.getByRole("searchbox", {
    name: "Search person",
    exact: true,
  });
  await personSearch.click();
  const directoryError = personDialog
    .getByRole("alert")
    .filter({ hasText: "People could not be loaded" });
  await expect(directoryError).toBeVisible();
  await expect(
    personDialog.getByRole("button", { name: "Try again", exact: true }),
  ).toBeVisible();
  await expect(eventRows(page).getByText(/sign-in was accepted/)).toBeVisible();
  // The failed list leaves the chip open with its error.
  await expect(personDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(personDialog).toBeHidden();
  const eventTypeDialog = await chooseEventType(page, "other", true);
  await eventTypeDialog
    .getByLabel("Exact event type", { exact: true })
    .fill("internal.controlled_check");
  // Person is the searchable directory picker only; there is no ID field.
  // A person outside the directory is filtered from an event's details.
  await expect(
    page.getByRole("button", { name: "Enter a person ID", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Person ID", { exact: true })).toHaveCount(0);
  await expect
    .poll(() => Object.fromEntries(state.reads.at(-1) ?? []))
    .toMatchObject({ event_type: "internal.controlled_check" });
  await page.keyboard.press("Escape");
  await expect(eventTypeDialog).toBeHidden();
  await expect(feed(page)).toContainText("Other security event");
  const dialog = await details(page, "Other security event");
  await expect(dialog).toContainText(historicalPersonId);
  await expect(dialog).toContainText("Unknown person");
  await expect(dialog).not.toContainText(
    /deleted person|unshown-person@example.invalid/i,
  );
});

test("Events prototype-like unknown strings remain plain facts and unknown metadata names are omitted", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource:")
    )
      consoleErrors.push(message.text());
  });
  const state = await mockSecurityEvents(page);
  state.events.push(
    securityEvent(6, {
      event_type: "__proto__",
      reason: "constructor",
      metadata: { ip_address: null, stage: "constructor" },
    }),
    securityEvent(7, {
      event_type: "workspace.security_policy_change",
      metadata: {
        changed_fields: [
          "constructor",
          "session_timeout_minutes",
          "session_retention_days",
          "security_event_retention_days",
          "login_window_minutes",
          "login_cooldown_minutes",
          "session_absolute_lifetime_minutes",
        ],
        revision: 2,
      },
    }),
  );
  await openFeed(page);
  await expect(
    eventRows(page).getByText("Other security event", { exact: true }),
  ).toHaveCount(2);
  await expect(eventRows(page)).not.toContainText("__proto__");
  // The oldest unknown row is the prototype-like event.
  await feed(page)
    .getByRole("button", { name: /^Details for Other security event/ })
    .last()
    .click();
  const unknown = page.getByRole("dialog", {
    name: "Security event details",
    exact: true,
  });
  await expect(
    unknown.getByText("Other security event", { exact: true }),
  ).toBeVisible();
  await expect(unknown).not.toContainText("__proto__");
  await expect(unknown.getByText("Stage", { exact: true })).toHaveCount(0);
  await expect(unknown.getByText("Reason", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const policy = await details(page, "Account policy change");
  await expect(
    policy.getByText("Session timeout", { exact: true }),
  ).toBeVisible();
  await expect(
    policy.getByText("Keep session history", { exact: true }),
  ).toBeVisible();
  await expect(
    policy.getByText("Keep security events", { exact: true }),
  ).toBeVisible();
  // MD11: the Access glossary words, never the old policy words.
  for (const word of ["Within", "Lock for", "Longest session"])
    await expect(policy.getByText(word, { exact: true })).toBeVisible();
  await expect(policy).not.toContainText(
    /Attempt window|Lockout duration|Session retention/,
  );
  await expect(policy.getByText("constructor", { exact: true })).toHaveCount(0);
  expect(consoleErrors).toEqual([]);
});

test("Events detail actor and subject filters use the recorded UUID and include actor-or-subject matches", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  state.events = [
    securityEvent(0, { actor_id: mfaUserA, subject_id: historicalPersonId }),
    securityEvent(1, {
      event_type: "internal.actor_only",
      actor_id: historicalPersonId,
      subject_id: null,
    }),
    securityEvent(2, {
      event_type: "internal.subject_only",
      actor_id: null,
      subject_id: historicalPersonId,
    }),
    securityEvent(3),
  ];
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toContainText("4 events");
  let dialog = await details(page, "Sign-in accepted");
  await expect(
    dialog.getByRole("button", { name: "Filter by who did it", exact: true }),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "Filter by who did it", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => state.reads.at(-1)?.get("person_id")).toBe(mfaUserA);
  await expect(feed(page)).toContainText("2 events");
  // Both matches are the actor's sign-ins; the historical-only rows are gone.
  await expect(eventRows(page)).not.toContainText("Other security event");
  await feed(page)
    .getByRole("button", { name: "Remove filter: Person", exact: true })
    .click();
  await expect(feed(page)).toContainText("4 events");
  dialog = await details(page, "Sign-in accepted");
  await dialog
    .getByRole("button", { name: "Filter by who it affects", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => state.reads.at(-1)?.get("person_id"))
    .toBe(historicalPersonId);
  // Someone outside the directory reads as a short id, not "Unknown person".
  await expect(
    controls(page).getByRole("button", {
      name: "Person: Person 00000000",
      exact: true,
    }),
  ).toBeVisible();
  await expect(feed(page)).toContainText("3 events");
  await expect(
    eventRows(page).getByText("Other security event", { exact: true }),
  ).toHaveCount(2);
  expect(state.commands).toEqual([]);
  expect(state.security.writes).toEqual([]);
});

for (const outcome of ["attempt", "partial"] as const) {
  test(`Events recovery completion ${outcome} never claims the operation completed`, async ({
    page,
  }) => {
    const state = await mockSecurityEvents(page);
    state.events = [
      securityEvent(0, {
        event_type: "identity.recovery_complete",
        outcome,
        metadata: { stage: "provider_update" },
      }),
    ];
    await page.goto("/manage?view=audit&audit=security-events");
    await expect(eventRows(page).getByText(/password recovery/i)).toBeVisible();
    await expect(eventRows(page)).not.toContainText(
      /completed password recovery/i,
    );
    const dialog = await details(page, "Recovery completion");
    await expect(dialog).toContainText(
      outcome === "attempt"
        ? "does not confirm completion"
        : "This change may be only partly saved",
    );
    expect(state.commands).toEqual([]);
  });
}

test("Events reversed day range remains local with a linked error and no wrong-filter request", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await openFeed(page);
  const dateDialog = await openEventChip(page, "Date");
  await enterDay(dateDialog, "From", "2026-10-07");
  await enterDay(dateDialog, "Through", "2026-10-06");
  await expect(dateDialog).toContainText("Through must be on or after From");
  await expect(
    controls(page).getByRole("button", { name: /^Date:/ }),
  ).toHaveClass(/border-destructive/);
  expect(
    state.reads.some(
      (query) =>
        query.get("occurred_after") === "2026-10-06T16:00:00Z" &&
        query.get("occurred_before") === "2026-10-06T16:00:00Z",
    ),
  ).toBe(false);
  expect(state.commands).toEqual([]);
});

test("Events same-key failed Refresh keeps rows and explicit Retry recovers without exposing backend text", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await openFeed(page);
  state.listStatus = 503;
  await feed(page)
    .getByRole("button", { name: "Refresh security events", exact: true })
    .click();
  await expect(feed(page).getByRole("alert")).toContainText(
    "could not be refreshed",
  );
  await expect(eventRows(page).getByText(/sign-in was accepted/)).toBeVisible();
  await expect(feed(page)).not.toContainText(unsafeEventCanary);
  state.listStatus = 200;
  await feed(page)
    .getByRole("button", {
      name: "Try again",
      description: /security events/i,
      exact: true,
    })
    .click();
  await expect(feed(page).getByRole("alert")).toHaveCount(0);
  await expect(eventRows(page).getByText(/sign-in was accepted/)).toBeVisible();
});

test("Events changed filter loads cold rather than showing old-key rows and distinguishes filtered and unfiltered empty", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await openFeed(page);
  const held = deferredMfaResponse();
  state.holdList = held;
  try {
    await feed(page)
      .getByRole("searchbox", { name: "Search security events", exact: true })
      .fill("no-controlled-matches");
    await held.begun;
    await expect(eventRows(page).getByText(/sign-in was accepted/)).toHaveCount(
      0,
    );
    await expect(
      feed(page).getByText("Loading security events…", { exact: true }),
    ).toBeVisible();
    held.release();
    await expect(feed(page)).toContainText(
      "No security events match these filters",
    );
    state.events = [];
    await feed(page)
      .getByRole("button", { name: "Clear event filters", exact: true })
      .click();
    await feed(page)
      .getByRole("button", { name: "Refresh security events", exact: true })
      .click();
    await expect(feed(page)).toContainText("No security events recorded");
  } finally {
    held.release();
  }
});

test("Events cold unavailable and detail failure offer explicit recovery with no invented facts", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  state.listStatus = 503;
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page).getByRole("alert")).toContainText(
    "could not be loaded",
  );
  await expect(eventRows(page).getByText(/sign-in was accepted/)).toHaveCount(
    0,
  );
  state.listStatus = 200;
  await feed(page)
    .getByRole("button", {
      name: "Try again",
      description: /security events/i,
      exact: true,
    })
    .click();
  await expect(eventRows(page).getByText(/sign-in was accepted/)).toBeVisible();
  state.detailStatus = 503;
  const dialog = await details(page, "Sign-in failure");
  await expect(dialog.getByRole("alert")).toContainText(
    "Details could not be loaded",
  );
  await expect(dialog).not.toContainText("198.51.100.42");
  await expect(dialog).not.toContainText(unsafeEventCanary);
  state.detailStatus = 200;
  await dialog
    .getByRole("button", {
      name: "Try again",
      description: /details could not/i,
      exact: true,
    })
    .click();
  await expect(dialog).toContainText("198.51.100.42");
});

// The other unsupported facts (naive times, non-UUID people, unknown fields)
// are isolated rows in isolated/access/security-events-api.spec.ts.
test("Events malformed invalid outcome response is unavailable rather than trusted", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  state.malformedList = {
    items: [{ ...securityEvent(0), outcome: "unknown" }],
    pagination: {
      limit: 50,
      offset: 0,
      count: 1,
      total: 1,
      has_more: false,
      total_is_capped: false,
    },
  };
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page).getByRole("alert")).toContainText(
    "could not be loaded",
  );
  await expect(eventRows(page).getByText(/sign-in was accepted/)).toHaveCount(
    0,
  );
  state.malformedList = null;
  await feed(page)
    .getByRole("button", {
      name: "Try again",
      description: /security events/i,
      exact: true,
    })
    .click();
  await expect(eventRows(page).getByText(/sign-in was accepted/)).toBeVisible();
});

test("Events detail identity mismatch cannot show another event's facts", async ({
  page,
}) => {
  await mockSecurityEvents(page);
  await openFeed(page);
  let malformedDetail = true;
  await page.route(`**/api/security-events/${securityEvent(1).id}`, (route) =>
    malformedDetail
      ? route.fulfill({
          headers: { "Cache-Control": "no-store" },
          json: securityEvent(2),
        })
      : route.fallback(),
  );
  const dialog = await details(page, "Sign-in failure");
  await expect(dialog.getByRole("alert")).toContainText(
    "Details could not be loaded",
  );
  await expect(dialog).not.toContainText("198.51.100.42");
  malformedDetail = false;
  await dialog
    .getByRole("button", {
      name: "Try again",
      description: /details could not/i,
      exact: true,
    })
    .click();
  await expect(dialog).toContainText(
    "Sign-in failures from this address during this hour",
  );
});

for (const role of ["member", "guest", "manager"] as const) {
  test(`Events ${role} never reads the privileged feed or details`, async ({
    page,
  }) => {
    const state = await mockSecurityEvents(page);
    state.role = role === "guest" ? "guest" : "member";
    state.manager = role === "manager";
    await page.goto("/manage?view=audit&audit=security-events");
    await expect(
      page.getByRole("heading", {
        name: "Audit",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("tab", { name: "Security events", exact: true }),
    ).toHaveCount(0);
    await expect(feed(page)).toHaveCount(0);
    expect(state.userReads).toBe(0);
    expect(state.reads).toEqual([]);
    expect(state.details).toEqual([]);
  });
}

test("Access security links to Audit through the existing draft guard", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await page.goto("/access?view=security");
  await expect(
    page.getByRole("button", {
      name: "End session for Eli, Mobile Chrome",
      exact: true,
    }),
  ).toBeEnabled();
  await expect(feed(page)).toHaveCount(0);
  expect(state.reads).toEqual([]);
  const link = page.getByRole("link", {
    name: "View security events in Audit",
    exact: true,
  });
  await expect(link).toHaveAttribute(
    "href",
    "/manage?view=audit&audit=security-events",
  );
  await page.getByRole("button", { name: "Edit policy", exact: true }).click();
  const policy = page.getByRole("dialog", {
    name: "Account policy",
    exact: true,
  });
  await policy
    .getByLabel("Session timeout", { exact: true })
    .selectOption("30 minutes");
  await policy
    .getByRole("button", { name: "Close account policy", exact: true })
    .click();
  await link.click();
  const leave = page.getByRole("alertdialog", {
    name: "Discard unsaved changes?",
    exact: true,
  });
  await expect(leave).toBeVisible();
  await leave
    .getByRole("button", { name: "Keep editing", exact: true })
    .click();
  await expect(page).toHaveURL(/\/access\?view=security$/);
  await page.getByRole("button", { name: "Edit policy", exact: true }).click();
  await expect(
    policy.getByLabel("Session timeout", { exact: true }),
  ).toHaveValue("30 minutes");
  await policy
    .getByRole("button", { name: "Close account policy", exact: true })
    .click();
  await link.click();
  await leave
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await expect(feed(page)).toBeVisible();
  await expect(eventRows(page)).toContainText("sign-in was accepted");
  expect(state.commands).toEqual([]);
  expect(state.security.writes).toEqual([]);
});

for (const status of [401, 403]) {
  test(`Events fresh ${status} refusal conceals cached privileged reads across Audit and Access before explicit recovery`, async ({
    page,
  }) => {
    const state = await mockSecurityEvents(page);
    await page.goto("/access?view=security");
    await expect(
      page.getByRole("table", { name: "Sessions", exact: true }),
    ).toBeVisible();
    await visitAuditSecurity(page);
    const native = deferredMfaResponse();
    const repeatedNative = deferredMfaResponse();
    state.auth.holdSession = native;
    state.listStatus = status;
    const reads = state.sessionReads;
    try {
      await feed(page)
        .getByRole("button", { name: "Refresh security events", exact: true })
        .click();
      await native.begun;
      await expect(eventRows(page)).toHaveCount(0);
      native.release();
      await expect.poll(() => state.sessionReads).toBeGreaterThan(reads);
      await expect(feed(page).getByRole("alert")).toContainText(
        "Only administrators",
      );
      state.listStatus = 200;
      await feed(page)
        .getByRole("button", {
          name: "Try again",
          description: /security events/i,
          exact: true,
        })
        .click();
      await expect(eventRows(page)).toContainText("sign-in was accepted");
      await visitAccessSecurity(page);
      await expect(
        page.getByRole("table", { name: "Sessions", exact: true }),
      ).toHaveCount(0);
      await page
        .getByRole("button", { name: "Edit policy", exact: true })
        .click();
      const policy = page.getByRole("dialog", {
        name: "Account policy",
        exact: true,
      });
      await policy
        .getByRole("button", {
          name: "Try again",
          description: /account policy/i,
          exact: true,
        })
        .click();
      await expect(
        policy.getByLabel("Session timeout", { exact: true }),
      ).toBeVisible();
      await policy
        .getByRole("button", { name: "Close account policy", exact: true })
        .click();
      await page
        .getByRole("button", {
          name: "Try again",
          description: /sessions/i,
          exact: true,
        })
        .click();
      await expect(
        page.getByRole("table", { name: "Sessions", exact: true }),
      ).toBeVisible();
      await visitAuditSecurity(page);
      const recoveredReads = state.sessionReads;
      state.auth.holdSession = repeatedNative;
      state.detailStatus = status;
      await details(page, "Sign-in failure");
      await repeatedNative.begun;
      await expect(
        page.getByRole("dialog", {
          name: "Security event details",
          exact: true,
        }),
      ).toHaveCount(0);
      await expect(eventRows(page)).toHaveCount(0);
      repeatedNative.release();
      await expect
        .poll(() => state.sessionReads)
        .toBeGreaterThan(recoveredReads);
      await expect(feed(page).getByRole("alert")).toContainText(
        "Only administrators",
      );
      state.detailStatus = 200;
      await feed(page)
        .getByRole("button", {
          name: "Try again",
          description: /security events/i,
          exact: true,
        })
        .click();
      await expect(eventRows(page)).toContainText("sign-in was accepted");
      expect(state.commands).toEqual([]);
      expect(state.security.writes).toEqual([]);
    } finally {
      native.release();
      repeatedNative.release();
    }
  });
}

test("Events an older held Retry cannot clear a newer policy refusal across route changes", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await openFeed(page);
  state.listStatus = 403;
  await feed(page)
    .getByRole("button", { name: "Refresh security events", exact: true })
    .click();
  await expect(feed(page).getByRole("alert")).toContainText(
    "Only administrators",
  );
  const held = deferredMfaResponse();
  state.holdList = held;
  state.listStatus = 200;
  try {
    await feed(page)
      .getByRole("button", {
        name: "Try again",
        description: /security events/i,
        exact: true,
      })
      .click();
    await held.begun;
    state.security.policyReadStatus = 403;
    await visitAccessSecurity(page);
    await page
      .getByRole("button", { name: "Edit policy", exact: true })
      .click();
    const policy = page.getByRole("dialog", {
      name: "Account policy",
      exact: true,
    });
    const retryPolicy = policy.getByRole("button", {
      name: "Try again",
      description: /account policy/i,
      exact: true,
    });
    await retryPolicy.click();
    await expect(
      policy.getByText(
        "Account policy could not be loaded. Try again before saving.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(retryPolicy).toBeEnabled();
    await policy
      .getByRole("button", { name: "Close account policy", exact: true })
      .click();
    await visitAuditSecurity(page);
    held.release();
    await expect(feed(page).getByRole("alert")).toContainText(
      "Only administrators",
    );
    await expect(eventRows(page)).toHaveCount(0);
    await feed(page)
      .getByRole("button", {
        name: "Try again",
        description: /security events/i,
        exact: true,
      })
      .click();
    await expect(eventRows(page)).toContainText("sign-in was accepted");
    await visitAccessSecurity(page);
    await expect(
      page.getByRole("table", { name: "Sessions", exact: true }),
    ).toHaveCount(0);
  } finally {
    held.release();
  }
});

test("Events a policy refusal conceals a cached feed on revisit until its own fresh Retry", async ({
  page,
}) => {
  await page.clock.install();
  const state = await mockSecurityEvents(page);
  await openFeed(page);
  await visitAccessSecurity(page);
  await expect(page.getByText(/60-minute timeout$/)).toBeVisible();
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Access overview", exact: true }),
  ).toBeVisible();
  await expect(feed(page)).toHaveCount(0);
  await page.clock.fastForward(31_000);
  state.security.policyReadStatus = 403;
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Security", exact: true })
    .click();
  await expect(
    page.getByText("Account policy unavailable", { exact: true }),
  ).toBeVisible();
  await visitAuditSecurity(page);
  await expect(eventRows(page).getByText(/sign-in was accepted/)).toHaveCount(
    0,
  );
  await expect(feed(page).getByRole("alert")).toContainText(
    "Only administrators",
  );
  await feed(page)
    .getByRole("button", {
      name: "Try again",
      description: /security events/i,
      exact: true,
    })
    .click();
  await expect(eventRows(page).getByText(/sign-in was accepted/)).toBeVisible();
});

test("Events late prior-account list cannot populate the next account's feed", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await openFeed(page);
  const old = deferredMfaResponse();
  state.holdList = old;
  try {
    await feed(page)
      .getByRole("button", { name: "Refresh security events", exact: true })
      .click();
    await old.begun;
    state.auth.userId = mfaUserB;
    state.events = [
      securityEvent(7, {
        event_type: "identity.recovery_complete",
        actor_id: mfaUserB,
        subject_id: mfaUserB,
      }),
    ];
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(feed(page)).toContainText("completed password recovery");
    old.release();
    await expect(eventRows(page)).not.toContainText("sign-in was accepted");
    await expect(eventRows(page)).not.toContainText("Failed sign-in attempts");
    expect(state.security.writes).toEqual([]);
    expect(state.commands).toEqual([]);
  } finally {
    old.release();
  }
});

test("Events desktop keyboard Escape returns focus to the invoking detail row at 125 percent Spacious", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await mockSecurityEvents(page);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource:")
    )
      consoleErrors.push(message.text());
  });
  await openFeed(page);
  await page.evaluate(() => {
    document.documentElement.classList.remove("dark");
    document.documentElement.dataset.textSize = "125";
    document.documentElement.dataset.density = "spacious";
  });
  await expect(eventRows(page)).toBeVisible();
  const opener = feed(page)
    .getByRole("button", { name: /^Details for Sign-in failure/ })
    .first();
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: "Security event details",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    "Sign-in failures from this address during this hour",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
  expect(state.commands).toEqual([]);
  expect(state.security.writes).toEqual([]);
});

test("a + Filter menu that leaves the page late does not take focus back from a row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSecurityEvents(page);
  await openFeed(page);
  // Hold the menu's closing animation, as a busy computer can do.
  await page.evaluate(() => {
    const held = new CSSStyleSheet();
    held.replaceSync(
      '[role="menu"][data-ending-style] { transition-duration: 60s !important; animation-duration: 60s !important; }',
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, held];
  });
  await feed(page).getByRole("button", { name: "Filter", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Date", exact: true }).click();
  const filter = page.getByRole("dialog", { name: "Date filter", exact: true });
  await expect(filter.getByLabel("From", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(filter).toBeHidden();
  const opener = feed(page)
    .getByLabel(/^Details for Sign-in failure/)
    .first();
  // The details sheet and the menu can leave in the same moment: nothing has
  // focus, then the sheet gives it back to its row.
  await opener.evaluate((row) => {
    const menu = document.querySelector('[role="menu"]');
    if (!menu) throw new Error("The menu already left the page.");
    (document.activeElement as HTMLElement | null)?.blur();
    new MutationObserver((_, observer) => {
      if (menu.isConnected) return;
      observer.disconnect();
      (row as HTMLElement).focus();
    }).observe(document.body, { childList: true, subtree: true });
    for (const animation of document.getAnimations()) animation.finish();
  });
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await expect(opener).toBeFocused();
  // The menu's own check runs on the next frame.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  await expect(opener).toBeFocused();
});

// Light and dark share this layout; the color theme changes no reflow branch.
test("Events compact keyboard details and date filters remain reachable at 125 percent reflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSecurityEvents(page);
  await openFeed(page);
  await page.evaluate(() => {
    document.documentElement.classList.remove("dark");
    document.documentElement.dataset.textSize = "125";
    document.documentElement.dataset.density = "spacious";
  });
  const more = feed(page).getByRole("button", {
    name: "Filter",
    exact: true,
  });
  await more.focus();
  await page.keyboard.press("Enter");
  // On a phone the extra filters sit under + Filter.
  await page.getByRole("menuitem", { name: "Date", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Date filter", exact: true });
  await expect(sheet.getByLabel("From", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  const opener = feed(page)
    .getByRole("button", { name: /^Details for Sign-in failure/ })
    .first();
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: "Security event details",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  const targets = [
    more,
    opener,
    feed(page).getByRole("button", {
      name: "Refresh security events",
      exact: true,
    }),
  ];
  for (const target of targets) {
    const box = await target.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
});

test("Events names offpage actors with bounded ID lookup without eager pages", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  for (let index = 0; index < 110; index += 1) {
    const id = `00000000-0000-4000-8000-${String(700 + index).padStart(12, "0")}`;
    state.directory.push(
      person({ id, username: `later${String(index).padStart(3, "0")}` }),
    );
  }
  const late = "00000000-0000-4000-8000-000000000999";
  state.directory.push(
    person({
      id: late,
      username: "zzz_event_person",
      display_name: "Zzz Event Person",
    }),
  );
  state.events = [
    securityEvent(30, {
      actor_id: late,
      subject_id: null,
      occurred_at: "2026-10-06T12:30:00Z",
    }),
  ];
  await openFeed(page);
  await expect(eventRows(page)).toContainText("Zzz Event Person");
  expect(
    state.userQueries.some((query) => query.getAll("ids").includes(late)),
  ).toBe(true);
  await expect(feed(page)).toContainText("1 event");
  expect(state.userQueries.every((query) => query.get("offset") === "0")).toBe(
    true,
  );
  expect(state.commands).toEqual([]);
});

async function mockAuditHistory(page: Page) {
  await page.route(/\/api\/audit-logs(?:\?|$)/, (route) => {
    const params = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: {
        items: [],
        pagination: {
          limit: Number(params.get("limit") ?? 20),
          offset: Number(params.get("offset") ?? 0),
          count: 0,
          total: 0,
          has_more: false,
          total_is_capped: false,
          next_cursor: null,
        },
      },
    });
  });
  await page.route("**/api/audit-logs/options**", (route) =>
    route.fulfill({ json: { entity_types: [], actors: [] } }),
  );
}

test("Audit exposes Security events only to verified administrators", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await mockAuditHistory(page);
  await page.goto("/manage?view=audit");
  await expect(
    page.getByRole("heading", { name: "Audit", exact: true }),
  ).toBeVisible();
  const securityTab = page.getByRole("tab", {
    name: "Security events",
    exact: true,
  });
  await expect(securityTab).toBeVisible();
  expect(state.reads).toEqual([]);
  await securityTab.click();
  await expect(page).toHaveURL(/\/manage\?view=audit&audit=security-events$/);
  await expect(feed(page)).toBeVisible();
  await expect(eventRows(page)).toContainText("sign-in was accepted");
  await page.getByRole("tab", { name: "Activity", exact: true }).click();
  await expect(feed(page)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Export audit preview", exact: true }),
  ).toBeVisible();
  expect(state.commands).toEqual([]);
  expect(state.security.writes).toEqual([]);
});

test("Audit awaits a current-account role and refuses failed or mismatched identity", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await mockAuditHistory(page);
  const role = deferredMfaResponse();
  let response: {
    id: string;
    role: string;
    access: unknown[];
    default_organization_blocked: null;
  } = {
    id: mfaUserA,
    default_organization_blocked: null,
    role: "admin",
    access: [],
  };
  let status = 200;
  let hold = true;
  await page.route("**/api/auth/me", async (route) => {
    if (hold) {
      role.start();
      await role.waiting;
    }
    await route.fulfill({
      status,
      json:
        status === 200
          ? authMeBody(response)
          : { detail: "Controlled unavailable" },
    });
  });
  try {
    await page.goto("/manage?view=audit&audit=security-events");
    await role.begun;
    await expect(
      page.getByRole("tab", { name: "Security events", exact: true }),
    ).toHaveCount(0);
    expect(state.reads).toEqual([]);
    hold = false;
    role.release();
    await expect(feed(page)).toBeVisible();
    response = {
      id: mfaUserB,
      role: "admin",
      access: [],
      default_organization_blocked: null,
    };
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Audit", exact: true }),
    ).toBeVisible();
    await expect(feed(page)).toHaveCount(0);
    const priorReads = state.reads.length;
    status = 503;
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Audit", exact: true }),
    ).toBeVisible();
    await expect(feed(page)).toHaveCount(0);
    expect(state.reads).toHaveLength(priorReads);
  } finally {
    role.release();
  }
});

async function mockSecurityEvents(page: Page) {
  await mockAuditHistory(page);
  return mockAccessSecurityEvents(page);
}

async function visitAccessSecurity(page: Page) {
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  const access = navigation.getByRole("button", {
    name: "Access",
    exact: true,
  });
  if ((await access.getAttribute("aria-expanded")) !== "true")
    await access.click();
  await expect(access).toHaveAttribute("aria-expanded", "true");
  // Clicking while the group opens lost the click in CI and left the page on
  // Manage › Audit (run 40205657704, nightly stress 41139462254).
  await openedPanel(access);
  await navigation.getByRole("link", { name: "Security", exact: true }).click();
  await expect(page).toHaveURL(/\/access\?view=security$/);
  await expect(
    page.getByRole("heading", { name: "Security", exact: true }),
  ).toBeVisible();
}

async function visitAuditSecurity(page: Page) {
  await page
    .getByRole("link", { name: "View security events in Audit", exact: true })
    .click();
  await expect(feed(page)).toBeVisible();
}

const shownEventCases: {
  type: string;
  patch?: Parameters<typeof securityEvent>[1];
}[] = [
  {
    type: "identity.sign_in",
  },
  {
    type: "identity.sign_in_failure",
    patch: { outcome: "failure", actor_id: null, subject_id: null },
  },
  {
    type: "identity.mfa.enrolled",
  },
  {
    type: "security.retention",
    patch: {
      actor_id: null,
      subject_id: null,
      metadata: {
        scope: "identity_sessions",
        deleted_sessions: 4,
        retention_days: 30,
      },
    },
  },
  {
    type: "records.export.authorized",
    patch: {
      subject_id: eventOperationId,
      metadata: { format: "xlsx", row_count: 120, column_count: 3 },
    },
  },
  {
    type: "records.aggregate_snapshots.authorized",
    patch: {
      subject_id: null,
      metadata: {
        query_count: 2,
        bucket_count: 7,
        module_ids: [eventOperationId, historicalPersonId],
      },
    },
  },
  {
    type: "job.retry",
    patch: {
      subject_id: eventOperationId,
      metadata: { kind: "backup", result_id: historicalPersonId },
    },
  },
];

test("emitted event sentences use recorded facts without claiming unfinished work", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  state.directory.push(
    person({ id: mfaUserB, username: "jay", display_name: "Jay" }),
  );
  state.events = [
    securityEvent(100, {
      event_type: "identity.session_revocation",
      subject_id: mfaUserB,
      labels: { scope: "others" },
      occurred_at: "2026-10-06T12:00:00Z",
      metadata: {
        ip_address: "198.51.100.42",
        internal_note: unsafeEventCanary,
      },
    }),
    securityEvent(101, {
      event_type: "internal.controlled_check",
      occurred_at: "2026-10-06T11:00:00Z",
    }),
  ];
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(controls(page)).toBeVisible();
  await chooseEventType(page, "identity.session_revocation");
  await expect(
    eventRows(page).getByText("Mara ended Jay's other sessions.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(eventRows(page)).not.toContainText("Other security event");
  await expect(eventRows(page)).not.toContainText(unsafeEventCanary);
  await expect
    .poll(() => state.reads.at(-1)?.get("event_type"))
    .toBe("identity.session_revocation");
  expect(state.commands).toEqual([]);
  expect(state.security.writes).toEqual([]);
});

test("role loss closes a held detail and never re-admits cached events", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await openFeed(page);
  const held = deferredMfaResponse();
  const native = deferredMfaResponse();
  state.holdDetail = held;
  state.auth.holdSession = native;
  try {
    await details(page, "Sign-in failure");
    await held.begun;
    state.role = "member";
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await native.begun;
    held.release();
    native.release();
    await expect(
      page.getByRole("heading", { name: "Audit", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("tab", { name: "Security events", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("dialog", { name: "Security event details", exact: true }),
    ).toHaveCount(0);
    await expect(feed(page)).toHaveCount(0);
    expect(state.commands).toEqual([]);
  } finally {
    held.release();
    native.release();
  }
});

test("the feed's own Retry starts a new session-recheck cycle without clearing other privileged refusals", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await openFeed(page);
  const first = deferredMfaResponse();
  const second = deferredMfaResponse();
  try {
    state.auth.holdSession = first;
    state.listStatus = 403;
    await feed(page)
      .getByRole("button", { name: "Refresh security events", exact: true })
      .click();
    await first.begun;
    first.release();
    await expect(feed(page).getByRole("alert")).toContainText(
      "Only administrators",
    );
    state.listStatus = 200;
    await feed(page)
      .getByRole("button", {
        name: "Try again",
        description: /security events/i,
        exact: true,
      })
      .click();
    await expect(eventRows(page)).toContainText("sign-in was accepted");
    const verifiedReads = state.sessionReads;
    state.auth.holdSession = second;
    state.listStatus = 403;
    await feed(page)
      .getByRole("button", { name: "Refresh security events", exact: true })
      .click();
    await expect.poll(() => state.sessionReads).toBeGreaterThan(verifiedReads);
    await second.begun;
    await expect(eventRows(page)).toHaveCount(0);
    second.release();
    await expect(feed(page).getByRole("alert")).toContainText(
      "Only administrators",
    );
    await visitAccessSecurity(page);
    await expect(
      page.getByRole("table", { name: "Sessions", exact: true }),
    ).toHaveCount(0);
    expect(state.commands).toEqual([]);
    expect(state.security.writes).toEqual([]);
  } finally {
    first.release();
    second.release();
  }
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const mode of ["light", "dark"] as const) {
    test(`Access security and Audit events render at ${width}x${height} in ${mode} theme without writes or page errors`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      const state = await mockSecurityEvents(page);
      await page.route(
        `**/api/users/${state.auth.userId}/preferences`,
        (route) =>
          route.fulfill({
            headers: { "Cache-Control": "no-store" },
            json: {
              user_id: state.auth.userId,
              theme: mode,
              appearance: { motion: "system", keyboard_shortcuts: true },
            },
          }),
      );
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      state.directory.push(
        person({ id: mfaUserB, username: "jay", display_name: "Jay" }),
      );
      state.events = shownEventCases.map((item, index) =>
        securityEvent(200 + index, {
          ...item.patch,
          event_type: item.type,
          occurred_at: "2026-10-06T12:00:00Z",
          metadata: item.patch?.metadata ?? { ip_address: "198.51.100.42" },
        }),
      );
      await page.goto("/access?view=security");
      await expect(
        page.getByRole("button", {
          name: "End session for Eli, Mobile Chrome",
          exact: true,
        }),
      ).toBeEnabled();
      await expect(
        page.getByRole("link", {
          name: "View security events in Audit",
          exact: true,
        }),
      ).toBeVisible();
      await page
        .getByRole("link", {
          name: "View security events in Audit",
          exact: true,
        })
        .scrollIntoViewIfNeeded();
      if (mode === "dark")
        await expect(page.locator("html")).toHaveClass(/dark/);
      else await expect(page.locator("html")).not.toHaveClass(/dark/);
      await visitAuditSecurity(page);
      await expect(eventRows(page)).toContainText(
        "Mara's sign-in was accepted",
      );
      await page
        .getByRole("heading", { name: "Audit", exact: true })
        .scrollIntoViewIfNeeded();
      if (mode === "dark")
        await expect(page.locator("html")).toHaveClass(/dark/);
      else await expect(page.locator("html")).not.toHaveClass(/dark/);
      expect(state.commands).toEqual([]);
      expect(state.security.writes).toEqual([]);
      expect(pageErrors).toEqual([]);
    });
  }
}

const emittedSentenceCases: {
  type: string;
  sentence: string;
  patch?: Parameters<typeof securityEvent>[1];
}[] = [
  {
    type: "identity.sign_in",
    sentence: "Mara's sign-in was accepted from 198.51.100.42.",
  },
  {
    type: "identity.sign_in_failure",
    sentence: "Failed sign-in attempts were recorded from 198.51.100.42.",
    patch: { outcome: "failure", actor_id: null, subject_id: null },
  },
  {
    type: "identity.ip_blocked",
    sentence: "Sign-in was blocked from 198.51.100.42.",
    patch: { outcome: "denied", actor_id: null, subject_id: null },
  },
  {
    type: "identity.lockout",
    sentence: "Sign-in was temporarily locked from 198.51.100.42.",
    patch: { outcome: "denied", actor_id: null, subject_id: null },
  },
  {
    type: "identity.password_change",
    sentence: "Mara changed their password.",
  },
  {
    type: "identity.recovery_request",
    sentence: "A password recovery request was accepted.",
    patch: { actor_id: null, subject_id: null },
  },
  {
    type: "identity.recovery_complete",
    sentence: "Mara completed password recovery.",
  },
  {
    type: "identity.mfa.enrolled",
    sentence: "Mara enrolled a two-step verification factor.",
  },
  {
    type: "identity.mfa.verified",
    sentence: "Mara completed two-step verification.",
  },
  {
    type: "identity.mfa.removed",
    sentence: "Mara removed a two-step verification factor.",
  },
  {
    type: "identity.mfa.cancelled",
    sentence: "Mara cancelled two-step verification setup.",
  },
  {
    type: "identity.mfa.removal_incomplete",
    sentence:
      "Two-step verification removal for Mara was only partly completed.",
    patch: { outcome: "partial" },
  },
  {
    type: "identity.recovery",
    sentence: "Mara requested password recovery for Jay.",
    patch: { subject_id: mfaUserB },
  },
  {
    type: "identity.mfa_reset",
    sentence: "Mara reset two-step verification for Jay.",
    patch: { subject_id: mfaUserB },
  },
  {
    type: "identity.session_revocation",
    sentence: "Mara ended Jay's other sessions.",
    patch: { subject_id: mfaUserB, labels: { scope: "others" } },
  },
  {
    type: "identity.local_admin_recovery",
    sentence: "Local administrator recovery was requested for Jay.",
    patch: { actor_id: null, subject_id: mfaUserB },
  },
  {
    type: "identity.local_security_recovery",
    sentence: "Local security recovery completed for Jay.",
    patch: { actor_id: null, subject_id: mfaUserB },
  },
  {
    type: "user.invitation",
    sentence: "Mara invited Jay.",
    patch: { subject_id: mfaUserB },
  },
  {
    type: "user.invitation_resend",
    sentence: "Mara resent an invitation for Jay.",
    patch: { subject_id: mfaUserB },
  },
  {
    type: "user.invitation_revocation",
    sentence: "Mara revoked Jay's invitation.",
    patch: { subject_id: mfaUserB },
  },
  {
    type: "user.invitation_acceptance",
    sentence: "Jay accepted an invitation.",
    patch: { actor_id: mfaUserB, subject_id: mfaUserB },
  },
  {
    type: "user.authentication_activation",
    sentence: "Mara enabled sign-in for Jay.",
    patch: { subject_id: mfaUserB },
  },
  {
    type: "user.authentication_disable",
    sentence: "Mara disabled sign-in for Jay.",
    patch: { subject_id: mfaUserB },
  },
  {
    type: "user.authentication_restore",
    sentence: "Mara restored sign-in for Jay.",
    patch: { subject_id: mfaUserB },
  },
  {
    type: "workspace.security_policy_change",
    sentence: "Mara changed the account security policy.",
    patch: { subject_id: null },
  },
  {
    type: "security.retention",
    sentence: "Session history cleanup removed 4 session records.",
    patch: {
      actor_id: null,
      subject_id: null,
      metadata: {
        scope: "identity_sessions",
        deleted_sessions: 4,
        retention_days: 30,
      },
    },
  },
  {
    type: "backup.export.download",
    sentence: "Backup export download by Mara was attempted.",
    patch: {
      outcome: "attempt",
      subject_id: eventOperationId,
      metadata: { size_bytes: 200, backup_run_id: eventOperationId },
    },
  },
  {
    type: "file.download",
    sentence: "File download by Mara was attempted.",
    patch: {
      outcome: "attempt",
      subject_id: null,
      metadata: { file_id: eventOperationId },
    },
  },
  {
    type: "records.export.authorized",
    sentence: "Mara was authorized to export 120 records as Excel.",
    patch: {
      subject_id: eventOperationId,
      metadata: { format: "xlsx", row_count: 120, column_count: 3 },
    },
  },
  {
    type: "records.aggregate_snapshot.authorized",
    sentence: "Mara was authorized to read a record summary with 7 groups.",
    patch: { subject_id: eventOperationId, metadata: { bucket_count: 7 } },
  },
  {
    type: "records.aggregate_snapshots.authorized",
    sentence: "Mara was authorized to read 2 record summaries with 7 groups.",
    patch: {
      subject_id: null,
      metadata: {
        query_count: 2,
        bucket_count: 7,
        module_ids: [eventOperationId, historicalPersonId],
      },
    },
  },
  {
    type: "lifecycle.record_purge",
    sentence: "Mara deleted a record forever.",
    patch: {
      subject_id: eventOperationId,
      metadata: { automation_history_rows_removed: 3 },
    },
  },
  {
    type: "job.retry",
    sentence: "Mara queued a retry for a backup job.",
    patch: {
      subject_id: eventOperationId,
      metadata: { kind: "backup", result_id: historicalPersonId },
    },
  },
];

test("S09: emitted event sentences use recorded facts without claiming unfinished work", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  state.directory.push(
    person({ id: mfaUserB, username: "jay", display_name: "Jay" }),
  );
  state.events = emittedSentenceCases.map((item, index) =>
    securityEvent(index + 100, {
      ...item.patch,
      event_type: item.type,
      occurred_at: "2026-10-06T12:00:00Z",
      metadata: {
        ...(item.patch?.metadata ?? { ip_address: "198.51.100.42" }),
        internal_note: unsafeEventCanary,
      },
    }),
  );
  await page.goto("/manage?view=audit&audit=security-events");
  for (const item of emittedSentenceCases) {
    await chooseEventType(page, item.type);
    await expect(
      eventRows(page).getByText(item.sentence, { exact: true }),
    ).toBeVisible();
    await expect(eventRows(page)).not.toContainText("Other security event");
    await expect(eventRows(page)).not.toContainText(unsafeEventCanary);
    await expect
      .poll(() => state.reads.at(-1)?.get("event_type"))
      .toBe(item.type);
  }
  expect(state.commands).toEqual([]);
  expect(state.security.writes).toEqual([]);
});

test("S09: missing and malformed sentence facts keep non-success outcomes truthful", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  state.events = [
    securityEvent(0, {
      actor_id: null,
      subject_id: null,
      event_type: "identity.recovery_complete",
      outcome: "attempt",
      metadata: {},
    }),
    securityEvent(1, {
      actor_id: null,
      subject_id: null,
      event_type: "identity.password_change",
      outcome: "failure",
      metadata: {},
    }),
    securityEvent(2, {
      actor_id: null,
      subject_id: null,
      event_type: "user.invitation",
      outcome: "denied",
      metadata: {},
    }),
    securityEvent(3, {
      actor_id: null,
      subject_id: null,
      event_type: "identity.mfa_reset",
      outcome: "partial",
      metadata: {},
    }),
    securityEvent(4, {
      actor_id: null,
      subject_id: null,
      event_type: "records.export.authorized",
      metadata: {
        row_count: true,
        format: "constructor",
        module_name: unsafeEventCanary,
      },
    }),
    securityEvent(5, {
      actor_id: null,
      subject_id: null,
      event_type: "records.aggregate_snapshots.authorized",
      metadata: {
        bucket_count: -1,
        query_count: "2",
        module_ids: [unsafeEventCanary],
      },
    }),
    securityEvent(6, {
      actor_id: null,
      subject_id: null,
      event_type: "job.retry",
      metadata: { kind: "__proto__", result_id: unsafeEventCanary },
    }),
  ];
  await page.goto("/manage?view=audit&audit=security-events");
  for (const sentence of [
    "Password recovery for Unknown person was attempted.",
    "Password change for Unknown person failed.",
    "An invitation from Unknown person to Unknown person was denied.",
    "Two-step verification reset by Unknown person for Unknown person was only partly completed.",
    "Unknown person was authorized to export records.",
    "Unknown person was authorized to read record summaries.",
    "Unknown person queued a retry for a job.",
  ])
    await expect(
      eventRows(page).getByText(sentence, { exact: true }),
    ).toBeVisible();
  await expect(eventRows(page)).not.toContainText(
    /completed password recovery|changed their password|invited |reset two-step verification|0 records|0 buckets|__proto__|constructor/,
  );
  await expect(eventRows(page)).not.toContainText(unsafeEventCanary);
  expect(state.commands).toEqual([]);
});

test("on a phone the Security events targets and the details sheet are at least 44px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockAccessSecurityEvents(page);
  await openFeed(page);
  expect(await smallTargets(page.getByRole("main"))).toEqual([]);
  const sheet = await details(page, "Sign-in");
  await expect(sheet).toBeVisible();
  // A full-screen sheet with a named close.
  expect(Math.round((await sheet.boundingBox())?.width ?? 0)).toBe(390);
  await expect(
    sheet.getByRole("button", {
      name: "Close security event details",
      exact: true,
    }),
  ).toBeInViewport({ ratio: 1 });
  expect(await smallTargets(sheet)).toEqual([]);
});

for (const [width, height] of [
  [1024, 768],
  [768, 1024],
] as const) {
  test(`at ${width} by ${height} each Security event sentence reads in full`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await mockAccessSecurityEvents(page);
    await openFeed(page);
    await expect(
      eventRows(page).getByText(
        "Failed sign-in attempts were recorded from 198.51.100.42.",
        { exact: true },
      ),
    ).toBeVisible();
    expect(await cutTexts(eventRows(page))).toEqual([]);
  });
}

test("a short Security events list fills the Audit page with its footer at the bottom", async ({
  page,
}) => {
  await mockSecurityEvents(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openFeed(page);
  const gaps = await page
    .locator('[data-slot="infinite-list-footer"]')
    .evaluate((footer) => {
      const card = footer.parentElement;
      const frame = document.getElementById("main-content");
      if (!card || !frame) throw new Error("No footer card or frame");
      const box = card.getBoundingClientRect();
      return {
        frame: Math.round(frame.getBoundingClientRect().bottom - box.bottom),
        footer: Math.round(box.bottom - footer.getBoundingClientRect().bottom),
      };
    });
  expect(gaps.frame).toBeLessThanOrEqual(24);
  expect(gaps.footer).toBeLessThanOrEqual(1);
  await expectNoPageScroll(page);
});

test("Security events opens Outcome and + Filter without Condition or More options and keeps Refresh at the right", async ({
  page,
}) => {
  await mockSecurityEvents(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/manage?view=audit&audit=security-events");
  const controls = feed(page).getByRole("region", {
    name: "Search security events controls",
    exact: true,
  });
  const outcomeChip = controls.getByRole("button", {
    name: "Outcome: all",
    exact: true,
  });
  await expect(outcomeChip).toBeVisible();
  await expect(
    controls.getByRole("button", { name: "Event type: all", exact: true }),
  ).toBeVisible();
  await expect(
    controls.getByRole("button", { name: "Person: any", exact: true }),
  ).toBeVisible();
  await outcomeChip.click();
  const outcomeDialog = page.getByRole("dialog", {
    name: "Outcome filter",
    exact: true,
  });
  await expect(outcomeDialog).toBeVisible();
  await expect(
    outcomeDialog.getByText("Condition", { exact: true }),
  ).toHaveCount(0);
  await expect(
    outcomeDialog.getByRole("button", { name: /More options/ }),
  ).toHaveCount(0);
  await expect(controls.getByText("Condition", { exact: true })).toHaveCount(0);
  await expect(
    controls.getByRole("button", { name: /More options/ }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(outcomeDialog).toBeHidden();

  const addFilter = controls.getByRole("button", {
    name: "Filter",
    exact: true,
  });
  await addFilter.click();
  const menu = page.getByRole("menu", { name: "Add filter", exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveText(["Date", "Error code"]);
  await expect(menu.getByText("Condition", { exact: true })).toHaveCount(0);
  await expect(menu.getByText("More options", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  const refresh = page.getByRole("button", {
    name: "Refresh security events",
    exact: true,
  });
  const sort = controls.getByRole("combobox", {
    name: "Sort security events",
    exact: true,
  });
  const barBox = await controls.boundingBox();
  const sortBox = await sort.boundingBox();
  const refreshBox = await refresh.boundingBox();
  expect(refreshBox?.x ?? 0).toBeGreaterThan(
    (sortBox?.x ?? 0) + (sortBox?.width ?? 0) - 1,
  );
  expect(
    (refreshBox?.x ?? 0) + (refreshBox?.width ?? 0),
  ).toBeGreaterThanOrEqual((barBox?.x ?? 0) + (barBox?.width ?? 0) - 8);
  expect((await outcomeChip.boundingBox())?.height ?? 0).toBe(32);
  expect(refreshBox?.height ?? 0).toBe(32);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    controls.getByRole("button", { name: "Outcome: all", exact: true }),
  ).toBeVisible();
  await expect(
    controls.getByRole("button", { name: "Event type: all", exact: true }),
  ).toHaveCount(0);
  await expect(
    controls.getByRole("button", { name: "Person: any", exact: true }),
  ).toHaveCount(0);
  const phoneAdd = controls.getByRole("button", {
    name: "Filter",
    exact: true,
  });
  await expect(phoneAdd).toBeVisible();
  for (const control of [
    controls.getByRole("searchbox", {
      name: "Search security events",
      exact: true,
    }),
    controls.getByRole("button", { name: "Outcome: all", exact: true }),
    phoneAdd,
    refresh,
  ])
    expect((await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
      44,
    );
  await phoneAdd.click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Event type",
    "Person",
    "Date",
    "Error code",
  ]);
  await expectNoHorizontalScroll(page);
});

test("Security events returns focus to + Filter and its chips as filters close, clear, and reset", async ({
  page,
}) => {
  await mockSecurityEvents(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  let bar = controls(page);
  let addFilter = bar.getByRole("button", { name: "Filter", exact: true });
  // Escape on an unused Date chip returns focus to + Filter.
  await addFilter.click();
  await page.getByRole("menuitem", { name: "Date", exact: true }).click();
  let dateDialog = page.getByRole("dialog", {
    name: "Date filter",
    exact: true,
  });
  await expect(dateDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dateDialog).toBeHidden();
  await expect(addFilter).toBeFocused();
  // A click outside an unused Error code chip returns focus to + Filter.
  await addFilter.click();
  await page.getByRole("menuitem", { name: "Error code", exact: true }).click();
  let referenceDialog = page.getByRole("dialog", {
    name: "Error code filter",
    exact: true,
  });
  await expect(referenceDialog).toBeVisible();
  await page.getByRole("heading", { name: "Audit", exact: true }).click();
  await expect(referenceDialog).toBeHidden();
  await expect(addFilter).toBeFocused();
  // Escape on a pinned chip returns focus to that chip.
  const outcomeChip = bar.getByRole("button", {
    name: "Outcome: all",
    exact: true,
  });
  await outcomeChip.click();
  const outcomeDialog = page.getByRole("dialog", {
    name: "Outcome filter",
    exact: true,
  });
  await expect(outcomeDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(outcomeDialog).toBeHidden();
  await expect(outcomeChip).toBeFocused();
  // The X of a chip returns focus to + Filter.
  await outcomeChip.click();
  await outcomeDialog
    .getByRole("radio", { name: "Success", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await bar
    .getByRole("button", { name: "Remove filter: Outcome", exact: true })
    .click();
  await expect(addFilter).toBeFocused();
  // Clearing an extra chip back to Any and closing it returns focus to + Filter.
  await addFilter.click();
  await page.getByRole("menuitem", { name: "Error code", exact: true }).click();
  referenceDialog = page.getByRole("dialog", {
    name: "Error code filter",
    exact: true,
  });
  await referenceDialog
    .getByLabel("Error code", { exact: true })
    .fill("4f9c2e1a");
  await page.keyboard.press("Escape");
  await expect(referenceDialog).toBeHidden();
  const activeReference = bar.getByRole("button", {
    name: "Error code: 4f9c2e1a",
    exact: true,
  });
  await expect(activeReference).toBeVisible();
  await activeReference.click();
  referenceDialog = page.getByRole("dialog", {
    name: "Error code filter",
    exact: true,
  });
  await referenceDialog.getByLabel("Error code", { exact: true }).fill("");
  await page.keyboard.press("Escape");
  await expect(referenceDialog).toBeHidden();
  await expect(activeReference).toHaveCount(0);
  await expect(addFilter).toBeFocused();
  // Clear all returns focus to + Filter.
  await outcomeChip.click();
  await outcomeDialog
    .getByRole("radio", { name: "Success", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await bar
    .getByRole("searchbox", { name: "Search security events", exact: true })
    .fill("identity");
  await bar.getByRole("button", { name: "Clear all", exact: true }).click();
  await expect(addFilter).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  bar = controls(page);
  addFilter = bar.getByRole("button", { name: "Filter", exact: true });
  await addFilter.click();
  await page.getByRole("menuitem", { name: "Date", exact: true }).click();
  dateDialog = page.getByRole("dialog", { name: "Date filter", exact: true });
  await expect(dateDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dateDialog).toBeHidden();
  await expect(addFilter).toBeFocused();
  await addFilter.click();
  await page.getByRole("menuitem", { name: "Date", exact: true }).click();
  dateDialog = page.getByRole("dialog", { name: "Date filter", exact: true });
  await expect(dateDialog).toBeVisible();
  await page.getByRole("heading", { name: "Audit", exact: true }).click();
  await expect(dateDialog).toBeHidden();
  await expect(addFilter).toBeFocused();
});

test.describe("Security events Error code on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("tapping outside applies a valid Error code and keeps a wrong code open with its message", async ({
    page,
  }) => {
    const state = await mockSecurityEvents(page);
    await page.goto("/manage?view=audit&audit=security-events");
    await expect(feed(page)).toBeVisible();
    const heading = page.getByRole("heading", {
      name: "Audit",
      exact: true,
    });
    await heading.scrollIntoViewIfNeeded();
    const box = await heading.boundingBox();
    if (!box) throw new Error("The Audit heading has no box");
    const tapOutside = () =>
      page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    const dialog = await openEventChip(page, "Error code");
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
      controls(page).getByRole("button", {
        name: "Error code: not-a-ref",
        exact: true,
      }),
    ).toHaveClass(/border-destructive/);
    const fullId = "019A4C2E-7B1D-7C3E-9F00-4F9C2E1A0B2C";
    await field.fill(fullId);
    await tapOutside();
    await expect(dialog).toBeHidden();
    const chip = controls(page).getByRole("button", {
      name: `Error code: ${fullId.toLowerCase()}`,
      exact: true,
    });
    await expect(chip).toBeVisible();
    await expect(chip).toHaveClass(/bg-action-tint/);
    await expect
      .poll(() => state.reads.at(-1)?.get("reference"))
      .toBe(fullId.toLowerCase());
  });
});

test("Person search text resets when the chip closes, after X, and after Clear all", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  let dialog = await openEventChip(page, "Person");
  let search = dialog.getByRole("searchbox", {
    name: "Search person",
    exact: true,
  });
  await search.fill("lookup-target");
  await expect
    .poll(() => state.userQueries.at(-1)?.get("search"))
    .toBe("lookup-target");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  dialog = await openEventChip(page, "Person");
  search = dialog.getByRole("searchbox", {
    name: "Search person",
    exact: true,
  });
  await expect(search).toHaveValue("");
  await expect(
    dialog.getByRole("radio", { name: "All people", exact: true }),
  ).toBeVisible();
  await search.fill("mara");
  await expect(
    dialog.getByRole("radio", { name: "Mara", exact: true }),
  ).toBeVisible();
  await dialog.getByRole("radio", { name: "Mara", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await controls(page)
    .getByRole("button", { name: "Remove filter: Person", exact: true })
    .click();
  dialog = await openEventChip(page, "Person");
  await expect(
    dialog.getByRole("searchbox", { name: "Search person", exact: true }),
  ).toHaveValue("");
  await dialog
    .getByRole("searchbox", { name: "Search person", exact: true })
    .fill("mara");
  await dialog.getByRole("radio", { name: "Mara", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await feed(page)
    .getByRole("searchbox", { name: "Search security events", exact: true })
    .fill("identity");
  await controls(page)
    .getByRole("button", { name: "Clear all", exact: true })
    .click();
  dialog = await openEventChip(page, "Person");
  await expect(
    dialog.getByRole("searchbox", { name: "Search person", exact: true }),
  ).toHaveValue("");
});

test("Clear search and filters drops a wrong Error code draft and its error chip", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  const bar = controls(page);
  const search = feed(page).getByRole("searchbox", {
    name: "Search security events",
    exact: true,
  });
  await search.fill("no-controlled-matches");
  const clearButton = feed(page).getByRole("button", {
    name: "Clear event filters",
    exact: true,
  });
  await expect(clearButton).toBeVisible();
  const dialog = await openEventChip(page, "Error code");
  const field = dialog.getByLabel("Error code", { exact: true });
  await field.fill("not-a-ref");
  await clearButton.click();
  await expect(dialog).toBeHidden();
  await expect(bar.getByRole("button", { name: /^Error code:/ })).toHaveCount(
    0,
  );
  await expect(search).toHaveValue("");
  await expect(eventRows(page)).toContainText("sign-in was accepted");
  const reopened = await openEventChip(page, "Error code");
  await expect(reopened.getByLabel("Error code", { exact: true })).toHaveValue(
    "",
  );
  await expect(reopened.getByRole("alert")).toHaveCount(0);
  expect(state.commands).toEqual([]);
});

test("Escape drops a wrong Error code draft, closes the popover, and returns focus", async ({
  page,
}) => {
  await mockSecurityEvents(page);
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  const dialog = await openEventChip(page, "Error code");
  await dialog.getByLabel("Error code", { exact: true }).fill("not-a-ref");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  const bar = controls(page);
  await expect(bar.getByRole("button", { name: /^Error code:/ })).toHaveCount(
    0,
  );
  const addFilter = bar.getByRole("button", { name: "Filter", exact: true });
  await expect(addFilter).toBeFocused();
  const reopened = await openEventChip(page, "Error code");
  await expect(reopened.getByLabel("Error code", { exact: true })).toHaveValue(
    "",
  );
  await expect(reopened.getByRole("alert")).toHaveCount(0);
});

test("a real mouse press on Clear all clears everything while a valid Error code is typed", async ({
  page,
}) => {
  await mockSecurityEvents(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  const bar = controls(page);
  const outcomeChip = bar.getByRole("button", {
    name: "Outcome: all",
    exact: true,
  });
  await outcomeChip.click();
  await page
    .getByRole("dialog", { name: "Outcome filter", exact: true })
    .getByRole("radio", { name: "Success", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await bar
    .getByRole("searchbox", { name: "Search security events", exact: true })
    .fill("identity");
  const dialog = await openEventChip(page, "Error code");
  const fullId = "019A4C2E-7B1D-7C3E-9F00-4F9C2E1A0B2C";
  await dialog.getByLabel("Error code", { exact: true }).fill(fullId);
  const clearAll = bar.getByRole("button", {
    name: "Clear all",
    exact: true,
  });
  await expect(clearAll).toBeVisible();
  const box = await clearAll.boundingBox();
  if (!box) throw new Error("Clear all has no box");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y);
  await page.mouse.up();
  await expect(
    bar.getByRole("searchbox", { name: "Search security events", exact: true }),
  ).toHaveValue("");
  await expect(
    bar.getByRole("button", { name: "Outcome: all", exact: true }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: /^Remove filter:/ }),
  ).toHaveCount(0);
  await expect(
    bar.getByRole("button", { name: "Clear all", exact: true }),
  ).toHaveCount(0);
  await expect(dialog).toBeHidden();
});

test("a press on Clear all that slides off the button clears nothing", async ({
  page,
}) => {
  await mockSecurityEvents(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  const bar = controls(page);
  await bar.getByRole("button", { name: "Outcome: all", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Outcome filter", exact: true })
    .getByRole("radio", { name: "Success", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const search = bar.getByRole("searchbox", {
    name: "Search security events",
    exact: true,
  });
  await search.fill("identity");
  // An open filter without a choice adds a chip to the row while it is open.
  const dialog = await openEventChip(page, "Date");
  const clearAll = bar.getByRole("button", { name: "Clear all", exact: true });
  await clearAll.hover();
  await page.mouse.down();
  await page.mouse.move(960, 1000);
  await page.mouse.up();
  await expect(search).toHaveValue("identity");
  await expect(
    bar.getByRole("button", { name: "Outcome: Success", exact: true }),
  ).toBeVisible();
  // A full click still clears everything and closes the open filter.
  await clearAll.click();
  await expect(search).toHaveValue("");
  await expect(
    bar.getByRole("button", { name: "Outcome: all", exact: true }),
  ).toBeVisible();
  await expect(dialog).toBeHidden();
});

test("clicking another chip while Error code has a valid draft applies it and opens the other chip", async ({
  page,
}) => {
  const state = await mockSecurityEvents(page);
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  const bar = controls(page);
  const dialog = await openEventChip(page, "Error code");
  const fullId = "019A4C2E-7B1D-7C3E-9F00-4F9C2E1A0B2C";
  await dialog.getByLabel("Error code", { exact: true }).fill(fullId);
  await bar.getByRole("button", { name: "Outcome: all", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(
    bar.getByRole("button", {
      name: `Error code: ${fullId.toLowerCase()}`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Outcome filter", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => state.reads.at(-1)?.get("reference"))
    .toBe(fullId.toLowerCase());
});

test.describe("Security events Person directory error on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("opening Person by tap shows the directory error and Try again loads the list", async ({
    page,
  }) => {
    const state = await mockSecurityEvents(page);
    state.usersStatus = 503;
    await page.goto("/manage?view=audit&audit=security-events");
    await expect(feed(page)).toBeVisible();
    const listReads = () =>
      state.userQueries.filter((query) => query.getAll("ids").length === 0);
    expect(listReads()).toHaveLength(0);
    const bar = controls(page);
    await bar.getByRole("button", { name: "Filter", exact: true }).tap();
    await page.getByRole("menuitem", { name: "Person", exact: true }).tap();
    const dialog = page.getByRole("dialog", {
      name: "Person filter",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await expect.poll(() => listReads().length).toBeGreaterThan(0);
    await expect(
      dialog
        .getByRole("alert")
        .filter({ hasText: "People could not be loaded" }),
    ).toBeVisible();
    state.usersStatus = 200;
    await dialog.getByRole("button", { name: "Try again", exact: true }).tap();
    await expect(
      dialog.getByRole("radio", { name: "Mara", exact: true }),
    ).toBeVisible();
  });
});

test("Security events scroll appends append-only offset 50, virtualizes above 100, and clears rows on 403 across filters", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await mockSecurityEvents(page);
  state.events = Array.from({ length: 170 }, (_, index) =>
    securityEvent(index, {
      occurred_at: new Date(
        Date.UTC(2026, 9, 6, 12, 0) - index * 60_000,
      ).toISOString(),
      outcome: index === 0 ? "failure" : "success",
    }),
  );
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  const rows = eventRows(page).locator("li[data-index]");
  await expect(rows).toHaveCount(50);
  await expect(feed(page)).toContainText("170 events");

  // Warm a second filter before testing continuation refusal.
  await chooseOutcome(page, "Failure");
  await expect(rows).toHaveCount(1);
  await controls(page)
    .getByRole("button", { name: "Remove filter: Outcome", exact: true })
    .click();
  await expect(rows).toHaveCount(50);

  const scroller = feed(page).locator(".manage-scroll");
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(rows).toHaveCount(100);
  expect(
    state.reads.some(
      (query) => query.get("limit") === "50" && query.get("offset") === "50",
    ),
  ).toBe(true);

  // Load page 3 via keyboard so loaded count passes 100 and virtualizes DOM rows.
  const loadMore = feed(page).getByRole("button", {
    name: "Load more",
    exact: true,
  });
  await loadMore.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => rows.count()).toBeLessThan(40);
  // Focus lands on the newly drawn row button (index 100), not body or footer.
  await expect(
    eventRows(page).locator(`li[data-index="100"] button`),
  ).toBeFocused();
  expect(
    state.reads.some(
      (query) => query.get("limit") === "50" && query.get("offset") === "100",
    ),
  ).toBe(true);

  let denyMore = true;
  await page.route(/\/api\/security-events(?:\?|$)/, async (route) => {
    if (denyMore)
      return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
    await route.fallback();
  });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(feed(page).getByRole("alert")).toContainText(
    "Only administrators",
  );
  await expect(eventRows(page)).toHaveCount(0);

  // Revisiting the warmed filter still stays refused until explicit Try again.
  await chooseOutcome(page, "Failure");
  await expect(eventRows(page)).toHaveCount(0);
  denyMore = false;
  await feed(page)
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  await expect(rows).toHaveCount(1);
});

test("Security events Refresh after page 2 puts a new server event first", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await mockSecurityEvents(page);
  state.events = Array.from({ length: 60 }, (_, index) =>
    securityEvent(index, {
      occurred_at: new Date(
        Date.UTC(2026, 9, 6, 12, 0) - index * 60_000,
      ).toISOString(),
      outcome: "success",
      metadata: { ip_address: `198.51.100.${index + 1}` },
    }),
  );
  await page.goto("/manage?view=audit&audit=security-events");
  await expect(feed(page)).toBeVisible();
  const rows = eventRows(page).locator("li[data-index]");
  await expect(rows).toHaveCount(50);
  const scroller = feed(page).locator(".manage-scroll");
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(rows).toHaveCount(60);
  state.events.unshift(
    securityEvent(999, {
      occurred_at: new Date(Date.UTC(2026, 9, 6, 12, 5)).toISOString(),
      outcome: "success",
      metadata: { ip_address: "203.0.113.99" },
    }),
  );
  await controls(page)
    .getByRole("button", { name: "Refresh security events", exact: true })
    .click();
  await expect(rows.first()).toContainText("203.0.113.99");
});
