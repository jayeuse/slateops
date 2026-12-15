import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const contractDir = path.resolve(here, "../../contract");

const expectedFixtures: string[] = [
  "helper/state-check/absent.s01.json",
  "helper/state-check/safe.s01.json",
  "helper/state-check/safe.s01-cleanup.json",
  "helper/state-check/safe.s01-program-unreadable.json",
  "helper/state-check/safe.s02-welcome-back.json",
  "helper/state-check/safe.s06-s07.json",
  "helper/state-check/safe.s06-s14.json",
  "helper/state-check/safe.m01.json",
  "helper/state-check/safe.m05.json",
  "helper/state-check/unsafe_owner.json",
  "helper/check/ready.json",
  "helper/check/ready.c26-auto.json",
  "helper/check/fix.c10-c17.json",
  "helper/check/not_suitable.c03.json",
  "helper/check/fix.c04-firmware.json",
  "helper/check/fix.c29-leftovers.json",
  "helper/recheck/ready.json",
  "helper/drives/listed.two-fixed.json",
  "helper/drives/listed.none-eligible.json",
  "helper/kept-read/none.json",
  "helper/kept-read/kept.json",
  "helper/kept-read/kept_newer.json",
  "helper/kept-read/kept_older.json",
  "helper/kept-read/kept_unreadable.json",
  "helper/data-check/ready.json",
  "helper/data-check/not_empty.json",
  "helper/data-check/drive_not_fixed_ntfs.json",
  "helper/data-check/data_folder_parent_unsafe.json",
  "helper/prepare-data/ready.json",
  "helper/name-check/free.json",
  "helper/name-check/in_use.json",
  "helper/name-check/unreadable.json",
  "helper/drive-check/ready.json",
  "helper/drive-check/too_small.json",
  "helper/drive-check/not_writable.json",
  "helper/prepare-backup/ready.json",
  "helper/prepare-pc/prepared.restart.json",
  "helper/prepare-pc/prepared.no-restart.json",
  "helper/prepare-pc/failed.json",
  "helper/save-progress/saved.json",
  "helper/save-progress/resume_other_user.json",
  "helper/save-progress/resume_path_unsafe.json",
  "helper/save-progress/registered.json",
  "helper/restart/restarting.json",
  "helper/clear-resume/cleared.json",
  "helper/service/created.json",
  "helper/account-sid/found.json",
  "helper/start-boot/started.json",
  "helper/restore-kept/restored.json",
  "helper/kept-status/match.json",
  "helper/kept-status/mismatch.json",
  "helper/kept-return/returned.json",
  "helper/kept-done/done.json",
  "helper/time-zone/mapped.json",
  "helper/r7/clear.json",
  "helper/r7/policy.json",
  "helper/windows-steps/done.json",
  "helper/windows-steps/firewall_failed.json",
  "helper/https-check/ok.json",
  "helper/https-check/firewall_missing.json",
  "helper/engine-status/ok.running.json",
  "helper/engine-status/ok.stopped.json",
  "helper/engine-status/ok.busy.json",
  "helper/engine-status/not_started.json",
  "helper/engine-status/unreachable.json",
  "helper/security-code/found.json",
  "helper/repair/repaired.json",
  "helper/repair/logging_policy.json",
  "helper/provider-detect/gmail.json",
  "helper/provider-detect/outlook.json",
  "helper/provider-detect/other.json",
  "helper/start-with-windows-on/on.json",
  "helper/start-with-windows-off/off.json",
  "helper/update-prepare/copied.json",
  "helper/update-wsl/present.json",
  "helper/update-wsl/wsl_updated.json",
  "helper/update-wsl/engine_busy.json",
  "helper/update-done/copied.json",
  "helper/uninstall-info/info.json",
  "helper/uninstall-stop/stopped.json",
  "helper/uninstall-stop/keep_failed.json",
  "helper/uninstall-data/kept.json",
  "helper/uninstall-data/removed.json",
  "helper/uninstall-data/keep_failed.json",
  "helper/remove-windows/removed.json",
  "helper/remove-windows/removed_at_restart.json",
  "helper/remove-windows/leftovers.json",
  "helper/setup-remove-data/removed.json",
  "helper/setup-remove-data/keep_failed.json",
  "helper/remove-features/removed.json",
  "helper/job-stop/stopped.json",
  "helper/report-collect/collected.json",
  "helper/report-zip/saved.json",
  "helper/job/started.json",
  "job/wslconfig/ok.json",
  "job/import-distro/ok.json",
  "job/import-kept/ok.json",
  "job/receive/ok.json",
  "job/prepare/ok.json",
  "job/prefetch/ok.json",
  "job/receive/engine_busy.json",
  "job/receive/manifest_check_unreachable.json",
  "job/update/updated.json",
  "job/update/version_not_newer.json",
  "job/update/rolled_back.json",
  "job/update/needs_support.json",
  "job/update/insufficient_space.json",
  "job/set-email/email_set.json",
  "job/set-backup-target/backup_target_set.json",
  "job/admin-password/reset.json",
  "job/restore/restored.json",
  "job/stop/stopped.json",
  "job/start/started.json",
  "job/log-bundle/ok.json",
  "job/install/provisioning_failed.json",
  "job/install/insufficient_space.json",
  "job/_waiting.json",
  "job/_waiting.logon_failed.json",
  "pipe/install/installed.json",
  "pipe/install/installed.no-key.json",
  "pipe/new-recovery-key/ok.json",
  "pipe/pipe-test/echo.json",
  "pipe/smtp-test/smtp_passed.json",
  "pipe/smtp-test/smtp_auth_refused.json",
  "ipc/app.init/setup-s01.json",
  "ipc/app.init/setup-s01-cleanup.json",
  "ipc/app.init/setup-unsafe.json",
  "ipc/app.init/setup-s02-welcome-back.json",
  "ipc/app.init/setup-resume-s07.json",
  "ipc/app.init/setup-resume-s14.json",
  "ipc/app.init/maintenance-m01.json",
  "ipc/app.init/update-m05.json",
  "ipc/app.init/uninstall-u01.json",
  "ipc/app.init/maintenance-not-installed.json",
  "events/flow.step/started.json",
  "events/flow.line/progress.json",
  "events/flow.done/ok.json",
  "events/recovery.key/one.json",
  "flows/setup.check/ready.json",
  "flows/setup.check/fix-then-ready.json",
  "flows/setup.check/not-suitable.json",
  "flows/setup.preparePc/restart.json",
  "flows/setup.preparePc/no-restart.json",
  "flows/setup.preparePc/resume-other-user.json",
  "flows/setup.install/fresh-ok.json",
  "flows/setup.install/fresh-key-missing.json",
  "flows/setup.install/kept-ok.json",
  "flows/setup.install/kept-mismatch.json",
  "flows/setup.install/fail-prepare-data.json",
  "flows/setup.install/fail-install-provisioning.json",
  "flows/setup.install/fail-https.json",
  "flows/setup.install/cancel-mid-bg.json",
  "flows/setup.removal/close-ok.json",
  "flows/setup.removal/close-keep-failed.json",
  "flows/setup.removal/start-cleanup.json",
  "flows/setup.newKey/ok.json",
  "flows/setup.fix/fix-c10.json",
  "flows/setup.fix/fix-c17.json",
  "flows/setup.fix/fix-c29.json",
  "flows/setup.fix/lid.json",
  "flows/setup.restart/check.json",
  "flows/setup.restart/feature.json",
  "flows/setup.keySaved/ok.json",
  "flows/update.run/ok.json",
  "flows/update.run/busy-then-ok.json",
  "flows/update.run/rolled-back.json",
  "flows/update.run/slow.json",
  "flows/maint.status/ok.json",
  "flows/maint.status/not-started.json",
  "flows/maint.email/ok.json",
  "flows/maint.email/auth-refused.json",
  "flows/maint.email/r7-policy.json",
  "flows/maint.backup/ok.json",
  "flows/maint.newKey/ok.json",
  "flows/maint.repair/ok.json",
  "flows/maint.restore/ok.json",
  "flows/maint.restore/busy-retry.json",
  "flows/maint.adminPassword/ok.json",
  "flows/maint.power/stop.json",
  "flows/maint.power/start.json",
  "flows/report.save/with-linux.json",
  "flows/report.save/no-linux.json",
  "flows/uninstall.run/keep-ok.json",
  "flows/uninstall.run/delete-ok.json",
  "flows/uninstall.run/delete-backups.json",
  "flows/uninstall.run/keep-failed.json",
];

function listJsonFiles(dir: string, base: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const rel = path.join(base, name);
    if (statSync(full).isDirectory()) {
      if (base === "" && name === "schema") continue;
      listJsonFiles(full, rel, out);
    } else if (name.endsWith(".json")) {
      out.push(rel.split(path.sep).join("/"));
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkSource(value: unknown, rel: string): void {
  expect(isRecord(value), `${rel} parses to an object`).toBe(true);
  const record = value as Record<string, unknown>;
  expect(typeof record["$source"], `${rel} has $source`).toBe("string");
  const source = String(record["$source"]);
  expect(
    source.startsWith("derived:") || source.startsWith("recorded:"),
    `${rel} $source prefix`,
  ).toBe(true);
}

function checkNoRealSecrets(text: string, rel: string): void {
  if (text.includes("PRIVATE KEY")) {
    expect(text.includes("FAKE"), `${rel} PEM must be fake`).toBe(true);
  }
  expect(text.includes("BEGIN RSA PRIVATE KEY"), `${rel} no real PEM`).toBe(false);
}

describe("contract fixtures (INTEGRATION-SPEC 2.2/2.3, I-CON-1)", () => {
  it("contains every minimum fixture", () => {
    for (const rel of expectedFixtures) {
      expect(existsSync(path.join(contractDir, rel)), `missing ${rel}`).toBe(true);
    }
  });

  it("every fixture parses, has $source, and matches its shape", () => {
    const files: string[] = [];
    listJsonFiles(contractDir, "", files);
    expect(files.length).toBeGreaterThan(0);
    for (const rel of files.sort()) {
      const full = path.join(contractDir, rel);
      const text = readFileSync(full, "utf8");
      let value: unknown;
      try {
        value = JSON.parse(text) as unknown;
      } catch {
        expect(false, `${rel} is valid JSON`).toBe(true);
        continue;
      }
      checkSource(value, rel);
      checkNoRealSecrets(text, rel);
      expect(isRecord(value), `${rel} is an object`).toBe(true);
      const record = value as Record<string, unknown>;
      const top = rel.split("/")[0];
      if (top === "helper") {
        expect(typeof record["code"], `${rel} code`).toBe("string");
        expect(typeof record["message_key"], `${rel} message_key`).toBe("string");
        expect(typeof record["action"], `${rel} action`).toBe("string");
        expect(typeof record["run_id"], `${rel} run_id`).toBe("string");
      } else if (top === "job") {
        expect(typeof record["code"], `${rel} code`).toBe("string");
        expect(typeof record["message_key"], `${rel} message_key`).toBe("string");
        expect(isRecord(record["values"]), `${rel} values`).toBe(true);
        const values = record["values"] as Record<string, unknown>;
        if (record["code"] === "done") {
          expect(isRecord(values["exec"]), `${rel} values.exec`).toBe(true);
          const exec = values["exec"] as Record<string, unknown>;
          expect(typeof exec["job"], `${rel} exec.job`).toBe("string");
          expect(typeof exec["exit_code"], `${rel} exec.exit_code`).toBe("number");
          expect(typeof exec["code"], `${rel} exec.code`).toBe("string");
        } else {
          expect(typeof values["last_task_result"], `${rel} waiting last_task_result`).toBe(
            "number",
          );
          expect(typeof values["logon_failed"], `${rel} waiting logon_failed`).toBe("boolean");
        }
      } else if (top === "pipe") {
        expect(typeof record["code"], `${rel} code`).toBe("string");
      } else if (top === "ipc") {
        if (rel.startsWith("ipc/app.init/")) {
          expect(typeof record["mode"], `${rel} mode`).toBe("string");
          expect(typeof record["version"], `${rel} version`).toBe("string");
          expect(typeof record["runId"], `${rel} runId`).toBe("string");
          expect(isRecord(record["entry"]), `${rel} entry`).toBe(true);
        } else {
          expect(record["v"], `${rel} v`).toBe(1);
          expect(record["type"], `${rel} type`).toBe("result");
          expect(typeof record["ok"], `${rel} ok`).toBe("boolean");
        }
      } else if (top === "events") {
        expect(record["v"], `${rel} v`).toBe(1);
        expect(record["type"], `${rel} type`).toBe("event");
        expect(typeof record["event"], `${rel} event`).toBe("string");
        expect(isRecord(record["data"]), `${rel} data`).toBe(true);
      } else if (top === "flows") {
        expect(typeof record["flow"], `${rel} flow`).toBe("string");
        expect(Array.isArray(record["script"]), `${rel} script`).toBe(true);
        expect(Array.isArray(record["emits"]), `${rel} emits`).toBe(true);
        const script = record["script"] as unknown[];
        for (const step of script) {
          expect(isRecord(step), `${rel} script step`).toBe(true);
          const typed = step as Record<string, unknown>;
          expect(isRecord(typed["expect"]), `${rel} step.expect`).toBe(true);
          expect(typeof typed["reply"], `${rel} step.reply`).toBe("string");
        }
        const emits = record["emits"] as unknown[];
        expect(emits.length).toBeGreaterThan(0);
        for (const message of emits) {
          expect(isRecord(message), `${rel} emits entry`).toBe(true);
          const envelope = message as Record<string, unknown>;
          expect(envelope["v"], `${rel} emits v`).toBe(1);
          expect(envelope["type"], `${rel} emits type`).toBe("event");
          expect(typeof envelope["event"], `${rel} emits event`).toBe("string");
          expect(isRecord(envelope["data"]), `${rel} emits data`).toBe(true);
        }
      }
    }
  });

  it("every schema file is valid JSON", () => {
    const dir = path.join(contractDir, "schema");
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const f of files) {
      expect(() => { JSON.parse(readFileSync(path.join(dir, f), "utf8")); }, f).not.toThrow();
    }
  });

  it("uses fake secrets only", () => {
    const files: string[] = [];
    listJsonFiles(contractDir, "", files);
    for (const rel of files.sort()) {
      const text = readFileSync(path.join(contractDir, rel), "utf8");
      const matches = text.match(/"recovery_key"\s*:\s*"([^"]*)"/g) ?? [];
      for (const match of matches) {
        expect(match.includes("TEST-"), `${rel} recovery key is fake: ${match}`).toBe(true);
      }
    }
  });
});
