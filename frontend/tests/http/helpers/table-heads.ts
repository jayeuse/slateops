import type { Locator } from "@playwright/test";

/**
 * Scrolls a sticky-head table down and sideways inside a small box, then
 * returns the row content that shows where the heads are.
 */
export function rowContentOverHeads(table: Locator): Promise<string[]> {
  return table.evaluate(async (element) => {
    const container = element.parentElement;
    if (!container) return ["no scroll container"];
    container.style.flex = "none";
    container.style.height = "120px";
    container.style.width = "360px";
    const covered = new Set<string>();
    for (const left of [0, container.scrollWidth])
      // Small steps bring each part of a row under the head.
      for (let top = 8; top <= 72; top += 8) {
        container.scrollTo(left, top);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        if (container.scrollTop !== top) return ["the table did not scroll"];
        const box = container.getBoundingClientRect();
        const height =
          element.querySelector("thead")?.getBoundingClientRect().height ?? 0;
        for (let x = box.left + 4; x < box.left + container.clientWidth; x += 8)
          for (const part of [0.2, 0.5, 0.8]) {
            const y = box.top + height * part;
            const hit = document.elementFromPoint(x, y);
            if (!hit?.closest('[data-slot="table-body"]')) continue;
            const text = (hit.textContent ?? "").trim().slice(0, 40);
            covered.add(text || (hit.getAttribute("aria-label") ?? "a cell"));
          }
      }
    return [...covered];
  });
}
