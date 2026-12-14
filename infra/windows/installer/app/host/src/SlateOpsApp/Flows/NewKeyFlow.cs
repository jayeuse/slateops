// NewKeyFlow: setup.newKey and maint.newKey (spec 5.3 S14, 5.7 M04).
// Runs the new-recovery-key pipe job and holds the key silently; the UI
// pulls it with recovery.get. Fails with the engine code when no key comes.
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal static class NewKeyFlow
{
    private const int NewKeyJobMinutes = 10;

    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, CancellationToken ct)
    {
        var input = new JsonObject { ["run_id"] = ctx.RunId };
        var job = await r.JobAsync("key", 0, 0, "new-recovery-key", NewKeyJobMinutes,
            input, ct: ct).ConfigureAwait(false);
        if (!job.Done.Ok)
            return r.DoneFailed(job.Done.Code == "" ? "job_timeout" : job.Done.Code);
        var key = ExecDoneHandler.StoreRecoveryKeySilent(s, job.Done.Result);
        if (key == "")
            return r.DoneFailed(job.Done.Code);
        return r.DoneOk("ok", new JsonObject { ["keyReady"] = true });
    }
}
