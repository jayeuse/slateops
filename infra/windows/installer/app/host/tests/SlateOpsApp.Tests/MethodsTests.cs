// Method contract tests: one test per refusal code, plus app.init shape.
using System.Text.Json.Nodes;
using SlateOpsApp;
using SlateOpsApp.Tests;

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
        foreach (var key in new[] { "mode", "version", "runId", "theme", "highContrast", "dpiScale", "osBuild", "locale", "devBuild" })
            Assert.True(value.ContainsKey(key), key);
        Assert.Equal("en", value["locale"]!.GetValue<string>());
        Assert.False(value.ContainsKey("resume"));
    }

    [Fact]
    public void AppInitBuildsFromStashedStateCheck()
    {
        // AppInitBuilder.Build path (spec 3.1): the stashed raw state-check
        // reply builds the v2 payload; unsafeCode flips app.close to exit 4.
        var scripts = Path.Combine(Path.GetTempPath(), $"slateops-scripts-{Guid.NewGuid():N}");
        Directory.CreateDirectory(scripts);
        try
        {
            File.WriteAllText(Path.Combine(scripts, "version.json"),
                """{"schema_version":1,"version":"1.2.3","wsl_version":"2.5.4.0","wsl_msi_name":"wsl.2.5.4.0.msi","wsl_msi_sha256":"0"}""");
            _services.ScriptsDir = scripts;
            _services.StateCheckJson = File.ReadAllText(Path.Combine(
                ContractDir(), "helper", "state-check", "safe.s01.json"));
            var json = JsonNode.Parse(Call("app.init", "{}"))!.AsObject();
            Assert.True(json["ok"]!.GetValue<bool>());
            var value = json["value"]!.AsObject();
            Assert.Equal("setup", value["mode"]!.GetValue<string>());
            Assert.Equal("1.2.3", value["version"]!.GetValue<string>());
            Assert.Equal("s01", (value["entry"] as JsonObject)!["screen"]!.GetValue<string>());
            Assert.False(value.ContainsKey("resume"));
            _services.StateCheckJson = "";
            _services.ScriptsDir = "C:\\s";
        }
        finally
        {
            try { Directory.Delete(scripts, recursive: true); } catch { }
        }
    }

    private static string ContractDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null)
        {
            var candidate = Path.Combine(dir.FullName, "infra", "windows", "installer", "app", "contract");
            if (Directory.Exists(candidate)) return candidate;
            dir = dir.Parent;
        }
        throw new InvalidOperationException("contract dir not found");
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
    public void MutexNameIsGlobalAcrossModes()
    {
        // PROTOCOL v2 (D21 fix): one named mutex covers every mode, so a
        // setup->M01 handoff never runs beside a separate maintenance start.
        Assert.Equal(@"Local\SlateOpsApp", SingleInstance.MutexName(AppMode.Setup));
        Assert.Equal(SingleInstance.MutexName(AppMode.Setup), SingleInstance.MutexName(AppMode.Uninstall));
        Assert.Equal(SingleInstance.MutexName(AppMode.Setup), SingleInstance.MutexName(AppMode.Maintenance));
        Assert.Equal(SingleInstance.MutexName(AppMode.Setup), SingleInstance.MutexName(AppMode.Update));
    }

    private sealed class QueryHelper : IHelperInvoker
    {
        public string ReplyRaw = """{"code":"listed","values":{}}""";
        public FakeHelper.CallRecord? Last;
        public Task<HelperResult> RunAsync(
            string action, string runId, string outFile, IReadOnlyList<string> extraArgs,
            IReadOnlyDictionary<string, string?> args, int limitMs,
            IProgress<ProgressLine>? progress, CancellationToken ct)
        {
            Last = new FakeHelper.CallRecord(action, runId, outFile,
                extraArgs.ToList(), args.ToDictionary(kv => kv.Key, kv => kv.Value));
            Directory.CreateDirectory(Path.GetDirectoryName(outFile) ?? ".");
            File.WriteAllText(outFile, ReplyRaw);
            return Task.FromResult(new HelperResult(
                HelperRunner.ReadResultCode(ReplyRaw), ReplyRaw, 0, false));
        }
    }

    [Fact]
    public void QueriesReturnTheNormalizedHelperResult()
    {
        var fake = new QueryHelper
        {
            ReplyRaw = """{"code":"listed","message_key":"m","values":{"drives":[]},"action":"drives","run_id":"r"}""",
        };
        _services.Helper = fake;
        try
        {
            var json = JsonNode.Parse(Call("query.drives", "{}"))!.AsObject();
            Assert.True(json["ok"]!.GetValue<bool>());
            var value = json["value"]!.AsObject();
            Assert.Equal("listed", value["code"]!.GetValue<string>());
            Assert.True((value["values"] as JsonObject)!.ContainsKey("drives"));
            Assert.Equal("drives", fake.Last!.Action);
        }
        finally
        {
            _services.Helper = new HelperRunner("powershell.exe", "C:\\s\\setup-helper.ps1", _services.Log);
        }
    }

    [Fact]
    public void QueriesValidateTheirParams()
    {
        Assert.Contains("params_invalid", Call("query.keptRead", "{}"), StringComparison.Ordinal);
        Assert.Contains("params_invalid",
            Call("query.nameCheck", """{"label":"HAS SPACE"}"""), StringComparison.Ordinal);
        Assert.Contains("params_invalid",
            Call("query.driveCheck", """{"drive":"C"}"""), StringComparison.Ordinal);
        Assert.Contains("params_invalid",
            Call("query.providerDetect", """{"domain":"not a domain!"}"""), StringComparison.Ordinal);
        Assert.Contains("params_invalid",
            Call("query.dataCheck", """{"dataRoot":""}"""), StringComparison.Ordinal);
    }

    [Fact]
    public void RecoveryGetPullsAndDiscards()
    {
        Assert.Contains("recovery_key_missing", Call("recovery.get", "{}"), StringComparison.Ordinal);
        _services.RecoveryKey.Set("TEST-AAAA-1111-2222-3333-4444-5555");
        try
        {
            var json = JsonNode.Parse(Call("recovery.get", "{}"))!.AsObject();
            Assert.True(json["ok"]!.GetValue<bool>());
            Assert.Equal("TEST-AAAA-1111-2222-3333-4444-5555",
                json["value"]!.AsObject()["key"]!.GetValue<string>());
            // The contract (PROTOCOL.md 4, contract/events/recovery.key) says groups is
            // an array of 4-character strings; the UI refuses anything else.
            var groups = json["value"]!.AsObject()["groups"]!.AsArray();
            Assert.Equal(
                new[] { "TEST", "AAAA", "1111", "2222", "3333", "4444", "5555" },
                groups.Select(g => g!.GetValue<string>()).ToArray());
            Assert.Contains("\"ok\":true", Call("recovery.discard", "{}"), StringComparison.Ordinal);
            Assert.Contains("recovery_key_missing", Call("recovery.get", "{}"), StringComparison.Ordinal);
        }
        finally
        {
            _services.RecoveryKey.Discard();
        }
    }

    [Fact]
    public void AppNoticesReadsTheAppFolder()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"slateops-app-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        var saved = _services.AppDir;
        _services.AppDir = dir;
        try
        {
            Assert.Contains("failed", Call("app.notices", "{}"), StringComparison.Ordinal);
            File.WriteAllText(Path.Combine(dir, "THIRD-PARTY-NOTICES.txt"), "third");
            File.WriteAllText(Path.Combine(dir, "SOURCE-OFFER.txt"), "offer");
            var json = JsonNode.Parse(Call("app.notices", "{}"))!.AsObject();
            Assert.True(json["ok"]!.GetValue<bool>());
            Assert.Equal("third", json["value"]!.AsObject()["thirdParty"]!.GetValue<string>());
            Assert.Equal("offer", json["value"]!.AsObject()["sourceOffer"]!.GetValue<string>());
        }
        finally
        {
            _services.AppDir = saved;
            try { Directory.Delete(dir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void OpenSettingsHonorsTheAllowList()
    {
        // Only the mapping is asserted here: launching Settings pages would
        // pop UI on the test machine.
        Assert.True(AllowLists.OpenSettingsPages.ContainsKey("windowsupdate"));
        Assert.True(AllowLists.OpenSettingsPages.ContainsKey("storagesense"));
        Assert.True(AllowLists.OpenSettingsPages.ContainsKey("dateandtime"));
        Assert.True(AllowLists.OpenSettingsPages.ContainsKey("bitlocker"));
        Assert.Contains("params_invalid",
            Call("app.openSettings", """{"page":"control-panel"}"""), StringComparison.Ordinal);
        Assert.Contains("params_invalid", Call("app.openSettings", "{}"), StringComparison.Ordinal);
    }

    [Fact]
    public void FlowStartValidatesAndCancels()
    {
        Assert.Contains("params_invalid",
            Call("flow.start", """{"flow":"setup.nope","params":{}}"""), StringComparison.Ordinal);
        Assert.Contains("params_invalid",
            Call("flow.start", """{"params":{}}"""), StringComparison.Ordinal);
        Assert.Contains("params_invalid",
            Call("flow.cancel", """{}"""), StringComparison.Ordinal);
        Assert.Contains("\"ok\":true",
            Call("flow.cancel", """{"flowId":"no-such-flow"}"""), StringComparison.Ordinal);
        var json = JsonNode.Parse(
            Call("flow.start", """{"flow":"maint.status","params":{}}"""))!.AsObject();
        Assert.True(json["ok"]!.GetValue<bool>());
        var flowId = json["value"]!.AsObject()["flowId"]!.GetValue<string>();
        Assert.True(Guid.TryParseExact(flowId, "D", out _));
        Assert.Contains("\"ok\":true",
            Call("flow.cancel", $$"""{"flowId":"{{flowId}}"}"""), StringComparison.Ordinal);
    }
}
