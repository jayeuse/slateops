// F4a: the host maps protocol secret names to the engine's keys.
using System.Text.Json.Nodes;
using SlateOpsApp;

public sealed class SecretMappingTests
{
    private sealed class FakeTransport : IExecTransport
    {
        public List<string> SubmittedInputs { get; } = new();
        public Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct)
        {
            SubmittedInputs.Add(inputText ?? "");
            return Task.FromResult("started");
        }
        public Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct) =>
            Task.FromResult(new PollAnswer("", "", ""));
        public string? ReadStderr(string requestId) => null;
    }

    [Fact]
    public async Task AdminPasswordMapsToTheEngineKey()
    {
        var transport = new FakeTransport();
        var manager = new ExecJobManager(transport) { RunId = "install-20261117T032000Z-abc123" };
        var (immediate, _, _) = await manager.StartAsync("install",
            new JsonObject { ["run_id"] = "install-20261117T032000Z-abc123" },
            ["adminPassword"], _ => "fake-password-12", 45, CancellationToken.None);
        Assert.Null(immediate);
        var sent = transport.SubmittedInputs[0];
        Assert.Contains("admin_password", sent, StringComparison.Ordinal);
        Assert.DoesNotContain("adminPassword", sent, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SmtpPasswordMapsToTheEngineKey()
    {
        var transport = new FakeTransport();
        var manager = new ExecJobManager(transport) { RunId = "install-20261117T032000Z-abc123" };
        var input = new JsonObject
        {
            ["run_id"] = "install-20261117T032000Z-abc123",
            ["mode"] = "test",
            ["host"] = "mail.example.com",
            ["port"] = 465,
            ["user"] = "office",
            ["sender_email"] = "office@example.com",
            ["sender_name"] = "Office",
        };
        var (immediate, _, _) = await manager.StartAsync("smtp-test", input,
            ["smtpPassword"], _ => "fake-password-12", 2, CancellationToken.None);
        Assert.Null(immediate);
        var sent = transport.SubmittedInputs[0];
        Assert.Contains("password", sent, StringComparison.Ordinal);
        Assert.DoesNotContain("smtpPassword", sent, StringComparison.Ordinal);
    }
}
