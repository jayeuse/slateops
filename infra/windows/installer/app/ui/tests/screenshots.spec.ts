import { expect, test, type Browser, type Page } from "@playwright/test";
import { SCENARIOS, scenarioNames } from "../src/ipc/scenarios";

// Every scenario and state in Light and Dark, at 1040x720 and 880x620,
// at 100/125/150% scale. Fails on: horizontal overflow or clipped text, any
// non-local network request, console errors, the filled-button rule (D3),
// a spacing value off the 4-point grid, a missing focus ring, wrapped
// button labels (D7), a disabled primary without a visible reason (D6),
// or active text-overflow ellipsis (D1).

const THEMES = ["light", "dark"] as const;
const SIZES = [
  { w: 1040, h: 720 },
  { w: 880, h: 620 },
];
const DPIS = [1, 1.25, 1.5];

const FILLED_PRIMARY: Record<string, string> = {
  light: "rgb(37, 99, 235)",
  dark: "rgb(110, 162, 255)",
};
const FILLED_DANGER: Record<string, string> = {
  light: "rgb(217, 45, 32)",
  dark: "rgb(255, 138, 122)",
};

interface AuditInput {
  primary: string;
  danger: string;
  screen: string;
}

async function audit(page: Page, theme: "light" | "dark", screen: string): Promise<string[]> {
  const failures: string[] = await page.evaluate(({ primary, danger, screen: screenName }: AuditInput) => {
    const problems: string[] = [];
    const visible = (b: Element): boolean => {
      const rect = b.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    // D3: busy screens show zero *enabled* filled buttons plus one disabled
    // work-labelled primary with a visible reason; other screens show
    // exactly one filled button (primary, or danger only on u02).
    const busy = document.querySelector('[data-busy="true"]') !== null;
    const buttons = [...document.querySelectorAll("button")].filter(visible);
    const bg = (b: Element): string => getComputedStyle(b).backgroundColor;
    const inert = (b: HTMLButtonElement): boolean =>
      b.disabled || b.getAttribute("aria-disabled") === "true";
    const filledPrimary = buttons.filter((b) => bg(b) === primary);
    const filledDanger = buttons.filter((b) => bg(b) === danger);
    if (busy) {
      const enabledFilled = buttons.filter((b) => !inert(b) && (bg(b) === primary || bg(b) === danger));
      if (enabledFilled.length !== 0) {
        problems.push(`busy screen has enabled filled buttons: ${String(enabledFilled.length)}`);
      }
      const workButtons = buttons.filter(
        (b) => inert(b) && bg(b) === primary && b.getAttribute("data-variant") === "primary",
      );
      if (workButtons.length !== 1) {
        problems.push(`busy screen disabled primaries: ${String(workButtons.length)} (want 1)`);
      }
    } else if (screenName === "u02") {
      if (filledDanger.length !== 1 || filledPrimary.length !== 0) {
        problems.push(`u02 filled: primary ${String(filledPrimary.length)}, danger ${String(filledDanger.length)}`);
      }
    } else if (filledPrimary.length !== 1 || filledDanger.length !== 0) {
      problems.push(`filled buttons: primary ${String(filledPrimary.length)}, danger ${String(filledDanger.length)} (want 1 primary)`);
    }
    // D6: every disabled primary links a describedby target with visible text.
    for (const b of buttons) {
      if (!inert(b) || getComputedStyle(b).backgroundColor !== primary) continue;
      const described = b.getAttribute("aria-describedby");
      const target = described === null ? null : document.getElementById(described);
      if (target === null || target.textContent.trim() === "") {
        problems.push("disabled primary without a visible reason");
      }
    }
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
    // D1: no horizontal overflow or clipped text anywhere in main, and no
    // active text-overflow ellipsis (log wells may opt out explicitly).
    const root = document.scrollingElement;
    if (root !== null && root.scrollWidth > window.innerWidth + 1) {
      problems.push(`page overflow: scrollWidth ${String(root.scrollWidth)} > ${String(window.innerWidth)}`);
    }
    for (const el of document.querySelectorAll("main *")) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.closest("[data-allow-overflow]") !== null) continue;
      if (el.scrollWidth > el.clientWidth + 1) {
        problems.push(`clipped: <${el.tagName.toLowerCase()}> "${el.textContent.slice(0, 40)}"`);
      }
      const cs = getComputedStyle(el);
      if (cs.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1 && el.closest("[data-allow-ellipsis]") === null) {
        problems.push(`ellipsized: <${el.tagName.toLowerCase()}> "${el.textContent.slice(0, 40)}"`);
      }
    }
    // D7: no button label wraps; a wrapped label overflows its fixed height.
    for (const b of buttons) {
      if (b.scrollHeight > b.clientHeight + 1) {
        problems.push(`wrapped button: "${b.textContent.slice(0, 40)}"`);
      }
    }
    return [...new Set(problems)].slice(0, 12);
  }, { primary: FILLED_PRIMARY[theme] ?? "", danger: FILLED_DANGER[theme] ?? "", screen });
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
          // Colors are audited after every CSS transition and animation has finished, so a slow
          // runner cannot read a mid-transition background.
          await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
          const problems = await audit(page, theme, scenario.screen);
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
