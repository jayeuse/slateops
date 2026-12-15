import { expect, test, type Browser, type Page } from "@playwright/test";

// Every screen renders from contract fixtures through the mock host. No other
// mock data exists. Static entries pin a screen with ?screen=; journeys drive
// the real clicks from s07/u01/m05 to the end.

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

interface Shot {
  mock: string;
  screen: string;
  pace?: number;
  delayMs?: number;
  clicks?: string[];
  waitText?: string;
}

const STATIC: Shot[] = [
  { mock: "setup-s01", screen: "s01" },
  { mock: "setup-s01-unsafe", screen: "s01" },
  { mock: "setup-s01-cleanup", screen: "s01", pace: 40, delayMs: 400 },
  { mock: "setup-s02", screen: "s02" },
  { mock: "setup-s02-welcome", screen: "s02" },
  { mock: "setup-s03", screen: "s03" },
  { mock: "setup-s04", screen: "s04" },
  { mock: "setup-s05-restart", screen: "s05" },
  { mock: "setup-s05-no-restart", screen: "s05" },
  { mock: "setup-s05-other-user", screen: "s05" },
  { mock: "setup-s06", screen: "s06" },
  { mock: "setup-s06-key", screen: "s06" },
  { mock: "setup-s07", screen: "s07" },
  { mock: "setup-s07-kept", screen: "s07" },
  { mock: "setup-s07-kept-newer", screen: "s07" },
  { mock: "setup-s07-kept-older", screen: "s07" },
  { mock: "setup-s07-kept-unreadable", screen: "s07" },
  { mock: "setup-s07-parent-unsafe", screen: "s07", clicks: ["Next"] },
  { mock: "setup-s07-not-empty", screen: "s07", clicks: ["Next"] },
  { mock: "setup-s08", screen: "s08" },
  { mock: "setup-s10", screen: "s10" },
  { mock: "setup-s10-not-writable", screen: "s10", clicks: ["Next"] },
  { mock: "setup-s13-provisioning", screen: "s13" },
  { mock: "setup-s13-https", screen: "s13" },
  { mock: "setup-s13-prepare-data", screen: "s13" },
  { mock: "setup-s14", screen: "s14" },
  { mock: "setup-s15", screen: "s15" },
  { mock: "update-m05", screen: "m05" },
  { mock: "update-rolled-back", screen: "m05" },
  { mock: "update-slow", screen: "m05", pace: 120, delayMs: 800 },
  { mock: "maint-m01", screen: "m01" },
  { mock: "maint-m01-not-started", screen: "m01" },
  { mock: "maint-m02", screen: "m02" },
  { mock: "maint-m03", screen: "m03" },
  { mock: "maint-m03-key", screen: "m03-key" },
  { mock: "maint-m04-confirm", screen: "m04-confirm" },
  { mock: "maint-m04-key", screen: "m04-key" },
  { mock: "maint-restore-confirm", screen: "m01-restore-confirm" },
  { mock: "maint-restore-done", screen: "m01-restore-done" },
  { mock: "maint-adminpw", screen: "m01-adminpw" },
  { mock: "maint-stop-confirm", screen: "m01-stop-confirm" },
  { mock: "maint-code", screen: "m01-code" },
  { mock: "maint-not-installed", screen: "m01-not-installed" },
  { mock: "uninstall-u01", screen: "u01" },
  { mock: "uninstall-u01", screen: "u01-delete", clicks: ["radio:Delete everything"] },
  { mock: "uninstall-u03", screen: "u03", pace: 250, delayMs: 600 },
  { mock: "uninstall-u04-kept", screen: "u04" },
  { mock: "uninstall-u04-deleted", screen: "u04" },
  { mock: "uninstall-u04-keep-failed", screen: "u04" },
];

function modeOf(mock: string): string {
  return mock.split("-")[0] ?? "setup";
}

for (const shot of STATIC) {
  // The u01-delete variant screenshots the u01 screen with the Delete choice.
  const screen = shot.screen === "u01-delete" ? "u01" : shot.screen;
  const name = `${shot.mock}-${shot.screen}`;
  for (const theme of THEMES) {
    for (const size of SIZES) {
      for (const dpi of DPIS) {
        test(`${name} ${theme} ${String(size.w)}x${String(size.h)}@${String(dpi)}`, async ({ browser }: { browser: Browser }) => {
          const params = new URLSearchParams({ mock: shot.mock, screen, theme, dpi: String(dpi) });
          if (shot.pace !== undefined) params.set("pace", String(shot.pace));
          const external: string[] = [];
          const consoleErrors: string[] = [];
          const context = await browser.newContext({
            viewport: { width: size.w, height: size.h },
            deviceScaleFactor: dpi,
            colorScheme: theme,
          });
          const page = await context.newPage();
          await context.route(/^(https?|wss?):\/\//, (route) => {
            const requestUrl = route.request().url();
            if (requestUrl.startsWith("http://127.0.0.1:") || requestUrl.startsWith("http://localhost:")) {
              void route.continue();
            } else {
              external.push(requestUrl);
              void route.abort();
            }
          });
          page.on("console", (message) => {
            if (message.type() === "error") consoleErrors.push(message.text());
          });
          page.on("pageerror", (error) => {
            consoleErrors.push(String(error));
          });
          await page.goto(`/?${params.toString()}`);
          for (const label of shot.clicks ?? []) {
            if (label.startsWith("radio:")) {
              await page.locator("label", { hasText: label.slice("radio:".length) }).first().click();
            } else {
              await page.getByRole("button", { name: label }).click();
            }
          }
          if (shot.waitText !== undefined) {
            await page.getByText(shot.waitText).waitFor({ timeout: 15000 });
          }
          await page.waitForTimeout(shot.delayMs ?? 900);
          await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
          const problems = await audit(page, theme, screen);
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
            path: `screenshots/${modeOf(shot.mock)}/${name}-${theme}-${String(size.w)}x${String(size.h)}@${String(dpi)}.png`,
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

async function journeyShot(browser: Browser, theme: "light" | "dark", steps: (page: Page) => Promise<string[]>): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1040, height: 720 }, deviceScaleFactor: 1, colorScheme: theme });
  const page = await context.newPage();
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    consoleErrors.push(String(error));
  });
  const names = await steps(page);
  for (const name of names) {
    await page.screenshot({ path: `screenshots/journey/${name}-${theme}.png` });
  }
  await context.close();
  expect(consoleErrors, `console errors: ${consoleErrors.join(" | ")}`).toEqual([]);
}

for (const theme of THEMES) {
  test(`journey setup-fresh ${theme}`, async ({ browser }: { browser: Browser }) => {
    await journeyShot(browser, theme, async (page) => {
      const shots: string[] = [];
      await page.goto(`/?mock=setup-journey&screen=s07&theme=${theme}&dpi=1&pace=100`);
      await page.getByRole("button", { name: "Next" }).click();
      await page.getByLabel("Organization name").fill("Test Org");
      await page.getByLabel("Your name").fill("Test User");
      await page.getByLabel("Your email address").fill("admin@test-org.local");
      await page.getByLabel("Password", { exact: true }).fill("Sup3r-secret-password!");
      await page.getByLabel("Type the password again").fill("Sup3r-secret-password!");
      await page.getByRole("button", { name: "Next" }).click();
      await page.getByText("Where to keep backups").waitFor({ timeout: 15000 });
      shots.push("setup-journey-s10");
      await page.getByRole("button", { name: "Next" }).click();
      await page.getByText("Ready to install").waitFor({ timeout: 15000 });
      shots.push("setup-journey-s11");
      await page.getByRole("button", { name: "Install" }).click();
      await page.getByText("Setting up the local environment").waitFor({ timeout: 15000 });
      shots.push("setup-journey-s12");
      await page.getByText("Save your recovery key").waitFor({ timeout: 30000 });
      shots.push("setup-journey-s14");
      await page.getByRole("checkbox", { name: "I printed or saved the recovery key" }).check();
      await page.getByRole("button", { name: "Finish" }).click();
      await page.getByText("Slate Operations is ready").waitFor({ timeout: 15000 });
      shots.push("setup-journey-s15");
      return shots;
    });
  });

  test(`journey setup-kept ${theme}`, async ({ browser }: { browser: Browser }) => {
    await journeyShot(browser, theme, async (page) => {
      await page.goto(`/?mock=setup-journey-kept&screen=s07&theme=${theme}&dpi=1&pace=100`);
      await page.getByText("Where to keep your data").waitFor({ timeout: 15000 });
      await page.getByRole("button", { name: "Next" }).click();
      await page.getByText("Ready to install").waitFor({ timeout: 15000 });
      const shots = ["setup-journey-kept-s11"];
      await page.getByRole("button", { name: "Install" }).click();
      await page.getByText("Slate Operations is ready").waitFor({ timeout: 30000 });
      shots.push("setup-journey-kept-s15");
      return shots;
    });
  });

  test(`journey uninstall-delete ${theme}`, async ({ browser }: { browser: Browser }) => {
    await journeyShot(browser, theme, async (page) => {
      await page.goto(`/?mock=uninstall-journey&screen=u01&theme=${theme}&dpi=1&pace=150`);
      await page.getByText("Uninstall Slate Operations").waitFor({ timeout: 15000 });
      await page.getByText("Delete everything").click();
      await page.getByRole("button", { name: "Uninstall" }).click();
      await page.getByText("Delete all Slate Operations data?").waitFor({ timeout: 15000 });
      const shots = ["uninstall-journey-u02"];
      await page.getByLabel("I understand that this cannot be undone").check();
      await page.getByRole("button", { name: /Delete everything/ }).click();
      await page.getByText("Stopping Slate Operations").waitFor({ timeout: 15000 });
      shots.push("uninstall-journey-u03");
      await page.getByText("Slate Operations and its data are removed.").first().waitFor({ timeout: 30000 });
      shots.push("uninstall-journey-u04");
      return shots;
    });
  });

  test(`journey update ${theme}`, async ({ browser }: { browser: Browser }) => {
    await journeyShot(browser, theme, async (page) => {
      await page.goto(`/?mock=update-m05&screen=m05&theme=${theme}&dpi=1&pace=120`);
      await page.getByText("Update Slate Operations").waitFor({ timeout: 15000 });
      const shots = ["update-journey-m05"];
      await page.getByRole("button", { name: /Update now/ }).click();
      await page.getByText("Setting up the local environment").waitFor({ timeout: 15000 });
      shots.push("update-journey-running");
      await page.getByText(/is updated to version/).waitFor({ timeout: 30000 });
      shots.push("update-journey-done");
      return shots;
    });
  });
}
