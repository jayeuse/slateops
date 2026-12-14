// Update phase of the installer-app E2E (INTEGRATION-SPEC 7.3 script).
// --mode=update after the version bump -> m05 -> ok -> DisplayVersion.
// Usage: node phase-update.mjs --cdp-port=N --out=DIR --from=1.2.3 --to=1.2.4
import {
  arg, ensureDir, connect, firstPage, snap, waitText, clickButton,
  mustInclude, writeResult,
} from "./lib.mjs";

const out = arg("--out");
const port = Number(arg("--cdp-port"));
const from = arg("--from");
const to = arg("--to");
if (out === "" || !port || from === "" || to === "") {
  console.error("usage: node phase-update.mjs --cdp-port=N --out=DIR --from=V --to=V");
  process.exit(1);
}
ensureDir(out);

const browser = await connect(out, port);
const page = await firstPage(browser, out);

// m05: the installed and the new version from the real registry + version.json.
let text = await waitText(page, out, "m05", "Update Slate Operations", 120000);
mustInclude(out, "m05", text, `Version ${from} is installed. This setup installs version ${to}.`);
await snap(page, out, "m05");
await clickButton(page, out, "m05", "Update now");

// The fixture-driven update: milestones advance, then the done banner.
text = await waitText(page, out, "m05-done", `Slate Operations is updated to version ${to}.`, 600000);
mustInclude(out, "m05-done", text, `Slate Operations is updated to version ${to}.`);
await snap(page, out, "m05-done");
await clickButton(page, out, "m05", "Done");
writeResult(out, { phase: "update", from, to });
await browser.close().catch(() => undefined);
process.exit(0);
