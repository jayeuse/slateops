import { expect, test } from "./helpers/test";
import { guardIds, installGuardsApi } from "./helpers/openview-guards-api";

// docs/specs/automations-builder-ux.md UX-1..UX-4, UX-6, UX-9 for the guard
// ("Check") builder: a choose-first screen with at most seven controls, empty
// blocks that guide and keep Save off, pick-by-pointing on a sample record,
// and the Advanced switch that brings the full form back.

const url = `/openview?section=views&module=${guardIds.module}&view=${guardIds.view}&tab=automations`;

async function openBuilder(page: import("@playwright/test").Page) {
  const api = await installGuardsApi(page, {
    edition: "office",
    initialGuards: [],
    plainBuilder: true,
  });
  await page.goto(url);
  await page.getByRole("button", { name: "Add guard" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New guard for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();
  return { api, dialog };
}

test("UX-1 first screen shows at most seven controls and no Save bar", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await expect(
    dialog.getByRole("button", { name: /Limit a number/ }),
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
  await expect(dialog.getByRole("button", { name: "Add guard" })).toHaveCount(
    0,
  );
  await expect(
    dialog.getByRole("button", { name: "Start blank" }),
  ).toBeVisible();
});

test("UX-2 UX-3 UX-4 a card fills real fields, Save waits for a value and a message", async ({
  page,
}) => {
  const { api, dialog } = await openBuilder(page);
  await dialog.getByRole("button", { name: /Limit a number/ }).click();

  const save = dialog.getByRole("button", { name: "Add guard" });
  await expect(save).toBeDisabled();
  await expect(dialog.getByRole("region", { name: "If" })).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Then" })).toBeVisible();

  await expect(dialog.getByLabel("Message people see")).not.toHaveValue("");
  await dialog.getByLabel("Message people see").fill("");
  await dialog.getByRole("spinbutton", { name: "Value" }).fill("6000");
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Message people see").fill("Too high");
  await expect(save).toBeEnabled();

  await save.click();
  await expect(dialog).toBeHidden();
  expect(api.state.guardCreates).toHaveLength(1);
  const body = api.state.guardCreates[0] as Record<string, unknown>;
  expect(body.severity).toBe("refuse");
  expect(body.message).toBe("Too high");
  expect(String(body.name)).toContain("is greater than");
});

test("UX-3 UX-6 start blank, point at a field, then see the check on the record", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await dialog.getByRole("button", { name: "Start blank" }).click();

  const record = dialog.getByRole("region", { name: "Sample record" });
  await expect(record.getByText("Choose the field to check.")).toBeVisible();
  await record.getByRole("button", { name: /^Salary,/ }).click();
  await expect(
    dialog.getByRole("button", { name: "Change field: Salary" }),
  ).toBeVisible();

  await dialog.getByLabel("Comparison").selectOption(">");
  await dialog.getByRole("spinbutton", { name: "Value" }).fill("5000");
  await dialog.getByLabel("Message people see").fill("Salary is too high");

  await expect(record.getByText("This save would be stopped:")).toBeVisible();
  await expect(record.getByText("Salary is too high")).toBeVisible();

  await record.getByRole("button", { name: "A record that passes" }).click();
  await expect(
    record.getByText("Nothing happens. This record saves normally."),
  ).toBeVisible();
});

test("UX-9 the Advanced switch opens the full form and is remembered", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await dialog.getByRole("switch", { name: "Advanced" }).click();
  await expect(dialog.getByLabel("Name")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Add guard" })).toBeVisible();

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Add guard" }).click();
  const again = page.getByRole("dialog", {
    name: "New guard for everyone on Paylist",
  });
  await expect(again.getByLabel("Name")).toBeVisible();
});
