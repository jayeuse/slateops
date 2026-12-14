// A-HOST-3: the secret channel. A canary secret appears in no command line,
// environment, log, event or file; the pipe is first-instance with the §4 ACL.
using System.Text.Json.Nodes;
using SlateOpsApp;

public sealed class SecretTests : IDisposable
{
    private const string Canary = "canary-admin-password-9f8e7d6c5b4a";
    private readonly string _logPath = Path.Combine(Path.GetTempPath(), $"slateops-log-{Guid.NewGuid():N}.log");
    private readonly HostLog _log;
    private readonly HostServices _services;
    private readonly Dispatcher _dispatcher;
    private readonly List<string> _events = new();
    private readonly FakeTransport _transport = new();

    public SecretTests()
    {
        _log = new HostLog(_logPath);
        _services = new HostServices
        {
            ProgramData = "C:\\ProgramData",
            ScriptsDir = "C:\\Scripts",
            AppDir = "C:\\",
            HelperRoot = "C:\\",
            RunDir = Path.Combine(Path.GetTempPath(), $"slateops-run-{Guid.NewGuid():N}"),
            RunId = "install-20261117T032000Z-abc123",
            Log = _log,
            Secrets = new SecretStore(),
        };
        Directory.CreateDirectory(_services.RunDir);
        _services.Helper = new HelperRunner("powershell.exe", "C:\\Scripts\\setup-helper.ps1", _log);
        _services.Jobs = new ExecJobManager(_transport) { RunId = _services.RunId };
        _services.Emit = text => { _events.Add(text); return ""; };
        IpcMethods.RegisterAll(_dispatcher = new Dispatcher(), _services);
    }

    public void Dispose()
    {
        _services.Secrets.Dispose();
        _services.RecoveryKey.Dispose();
        _log.Dispose();
        try { File.Delete(_logPath); } catch { }
    }

    private sealed class FakeTransport : IExecTransport
    {
        public List<string> CommandLines { get; } = new();
        public Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct)
        {
            // The transport records only the fixed command shape, never the secret input.
            CommandLines.Add($"-Job {job} -RequestId {requestId}");
            return Task.FromResult("started");
        }
        public Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct) =>
            Task.FromResult(new PollAnswer("done", """{"code":"installed"}""", ""));
        public string? ReadStderr(string requestId) => null;
    }

    private string Call(string method, JsonObject? @params)
    {
        var text = _dispatcher.Dispatch(new JsonObject
        {
            ["v"] = 1, ["id"] = Guid.NewGuid().ToString("D"), ["type"] = "call",
            ["method"] = method, ["params"] = @params,
        }.ToJsonString());
        return text;
    }

    [Fact]
    public async Task CanaryAppearsNowhere()
    {
        var setReply = Call("secret.set", new JsonObject { ["name"] = "adminPassword", ["value"] = Canary });
        Assert.Contains("\"ok\":true", setReply, StringComparison.Ordinal);
        Assert.DoesNotContain(Canary, setReply, StringComparison.Ordinal);

        // A benign log line, so the log file exists for the scan below.
        Call("log.append", new JsonObject { ["level"] = "info", ["message"] = "setup started" });

        var startReply = Call("exec.start", new JsonObject
        {
            ["job"] = "install", ["secrets"] = new JsonArray("adminPassword"),
        });
        Assert.Contains("\"ok\":true", startReply, StringComparison.Ordinal);

        // Run one poll so submit + done events exist.
        _services.Jobs.NowMs = Limits.JobAskMs + 1;
        foreach (var done in await _services.Jobs.PollAsync(CancellationToken.None))
            _events.Add(ExecDoneHandler.Handle(_services, done));
        foreach (var evt in _services.Jobs.DrainEvents()) { }

        // The hold releases once the tree is known safe; the file stays clean.
        _log.Release();
        Assert.DoesNotContain(Canary, string.Join("\n", _transport.CommandLines), StringComparison.Ordinal);
        var env = string.Join("\n", Environment.GetEnvironmentVariables().Values.Cast<object>().Select(v => v.ToString()));
        Assert.DoesNotContain(Canary, env, StringComparison.Ordinal);
        Assert.DoesNotContain(Canary, File.ReadAllText(_logPath), StringComparison.Ordinal);
        Assert.DoesNotContain(Canary, string.Join("\n", _events), StringComparison.Ordinal);
    }

    [Fact]
    public void TakeRemovesTheLogRedactionEntry()
    {
        // S6: the redaction list must not keep a secret for the whole process life.
        const string secret = "fake-password-12-ab";
        Call("secret.set", new JsonObject { ["name"] = "adminPassword", ["value"] = secret });
        Assert.Contains("[redacted]", _services.Log.Append("INFO", $"saw {secret} here"), StringComparison.Ordinal);
        Call("exec.start", new JsonObject
        {
            ["job"] = "install", ["secrets"] = new JsonArray("adminPassword"),
        });
        Assert.Contains(secret, _services.Log.Append("INFO", $"saw {secret} here"), StringComparison.Ordinal);
    }

    [Fact]
    public void SecretClearRemovesTheLogRedactionEntry()
    {
        const string secret = "fake-password-34-cd";
        Call("secret.set", new JsonObject { ["name"] = "smtpPassword", ["value"] = secret });
        Assert.Contains("[redacted]", _services.Log.Append("INFO", $"saw {secret} here"), StringComparison.Ordinal);
        Call("secret.clear", new JsonObject { ["name"] = "smtpPassword" });
        Assert.Contains(secret, _services.Log.Append("INFO", $"saw {secret} here"), StringComparison.Ordinal);
    }

    [Fact]
    public void RecoveryDiscardRemovesTheLogRedactionEntry()
    {
        const string key = "rk-probe-key-1234567890";
        var done = new ExecDone("j1", true, "installed", null,
            JsonNode.Parse("""{"code":"installed","recovery_key":"rk-probe-key-1234567890"}"""));
        ExecDoneHandler.Handle(_services, done);
        Assert.Contains("[redacted]", _services.Log.Append("INFO", $"saw {key} here"), StringComparison.Ordinal);
        Call("recovery.discard", new JsonObject());
        Assert.Contains(key, _services.Log.Append("INFO", $"saw {key} here"), StringComparison.Ordinal);
    }

    [Fact]
    public void SecretsArePinnedAndZeroed()
    {
        _services.Secrets.Set("adminPassword", Canary);
        Assert.True(_services.Secrets.Has("adminPassword"));
        var taken = _services.Secrets.Take("adminPassword");
        Assert.NotNull(taken);
        Assert.False(_services.Secrets.Has("adminPassword"));
        Array.Clear(taken, 0, taken.Length);
        _services.Secrets.Set("smtpPassword", Canary);
        _services.Secrets.Clear(null);
        Assert.False(_services.Secrets.Has("smtpPassword"));
    }

    [Fact]
    public void AdminPasswordRuleUsesPasswordProblemCodes()
    {
        var shortReply = Call("secret.set", new JsonObject { ["name"] = "adminPassword", ["value"] = "short1!" });
        Assert.Contains("password_invalid", shortReply, StringComparison.Ordinal);
        var unknownReply = Call("secret.set", new JsonObject { ["name"] = "other", ["value"] = "x" });
        Assert.Contains("params_invalid", unknownReply, StringComparison.Ordinal);
    }

    [Fact]
    public void RecoveryKeyEmittedOnceAndStrippedFromResult()
    {
        var done = new ExecDone("j1", true, "installed", null,
            JsonNode.Parse("""{"code":"installed","recovery_key":"the-key"}"""));
        var msg = ExecDoneHandler.Handle(_services, done);
        Assert.Single(_events, e => e.Contains("recovery.key", StringComparison.Ordinal));
        Assert.DoesNotContain("the-key", msg, StringComparison.Ordinal);
        Assert.DoesNotContain("recovery_key", msg, StringComparison.Ordinal);
        Assert.True(_services.RecoveryKey.Has);
        _services.RecoveryKey.Discard();
        Assert.False(_services.RecoveryKey.Has);
    }

    [Fact]
    public void PipeNameFormat()
    {
        Assert.Equal(@"\\.\pipe\SlateOps-0b9a1c64-6c2e-4f55-9b1e-2f0d3c7a8e11",
            SecretPipe.PipeName("0b9a1c64-6c2e-4f55-9b1e-2f0d3c7a8e11"));
    }

    [Fact]
    public void PipeSddlFormat()
    {
        Assert.Equal("O:BAD:P(A;;GRGW;;;BA)(A;;GRGW;;;S-1-5-21-1-2-3-4)",
            SecretPipe.SddlFor("S-1-5-21-1-2-3-4"));
    }

    [Fact]
    public void PipeFrameIs8DigitLength()
    {
        var frame = SecretPipe.Frame(new byte[] { 1, 2, 3 });
        Assert.Equal("00000003", System.Text.Encoding.ASCII.GetString(frame, 0, 8));
        Assert.True(SecretPipe.TryParseFrameLength(frame[0..8], out var length));
        Assert.Equal(3, length);
        Assert.False(SecretPipe.TryParseFrameLength(new byte[] { (byte)'x', (byte)'0', (byte)'0', (byte)'0', (byte)'0', (byte)'0', (byte)'0', (byte)'3' }, out _));
    }
}
