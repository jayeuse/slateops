// PreparePcFlow: S05 prepare-pc (spec 5.2). Verifies the staged WSL MSI,
// runs prepare-pc, and on restart_needed saves the feature_restart resume
// record. Cancel waits for the running step within its own limit, then runs
// the removal (M:1489-1503).
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal static class PreparePcFlow
{
    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, JsonObject? p, CancellationToken ct)
    {
        if (p is not null && p.ContainsKey("setupPath"))
            throw new FlowParamsException("params_invalid");
        try
        {
            return await RunInner(s, ctx, r, ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            await RemovalFlow.Run(s, ctx, r, after: "close", emitDone: false).ConfigureAwait(false);
            throw;
        }
    }

    private static async Task<JsonObject> RunInner(
        HostServices s, FlowContext ctx, FlowRunner r, CancellationToken ct)
    {
        if (!FlowShared.WslMsiPresent(s.HelperRoot))
            return r.DoneFailed("payload_part_missing");
        var res = await r.HelperAsync("prepare", 0, 0, "prepare-pc", Limits.DataLimitMs, ct: ct)
            .ConfigureAwait(false);
        if (res.TimedOut)
            return r.DoneFailed("helper_timeout");
        if (res.Code != "prepared")
            return r.DoneFailed(res.Code == "" ? "helper_failed" : res.Code);
        var root = FlowRunner.ParseObject(res.Raw);
        var restartNeeded = root?["values"]?["restart_needed"]?.GetValue<bool?>() ?? false;
        var feature = FlowRunner.JsonString(root, "values", "feature");
        var wsl = FlowRunner.JsonString(root, "values", "wsl");
        s.PreparedThisRun = true;
        if (!restartNeeded)
        {
            return r.DoneOk("ok", new JsonObject
            {
                ["restartNeeded"] = false,
                ["feature"] = feature,
                ["wsl"] = wsl,
            });
        }
        var save = await r.HelperAsync("save", 0, 0, "save-progress", Limits.HelperLimitMs,
            new Dictionary<string, string?>
            {
                ["stage"] = "feature_restart",
                ["setupPath"] = s.SetupPath,
            }, ct: ct).ConfigureAwait(false);
        if (save.TimedOut)
            return r.DoneFailed("helper_timeout");
        var resumeCode = save.Code == "" ? "helper_failed" : save.Code;
        // A resume that goes elsewhere (another user, an unsafe path) carries
        // no feature/wsl state: there is no restart into it from here.
        if (resumeCode is "resume_other_user" or "resume_path_unsafe")
        {
            return r.DoneOk("ok", new JsonObject
            {
                ["restartNeeded"] = true,
                ["resumeCode"] = resumeCode,
            });
        }
        return r.DoneOk("ok", new JsonObject
        {
            ["restartNeeded"] = true,
            ["feature"] = feature,
            ["wsl"] = wsl,
            ["resumeCode"] = resumeCode,
        });
    }
}
