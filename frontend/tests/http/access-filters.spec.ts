import {
  expect,
  expectNoHorizontalScroll,
  expectNoPageScroll,
  test,
  type Page,
} from "./helpers/test";
import { fixtureId, group, ids, mockAccessApi } from "./helpers/access-api";
import { settled } from "./helpers/layout";

// The Access filter rows are built on the shared FilterBar: search, pinned
// chips with blue active states and their own remove buttons, + Filter only
// when more filters exist, Clear all from two active things, and Sort.

const peopleControls = (page: Page) =>
  page.getByRole("region", { name: "Search people controls", exact: true });
const peopleTable = (page: Page) =>
  page.getByRole("table", { name: "People", exact: true });
const countOption = (name: string) =>
  new RegExp(
    `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll(" ", "\\s*")}$`,
  );

test("the Group chip searches inside its own list, applies at once, keeps the page still, and closes back to its chip", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/access?view=people");
  const table = peopleTable(page);
  await expect(table.locator("tbody tr")).toHaveCount(5);
  const before = await table.boundingBox();
  const tableY = async () => (await table.boundingBox())?.y;
  const initial = before?.y;
  const controls = peopleControls(page);

  const groupChip = controls.getByRole("button", {
    name: "Group: any",
    exact: true,
  });
  await groupChip.click();
  const dialog = page.getByRole("dialog", {
    name: "Group filter",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  // A popover over the table: nothing moves and the page stays still.
  expect((await table.boundingBox())?.y).toBe(before?.y);
  await expectNoPageScroll(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectNoPageScroll(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  const box = await dialog.boundingBox();
  expect((box?.x ?? -1) >= 0).toBe(true);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(1280);

  // Group searches inside its chip.
  const groupSearch = dialog.getByRole("searchbox", {
    name: "Search groups",
    exact: true,
  });
  await expect(page.getByRole("searchbox", { name: /filters$/ })).toHaveCount(
    0,
  );
  await expect(dialog.getByLabel("Status", { exact: true })).toHaveCount(0);
  // The chip's search field takes the slim 32 px size from 1280 px, read
  // once the popover has grown in.
  await settled(page);
  expect(Math.round((await groupSearch.boundingBox())?.height ?? 0)).toBe(32);
  await groupSearch.fill("fin");
  await expect(dialog.getByRole("radio", { name: /Inventory/ })).toHaveCount(0);
  await dialog.getByRole("radio", { name: /Finance readers/ }).click();
  // Choosing in the list applies the filter and keeps the chip open.
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`group=${ids.readers}`));
  await expect
    .poll(() => api.listReads.at(-1)?.get("group_id"))
    .toBe(ids.readers);
  await expect(table.locator("tbody tr")).toHaveCount(1);
  const activeGroup = controls.getByRole("button", {
    name: "Group: Finance readers",
    exact: true,
  });
  await expect(activeGroup).toHaveClass(/bg-action-tint/);
  await expect(
    controls.getByRole("button", {
      name: "Remove filter: Group",
      exact: true,
    }),
  ).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(activeGroup).toBeFocused();
  // Closing the popover leaves the table where it was.
  expect(await tableY()).toBe(initial);
  await expect(
    controls.getByRole("button", { name: "Filters", exact: true }),
  ).toHaveCount(0);

  await controls
    .getByRole("button", { name: "Remove filter: Group", exact: true })
    .click();
  await expect(
    controls.getByRole("button", { name: "Group: any", exact: true }),
  ).toBeVisible();
  // Clearing the filter leaves the table where it was.
  expect(await tableY()).toBe(initial);
});

test("the Status chip lists five counts and the rare statuses, and a rare status stays the active blue chip", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/access?view=people");
  const controls = peopleControls(page);
  await controls
    .getByRole("button", { name: "Status: all", exact: true })
    .click();
  const statusDialog = page.getByRole("dialog", {
    name: "Status filter",
    exact: true,
  });
  await expect(statusDialog).toBeVisible();
  for (const name of [
    "All 5",
    "Active 4",
    "Invited 1",
    "Ending soon 1",
    "Disabled 0",
  ])
    await expect(
      statusDialog.getByRole("radio", { name: countOption(name) }),
    ).toBeVisible();
  for (const name of ["Expired", "Deleted", "Everyone, including deleted"])
    await expect(
      statusDialog.getByRole("radio", { name, exact: true }),
    ).toBeVisible();
  await statusDialog
    .getByRole("radio", { name: "Deleted", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(statusDialog).toBeHidden();

  await expect(page).toHaveURL(/status=deleted/);
  await expect.poll(() => api.listReads.at(-1)?.get("deleted")).toBe("only");
  await expect(peopleTable(page).locator("tbody tr")).toHaveCount(1);
  await expect(peopleTable(page)).toContainText("Eli Tan");
  const activeStatus = controls.getByRole("button", {
    name: "Status: Deleted",
    exact: true,
  });
  await expect(activeStatus).toBeVisible();
  await expect(activeStatus).toHaveClass(/bg-action-tint/);
  await expect(
    controls.getByRole("button", {
      name: "Remove filter: Status",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    controls.getByRole("group", { name: "Status", exact: true }),
  ).toHaveCount(0);

  await activeStatus.click();
  await expect(
    statusDialog.getByRole("radio", { name: "Deleted", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await statusDialog.getByRole("radio", { name: countOption("All 5") }).click();
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/status=/);
  await expect(
    controls.getByRole("button", { name: "Status: all", exact: true }),
  ).toBeVisible();
});

test("an Overview link lands as active chips that each clear their own filter and survive a reload", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.monitoring.set(ids.rosa, {
    active_session_count: 1,
    mfa_verified_totp: false,
    mfa_observed_at: "2026-10-01T00:00:00Z",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/access?view=overview");
  await page
    .getByRole("link", {
      name: "Review: 1 administrator without two-step",
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(/role=admin/);
  await expect(page).toHaveURL(/mfa=without/);
  const controls = peopleControls(page);
  const roleChip = controls.getByRole("button", {
    name: "Role: Administrator",
    exact: true,
  });
  const twoStepChip = controls.getByRole("button", {
    name: "Two-step: Off (administrators)",
    exact: true,
  });
  await expect(roleChip).toHaveClass(/bg-action-tint/);
  // The two-step filter finds administrators only, and its chip says so.
  await expect(twoStepChip).toHaveClass(/bg-action-tint/);
  await expect(
    controls.getByRole("button", {
      name: "Remove filter: Two-step",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    controls.getByRole("button", { name: "Remove filter: Role", exact: true }),
  ).toBeVisible();

  await controls
    .getByRole("button", { name: "Remove filter: Two-step", exact: true })
    .click();
  await expect(page).not.toHaveURL(/mfa=/);
  await expect(page).toHaveURL(/role=admin/);
  await expect(twoStepChip).toHaveCount(0);
  await expect.poll(() => api.listReads.at(-1)?.get("mfa")).toBeNull();
  await page.reload();
  const reloaded = peopleControls(page);
  await expect(
    reloaded.getByRole("button", { name: "Role: Administrator", exact: true }),
  ).toHaveClass(/bg-action-tint/);
  await expect(
    reloaded.getByRole("button", { name: /^Two-step:/ }),
  ).toHaveCount(0);

  await reloaded
    .getByRole("searchbox", { name: "Search people", exact: true })
    .fill("ben");
  await reloaded
    .getByRole("button", { name: "Clear all", exact: true })
    .click();
  await expect(page).not.toHaveURL(/role=/);
  await expect(
    reloaded.getByRole("button", { name: "Role: any", exact: true }),
  ).toBeVisible();
  await expect(
    reloaded.getByRole("searchbox", { name: "Search people", exact: true }),
  ).toHaveValue("");
  await expect(peopleTable(page).locator("tbody tr")).toHaveCount(5);
  await expect(
    reloaded.getByRole("button", { name: "Clear all", exact: true }),
  ).toHaveCount(0);
});

test("status and role chips load active from the URL, status lists 5 counts, and X updates the URL", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/access?view=people&status=disabled&role=admin");
  const controls = peopleControls(page);
  const statusChip = controls.getByRole("button", {
    name: "Status: Disabled",
    exact: true,
  });
  const roleChip = controls.getByRole("button", {
    name: "Role: Administrator",
    exact: true,
  });
  await expect(statusChip).toBeVisible();
  await expect(roleChip).toBeVisible();
  await expect(statusChip).toHaveClass(/bg-action-tint/);
  await expect(roleChip).toHaveClass(/bg-action-tint/);
  await expect(
    controls.getByRole("button", {
      name: "Remove filter: Status",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    controls.getByRole("button", { name: "Remove filter: Role", exact: true }),
  ).toBeVisible();

  await statusChip.click();
  const statusDialog = page.getByRole("dialog", {
    name: "Status filter",
    exact: true,
  });
  await expect(statusDialog).toBeVisible();
  for (const name of [
    "All 5",
    "Active 4",
    "Invited 1",
    "Ending soon 1",
    "Disabled 0",
  ])
    await expect(
      statusDialog.getByRole("radio", { name: countOption(name) }),
    ).toBeVisible();
  for (const name of ["Expired", "Deleted", "Everyone, including deleted"])
    await expect(
      statusDialog.getByRole("radio", { name, exact: true }),
    ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(statusDialog).toBeHidden();

  await controls
    .getByRole("button", { name: "Remove filter: Status", exact: true })
    .click();
  await expect(page).not.toHaveURL(/status=/);
  await expect(page).toHaveURL(/role=admin/);
  await controls
    .getByRole("button", { name: "Remove filter: Role", exact: true })
    .click();
  await expect(page).not.toHaveURL(/role=/);
});

test("Clear all shows only from two things to clear and clears search and chips but keeps Sort", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/access?view=people&sort=email");
  const controls = peopleControls(page);
  const clearAll = controls.getByRole("button", {
    name: "Clear all",
    exact: true,
  });
  await expect(clearAll).toHaveCount(0);
  await controls
    .getByRole("button", { name: "Role: any", exact: true })
    .click();
  const roleDialog = page.getByRole("dialog", {
    name: "Role filter",
    exact: true,
  });
  await roleDialog.getByRole("radio", { name: "Member", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(
    controls.getByRole("button", { name: "Role: Member", exact: true }),
  ).toBeVisible();
  await expect(clearAll).toHaveCount(0);
  await controls
    .getByRole("searchbox", { name: "Search people", exact: true })
    .fill("ben");
  await expect(clearAll).toBeVisible();
  await clearAll.click();
  await expect(clearAll).toHaveCount(0);
  await expect(
    controls.getByRole("button", { name: "Role: any", exact: true }),
  ).toBeVisible();
  await expect(
    controls.getByRole("searchbox", { name: "Search people", exact: true }),
  ).toHaveValue("");
  await expect(
    controls.getByRole("combobox", { name: "Sort", exact: true }),
  ).toHaveValue("email");
  await expect(page).toHaveURL(/sort=email/);
});

test("the People table stays still when a filter opens, closes, or clears", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/access?view=people");
  const controls = peopleControls(page);
  const table = peopleTable(page);
  await expect(table.locator("tbody tr").first()).toBeVisible();
  const tableY = async () => (await table.boundingBox())?.y;
  const initial = await tableY();
  const statusChip = controls.getByRole("button", {
    name: "Status: all",
    exact: true,
  });
  await statusChip.click();
  const dialog = page.getByRole("dialog", {
    name: "Status filter",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  expect(await tableY()).toBe(initial);
  await dialog.getByRole("radio", { name: countOption("Active 4") }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  const active = controls.getByRole("button", {
    name: "Status: Active",
    exact: true,
  });
  await expect(active).toBeVisible();
  expect(await tableY()).toBe(initial);
  await controls
    .getByRole("button", { name: "Remove filter: Status", exact: true })
    .click();
  await expect(statusChip).toBeVisible();
  expect(await tableY()).toBe(initial);
});

test("on a phone the People filter row keeps 44px controls, the first inactive chip, and no sideways scroll", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/access?view=people");
  const controls = peopleControls(page);
  const search = controls.getByRole("searchbox", {
    name: "Search people",
    exact: true,
  });
  const statusChip = controls.getByRole("button", {
    name: "Status: all",
    exact: true,
  });
  const addFilter = controls.getByRole("button", {
    name: "Filter",
    exact: true,
  });
  await expect(search).toBeVisible();
  await expect(statusChip).toBeVisible();
  await expect(
    controls.getByRole("button", { name: "Role: any", exact: true }),
  ).toHaveCount(0);
  await expect(
    controls.getByRole("button", { name: "Group: any", exact: true }),
  ).toHaveCount(0);
  const barBox = await controls.boundingBox();
  const searchBox = await search.boundingBox();
  expect(searchBox?.width ?? 0).toBeGreaterThanOrEqual(
    (barBox?.width ?? 0) - 2,
  );
  for (const control of [
    search,
    statusChip,
    addFilter,
    controls.getByRole("combobox", { name: "Sort", exact: true }),
  ])
    expect((await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
      44,
    );
  await expectNoHorizontalScroll(page);
  await addFilter.click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Role",
    "Group",
    "Department",
    "Two-step",
    "Activity",
  ]);
  await page.getByRole("menuitem", { name: "Role", exact: true }).click();
  const roleDialog = page.getByRole("dialog", {
    name: "Role filter",
    exact: true,
  });
  await expect(roleDialog).toBeVisible();
  expect(
    (
      await roleDialog
        .getByRole("radio", { name: "Member", exact: true })
        .boundingBox()
    )?.height ?? 0,
  ).toBeGreaterThanOrEqual(44);
  await roleDialog.getByRole("radio", { name: "Member", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(
    controls.getByRole("button", { name: "Role: Member", exact: true }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test("focus returns to the filter bar after unused chips close, reset, X, and Clear all at 1440px", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/access?view=people");
  const controls = peopleControls(page);
  const addFilter = controls.getByRole("button", {
    name: "Filter",
    exact: true,
  });
  // Escape on an unused extra chip returns focus to + Filter.
  await addFilter.click();
  await page.getByRole("menuitem", { name: "Department", exact: true }).click();
  const department = page.getByRole("dialog", {
    name: "Department filter",
    exact: true,
  });
  await expect(department).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(department).toBeHidden();
  await expect(addFilter).toBeFocused();
  // A click outside on an unused extra chip returns focus to + Filter.
  await addFilter.click();
  await page.getByRole("menuitem", { name: "Two-step", exact: true }).click();
  const twoStep = page.getByRole("dialog", {
    name: "Two-step filter",
    exact: true,
  });
  await expect(twoStep).toBeVisible();
  await page.getByRole("heading", { name: "People", exact: true }).click();
  await expect(twoStep).toBeHidden();
  await expect(addFilter).toBeFocused();
  // Setting an extra chip back to Any and closing it leaves the chip and
  // returns focus to + Filter.
  await addFilter.click();
  await page.getByRole("menuitem", { name: "Activity", exact: true }).click();
  const activity = page.getByRole("dialog", {
    name: "Activity filter",
    exact: true,
  });
  await activity
    .getByRole("radio", { name: "Inactive for", exact: true })
    .click();
  await activity.getByRole("radio", { name: "Any", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(activity).toBeHidden();
  await expect(addFilter).toBeFocused();
  // Escape on a pinned chip returns focus to that chip.
  const statusChip = controls.getByRole("button", {
    name: "Status: all",
    exact: true,
  });
  await statusChip.click();
  const statusDialog = page.getByRole("dialog", {
    name: "Status filter",
    exact: true,
  });
  await expect(statusDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(statusDialog).toBeHidden();
  await expect(statusChip).toBeFocused();
  // The X of a chip returns focus to + Filter.
  await statusChip.click();
  await statusDialog
    .getByRole("radio", { name: countOption("Invited 1") })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    controls.getByRole("button", { name: "Status: Invited", exact: true }),
  ).toBeVisible();
  await controls
    .getByRole("button", { name: "Remove filter: Status", exact: true })
    .click();
  await expect(addFilter).toBeFocused();
  // Clear all returns focus to + Filter.
  await controls
    .getByRole("button", { name: "Role: any", exact: true })
    .click();
  const roleDialog = page.getByRole("dialog", {
    name: "Role filter",
    exact: true,
  });
  await roleDialog.getByRole("radio", { name: "Member", exact: true }).click();
  await page.keyboard.press("Escape");
  await controls
    .getByRole("searchbox", { name: "Search people", exact: true })
    .fill("ben");
  await controls
    .getByRole("button", { name: "Clear all", exact: true })
    .click();
  await expect(addFilter).toBeFocused();
});

test("focus returns to + Filter at 390px after an overflow chip closes, resets, X, and Clear all", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/access?view=people");
  const controls = peopleControls(page);
  const addFilter = controls.getByRole("button", {
    name: "Filter",
    exact: true,
  });
  // Open Role from + Filter, choose a value, set it back to Any, and close:
  // the overflow chip leaves and focus returns to + Filter.
  await addFilter.click();
  await page.getByRole("menuitem", { name: "Role", exact: true }).click();
  let roleDialog = page.getByRole("dialog", {
    name: "Role filter",
    exact: true,
  });
  await roleDialog.getByRole("radio", { name: "Member", exact: true }).click();
  await expect(
    controls.getByRole("button", { name: "Role: Member", exact: true }),
  ).toBeVisible();
  await roleDialog
    .getByRole("radio", { name: "Any role", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(roleDialog).toBeHidden();
  await expect(addFilter).toBeFocused();
  // A click outside on an unused Group chip returns focus to + Filter.
  await addFilter.click();
  await page.getByRole("menuitem", { name: "Group", exact: true }).click();
  const groupDialog = page.getByRole("dialog", {
    name: "Group filter",
    exact: true,
  });
  await expect(groupDialog).toBeVisible();
  await page.getByRole("heading", { name: "People", exact: true }).click();
  await expect(groupDialog).toBeHidden();
  await expect(addFilter).toBeFocused();
  // The X of an active overflow chip returns focus to + Filter.
  await addFilter.click();
  await page.getByRole("menuitem", { name: "Role", exact: true }).click();
  roleDialog = page.getByRole("dialog", { name: "Role filter", exact: true });
  await roleDialog.getByRole("radio", { name: "Member", exact: true }).click();
  await page.keyboard.press("Escape");
  await controls
    .getByRole("button", { name: "Remove filter: Role", exact: true })
    .click();
  await expect(addFilter).toBeFocused();
  // Clear all returns focus to + Filter.
  await addFilter.click();
  await page.getByRole("menuitem", { name: "Role", exact: true }).click();
  roleDialog = page.getByRole("dialog", { name: "Role filter", exact: true });
  await roleDialog.getByRole("radio", { name: "Member", exact: true }).click();
  await page.keyboard.press("Escape");
  await controls
    .getByRole("searchbox", { name: "Search people", exact: true })
    .fill("ben");
  await controls
    .getByRole("button", { name: "Clear all", exact: true })
    .click();
  await expect(addFilter).toBeFocused();
});

test("a chip opened by keyboard moves focus into its popover first control", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/access?view=people");
  const controls = peopleControls(page);
  const statusChip = controls.getByRole("button", {
    name: "Status: all",
    exact: true,
  });
  await statusChip.focus();
  await page.keyboard.press("Enter");
  const statusDialog = page.getByRole("dialog", {
    name: "Status filter",
    exact: true,
  });
  await expect(statusDialog).toBeVisible();
  await expect(
    statusDialog.getByRole("radio", { name: countOption("All 5") }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(statusDialog).toBeHidden();
  const groupChip = controls.getByRole("button", {
    name: "Group: any",
    exact: true,
  });
  await groupChip.focus();
  await page.keyboard.press("Enter");
  const groupDialog = page.getByRole("dialog", {
    name: "Group filter",
    exact: true,
  });
  await expect(groupDialog).toBeVisible();
  await expect(
    groupDialog.getByRole("searchbox", {
      name: "Search groups",
      exact: true,
    }),
  ).toBeFocused();
});

test("scrolling inside the Group filter chip loads the second page of groups", async ({
  page,
}) => {
  const api = await mockAccessApi(page);
  api.groups.clear();
  for (let index = 0; index < 35; index += 1) {
    api.groups.set(
      fixtureId(9100 + index),
      group(
        fixtureId(9100 + index),
        `Filter Team ${String(index).padStart(2, "0")}`,
        [],
        [],
      ),
    );
  }
  const groupReads: URLSearchParams[] = [];
  api.on("GET", "/api/access/groups", (route) => {
    groupReads.push(new URL(route.request().url()).searchParams);
    return "next";
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/access?view=people");
  const controls = peopleControls(page);
  await controls
    .getByRole("button", { name: "Group: any", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Group filter",
    exact: true,
  });
  const options = dialog.locator('[data-filter-group="options"]');
  await expect(options.getByRole("radio")).toHaveCount(27);
  await options.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect.poll(() => options.getByRole("radio").count()).toBe(37);
  expect(
    groupReads.some(
      (query) => query.get("limit") === "25" && query.get("offset") === "25",
    ),
  ).toBe(true);
});

test("Group and Department searches reset when their chips close", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/access?view=people");
  const controls = peopleControls(page);
  await controls
    .getByRole("button", { name: "Group: any", exact: true })
    .click();
  let dialog = page.getByRole("dialog", {
    name: "Group filter",
    exact: true,
  });
  let search = dialog.getByRole("searchbox", {
    name: "Search groups",
    exact: true,
  });
  await search.fill("fin");
  await expect(
    dialog.getByRole("radio", { name: /Finance readers/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await controls
    .getByRole("button", { name: "Group: any", exact: true })
    .click();
  dialog = page.getByRole("dialog", { name: "Group filter", exact: true });
  await expect(
    dialog.getByRole("searchbox", { name: "Search groups", exact: true }),
  ).toHaveValue("");
  await expect(
    dialog.getByRole("radio", { name: "Any group", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await controls.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("menuitem", { name: "Department", exact: true }).click();
  dialog = page.getByRole("dialog", {
    name: "Department filter",
    exact: true,
  });
  search = dialog.getByRole("searchbox", {
    name: "Search departments",
    exact: true,
  });
  await search.fill("fin");
  await page.getByRole("heading", { name: "People", exact: true }).click();
  await expect(dialog).toBeHidden();
  await controls.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("menuitem", { name: "Department", exact: true }).click();
  dialog = page.getByRole("dialog", {
    name: "Department filter",
    exact: true,
  });
  await expect(
    dialog.getByRole("searchbox", { name: "Search departments", exact: true }),
  ).toHaveValue("");
  await expect(
    dialog.getByRole("radio", { name: "Any department", exact: true }),
  ).toBeVisible();
});

test("Status radio rows use one tab stop and arrow keys move focus without choosing", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/access?view=people");
  const controls = peopleControls(page);
  await controls
    .getByRole("button", { name: "Status: all", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Status filter",
    exact: true,
  });
  const all = dialog.getByRole("radio", { name: countOption("All 5") });
  const active = dialog.getByRole("radio", { name: countOption("Active 4") });
  await expect(all).toHaveAttribute("tabindex", "0");
  await expect(active).toHaveAttribute("tabindex", "-1");
  await all.focus();
  await page.keyboard.press("ArrowDown");
  await expect(active).toBeFocused();
  await expect(active).toHaveAttribute("tabindex", "0");
  await expect(all).toHaveAttribute("tabindex", "-1");
  await expect(all).toHaveAttribute("aria-checked", "true");
  await expect(active).toHaveAttribute("aria-checked", "false");
  await expect(page).not.toHaveURL(/status=/);
  await page.keyboard.press("End");
  await expect(
    dialog.getByRole("radio", {
      name: "Everyone, including deleted",
      exact: true,
    }),
  ).toBeFocused();
  await page.keyboard.press("Home");
  await expect(all).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await expect(page).toHaveURL(/status=active/);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await controls
    .getByRole("button", { name: "Group: any", exact: true })
    .click();
  const groupDialog = page.getByRole("dialog", {
    name: "Group filter",
    exact: true,
  });
  const groupSearch = groupDialog.getByRole("searchbox", {
    name: "Search groups",
    exact: true,
  });
  await groupSearch.focus();
  await page.keyboard.press("ArrowDown");
  const anyGroup = groupDialog.getByRole("radio", {
    name: "Any group",
    exact: true,
  });
  await expect(anyGroup).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    groupDialog.getByRole("radio", { name: "In no group", exact: true }),
  ).toBeFocused();
  await expect(anyGroup).toHaveAttribute("aria-checked", "true");
  await expect(page).not.toHaveURL(/group=/);
  await expect(
    groupDialog.getByRole("radio", { name: /Finance readers/ }),
  ).toBeVisible();
  const noGroup = groupDialog.getByRole("radio", {
    name: "In no group",
    exact: true,
  });
  await expect(groupDialog.locator('[role="radio"][tabindex="0"]')).toHaveCount(
    1,
  );
  await expect(noGroup).toHaveAttribute("tabindex", "0");
  await expect(
    groupDialog.getByRole("radio", { name: /Finance readers/ }),
  ).toHaveAttribute("tabindex", "-1");
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const)
  test(`all 8 Status rows fit inside the popover at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await mockAccessApi(page);
    await page.setViewportSize(viewport);
    await page.goto("/access?view=people");
    const controls = peopleControls(page);
    await controls
      .getByRole("button", { name: "Status: all", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Status filter",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    const rows = [
      dialog.getByRole("radio", { name: countOption("All 5") }),
      dialog.getByRole("radio", { name: countOption("Active 4") }),
      dialog.getByRole("radio", { name: countOption("Invited 1") }),
      dialog.getByRole("radio", { name: countOption("Ending soon 1") }),
      dialog.getByRole("radio", { name: countOption("Disabled 0") }),
      dialog.getByRole("radio", { name: "Expired", exact: true }),
      dialog.getByRole("radio", { name: "Deleted", exact: true }),
      dialog.getByRole("radio", {
        name: "Everyone, including deleted",
        exact: true,
      }),
    ];
    for (const row of rows) await expect(row).toBeVisible();
    const list = dialog.getByRole("radiogroup", {
      name: "Status",
      exact: true,
    });
    const metrics = await list.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight);
    const box = await dialog.boundingBox();
    const screen = page.viewportSize()!;
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
      screen.width + 0.5,
    );
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(
      screen.height + 0.5,
    );
    for (const row of rows) {
      const rowBox = await row.boundingBox();
      expect(rowBox?.y ?? -1).toBeGreaterThanOrEqual((box?.y ?? 0) - 0.5);
      expect((rowBox?.y ?? 0) + (rowBox?.height ?? 0)).toBeLessThanOrEqual(
        (box?.y ?? 0) + (box?.height ?? 0) + 0.5,
      );
    }
  });

test("the Status list scrolls when the screen is too short and reaches its last row", async ({
  page,
}) => {
  await mockAccessApi(page);
  await page.setViewportSize({ width: 390, height: 500 });
  await page.goto("/access?view=people");
  const controls = peopleControls(page);
  await controls
    .getByRole("button", { name: "Status: all", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Status filter",
    exact: true,
  });
  const list = dialog.getByRole("radiogroup", {
    name: "Status",
    exact: true,
  });
  const metrics = await list.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
  const last = dialog.getByRole("radio", {
    name: "Everyone, including deleted",
    exact: true,
  });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  const box = await dialog.boundingBox();
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390.5);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(500.5);
});
