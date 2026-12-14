import { expect, test, type Browser, type Page } from "@playwright/test";
import { SCENARIOS, scenarioNames } from "../src/ipc/scenarios";

// Every scenario and state in Light and Dark, at 1040x720 and 880x620,
// at 100/125/150% scale. Fails on: horizontal overflow or clipped text, any
// non-local network request, console errors, a filled-button count other
// than one, a spacing value off the 4-point grid, or a missing focus ring.

const THEMES = ["light", "dark"] as const;
const SIZES = [
  { w: 1040, h: 720 },
  { w: 880, h: 620 },
];
const DPIS = [1, 1.25, 1.5];

const FILLED: Record<string, string[]> = {
  light: ["rgb(37, 99, 235)", "rgb(217, 45, 32)"],
  dark: ["rgb(110, 162, 255)", "rgb(255, 138, 122)"],
};

async function audit(page: Page, theme: "light" | "dark"): Promise<string[]> {
  const filled = FILLED[theme] ?? [];
  const failures: string[] = await page.evaluate((wanted) => {
    const problems: string[] = [];
    // One filled primary button per screen.
    const buttons = [...document.querySelectorAll("button")].filter((b) => {
      const rect = b.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    const filledCount = buttons.filter((b) => wanted.includes(getComputedStyle(b).backgroundColor)).length;
    if (filledCount !== 1) problems.push(`filled buttons: ${String(filledCount)} (want 1)`);
    // 4-point grid on padding, margin, gap and heights.
    const px = (v: string): number | null => (v.endsWith("px") ? Number.parseFloat(v) : null);
    const onGrid = (n: number): boolean => Math.abs(n / 4 - Math.round(n / 4)) < 0.01;
    const skip = (el: Element): boolean => el.closest("[data-skip-grid]") !== null;
    for (const el of document.querySelectorAll("main *")) {
      if (!(el instanceof HTMLElement) || skip(el)) continue;
      // Screen-reader-only inputs are 1px by design; the visible radio card
      // around them is the grid-checked control.
      if (el.classList.contains("sr-only")) continue;
      const cs = getComputedStyle(el);
      const tag = el.tagName.toLowerCase();
      const badge = el.closest("[data-slot='badge']") !== null;
      for (const prop of ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "marginTop", "marginRight", "marginBottom", "marginLeft", "rowGap", "columnGap", "minHeight"] as const) {
        const raw = cs[prop];
        if (raw === "" || raw === "auto" || raw === "normal" || raw === "0px") continue;
        const n = px(raw);
        if (n === null) continue;
        // The one allowlist: Badge keeps 2px vertical padding (R3).
        if (badge && (prop === "paddingTop" || prop === "paddingBottom") && Math.abs(n - 2) < 0.01) continue;
        if (!onGrid(n)) problems.push(`${tag}.${prop}=${raw}`);
      }
      // Heights are grid-checked only on controls (buttons, fields, the bar,
      // radio options): content boxes take the height their text needs.
      const role = el.getAttribute("role");
      const isControl =
        tag === "button" || tag === "input" || tag === "summary" || role === "progressbar" || role === "radio";
      if (isControl) {
        const raw = cs.height;
        const n = px(raw);
        if (n !== null && !onGrid(n)) problems.push(`${tag}.height=${raw}`);
      }
    }
    // No horizontal overflow and no clipped text.
    const root = document.scrollingElement;
    if (root !== null && root.scrollWidth > window.innerWidth + 1) {
      problems.push(`page overflow: scrollWidth ${String(root.scrollWidth)} > ${String(window.innerWidth)}`);
    }
    for (const el of document.querySelectorAll("main h1, main h2, main p, main li, main button, main label")) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.scrollWidth > el.clientWidth + 1) {
        problems.push(`clipped: <${el.tagName.toLowerCase()}> "${el.textContent.slice(0, 40)}"`);
      }
    }
    return [...new Set(problems)].slice(0, 12);
  }, filled);
  return failures;
}

for (const name of scenarioNames()) {
  const scenario = SCENARIOS[name];
  if (scenario === undefined) continue;
  for (const theme of THEMES) {
    for (const size of SIZES) {
      for (const dpi of DPIS) {
        test(`${name} ${theme} ${String(size.w)}x${String(size.h)}@${String(dpi)}`, async ({ browser }: { browser: Browser }) => {
          const external: string[] = [];
          const consoleErrors: string[] = [];
          const context = await browser.newContext({
            viewport: { width: size.w, height: size.h },
            deviceScaleFactor: dpi,
            colorScheme: theme,
          });
          const page = await context.newPage();
          await context.route(/^(https?|wss?):\/\//, (route) => {
            const url = route.request().url();
            if (url.startsWith("http://127.0.0.1:") || url.startsWith("http://localhost:")) {
              void route.continue();
            } else {
              external.push(url);
              void route.abort();
            }
          });
          page.on("console", (message) => {
            if (message.type() === "error") consoleErrors.push(message.text());
          });
          page.on("pageerror", (error) => {
            consoleErrors.push(String(error));
          });
          await page.goto(`/?mock=${name}&theme=${theme}&dpi=${String(dpi)}`);
          await page.waitForTimeout(900);
          const problems = await audit(page, theme);
          // Visible focus ring on the keyboard path.
          let focusRing = false;
          for (let i = 0; i < 30 && !focusRing; i += 1) {
            await page.keyboard.press("Tab");
            focusRing = await page.evaluate(() => {
              const el = document.activeElement;
              if (el === null || !(el instanceof HTMLElement)) return false;
              const cs = getComputedStyle(el);
              return cs.outlineStyle !== "none" && Number.parseFloat(cs.outlineWidth) >= 1.5;
            });
          }
          await page.screenshot({
            path: `screenshots/${scenario.mode}/${name}-${theme}-${String(size.w)}x${String(size.h)}@${String(dpi)}.png`,
          });
          await context.close();
          expect(external, `network requests: ${external.join(", ")}`).toEqual([]);
          expect(consoleErrors, `console errors: ${consoleErrors.join(" | ")}`).toEqual([]);
          expect(problems, `page audit: ${problems.join(" | ")}`).toEqual([]);
          expect(focusRing, "no visible focus ring on the Tab path").toBe(true);
        });
      }
    }
  }
}
