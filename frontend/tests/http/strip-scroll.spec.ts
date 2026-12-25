import { expect, test, type Page } from "./helpers/test";
import {
  installKanbanApi,
  kanbanHref,
  stageIds,
  wireCard,
} from "./helpers/board-kanban-api";

// A strip that scrolls sideways (filters, tabs, toolbars) never scrolls up
// and down (Human Owner, 2026-11-14). `overflow-x: auto` alone turns on
// vertical scrolling too, so a 1px rounding at some zoom or text size shows
// a scrollbar; each strip sets `overflow-y: hidden`.

const sidewaysStrips = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("main *, [role=dialog] *")]
      .filter((node) => {
        const style = getComputedStyle(node);
        // A strip: one short row that scrolls sideways. A text area scrolls
        // its own text both ways, so it is no strip.
        return (
          node.tagName !== "TEXTAREA" &&
          /^(auto|scroll)$/.test(style.overflowX) &&
          node.getBoundingClientRect().height > 0 &&
          node.getBoundingClientRect().height < 120
        );
      })
      .map((node) => ({
        name:
          node.getAttribute("aria-label") ??
          node.getAttribute("data-slot") ??
          node.className.toString().slice(0, 40),
        overflowY: getComputedStyle(node).overflowY,
      })),
  );

test("the card sheet's tab strip scrolls sideways only, also on a phone", async ({
  page,
}) => {
  const card = wireCard("Renewal terms", stageIds.todo, 1024);
  await installKanbanApi(page, { level: "write", cards: [card] });
  for (const size of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await page.goto(kanbanHref(`card=${card.id}`));
    await expect(
      page.getByRole("tablist", { name: "Card sections" }),
    ).toBeVisible();
    const strips = await sidewaysStrips(page);
    expect(strips.map((strip) => strip.name)).toContain("Card sections");
    expect(strips.filter((strip) => strip.overflowY !== "hidden")).toEqual([]);
  }
});
