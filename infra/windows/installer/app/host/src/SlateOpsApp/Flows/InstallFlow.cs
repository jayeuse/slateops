// InstallFlow: setup.install, fresh and kept (spec 5.3 S12, 5.4).
// The exact step order, args, limits and ok-codes of the old wizard. Secrets
// (admin password), the recovery key and the CA certificate stay host-side:
// the password travels the pipe only, the PEM goes to a file inside RunDir,
// and the key is held silently for recovery.get. Cancel stops the running
// job (job-stop) and runs the removal before closing (AC-W3).
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal static class InstallFlow
{
    private const int InstallJobMinutes = 45;
    private const int BgJobMinutes = 15;
    private const int PipeTestMinutes = 2;

    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, JsonObject? p, CancellationToken ct)
    {
        var answers = p?["answers"] as JsonObject;
        var dataRoot = FlowHost.Param(p, "dataRoot");
        var backupDrive = FlowHost.Param(p, "backupDrive")?.ToUpperInvariant();
        var kept = p?["kept"]?.GetValue<bool?>() ?? false;
        if (string.IsNullOrEmpty(dataRoot))
            throw new FlowParamsException("params_invalid");
        string label;
        string? orgName;
        string? yourName = null;
        string? email = null;
        if (!kept)
        {
            orgName = FlowHost.Param(answers, "orgName");
            yourName = FlowHost.Param(answers, "yourName");
            email = FlowHost.Param(answers, "email");
            label = FlowHost.Param(answers, "label") ?? "";
            if (string.IsNullOrEmpty(orgName) || string.IsNullOrEmpty(yourName) ||
                string.IsNullOrEmpty(email) || label == "")
                throw new FlowParamsException("params_invalid");
            if (!Validators.ValidLabel(label) || !Validators.ValidEmail(email))
                throw new FlowParamsException("params_invalid");
            if (label != Validators.DefaultSlug(orgName))
                throw new FlowParamsException("params_invalid");
            if (string.IsNullOrEmpty(backupDrive) || !AllowLists.DrivePattern.IsMatch(backupDrive))
                throw new FlowParamsException("params_invalid");
        }
        else
        {
            orgName = FlowHost.Param(answers, "orgName");
            if (string.IsNullOrEmpty(orgName))
                throw new FlowParamsException("params_invalid");
            label = Validators.DefaultSlug(orgName);
        }
        var host = label + ".local";
        var address = "https://" + host;
        try
        {
            return kept
                ? await RunKept(s, ctx, r, dataRoot, orgName, host, address, ct).ConfigureAwait(false)
                : await RunFresh(s, ctx, r, answers!, dataRoot, backupDrive!,
                    label, host, address, email!, yourName!, orgName!, ct).ConfigureAwait(false);
        }
        catch (FlowStepException ex)
        {
            return r.DoneFailed(ex.Code, ex.Stage,
                ex.TextKey is null ? null : FlowShared.TextValues(ex.TextKey, ex.TextArg), ex.Detail);
        }
        catch (OperationCanceledException)
        {
            // Cancel during S12: stop the running job, then the removal. The
            // steps already emitted stay; the removal batches after them and
            // the run ends cancelled (AC-W3). The cancelled job-stop counts
            // as its own unit only when it actually fired.
            if (r.JobStopIssued) r.SilentUnit();
            await RemovalFlow.Run(s, ctx, r, after: "close", emitDone: false).ConfigureAwait(false);
            throw;
        }
    }

    private static async Task<JsonObject> RunFresh(
        HostServices s, FlowContext ctx, FlowRunner r,
        JsonObject answers, string dataRoot, string backupDrive,
        string label, string host, string address, string email, string yourName, string orgName,
        CancellationToken ct)
    {
        if (!FlowShared.PayloadPresent(s.HelperRoot, FlowShared.InstallPayloadPatterns))
            return FailPrep(r, "payload_part_missing", dataRoot);
        // Try again after a failed step continues at that step: the steps that
        // already finished in this session are not run again.
        var memory = s.InstallDone;
        memory.Begin(dataRoot, label);
        if (!memory.IsDone("data"))
        {
            var data = await r.HelperAsync("data", 0, 0, "prepare-data", Limits.DataLimitMs,
                new Dictionary<string, string?> { ["dataRoot"] = dataRoot, ["label"] = label }, ct: ct)
                .ConfigureAwait(false);
            if (data.TimedOut || data.Code != "ready")
                return FailPrep(r, data.TimedOut ? "helper_timeout" : data.Code == "" ? "helper_failed" : data.Code, dataRoot);
            memory.VhdGb = FlowShared.VhdSizeGb(FlowRunner.ParseObject(data.Raw)?["values"] as JsonObject);
            memory.Mark("data");
        }
        var vhdGb = memory.VhdGb;
        if (!memory.IsDone("service"))
        {
            await BgServiceAccount(s, ctx, r, dataRoot, ct).ConfigureAwait(false);
            memory.Mark("service");
        }
        // wslconfig through prefetch: 15-minute engine jobs (W:4146-4150).
        if (!memory.IsDone("wslconfig"))
        {
            await BgJob(r, "wslconfig", 0, "wslconfig", null, ct).ConfigureAwait(false);
            memory.Mark("wslconfig");
        }
        if (!memory.IsDone("import"))
        {
            await BgJob(r, "import", 0, "import-distro", null, ct).ConfigureAwait(false);
            memory.Mark("import");
        }
        if (!memory.IsDone("boot"))
        {
            var boot = await r.HelperAsync("boot", 0, 0, "start-boot", Limits.HelperLimitMs, ct: ct)
                .ConfigureAwait(false);
            if (boot.TimedOut || boot.Code != "started")
                return FailPrep(r, boot.TimedOut ? "helper_timeout" : boot.Code == "" ? "helper_failed" : boot.Code, dataRoot);
            memory.Mark("boot");
        }
        await BgReceive(ctx, r, new JsonObject { ["run_id"] = ctx.RunId, ["setup_version"] = s.Version }, ct)
            .ConfigureAwait(false);
        await BgJob(r, "prepare", 1, "prepare",
            new JsonObject { ["run_id"] = ctx.RunId, ["version"] = s.Version }, ct).ConfigureAwait(false);
        await BgJob(r, "prefetch", 1, "prefetch",
            new JsonObject { ["run_id"] = ctx.RunId, ["version"] = s.Version }, ct).ConfigureAwait(false);
        var backup = await r.HelperAsync("backup", 2, 2, "prepare-backup", Limits.InstallStepMs,
            new Dictionary<string, string?> { ["drive"] = backupDrive }, ct: ct).ConfigureAwait(false);
        if (backup.TimedOut || backup.Code != "ready")
            return r.DoneFailed(backup.TimedOut ? "helper_timeout" : backup.Code == "" ? "helper_failed" : backup.Code,
                7, FlowShared.TextValues("s12_backup_failed", backupDrive));
        var save = await r.HelperAsync("save", 2, 2, "save-progress", Limits.InstallStepMs,
            new Dictionary<string, string?> { ["stage"] = "install_started" }, ct: ct).ConfigureAwait(false);
        if (save.TimedOut)
            return r.DoneFailed("helper_timeout", 0, FlowShared.TextValues("s12_av_blocked"));
        var tz = await r.HelperAsync("timezone", 2, 2, "time-zone", Limits.InstallStepMs, ct: ct)
            .ConfigureAwait(false);
        if (tz.TimedOut)
            return r.DoneFailed("helper_timeout", 0, FlowShared.TextValues("s12_av_blocked"));
        var iana = FlowRunner.JsonString(FlowRunner.ParseObject(tz.Raw), "values", "iana") ?? "";
        var challenge = FlowShared.PipeChallenge(ctx.RandomBytes32);
        var pipeTest = await r.JobAsync("pipetest", 2, 2, "pipe-test", PipeTestMinutes,
            System.Text.Json.Nodes.JsonValue.Create(challenge), ct: ct).ConfigureAwait(false);
        if (!pipeTest.Done.Ok || !PipeOk(pipeTest.Done, challenge))
            return FailChannel(r, pipeTest.Done);
        var r7 = await r.HelperAsync("r7", 2, 2, "r7", Limits.InstallStepMs, ct: ct)
            .ConfigureAwait(false);
        var r7fail = R7Fail(r, r7);
        if (r7fail is not null) return r7fail;
        var adminPassword = r.TakeSecret(SecretNames.AdminPassword);
        if (adminPassword == "")
            throw new FlowParamsException("params_invalid");
        var installInput = new JsonObject
        {
            ["run_id"] = ctx.RunId,
            ["version"] = s.Version,
            ["answers"] = new JsonObject
            {
                ["business_name"] = orgName,
                ["slug"] = label,
                ["admin_email"] = email,
                ["admin_username"] = Validators.UserFromName(yourName, email),
                ["public_host"] = host,
                ["backup_target"] = backupDrive + "\\SlateOps-backups",
                ["data_vhd_max_gb"] = vhdGb,
                ["time_zone"] = iana,
            },
            ["admin_password"] = adminPassword,
        };
        var install = await r.JobAsync("install", 2, 5, "install", InstallJobMinutes, installInput, ct: ct)
            .ConfigureAwait(false);
        if (!install.Done.Ok)
            return FailInstall(r, install.Done, backupDrive, address);
        var key = ExecDoneHandler.StoreRecoveryKeySilent(s, install.Done.Result);
        var pipe = FlowRunner.ParseObject(PipeText(install.Done));
        var pem = FlowRunner.JsonString(pipe, "ca_certificate_pem") ?? "";
        var securityCode = FlowRunner.JsonString(pipe, "ca_security_code");
        var pemPath = HelperRunner.WriteRunFile(s.RunDir, "ca.pem",
            System.Text.Encoding.ASCII.GetBytes(pem));
        var lidSwitches = s.LidHeld ? new[] { HelperSwitch.Lid } : null;
        var windows = await r.HelperAsync("windows", 5, 5, "windows-steps", Limits.InstallStepMs,
            files: new[] { new HelperFileArg("PemFile", pemPath) }, switches: lidSwitches, ct: ct)
            .ConfigureAwait(false);
        if (windows.TimedOut || windows.Code != "done")
        {
            var code = windows.TimedOut ? "helper_timeout" : windows.Code == "" ? "helper_failed" : windows.Code;
            var firewall = code.Contains("firewall", StringComparison.Ordinal);
            return r.DoneFailed(code, 8,
                FlowShared.TextValues(firewall ? "s12_firewall" : "s12_not_ready"),
                install.Done.Detail);
        }
        securityCode ??= FlowRunner.JsonString(
            FlowRunner.ParseObject(windows.Raw), "values", "security_code");
        var https = await r.HelperAsync("https", 5, 5, "https-check", Limits.InstallStepMs, ct: ct)
            .ConfigureAwait(false);
        if (https.TimedOut || https.Code != "ok")
        {
            var code = https.TimedOut ? "helper_timeout" : https.Code == "" ? "helper_failed" : https.Code;
            if (code == "firewall_missing")
                return r.DoneFailed(code, 8, FlowShared.TextValues("s12_firewall"), install.Done.Detail);
            return r.DoneFailed(code, 8, FlowShared.TextValues("s12_https", address), install.Done.Detail);
        }
        ProgramFolderApply(s, ctx, "install", label);
        await r.HelperAsync("save", 5, 5, "save-progress", Limits.HelperLimitMs,
            new Dictionary<string, string?> { ["stage"] = "install_finished" }, ct: ct).ConfigureAwait(false);
        memory.Reset();
        return r.DoneOk("ok", new JsonObject
        {
            ["address"] = address,
            ["adminEmail"] = email,
            ["securityCode"] = securityCode ?? "",
            ["keyReady"] = key != "",
        });
    }

    private static async Task<JsonObject> RunKept(
        HostServices s, FlowContext ctx, FlowRunner r,
        string dataRoot, string orgName, string host, string address, CancellationToken ct)
    {
        if (!FlowShared.PayloadPresent(s.HelperRoot, FlowShared.InstallPayloadPatterns))
            return FailPrep(r, "payload_part_missing", dataRoot);
        var data = await r.HelperAsync("data", 0, 0, "prepare-data", Limits.DataLimitMs,
            new Dictionary<string, string?> { ["dataRoot"] = dataRoot },
            new[] { HelperSwitch.UseKept }, ct: ct).ConfigureAwait(false);
        if (data.TimedOut || data.Code != "ready")
            return FailPrep(r, data.TimedOut ? "helper_timeout" : data.Code == "" ? "helper_failed" : data.Code, dataRoot);
        await BgServiceAccount(s, ctx, r, dataRoot, ct).ConfigureAwait(false);
        await BgJob(r, "wslconfig", 0, "wslconfig", null, ct).ConfigureAwait(false);
        var restore = await r.HelperAsync("restore", 0, 0, "restore-kept",
            Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
        if (restore.TimedOut || restore.Code != "restored")
            return FailPrep(r, restore.TimedOut ? "helper_timeout" : restore.Code == "" ? "helper_failed" : "kept_mismatch", dataRoot);
        await BgJob(r, "import", 0, "import-kept", null, ct).ConfigureAwait(false);
        var boot = await r.HelperAsync("boot", 0, 0, "start-boot", Limits.HelperLimitMs, ct: ct)
            .ConfigureAwait(false);
        if (boot.TimedOut || boot.Code != "started")
            return FailPrep(r, boot.TimedOut ? "helper_timeout" : boot.Code == "" ? "helper_failed" : boot.Code, dataRoot);
        var kept = await r.HelperAsync("kept", 1, 1, "kept-status",
            Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
        if (kept.TimedOut || kept.Code != "match")
        {
            if (!kept.TimedOut && kept.Code == "mismatch")
            {
                await r.HelperAsync("return", 1, 1, "kept-return",
                    Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
                return r.DoneFailed("kept_mismatch", 0, FlowShared.TextValues("s07_kept_unreadable"));
            }
            return FailPrep(r, kept.TimedOut ? "helper_timeout" : kept.Code == "" ? "helper_failed" : kept.Code, dataRoot);
        }
        await BgReceive(ctx, r, new JsonObject { ["run_id"] = ctx.RunId, ["setup_version"] = s.Version }, ct)
            .ConfigureAwait(false);
        await BgJob(r, "prepare", 1, "prepare",
            new JsonObject { ["run_id"] = ctx.RunId, ["version"] = s.Version }, ct).ConfigureAwait(false);
        var save = await r.HelperAsync("save", 2, 2, "save-progress", Limits.InstallStepMs,
            new Dictionary<string, string?> { ["stage"] = "install_started" },
            new[] { HelperSwitch.KeptMark }, ct: ct).ConfigureAwait(false);
        if (save.TimedOut)
            return r.DoneFailed("helper_timeout", 0, FlowShared.TextValues("s12_av_blocked"));
        var installInput = new JsonObject { ["run_id"] = ctx.RunId, ["version"] = s.Version };
        var install = await r.JobAsync("install", 2, 5, "install", InstallJobMinutes, installInput, ct: ct)
            .ConfigureAwait(false);
        if (!install.Done.Ok)
            return FailInstall(r, install.Done, "", address);
        var key = ExecDoneHandler.StoreRecoveryKeySilent(s, install.Done.Result);
        var pipe = FlowRunner.ParseObject(PipeText(install.Done));
        var pem = FlowRunner.JsonString(pipe, "ca_certificate_pem") ?? "";
        var securityCode = FlowRunner.JsonString(pipe, "ca_security_code");
        var keptPemPath = HelperRunner.WriteRunFile(s.RunDir, "ca.pem",
            System.Text.Encoding.ASCII.GetBytes(pem));
        var keptLid = s.LidHeld ? new[] { HelperSwitch.Lid } : null;
        var windows = await r.HelperAsync("windows", 5, 5, "windows-steps", Limits.InstallStepMs,
            files: new[] { new HelperFileArg("PemFile", keptPemPath) }, switches: keptLid, ct: ct)
            .ConfigureAwait(false);
        if (windows.TimedOut || windows.Code != "done")
        {
            var code = windows.TimedOut ? "helper_timeout" : windows.Code == "" ? "helper_failed" : windows.Code;
            var firewall = code.Contains("firewall", StringComparison.Ordinal);
            return r.DoneFailed(code, 8,
                FlowShared.TextValues(firewall ? "s12_firewall" : "s12_not_ready"),
                install.Done.Detail);
        }
        securityCode ??= FlowRunner.JsonString(
            FlowRunner.ParseObject(windows.Raw), "values", "security_code");
        var https = await r.HelperAsync("https", 5, 5, "https-check", Limits.InstallStepMs, ct: ct)
            .ConfigureAwait(false);
        if (https.TimedOut || https.Code != "ok")
        {
            var code = https.TimedOut ? "helper_timeout" : https.Code == "" ? "helper_failed" : https.Code;
            if (code == "firewall_missing")
                return r.DoneFailed(code, 8, FlowShared.TextValues("s12_firewall"), install.Done.Detail);
            return r.DoneFailed(code, 8, FlowShared.TextValues("s12_https", address), install.Done.Detail);
        }
        ProgramFolderApply(s, ctx, "install", Validators.DefaultSlug(orgName));
        await r.HelperAsync("save", 5, 5, "save-progress", Limits.HelperLimitMs,
            new Dictionary<string, string?> { ["stage"] = "install_finished" }, ct: ct).ConfigureAwait(false);
        await r.HelperAsync("keptdone", 5, 5, "kept-done", Limits.HelperLimitMs, ct: ct)
            .ConfigureAwait(false);
        await r.HelperAsync("save", 5, 5, "save-progress", Limits.HelperLimitMs,
            new Dictionary<string, string?> { ["stage"] = "key_saved" }, ct: ct).ConfigureAwait(false);
        // A kept reinstall keeps its accounts (wizard S15): the UI shows the
        // same address; the admin address falls back to the host default.
        return r.DoneOk("ok", new JsonObject
        {
            ["address"] = address,
            ["adminEmail"] = "admin@" + host,
            ["securityCode"] = securityCode ?? "",
            ["keyReady"] = key != "",
        });
    }

    private static async Task BgServiceAccount(
        HostServices s, FlowContext ctx, FlowRunner r, string dataRoot, CancellationToken ct)
    {
        var service = await r.HelperAsync("service", 0, 0, "service",
            Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
        if (service.TimedOut || service.Code != "created")
        {
            var code = service.TimedOut ? "helper_timeout" : service.Code == "" ? "helper_failed" : service.Code;
            var (textKey, textArg) = FlowShared.PrepFail(code, dataRoot);
            throw new FlowStepException(code, 0, textKey, textArg);
        }
        var sid = await r.HelperAsync("account", 0, 0, "account-sid",
            Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
        if (sid.TimedOut || sid.Code != "found")
        {
            var code = sid.TimedOut ? "helper_timeout" : sid.Code == "" ? "helper_failed" : sid.Code;
            var (textKey, textArg) = FlowShared.PrepFail(code, dataRoot);
            throw new FlowStepException(code, 0, textKey, textArg);
        }
    }

    // The release check needs the internet from inside the Linux part, whose
    // network can need a moment after it starts. An unreachable answer is
    // tried again a few times before the step fails.
    private const int ReceiveAttempts = 4;
    private const int ReceiveWaitMs = 20_000;

    private static async Task BgReceive(
        FlowContext ctx, FlowRunner r, JsonObject input, CancellationToken ct)
    {
        for (var attempt = 1; ; attempt++)
        {
            var res = await r.JobAsync("receive", 1, 1, "receive", BgJobMinutes, input,
                emitSteps: attempt == 1, ct: ct, newUnit: attempt == 1).ConfigureAwait(false);
            if (res.Done.Ok) return;
            var code = res.Done.Code == "" ? "helper_failed" : res.Done.Code;
            if (code != "manifest_check_unreachable" || attempt >= ReceiveAttempts)
            {
                var (textKey, textArg) = FlowShared.PrepFail(code, "");
                throw new FlowStepException(code, 0, textKey, textArg);
            }
            await ctx.SleepAsync(ReceiveWaitMs, ct).ConfigureAwait(false);
        }
    }

    private static async Task BgJob(
        FlowRunner r, string step, int milestone, string job, JsonObject? input, CancellationToken ct)
    {
        var res = await r.JobAsync(step, milestone, milestone, job, BgJobMinutes, input, ct: ct)
            .ConfigureAwait(false);
        if (!res.Done.Ok)
        {
            var code = res.Done.Code == "" ? "helper_failed" : res.Done.Code;
            var (textKey, textArg) = FlowShared.PrepFail(code, "");
            throw new FlowStepException(code, 0, textKey, textArg);
        }
    }

    private static JsonObject FailPrep(FlowRunner r, string code, string dataRoot)
    {
        var (textKey, textArg) = FlowShared.PrepFail(code, dataRoot);
        return r.DoneFailed(code, 0, FlowShared.TextValues(textKey, textArg));
    }

    private static JsonObject FailInstall(
        FlowRunner r, ExecDone done, string backupDrive, string address)
    {
        var code = done.Code == "" ? "helper_failed" : done.Code;
        if (code == "insufficient_space")
            return r.DoneFailed(code, 0, FlowShared.TextValues("s12_disk_full"), done.Detail);
        if (code == "invalid_input")
            return r.DoneFailed(code, 6, FlowShared.TextValues("s12_invalid_input"), done.Detail);
        if (code == "service_logon_failed")
            return r.DoneFailed(code, 0, FlowShared.TextValues("s12_logon_failed"), done.Detail);
        if (code == "job_timeout")
            return r.DoneFailed(code, 0, FlowShared.TextValues("s12_step_limit"), done.Detail);
        if (code == "helper_timeout" || code == "helper_failed")
            return r.DoneFailed(code, 0, FlowShared.TextValues("s12_av_blocked"), done.Detail);
        var stage = FlowShared.StageOfCode(code);
        if (stage == 7)
            return r.DoneFailed(code, 7, FlowShared.TextValues("s12_backup_failed", backupDrive), done.Detail);
        return r.DoneFailed(code, stage, FlowShared.TextValues("s13_could_not"), done.Detail);
    }

    private static bool PipeOk(ExecDone done, string challenge)
    {
        var pipe = FlowRunner.ParseObject(PipeText(done));
        var sha = FlowRunner.JsonString(pipe, "sha256");
        return sha is not null &&
            string.Equals(sha, FlowShared.PipeChallengeSha(challenge), StringComparison.OrdinalIgnoreCase);
    }

    private static string PipeText(ExecDone done)
    {
        try { return done.Result?.ToJsonString() ?? ""; }
        catch { return ""; }
    }

    private static JsonObject FailChannel(FlowRunner r, ExecDone done)
    {
        var code = done.Code == "" ? "helper_failed" : done.Code;
        if (code is "helper_timeout" or "helper_failed")
            return r.DoneFailed(code, 6, FlowShared.TextValues("s12_av_blocked"), done.Detail);
        if (code is "job_timeout")
            return r.DoneFailed(code, 6, FlowShared.TextValues("s12_step_limit"), done.Detail);
        if (code is "service_logon_failed")
            return r.DoneFailed(code, 6, FlowShared.TextValues("s12_logon_failed"), done.Detail);
        return r.DoneFailed(code, 6, FlowShared.TextValues("s09_channel_failed"), done.Detail);
    }

    private static JsonObject? R7Fail(FlowRunner r, HelperResult res)
    {
        if (!res.TimedOut && res.Code == "clear") return null;
        var code = res.TimedOut ? "helper_timeout" : res.Code == "" ? "helper_failed" : res.Code;
        return code switch
        {
            "policy" => r.DoneFailed(code, 6, FlowShared.TextValues("c18_policy")),
            "helper_timeout" => r.DoneFailed(code, 6, FlowShared.TextValues("s12_av_blocked")),
            "service_logon_failed" => r.DoneFailed(code, 6, FlowShared.TextValues("s12_logon_failed")),
            _ => r.DoneFailed(code, 6, FlowShared.TextValues("c18_unreadable")),
        };
    }

    // Program folder + registration on a REAL ok verdict only (spec 6.2).
    // Throws FlowFailedException(8, s12_not_ready) when the copy fails.
    private static void ProgramFolderApply(
        HostServices s, FlowContext ctx, string phase, string label)
    {
        var folder = s.ProgramFolder ?? throw new FlowParamsException("failed");
        var registration = s.Registration ?? throw new FlowParamsException("failed");
        try
        {
            var target = folder.InstallAsync(s.AppDir, s.Version, ctx.RunId, CancellationToken.None)
                .GetAwaiter().GetResult();
            folder.RemoveLegacyInnoAsync(CancellationToken.None).GetAwaiter().GetResult();
            registration.Apply(phase, target, s.Version, label);
        }
        catch (FlowParamsException) { throw; }
        catch
        {
            throw new FlowStepException("failed", 8, "s12_not_ready");
        }
    }
}
