import { expect, test, type Page } from "./helpers/test";
import {
  calculatedFieldIds,
  installCalculatedFieldsApi,
} from "./helpers/openview-calculated-fields-api";

// docs/specs/automations-builder-ux.md UX-1, UX-3, UX-8, UX-10 for the
// Connection (link) builder: pick the other module, pick one of three pictures
// drawn with the real module names, Save waits for both, and the link is stored
// on the module that holds the "many".

const url = `/openview?section=views&module=${calculatedFieldIds.module}&view=${calculatedFieldIds.view}&tab=automations`;

async function openBuilder(page: Page) {
  const api = await installCalculatedFieldsApi(page, {
    includeReceivable: true,
    plainBuilder: true,
  });
  await page.goto(url);
  await page.getByRole("button", { name: "Add connection" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New connection on Paylist",
  });
  await expect(dialog).toBeVisible();
  return { api, dialog };
}

test("UX-1 first screen shows at most seven controls and no Save bar", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await expect(
    dialog.getByRole("radio", { name: "One to many" }),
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
    dialog.getByRole("button", { name: "Add connection" }),
  ).toHaveCount(0);
});

test("UX-3 UX-8 a picture with a module saves a nameless link on the opened module", async ({
  page,
}) => {
  const { api, dialog } = await openBuilder(page);
  await dialog
    .getByRole("combobox", { name: "Connect to" })
    .selectOption(calculatedFieldIds.receivableModule);
  await dialog.getByRole("radio", { name: "One to many" }).click();
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveAttribute(
    "placeholder",
    "Receivable",
  );
  await dialog
    .getByRole("button", { name: "Add connection", exact: true })
    .click();

  await expect(
    page.getByRole("dialog", { name: "Connection added", exact: true }),
  ).toBeVisible();
  expect(api.state.linkCreates).toEqual([
    {
      moduleId: calculatedFieldIds.module,
      name: "Receivable",
      target_module_id: calculatedFieldIds.receivableModule,
      multiple_targets: false,
      multiple_sources: true,
    },
  ]);
});

test("UX-8 switching the side that has one stores the link on the other module", async ({
  page,
}) => {
  const { api, dialog } = await openBuilder(page);
  await dialog
    .getByRole("combobox", { name: "Connect to" })
    .selectOption(calculatedFieldIds.receivableModule);
  await dialog.getByRole("radio", { name: "One to many" }).click();
  await dialog
    .getByRole("button", { name: "Switch which side has one" })
    .click();
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveAttribute(
    "placeholder",
    "Paylist",
  );
  await dialog
    .getByRole("button", { name: "Add connection", exact: true })
    .click();

  const added = page.getByRole("dialog", {
    name: "Connection added",
    exact: true,
  });
  await expect(added).toBeVisible();
  await expect(
    added.getByRole("button", { name: /Add a total on/ }),
  ).toHaveCount(0);
  expect(api.state.linkCreates).toEqual([
    {
      moduleId: calculatedFieldIds.receivableModule,
      name: "Paylist",
      target_module_id: calculatedFieldIds.module,
      multiple_targets: false,
      multiple_sources: true,
    },
  ]);
});

test("UX-10 the Advanced switch shows the full form with the same choice", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await dialog
    .getByRole("combobox", { name: "Connect to" })
    .selectOption(calculatedFieldIds.receivableModule);
  await dialog.getByRole("radio", { name: "One to one" }).click();
  await dialog.getByRole("switch", { name: "Advanced" }).click();

  await expect(
    dialog.getByRole("radio", { name: "one Receivable record" }),
  ).toBeChecked();
  await expect(
    dialog.getByRole("radio", { name: "one Paylist record" }),
  ).toBeChecked();

  await dialog.getByRole("switch", { name: "Advanced" }).click();
  await expect(dialog.getByRole("radio", { name: "One to one" })).toBeChecked();
});
