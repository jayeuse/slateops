// E2eHooksTests: the CI end-to-end hooks (INTEGRATION-SPEC 7.3, risk R7).
// The Debug host drives the REAL process with the REAL UI: --e2e-fixtures
// serves fixture replies ONLY for the WSL/engine/destructive calls and
// passes everything else to the real setup-helper.ps1; the
// --remote-debugging-port maps to WebView2 browser arguments bound to
// 127.0.0.1 only. Release must not contain the switches or the types.
//
// Breaks caught: a destructive call reaching the real helper in E2E
// (account created, WSL touched, Windows features removed on the runner);
// a read-only PC fact served from a fixture (the E2E would prove nothing);
// a CDP port bound off-loopback; a Debug hook leaking into Release.
#if DEBUG
using SlateOpsApp;
using System.Text.Json.Nodes;

public sealed class E2eHooksTests : IDisposable
{
    private readonly string _temp;
    private readonly string _fixtures;
    private readonly RecordingHelper _inner = new();

    public E2eHooksTests()
    {
        _temp = Path.Combine(Path.GetTempPath(), "slateops-e2e-" + Guid.NewGuid().ToString("N"));
        _fixtures = Path.Combine(_temp, "fx");
        Directory.CreateDirectory(_fixtures);
    }

    public void Dispose()
    {
        try { Directory.Delete(_temp, recursive: true); } catch { }
    }

    private void WritePlan(string json) =>
        File.WriteAllText(Path.Combine(_fixtures, "plan.json"), json);

    private string WriteFixture(string rel, string content)
    {
        var path = Path.Combine(_fixtures, rel.Replace('/', Path.DirectorySeparatorChar));
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, content);
        return rel;
    }

    private static Task<HelperResult> Run(
        IHelperInvoker helper, string action, string outName,
        Dictionary<string, string?>? args = null) =>
        helper.RunAsync(action, "install-20261214T000000Z-aaaa01",
            Path.Combine(Path.GetTempPath(), outName + ".json"),
            new List<string>(), args ?? new Dictionary<string, string?>(),
            Limits.HelperLimitMs, progress: null, CancellationToken.None);

    [Fact]
    public void FixtureActionWithAPlanNeverReachesTheRealHelper()
    {
        // Break: prepare-data (creates the data folder/VHD) runs for real.
        var rel = WriteFixture("contract/helper/prepare-data/ready.json",
            """{"code":"ready","message_key":"setup.prepare.ready","values":{"vhd_size_gb":45},"action":"prepare-data","run_id":"x"}""");
        WritePlan("{\"helper.prepare-data\":\"" + rel + "\"}");
        var e2e = new E2eHelper(_inner, _fixtures);
        var result = Run(e2e, "prepare-data", "e2e-prep").GetAwaiter().GetResult();
        Assert.Equal("ready", result.Code);
        Assert.Empty(_inner.Calls);
    }

    [Fact]
    public void FixtureActionWithoutAPlanFailsClosedInsteadOfRunningTheRealHelper()
    {
        // Break: a missing plan entry silently runs the real service helper
        // and creates the slateops-svc account on the runner.
        WritePlan("{}");
        var e2e = new E2eHelper(_inner, _fixtures);
        var result = Run(e2e, "service", "e2e-svc").GetAwaiter().GetResult();
        Assert.Equal("e2e_no_fixture", result.Code);
        Assert.Empty(_inner.Calls);
    }

    [Fact]
    public void ReadOnlyPcFactsAlwaysReachTheRealHelperEvenWhenPlanned()
    {
        // Break: the E2E asserts a fixture verdict instead of the runner's
        // real check/drives report. Every real action passes through even
        // when the plan names a fixture for it.
        foreach (var action in E2eHelper.RealActions)
            WritePlan("{\"" + "helper." + action + "\":\"contract/helper/x.json\"}");
        var e2e = new E2eHelper(_inner, _fixtures);
        foreach (var action in E2eHelper.RealActions)
            Run(e2e, action, "e2e-real-" + action).GetAwaiter().GetResult();
        Assert.Equal(E2eHelper.RealActions.Count, _inner.Calls.Count);
        Assert.All(_inner.Calls, c => Assert.DoesNotContain(c, E2eHelper.FixtureActions));
    }

    [Fact]
    public void CheckStaysRealByDefaultAndUsesTheFallbackOnlyWhenPlanned()
    {
        // Break: the runner's real check verdict is replaced by a fixture
        // without the driver asking for it (phase A must prove the real PC).
        var realOnly = new E2eHelper(_inner, _fixtures);
        WritePlan("{}");
        Run(realOnly, "check", "e2e-check-real").GetAwaiter().GetResult();
        Assert.Single(_inner.Calls);
        var rel = WriteFixture("contract/helper/check/ready.json",
            """{"code":"ready","message_key":"check.verdict.ready","values":{"verdict":"ready","rows":[]},"action":"check","run_id":"x"}""");
        WritePlan("{\"fallback.check\":\"" + rel + "\"}");
        var fallback = new E2eHelper(_inner, _fixtures);
        var result = Run(fallback, "check", "e2e-check-fallback").GetAwaiter().GetResult();
        Assert.Equal("ready", result.Code);
        Assert.Single(_inner.Calls);
    }

    [Theory]
    [InlineData("state-check")]
    [InlineData("drives")]
    [InlineData("data-check")]
    [InlineData("drive-check")]
    [InlineData("name-check")]
    [InlineData("time-zone")]
    [InlineData("r7")]
    [InlineData("printers")]
    [InlineData("kept-read")]
    [InlineData("report-collect")]
    [InlineData("report-zip")]
    public void RealActionsAreNeverFixtureActions(string action)
    {
        Assert.DoesNotContain(action, E2eHelper.FixtureActions);
    }

    [Fact]
    public void FixtureAllowListCoversTheDestructiveCallsAndNothingQueryable()
    {
        // The exact allow-list: WSL/engine/destructive helpers plus the
        // engine-touching helpers the install/update/uninstall flows need
        // (account-sid, prepare-backup, engine-status, update-*). Queryable
        // PC facts and report/uninstall reads stay out (see RealActions).
        foreach (var action in new[]
        {
            "prepare-pc", "prepare-data", "service", "account-sid", "start-boot",
            "prepare-backup", "windows-steps", "https-check", "repair", "restart",
            "uninstall-stop", "uninstall-data", "remove-windows",
            "setup-remove-data", "remove-features",
            "engine-status", "update-prepare", "update-wsl", "update-done",
        })
            Assert.Contains(action, E2eHelper.FixtureActions);
        Assert.Equal(new[] { "check", "recheck" }, E2eHelper.FallbackActions);
    }

    [Fact]
    public void PlanPathsCannotEscapeTheFixturesDir()
    {
        // Break: a plan entry "../secret.json" is read and served as a
        // helper reply (or an exception leaks the path to the UI).
        WritePlan("""{"helper.prepare-data":"../outside.json"}""");
        File.WriteAllText(Path.Combine(_temp, "outside.json"), """{"code":"ready"}""");
        var e2e = new E2eHelper(_inner, _fixtures);
        var result = Run(e2e, "prepare-data", "e2e-escape").GetAwaiter().GetResult();
        Assert.Equal("e2e_no_fixture", result.Code);
        Assert.Empty(_inner.Calls);
    }

    [Fact]
    public void ExecTransportServesEveryJobFromFixturesAndNeverSpawns()
    {
        // Break: an engine job runs for real on the runner (WSL import,
        // engine install). Every job answers from the plan; pipe-test
        // hashes what it got, like the engine.
        var wsl = WriteFixture("contract/job/wslconfig/ok.json",
            """{"code":"done","message_key":"exec.done","values":{"exec":{"request_id":"r","job":"wslconfig","exit_code":0,"code":"written"}},"action":"job-result","run_id":"x"}""");
        var install = WriteFixture("contract/pipe/install/installed.json",
            """{"code":"installed","recovery_key":"TEST-AAAA","ca_certificate_pem":"PEM","ca_security_code":"DE:AD"}""");
        WritePlan("{\"" + "job.wslconfig" + "\":\"" + wsl + "\",\"" + "pipe.install" + "\":\"" + install + "\"}");
        var transport = new E2eExecTransport(_fixtures);
        var rid = Guid.NewGuid().ToString("D");
        Assert.Equal("started", transport.SubmitAsync(
            "wslconfig", rid, "install-20261214T000000Z-aaaa01", null, CancellationToken.None)
            .GetAwaiter().GetResult());
        var poll = transport.PollResultAsync(rid, "install-20261214T000000Z-aaaa01", CancellationToken.None)
            .GetAwaiter().GetResult();
        Assert.Equal("done", poll.Code);
        Assert.Contains("wslconfig", poll.RawResult, StringComparison.Ordinal);
        var installRid = Guid.NewGuid().ToString("D");
        transport.SubmitAsync("install", installRid, "install-20261214T000000Z-aaaa01",
            """{"run_id":"r"}""", CancellationToken.None).GetAwaiter().GetResult();
        var installPoll = transport.PollResultAsync(installRid, "install-20261214T000000Z-aaaa01", CancellationToken.None)
            .GetAwaiter().GetResult();
        Assert.Equal("done", installPoll.Code);
        Assert.Contains("TEST-AAAA", installPoll.PipeOutput, StringComparison.Ordinal);
        var pipeRid = Guid.NewGuid().ToString("D");
        const string challenge = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        transport.SubmitAsync("pipe-test", pipeRid, "install-20261214T000000Z-aaaa01",
            "\"" + challenge + "\"", CancellationToken.None).GetAwaiter().GetResult();
        var pipePoll = transport.PollResultAsync(pipeRid, "install-20261214T000000Z-aaaa01", CancellationToken.None)
            .GetAwaiter().GetResult();
        var pipe = System.Text.Json.Nodes.JsonNode.Parse(pipePoll.PipeOutput) as JsonObject;
        Assert.Equal(FlowShared.PipeChallengeSha(challenge), pipe!["sha256"]!.GetValue<string>());
        Assert.Equal("started", transport.SubmitAsync(
            "receive", Guid.NewGuid().ToString("D"), "install-20261214T000000Z-aaaa01", null, CancellationToken.None)
            .GetAwaiter().GetResult());
        var unplanned = transport.PollResultAsync(Guid.NewGuid().ToString("D"), "install-20261214T000000Z-aaaa01", CancellationToken.None)
            .GetAwaiter().GetResult();
        Assert.Equal("e2e_no_fixture", unplanned.Code);
    }

    [Fact]
    public void PipeTestHashesTheRawHexTheHostSends()
    {
        // Break: ExecJobs hands a string input to the transport as the raw
        // 64-hex text (no JSON quotes), like the engine receives it. A fake
        // that only understood a quoted string answered the hash of nothing
        // and the install stopped at "cannot pass the password safely".
        WritePlan("{}");
        var transport = new E2eExecTransport(_fixtures);
        var rid = Guid.NewGuid().ToString("D");
        const string challenge = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
        transport.SubmitAsync("pipe-test", rid, "install-20261214T000000Z-aaaa01",
            challenge, CancellationToken.None).GetAwaiter().GetResult();
        var poll = transport.PollResultAsync(rid, "install-20261214T000000Z-aaaa01", CancellationToken.None)
            .GetAwaiter().GetResult();
        var pipe = System.Text.Json.Nodes.JsonNode.Parse(poll.PipeOutput) as JsonObject;
        Assert.Equal(FlowShared.PipeChallengeSha(challenge), pipe!["sha256"]!.GetValue<string>());
    }

    [Fact]
    public void PipeJobFailureMayComeFromAJobEnvelopeWithoutAPipeFrame()
    {
        // The negative E2E path: job.install answers the provisioning_failed
        // envelope with no pipe output, so no key is ever held.
        var rel = WriteFixture("contract/job/install/provisioning_failed.json",
            """{"code":"done","message_key":"exec.done","values":{"exec":{"request_id":"r","job":"install","exit_code":1,"code":"provisioning_failed"}},"action":"job-result","run_id":"x"}""");
        WritePlan("{\"job.install\":\"" + rel + "\"}");
        var transport = new E2eExecTransport(_fixtures);
        var rid = Guid.NewGuid().ToString("D");
        transport.SubmitAsync("install", rid, "install-20261214T000000Z-aaaa01",
            """{"run_id":"r"}""", CancellationToken.None).GetAwaiter().GetResult();
        var poll = transport.PollResultAsync(rid, "install-20261214T000000Z-aaaa01", CancellationToken.None)
            .GetAwaiter().GetResult();
        Assert.Equal("done", poll.Code);
        Assert.Equal("", poll.PipeOutput);
        Assert.Contains("provisioning_failed", poll.RawResult, StringComparison.Ordinal);
    }

    [Fact]
    public void RemoteDebuggingArgsStayOnLoopback()
    {
        // Break: the CDP port binds off-loopback on the runner.
        var args = DebugHooks.BuildRemoteDebuggingArgs(9222);
        Assert.Contains("--remote-debugging-port=9222", args, StringComparison.Ordinal);
        Assert.Contains("127.0.0.1", args, StringComparison.Ordinal);
        Assert.DoesNotContain("0.0.0.0", args, StringComparison.Ordinal);
        Assert.Throws<ArgumentOutOfRangeException>(() => DebugHooks.BuildRemoteDebuggingArgs(0));
    }

    [Fact]
    public void UninstallCopyRelaunchKeepsTheE2eSwitches()
    {
        // Break: the protected temp copy for --mode=uninstall relaunches
        // without the hooks, so the copy runs the real removal on the runner.
        var args = DebugHooks.E2eUninstallArgs(@"C:\e2e fx", 9222);
        var joined = string.Join(" ", args);
        Assert.Contains("--mode=uninstall", joined, StringComparison.Ordinal);
        Assert.Contains("--from-copy", joined, StringComparison.Ordinal);
        Assert.Contains("--e2e-fixtures=", joined, StringComparison.Ordinal);
        Assert.Contains("--remote-debugging-port=9222", joined, StringComparison.Ordinal);
    }

    [Fact]
    public void SelftestServicesBuildAnInitWithAnEntryScreen()
    {
        // Parent finding (CI run 49416228769): the smoke built a bare
        // HostServices with no Entry/StateCheckJson/Version, so the first
        // screen was blank (3,703-byte PNG, exit 0). The selftest path
        // must use the same BuildServices as a real run.
        var dir = Path.Combine(Path.GetTempPath(), "slateops-e2e-selftest-" + Guid.NewGuid().ToString("N"));
        var scripts = Path.Combine(dir, "scripts");
        Directory.CreateDirectory(scripts);
        try
        {
            File.WriteAllText(Path.Combine(scripts, "version.json"),
                """{"schema_version":1,"version":"1.2.3","wsl_version":"3.0.5.0"}""");
            File.WriteAllText(Path.Combine(scripts, "setup-helper.ps1"), "# test stub");
            var log = new HostLog(null);
            var helper = new HelperRunner("powershell.exe",
                Path.Combine(scripts, "setup-helper.ps1"), log);
            var options = Cli.Parse(["--mode=setup"], out _);
            Assert.NotNull(options);
            var services = Program.BuildServices(options!, log, dir, dir, scripts,
                HostPaths.HelperRootFor(scripts), helper, "safe", null, "");
            Assert.NotNull(services.Entry);
            Assert.NotEqual("", services.Version);
            var built = AppInitBuilder.Build(services,
                """{"code":"safe","message_key":"state.safe","values":{"entry":{"screen":"S01","next":""}},"action":"state-check","run_id":"x"}""")
                as JsonObject;
            Assert.NotNull(built);
            Assert.Equal("s01", built!["entry"]!["screen"]!.GetValue<string>());
        }
        finally
        {
            try { Directory.Delete(dir, recursive: true); } catch { }
        }
    }

    private sealed class RecordingHelper : IHelperInvoker
    {
        public List<string> Calls { get; } = new();
        public string HelperRoot { get; set; } = "";
        public Task<HelperResult> RunAsync(
            string action, string runId, string outFile, IReadOnlyList<string> extraArgs,
            IReadOnlyDictionary<string, string?> args, int limitMs,
            IProgress<ProgressLine>? progress, CancellationToken ct)
        {
            Calls.Add(action);
            return Task.FromResult(new HelperResult("none", """{"code":"none"}""", 0, false));
        }
    }
}
#else
public sealed class E2eHooksTests
{
    [Fact]
    public void ReleaseHasNoE2eHooks()
    {
        // Risk R7: no Debug hook may leak into Release (switches, types,
        // loopback CDP args). CliTests pins the switch refusal; here the
        // type and arg-builder absence.
        Assert.Null(Type.GetType("SlateOpsApp.E2eHelper"));
        Assert.Null(Type.GetType("SlateOpsApp.E2eExecTransport"));
        Assert.Null(Type.GetType("SlateOpsApp.DebugHooks"));
    }
}
#endif
