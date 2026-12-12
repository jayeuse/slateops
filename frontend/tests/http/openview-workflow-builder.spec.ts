import { expect, test } from "./helpers/test";
import { installRulesApi, ruleIds } from "./helpers/openview-rules-api";

// docs/specs/automations-builder-ux.md UX-1..UX-4, UX-9, UX-10 for the
// Workflow (rule) builder: a choose-first screen, When / If / Then blocks beside
// a sample record, Save off until the workflow is complete, and the Advanced
// switch that brings back the full form.

const url = `/openview?section=views&module=${ruleIds.module}&view=${ruleIds.view}&tab=automations`;

async function openBuilder(page: import("@playwright/test").Page) {
  const api = await installRulesApi(page, {
    edition: "office",
    initialRules: [],
    plainBuilder: true,
  });
  await page.goto(url);
  await page
    .getByRole("region", { name: "Workflows" })
    .getByRole("button", { name: "Add workflow" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "New workflow for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();
  return { api, dialog };
}

test("UX-1 first screen shows at most seven controls and no Save bar", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await expect(
    dialog.getByRole("button", { name: /Start blank/ }),
  ).toBeVisible();
  const count = await dialog.evaluate((root) => {
    const selector =
      "button, a[href], input, select, textarea, [role='switch'], [role='radio'], [role='checkbox']";
    return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
      (el) => {
        if (el.closest("[aria-hidden='true']")) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      },
    ).length;
  });
  expect(count).toBeLessThanOrEqual(7);
  await expect(
    dialog.getByRole("button", { name: "Add workflow" }),
  ).toHaveCount(0);
});

test("UX-2 UX-3 a card fills the blocks, Save waits for who to tell, then saves a nameless workflow", async ({
  page,
}) => {
  const { api, dialog } = await openBuilder(page);
  await dialog
    .getByRole("button", { name: /Notify a person when a record is created/ })
    .click();

  await expect(dialog.getByRole("region", { name: "When" })).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Then" })).toBeVisible();
  const save = dialog.getByRole("button", { name: "Add workflow" });
  await expect(save).toBeDisabled();

  const notify = dialog.getByRole("group", { name: "Action 1: Notify people" });
  await notify.getByRole("checkbox", { name: "Manager" }).check();
  await notify.getByLabel("Message").fill("Created {Employee}");
  await expect(save).toBeEnabled();

  await save.click();
  await expect(dialog).toBeHidden();
  expect(api.ruleState.ruleCreates).toHaveLength(1);
  const body = api.ruleState.ruleCreates[0] as Record<string, unknown>;
  expect(String(body.name)).toContain("Paylist");
  expect(body.when_kind).toBe("record-created");
});

test("UX-3 UX-4 start blank, choose a field that changes by pointing at the record", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await dialog.getByRole("button", { name: "Start blank" }).click();
  const record = dialog.getByRole("region", { name: "Sample record" });

  await dialog
    .getByRole("combobox", { name: "When" })
    .selectOption("field-changed");
  await dialog.getByRole("button", { name: "Pick a field" }).click();
  await expect(record.getByText("Choose the field to watch.")).toBeVisible();
  await record.getByRole("button", { name: /^Salary,/ }).click();
  await expect(
    dialog.getByRole("button", { name: "Change field: Salary" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Add workflow" }),
  ).toBeDisabled();
});

test("UX-9 conditions sit behind Only if and More options holds the name", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await dialog.getByRole("button", { name: "Start blank" }).click();
  await expect(dialog.getByText("Every time")).toBeVisible();
  await dialog.getByRole("button", { name: "Only if…" }).click();
  await expect(
    dialog.getByRole("group", { name: "Condition 1" }),
  ).toBeVisible();
  await expect(dialog.getByLabel("Name")).toHaveCount(0);
  await dialog.getByRole("button", { name: "More options" }).click();
  await expect(dialog.getByLabel("Name")).toBeVisible();
});

test("UX-10 the Advanced switch opens the full form, keeps the draft and is remembered", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await dialog.getByRole("switch", { name: "Advanced" }).click();
  await expect(dialog.getByLabel("Name")).toBeVisible();
  await dialog.getByLabel("Name").fill("Kept name");
  await dialog.getByRole("switch", { name: "Advanced" }).click();
  await expect(dialog.getByRole("region", { name: "When" })).toBeVisible();
  await dialog.getByRole("switch", { name: "Advanced" }).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(dialog).toBeHidden();
  await page
    .getByRole("region", { name: "Workflows" })
    .getByRole("button", { name: "Add workflow" })
    .click();
  await expect(
    page
      .getByRole("dialog", { name: "New workflow for everyone on Paylist" })
      .getByLabel("Name"),
  ).toBeVisible();
});

test("UX-10 Start over returns to the cards, and a card works again afterwards", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await dialog
    .getByRole("button", { name: /Notify a person when a record is created/ })
    .click();
  await expect(dialog.getByRole("region", { name: "When" })).toBeVisible();

  await dialog.getByRole("button", { name: "Start over" }).click();
  await expect(
    dialog.getByRole("button", {
      name: /Notify a person when a record is created/,
    }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Add workflow" }),
  ).toHaveCount(0);

  await dialog
    .getByRole("button", { name: /Notify a person when a record is created/ })
    .click();
  await expect(dialog.getByRole("region", { name: "When" })).toBeVisible();
});
