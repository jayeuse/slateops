// Mock-host scenario fixtures. One scenario names one screen or state from
// the R1 inventory (phase0/R1-contract.md section 1). The mock host answers
// helper.run / exec.* / recovery.* / dialog.* calls from these fixtures and
// emits the scripted events, so every screen renders without Windows.
// Selected with ?mock=<name> in dev and test builds only.

import type { Mode } from "./client";

export interface ScenarioCheckItem {
  code: string;
  name: string;
  cls: "pass" | "fix" | "warn" | "advice" | "stop";
  message?: string;
}

export interface ScenarioDrive {
  letter: string;
  label: string;
  freeGb: number;
  fixedNtfs: boolean;
}

export interface ProgressScriptItem {
  delayMs: number;
  kind: "progress" | "slow" | "done";
  job?: string;
  key?: string;
  n?: number;
  total?: number;
  state?: "start" | "done";
  afterMs?: number;
  ok?: boolean;
  code?: string;
  detail?: string;
}

export interface Scenario {
  mode: Mode;
  screen: string;
  seed: Record<string, unknown>;
  helper: Record<string, Record<string, unknown>>;
  progressScript: ProgressScriptItem[];
  events: { delayMs: number; event: string; data: Record<string, unknown> }[];
}

const PASS = (code: string, name: string): ScenarioCheckItem => ({ code, name, cls: "pass" });

const READY_CHECKS: ScenarioCheckItem[] = [
  PASS("c01", "Windows version"),
  PASS("c02", "Windows edition"),
  PASS("c03", "Processor"),
  PASS("c04", "Virtualization"),
  PASS("c05", "Memory"),
  PASS("c07", "Free space"),
  PASS("c09", "Network connection"),
  PASS("c10", "Network type"),
  PASS("c12", "Internet"),
  PASS("c17", "Phones can find this PC"),
  PASS("c21", "Power"),
  PASS("c26", "Virtual Machine Platform and WSL"),
];

// C26 (Virtual Machine Platform/WSL) not ready: advice, so S02 stays
// "ready" and S04 routes to the S05 restart gate.
const RESTART_CHECKS: ScenarioCheckItem[] = READY_CHECKS.map((item) =>
  item.code === "c26"
    ? { ...item, cls: "advice" as const, message: "Setup will turn on Virtual Machine Platform, then restart this PC once." }
    : item,
);

const FIX_CHECKS: ScenarioCheckItem[] = [
  ...READY_CHECKS.slice(0, 7),
  {
    code: "c10",
    name: "Network type",
    cls: "fix",
    message: "Windows treats this network as Public. Slate Operations works only on a Private network, so other devices can reach this PC.",
  },
  {
    code: "c17",
    name: "Phones can find this PC",
    cls: "fix",
    message: "Phones and other PCs cannot find this PC by its address. A Windows setting blocks it.",
  },
  ...READY_CHECKS.slice(10),
];

const HOME_CHECKS: ScenarioCheckItem[] = [
  PASS("c01", "Windows version"),
  {
    code: "c02",
    name: "Windows edition",
    cls: "stop",
    message: "This PC has Windows 11 Home. Slate Operations needs Windows 11 Pro, Enterprise or Education.",
  },
  PASS("c03", "Processor"),
  PASS("c05", "Memory"),
];

const DRIVES: ScenarioDrive[] = [
  { letter: "C:", label: "Local Disk", freeGb: 28, fixedNtfs: true },
  { letter: "D:", label: "Data", freeGb: 239, fixedNtfs: true },
  { letter: "E:", label: "Backup", freeGb: 896, fixedNtfs: true },
];

function base(mode: Mode, screen: string, seed: Record<string, unknown> = {}): Scenario {
  return { mode, screen, seed, helper: {}, progressScript: [], events: [] };
}

const KEY = "ABCD-EFGH-IJKL-MNOP-QRST-UVWX";
const KEY_GROUPS = "ABCD EFGH IJKL MNOP QRST UVWX";

export const SCENARIOS: Record<string, Scenario> = {
  // ---- Setup ----
  "setup-fresh": base("setup", "s01"),
  "setup-unsafe-owner": base("setup", "s01", { unsafeCode: "unsafe_owner" }),
  "setup-unreadable": base("setup", "s01", { unsafeCode: "program_unreadable" }),
  "setup-check": base("setup", "s02", {
    running: true,
    action: "Checking: Internet (12 of 30).",
    stage: 3,
    elapsed: 41,
  }),
  "setup-check-ready": {
    ...base("setup", "s02", { verdict: "ready", items: READY_CHECKS, needsRestart: false }),
    helper: {},
    progressScript: [],
    events: [],
  },
  "setup-check-restart": base("setup", "s02", {
    verdict: "ready",
    items: RESTART_CHECKS,
    needsRestart: true,
    restartLine: "Setup will turn on Virtual Machine Platform, then restart this PC once.",
  }),
  "setup-check-fixes": base("setup", "s02", { verdict: "needs", fixCount: 2, items: FIX_CHECKS }),
  "setup-check-home": base("setup", "s03", { verdict: "not_suitable", items: HOME_CHECKS }),
  "setup-license": base("setup", "s04", {
    license:
      "Slate Operations license, version 1.0.\n\nYou may run Slate Operations on one PC in your organization.\n\nThird-party notices ship with the setup file.",
  }),
  "setup-restart": base("setup", "s05", {
    state: "restart",
    feature: "enabled_now",
    wsl: "installed",
    details: "WSL version 3.0.5.0. Virtual Machine Platform: enabled. WSL: installed.",
  }),
  "setup-restart-other-user": base("setup", "s05", {
    state: "restart",
    feature: "enabled_now",
    wsl: "installed",
    resumeCode: "resume_other_user",
    setupFile: "C:\\Users\\alex\\Downloads\\SlateOpsSetup-1.0.1.exe",
  }),
  "setup-restart-working": base("setup", "s05", { state: "working", action: "Turning on Virtual Machine Platform.", stage: 1 }),
  "setup-welcome-back": base("setup", "s06", { checking: false, stillReady: true, stoppedKey: false }),
  "setup-welcome-back-key": base("setup", "s06", { checking: false, stillReady: false, stoppedKey: true }),
  "setup-data": base("setup", "s07", { drives: DRIVES, selected: "E:\\SlateOps", folderTouched: false }),
  "setup-data-error-empty": base("setup", "s07", {
    drives: DRIVES,
    selected: "D:\\SlateOps",
    error: "This folder is not empty. Choose an empty folder.",
  }),
  "setup-data-error-small": base("setup", "s07", {
    drives: DRIVES,
    selected: "C:\\SlateOps",
    error: "This drive has 10 GB free. Slate Operations needs 15 GB. Choose another drive.",
  }),
  "setup-data-parent-unsafe": base("setup", "s07", {
    drives: DRIVES,
    selected: "D:\\Work\\SlateOps",
    error:
      "Setup cannot keep your data in D:\\Work\\SlateOps, because it cannot protect a folder above it. This is common for folders made in File Explorer. Setup can protect D:\\SlateOps for you.",
    useDefault: "D:\\SlateOps",
  }),
  "setup-data-kept": base("setup", "s07", {
    drives: DRIVES,
    selected: "D:\\SlateOps",
    kept: { name: "Riverside Learning", version: "1.0.0", keptOn: "12 December 2026", useKept: true },
  }),
  "setup-data-kept-newer": base("setup", "s07", {
    drives: DRIVES,
    selected: "D:\\SlateOps",
    kept: { name: "Riverside Learning", version: "1.1.0", keptOn: "12 December 2026", newer: true },
  }),
  "setup-data-kept-older": base("setup", "s07", {
    drives: DRIVES,
    selected: "D:\\SlateOps",
    kept: { name: "Riverside Learning", version: "0.9.0", keptOn: "3 November 2026", older: true },
  }),
  "setup-data-kept-unreadable": base("setup", "s07", {
    drives: DRIVES,
    selected: "D:\\SlateOps",
    kept: { name: "", version: "", keptOn: "", unreadable: true },
  }),
  "setup-org": base("setup", "s08", {}),
  "setup-org-errors": base("setup", "s08", {
    showErrors: true,
    orgName: "",
    yourName: "",
    email: "maria@example",
    password: "short",
    confirm: "different",
  }),
  "setup-org-in-use": {
    ...base("setup", "s08", { orgName: "Riverside Learning", shortNameOpen: true, slug: "riverside-learning" }),
    helper: { "name-check": { code: "in_use" } },
    progressScript: [],
    events: [],
  },
  "setup-org-shortname": base("setup", "s08", {
    orgName: "Riverside Learning Center for the Arts",
    shortNameOpen: true,
    slug: "riverside-learning-center-for",
  }),
  "setup-backup": base("setup", "s10", { drives: DRIVES, selected: "E:", dataDrive: "D:" }),
  "setup-backup-confirm": base("setup", "s10", {
    drives: DRIVES,
    selected: "D:",
    dataDrive: "D:",
    confirmNeeded: true,
    confirmed: false,
    confirmText: "I understand: if drive D: breaks, the data and the backups are both lost.",
  }),
  "setup-backup-error": base("setup", "s10", {
    drives: DRIVES,
    selected: "E:",
    dataDrive: "D:",
    error: "Slate Operations cannot write to the E: drive. Plug the drive in, or choose another drive.",
  }),
  "setup-ready": base("setup", "s11", {
    org: "Riverside Learning",
    admin: "maria@example.com",
    data: "E:\\SlateOps",
    backups: "F:\\SlateOps-backups",
    address: "https://riverside-learning.local",
  }),
  "setup-ready-kept": base("setup", "s11", {
    kept: { name: "Riverside Learning", version: "1.0.0", keptOn: "12 December 2026", useKept: true },
    data: "D:\\SlateOps",
    backups: "F:\\SlateOps-backups",
    address: "https://riverside-learning.local",
  }),
  "setup-install": {
    ...base("setup", "s12", {
      jobId: "job-install-1",
      kind: "install",
      weights: "120|30|10|60|60|60|540|30|330|60|15|10|120|30|15|180|120",
      stages:
        "Prepare the data folder|Add the hidden Windows account|Set the memory of the server part|Copy the server part|Start the server part|Receive the Slate Operations programs|Check the server part|Download the database and sign-in programs|Load the Slate Operations programs|Create the settings and passwords|Set up the secure connection|Set up the database|Start Slate Operations|Create your administrator account|Make the first backup|Finish on this PC",
      stage: 9,
      stageSeconds: 40,
      elapsed: 640,
      slow: false,
    }),
    helper: {},
    progressScript: [
      { delayMs: 60, kind: "progress", job: "install", key: "provision", n: 8, total: 13, state: "start" },
    ],
    events: [],
  },
  "setup-install-slow": {
    ...base("setup", "s12", {
      jobId: "job-install-1",
      kind: "install",
      weights: "120|30|10|60|60|60|540|30|330|60|15|10|120|30|15|180|120",
      stages:
        "Prepare the data folder|Add the hidden Windows account|Set the memory of the server part|Copy the server part|Start the server part|Receive the Slate Operations programs|Check the server part|Download the database and sign-in programs|Load the Slate Operations programs|Create the settings and passwords|Set up the secure connection|Set up the database|Start Slate Operations|Create your administrator account|Make the first backup|Finish on this PC",
      stage: 11,
      stageSeconds: 700,
      elapsed: 1500,
      slow: true,
    }),
    helper: {},
    progressScript: [{ delayMs: 60, kind: "slow", afterMs: 600000 }],
    events: [],
  },
  "setup-install-failed": base("setup", "s13", {
    stage: "Set up the database",
    text: "Setup could not set up the database.",
    code: "provisioning_failed",
    detail: "Code: provisioning_failed",
  }),
  "setup-install-fail-diskfull": base("setup", "s13", {
    stage: "Make the first backup",
    text: "The server part of Slate Operations has no free space left. Select Save report and send the file to Slate Operations support.",
    code: "disk_full",
    detail: "Code: disk_full",
  }),
  "setup-install-fail-nointernet": base("setup", "s13", {
    stage: "Load the Slate Operations programs",
    text: "The server part of Slate Operations cannot reach the internet to check the programs. Restart this PC, then start setup again.",
    code: "manifest_check_unreachable",
    detail: "Code: manifest_check_unreachable",
  }),
  "setup-key": {
    ...base("setup", "s14", { saved: false, checked: false, usb: [{ letter: "F:", label: "Backup USB" }] }),
    helper: {},
    progressScript: [],
    events: [{ delayMs: 80, event: "recovery.key", data: { key: KEY, groups: KEY_GROUPS } }],
  },
  "setup-key-making": base("setup", "s14", { making: true, usb: [] }),
  "setup-key-nousb": {
    ...base("setup", "s14", { saved: false, checked: false, usb: [] }),
    helper: {},
    progressScript: [],
    events: [{ delayMs: 80, event: "recovery.key", data: { key: KEY, groups: KEY_GROUPS } }],
  },
  "setup-done": base("setup", "s15", {
    address: "riverside-learning.local",
    email: "maria@example.com",
    code: "482 913",
  }),

  // ---- Update ----
  "update-available": base("update", "m05", {
    phase: "idle",
    installed: "1.0.0",
    next: "1.1.0",
  }),
  "update-running": {
    ...base("update", "m05", {
      jobId: "job-update-1",
      phase: "update",
      installed: "1.0.0",
      next: "1.1.0",
      kind: "update",
      weights: "600|300|300|120",
      stages: "Prepare the update|Make a backup|Update|Check that it works",
      stage: 3,
      stageSeconds: 120,
      elapsed: 900,
      slow: false,
    }),
    helper: {},
    progressScript: [
      { delayMs: 60, kind: "progress", job: "update", key: "images", n: 3, total: 8, state: "start" },
    ],
    events: [],
  },
  "update-rolledback": base("update", "m05", {
    phase: "rolled_back",
    installed: "1.0.0",
    next: "1.1.0",
    text: "The update did not work. Slate Operations went back to version 1.0.0. Everybody must sign in again.",
  }),
  "update-support": base("update", "m05", {
    phase: "support",
    installed: "1.0.0",
    next: "1.1.0",
    text: "The update did not finish, and Slate Operations could not go back by itself. Select Save report and send the file to Slate Operations support.",
  }),

  // ---- Maintenance ----
  "maintenance-running": base("maintenance", "m01", {
    status: "running",
    version: "1.0.1",
    address: "https://riverside-learning.local",
    emailSet: true,
  }),
  "maintenance-stopped": base("maintenance", "m01", {
    status: "stopped",
    version: "1.0.1",
    address: "https://riverside-learning.local",
    emailSet: true,
  }),
  "maintenance-support": base("maintenance", "m01", {
    status: "support",
    version: "1.0.1",
    address: "https://riverside-learning.local",
    emailSet: true,
  }),
  "maintenance-email-missing": base("maintenance", "m01", {
    status: "running",
    version: "1.0.1",
    address: "https://riverside-learning.local",
    emailSet: false,
  }),
  "maintenance-email": base("maintenance", "m02", { provider: "gmail", sent: false }),
  "maintenance-email-other": base("maintenance", "m02", { provider: "other", sent: false }),
  "maintenance-email-errors": base("maintenance", "m02", {
    provider: "other",
    sent: false,
    error: "The email provider did not accept the user name or password. Check them and try again.",
    errorField: "user",
  }),
  "maintenance-email-outlook": base("maintenance", "m02", { provider: "gmail", outlook: true, sent: false }),
  "maintenance-email-sent": base("maintenance", "m02", {
    provider: "gmail",
    sent: true,
    sentTo: "maria@example.com",
  }),
  "maintenance-backup": base("maintenance", "m03", { drives: DRIVES, selected: "F:", checking: false }),
  "maintenance-backup-key": {
    ...base("maintenance", "m03-key", { drive: "F:", first: true }),
    helper: {},
    progressScript: [],
    events: [{ delayMs: 80, event: "recovery.key", data: { key: KEY, groups: KEY_GROUPS } }],
  },
  "maintenance-backup-key-failed": base("maintenance", "m03", {
    drives: DRIVES,
    selected: "F:",
    keyFailed: true,
    keyFailedText: "Backups now go to F:, but setup could not make their recovery key. Select Make a new recovery key now.",
  }),
  "maintenance-key-confirm": base("maintenance", "m04-confirm", {}),
  "maintenance-key-new": {
    ...base("maintenance", "m04-key", { first: true }),
    helper: {},
    progressScript: [],
    events: [{ delayMs: 80, event: "recovery.key", data: { key: KEY, groups: KEY_GROUPS } }],
  },
  "maintenance-repair": base("maintenance", "m01-repair", {
    status: "repairing",
    kind: "repair",
    weights: "5|10|10|10|5|60|10",
    stages:
      "Check the security policy|Set a new password for the hidden account|Set up the start tasks|Set up Windows Firewall|Set the address on this PC|Start Slate Operations|Set the backup folder rights",
    stage: 4,
    stageSeconds: 12,
    elapsed: 35,
    slow: false,
  }),
  "maintenance-repair-failed": base("maintenance", "m01", {
    status: "running",
    version: "1.0.1",
    address: "https://riverside-learning.local",
    emailSet: true,
    repairFailed: "Repair did not finish. Select Save report and send the file to Slate Operations support.",
  }),
  "maintenance-restore-confirm": base("maintenance", "m01-restore-confirm", {}),
  "maintenance-restore-running": base("maintenance", "m01-restore-running", {
    kind: "restore",
    weights: "10|20|60|2|15|60|10",
    stages:
      "Find the latest backup|Stop Slate Operations|Restore the backup|Connect the restored data|Check the restored data|Start Slate Operations|Finish the restore",
    stage: 3,
    stageSeconds: 90,
    elapsed: 150,
    slow: false,
  }),
  "maintenance-restore-done": base("maintenance", "m01-restore-done", {
    when: "11 December 2026 at 2:00",
  }),
  "maintenance-adminpw": base("maintenance", "m01-adminpw", {}),
  "maintenance-adminpw-done": base("maintenance", "m01-adminpw", {
    done: true,
  }),
  "maintenance-adminpw-invalid": base("maintenance", "m01-adminpw", {
    error: "Slate Operations did not accept this password. Use 12 to 72 characters.",
  }),
  "maintenance-stop-confirm": base("maintenance", "m01-stop-confirm", {}),
  "maintenance-code": base("maintenance", "m01-code", {
    url: "http://riverside-learning.local/trust",
    code: "482 913",
  }),

  // ---- Uninstall ----
  "uninstall-keep": base("uninstall", "u01", {
    choice: "keep",
    dataFolder: "E:\\SlateOps\\kept",
    dataGb: 42,
    backupDrive: "F:",
    deleteBackups: false,
  }),
  "uninstall-delete": base("uninstall", "u01", {
    choice: "delete",
    dataFolder: "E:\\SlateOps\\kept",
    dataGb: 42,
    backupDrive: "F:",
    deleteBackups: false,
  }),
  "uninstall-confirm": base("uninstall", "u02", {
    backupsKept: true,
    backupDrive: "F:",
    confirmed: false,
  }),
  "uninstall-progress": base("uninstall", "u03", {
    kind: "uninstall",
    weights: "20|60|30",
    stages: "Stop Slate Operations|Move your data|Remove the program and its Windows settings",
    stage: 2,
    stageSeconds: 25,
    elapsed: 60,
    slow: false,
    line: "Moving your data to E:\\SlateOps\\kept",
  }),
  "uninstall-kept": base("uninstall", "u04", { result: "kept", dataFolder: "E:\\SlateOps\\kept" }),
  "uninstall-deleted": base("uninstall", "u04", { result: "deleted" }),
  "uninstall-leftovers": base("uninstall", "u04", { result: "deleted", leftovers: true }),
  "uninstall-keep-failed": base("uninstall", "u04", { result: "keep_failed" }),
};

export function scenarioNames(): string[] {
  return Object.keys(SCENARIOS).sort();
}
