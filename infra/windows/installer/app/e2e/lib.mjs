// Shared CDP driver library for the installer-app E2E (INTEGRATION-SPEC 7.3).
// Node + the ui's @playwright/test (no new dependency): resolved through
// the ui package so app/e2e needs no node_modules of its own.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const uiDir = path.resolve(here, "..", "ui");
const require = createRequire(path.join(uiDir, "package.json"));
const { chromium } = require("@playwright/test");

export function arg(name, fallback = "") {
  const hit = process.argv.find((a) => a.startsWith(name + "="));
  return hit === undefined ? fallback : hit.slice(name.length + 1);
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function fail(out, message) {
  const entry = { ok: false, error: message, at: new Date().toISOString() };
  fs.writeFileSync(path.join(out, "driver-result.json"), JSON.stringify(entry, null, 2) + "\n");
  console.error(`E2E FAIL: ${message}`);
  process.exit(1);
}

export async function connect(out, port) {
  const deadline = Date.now() + 180000;
  let last = "";
  for (;;) {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      return browser;
    } catch (error) {
      last = error === null || error === undefined ? "unknown" : String(error).split("\n")[0];
    }
    if (Date.now() > deadline) fail(out, `no CDP endpoint on 127.0.0.1:${port} after 180s (last: ${last})`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

export async function firstPage(browser, out) {
  const deadline = Date.now() + 180000;
  for (;;) {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        try {
          const url = page.url();
          if (url.includes("app.slateops.invalid")) return page;
        } catch { /* a page that went away; keep looking */ }
      }
    }
    if (Date.now() > deadline) fail(out, "no app.slateops.invalid page appeared within 180s");
    await new Promise((r) => setTimeout(r, 1000));
  }
}

export async function bodyText(page) {
  return await page.evaluate(() => (document.body === null ? "" : document.body.innerText));
}

export async function snap(page, out, name) {
  const png = path.join(out, `${name}.png`);
  try {
    await page.screenshot({ path: png });
  } catch { /* the window may close under us; the text below still lands */ }
  let text = "";
  try {
    text = await bodyText(page);
  } catch { /* same */ }
  let url = "";
  try {
    url = page.url();
  } catch { /* same */ }
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify({ name, url, text }, null, 2) + "\n");
  return text;
}

// A screen shows its title before the host answers; the "Reading..." line goes
// away when the real data lands. Give it up to 20 s, then return the latest text.
async function settle(page, text, list) {
  const wantsReading = list.some((p) => (typeof p === "string" ? p.includes("Reading...") : p.test("Reading...")));
  if (wantsReading || !text.includes("Reading...")) return text;
  const deadline = Date.now() + 20000;
  let latest = text;
  while (latest.includes("Reading...") && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      latest = await bodyText(page);
    } catch {
      return text;
    }
  }
  return latest;
}

export async function waitText(page, out, step, patterns, timeoutMs) {
  const list = Array.isArray(patterns) ? patterns : [patterns];
  const deadline = Date.now() + timeoutMs;
  let text = "";
  for (;;) {
    try {
      text = await bodyText(page);
    } catch (error) {
      fail(out, `${step}: the page went away while waiting for text (${String(error).split("\n")[0]})`);
    }
    if (list.every((p) => (typeof p === "string" ? text.includes(p) : p.test(text)))) {
      return await settle(page, text, list);
    }
    if (Date.now() > deadline) {
      await snap(page, out, `${step}-timeout`);
      fail(out, `${step}: text not seen within ${timeoutMs}ms: ${list.map((p) => String(p)).join(" / ")}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

export async function clickButton(page, out, step, name, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const button = page.getByRole("button", { name });
      await button.first().waitFor({ state: "visible", timeout: 5000 });
      const disabled = await button.first().isDisabled().catch(() => true);
      if (!disabled) {
        await button.first().click({ timeout: 5000 });
        return;
      }
    } catch { /* keep polling until the deadline */ }
    if (Date.now() > deadline) {
      await snap(page, out, `${step}-timeout`);
      fail(out, `${step}: button "${name}" never became clickable within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

export function mustInclude(out, step, text, wanted) {
  const list = Array.isArray(wanted) ? wanted : [wanted];
  for (const item of list) {
    const found = item instanceof RegExp ? item.test(text) : text.includes(item);
    if (!found) fail(out, `${step}: expected text not on screen: ${String(item)}`);
  }
}

export function mustExclude(out, step, text, banned) {
  const list = Array.isArray(banned) ? banned : [banned];
  for (const item of list) {
    const found = item instanceof RegExp ? item.test(text) : text.includes(item);
    if (found) fail(out, `${step}: forbidden text on screen: ${String(item)}`);
  }
}

export function writeResult(out, extra) {
  fs.writeFileSync(
    path.join(out, "driver-result.json"),
    JSON.stringify({ ok: true, at: new Date().toISOString(), ...extra }, null, 2) + "\n",
  );
}

export { fail };
