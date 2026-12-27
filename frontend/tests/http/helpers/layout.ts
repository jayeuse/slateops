import { expect, type Locator, type Page } from "./test";

// Layout probes for the phone and tablet journeys (Manage relayout MD19):
// targets under the 44px floor, text an ellipsis cuts, and toolbar controls
// that wrapped alone.

/**
 * Waits until finite animations end, so geometry is read at rest: menus,
 * popovers and pickers grow in from 95% (the overlay-motion utility). Two
 * frames first, so a transition that starts on the next frame is included.
 */
export async function settled(page: Page) {
  await page.evaluate(async () => {
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    await Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) => animation.effect?.getTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished.catch(() => undefined)),
    );
  });
}

/**
 * The visible interactive targets under 44px on their shorter side. A
 * visually hidden control (the file input behind Choose logo, a look radio
 * inside its tile) has a 1px box and is skipped; its visible target counts.
 * `extra` adds selectors to the sweep, such as `[role="menuitem"]` for an
 * open menu whose items are not buttons or links.
 */
export async function smallTargets(scope: Locator, extra?: string) {
  await settled(scope.page());
  return scope.evaluate(
    (root, more) =>
      [
        ...root.querySelectorAll<HTMLElement>(
          `button, a[href], input, select, textarea, summary, [role="tab"], [role="combobox"]${more ? `, ${more}` : ""}`,
        ),
      ].flatMap((element) => {
        const box = element.getBoundingClientRect();
        if (box.width <= 1 || box.height <= 1) return [];
        if (getComputedStyle(element).visibility === "hidden") return [];
        const size = Math.round(Math.min(box.width, box.height));
        if (size >= 44) return [];
        const name =
          element.getAttribute("aria-label") ||
          element.textContent?.trim() ||
          element.tagName;
        return [`${name} (${size}px)`];
      }),
    extra ?? "",
  );
}

/** The text an ellipsis cuts inside the scope. */
export async function cutTexts(scope: Locator) {
  return scope.evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>("*")]
      .filter(
        (element) =>
          element.getBoundingClientRect().width > 0 &&
          getComputedStyle(element).textOverflow === "ellipsis" &&
          element.scrollWidth > element.clientWidth,
      )
      .map((element) => element.textContent?.trim() ?? ""),
  );
}

/**
 * How a still-page table card sits in its frame (PD66): the space between
 * the card's bottom edge and the bottom of #main-content, and between the
 * pager and the card's bottom edge. `pager` is the pager's navigation.
 */
export async function tableCardGaps(pager: Locator) {
  return pager.evaluate((nav) => {
    const footer = nav.closest("fieldset")?.parentElement;
    const card = footer?.parentElement;
    const frame = document.getElementById("main-content");
    if (!footer || !card || !frame) throw new Error("No pager card or frame");
    const box = card.getBoundingClientRect();
    return {
      frame: Math.round(frame.getBoundingClientRect().bottom - box.bottom),
      pager: Math.round(box.bottom - footer.getBoundingClientRect().bottom),
    };
  });
}

/** Whether the page itself scrolls down or across. */
export function documentScrolls(page: Page) {
  return page.evaluate(() => ({
    down: document.documentElement.scrollHeight > window.innerHeight + 1,
    across: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
}

/** Scrolls `scroller` to its last row; with no scroller, the page itself. */
export async function scrollToEnd(page: Page, scroller: Locator | null) {
  if (scroller)
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
  else
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
}

/** Closes an open submenu and then its menu. */
export async function closeSubmenu(page: Page) {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}
