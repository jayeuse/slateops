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
