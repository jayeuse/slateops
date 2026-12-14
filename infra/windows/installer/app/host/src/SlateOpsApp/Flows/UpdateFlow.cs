// UpdateFlow: update.run (spec 5.6, M:1093-1316). engine-status, payload,
// update-prepare, receive (busy retries), update-wsl, the update job (60
// min, no verdict at its limit), update-done, then the program-folder
// replace and registration. update_state rolled_back / needs_support /
// insufficient_space map to their stages; version_not_newer is a finished
// update (the tick did it). Emits flow.slow once the run passes 15 minutes
// before the engine job starts.
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal static class UpdateFlow
{
    // The flow-level slow line before the engine job (fixtures pin 900000).
    internal const long UpdateSlowMs = 900000;
    private const int ReceiveJobMinutes = 15;
    private const int UpdateJobMinutes = 60;

    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, JsonObject? p, CancellationToken ct)
    {
        var version = FlowHost.Param(p, "version") ?? s.Version;
        if (string.IsNullOrEmpty(version))
            throw new FlowParamsException("params_invalid");
        try
        {
            return await RunInner(s, ctx, r, version, ct).ConfigureAwait(false);
        }
        catch (FlowStepException ex)
        {
            return r.DoneFailed(ex.Code, ex.Stage,
                ex.TextKey is null ? null : FlowShared.TextValues(ex.TextKey, ex.TextArg), ex.Detail);
        }
    }

    private static async Task<JsonObject> RunInner(
        HostServices s, FlowContext ctx, FlowRunner r, string version, CancellationToken ct)
    {
        var slowSent = false;
        while (true)
        {
            await StatusIdle(s, ctx, r, ct).ConfigureAwait(false);
            if (!FlowShared.PayloadPresent(s.HelperRoot, FlowShared.UpdatePayloadPatterns))
                throw new FlowStepException("payload_part_missing", 1, "m05_not_changed");
            var prepare = await r.HelperAsync("prepare", 1, 1, "update-prepare",
                Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
            if (prepare.TimedOut || prepare.Code != "copied")
            {
                var code = prepare.TimedOut ? "helper_timeout" : prepare.Code == "" ? "helper_failed" : prepare.Code;
                throw new FlowStepException(code, 1, UpdStepText(code));
            }
            await ReceiveReady(s, ctx, r, version, ct).ConfigureAwait(false);
            await WslReady(s, ctx, r, ct).ConfigureAwait(false);
            if (!slowSent)
            {
                var elapsed = ctx.ClockNowMs();
                if (elapsed >= UpdateSlowMs)
                {
                    r.Slow(elapsed);
                    slowSent = true;
                }
            }
            var update = await r.JobAsync("update", 2, 5, "update", UpdateJobMinutes,
                new JsonObject { ["run_id"] = ctx.RunId, ["version"] = version },
                slowCallback: after => r.Slow(after), ct: ct).ConfigureAwait(false);
            bool updateOk;
            FlowStepException? updateError = null;
            var updateCode = update.Done.Code == "" ? "helper_failed" : update.Done.Code;
            if (updateCode == "version_not_newer" || update.Done.Ok)
                updateOk = true;
            else if (updateCode is "engine_busy" or "runner_busy")
                continue;
            else
            {
                updateOk = false;
                updateError = FailUpdate(update.Done, updateCode);
            }
            // update-done runs after every terminal update verdict (the
            // rolled_back fixture shows its step pair); the verdict below
            // decides the outcome.
            var doneStep = await r.HelperAsync("done", 5, 5, "update-done",
                Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
            if (!updateOk)
                throw updateError!;
            if (doneStep.TimedOut || doneStep.Code != "copied")
            {
                var doneCode = doneStep.TimedOut ? "helper_timeout" : doneStep.Code == "" ? "helper_failed" : doneStep.Code;
                throw new FlowStepException(doneCode, 4, doneCode == "helper_timeout" ? "av_blocked" : "m05_finish_failed");
            }
            ProgramFolderApply(s, ctx, version);
            return r.DoneOk("ok", new JsonObject { ["version"] = version });
        }
    }

    // engine-status ok with engine_idle; not idle waits UPDATE_WAIT_MS, again.
    private static async Task StatusIdle(
        HostServices s, FlowContext ctx, FlowRunner r, CancellationToken ct)
    {
        while (true)
        {
            var status = await r.HelperAsync("status", 0, 0, "engine-status",
                Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
            var code = status.TimedOut ? "helper_timeout" : status.Code == "" ? "helper_failed" : status.Code;
            if (code != "ok")
                throw new FlowStepException(code, 1, "m05_unreachable");
            var values = FlowRunner.ParseObject(status.Raw)?["values"] as JsonObject;
            if (values?["engine_idle"]?.GetValue<bool?>() == true)
                return;
            await ctx.SleepAsync(Limits.UpdateWaitMs, ct).ConfigureAwait(false);
        }
    }

    // receive with engine-busy retries (AC-F5, RECEIVE_BUSY_TRIES).
    private static async Task ReceiveReady(
        HostServices s, FlowContext ctx, FlowRunner r, string version, CancellationToken ct)
    {
        for (var tries = 0; ; tries++)
        {
            var receive = await r.JobAsync("receive", 1, 1, "receive", ReceiveJobMinutes,
                new JsonObject { ["run_id"] = ctx.RunId, ["setup_version"] = version }, ct: ct)
                .ConfigureAwait(false);
            if (receive.Done.Ok)
                return;
            var code = receive.Done.Code == "" ? "helper_failed" : receive.Done.Code;
            if ((code is "engine_busy" or "runner_busy") && tries < Limits.ReceiveBusyTries)
            {
                await ctx.SleepAsync(Limits.UpdateWaitMs, ct).ConfigureAwait(false);
                continue;
            }
            throw new FlowStepException(code, 1, UpdStepText(code)) { Detail = receive.Done.Detail };
        }
    }

    // update-wsl: engine_busy waits, again; wsl_not_back and unreachable fail.
    private static async Task WslReady(
        HostServices s, FlowContext ctx, FlowRunner r, CancellationToken ct)
    {
        while (true)
        {
            var wsl = await r.HelperAsync("wsl", 1, 1, "update-wsl", Limits.WslLimitMs, ct: ct)
                .ConfigureAwait(false);
            if (wsl.TimedOut)
                throw new FlowStepException("helper_timeout", 1, "av_blocked");
            if (wsl.Code is "present" or "wsl_updated")
                return;
            if (wsl.Code == "engine_busy")
            {
                await ctx.SleepAsync(Limits.UpdateWaitMs, ct).ConfigureAwait(false);
                continue;
            }
            throw wsl.Code switch
            {
                "wsl_not_back" => new FlowStepException(wsl.Code, 1, "f10"),
                "engine_unreachable" => new FlowStepException(wsl.Code, 1, "m05_unreachable"),
                "" => new FlowStepException("helper_failed", 1, "m05_not_changed"),
                _ => new FlowStepException(wsl.Code, 1, "s05_failed"),
            };
        }
    }

    private static FlowStepException FailUpdate(ExecDone done, string code)
    {
        var values = done.Result as JsonObject;
        var inner = values?["values"] as JsonObject;
        var state = inner?["update_state"]?.GetValue<string?>();
        if (state == "rolled_back")
        {
            var ex = new FlowStepException(code, 4, "m05_rolled_back") { Detail = done.Detail };
            return ex;
        }
        if (state == "needs_support")
        {
            var ex = new FlowStepException(code, 4, "m05_support") { Detail = done.Detail };
            return ex;
        }
        if (code == "insufficient_space")
        {
            var needsGb = inner?["needs_gb"]?.GetValue<int?>();
            var ex = new FlowStepException(code, 2, "m05_space", needsGb?.ToString()) { Detail = done.Detail };
            return ex;
        }
        return new FlowStepException(code, 3, UpdStepText(code)) { Detail = done.Detail };
    }

    // Maintenance.iss UpdStepText: helper and engine failure copy.
    internal static string UpdStepText(string code) => code switch
    {
        "helper_timeout" => "av_blocked",
        "service_logon_failed" => "service_logon_failed",
        _ => "m05_not_changed",
    };

    private static void ProgramFolderApply(HostServices s, FlowContext ctx, string version)
    {
        var folder = s.ProgramFolder ?? throw new FlowParamsException("failed");
        var registration = s.Registration ?? throw new FlowParamsException("failed");
        try
        {
            var target = folder.InstallAsync(s.AppDir, version, ctx.RunId, CancellationToken.None)
                .GetAwaiter().GetResult();
            folder.RemoveLegacyInnoAsync(CancellationToken.None).GetAwaiter().GetResult();
            registration.Apply("update", target, version, InstallState.HostLabelFor(s.ProgramData));
        }
        catch (FlowParamsException) { throw; }
        catch
        {
            throw new FlowStepException("failed", 4, "m05_finish_failed");
        }
    }
}
