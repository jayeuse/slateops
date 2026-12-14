// Maintenance phase of the installer-app E2E (INTEGRATION-SPEC 7.3 script).
// --mode=maintenance -> m01 (status text from the fixture) -> Save report
// (a real zip lands on the desktop) -> the file name is recorded.
// Usage: node phase-maintenance.mjs --cdp-port=N --out=DIR
import fs from "node:fs";
import path from "node:path";
import {
  arg, ensureDir, connect, firstPage, snap, waitText, clickButton,
  mustInclude, mustExclude, writeResult,
} from "./lib.mjs";

const out = arg("--out");
const port = Number(arg("--cdp-port"));
if (out === "" || !port) {
  console.error("usage: node phase-maintenance.mjs --cdp-port=N --out=DIR");
  process.exit(1);
}
ensureDir(out);

const browser = await connect(out, port);
const page = await firstPage(browser, out);

// m01: the engine status comes from the fixture.
let text = await waitText(page, out, "m01", "Slate Operations on this PC", 120000);
mustInclude(out, "m01", text, "Running.");
mustExclude(out, "m01", text, "Email is not set up");
await snap(page, out, "m01");

// Save report: report-collect and report-zip run for real on the runner.
await clickButton(page, out, "m01-report", "Save report");
text = await waitText(page, out, "m01-saved", /Report saved to your desktop:/, 300000);
const saved = text.match(/Report saved to your desktop: (.+)\./)?.[1];
if (!saved) {
  await snap(page, out, "m01-saved-missing");
  throw new Error("unreachable");
}
await snap(page, out, "m01-saved");
fs.writeFileSync(path.join(out, "report.json"), JSON.stringify({ fileName: saved }, null, 2) + "\n");
writeResult(out, { phase: "maintenance", report: saved });
await browser.close().catch(() => undefined);
process.exit(0);
