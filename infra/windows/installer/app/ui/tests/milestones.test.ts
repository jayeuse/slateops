import { describe, expect, it } from "vitest";
import {
  FRESH_BG_ORDER,
  installStageMilestones,
  KEPT_BG_ORDER,
  MILESTONE_BY_JOB_KEY,
  milestoneFor,
  MILESTONE_TITLES,
  stepCopyKey,
} from "../src/progress/milestones";
import { barWeights, weightSum } from "../src/progress";
import { msg } from "../src/copy";

// Authoritative engine STEPS (packaging/engine/progress.py) plus the
// Windows-phase namespaces (StepText 'bg'/'pc'/'win'/'data'). Every key
// lands on exactly one milestone.
const ENGINE_STEPS: Record<string, string[]> = {
  receive: ["space", "stage", "signature", "check", "load", "keep"],
  prepare: ["systemd", "docker", "container", "networking", "time", "listeners", "interop", "mounts", "shells", "bundle"],
  prefetch: ["start_pull"],
  install: ["release", "folders", "images", "secrets", "env", "tls", "providers", "provision", "api", "caddy", "admin", "backup", "finish"],
  update: ["lock", "release", "space", "images", "backup", "env", "providers", "health", "provision", "api", "caddy", "switch"],
  recover: ["recover"],
  rollback: ["down", "restore", "rebind", "finalize", "start", "adopt"],
  restore: ["snapshot", "down", "restore", "rebind", "finalize", "start", "adopt"],
  stop: ["lock", "stop"],
  start: ["docker", "services"],
  "smtp-test": ["send", "stage"],
  "set-email": ["write", "auth"],
  "set-backup-target": ["unmount", "mount", "repository"],
  "new-recovery-key": ["mount", "key"],
  "log-bundle": ["facts", "snapshot", "bundle"],
  "prepare-uninstall": ["stop_timer", "stop_docker"],
  "renew-certificate": ["renew", "check", "trust", "reload"],
  "admin-password": ["reset"],
};

const WINDOWS_KEYS: Record<string, string[]> = {
  bg: ["service", "wslconfig", "import", "restore_kept", "import_kept", "start", "kept_status"],
  pc: ["unpack", "vmp", "wsl", "busy", "check"],
  data: ["unpack", "folder"],
  win: ["firewall", "hosts", "power", "lid", "trust", "https"],
};

describe("milestone titles (owner's brief order)", () => {
  it("names the six milestones in order", () => {
    expect([...MILESTONE_TITLES]).toEqual([
      "Preparing this PC",
      "Setting up the local environment",
      "Loading Slate Operations",
      "Securing the HTTPS connection",
      "Creating the first backup",
      "Finishing up",
    ]);
  });
});

describe("milestone coverage: every key assigned exactly once", () => {
  it("covers every engine STEPS key exactly once", () => {
    const expected = new Set<string>();
    for (const [job, keys] of Object.entries(ENGINE_STEPS)) {
      for (const key of keys) expected.add(`${job}:${key}`);
    }
    const actual = Object.keys(MILESTONE_BY_JOB_KEY);
    const engineActual = actual.filter((k) => {
      const job = k.split(":")[0] ?? "";
      return Object.prototype.hasOwnProperty.call(ENGINE_STEPS, job);
    });
    expect(new Set(engineActual)).toEqual(expected);
  });

  it("covers every Windows phase key exactly once", () => {
    const expected = new Set<string>();
    for (const [ns, keys] of Object.entries(WINDOWS_KEYS)) {
      for (const key of keys) expected.add(`${ns}:${key}`);
    }
    const actual = Object.keys(MILESTONE_BY_JOB_KEY).filter((k) => {
      const ns = k.split(":")[0] ?? "";
      return Object.prototype.hasOwnProperty.call(WINDOWS_KEYS, ns);
    });
    expect(new Set(actual)).toEqual(expected);
  });

  it("follows the brief's grouping", () => {
    expect(milestoneFor("wslconfig", "")).toBeNull();
    expect(milestoneFor("receive", "space")).toBe(1);
    expect(milestoneFor("prepare", "docker")).toBe(1);
    expect(milestoneFor("prefetch", "start_pull")).toBe(1);
    expect(milestoneFor("install", "release")).toBe(2);
    expect(milestoneFor("install", "secrets")).toBe(3);
    expect(milestoneFor("install", "tls")).toBe(3);
    expect(milestoneFor("install", "admin")).toBe(4);
    expect(milestoneFor("install", "backup")).toBe(4);
    expect(milestoneFor("install", "finish")).toBe(5);
    expect(milestoneFor("bg", "wslconfig")).toBe(0);
    expect(milestoneFor("win", "https")).toBe(3);
    expect(milestoneFor("win", "firewall")).toBe(0);
    expect(milestoneFor("update", "images")).toBe(2);
    expect(milestoneFor("nope", "nothing")).toBeNull();
  });
});

describe("step copy keys", () => {
  it("maps dashes to underscores", () => {
    expect(stepCopyKey("install", "admin")).toBe("step_install_admin");
    expect(stepCopyKey("smtp-test", "send")).toBe("step_smtp_test_send");
    expect(msg(stepCopyKey("install", "provision"))).toBe("Setting up the database.");
  });
});

describe("milestone weight partition still sums to the bar range", () => {
  it("covers every fresh bar slot exactly once", () => {
    const slots = installStageMilestones(false);
    expect(slots).toHaveLength(16);
    const weights = barWeights("install", FRESH_BG_ORDER).split("|").map(Number);
    expect(weights).toHaveLength(16);
    const total = weightSum(weights.join("|"), 1, weights.length);
    let covered = 0;
    const perMilestone = [0, 0, 0, 0, 0, 0];
    slots.forEach((m, i) => {
      const w = weights[i] ?? 0;
      covered += w;
      const bucket = perMilestone[m];
      perMilestone[m] = (bucket ?? 0) + w;
    });
    expect(covered).toBe(total);
    expect(total).toBeGreaterThan(0);
    // Every milestone owns at least one slot.
    for (const sum of perMilestone) expect(sum).toBeGreaterThan(0);
  });

  it("covers every kept bar slot exactly once", () => {
    const slots = installStageMilestones(true);
    expect(slots).toHaveLength(17);
    const weights = barWeights("install", KEPT_BG_ORDER).split("|").map(Number);
    expect(weights).toHaveLength(17);
    const total = weightSum(weights.join("|"), 1, weights.length);
    let covered = 0;
    for (let i = 0; i < slots.length; i += 1) covered += weights[i] ?? 0;
    expect(covered).toBe(total);
  });
});
