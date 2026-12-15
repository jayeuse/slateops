// Setup phase of the installer-app E2E (INTEGRATION-SPEC 7.3 script).
// Fresh setup s01 -> s02 -> s04 -> s06 -> s07 -> s08 -> s10 -> s11 -> s12
// -> s14 -> s15, asserting the TEXT on each screen (never only a PNG).
// Usage: node phase-setup.mjs --cdp-port=N --out=DIR --expect=DIR [--fail]
// --fail runs the negative path: the install fixture fails, s13 shows the
// failure text, and the script exits 0 without touching registration.
// Exit codes: 0 pass, 1 fail, 3 the real PC check was not ready (the ps1
// relaunches with the fallback check fixtures and reruns without --expect
// of a real verdict).
import fs from "node:fs";
import path from "node:path";
import {
  arg, ensureDir, connect, firstPage, snap, waitText, clickButton,
  mustInclude, writeResult, fail, bodyText,
} from "./lib.mjs";

const out = arg("--out");
const port = Number(arg("--cdp-port"));
const expectPath = arg("--expect");
const failing = process.argv.includes("--fail");
if (out === "" || !port) {
  console.error("usage: node phase-setup.mjs --cdp-port=N --out=DIR [--expect=DIR] [--fail]");
  process.exit(1);
}
ensureDir(out);
const expect = expectPath === "" ? null : JSON.parse(fs.readFileSync(path.join(expectPath, "expect.json"), "utf8"));
const PASSWORD = (expect !== null && typeof expect.password === "string" && expect.password !== "")
  ? expect.password
  : "E2e-Test-Password-001!";

const ORG = "Test Org";
const YOU = "Test User";
const EMAIL = "admin@test-org.local";
const FAKE_KEY = "TEST-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF";
const SECURITY = "DE:AD:BE:EF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB";
const MILESTONES = [
  "Preparing this PC",
  "Setting up the local environment",
  "Loading Slate Operations",
  "Securing the HTTPS connection",
  "Creating the first backup",
  "Finishing up",
];

const browser = await connect(out, port);
const page = await firstPage(browser, out);

// s01: the welcome screen.
let text = await waitText(page, out, "s01", "Set up Slate Operations on this PC", 120000);
mustInclude(out, "s01", text, "Set up Slate Operations on this PC");
await snap(page, out, "s01");
await clickButton(page, out, "s01", "Check this PC");

// s02: the REAL verdict and row count from the runner's own check.
text = await waitText(page, out, "s02", ["Check this PC", /ready|Fix|needs|passed|Checking/i], 420000);
await snap(page, out, "s02-checking");
// Done means a RESULT is on screen and neither "Checking this PC" nor "Reading..." is.
const checkDone = /^(?![\s\S]*Checking this PC)(?![\s\S]*Reading\.\.\.)[\s\S]*(This PC is ready|Fix \d+|cannot be the Slate Operations server|Not suitable|checks passed)/i;
text = await waitText(page, out, "s02-done", [checkDone], 420000);
const ready = text.includes("This PC is ready to be your Slate Operations server.");
const needsFix = /Fix \d+ thing/.test(text);
const notSuitable = text.includes("This PC cannot be the Slate Operations server") || text.includes("Not suitable");
const passedMatch = text.match(/(\d+) checks passed/);
const passed = passedMatch === null ? 0 : Number(passedMatch[1]);
async function rowCount() {
  return await page.evaluate(() => {
    const main = document.querySelector("main");
    if (main === null) return -1;
    // Issue rows render as list items with a status badge; the passed list
    // stays collapsed behind "Show all checks" until opened.
    return main.querySelectorAll("ul li").length;
  });
}
const issueCount = await rowCount();
const realVerdict = ready ? "ready" : notSuitable ? "not_suitable" : needsFix ? "fix" : "unknown";

if (!ready) {
  // Driven by the real result: not_suitable shows the s03 stop text.
  const partial = { verdict: realVerdict, passed, issueCount };
  fs.writeFileSync(path.join(out, "verdict.json"), JSON.stringify(partial, null, 2) + "\n");
  await snap(page, out, "s02");
  if (notSuitable) {
    text = await waitText(page, out, "s03", "This PC cannot be the Slate Operations server", 120000);
    mustInclude(out, "s03", text, ["This PC cannot be the Slate Operations server.", "Nothing was changed on this PC."]);
    await snap(page, out, "s03");
    writeResult(out, { phase: "setup", ...partial, fallback: true });
    await browser.close().catch(() => undefined);
    process.exit(3);
  }
  // A fix verdict: assert the rows honestly, then ask for the fallback run.
  mustInclude(out, "s02-fix", text, /Fix \d+ thing/);
  writeResult(out, { phase: "setup", ...partial, fallback: true });
  await browser.close().catch(() => undefined);
  process.exit(3);
}

// Ready path through the fixtures from here on: open the full list (when
// the runner passed anything) and prove the row count is consistent.
if (passed > 0 && (await page.getByRole("button", { name: "Show all checks" }).count()) > 0) {
  await clickButton(page, out, "s02-all", "Show all checks");
  await new Promise((r) => setTimeout(r, 3000));
  text = await bodyText(page);
}
const total = await rowCount();
if (total <= 0 || (passed > 0 && total !== passed + issueCount)) {
  fail(out, `s02: inconsistent row count (passed=${passed}, issues=${issueCount}, total=${total})`);
}
const verdict = { verdict: "ready", passed, issueCount, total };
fs.writeFileSync(path.join(out, "verdict.json"), JSON.stringify(verdict, null, 2) + "\n");
await snap(page, out, "s02");
await clickButton(page, out, "s02", "Next");

// s04: license first line + third-party notices, then I accept.
text = await waitText(page, out, "s04", "Read the license, then select I accept.", 120000);
mustInclude(out, "s04", text, ["Elastic License 2.0", "Third-party notices"]);
await snap(page, out, "s04-top");
await page.getByRole("checkbox", { name: "I accept" }).check();
await clickButton(page, out, "s04", "Next");

// s05 only when the check asked for Prepare this PC (C26 auto).
text = await waitText(page, out, "s05-or-s06", [/Restart this PC once|This PC is still ready\. Setup checked it again\./], 180000);
await snap(page, out, "s05-or-s06");
if (text.includes("Restart this PC once")) {
  mustInclude(out, "s05", text, "Virtual Machine Platform and Windows Subsystem for Linux (WSL) are ready on this PC.");
  await clickButton(page, out, "s05", "Next");
  text = await waitText(page, out, "s06", "This PC is still ready. Setup checked it again.", 180000);
}

// s06: the recheck passes on the ready runner.
mustInclude(out, "s06", text, "This PC is still ready. Setup checked it again.");
await snap(page, out, "s06");
await clickButton(page, out, "s06", "Continue");

// s07: the drive list equals the runner's eligible drives (from expect.json).
text = await waitText(page, out, "s07", /^(?![\s\S]*Reading\.\.\.)[\s\S]*Where to keep your data/, 120000);
await snap(page, out, "s07");
if (expect !== null) {
  const shown = await page.evaluate(() => {
    const group = document.querySelector('div[aria-label="data-drive"]');
    if (group === null) return [];
    return [...group.querySelectorAll('input[type="radio"]')].map((el) => el.value);
  });
  const wanted = (expect.drives ?? []).map((d) => `${d.letter.replace(/:$/, "")}:\\SlateOps`).sort();
  if (JSON.stringify([...shown].sort()) !== JSON.stringify(wanted)) {
    fail(out, `s07: drive list [${shown}] does not equal the eligible drives [${wanted}]`);
  }
  mustInclude(out, "s07", text, [`Folder: ${expect.dataRoot}`, "Most space", "GB free"]);
}
await clickButton(page, out, "s07", "Next");

// A drive whose root lets other users change it is refused by the real
// data-check (S91-2). A user then picks another drive; so does the driver.
let dataDrive = expect === null ? "" : expect.dataDrive;
{
  const after = await waitText(page, out, "s07-next", [/Your organization|Setup cannot keep your data/], 120000);
  if (after.includes("Setup cannot keep your data")) {
    await snap(page, out, "s07-refused");
    const values = await page.evaluate(() =>
      [...document.querySelectorAll('div[aria-label="data-drive"] input[type="radio"]')].map((el) => el.value));
    const other = values.find((v) => !v.startsWith(dataDrive.replace(/:$/, "")));
    if (other === undefined) fail(out, `s07: the only drive was refused: ${after.split("\n").find((l) => l.startsWith("Setup cannot keep")) ?? ""}`);
    await page.locator('div[aria-label="data-drive"] label', { hasText: other.slice(0, 2) }).first().click();
    dataDrive = other.slice(0, 2);
    await clickButton(page, out, "s07", "Next");
  }
}

// s08: live validation first, then the real answers.
text = await waitText(page, out, "s08", "Your organization", 120000);
await snap(page, out, "s08");
await page.getByLabel("Organization name").fill(ORG);
await page.getByLabel("Your name").fill(YOU);
await page.getByLabel("Your email address").fill("not-an-email");
text = await bodyTextOf(page);
mustInclude(out, "s08-validation", text, "Enter an email address, for example maria@example.com.");
await page.getByLabel("Your email address").fill(EMAIL);
await page.getByLabel("Password", { exact: true }).fill("short");
text = await bodyTextOf(page);
mustInclude(out, "s08-validation", text, "Use 12 to 72 characters.");
await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
await page.getByLabel("Type the password again").fill(PASSWORD + "x");
text = await bodyTextOf(page);
mustInclude(out, "s08-validation", text, "The two passwords are not the same. Type them again.");
await page.getByLabel("Type the password again").fill(PASSWORD);
text = await bodyTextOf(page);
mustInclude(out, "s08", text, "Address for PCs and phones: https://test-org.local");
await snap(page, out, "s08-filled");
await clickButton(page, out, "s08", "Next");

// s10: backup drive (another drive when one exists, else the data drive
// with the acknowledged checkbox).
text = await waitText(page, out, "s10", "Where to keep backups", 120000);
await snap(page, out, "s10");
if (/No other drive was found on this PC/.test(text)) {
  const confirm = text.match(/I understand: if drive ([A-Z]:) breaks/)?.[1];
  if (confirm === undefined) fail(out, "s10: single-drive confirm text missing");
  await page.getByRole("checkbox", { name: /I understand: if drive/ }).check();
} else {
  // Another drive than the data drive, like a user who has two drives.
  const backupValues = await page.evaluate(() =>
    [...document.querySelectorAll('input[name="backup-drive"]')].map((el) => el.value));
  const backup = backupValues.find((v) => v.replace(/:$/, "") !== dataDrive.replace(/:$/, ""));
  if (backup !== undefined) await page.locator("label", { hasText: backup }).first().click();
}
await clickButton(page, out, "s10", "Next");

// s11: the summary shows the typed values.
text = await waitText(page, out, "s11", "Ready to install", 120000);
mustInclude(out, "s11", text, [
  `Organization: ${ORG}`,
  `Administrator: ${EMAIL}. You sign in with this address.`,
  "Address for PCs and phones: https://test-org.local",
]);
await snap(page, out, "s11");
await clickButton(page, out, "s11", "Install");

// s12: all six milestones advance (sampled while the fixture runs; the
// program-folder copy keeps s12 up for seconds, but sample fast anyway).
const seen = new Set();
{
  const deadline = Date.now() + (failing ? 600000 : 900000);
  for (;;) {
    await new Promise((r) => setTimeout(r, 500));
    let current = "";
    try {
      current = await page.evaluate(() => (document.body === null ? "" : document.body.innerText));
    } catch {
      break;
    }
    for (const title of MILESTONES) if (current.includes(title)) seen.add(title);
    if (/Save your recovery key|Setup stopped/.test(current)) break;
    if (Date.now() > deadline) {
      await snap(page, out, "s12-timeout");
      fail(out, "s12: the install neither finished nor failed within the limit");
    }
  }
}
await snap(page, out, "s12-end");
if (!failing) {
  for (const title of MILESTONES) {
    if (!seen.has(title)) fail(out, `s12: milestone never shown: ${title}`);
  }
  fs.writeFileSync(path.join(out, "milestones.json"), JSON.stringify([...seen], null, 2) + "\n");
  // s14: the fake fixture key, save/discard, then on.
  // Diagnostic: ask the host for the key a few times from the moment the key
  // screen is up, and keep the answers (the test key itself is masked).
  {
    const probes = [];
    const started = Date.now();
    for (const wait of [0, 500, 1500, 3000, 6000]) {
      await new Promise((r) => setTimeout(r, wait === 0 ? 0 : 500 + wait / 3));
      const answer = await page.evaluate(
        (n) =>
          new Promise((resolve) => {
            const w = window.chrome.webview;
            const id = `probe-${n}`;
            const handler = (e) => {
              if (e.data !== null && typeof e.data === "object" && e.data.id === id) {
                w.removeEventListener("message", handler);
                resolve(JSON.stringify(e.data));
              }
            };
            w.addEventListener("message", handler);
            w.postMessage({ v: 1, id, type: "call", method: "recovery.get", params: {} });
            setTimeout(() => resolve("no answer in 5 s"), 5000);
          }),
        wait,
      );
      probes.push({ afterMs: Date.now() - started, answer: String(answer).replace(/"key":"[^"]*"/, '"key":"<present>"').replace(/"groups":"[^"]*"/, '"groups":"<present>"') });
    }
    fs.writeFileSync(path.join(out, "recovery-probe.json"), JSON.stringify(probes, null, 2) + "\n");
  }
  text = await waitText(page, out, "s14", ["Save your recovery key", FAKE_KEY], 120000);
  mustInclude(out, "s14", text, FAKE_KEY);
  await snap(page, out, "s14");
  await page.getByRole("checkbox", { name: "I printed or saved the recovery key" }).check();
  await clickButton(page, out, "s14", "Finish");
  // s15: the address, admin email and security code from the fixture.
  text = await waitText(page, out, "s15", "Slate Operations is ready", 180000);
  await snap(page, out, "s15-top");
  mustInclude(out, "s15", text, [
    "https://test-org.local",
    EMAIL,
    `Security code: ${SECURITY}. The phone page shows the same code.`,
  ]);
  await snap(page, out, "s15");
  await clickButton(page, out, "s15", "Finish");
} else {
  // Negative path: the failing install fixture -> s13, no registration.
  text = await waitText(page, out, "s13", "Setup stopped", 180000);
  mustInclude(out, "s13", text, "Setup could not set up the database.");
  await snap(page, out, "s13");
}
writeResult(out, { phase: "setup", failing, ...verdict, fallback: false, milestones: [...seen] });
await browser.close().catch(() => undefined);
process.exit(0);

async function bodyTextOf(p) {
  return await p.evaluate(() => (document.body === null ? "" : document.body.innerText));
}
