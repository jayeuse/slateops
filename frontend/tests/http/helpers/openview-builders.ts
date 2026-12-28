import type { Locator } from "@playwright/test";

/** Opens "More options" if it is closed, then switches a Calculation to Write. */
export async function switchToWrite(dialog: Locator) {
  const more = dialog.getByRole("button", { name: "More options" });
  await more.waitFor();
  if ((await more.getAttribute("aria-expanded")) === "false") {
    await more.click();
  }
  await dialog.getByRole("button", { name: "Write" }).click();
}

/** Opens a builder's "More options" section if it is closed. */
export async function openMoreOptions(dialog: Locator) {
  const more = dialog.getByRole("button", { name: "More options" });
  await more.waitFor();
  if ((await more.getAttribute("aria-expanded")) === "false") {
    await more.click();
  }
}

/** Fills a new "limit" check in the plain Check builder, starting blank. */
export async function fillLimitCheck(
  dialog: Locator,
  check: {
    field: RegExp;
    operator: string;
    value: string;
    message: string;
    name?: string;
    warnOnly?: boolean;
  },
) {
  await dialog.getByRole("button", { name: "Start blank" }).click();
  await dialog
    .getByRole("region", { name: "Sample record" })
    .getByRole("button", { name: check.field })
    .click();
  await dialog.getByLabel("Comparison").selectOption(check.operator);
  await dialog.getByRole("spinbutton", { name: "Value" }).fill(check.value);
  if (check.warnOnly) {
    await dialog.getByRole("radio", { name: "Just warn" }).click();
  }
  await dialog.getByLabel("Message people see").fill(check.message);
  if (check.name) {
    await openMoreOptions(dialog);
    await dialog.getByLabel("Name", { exact: true }).fill(check.name);
  }
}

/** Gives a workflow a name; the Name box sits under "More options". */
export async function nameWorkflow(dialog: Locator, name: string) {
  await openMoreOptions(dialog);
  await dialog.getByLabel("Name", { exact: true }).fill(name);
}

/** Starts a workflow from the card with this label. */
export async function startWorkflowFromCard(dialog: Locator, label: string) {
  await dialog.getByRole("button", { name: new RegExp(`^${label}`) }).click();
}

/** Picks what starts a workflow ("field-changed", "date-reached", …). */
export async function chooseWhen(dialog: Locator, kind: string) {
  await dialog.locator('select[aria-label="When"]').selectOption(kind);
}

/** Points the When block at a field of the sample record. */
export async function pickWhenField(dialog: Locator, fieldName: string) {
  await dialog
    .getByRole("button", { name: /^(Any field|Pick a field|Change field)/ })
    .click();
  await dialog
    .getByRole("region", { name: "Sample record" })
    .getByRole("button", { name: new RegExp(`^${fieldName},`) })
    .click();
}

/** Starts blank with a "Set a field" action as action 1 (the old default). */
export async function startBlankWithSetField(dialog: Locator) {
  await dialog.getByRole("button", { name: "Start blank" }).click();
  await dialog.getByRole("button", { name: "Add action" }).click();
  await dialog.page().getByRole("menuitem", { name: "Set a field" }).click();
  await dialog
    .getByRole("group", { name: "Action 1: Notify people" })
    .getByRole("button", { name: "Remove action 1" })
    .click();
}

/** The controls that a person can see and use in a builder. */
export const visibleControls = (dialog: Locator) =>
  dialog.evaluate((root) => {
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
