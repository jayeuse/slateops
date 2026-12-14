// F3: polling and the job limit must run in production, driven by a clock.
using System.Text.Json.Nodes;
using SlateOpsApp;

public sealed class ClockTests
{
    private sealed class CountingTransport : IExecTransport
    {
        public int Polls;
        public Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct) =>
            Task.FromResult("started");
        public Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct)
        {
            Polls++;
            return Task.FromResult(new PollAnswer("", "", ""));
        }
        public string? ReadStderr(string requestId) => null;
    }

    [Fact]
    public async Task CrossingThePollIntervalTriggersAPoll()
    {
        var transport = new CountingTransport();
        var now = 0L;
        var manager = new ExecJobManager(transport)
        {
            RunId = "install-20261117T032000Z-abc123",
            Clock = () => now,
        };
        await manager.StartAsync("install", null, [], _ => null, 45, CancellationToken.None);
        await manager.PollAsync(CancellationToken.None);
        Assert.Equal(0, transport.Polls);
        now = Limits.JobAskMs + 1;
        await manager.PollAsync(CancellationToken.None);
        Assert.Equal(1, transport.Polls);
    }

    [Fact]
    public async Task CrossingTheLimitEndsTheJob()
    {
        var transport = new CountingTransport();
        var now = 0L;
        var manager = new ExecJobManager(transport)
        {
            RunId = "install-20261117T032000Z-abc123",
            Clock = () => now,
        };
        var (_, jobId, _) = await manager.StartAsync("install", null, [], _ => null, 45, CancellationToken.None);
        now = 45L * 60000 + 1;
        var dones = await manager.PollAsync(CancellationToken.None);
        Assert.Single(dones);
        Assert.Equal(jobId, dones[0].JobId);
        Assert.Equal("job_timeout", dones[0].Code);
    }
}
