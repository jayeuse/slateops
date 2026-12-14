// ExecJobs: the engine/Windows job runner (PROTOCOL.md section 5 exec.*).
// Ports Wizard.iss:2153-2349 StartJob/PollJob: submit via the helper 'job'
// action, poll 'job-result' every JOB_ASK_MS with JOB_ANSWER_MS semantics, and
// the AC-W8 rule: the job limit holds even when the result file is never seen.
// Only the update job has no verdict at its limit (its engine owns the longer
// wait); it reports exec.slow instead. Progress lines use the strict parser.
//
// Verdict (spec 4.2, D6): the engine verdict is values.exec.code plus
// values.exec.exit_code; a finished job with a failing code never reports ok.
// Pipe jobs (install, new-recovery-key, pipe-test, smtp-test) report their
// verdict through the pipe output frame instead. One Exec slot: a FIFO queue.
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
    // pipe-test inputText is raw 64-hex text, not JSON.
    Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct);
    Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct);
    string? ReadStderr(string requestId);

    // The engine's stdout file content (small JSON, e.g. restore backup_time).
    string? ReadStdout(string requestId) => null;

    // Best-effort stop after Cancel: the job-stop helper and pipe cleanup.
    // The default does nothing, so test fakes stay valid.
    Task StopAsync(string requestId, string runId, CancellationToken ct) => Task.CompletedTask;
}

internal sealed record FlowWaitOptions
{
    public IProgress<ProgressLine>? Progress;
    public Action<long>? SlowCallback;
    public Func<int, CancellationToken, Task>? Sleep;
}

internal sealed class ExecJobManager
{
    private readonly IExecTransport _transport;
    private readonly object _gate = new();
    private readonly List<object> _events = new();
    private readonly Dictionary<string, JobState> _jobs = new(StringComparer.Ordinal);
    private long _sequence;

    private sealed class JobState
    {
        public string JobId = "";
        public string Job = "";
        public string RequestId = "";
        public string RunId = "";
        public string? Owner;
        public bool Submitted;
        public long Sequence;
        public string? InputText;
        public long StartedAtMs;
        public long LimitMs;
        public long PollAtMs;
        public bool SlowSent;
        public bool LogonFailed;
        public ProgressLine? Progress;
    }

    public ExecJobManager(IExecTransport transport) => _transport = transport;

    public string RunId { get; set; } = "";
    private long _nowMs;
    public Func<long>? Clock { get; set; }
    public long NowMs { get => Clock?.Invoke() ?? _nowMs; set => _nowMs = value; }
    public IReadOnlyList<object> Events
    {
        get { lock (_gate) return _events.ToList(); }
    }

    public IReadOnlyList<object> DrainEvents()
    {
        lock (_gate)
        {
            var drained = _events.ToList();
            _events.Clear();
            return drained;
        }
    }

    // The expected engine code per job (Pascal checks, spec 4.2). Jobs without
    // a specific code pass on exit_code == 0 with the code kept as-is.
    internal static string OkCodeFor(string job) => job switch
    {
        "install" => "installed",
        "set-email" => "email_set",
        "set-backup-target" => "backup_target_set",
        "admin-password" => "reset",
        "restore" => "restored",
        "stop" => "stopped",
        "start" => "started",
        "smtp-test" => "smtp_passed",
        "pipe-test" => "pipe_ok",
        "new-recovery-key" => "ok",
        _ => "",
    };

    public async Task<(ExecDone? Immediate, string JobId, string RequestId)> StartAsync(
        string job, JsonNode? input, IReadOnlyList<string> secrets,
        Func<string, string?> takeSecretText, int limitMinutes, CancellationToken ct,
        string? owner = null)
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
        if (input is JsonValue raw && raw.TryGetValue<string>(out var text))
        {
            // pipe-test carries raw 64-hex text, not JSON (W:5605-5606).
            inputText = text;
        }
        else if (input is not null || needsPipe)
        {
            var merged = new JsonObject();
            if (input is not null)
                foreach (var kv in input.AsObject())
                    merged[kv.Key] = kv.Value?.DeepClone();
            // The UI speaks protocol secret names (PROTOCOL.md section 4); the
            // engine reads its own keys (install.py, smtp.py, admin_password.py).
            // A missing secret stays out of the input (never an empty value).
            foreach (var name in secrets)
            {
                var secret = takeSecretText(name);
                if (!string.IsNullOrEmpty(secret)) merged[EngineSecretKey(name)] = secret;
            }
            if (!merged.ContainsKey("run_id") && RunId != "")
                merged["run_id"] = RunId;
            inputText = merged.ToJsonString();
        }
        var state = new JobState
        {
            JobId = jobId, Job = job, RequestId = requestId, RunId = RunId, Owner = owner,
            InputText = inputText,
            StartedAtMs = NowMs, LimitMs = (long)limitMinutes * 60000, PollAtMs = NowMs,
        };
        bool claimed;
        lock (_gate)
        {
            state.Sequence = _sequence++;
            _jobs[jobId] = state;
            // One Exec slot: claim it only when nothing runs; otherwise queue.
            claimed = !HasSubmitted_NoLock();
            if (claimed) state.Submitted = true;
        }
        if (!claimed)
            return (null, jobId, requestId);
        var code = await _transport.SubmitAsync(job, requestId, RunId, inputText, ct).ConfigureAwait(false);
        if (code != "started")
        {
            lock (_gate) _jobs.Remove(jobId);
            return (new ExecDone(jobId, false, code, null, null), jobId, requestId);
        }
        // The limit runs from the submit, not the queueing.
        state.StartedAtMs = NowMs;
        state.PollAtMs = NowMs;
        return (null, jobId, requestId);
    }

    public async Task<IReadOnlyList<ExecDone>> PollAsync(CancellationToken ct)
    {
        var finished = new List<ExecDone>();
        List<JobState> snapshot;
        JobState? toSubmit = null;
        lock (_gate)
        {
            // Flow-owned jobs are polled by their own WaitAsync; the UI timer
            // only drives UI (owner-less) jobs.
            snapshot = _jobs.Values.Where(j => j is { Owner: null, Submitted: true }).ToList();
            toSubmit = ClaimNext_NoLock(null);
            if (toSubmit is not null) toSubmit.Submitted = true;
        }
        if (toSubmit is not null)
        {
            var submitCode = await _transport.SubmitAsync(
                toSubmit.Job, toSubmit.RequestId, toSubmit.RunId, toSubmit.InputText, ct).ConfigureAwait(false);
            if (submitCode != "started")
            {
                lock (_gate) _jobs.Remove(toSubmit.JobId);
                finished.Add(new ExecDone(toSubmit.JobId, false, submitCode, null, null));
                toSubmit = null;
            }
            else
            {
                snapshot.Add(toSubmit);
            }
        }
        foreach (var state in snapshot)
        {
            var line = ReadProgress(state);
            if (line is not null)
            {
                lock (_gate) _events.Add(new ExecProgress(state.JobId, line.Job, line.Key,
                    line.Number, line.Total, line.State, NowMs));
            }
            if (NowMs - state.StartedAtMs > state.LimitMs)
            {
                if (state.Job == "update")
                {
                    if (state.LogonFailed)
                    {
                        // The account cannot sign in: stop the task, fail now.
                        await StopStateAsync(state).ConfigureAwait(false);
                        lock (_gate) _jobs.Remove(state.JobId);
                        finished.Add(new ExecDone(state.JobId, false, "service_logon_failed", null, null));
                        continue;
                    }
                    if (!state.SlowSent)
                    {
                        state.SlowSent = true;
                        lock (_gate) _events.Add(new ExecSlow(state.JobId, NowMs - state.StartedAtMs));
                    }
                    continue;
                }
                var timeoutCode = state.LogonFailed ? "service_logon_failed" : "job_timeout";
                await StopStateAsync(state).ConfigureAwait(false);
                lock (_gate) _jobs.Remove(state.JobId);
                finished.Add(new ExecDone(state.JobId, false, timeoutCode, null, null));
                continue;
            }
            if (NowMs - state.PollAtMs < Limits.JobAskMs) continue;
            state.PollAtMs = NowMs;
            var answer = await _transport.PollResultAsync(state.RequestId, state.RunId, ct).ConfigureAwait(false);
            if (answer.Code == "") continue; // no answer yet
            if (answer.Code == "waiting")
            {
                // W14-D9: the answer names a sign-in failure of the account.
                if (answer.RawResult.Contains("\"logon_failed\":true", StringComparison.Ordinal))
                    state.LogonFailed = true;
                continue;
            }
            if (answer.Code != "done") continue; // the limit above ends the wait
            lock (_gate) _jobs.Remove(state.JobId);
            finished.Add(JudgeDone(state.Job, answer, state.JobId));
        }
        if (finished.Count > 0)
        {
            // A freed slot promotes the oldest queued job in the same round.
            JobState? next = null;
            lock (_gate)
            {
                next = ClaimNext_NoLock(null);
                if (next is not null) next.Submitted = true;
            }
            if (next is not null)
            {
                var submitCode = await _transport.SubmitAsync(
                    next.Job, next.RequestId, next.RunId, next.InputText, ct).ConfigureAwait(false);
                if (submitCode != "started")
                {
                    lock (_gate) _jobs.Remove(next.JobId);
                    finished.Add(new ExecDone(next.JobId, false, submitCode, null, null));
                }
                else
                {
                    next.StartedAtMs = NowMs;
                    next.PollAtMs = NowMs;
                }
            }
        }
        return finished;
    }

    // A flow-owned job, polled to completion by its own flow (sole poller).
    // Throws OperationCanceledException when cancelled (Cancel removes it).
    public async Task<ExecDone> WaitAsync(string jobId, FlowWaitOptions? options, CancellationToken ct)
    {
        options ??= new FlowWaitOptions();
        var sleep = options.Sleep ?? ((ms, c) => Task.Delay(ms, c));
        JobState? state;
        lock (_gate) _jobs.TryGetValue(jobId, out state);
        if (state is null) throw new OperationCanceledException(ct);
        // Claim the single slot in FIFO order (ClaimNext picks the oldest
        // queued job; only that one may submit).
        while (true)
        {
            ct.ThrowIfCancellationRequested();
            bool claimed;
            lock (_gate) claimed = !state.Submitted && IsOldestQueued_NoLock(state) && !HasSubmitted_NoLock();
            if (claimed)
            {
                state.Submitted = true;
                var submitCode = await _transport.SubmitAsync(
                    state.Job, state.RequestId, state.RunId, state.InputText, ct).ConfigureAwait(false);
                if (submitCode != "started")
                {
                    lock (_gate) _jobs.Remove(jobId);
                    return new ExecDone(jobId, false, submitCode, null, null);
                }
                // The limit runs from the submit, not the queueing.
                state.StartedAtMs = NowMs;
                state.PollAtMs = NowMs;
            }
            if (!state.Submitted)
            {
                await sleep(Limits.JobAskMs, ct).ConfigureAwait(false);
                lock (_gate)
                {
                    if (!_jobs.TryGetValue(jobId, out state) || state is null)
                        throw new OperationCanceledException(ct);
                }
                continue;
            }
            var line = ReadProgress(state);
            if (line is not null) options.Progress?.Report(line);
            if (NowMs - state.StartedAtMs > state.LimitMs)
            {
                if (state.Job == "update")
                {
                    if (state.LogonFailed)
                    {
                        await StopStateAsync(state).ConfigureAwait(false);
                        lock (_gate) _jobs.Remove(jobId);
                        return new ExecDone(jobId, false, "service_logon_failed", null, null);
                    }
                    if (!state.SlowSent)
                    {
                        state.SlowSent = true;
                        options.SlowCallback?.Invoke(NowMs - state.StartedAtMs);
                    }
                    // No verdict at the limit: the engine owns the longer wait.
                }
                else
                {
                    var timeoutCode = state.LogonFailed ? "service_logon_failed" : "job_timeout";
                    await StopStateAsync(state).ConfigureAwait(false);
                    lock (_gate) _jobs.Remove(jobId);
                    return new ExecDone(jobId, false, timeoutCode, null, null);
                }
            }
            var answer = await _transport.PollResultAsync(state.RequestId, state.RunId, ct).ConfigureAwait(false);
            if (answer.Code == "") { await sleep(Limits.JobAskMs, ct).ConfigureAwait(false); continue; }
            if (answer.Code == "waiting")
            {
                if (answer.RawResult.Contains("\"logon_failed\":true", StringComparison.Ordinal))
                    state.LogonFailed = true;
                await sleep(Limits.JobAskMs, ct).ConfigureAwait(false);
                continue;
            }
            if (answer.Code != "done") { await sleep(Limits.JobAskMs, ct).ConfigureAwait(false); continue; }
            lock (_gate) _jobs.Remove(jobId);
            return JudgeDone(state.Job, answer, jobId);
        }
    }

    // The engine's small stdout JSON (flows read result fields like backup_time).
    public string? ReadStdout(string requestId)
    {
        try { return _transport.ReadStdout(requestId); }
        catch { return null; }
    }

    public bool HasActiveJob
    {
        get { lock (_gate) return _jobs.Values.Any(j => j.Submitted); }
    }

    public void Cancel(string jobId)    {
        JobState? state;
        lock (_gate)
        {
            if (!_jobs.TryGetValue(jobId, out state)) return;
            _jobs.Remove(jobId);
        }
        // Best effort: the helper stops the scheduled task and the pipe ends.
        _ = StopStateAsync(state);
    }

    private Task StopStateAsync(JobState state)
    {
        try { return _transport.StopAsync(state.RequestId, state.RunId, CancellationToken.None); }
        catch { return Task.CompletedTask; }
    }

    private bool HasSubmitted_NoLock() => _jobs.Values.Any(j => j.Submitted);

    private bool IsOldestQueued_NoLock(JobState state)
    {
        JobState? oldest = null;
        foreach (var job in _jobs.Values)
        {
            if (job.Submitted) continue;
            if (oldest is null || job.Sequence < oldest.Sequence) oldest = job;
        }
        return ReferenceEquals(oldest, state);
    }

    // The oldest queued job overall: the single Exec slot is global FIFO, so a
    // UI poll never jumps ahead of a queued flow job (and the reverse).
    private JobState? ClaimNext_NoLock(string? owner)
    {
        if (HasSubmitted_NoLock()) return null;
        JobState? oldest = null;
        foreach (var job in _jobs.Values)
        {
            if (job.Submitted) continue;
            if (oldest is null || job.Sequence < oldest.Sequence) oldest = job;
        }
        if (oldest is null || oldest.Owner != owner) return null;
        return oldest;
    }

    // The verdict: values.exec.code plus values.exec.exit_code (D6). A pipe
    // verdict comes from the pipe output frame, never the envelope.
    internal static ExecDone JudgeDone(string job, PollAnswer answer, string jobId)
    {
        var detail = ExecDetail(answer.RawResult);
        var (exit, envCode) = ExecVerdict(answer.RawResult);
        var verdict = envCode;
        JsonNode? result = null;
        if (answer.PipeOutput != "")
        {
            try
            {
                result = JsonNode.Parse(answer.PipeOutput);
                var pipeCode = (result as JsonObject)?["code"]?.GetValue<string>() ?? "";
                if (pipeCode != "") verdict = pipeCode;
            }
            catch { }
        }
        if (result is null)
            result = TryParseResult(answer);
        var expected = OkCodeFor(job);
        // A failed job never reports ok: exit 0 and the job's own code.
        var ok = exit == 0 && verdict != "" && (expected == "" || verdict == expected);
        return new ExecDone(jobId, ok, verdict, detail, result);
    }

    private static (int Exit, string Code) ExecVerdict(string raw)
    {
        try
        {
            var exec = (JsonNode.Parse(raw) as JsonObject)?["values"]?["exec"];
            var exit = exec?["exit_code"]?.GetValue<int>() ?? -1;
            var code = exec?["code"]?.GetValue<string>() ?? "";
            return (exit, code);
        }
        catch { return (-1, ""); }
    }

    private static string? ExecDetail(string raw)
    {
        try { return (JsonNode.Parse(raw) as JsonObject)?["values"]?["detail"]?.GetValue<string>(); }
        catch { return null; }
    }

    // PROTOCOL.md section 4 names vs the engine's request keys.
    internal static string EngineSecretKey(string name) => name switch
    {
        "adminPassword" => "admin_password",
        "smtpPassword" => "password",
        _ => name,
    };

    private ProgressLine? ReadProgress(JobState state)
    {
        var text = _transport.ReadStderr(state.RequestId);
        if (text is null) return null;
        var parsed = Progress.ReadLast(text, helper: false, state.Progress);
        if (parsed is not null && !parsed.Equals(state.Progress))
        {
            state.Progress = parsed;
            return parsed;
        }
        return null;
    }

    private static JsonNode? TryParseResult(PollAnswer answer)
    {
        var raw = answer.PipeOutput != "" ? answer.PipeOutput : answer.RawResult;
        try { return JsonNode.Parse(raw); }
        catch { return null; }
    }
}
