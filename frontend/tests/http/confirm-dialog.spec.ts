import type { Page } from "@playwright/test";

import { fixtureBundle } from "./helpers/fixture-bundle";
import { expect, test } from "./helpers/test";

// The one owner of the Confirmation Rules (DESIGN.md). Screens test their own
// words and requests; the shared behavior of the modal is tested here.

async function openConfirm(page: Page) {
  // The fixture has no Tailwind; a button hides its other label with this class.
  await page.setContent(
    '<style>.invisible{visibility:hidden}</style><div id="fixture"></div>',
  );
  await page.addScriptTag({
    content: await fixtureBundle("confirm-dialog-fixture.tsx"),
  });
  await page.getByRole("button", { name: "Open", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete group?" });
  await expect(dialog).toBeVisible();
  return {
    dialog,
    cancel: dialog.getByRole("button", { name: "Cancel", exact: true }),
    close: dialog.getByRole("button", { name: "Close dialog", exact: true }),
    log: page.locator("output"),
    // The page behind a modal is inert, so the state is set by a script.
    hold: (state: string) =>
      page
        .locator(`[data-hold="${state}"]`)
        .evaluate((button: HTMLButtonElement) => button.click()),
  };
}

test("a confirmation offers the safe button first and gives focus back", async ({
  page,
}) => {
  const { dialog, cancel, log } = await openConfirm(page);
  await expect(dialog).toHaveAccessibleDescription("Night crew is deleted.");
  await expect(cancel).toBeFocused();
  const buttons = dialog.getByRole("button");
  await expect(buttons).toHaveCount(3);
  await expect(buttons.nth(0)).toHaveAccessibleName("Cancel");
  await expect(buttons.nth(1)).toHaveAccessibleName("Delete group");
  await expect(buttons.nth(2)).toHaveAccessibleName("Close dialog");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(log).toHaveText("cancel");
  await expect(
    page.getByRole("button", { name: "Open", exact: true }),
  ).toBeFocused();
});

test("nothing closes or repeats a confirmation while its action runs", async ({
  page,
}) => {
  const { dialog, cancel, close, log, hold } = await openConfirm(page);
  // Keyboard, because the fixture has no layout for a pointer to hit.
  await dialog
    .getByRole("button", { name: "Delete group", exact: true })
    .press("Enter");
  await expect(log).toHaveText("confirm");
  await hold("pending");
  await expect(cancel).toBeDisabled();
  await expect(close).toBeDisabled();
  const running = dialog.getByRole("button", { name: "Deleting…" });
  await running.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(log).toHaveText("confirm");
});

test("another change locks a confirmation and says why its action waits", async ({
  page,
}) => {
  const { dialog, cancel, close, hold } = await openConfirm(page);
  const action = dialog.getByRole("button", {
    name: "Delete group",
    exact: true,
  });
  await hold("other change");
  await expect(cancel).toBeDisabled();
  await expect(close).toBeDisabled();
  await expect(action).toHaveAccessibleDescription(
    "Wait for the change to finish.",
  );
  // A missing answer blocks only the action.
  await hold("reason");
  await expect(action).toHaveAccessibleDescription("Choose a new owner first.");
  await expect(cancel).toBeEnabled();
  await expect(close).toBeEnabled();
});

test("a failed action keeps the confirmation open with its reason", async ({
  page,
}) => {
  const { dialog, cancel, hold } = await openConfirm(page);
  await hold("error");
  await expect(dialog.getByRole("alert")).toContainText("Not deleted.");
  await expect(dialog.getByRole("alert")).toContainText("2e1a0b2c");
  await expect(cancel).toBeEnabled();
});

test("children that render nothing still leave initial focus on Cancel", async ({
  page,
}) => {
  await page.setContent(
    '<style>.invisible{visibility:hidden}</style><div id="fixture"></div>',
  );
  await page.addScriptTag({
    content: await fixtureBundle("confirm-dialog-fixture.tsx"),
  });
  for (const kind of ["false", "null", "undefined"] as const) {
    await page
      .locator(`[data-child="${kind}"]`)
      .evaluate((button: HTMLButtonElement) => button.click());
    await page.getByRole("button", { name: "Open", exact: true }).click();
    const dialog = page.getByRole("alertdialog", { name: "Delete group?" });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Cancel", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
});
