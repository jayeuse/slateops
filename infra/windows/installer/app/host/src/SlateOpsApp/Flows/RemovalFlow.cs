// RemovalFlow: setup.removal (spec 5.5, M:1470-1593, U:386-464 ordering).
// terminate + unregister the distro, remove setup data, features and Windows
// parts. Kept data that cannot go back stops the removal (end kept) so the
// next start retries; a phase past its limit stops it the same way (AC-W3/4).
// The flow.removal events batch after the phases, in phase order.
// The removal itself is not cancellable: it runs to completion (the window
// cannot close while it runs), so it always uses CancellationToken.None.
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal static class RemovalFlow
{
    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r,
        string after, bool emitDone = true)
    {
        var ct = CancellationToken.None;
        // What setup added is going away: no install step counts as done any more.
        s.InstallDone.Reset();
        var phases = new List<(string Phase, string? End)>();
        // The cancel sub-flow runs silently: its phases batch as flow.removal
        // only (no per-phase step pairs), like the fixture emits.
        var (ok, code) = await RunInner(s, ctx, r, ct, phases, emitSteps: emitDone).ConfigureAwait(false);
        foreach (var (phase, end) in phases)
            r.Removal(phase, end);
        // A sub-flow (install cancel) builds its done without recording: the
        // caller owns the run's single flow.done event.
        var done = r.BuildDone(ok ? "ok" : "failed", code);
        if (emitDone) r.RecordDone(done);
        return done;
    }
    // The stop and unregister jobs run through the Exec task. When an earlier
    // run already removed that task (or the account), the job cannot even
    // start (helper_failed): there is nothing left to stop, and the data and
    // Windows steps below do the rest. Any other failure still stops the removal.
    internal static bool NothingLeftToStop(string code) => code == "helper_failed";

    private static async Task<(bool Ok, string Code)> RunInner(
        HostServices s, FlowContext ctx, FlowRunner r, CancellationToken ct,
        List<(string Phase, string? End)> phases, bool emitSteps)
    {
        var terminate = await r.JobAsync("terminate", 0, 0,
            "terminate-distro", 1, emitSteps: emitSteps, ct: ct).ConfigureAwait(false);
        if (!terminate.Done.Ok && !NothingLeftToStop(terminate.Done.Code))
        {
            phases.Add(("terminate", "limit"));
            return (false, terminate.Done.Code);
        }
        phases.Add(("terminate", null));
        var unregister = await r.JobAsync("unregister", 0, 0,
            "unregister-distro", 1, emitSteps: emitSteps, ct: ct).ConfigureAwait(false);
        if (!unregister.Done.Ok && !NothingLeftToStop(unregister.Done.Code))
        {
            phases.Add(("unregister", "limit"));
            return (false, unregister.Done.Code);
        }
        phases.Add(("unregister", null));
        var data = await r.HelperAsync("data", 0, 0,
            "setup-remove-data", Limits.RemoveDataMs, emitSteps: emitSteps, ct: ct).ConfigureAwait(false);
        if (data.TimedOut)
        {
            phases.Add(("data", "limit"));
            return (false, "helper_timeout");
        }
        if (data.Code == "keep_failed")
        {
            phases.Add(("data", "kept"));
            return (false, "keep_failed");
        }
        if (data.Code is not ("removed" or "returned" or "nothing"))
        {
            phases.Add(("data", "data"));
            return (false, data.Code == "" ? "helper_failed" : data.Code);
        }
        phases.Add(("data", null));
        var dataCode = data.Code;
        var features = await r.HelperAsync("features", 0, 0,
            "remove-features", Limits.RemoveFeaturesMs, emitSteps: emitSteps, ct: ct).ConfigureAwait(false);
        if (features.TimedOut)
        {
            phases.Add(("features", "limit"));
            return (false, "helper_timeout");
        }
        phases.Add(("features", null));
        var windowsArgs = dataCode is ("removed" or "returned" or "nothing")
            ? null
            : new[] { HelperSwitch.DataLeft };
        var windows = await r.HelperAsync("windows", 0, 0,
            "remove-windows", Limits.RemoveWindowsMs, switches: windowsArgs, emitSteps: emitSteps, ct: ct).ConfigureAwait(false);
        if (windows.TimedOut)
        {
            phases.Add(("windows", "limit"));
            return (false, "helper_timeout");
        }
        phases.Add(("windows", "done"));
        return (true, "removed");
    }
}
