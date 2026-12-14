// ReportFlow: report.save (spec 5.9, W:2612-2704). The log-bundle job runs
// only with its own report runId, a known service SID, no active Exec job
// and no blocking flow (ReportJobAllowed, W:2600-2610); any end goes on.
// The host copies its log to <runDir>\host-log.txt, collects the report,
// deletes staged files that hold a held secret (admin/SMTP password,
// recovery key), and zips. The UI never gets the full path: values carry
// the file name, and app.showInFolder opens it.
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal static class ReportFlow
{
    private const int LogBundleMinutes = 2;

    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, JsonObject? p, CancellationToken ct)
    {
        var withLinux = p?["withLinux"]?.GetValue<bool?>() ?? true;
        if (withLinux && ReportJobAllowed(s))
        {
            await r.JobAsync("bundle", 0, 0, "log-bundle", LogBundleMinutes,
                new JsonObject { ["run_id"] = ctx.RunId }, ct: ct).ConfigureAwait(false);
        }
        var hostLogPath = HelperRunner.WriteRunFile(s.RunDir, "host-log.txt",
            System.Text.Encoding.UTF8.GetBytes(s.Log.DumpHeld()));
        var collect = await r.HelperAsync("collect", 0, 0, "report-collect", Limits.HelperLimitMs,
            files: new[] { new HelperFileArg("InputFile", hostLogPath) }, ct: ct).ConfigureAwait(false);
        if (collect.TimedOut || collect.Code != "collected")
            return r.DoneFailed(collect.TimedOut ? "helper_timeout" : collect.Code == "" ? "helper_failed" : collect.Code);
        RedactStaging(s, ctx);
        var zip = await r.HelperAsync("zip", 0, 0, "report-zip", Limits.HelperLimitMs,
            ct: ct).ConfigureAwait(false);
        if (zip.TimedOut || zip.Code != "saved")
            return r.DoneFailed(zip.TimedOut ? "helper_timeout" : zip.Code == "" ? "helper_failed" : zip.Code);
        var path = FlowRunner.JsonString(FlowRunner.ParseObject(zip.Raw), "values", "path") ?? "";
        return r.DoneOk("saved", new JsonObject { ["fileName"] = Path.GetFileName(path) });
    }

    internal static bool ReportJobAllowed(HostServices s) =>
        s.ServiceSid != "" && !s.Jobs.HasActiveJob && !s.FlowGate.HasBlockingFlow();

    // W:2473-2501 DropFilesWithPassword: staged files that hold a held secret
    // go before the zip; the note goes to report.txt. Secrets shorter than 4
    // characters never match (wizard Length check).
    internal static void RedactStaging(HostServices s, FlowContext ctx)
    {
        var texts = new List<string>();
        foreach (var name in new[] { SecretNames.AdminPassword, SecretNames.SmtpPassword })
        {
            var copy = s.Secrets.PeekCopy(name);
            if (copy is null) continue;
            try
            {
                var text = System.Text.Encoding.UTF8.GetString(copy);
                if (text.Length >= 4) texts.Add(text);
            }
            finally { Array.Clear(copy, 0, copy.Length); }
        }
        var key = s.RecoveryKey.Peek();
        if (key is not null && key.Length >= 4) texts.Add(key);
        if (texts.Count == 0) return;
        var staging = Path.Combine(s.HelperRoot, "report-" + ctx.RunId);
        string[] files;
        try
        {
            if (!Directory.Exists(staging)) return;
            files = Directory.GetFiles(staging);
        }
        catch { return; }
        foreach (var file in files)
        {
            string content;
            try { content = File.ReadAllText(file); }
            catch { continue; }
            var holds = false;
            foreach (var text in texts)
            {
                if (content.Contains(text, StringComparison.Ordinal)) { holds = true; break; }
            }
            if (!holds) continue;
            try { File.Delete(file); } catch { continue; }
            try
            {
                File.AppendAllText(Path.Combine(staging, "report.txt"),
                    "  " + Path.GetFileName(file) + " (holds a secret that cannot be removed)\r\n");
            }
            catch { }
        }
    }
}
