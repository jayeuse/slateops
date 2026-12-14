// Host-smoke text assertion (parent requirement on CI run 49416228769).
// While --selftest-screenshot is up, fetch the DOM text over the Debug
// CDP hook and prove the first screen is real app text (not a blank
// page): the s01 title must be present. Saves smoke-text.json next to the
// PNG so the artifact holds text, not only pixels.
// Usage: node smoke-text.mjs --cdp-port=N --out=DIR
import fs from "node:fs";
import path from "node:path";
import {
  arg, ensureDir, connect, firstPage, bodyText, snap, fail,
} from "./lib.mjs";

const out = arg("--out");
const port = Number(arg("--cdp-port"));
if (out === "" || !port) {
  console.error("usage: node smoke-text.mjs --cdp-port=N --out=DIR");
  process.exit(1);
}
ensureDir(out);

const browser = await connect(out, port);
const page = await firstPage(browser, out);
const deadline = Date.now() + 120000;
let text = "";
for (;;) {
  try {
    text = await bodyText(page);
  } catch (error) {
    fail(out, `smoke: the page went away (${String(error).split("\n")[0]})`);
  }
  if (text.includes("Set up Slate Operations on this PC")) break;
  if (Date.now() > deadline) {
    await snap(page, out, "smoke-text-timeout");
    fail(out, "smoke: the s01 title never appeared in the DOM text");
  }
  await new Promise((r) => setTimeout(r, 1000));
}
fs.writeFileSync(path.join(out, "smoke-text.json"), JSON.stringify({ text }, null, 2) + "\n");
await snap(page, out, "smoke-text");
await browser.close().catch(() => undefined);
process.exit(0);
