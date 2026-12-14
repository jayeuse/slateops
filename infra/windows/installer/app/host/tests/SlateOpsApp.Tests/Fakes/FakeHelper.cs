// FakeHelper: an IHelperInvoker that serves contract helper/* fixtures.
// The runner (FlowFixtureTests) drives it step by step: each call must match
// the scripted action and args, and gets the scripted reply plus primed
// progress lines (from the script's progress array or the fixture's flow.line
// emits). Secrets are never written to its files by the fake; the flow
// writes host-built files (ca.pem, host-log.txt) itself.
namespace SlateOpsApp.Tests;

using SlateOpsApp;
using System.Text.Json.Nodes;

internal sealed class FakeHelper : IHelperInvoker
{
    public sealed record CallRecord(
        string Action, string RunId, string OutFile,
        List<string> Extra, Dictionary<string, string?> Args);

    public List<CallRecord> Calls { get; } = new();

    // Set by the runner before each call: the reply file text and the
    // progress lines to stage in <outFile>.progress.
    public Func<CallRecord, (string ReplyRaw, string[] ProgressLines)>? Responder;

    // When action == report-collect, stages a secret-holding file for the
    // flow's redaction step (I-REP-1). Null disables.
    public Func<string?>? ReportStagingSecret;
    public string HelperRoot { get; set; } = "";

    public Task<HelperResult> RunAsync(
        string action, string runId, string outFile, IReadOnlyList<string> extraArgs,
        IReadOnlyDictionary<string, string?> args, int limitMs,
        IProgress<ProgressLine>? progress, CancellationToken ct)
    {
        var record = new CallRecord(action, runId, outFile,
            extraArgs.ToList(), args.ToDictionary(kv => kv.Key, kv => kv.Value));
        Calls.Add(record);
        if (Responder is null)
            throw new InvalidOperationException("FakeHelper.Responder is not set.");
        var (replyRaw, progressLines) = Responder(record);
        Directory.CreateDirectory(Path.GetDirectoryName(outFile) ?? ".");
        File.WriteAllText(outFile, replyRaw);
        if (progressLines.Length > 0 && progress is not null)
        {
            File.WriteAllLines(outFile + ".progress", progressLines);
            foreach (var lineText in progressLines)
            {
                if (Progress.TryParse(lineText, helper: true, out var parsed) && parsed is not null)
                    progress.Report(parsed);
            }
        }
        if (action == "report-collect" && ReportStagingSecret is not null)
        {
            var secret = ReportStagingSecret();
            if (secret is not null)
            {
                var staging = Path.Combine(HelperRoot, "report-" + runId);
                Directory.CreateDirectory(staging);
                File.WriteAllText(Path.Combine(staging, "staged-admin.txt"),
                    "engine dump holding " + secret + " must not ship");
            }
        }
        var code = HelperRunner.ReadResultCode(replyRaw);
        return Task.FromResult(new HelperResult(code, replyRaw, 0, false));
    }
}
