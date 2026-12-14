// SetupCheckFlow: S02/S06 check (spec 5.1). Runs check (or recheck),
// auto-fixes the unattended rows (C10 network-private, C17 mdns) one at a
// time with a recheck between, and reports verdict/rows/needPrepare.
// needPrepare is row C26 class auto. Anything else just fails with its code.
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal static class SetupCheckFlow
{
    private const int MaxFixAttempts = 5;

    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, JsonObject? p, CancellationToken ct)
    {
        var kind = FlowHost.Param(p, "kind") ?? "check";
        if (kind is not ("check" or "recheck"))
            throw new FlowParamsException("params_invalid");
        JsonArray rows = new();
        var verdict = "";
        for (var attempt = 0; ; attempt++)
        {
            var res = await r.HelperAsync("check", 0, 0, kind, Limits.CheckLimitMs, ct: ct)
                .ConfigureAwait(false);
            if (res.TimedOut)
                return r.DoneFailed("helper_timeout");
            if (res.Code == "")
                return r.DoneFailed("helper_failed");
            var root = FlowRunner.ParseObject(res.Raw);
            verdict = FlowRunner.JsonString(root, "values", "verdict", "verdict") ?? res.Code;
            rows = (root?["values"]?["rows"] as JsonArray)?.DeepClone() as JsonArray ?? new JsonArray();
            if (res.Code == "ready")
                return r.DoneOk("ready", CheckValues("ready", rows));
            var fix = FirstAutoFix(rows);
            if (fix is null || attempt >= MaxFixAttempts)
                return r.DoneFailed(verdict, null, CheckValues(verdict, rows));
            await r.HelperAsync("fix", 0, 0, fix, Limits.HelperLimitMs, ct: ct)
                .ConfigureAwait(false);
        }
    }

    private static JsonObject CheckValues(string verdict, JsonArray rows) => new()
    {
        ["verdict"] = verdict,
        ["rows"] = rows,
        ["needPrepare"] = NeedPrepare(rows),
    };

    internal static bool NeedPrepare(JsonArray rows)
    {
        foreach (var row in rows)
        {
            if (row is JsonObject o &&
                o["id"]?.GetValue<string?>() == "C26" &&
                o["class"]?.GetValue<string?>() == "auto")
                return true;
        }
        return false;
    }

    private static string? FirstAutoFix(JsonArray rows)
    {
        foreach (var row in rows)
        {
            if (row is not JsonObject o) continue;
            if (o["class"]?.GetValue<string?>() != "fix") continue;
            // C29 (leftovers) and C04 (firmware restart) need an explicit UI
            // fix action; the check flow only runs the unattended ones.
            if (o["id"]?.GetValue<string?>() == "C10") return "fix-network-private";
            if (o["id"]?.GetValue<string?>() == "C17") return "fix-mdns";
        }
        return null;
    }
}
