// MaintFlows: the M01 actions (spec 5.7). status, email (pipe-test, r7,
// smtp-test, set-email), backup (drive-check, prepare-backup,
// set-backup-target, new key), repair, restore (busy retries, then status),
// adminPassword (pipe-test, r7, admin-password) and power (stop, start with
// its start-boot step). Secrets travel the pipe only; the key stays silent
// for recovery.get.
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal static class MaintStatusFlow
{
    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, CancellationToken ct)
    {
        var res = await r.HelperAsync("status", 0, 0, "engine-status",
            Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
        if (res.TimedOut)
            return r.DoneFailed("helper_timeout");
        if (res.Code == "")
            return r.DoneFailed("helper_failed");
        var values = (FlowRunner.ParseObject(res.Raw)?["values"] as JsonObject)?.DeepClone() as JsonObject
            ?? new JsonObject();
        return r.DoneOk(res.Code, values);
    }
}

internal static class MaintEmailFlow
{
    private const int PipeTestMinutes = 2;
    private const int SmtpTestMinutes = 3;
    private const int SetEmailMinutes = 5;

    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, JsonObject? p, CancellationToken ct)
    {
        var host = FlowHost.Param(p, "host");
        var user = FlowHost.Param(p, "user");
        var senderEmail = FlowHost.Param(p, "senderEmail");
        var senderName = FlowHost.Param(p, "senderName");
        var port = p?["port"]?.GetValue<int?>();
        if (string.IsNullOrEmpty(host) || string.IsNullOrEmpty(user) ||
            string.IsNullOrEmpty(senderEmail) || string.IsNullOrEmpty(senderName) ||
            port is null or < 1 or > 65535)
            throw new FlowParamsException("params_invalid");
        if (!Validators.ValidEmail(senderEmail))
            throw new FlowParamsException("params_invalid");
        var at = senderEmail.IndexOf('@');
        var domain = senderEmail.Substring(at + 1);
        var provider = await r.HelperAsync("provider", 0, 0, "provider-detect", Limits.HelperLimitMs,
            new Dictionary<string, string?> { ["domain"] = domain }, ct: ct).ConfigureAwait(false);
        if (provider.TimedOut)
            return r.DoneFailed("helper_timeout");
        if (provider.Code == "")
            return r.DoneFailed("helper_failed");
        var challenge = FlowShared.PipeChallenge(ctx.RandomBytes32);
        var pipeTest = await r.JobAsync("pipetest", 0, 0, "pipe-test", PipeTestMinutes,
            JsonValue.Create(challenge), ct: ct).ConfigureAwait(false);
        if (!pipeTest.Done.Ok || !PipeOk(pipeTest.Done, challenge))
            return r.DoneFailed(pipeTest.Done.Code == "" ? "helper_failed" : pipeTest.Done.Code);
        var r7 = await r.HelperAsync("r7", 0, 0, "r7", Limits.HelperLimitMs, ct: ct)
            .ConfigureAwait(false);
        if (r7.TimedOut || r7.Code != "clear")
        {
            // The fixture pins the policy case: the done code carries the
            // copy key (c18_policy) with no values.
            var code = r7.TimedOut ? "helper_timeout" : r7.Code == "" ? "helper_failed" : r7.Code;
            return code switch
            {
                "policy" => r.DoneFailed("c18_policy"),
                "helper_timeout" => r.DoneFailed("helper_timeout"),
                "service_logon_failed" => r.DoneFailed("service_logon_failed"),
                _ => r.DoneFailed(code),
            };
        }
        var smtpInput = new JsonObject
        {
            ["run_id"] = ctx.RunId,
            ["mode"] = "test",
            ["host"] = host,
            ["port"] = port,
            ["user"] = user,
            ["sender_email"] = senderEmail,
            ["sender_name"] = senderName,
            ["admin_email"] = senderEmail,
        };
        var smtp = await r.JobAsync("smtp", 0, 0, "smtp-test", SmtpTestMinutes,
            smtpInput, new[] { SecretNames.SmtpPassword }, ct: ct).ConfigureAwait(false);
        if (!smtp.Done.Ok)
            return r.DoneFailed(smtp.Done.Code == "" ? "helper_failed" : smtp.Done.Code);
        var set = await r.JobAsync("set", 0, 0, "set-email", SetEmailMinutes,
            new JsonObject { ["run_id"] = ctx.RunId }, ct: ct)
            .ConfigureAwait(false);
        if (!set.Done.Ok)
            return r.DoneFailed(set.Done.Code == "" ? "helper_failed" : set.Done.Code);
        // The engine keeps the tested password from smtp-test; set-email only
        // activates it (no secret travels here). Drop the held copy now.
        var held = s.Secrets.PeekCopy(SecretNames.SmtpPassword);
        if (held is not null)
        {
            try { s.Log.UnregisterSecret(System.Text.Encoding.UTF8.GetString(held)); }
            finally { Array.Clear(held, 0, held.Length); }
        }
        s.Secrets.Clear(SecretNames.SmtpPassword);
        return r.DoneOk(set.Done.Code);
    }

    private static bool PipeOk(ExecDone done, string challenge)
    {
        JsonObject? pipe;
        try { pipe = JsonNode.Parse(done.Result?.ToJsonString() ?? "") as JsonObject; }
        catch { return false; }
        var sha = FlowRunner.JsonString(pipe, "sha256");
        return sha is not null &&
            string.Equals(sha, FlowShared.PipeChallengeSha(challenge), StringComparison.OrdinalIgnoreCase);
    }
}

internal static class MaintBackupFlow
{
    private const int SetBackupTargetMinutes = 10;
    private const int NewKeyJobMinutes = 10;

    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, JsonObject? p, CancellationToken ct)
    {
        var drive = FlowHost.Param(p, "drive")?.ToUpperInvariant();
        if (drive is null || !AllowLists.DrivePattern.IsMatch(drive))
            throw new FlowParamsException("params_invalid");
        var check = await r.HelperAsync("drive", 0, 0, "drive-check", Limits.HelperLimitMs,
            new Dictionary<string, string?> { ["drive"] = drive }, ct: ct).ConfigureAwait(false);
        if (check.TimedOut || check.Code != "ready")
            return r.DoneFailed(check.TimedOut ? "helper_timeout" : check.Code == "" ? "helper_failed" : check.Code);
        var prepare = await r.HelperAsync("prepare", 0, 0, "prepare-backup", Limits.HelperLimitMs,
            new Dictionary<string, string?> { ["drive"] = drive }, ct: ct).ConfigureAwait(false);
        if (prepare.TimedOut || prepare.Code != "ready")
            return r.DoneFailed(prepare.TimedOut ? "helper_timeout" : prepare.Code == "" ? "helper_failed" : prepare.Code);
        var target = drive + "\\SlateOps-backups";
        var set = await r.JobAsync("set", 0, 0, "set-backup-target", SetBackupTargetMinutes,
            new JsonObject { ["run_id"] = ctx.RunId, ["backup_target"] = target }, ct: ct)
            .ConfigureAwait(false);
        if (!set.Done.Ok)
            return r.DoneFailed(set.Done.Code == "" ? "helper_failed" : set.Done.Code);
        var setCode = set.Done.Code;
        var key = await r.JobAsync("key", 0, 0, "new-recovery-key", NewKeyJobMinutes,
            new JsonObject { ["run_id"] = ctx.RunId }, ct: ct).ConfigureAwait(false);
        if (!key.Done.Ok)
            return r.DoneFailed(key.Done.Code == "" ? "helper_failed" : key.Done.Code);
        var held = ExecDoneHandler.StoreRecoveryKeySilent(s, key.Done.Result);
        return r.DoneOk(setCode, new JsonObject
        {
            ["backup_target"] = target,
            ["keyReady"] = held != "",
        });
    }
}

internal static class MaintRepairFlow
{
    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, CancellationToken ct)
    {
        var res = await r.HelperAsync("repair", 0, 0, "repair",
            Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
        if (res.TimedOut)
            return r.DoneFailed("helper_timeout");
        return res.Code switch
        {
            "repaired" => r.DoneOk(res.Code),
            "logging_policy" => r.DoneFailed(res.Code, null, FlowShared.TextValues("c18_policy")),
            "logging_policy_unreadable" => r.DoneFailed(res.Code, null, FlowShared.TextValues("c18_unreadable")),
            "" => r.DoneFailed("helper_failed"),
            _ => r.DoneFailed(res.Code),
        };
    }
}

internal static class MaintRestoreFlow
{
    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, CancellationToken ct)
    {
        for (var tries = 0; ; tries++)
        {
            var restore = await r.JobAsync("restore", 0, 0, "restore", Limits.RestoreMinutes,
                new JsonObject { ["run_id"] = ctx.RunId }, ct: ct).ConfigureAwait(false);
            if (restore.Done.Ok)
            {
                var backupTime = FlowRunner.JsonString(
                    FlowRunner.ParseObject(restore.Stdout ?? ""), "backup_time") ?? "";
                await r.HelperAsync("status", 0, 0, "engine-status",
                    Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
                return r.DoneOk(restore.Done.Code, new JsonObject { ["backup_time"] = backupTime });
            }
            var code = restore.Done.Code == "" ? "helper_failed" : restore.Done.Code;
            if ((code is "engine_busy" or "runner_busy") && tries < Limits.ReceiveBusyTries)
            {
                await ctx.SleepAsync(Limits.UpdateWaitMs, ct).ConfigureAwait(false);
                continue;
            }
            return r.DoneFailed(code);
        }
    }
}

internal static class MaintAdminPasswordFlow
{
    private const int PipeTestMinutes = 2;
    private const int AdminPasswordMinutes = 5;

    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, CancellationToken ct)
    {
        var adminPassword = r.TakeSecret(SecretNames.AdminPassword);
        if (adminPassword == "")
            throw new FlowParamsException("params_invalid");
        var challenge = FlowShared.PipeChallenge(ctx.RandomBytes32);
        var pipeTest = await r.JobAsync("pipetest", 0, 0, "pipe-test", PipeTestMinutes,
            JsonValue.Create(challenge), ct: ct).ConfigureAwait(false);
        if (!pipeTest.Done.Ok || !PipeOk(pipeTest.Done, challenge))
            return r.DoneFailed(pipeTest.Done.Code == "" ? "helper_failed" : pipeTest.Done.Code);
        var r7 = await r.HelperAsync("r7", 0, 0, "r7", Limits.HelperLimitMs, ct: ct)
            .ConfigureAwait(false);
        if (r7.TimedOut || r7.Code != "clear")
        {
            var code = r7.TimedOut ? "helper_timeout" : r7.Code == "" ? "helper_failed" : r7.Code;
            return r.DoneFailed(code);
        }
        var set = await r.JobAsync("set", 0, 0, "admin-password", AdminPasswordMinutes,
            new JsonObject { ["run_id"] = ctx.RunId, ["admin_password"] = adminPassword }, ct: ct)
            .ConfigureAwait(false);
        if (!set.Done.Ok)
            return r.DoneFailed(set.Done.Code == "" ? "helper_failed" : set.Done.Code);
        return r.DoneOk(set.Done.Code);
    }

    private static bool PipeOk(ExecDone done, string challenge)
    {
        JsonObject? pipe;
        try { pipe = JsonNode.Parse(done.Result?.ToJsonString() ?? "") as JsonObject; }
        catch { return false; }
        var sha = FlowRunner.JsonString(pipe, "sha256");
        return sha is not null &&
            string.Equals(sha, FlowShared.PipeChallengeSha(challenge), StringComparison.OrdinalIgnoreCase);
    }
}

internal static class MaintPowerFlow
{
    private const int PowerJobMinutes = 15;

    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, JsonObject? p, CancellationToken ct)
    {
        var job = FlowHost.Param(p, "job");
        if (job is not ("stop" or "start"))
            throw new FlowParamsException("params_invalid");
        if (job == "start")
        {
            var boot = await r.HelperAsync("boot", 0, 0, "start-boot",
                Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
            if (boot.TimedOut || boot.Code != "started")
                return r.DoneFailed(boot.TimedOut ? "helper_timeout" : boot.Code == "" ? "helper_failed" : boot.Code);
            var start = await r.JobAsync("start", 0, 0, "start", PowerJobMinutes,
                new JsonObject { ["run_id"] = ctx.RunId }, ct: ct).ConfigureAwait(false);
            if (!start.Done.Ok)
                return r.DoneFailed(start.Done.Code == "" ? "helper_failed" : start.Done.Code);
            return r.DoneOk(start.Done.Code);
        }
        var stop = await r.JobAsync("stop", 0, 0, "stop", PowerJobMinutes,
            new JsonObject { ["run_id"] = ctx.RunId }, ct: ct).ConfigureAwait(false);
        if (!stop.Done.Ok)
            return r.DoneFailed(stop.Done.Code == "" ? "helper_failed" : stop.Done.Code);
        return r.DoneOk(stop.Done.Code);
    }
}
