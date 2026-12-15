// Contract fixture tests: every JSON under app/contract/ (excluding
// schema/) parses, holds $source, and matches its shape (I-CON-1).
// The UI contract.test.ts mirrors these checks.
using System.Text.Json.Nodes;

public sealed class ContractSchemaTests
{
    private static readonly string[] ExpectedFixtures =
    {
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
    };

    private static string ContractDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null)
        {
            var candidate = Path.Combine(dir.FullName, "infra", "windows", "installer", "app", "contract");
            if (Directory.Exists(candidate))
            {
                return candidate;
            }
            var marker = Path.Combine(dir.FullName, "infra", "windows", "installer", "app", "host", "SlateOpsApp.sln");
            if (File.Exists(marker))
            {
                return Path.Combine(dir.FullName, "infra", "windows", "installer", "app", "contract");
            }
            dir = dir.Parent;
        }
        throw new InvalidOperationException("contract dir not found");
    }

    [Fact]
    public void MinimumFixtureListExists()
    {
        var root = ContractDir();
        foreach (var rel in ExpectedFixtures)
        {
            Assert.True(File.Exists(Path.Combine(root, rel)), rel);
        }
    }

    [Fact]
    public void EveryFixtureParsesHasSourceAndMatchesShape()
    {
        var root = ContractDir();
        var files = Directory.GetFiles(root, "*.json", SearchOption.AllDirectories)
            .Where(p => !p.Contains($"{Path.DirectorySeparatorChar}schema{Path.DirectorySeparatorChar}"))
            .OrderBy(p => p, StringComparer.Ordinal)
            .ToList();
        Assert.NotEmpty(files);
        foreach (var file in files)
        {
            var rel = Path.GetRelativePath(root, file);
            JsonNode? node;
            try
            {
                node = JsonNode.Parse(File.ReadAllText(file));
            }
            catch (Exception ex)
            {
                Assert.Fail($"{rel} is valid JSON: {ex.Message}");
                return;
            }
            var obj = Assert.IsType<JsonObject>(node);
            var source = obj["$source"]?.GetValue<string>();
            Assert.True(source != null && (source.StartsWith("derived:", StringComparison.Ordinal) || source.StartsWith("recorded:", StringComparison.Ordinal)), $"{rel} has $source");
            var text = File.ReadAllText(file);
            if (text.Contains("PRIVATE KEY", StringComparison.Ordinal))
            {
                Assert.Contains("FAKE", text, StringComparison.Ordinal);
            }
            Assert.DoesNotContain("BEGIN RSA PRIVATE KEY", text, StringComparison.Ordinal);
            var top = rel.Split(Path.DirectorySeparatorChar)[0];
            if (top == "helper")
            {
                Assert.True(obj["code"]?.GetValue<string>()?.Length > 0, $"{rel} code");
                Assert.True(obj["message_key"]?.GetValue<string>()?.Length > 0, $"{rel} message_key");
                Assert.True(obj["action"]?.GetValue<string>()?.Length > 0, $"{rel} action");
                Assert.True(obj["run_id"]?.GetValue<string>()?.Length > 0, $"{rel} run_id");
            }
            else if (top == "job")
            {
                var code = obj["code"]?.GetValue<string>();
                Assert.True(code is "done" or "waiting", $"{rel} code");
                var values = Assert.IsType<JsonObject>(obj["values"]);
                if (code == "done")
                {
                    var exec = Assert.IsType<JsonObject>(values["exec"]);
                    Assert.True(exec["job"]?.GetValue<string>()?.Length > 0, $"{rel} exec.job");
                    Assert.True(exec["exit_code"] is JsonValue, $"{rel} exec.exit_code");
                    Assert.True(exec["code"]?.GetValue<string>()?.Length > 0, $"{rel} exec.code");
                }
                else
                {
                    Assert.True(values["last_task_result"] is JsonValue, $"{rel} waiting last_task_result");
                    Assert.True(values["logon_failed"] is JsonValue, $"{rel} waiting logon_failed");
                }
            }
            else if (top == "pipe")
            {
                Assert.True(obj["code"]?.GetValue<string>()?.Length > 0, $"{rel} code");
            }
            else if (top == "ipc")
            {
                if (rel.StartsWith("ipc" + Path.DirectorySeparatorChar + "app.init", StringComparison.Ordinal))
                {
                    Assert.True(obj["mode"]?.GetValue<string>()?.Length > 0, $"{rel} mode");
                    Assert.True(obj["version"]?.GetValue<string>()?.Length > 0, $"{rel} version");
                    Assert.True(obj["runId"]?.GetValue<string>()?.Length > 0, $"{rel} runId");
                    Assert.IsType<JsonObject>(obj["entry"]);
                }
                else
                {
                    Assert.Equal(1, obj["v"]?.GetValue<int>());
                    Assert.Equal("result", obj["type"]?.GetValue<string>());
                }
            }
            else if (top == "events")
            {
                Assert.Equal(1, obj["v"]?.GetValue<int>());
                Assert.Equal("event", obj["type"]?.GetValue<string>());
                Assert.True(obj["event"]?.GetValue<string>()?.Length > 0, $"{rel} event");
                Assert.IsType<JsonObject>(obj["data"]);
            }
            else if (top == "flows")
            {
                Assert.True(obj["flow"]?.GetValue<string>()?.Length > 0, $"{rel} flow");
                var script = Assert.IsType<JsonArray>(obj["script"]);
                var emits = Assert.IsType<JsonArray>(obj["emits"]);
                Assert.NotEmpty(emits);
                foreach (var step in script)
                {
                    var item = Assert.IsType<JsonObject>(step);
                    Assert.IsType<JsonObject>(item["expect"]);
                    Assert.True(item["reply"]?.GetValue<string>()?.Length > 0, $"{rel} reply");
                }
                foreach (var message in emits)
                {
                    var envelope = Assert.IsType<JsonObject>(message);
                    Assert.Equal(1, envelope["v"]?.GetValue<int>());
                    Assert.Equal("event", envelope["type"]?.GetValue<string>());
                    Assert.True(envelope["event"]?.GetValue<string>()?.Length > 0, $"{rel} emits event");
                    Assert.IsType<JsonObject>(envelope["data"]);
                }
            }
        }
    }
}
