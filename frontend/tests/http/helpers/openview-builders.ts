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
