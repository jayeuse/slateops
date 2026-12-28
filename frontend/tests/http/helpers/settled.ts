import { expect, type Locator, type Page } from "./test";

/**
 * Waits for an element's own enter transition: first its starting style goes,
 * then the transition that removal began runs out. A pointer press and its
 * release are separate events, so a target that moves between them loses the
 * click without an error, and Playwright checks only the press.
 */
async function entered(element: Locator): Promise<void> {
  await expect(element).not.toHaveAttribute("data-starting-style");
  await element.evaluate(async (node) => {
    await Promise.allSettled(node.getAnimations().map((item) => item.finished));
  });
}

/**
 * Returns a sheet once it has stopped sliding in. Playwright's stable check
 * can pass while the sheet waits offscreen before its slide starts, so a click
 * inside an unsettled sheet can miss a control that is already moving.
 */
export async function openedSheet(sheet: Locator): Promise<Locator> {
  await expect(sheet).toBeVisible();
  await entered(sheet);
  return sheet;
}

/**
 * Waits for the panel that `opener` opened to reach its full height. Until
 * then the rows below it move down, so a press and its release can land on
 * different rows. Rows inside a sidebar panel stay still: `overflow-clip`
 * keeps the panel from scrolling, which app-shell.spec.ts proves without this
 * helper.
 */
export async function openedPanel(opener: Locator): Promise<void> {
  await expect(opener).toHaveAttribute("aria-controls", /.+/);
  const panel = await opener.getAttribute("aria-controls");
  await entered(opener.page().locator(`[id="${panel}"]`));
}

/**
 * Chooses an organization from the open Organizations menu once the menu has
 * stopped growing. Playwright tries a moving item again, and each new try may
 * scroll the page. The open menu then moves back to its button between the
 * press and the release, and the click is lost.
 */
export async function chooseOrganization(
  page: Page,
  name: RegExp,
): Promise<void> {
  const menu = page.getByRole("menu", { name: "Organizations", exact: true });
  await expect(menu).toBeVisible();
  await entered(menu);
  await menu.getByRole("menuitem", { name }).click();
}

/** Opens the Advanced block inside `scope`; the browser may have left it open. */
export async function openAdvanced(scope: Locator): Promise<void> {
  const opener = scope.getByRole("button", { name: /^Advanced/ });
  await expect(opener).toBeVisible();
  if ((await opener.getAttribute("aria-expanded")) !== "true")
    await opener.click();
  await expect(opener).toHaveAttribute("aria-expanded", "true");
}
