import { expect, test, type Page } from "./helpers/test";
import {
  calculatedFieldIds,
  installCalculatedFieldsApi,
} from "./helpers/openview-calculated-fields-api";

// docs/specs/automations-builder-ux.md UX-1..UX-4, UX-9, UX-10 for the
// Calculation builder: a choose-first screen, a Start-with block that takes
// fields by pointing at the sample record, Save off until the formula is
// complete, and a closed "More options" section that holds Write.

const url = `/openview?section=views&module=${calculatedFieldIds.module}&view=${calculatedFieldIds.view}`;

async function openBuilder(page: Page) {
  const api = await installCalculatedFieldsApi(page);
  await page.goto(url);
  await page.getByRole("button", { name: "Add calculation" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New calculation for everyone on Paylist",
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
    dialog.getByRole("button", { name: "Add calculation" }),
  ).toHaveCount(0);
});

test("UX-2 UX-3 a card fills the blocks and saves a nameless calculation with its words as the name", async ({
  page,
}) => {
  const { api, dialog } = await openBuilder(page);
  await dialog
    .getByRole("button", { name: /Take one field from another/ })
    .click();

  await expect(
    dialog.getByRole("region", { name: "Start with" }),
  ).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Result" })).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Change field Salary (First)" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Change field Tax (Step 1)" }),
  ).toBeVisible();
  await expect(dialog.getByLabel("Step 1 operator")).toHaveValue("-");
  await expect(dialog.getByText("Example: Lina Ford → 17750")).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveAttribute(
    "placeholder",
    "Salary minus Tax",
  );

  const save = dialog.getByRole("button", { name: "Add calculation" });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(dialog).toBeHidden();
  expect(api.state.creates).toEqual([
    { name: "Salary minus Tax", expression: "({Salary} - {Tax})" },
  ]);
});

test("UX-4 UX-5 a blank calculation takes fields by pointing at the sample record and Save waits for both", async ({
  page,
}) => {
  const { api, dialog } = await openBuilder(page);
  await dialog.getByRole("button", { name: /Start blank/ }).click();
  const save = dialog.getByRole("button", { name: "Add calculation" });
  await expect(save).toBeDisabled();
  await expect(
    dialog.getByText("Finish the steps to see the result."),
  ).toBeVisible();

  const record = dialog.getByRole("region", { name: "Sample record" });
  await dialog.getByRole("button", { name: "Pick a field (First)" }).click();
  await expect(record.getByText("Choose the field to use.")).toBeVisible();
  // Text fields are not numbers, so they cannot be picked.
  await expect(record.getByRole("button", { name: /^Employee,/ })).toHaveCount(
    0,
  );
  await record.getByRole("button", { name: /^Salary,/ }).click();
  await expect(save).toBeDisabled();

  await dialog.getByRole("button", { name: "Pick a field (Step 1)" }).click();
  await record.getByRole("button", { name: /^Tax,/ }).click();
  await expect(save).toBeEnabled();

  await dialog.getByRole("textbox", { name: "Name" }).fill("Take-home pay");
  await save.click();
  await expect(dialog).toBeHidden();
  expect(api.state.creates).toEqual([
    { name: "Take-home pay", expression: "({Salary} - {Tax})" },
  ]);
});

test("UX-9 Write sits under More options and keeps the draft both ways", async ({
  page,
}) => {
  const { api, dialog } = await openBuilder(page);
  await dialog
    .getByRole("button", { name: /Take one field from another/ })
    .click();

  // Closed by default: Write is not on the first screen.
  const more = dialog.getByRole("button", { name: "More options" });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(dialog.getByRole("button", { name: "Write" })).toBeHidden();
  await more.click();
  await dialog.getByRole("button", { name: "Write" }).click();

  const expression = dialog.getByRole("textbox", { name: "Expression" });
  await expect(expression).toHaveValue("({Salary} - {Tax})");

  // A formula Build cannot show disables Build and keeps the text.
  await expression.fill("{Salary} + {Tax} * 2");
  await expect(
    dialog.getByText(
      "Build can't show this formula: It mixes operators in a way the builder cannot show.",
    ),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Build" })).toBeDisabled();
  await expect(expression).toHaveValue("{Salary} + {Tax} * 2");

  // A buildable formula goes back to the plain builder and saves from there.
  await expression.fill("({Salary} - {Tax})");
  await dialog.getByRole("button", { name: "Build" }).click();
  await expect(
    dialog.getByRole("button", { name: "Change field Salary (First)" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Add calculation" }).click();
  await expect(dialog).toBeHidden();
  expect(api.state.creates).toEqual([
    { name: "Salary minus Tax", expression: "({Salary} - {Tax})" },
  ]);
});

test("UX-10 Start over returns to the cards with a clean draft, so the type can change", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await dialog
    .getByRole("button", { name: /Take one field from another/ })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Change field Salary (First)" }),
  ).toBeVisible();

  await dialog.getByRole("button", { name: "Start over" }).click();
  await expect(
    dialog.getByRole("button", { name: /Take one field from another/ }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Add calculation" }),
  ).toHaveCount(0);

  await dialog.getByRole("button", { name: /Start blank/ }).click();
  await expect(
    dialog.getByRole("button", { name: "Pick a field (First)" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Add calculation" }),
  ).toBeDisabled();
});
