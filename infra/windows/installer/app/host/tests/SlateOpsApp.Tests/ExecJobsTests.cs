// ExecJobs tests (A-HOST-4 + A-HOST-2): AC-W8 timeout, update slow rule,
// progress/slow events, refusals, and GUID request/job IDs. The verdict
// section pins D6: values.exec.code + exit_code decide, pipe frames decide
// for pipe jobs, one slot runs FIFO, and logon_failed ends as
// service_logon_failed at the first slow point.
using System.Text.Json.Nodes;
using SlateOpsApp;

public sealed class ExecJobsTests
{
    private sealed class FakeTransport : IExecTransport
    {
        public Func<string, Task<string>>? OnSubmit;
        public Func<string, Task<PollAnswer>>? OnPoll;
        public string? Stderr;
        public List<string> SubmittedInputs { get; } = new();
        public Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct)
        {
            SubmittedInputs.Add(inputText ?? "");
            return OnSubmit is null ? Task.FromResult("started") : OnSubmit(job);
        }
        public Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct) =>
            OnPoll is null ? Task.FromResult(new PollAnswer("", "", "")) : OnPoll(requestId);
        public string? ReadStderr(string requestId) => Stderr;
    }

    private static ExecJobManager Manager(IExecTransport transport) =>
        new(transport) { RunId = "install-20261117T032000Z-abc123" };

    [Fact]
    public async Task RefusesUnknownJob()
    {
        var manager = Manager(new FakeTransport());
        var (immediate, _, _) = await manager.StartAsync("shell", null, [], _ => null, 45, CancellationToken.None);
        Assert.NotNull(immediate);
        Assert.Equal("job_unknown", immediate.Code);
    }

    [Fact]
    public async Task RefusesSecretsForNonPipeJob()
    {
        var manager = Manager(new FakeTransport());
        var (immediate, _, _) = await manager.StartAsync("status", null, ["adminPassword"], _ => "x", 45, CancellationToken.None);
        Assert.NotNull(immediate);
        Assert.Equal("params_invalid", immediate.Code);
    }

    [Fact]
    public async Task ReturnsJobIdAndRequestId()
    {
        var manager = Manager(new FakeTransport());
        var (immediate, jobId, requestId) = await manager.StartAsync("install",
            new JsonObject { ["a"] = 1 }, ["adminPassword"], _ => "secret", 45, CancellationToken.None);
        Assert.Null(immediate);
        Assert.True(Guid.TryParseExact(jobId, "D", out _));
        Assert.True(Guid.TryParseExact(requestId, "D", out _));
    }

    [Fact]
    public async Task ResultNeverSeenStillEndsAtTheLimit()
    {
        // A-HOST-4: the limit holds even when the result file is never seen.
        var manager = Manager(new FakeTransport());
        var (_, jobId, _) = await manager.StartAsync("install", null, [], _ => null, 45, CancellationToken.None);
        manager.NowMs = 45L * 60000 + 1;
        var dones = await manager.PollAsync(CancellationToken.None);
        Assert.Single(dones);
        Assert.Equal(jobId, dones[0].JobId);
        Assert.False(dones[0].Ok);
        Assert.Equal("job_timeout", dones[0].Code);
    }

    [Fact]
    public async Task UpdateHasNoVerdictAtTheLimitButReportsSlow()
    {
        var transport = new FakeTransport();
        var manager = Manager(transport);
        var (_, jobId, _) = await manager.StartAsync("update", null, [], _ => null, 60, CancellationToken.None);
        manager.NowMs = 60L * 60000 + 1;
        var dones = await manager.PollAsync(CancellationToken.None);
        Assert.Empty(dones);
        var slows = manager.DrainEvents().OfType<ExecSlow>().ToList();
        Assert.Single(slows);
        Assert.Equal(jobId, slows[0].JobId);
    }

    [Fact]
    public async Task ProgressEventsComeFromTheStrictParser()
    {
        var transport = new FakeTransport
        {
            Stderr = "progress install 3/13 folders done\nnoise\nprogress install 4/13 broken line here x\n",
        };
        var manager = Manager(transport);
        var (_, jobId, _) = await manager.StartAsync("install", null, [], _ => null, 45, CancellationToken.None);
        manager.NowMs = Limits.JobAskMs + 1;
        await manager.PollAsync(CancellationToken.None);
        var progress = manager.DrainEvents().OfType<ExecProgress>().ToList();
        Assert.Single(progress);
        Assert.Equal(jobId, progress[0].JobId);
        Assert.Equal("folders", progress[0].Key);
        Assert.Equal(3, progress[0].Number);
    }

    [Fact]
    public void CancelDropsTheJob()
    {
        var manager = Manager(new FakeTransport());
        manager.Cancel("missing");
    }

    [Fact]
    public async Task CancelRunsJobStopAndDropsTheJob()
    {
        var transport = new StoppingTransport();
        var manager = Manager(transport);
        var (_, jobId, requestId) = await manager.StartAsync("status", null, [], _ => null, 45, CancellationToken.None);
        manager.Cancel(jobId);
        Assert.Equal(requestId, transport.StoppedRequestId);
        Assert.Equal(manager.RunId, transport.StoppedRunId);
        // A second cancel is a no-op: the job is already gone.
        manager.Cancel(jobId);
    }

    private sealed class StoppingTransport : IExecTransport
    {
        public string? StoppedRequestId;
        public string? StoppedRunId;
        public Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct) =>
            Task.FromResult("started");
        public Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct) =>
            Task.FromResult(new PollAnswer("", "", ""));
        public string? ReadStderr(string requestId) => null;
        public Task StopAsync(string requestId, string runId, CancellationToken ct)
        {
            StoppedRequestId = requestId;
            StoppedRunId = runId;
            return Task.CompletedTask;
        }
    }

    private sealed class ScriptTransport : IExecTransport
    {
        public List<string> SubmittedJobs { get; } = new();
        public Dictionary<string, string?> SubmittedInputs { get; } = new();
        public Dictionary<string, Queue<PollAnswer>> Polls { get; } = new();
        public List<string> Stopped { get; } = new();
        public Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct)
        {
            SubmittedJobs.Add(job);
            SubmittedInputs[requestId] = inputText;
            return Task.FromResult("started");
        }
        public Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct) =>
            Task.FromResult(Polls.TryGetValue(requestId, out var q) && q.Count > 0
                ? q.Dequeue() : new PollAnswer("", "", ""));
        public string? ReadStderr(string requestId) => null;
        public Task StopAsync(string requestId, string runId, CancellationToken ct)
        {
            Stopped.Add(requestId);
            return Task.CompletedTask;
        }
    }

    private static string DoneEnvelope(string job, int exit, string code, string? detail = null)
    {
        var values = new JsonObject
        {
            ["exec"] = new JsonObject
            {
                ["request_id"] = "r",
                ["job"] = job,
                ["exit_code"] = exit,
                ["code"] = code,
                ["stdout_file"] = "r.stdout.json",
            },
        };
        if (detail is not null) values["detail"] = detail;
        return new JsonObject
        {
            ["code"] = "done",
            ["message_key"] = "exec.done",
            ["values"] = values,
            ["action"] = "job-result",
            ["run_id"] = "install-20261117T032000Z-abc123",
        }.ToJsonString();
    }

    private static string WaitingEnvelope(bool logonFailed) =>
        new JsonObject
        {
            ["code"] = "waiting",
            ["message_key"] = "exec.waiting",
            ["values"] = new JsonObject
            {
                ["last_task_result"] = logonFailed ? 1069 : 267009,
                ["logon_failed"] = logonFailed,
            },
            ["action"] = "job-result",
            ["run_id"] = "install-20261117T032000Z-abc123",
        }.ToJsonString();

    // I-EXEC-1 (D6): a finished job with a failing code never reports ok.
    [Fact]
    public async Task FailedJobNeverReportsOk()
    {
        var transport = new ScriptTransport();
        var manager = Manager(transport);
        var (_, jobId, requestId) = await manager.StartAsync("install",
            null, [], _ => null, 45, CancellationToken.None);
        transport.Polls[requestId] = new Queue<PollAnswer>(new[]
        {
            new PollAnswer("done",
                DoneEnvelope("install", 1, "provisioning_failed", "refused"), ""),
        });
        manager.NowMs = Limits.JobAskMs + 1;
        var dones = await manager.PollAsync(CancellationToken.None);
        var done = Assert.Single(dones);
        Assert.Equal(jobId, done.JobId);
        Assert.False(done.Ok);
        Assert.Equal("provisioning_failed", done.Code);
        Assert.Equal("refused", done.Detail);
    }

    [Theory]
    [InlineData("install", 0, "installed", true)]
    [InlineData("set-email", 0, "email_set", true)]
    [InlineData("set-backup-target", 0, "backup_target_set", true)]
    [InlineData("admin-password", 0, "reset", true)]
    [InlineData("restore", 0, "restored", true)]
    [InlineData("stop", 0, "stopped", true)]
    [InlineData("start", 0, "started", true)]
    [InlineData("smtp-test", 0, "smtp_passed", true)]
    [InlineData("smtp-test", 0, "smtp_auth_refused", false)]
    [InlineData("wslconfig", 0, "written", true)]
    [InlineData("receive", 0, "received", true)]
    [InlineData("update", 1, "version_not_newer", false)]
    public async Task PerJobOkCodes(string job, int exit, string code, bool ok)
    {
        var transport = new ScriptTransport();
        var manager = Manager(transport);
        var (_, _, requestId) = await manager.StartAsync(job,
            null, [], _ => null, 45, CancellationToken.None);
        transport.Polls[requestId] = new Queue<PollAnswer>(new[]
        {
            new PollAnswer("done", DoneEnvelope(job, exit, code), ""),
        });
        manager.NowMs = Limits.JobAskMs + 1;
        var done = Assert.Single(await manager.PollAsync(CancellationToken.None));
        Assert.Equal(ok, done.Ok);
        Assert.Equal(code, done.Code);
    }

    [Fact]
    public async Task PipeFrameDecidesPipeJobs()
    {
        var transport = new ScriptTransport();
        var manager = Manager(transport);
        var (_, _, requestId) = await manager.StartAsync("install",
            null, [], _ => null, 45, CancellationToken.None);
        transport.Polls[requestId] = new Queue<PollAnswer>(new[]
        {
            new PollAnswer("done", DoneEnvelope("install", 0, "ignored"),
                """{"code":"installed","recovery_key":"k"}"""),
        });
        manager.NowMs = Limits.JobAskMs + 1;
        var done = Assert.Single(await manager.PollAsync(CancellationToken.None));
        Assert.True(done.Ok);
        Assert.Equal("installed", done.Code);
    }

    [Fact]
    public async Task PipeTestInputIsRawHexText()
    {
        var transport = new ScriptTransport();
        var manager = Manager(transport);
        const string hex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        var (_, _, requestId) = await manager.StartAsync("pipe-test",
            JsonValue.Create(hex), [], _ => null, 2, CancellationToken.None);
        Assert.Equal(hex, transport.SubmittedInputs[requestId]);
    }

    [Fact]
    public async Task OneSlotRunsFifo()
    {
        var transport = new ScriptTransport();
        var manager = Manager(transport);
        var (_, jobA, reqA) = await manager.StartAsync("receive",
            null, [], _ => null, 15, CancellationToken.None);
        var (_, jobB, reqB) = await manager.StartAsync("prepare",
            null, [], _ => null, 15, CancellationToken.None);
        // The second job queues behind the first: one submit so far.
        Assert.Equal(new[] { "receive" }, transport.SubmittedJobs);
        transport.Polls[reqA] = new Queue<PollAnswer>(new[]
        {
            new PollAnswer("done", DoneEnvelope("receive", 0, "received"), ""),
        });
        manager.NowMs = Limits.JobAskMs + 1;
        var first = await manager.PollAsync(CancellationToken.None);
        Assert.Equal(jobA, Assert.Single(first).JobId);
        // The slot frees: the queued job submits next.
        Assert.Equal(new[] { "receive", "prepare" }, transport.SubmittedJobs);
        transport.Polls[reqB] = new Queue<PollAnswer>(new[]
        {
            new PollAnswer("done", DoneEnvelope("prepare", 0, "prepared"), ""),
        });
        manager.NowMs += Limits.JobAskMs + 1;
        var second = await manager.PollAsync(CancellationToken.None);
        Assert.Equal(jobB, Assert.Single(second).JobId);
    }

    [Fact]
    public async Task LogonFailedEndsAsServiceLogonFailed()
    {
        var transport = new ScriptTransport();
        var manager = Manager(transport);
        var (_, jobId, requestId) = await manager.StartAsync("install",
            null, [], _ => null, 45, CancellationToken.None);
        transport.Polls[requestId] = new Queue<PollAnswer>(new[]
        {
            new PollAnswer("waiting", WaitingEnvelope(logonFailed: true), ""),
        });
        // First the wait loop sees the sign-in failure; then the limit ends it.
        manager.NowMs = Limits.JobAskMs + 1;
        Assert.Empty(await manager.PollAsync(CancellationToken.None));
        manager.NowMs = 45L * 60000 + 1;
        var done = Assert.Single(await manager.PollAsync(CancellationToken.None));
        Assert.Equal(jobId, done.JobId);
        Assert.False(done.Ok);
        Assert.Equal("service_logon_failed", done.Code);
        Assert.Contains(requestId, transport.Stopped);
    }

    [Fact]
    public async Task UpdateLogonFailedStopsInsteadOfSlow()
    {
        var transport = new ScriptTransport();
        var manager = Manager(transport);
        var (_, jobId, requestId) = await manager.StartAsync("update",
            null, [], _ => null, 60, CancellationToken.None);
        transport.Polls[requestId] = new Queue<PollAnswer>(new[]
        {
            new PollAnswer("waiting", WaitingEnvelope(logonFailed: true), ""),
        });
        manager.NowMs = Limits.JobAskMs + 1;
        Assert.Empty(await manager.PollAsync(CancellationToken.None));
        manager.NowMs = 60L * 60000 + 1;
        var dones = await manager.PollAsync(CancellationToken.None);
        var done = Assert.Single(dones);
        Assert.Equal(jobId, done.JobId);
        Assert.Equal("service_logon_failed", done.Code);
        Assert.Empty(manager.DrainEvents().OfType<ExecSlow>());
    }
}
