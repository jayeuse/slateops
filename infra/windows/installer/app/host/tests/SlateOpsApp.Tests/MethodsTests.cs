// Method contract tests: one test per refusal code, plus app.init shape.
using System.Text.Json.Nodes;
using SlateOpsApp;

public sealed class MethodsTests
{
    private readonly HostServices _services = new();
    private readonly Dispatcher _dispatcher = new();

    public MethodsTests()
    {
        _services.Log = new HostLog(null);
        _services.Secrets = new SecretStore();
        _services.Helper = new HelperRunner("powershell.exe", "C:\\s\\setup-helper.ps1", _services.Log);
        _services.Jobs = new ExecJobManager(new NullTransport()) { RunId = "install-20261117T032000Z-abc123" };
        _services.RunId = "install-20261117T032000Z-abc123";
        _services.ScriptsDir = "C:\\s";
        _services.HelperRoot = "C:\\";
        _services.AppDir = "C:\\";
        _services.RunDir = Path.Combine(Path.GetTempPath(), $"slateops-run-{Guid.NewGuid():N}");
        Directory.CreateDirectory(_services.RunDir);
        IpcMethods.RegisterAll(_dispatcher, _services);
    }

    private sealed class NullTransport : IExecTransport
    {
        public Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct) =>
            Task.FromResult("started");
        public Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct) =>
            Task.FromResult(new PollAnswer("", "", ""));
        public string? ReadStderr(string requestId) => null;
    }

    private string Call(string method, string paramsJson)
    {
        return _dispatcher.Dispatch($"{{\"v\":1,\"id\":\"1\",\"type\":\"call\",\"method\":\"{method}\",\"params\":{paramsJson}}}");
    }

    [Fact]
    public void AppInitShape()
    {
        var json = JsonNode.Parse(Call("app.init", "{}"))!.AsObject();
        Assert.True(json["ok"]!.GetValue<bool>());
        var value = json["value"]!.AsObject();
        foreach (var key in new[] { "mode", "resume", "version", "runId", "theme", "highContrast", "dpiScale", "osBuild", "locale", "devBuild" })
            Assert.True(value.ContainsKey(key), key);
        Assert.Equal("en", value["locale"]!.GetValue<string>());
    }

    [Fact]
    public void HelperRunRefusesUnknownAction()
    {
        Assert.Contains("action_unknown", Call("helper.run", """{"action":"shell"}"""), StringComparison.Ordinal);
    }

    [Fact]
    public void HelperRunRefusesBadArguments()
    {
        Assert.Contains("params_invalid",
            Call("helper.run", """{"action":"drive-check","args":{"drive":"C"}}"""), StringComparison.Ordinal);
    }

    [Fact]
    public void HelperRunRefusesHighLimit()
    {
        Assert.Contains("params_invalid",
            Call("helper.run", """{"action":"check","limitMs":99999999}"""), StringComparison.Ordinal);
    }

    [Fact]
    public void ExecStartRefusesUnknownJob()
    {
        Assert.Contains("job_unknown", Call("exec.start", """{"job":"shell"}"""), StringComparison.Ordinal);
    }

    [Fact]
    public void ExecStartRefusesUnknownSecret()
    {
        Assert.Contains("params_invalid",
            Call("exec.start", """{"job":"install","secrets":["other"]}"""), StringComparison.Ordinal);
    }

    [Fact]
    public void ExecCancelNeedsAJobId()
    {
        Assert.Contains("params_invalid", Call("exec.cancel", "{}"), StringComparison.Ordinal);
        Assert.Contains("\"ok\":true", Call("exec.cancel", """{"jobId":"x"}"""), StringComparison.Ordinal);
    }

    [Fact]
    public void OpenExternalHonorsTheAllowList()
    {
        Assert.Contains("params_invalid",
            Call("app.openExternal", """{"url":"https://evil.com/"}"""), StringComparison.Ordinal);
        Assert.Contains("params_invalid", Call("app.openExternal", "{}"), StringComparison.Ordinal);
    }

    [Fact]
    public void RegistrationPhaseValidated()
    {
        Assert.Contains("params_invalid", Call("registration.apply", """{"phase":"wipe"}"""), StringComparison.Ordinal);
    }

    [Fact]
    public void DialogPurposesValidated()
    {
        Assert.Contains("params_invalid", Call("dialog.pickFolder", """{"purpose":"system"}"""), StringComparison.Ordinal);
        Assert.Contains("params_invalid", Call("dialog.saveFile", """{"purpose":"other","suggestedName":"x"}"""), StringComparison.Ordinal);
        Assert.Contains("params_invalid", Call("dialog.saveFile", """{"purpose":"report","suggestedName":"a/b"}"""), StringComparison.Ordinal);
    }

    [Fact]
    public void RecoverySaveNeedsDriveAndKey()
    {
        Assert.Contains("params_invalid", Call("recovery.save", """{"drive":"C"}"""), StringComparison.Ordinal);
        Assert.Contains("recovery_key_missing", Call("recovery.save", """{"drive":"E:"}"""), StringComparison.Ordinal);
    }

    [Fact]
    public void LogAppendValidatesLevel()
    {
        Assert.Contains("params_invalid", Call("log.append", """{"level":"debug","message":"x"}"""), StringComparison.Ordinal);
        Assert.Contains("params_invalid", Call("log.append", """{"level":"info"}"""), StringComparison.Ordinal);
    }

    [Fact]
    public void HelperRunRefusesTrailingBackslashAndSwitchShapedPath()
    {
        // S5: a trailing backslash escapes the closing quote, turning the
        // rest of the command line into switches the allow-list never saw.
        // Refused at the allow-list: the helper is never spawned.
        var reply = Call("helper.run", """{"action":"uninstall-data","args":{"setupPath":"C:\\x\\","path":" -DeleteBackups -Keep "}}""");
        Assert.Contains("params_invalid", reply, StringComparison.Ordinal);
        Assert.DoesNotContain("helper_failed", reply, StringComparison.Ordinal);
    }

    [Fact]
    public void HelperExtraMapsSetupHelperNames()
    {
        var extra = IpcMethods.HelperExtra("save-progress", new Dictionary<string, string?>
        {
            ["stage"] = "feature_restart",
            ["setupPath"] = @"D:\setup.exe",
        });
        Assert.Equal(new[] { "-Stage", "feature_restart", "-SetupPath", @"D:\setup.exe" }, extra);
        Assert.Null(IpcMethods.HelperExtra("check",
            new Dictionary<string, string?> { ["command"] = "evil" }));
    }

    // S5 retired the hand-quoted string (ProcessStartInfo.ArgumentList quotes
    // each entry now); the attack-shaped input is refused by the allow-list
    // instead (HelperRunRefusesTrailingBackslashAndSwitchShapedPath).

    [Fact]
    public void HelperRunLongHonorsArgsAndLimit()
    {
        Assert.Contains("params_invalid",
            Call("helper.runLong", """{"action":"check","args":{"command":"evil"}}"""), StringComparison.Ordinal);
        Assert.Contains("params_invalid",
            Call("helper.runLong", """{"action":"check","limitMs":99999999}"""), StringComparison.Ordinal);
        Assert.Contains("action_unknown",
            Call("helper.runLong", """{"action":"shell"}"""), StringComparison.Ordinal);
    }

    [Fact]
    public void NewRunIdMatchesThePattern()
    {
        Assert.Matches(AllowLists.RunIdPattern, Program.NewRunId(AppMode.Setup));
        Assert.StartsWith("uninstall-", Program.NewRunId(AppMode.Uninstall), StringComparison.Ordinal);
    }

    [Fact]
    public void MutexNamesDifferPerMode()
    {
        Assert.NotEqual(SingleInstance.MutexName(AppMode.Setup), SingleInstance.MutexName(AppMode.Uninstall));
        Assert.StartsWith("SlateOpsApp-", SingleInstance.MutexName(AppMode.Maintenance), StringComparison.Ordinal);
    }
}
