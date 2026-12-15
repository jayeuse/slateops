// FlowHost: the flow.start / flow.cancel IPC surface (spec 4.1) and the
// flow dispatcher. flow.start answers {flowId} at once; the flow runs in the
// background and reports through flow.* events. A second blocking flow while
// one runs gets flow_busy.
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal sealed record FlowRunResult(JsonObject Done, IReadOnlyList<(string Event, JsonObject Data)> Events);

internal static class FlowHost
{
    public static readonly IReadOnlySet<string> FlowNames = new HashSet<string>(StringComparer.Ordinal)
    {
        "setup.check", "setup.preparePc", "setup.install", "setup.removal",
        "setup.newKey", "setup.restart", "setup.keySaved", "setup.fix",
        "update.run",
        "maint.status", "maint.email", "maint.backup", "maint.newKey",
        "maint.repair", "maint.restore", "maint.adminPassword", "maint.power",
        "uninstall.run", "report.save",
    };

    public static (bool, JsonNode?, IpcError?) Start(HostServices s, JsonObject? p)
    {
        var flow = p?["flow"]?.GetValue<string?>();
        if (flow is null || !FlowNames.Contains(flow))
            return Fail("params_invalid", "A known flow is required.");
        var flowId = Guid.NewGuid().ToString("D");
        if (!s.FlowGate.TryEnter(flowId, flow, out var ct))
            return Fail("flow_busy", "Another flow is already running.");
        var ctx = FlowContext.Production(s, flowId);
        if (flow == "report.save")
        {
            // Report runs use their own runId (W:2617): the bundle file and
            // the staging folder are named by it.
            ctx.RunId = NewReportRunId();
        }
        var @params = p?["params"] as JsonObject;
        _ = Task.Run(async () =>
        {
            try { await RunFlowAsync(s, ctx, flow, @params, ct).ConfigureAwait(false); }
            catch (OperationCanceledException) { }
            catch (FlowParamsException) { }
            catch (Exception ex)
            {
                // Never silent: the UI waits on flow.done. Type only, no message.
                try { s.Log.Append("ERROR", $"flow {flow} crashed: {ex.GetType().Name}"); }
                catch { }
            }
            finally { s.FlowGate.Exit(flowId); }
        });
        return Ok(new JsonObject { ["flowId"] = flowId });
    }

    public static (bool, JsonNode?, IpcError?) Cancel(HostServices s, JsonObject? p)
    {
        var flowId = p?["flowId"]?.GetValue<string?>();
        if (string.IsNullOrEmpty(flowId))
            return Fail("params_invalid", "A flow ID is required.");
        // Idempotent: cancelling an unknown or finished flow still answers ok.
        s.FlowGate.Cancel(flowId);
        return Ok(new JsonObject());
    }

    // Runs one flow to its flow.done event. Tests await this directly and
    // assert the recorded events; flow.start runs it in the background.
    public static async Task<FlowRunResult> RunFlowAsync(
        HostServices s, FlowContext ctx, string flow, JsonObject? @params, CancellationToken ct)
    {
        var runner = new FlowRunner(s, ctx, flow, PlannedTotal(flow), ct);
        JsonObject done;
        try
        {
            done = flow switch
            {
                "setup.check" => await SetupCheckFlow.Run(s, ctx, runner, @params, ct).ConfigureAwait(false),
                "setup.preparePc" => await PreparePcFlow.Run(s, ctx, runner, @params, ct).ConfigureAwait(false),
                "setup.install" => await InstallFlow.Run(s, ctx, runner, @params, ct).ConfigureAwait(false),
                "setup.removal" => await RemovalFlow.Run(s, ctx, runner, after: Param(@params, "after") ?? "close").ConfigureAwait(false),
                "setup.newKey" => await NewKeyFlow.Run(s, ctx, runner, ct).ConfigureAwait(false),
                "setup.restart" => await SetupRestartFlow.Run(s, ctx, runner, @params, ct).ConfigureAwait(false),
                "setup.keySaved" => await SetupKeySavedFlow.Run(s, ctx, runner, ct).ConfigureAwait(false),
                "setup.fix" => await SetupFixFlow.Run(s, ctx, runner, @params, ct).ConfigureAwait(false),
                "update.run" => await UpdateFlow.Run(s, ctx, runner, @params, ct).ConfigureAwait(false),
                "maint.status" => await MaintStatusFlow.Run(s, ctx, runner, ct).ConfigureAwait(false),
                "maint.email" => await MaintEmailFlow.Run(s, ctx, runner, @params, ct).ConfigureAwait(false),
                "maint.backup" => await MaintBackupFlow.Run(s, ctx, runner, @params, ct).ConfigureAwait(false),
                "maint.newKey" => await NewKeyFlow.Run(s, ctx, runner, ct).ConfigureAwait(false),
                "maint.repair" => await MaintRepairFlow.Run(s, ctx, runner, ct).ConfigureAwait(false),
                "maint.restore" => await MaintRestoreFlow.Run(s, ctx, runner, ct).ConfigureAwait(false),
                "maint.adminPassword" => await MaintAdminPasswordFlow.Run(s, ctx, runner, ct).ConfigureAwait(false),
                "maint.power" => await MaintPowerFlow.Run(s, ctx, runner, @params, ct).ConfigureAwait(false),
                "uninstall.run" => await UninstallFlow.Run(s, ctx, runner, @params, ct).ConfigureAwait(false),
                "report.save" => await ReportFlow.Run(s, ctx, runner, @params, ct).ConfigureAwait(false),
                _ => throw new FlowParamsException("params_invalid"),
            };
        }
        catch (FlowParamsException ex)
        {
            done = runner.DoneFailed(ex.Code);
        }
        catch (FlowStepException ex)
        {
            done = runner.DoneFailed(ex.Code, ex.Stage,
                ex.TextKey is null ? null : FlowShared.TextValues(ex.TextKey, ex.TextArg), ex.Detail);
        }
        catch (OperationCanceledException)
        {
            done = runner.DoneCancelled();
        }
        catch (Exception ex)
        {
            // A bug must still end the flow: the UI waits on flow.done.
            // Only the exception type is logged, never its message.
            try { s.Log.Append("ERROR", $"flow {flow} failed: {ex.GetType().Name}"); }
            catch { }
            done = runner.DoneFailed("failed");
        }
        runner.Finish();
        return new FlowRunResult(done, runner.Recorded);
    }

    // Live-progress estimate only: the recorded totals are patched to the
    // real unit count at flow end (retries and cancel-removal included).
    private static int PlannedTotal(string flow) => flow switch
    {
        "setup.preparePc" => 2,
        "setup.install" => 18,
        "setup.removal" => 5,
        "setup.restart" => 2,
        "setup.fix" => 2,
        "update.run" => 6,
        "maint.email" => 5,
        "maint.backup" => 4,
        "maint.restore" => 2,
        "maint.adminPassword" => 3,
        "maint.power" => 2,
        "uninstall.run" => 3,
        "report.save" => 3,
        _ => 1,
    };

    internal static string? Param(JsonObject? @params, string name)
    {
        try { return @params?[name]?.GetValue<string?>(); }
        catch { return null; }
    }

    // report-<stamp>-<rand>: the Program.NewRunId shape with the report
    // prefix (Program.cs owns the install/update/maintenance/uninstall ones).
    internal static string NewReportRunId()
    {
        var stamp = DateTime.UtcNow.ToString("yyyyMMddTHHmmssZ",
            System.Globalization.CultureInfo.InvariantCulture);
        Span<byte> bytes = stackalloc byte[6];
        System.Security.Cryptography.RandomNumberGenerator.Fill(bytes);
        const string alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
        var suffix = new char[6];
        for (var i = 0; i < 6; i++) suffix[i] = alphabet[bytes[i] % alphabet.Length];
        return $"report-{stamp}-{new string(suffix)}";
    }

    private static (bool, JsonNode?, IpcError?) Ok(JsonNode value) => (true, value, null);
    private static (bool, JsonNode?, IpcError?) Fail(string code, string message) => (false, null, new IpcError(code, message));
}
