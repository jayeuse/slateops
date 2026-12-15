// FlowRunner: the host-side orchestrator base (INTEGRATION-SPEC section 4).
// Every multi-step flow runs as a C# orchestrator; the UI starts it with
// typed params, renders flow.* events, and navigates on flow.done. Secrets,
// the recovery key and the CA certificate never cross into the UI between
// steps. The displayed milestone never goes backwards: the host sends
// max(prev, row).
namespace SlateOpsApp;

using System.Security.Cryptography;
using System.Text.Json.Nodes;

// Per-flow run context. Production fills it from HostServices; tests inject
// fakes (fake clock, fixed randomness, recorded emit).
internal sealed class FlowContext
{
    public string FlowId = "";
    public string RunId = "";
    public Func<long> ClockNowMs = static () => 0;
    public Func<int, CancellationToken, Task> SleepAsync =
        static (ms, ct) => Task.Delay(ms, ct);
    public Func<byte[]> RandomBytes32 = static () => RandomNumberGenerator.GetBytes(32);
    public Action<string> Emit = static _ => { };

    public static FlowContext Production(HostServices s, string flowId) => new()
    {
        FlowId = flowId,
        RunId = s.RunId,
        ClockNowMs = () => s.Jobs.NowMs,
        Emit = text => { s.Emit(text); },
    };
}

// One active write flow at a time (flow_busy). report.save and maint.status
// never block and are never blocked: a report runs beside an install (but
// then skips its log-bundle step), and a status check is read-only.
// Inline progress sink: invokes synchronously (System.Progress<T> would
// capture the caller's sync context and defer delivery).
internal sealed class SyncProgress<T>(Action<T> onReport) : IProgress<T>
{
    public void Report(T value) => onReport(value);
}

internal sealed class FlowGate
{
    private readonly object _gate = new();
    private readonly Dictionary<string, (string Flow, CancellationTokenSource Cts)> _active = new();

    public bool TryEnter(string flowId, string flow, out CancellationToken ct)
    {
        lock (_gate)
        {
            foreach (var active in _active.Values)
            {
                if (IsBlocking(active.Flow) && IsBlocking(flow))
                {
                    ct = CancellationToken.None;
                    return false;
                }
            }
            var cts = new CancellationTokenSource();
            _active[flowId] = (flow, cts);
            ct = cts.Token;
            return true;
        }
    }

    public void Exit(string flowId)
    {
        lock (_gate)
        {
            if (_active.TryGetValue(flowId, out var active))
            {
                _active.Remove(flowId);
                active.Cts.Dispose();
            }
        }
    }

    public bool Cancel(string flowId)
    {
        lock (_gate)
        {
            if (!_active.TryGetValue(flowId, out var active)) return false;
            active.Cts.Cancel();
            return true;
        }
    }

    public bool HasBlockingFlow()
    {
        lock (_gate)
        {
            foreach (var active in _active.Values)
                if (IsBlocking(active.Flow)) return true;
            return false;
        }
    }

    private static bool IsBlocking(string flow) =>
        flow is not ("report.save" or "maint.status");
}

internal sealed record FlowJobResult(ExecDone Done, string RequestId, string? Stdout);

// One unit of a flow: each helper/job call counts one unit, and total is the
// final unit count (assigned retroactively: retries and cancel-removal are
// unknowable upfront). Removal phases count as units and emit flow.removal
// with their own phase index; a cancelled job-stop counts silently.
internal sealed class FlowRunner
{
    private readonly HostServices _services;
    private readonly FlowContext _context;
    private readonly string _flow;
    private readonly int _plannedTotal;
    private readonly CancellationToken _ct;
    private readonly List<(string Event, JsonObject Data)> _recorded = new();
    private readonly long _startedAtMs;
    private int _units;
    private int _phases;
    private int _maxMilestone;

    public FlowRunner(HostServices services, FlowContext context, string flow, int plannedTotal, CancellationToken ct)
    {
        _services = services;
        _context = context;
        _flow = flow;
        _plannedTotal = plannedTotal;
        _ct = ct;
        _startedAtMs = context.ClockNowMs();
    }

    public IReadOnlyList<(string Event, JsonObject Data)> Recorded => _recorded;

    public void Finish()
    {
        // Only flow.step carries the run total (patched at the end, when
        // retries and cancel-removal are known). flow.line keeps the
        // engine's own n/total; flow.done has no total.
        foreach (var (name, data) in _recorded)
        {
            if (name == "flow.step" && data["total"] is not null)
                data["total"] = _units;
        }
    }

    private int LiveTotal => Math.Max(_plannedTotal, _units);

    private void Record(string name, JsonObject data)
    {
        _context.Emit(Ipc.Event(name, data));
        _recorded.Add((name, data));
    }

    private int ClampMilestone(int milestone)
    {
        if (milestone > _maxMilestone) _maxMilestone = milestone;
        return _maxMilestone;
    }

    private void EmitStep(string step, string state, int milestone, int n)
    {
        Record("flow.step", new JsonObject
        {
            ["flowId"] = _context.FlowId,
            ["flow"] = _flow,
            ["step"] = step,
            ["n"] = n,
            ["total"] = LiveTotal,
            ["milestone"] = ClampMilestone(milestone),
            ["state"] = state,
            ["at"] = (int)(_context.ClockNowMs() - _startedAtMs),
        });
    }

    public void Line(string job, string key, int n, int total)
    {
        Record("flow.line", new JsonObject
        {
            ["flowId"] = _context.FlowId,
            ["job"] = job,
            ["key"] = key,
            ["n"] = n,
            ["total"] = total,
        });
    }

    public void Slow(long afterMs)
    {
        Record("flow.slow", new JsonObject
        {
            ["flowId"] = _context.FlowId,
            ["afterMs"] = afterMs,
        });
    }

    public void Removal(string phase, string? end)
    {
        // Removal phases share their helper/job call's unit (the step pair
        // already counted it); they carry their own phase index instead.
        _phases++;
        var data = new JsonObject
        {
            ["flowId"] = _context.FlowId,
            ["phase"] = phase,
            ["n"] = _phases,
        };
        if (end is not null) data["end"] = end;
        Record("flow.removal", data);
    }

    // A unit with no event (the cancelled job-stop inside a cancel-removal).
    public void SilentUnit() => _units++;

    public JsonObject BuildDone(string outcome, string code, int? stage = null,
        JsonObject? values = null, string? detail = null)
    {
        var data = new JsonObject
        {
            ["flowId"] = _context.FlowId,
            ["flow"] = _flow,
            ["outcome"] = outcome,
            ["code"] = code,
        };
        if (stage is not null) data["stage"] = stage;
        if (values is not null) data["values"] = values;
        if (detail is not null) data["detail"] = detail;
        return data;
    }

    public void RecordDone(JsonObject done) => Record("flow.done", done);

    public JsonObject Done(string outcome, string code, int? stage = null,
        JsonObject? values = null, string? detail = null)
    {
        var done = BuildDone(outcome, code, stage, values, detail);
        RecordDone(done);
        return done;
    }

    public JsonObject DoneOk(string code, JsonObject? values = null) =>
        Done("ok", code, null, values, null);

    public JsonObject DoneFailed(string code, int? stage = null, JsonObject? values = null, string? detail = null) =>
        Done("failed", code, stage, values, detail);

    public JsonObject DoneCancelled() => Done("cancelled", "cancelled");

    public string TakeSecret(string name)
    {
        var bytes = _services.Secrets.Take(name);
        if (bytes is null) return "";
        try
        {
            var text = System.Text.Encoding.UTF8.GetString(bytes);
            _services.Log.UnregisterSecret(text);
            return text;
        }
        finally { Array.Clear(bytes, 0, bytes.Length); }
    }

    public async Task<HelperResult> HelperAsync(
        string step, int startMilestone, int doneMilestone,
        string action, int limitMs,
        Dictionary<string, string?>? args = null,
        HelperSwitch[]? switches = null,
        HelperFileArg[]? files = null,
        bool emitSteps = true,
        CancellationToken? ct = null)
    {
        var token = ct ?? _ct;
        token.ThrowIfCancellationRequested();
        _units++;
        var n = _units;
        if (emitSteps) EmitStep(step, "start", startMilestone, n);
        var stringArgs = args ?? new Dictionary<string, string?>(StringComparer.Ordinal);
        var extra = HelperRunner.BuildExtra(stringArgs, switches, files);
        if (extra is null)
            throw new FlowParamsException("params_invalid");
        if (files is not null)
        {
            var refusal = HelperRunner.RefuseFileArgs(files, _services.RunDir);
            if (refusal is not null)
                throw new FlowParamsException("params_invalid");
        }
        var outFile = HostPaths.OutFileFor(_services.RunDir, "flow", Guid.NewGuid().ToString("N"));
        var progress = new SyncProgress<ProgressLine>(line => Line(line.Job, line.Key, line.Number, line.Total));
        var result = await _services.Helper.RunAsync(
            action, _context.RunId, outFile, extra, stringArgs, limitMs, progress, CancellationToken.None)
            .ConfigureAwait(false);
        token.ThrowIfCancellationRequested();
        if (emitSteps) EmitStep(step, "done", doneMilestone, n);
        return result;
    }

    public bool JobStopIssued { get; private set; }

    public async Task<FlowJobResult> JobAsync(
        string step, int startMilestone, int doneMilestone,
        string job, int limitMinutes,
        JsonNode? input = null,
        string[]? secrets = null,
        Action<long>? slowCallback = null,
        bool emitSteps = true,
        CancellationToken? ct = null,
        bool newUnit = true)
    {
        var token = ct ?? _ct;
        token.ThrowIfCancellationRequested();
        // A repeat of the same step (a retry) is not a new unit of work.
        if (newUnit) _units++;
        var n = _units;
        if (emitSteps) EmitStep(step, "start", startMilestone, n);
        var progress = new SyncProgress<ProgressLine>(line => Line(line.Job, line.Key, line.Number, line.Total));
        var (immediate, jobId, requestId) = await _services.Jobs.StartAsync(
            job, input, secrets ?? [], TakeSecret, limitMinutes, CancellationToken.None, _context.FlowId)
            .ConfigureAwait(false);
        token.ThrowIfCancellationRequested();
        ExecDone done;
        if (immediate is not null)
        {
            done = immediate;
        }
        else
        {
            try
            {
                done = await _services.Jobs.WaitAsync(
                    jobId, new FlowWaitOptions
                    {
                        Progress = progress,
                        SlowCallback = slowCallback,
                        Sleep = _context.SleepAsync,
                    }, token)
                    .ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                _services.Jobs.Cancel(jobId);
                JobStopIssued = true;
                throw;
            }
        }
        token.ThrowIfCancellationRequested();
        if (emitSteps) EmitStep(step, "done", doneMilestone, n);
        var stdout = _services.Jobs.ReadStdout(requestId);
        return new FlowJobResult(done, requestId, stdout);
    }

    public static string? JsonString(JsonObject? obj, params string[] path)
    {
        JsonNode? node = obj;
        foreach (var key in path)
        {
            node = (node as JsonObject)?[key];
            if (node is null) return null;
        }
        try { return node?.GetValue<string>(); }
        catch { return null; }
    }

    public static JsonObject? ParseObject(string raw)
    {
        try { return JsonNode.Parse(raw) as JsonObject; }
        catch { return null; }
    }
}

// A step failure with its stage mapping, thrown through the helpers.
internal sealed class FlowStepException(
    string code, int? stage, string? textKey, string? textArg = null) : Exception(code)
{
    public string Code { get; } = code;
    public int? Stage { get; } = stage;
    public string? TextKey { get; } = textKey;
    public string? TextArg { get; } = textArg;
    public string? Detail { get; set; }
}

// A flow parameter problem (params_invalid): the UI sent values the flow
// cannot use. Carries the IPC refusal code.
internal sealed class FlowParamsException(string code) : Exception(code)
{
    public string Code { get; } = code;
}
