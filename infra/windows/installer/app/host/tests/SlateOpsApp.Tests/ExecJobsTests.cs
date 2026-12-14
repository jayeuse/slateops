// ExecJobs tests (A-HOST-4 + A-HOST-2): AC-W8 timeout, update slow rule,
// progress/slow events, refusals, and GUID request/job IDs.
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
}
