// ExecJobs: the engine/Windows job runner (PROTOCOL.md section 5 exec.*).
// Ports Wizard.iss:2153-2349 StartJob/PollJob: submit via the helper 'job'
// action, poll 'job-result' every JOB_ASK_MS with JOB_ANSWER_MS semantics, and
// the AC-W8 rule: the job limit holds even when the result file is never seen.
// Only the update job has no verdict at its limit (its engine owns the longer
// wait); it reports exec.slow instead. Progress lines use the strict parser.
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal sealed record ExecDone(string JobId, bool Ok, string Code, string? Detail, JsonNode? Result);
internal sealed record ExecProgress(string JobId, string Job, string Key, int Number, int Total, string State, long AtMs);
internal sealed record ExecSlow(string JobId, long AfterMs);

// One poll answer from the backend. RawResult is the job-result file text;
// PipeOutput is the pipe output frame text (pipe jobs only).
internal sealed record PollAnswer(string Code, string RawResult, string PipeOutput);

internal interface IExecTransport
{
    // Submits the job. inputText carries secrets in memory for pipe jobs and is
    // never written to disk for them; returns the submit code ('started').
    Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct);
    Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct);
    string? ReadStderr(string requestId);
}

internal sealed class ExecJobManager
{
    private readonly IExecTransport _transport;
    private readonly List<object> _events = new();
    private readonly Dictionary<string, JobState> _jobs = new(StringComparer.Ordinal);

    private sealed class JobState
    {
        public string JobId = "";
        public string Job = "";
        public string RequestId = "";
        public string RunId = "";
        public long StartedAtMs;
        public long LimitMs;
        public long PollAtMs;
        public bool SlowSent;
        public ProgressLine? Progress;
    }

    public ExecJobManager(IExecTransport transport) => _transport = transport;

    public string RunId { get; set; } = "";
    public long NowMs { get; set; }
    public IReadOnlyList<object> Events => _events;

    public IReadOnlyList<object> DrainEvents()
    {
        var drained = _events.ToList();
        _events.Clear();
        return drained;
    }

    public async Task<(ExecDone? Immediate, string JobId, string RequestId)> StartAsync(
        string job, JsonObject? input, IReadOnlyList<string> secrets,
        Func<string, string?> takeSecretText, int limitMinutes, CancellationToken ct)
    {
        var refusal = AllowLists.RefuseExecStart(job);
        if (refusal is not null)
            return (new ExecDone("", false, refusal, null, null), "", "");
        var needsPipe = secrets.Count > 0;
        if (needsPipe && !AllowLists.PipeInputJobs.Contains(job))
            return (new ExecDone("", false, "params_invalid", null, null), "", "");
        var requestId = Guid.NewGuid().ToString("D");
        var jobId = Guid.NewGuid().ToString("D");
        string? inputText = null;
        if (input is not null || needsPipe)
        {
            var merged = new JsonObject();
            if (input is not null)
                foreach (var kv in input)
                    merged[kv.Key] = kv.Value?.DeepClone();
            foreach (var name in secrets)
            {
                var text = takeSecretText(name);
                if (text is not null) merged[name] = text;
            }
            inputText = merged.ToJsonString();
        }
        var state = new JobState
        {
            JobId = jobId, Job = job, RequestId = requestId, RunId = RunId,
            StartedAtMs = NowMs, LimitMs = (long)limitMinutes * 60000, PollAtMs = NowMs,
        };
        var code = await _transport.SubmitAsync(job, requestId, RunId, inputText, ct).ConfigureAwait(false);
        if (code != "started")
            return (new ExecDone(jobId, false, code, null, null), jobId, requestId);
        _jobs[jobId] = state;
        return (null, jobId, requestId);
    }

    public async Task<IReadOnlyList<ExecDone>> PollAsync(CancellationToken ct)
    {
        var finished = new List<ExecDone>();
        foreach (var state in _jobs.Values.ToList())
        {
            ReadProgress(state);
            if (NowMs - state.StartedAtMs > state.LimitMs)
            {
                if (state.Job == "update")
                {
                    if (!state.SlowSent)
                    {
                        state.SlowSent = true;
                        _events.Add(new ExecSlow(state.JobId, NowMs - state.StartedAtMs));
                    }
                    continue;
                }
                _jobs.Remove(state.JobId);
                finished.Add(new ExecDone(state.JobId, false, "job_timeout", null, null));
                continue;
            }
            if (NowMs - state.PollAtMs < Limits.JobAskMs) continue;
            state.PollAtMs = NowMs;
            var answer = await _transport.PollResultAsync(state.RequestId, state.RunId, ct).ConfigureAwait(false);
            if (answer.Code == "") continue; // no answer yet
            if (answer.Code != "done") continue; // waiting; the limit above ends the wait
            _jobs.Remove(state.JobId);
            var code = HelperRunner.ReadResultCode(answer.RawResult);
            finished.Add(new ExecDone(state.JobId, code is "ok" or "installed" or "done", code, null,
                TryParseResult(answer)));
        }
        return finished;
    }

    public void Cancel(string jobId) => _jobs.Remove(jobId);

    private void ReadProgress(JobState state)
    {
        var text = _transport.ReadStderr(state.RequestId);
        if (text is null) return;
        var parsed = Progress.ReadLast(text, helper: false, state.Progress);
        if (parsed is not null && !parsed.Equals(state.Progress))
        {
            state.Progress = parsed;
            _events.Add(new ExecProgress(state.JobId, parsed.Job, parsed.Key,
                parsed.Number, parsed.Total, parsed.State, NowMs));
        }
    }

    private static JsonNode? TryParseResult(PollAnswer answer)
    {
        var raw = answer.PipeOutput != "" ? answer.PipeOutput : answer.RawResult;
        try { return JsonNode.Parse(raw); }
        catch { return null; }
    }
}
