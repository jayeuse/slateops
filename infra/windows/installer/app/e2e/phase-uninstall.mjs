// Uninstall phase of the installer-app E2E (INTEGRATION-SPEC 7.3 script).
// --mode=uninstall -> u01 delete -> u02 confirm -> u03 -> u04, then the
// program folder and the ARP key are gone (asserted by the ps1).
// Usage: node phase-uninstall.mjs --cdp-port=N --out=DIR
import {
  arg, ensureDir, connect, firstPage, snap, waitText, clickButton,
  mustInclude, writeResult,
} from "./lib.mjs";

const out = arg("--out");
const port = Number(arg("--cdp-port"));
if (out === "" || !port) {
  console.error("usage: node phase-uninstall.mjs --cdp-port=N --out=DIR");
  process.exit(1);
}
ensureDir(out);

const browser = await connect(out, port);
const page = await firstPage(browser, out);

// u01: choose delete (the fixture uninstalls for real at the end).
let text = await waitText(page, out, "u01", "Uninstall Slate Operations", 120000);
mustInclude(out, "u01", text, ["Keep my data (recommended)", "Delete everything"]);
await snap(page, out, "u01");
await page.locator("label", { hasText: "Delete everything" }).first().click();
await clickButton(page, out, "u01", "Uninstall");

// u02: the delete confirmation.
text = await waitText(page, out, "u02", "This deletes all your records", 120000);
mustInclude(out, "u02", text, "This deletes all your records, files and settings in Slate Operations on this PC. It cannot be undone.");
await snap(page, out, "u02");
await page.getByRole("checkbox", { name: "I understand that this cannot be undone" }).check();
await clickButton(page, out, "u02", "Delete everything");

// u03: the three removal stages run; u04 shows the deleted result.
text = await waitText(page, out, "u03", /Stopping Slate Operations|Stop Slate Operations/, 120000);
await snap(page, out, "u03");
text = await waitText(page, out, "u04", /Slate Operations and its data are removed|Setup could not keep/, 600000);
mustInclude(out, "u04", text, "Slate Operations and its data are removed.");
await snap(page, out, "u04");
await clickButton(page, out, "u04", "Close");
writeResult(out, { phase: "uninstall" });
await browser.close().catch(() => undefined);
process.exit(0);
