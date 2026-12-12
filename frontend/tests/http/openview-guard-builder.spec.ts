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

test("UX-9 going back to the plain builder keeps what was typed in the full form", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await dialog.getByRole("switch", { name: "Advanced" }).click();
  await dialog.getByLabel("Name").fill("Kept name");
  await dialog.getByLabel("Message").fill("Kept message");
  await dialog.getByRole("switch", { name: "Advanced" }).click();
  await expect(dialog.getByLabel("Message people see")).toHaveValue(
    "Kept message",
  );
  await expect(
    dialog.getByRole("button", { name: /Limit a number/ }),
  ).toHaveCount(0);
});

test("UX-6 a select field shows option names on the sample, not ids", async ({
  page,
}) => {
  const api = await installGuardsApi(page, {
    edition: "office",
    initialGuards: [],
    includeStatusPathFields: true,
    plainBuilder: true,
  });
  void api;
  await page.goto(url);
  await page.getByRole("button", { name: "Add guard" }).click();
  const dialog = page.getByRole("dialog", { name: /New guard/ });
  await dialog.getByRole("button", { name: "Start blank" }).click();
  const record = dialog.getByRole("region", { name: "Sample record" });
  await record.getByRole("button", { name: /^Status,/ }).click();
  await dialog.getByLabel("Value").selectOption({ label: "Approved" });
  await dialog.getByLabel("Message people see").fill("Already approved");

  await record.getByRole("button", { name: "A record it stops" }).click();
  await expect(record.getByText("Approved", { exact: true })).toBeVisible();
  await record.getByRole("button", { name: "A record that passes" }).click();
  await expect(record.getByText("Approved", { exact: true })).toHaveCount(0);
  await expect(record.getByText(/\(other\)/)).toHaveCount(0);
});

test("UX-10 editing a plain check keeps its name, match and switch; a two-condition check opens the full form", async ({
  page,
}) => {
  const { makeSeededGuard } = await import("./helpers/openview-guards-api");
  const api = await installGuardsApi(page, {
    edition: "office",
    plainBuilder: true,
    initialGuards: [
      makeSeededGuard(),
      makeSeededGuard({
        id: "00000000-0000-4000-8000-000000000d09",
        name: "Two checks",
        conditions: [
          {
            left: `{f:${guardIds.tax}}`,
            operator: ">",
            right: { literal: 6000 },
          },
          {
            left: `{f:${guardIds.tax}}`,
            operator: "<",
            right: { literal: 9000 },
          },
        ],
      }),
    ],
  });
  await page.goto(url);
  const list = page.getByRole("list", { name: "Paylist guards" });

  await list.getByRole("button", { name: "Edit Tax limit" }).click();
  const plain = page.getByRole("dialog", { name: /Edit Tax limit/ });
  await expect(plain.getByRole("region", { name: "If" })).toBeVisible();
  await plain.getByRole("spinbutton", { name: "Value" }).fill("7000");
  await plain.getByRole("button", { name: "Save changes" }).click();
  await expect(plain).toBeHidden();
  expect(api.state.guardPatches).toHaveLength(1);
  const patch = api.state.guardPatches[0] as Record<string, unknown>;
  expect(patch.name).toBe("Tax limit");
  expect(patch.match).toBe("all");
  expect(patch.enabled).toBe(true);

  await list.getByRole("button", { name: "Edit Two checks" }).click();
  const full = page.getByRole("dialog", { name: /Edit Two checks/ });
  await expect(full.getByLabel("Name")).toBeVisible();
  await expect(
    full.getByText("This check uses options the plain view cannot show."),
  ).toBeVisible();
});

test("UX-10 Start over returns to the cards, and a card works again afterwards", async ({
  page,
}) => {
  const { dialog } = await openBuilder(page);
  await dialog.getByRole("button", { name: /Limit a number/ }).click();
  await expect(dialog.getByRole("region", { name: "If" })).toBeVisible();

  await dialog.getByRole("button", { name: "Start over" }).click();
  await expect(
    dialog.getByRole("button", { name: /Limit a number/ }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Add guard" })).toHaveCount(
    0,
  );

  await dialog.getByRole("button", { name: /Limit a number/ }).click();
  await expect(dialog.getByRole("region", { name: "If" })).toBeVisible();
});
