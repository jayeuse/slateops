// FlowFixtureTests: one parameterized test over contract/flows/** (spec
// 7.3, I-SET-1..8, I-EXEC-1..2, I-UPD-1, I-MNT-1..7, I-UNI-1, I-REP-1). The
// real orchestrators run against FakeHelper/FakeExecTransport; every helper
// and job call and its arguments are asserted in order, and the recorded
// host->UI messages must equal the fixture emits ($id/$at wildcards).
//
// Fixture gaps the runner fills deterministically (documented, no secrets):
// - runId: the first reply file's run_id, else <mode>-20261214T000000Z-<slot>.
// - engine progress: the script's progress array, else lines derived from the
//   fixture's own flow.line emits (position-matched, state done). The fake
//   feeds them; the flow parses (strict parser) and forwards them.
// - pipe-test sha256: computed over the received input (the engine hashes
//   what it got); the fixture pins the shape.
// - restore backup_time: the fake engine stdout carries it (no contract
//   stdout fixture exists); the flow reads it via ReadStdout.
// - the held admin/SMTP passwords: test-seeded fakes, normalized out of
//   input comparisons and asserted absent everywhere else (canary).
namespace SlateOpsApp.Tests;

using SlateOpsApp;
using System.Text.Json.Nodes;

public sealed class FlowFixtureTests : IDisposable
{
    private const string AdminSecret = "fake-admin-password-for-tests-001";
    private const string SmtpSecret = "fake-smtp-password-for-tests-002";

    private readonly string _temp;
    private readonly string _runDir;
    private readonly string _helperRoot;
    private readonly string _programData;
    internal HostLog? _lastLog;

    public FlowFixtureTests()
    {
        _temp = Path.Combine(Path.GetTempPath(), "slateops-flow-" + Guid.NewGuid().ToString("N"));
        _runDir = Path.Combine(_temp, "run");
        _helperRoot = Path.Combine(_temp, "helper");
        _programData = Path.Combine(_temp, "programdata");
        Directory.CreateDirectory(_runDir);
        Directory.CreateDirectory(_helperRoot);
        Directory.CreateDirectory(_programData);
        StagePayload();
        File.WriteAllText(
            Path.Combine(_programData, "SlateOps-state-install.json"), "{}");
        Directory.CreateDirectory(Path.Combine(_programData, "SlateOps", "state"));
        File.WriteAllText(
            Path.Combine(_programData, "SlateOps", "state", "install.json"),
            """{"data_root":"D:\\SlateOps","host_label":"test-org"}""");
    }

    public void Dispose()
    {
        try { Directory.Delete(_temp, recursive: true); } catch { }
    }

    private void StagePayload()
    {
        var payload = Path.Combine(_helperRoot, "payload");
        Directory.CreateDirectory(payload);
        foreach (var name in new[]
        {
            "slateops-linux-test.tar.gz", "slateops-engine-test.tar.gz",
            "slateops-server-test.oci.tar", "slateops-caddy-test.oci.tar",
            "release-manifest.json", "release-manifest.json.sigstore.json",
            "wsl.2.5.4.0.msi",
        })
            File.WriteAllText(Path.Combine(payload, name), "payload");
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

    public static IEnumerable<object[]> FlowFiles()
    {
        var root = ContractDir();
        var dir = Path.Combine(root, "flows");
        foreach (var file in Directory.GetFiles(dir, "*.json", SearchOption.AllDirectories)
            .OrderBy(p => p, StringComparer.Ordinal))
            yield return new object[] { Path.GetRelativePath(dir, file) };
    }

    [Theory]
    [MemberData(nameof(FlowFiles))]
    public async Task FlowMatchesFixture(string rel)
    {
        var root = ContractDir();
        var fixture = JsonNode.Parse(File.ReadAllText(Path.Combine(root, "flows", rel))) as JsonObject
            ?? throw new InvalidOperationException(rel);
        var flow = fixture["flow"]!.GetValue<string>();
        var @params = fixture["params"] as JsonObject ?? new JsonObject();
        var script = (fixture["script"] as JsonArray)!;
        var emits = (fixture["emits"] as JsonArray)!;

        var harness = new Harness(this, root, flow, @params, script, emits, rel);
        await harness.RunAsync();
    }

    // I-SET-8: recovery.get returns the key after install and after newKey;
    // recovery.discard makes it recovery_key_missing.
    [Fact]
    public async Task RecoveryGetPullsTheHeldKey()
    {
        var (services, ctx, clock) = BaseServices();
        var install = JsonNode.Parse(
            File.ReadAllText(Path.Combine(ContractDir(), "flows", "setup.install", "fresh-ok.json")))
            as JsonObject;
        var harness = new Harness(this, ContractDir(), "setup.install",
            install!["params"] as JsonObject ?? new JsonObject(),
            (install!["script"] as JsonArray)!, (install!["emits"] as JsonArray)!,
            "setup.install/fresh-ok.json");
        await harness.RunAsync(services, ctx, clock);
        var dispatcher = new Dispatcher();
        IpcMethods.RegisterAll(dispatcher, services);
        var get = dispatcher.Dispatch(Call("recovery.get", new JsonObject()));
        Assert.Contains("TEST-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF", get, StringComparison.Ordinal);
        var discard = dispatcher.Dispatch(Call("recovery.discard", new JsonObject()));
        Assert.Contains("\"ok\":true", discard, StringComparison.Ordinal);
        var missing = dispatcher.Dispatch(Call("recovery.get", new JsonObject()));
        Assert.Contains("recovery_key_missing", missing, StringComparison.Ordinal);
    }

    // The release check can find the Linux part's network not up yet: the
    // receive job is tried again, and the run ends the same as a first-try run.
    [Fact]
    public async Task ReceiveIsTriedAgainWhenTheReleaseCheckCannotReachTheInternet()
    {
        var fixture = JsonNode.Parse(
            File.ReadAllText(Path.Combine(ContractDir(), "flows", "setup.install", "fresh-ok.json")))
            as JsonObject;
        var script = (fixture!["script"] as JsonArray)!;
        var at = script.ToList().FindIndex(step => (step as JsonObject)?["expect"]?["job"]?.GetValue<string>() == "receive");
        Assert.True(at >= 0);
        var failing = JsonNode.Parse(script[at]!.ToJsonString()) as JsonObject;
        failing!["reply"] = "job/receive/manifest_check_unreachable";
        failing["retry"] = true;
        script.Insert(at, failing);
        var harness = new Harness(this, ContractDir(), "setup.install",
            fixture["params"] as JsonObject ?? new JsonObject(), script, (fixture["emits"] as JsonArray)!,
            "setup.install/fresh-ok.json (receive tried again)");
        await harness.RunAsync();
    }

    // I-SET-2: the UI cannot pass the setup path (param refused).
    [Fact]
    public async Task PreparePcRefusesASetupPathParam()
    {
        var (services, ctx, _) = BaseServices();
        var result = await FlowHost.RunFlowAsync(services, ctx, "setup.preparePc",
            JsonNode.Parse("""{"setupPath":"D:\\evil.exe"}""") as JsonObject,
            CancellationToken.None);
        Assert.Equal("failed", result.Done["outcome"]?.GetValue<string>());
        Assert.Equal("params_invalid", result.Done["code"]?.GetValue<string>());
        Assert.Single(result.Events);
        Assert.Equal("flow.done", result.Events[0].Event);
    }

    // I-EXEC-2 (first half): a second write flow gets flow_busy.
    [Fact]
    public void SecondWriteFlowGetsFlowBusy()
    {
        var (services, _, _) = BaseServices();
        var dispatcher = new Dispatcher();
        IpcMethods.RegisterAll(dispatcher, services);
        Assert.True(services.FlowGate.TryEnter("a", "setup.install", out _));
        var reply = dispatcher.Dispatch(Call("flow.start",
            new JsonObject { ["flow"] = "maint.email", ["params"] = new JsonObject() }));
        Assert.Contains("flow_busy", reply, StringComparison.Ordinal);
        services.FlowGate.Exit("a");
    }

    // I-EXEC-2 (second half): save report during an install skips log-bundle.
    [Fact]
    public async Task ReportDuringInstallSkipsLogBundle()
    {
        var (services, ctx, clock) = BaseServices();
        Assert.True(services.FlowGate.TryEnter("install-1", "setup.install", out _));
        var root = ContractDir();
        var fixture = JsonNode.Parse(File.ReadAllText(
            Path.Combine(root, "flows", "report.save", "with-linux.json"))) as JsonObject;
        var harness = new Harness(this, root, "report.save",
            fixture!["params"] as JsonObject ?? new JsonObject(),
            (fixture!["script"] as JsonArray)!, new JsonArray(),
            "report.save/with-linux.json", skipEmits: true);
        await harness.RunAsync(services, ctx, clock);
        Assert.DoesNotContain(harness.Transport.Submitted,
            s => s.Job == "log-bundle");
        services.FlowGate.Exit("install-1");
    }

    private static string Call(string method, JsonObject @params) =>
        new JsonObject
        {
            ["v"] = 1, ["id"] = "1", ["type"] = "call",
            ["method"] = method, ["params"] = @params,
        }.ToJsonString();

    private (HostServices Services, FlowContext Ctx, FakeClock Clock) BaseServices()
    {
        var clock = new FakeClock();
        var services = new HostServices
        {
            Mode = AppMode.Setup,
            Version = "1.2.3",
            RunId = "install-20261214T000000Z-aaaa01",
            ScriptsDir = _temp,
            AppDir = _temp,
            RunDir = _runDir,
            HelperRoot = _helperRoot,
            SetupPath = "D:\\slateops-setup.exe",
            ProgramData = _programData,
            ServiceSid = "S-1-5-21-1111111111-2222222222-3333333333-1001",
            Log = new HostLog(null),
            Secrets = new SecretStore(),
        };
        services.Secrets.Set(SecretNames.AdminPassword, AdminSecret);
        services.Log.RegisterSecret(AdminSecret);
        services.Secrets.Set(SecretNames.SmtpPassword, SmtpSecret);
        services.Log.RegisterSecret(SmtpSecret);
        var ctx = new FlowContext
        {
            FlowId = "11111111-2222-3333-4444-555555555555",
            ClockNowMs = () => clock.NowMs,
            SleepAsync = (ms, ct) => { clock.NowMs += ms; return Task.CompletedTask; },
            RandomBytes32 = static () => new byte[]
            {
                0x01, 0x23, 0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF,
                0x01, 0x23, 0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF,
                0x01, 0x23, 0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF,
                0x01, 0x23, 0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF,
            },
        };
        return (services, ctx, clock);
    }

    private sealed class FakeClock
    {
        public long NowMs;
    }

    private sealed class Harness
    {
        private readonly FlowFixtureTests _owner;
        private readonly string _root;
        private readonly string _flow;
        private readonly JsonObject _params;
        private readonly JsonArray _script;
        private readonly JsonArray _emits;
        private readonly string _rel;
        private readonly bool _skipEmits;

        public FakeExecTransport Transport { get; } = new();
        private readonly FakeHelper _helper = new();
        private readonly FakeProgramFolder _programFolder = new();
        private readonly FakeRegistration _registration = new();
        private readonly List<string> _live = new();
        // One cursor over the script: helpers consume on reply, jobs on poll,
        // job-stop on stop. Submits peek without consuming.
        private int _consumed;
        private readonly Dictionary<int, string[]> _progressByStep = new();

        public Harness(FlowFixtureTests owner, string root, string flow,
            JsonObject @params, JsonArray script, JsonArray emits, string rel,
            bool skipEmits = false)
        {
            _owner = owner;
            _root = root;
            _flow = flow;
            _params = @params;
            _script = script;
            _emits = emits;
            _rel = rel;
            _skipEmits = skipEmits;
        }

        public Task RunAsync()
        {
            var (services, ctx, clock) = _owner.BaseServices();
            return RunAsync(services, ctx, clock);
        }

        public async Task RunAsync(HostServices services, FlowContext ctx, FakeClock clock)
        {
            // The slow case models a run that has already been going 15
            // minutes when the engine job is due (update.run/slow.json). The
            // clock reads 0 at flow start, then jumps by the fixture's
            // flow.slow afterMs, so the flow-elapsed time at the slow point
            // equals afterMs. ("at" fields are wildcards.)
            var slowSeed = 0L;
            foreach (var message in _emits)
            {
                var data = (message as JsonObject)?["data"] as JsonObject;
                if (data?["afterMs"]?.GetValue<long?>() is long after && after > slowSeed)
                    slowSeed = after;
            }
            if (slowSeed > 0)
            {
                long t = 0;
                var firstRead = true;
                ctx.ClockNowMs = () =>
                {
                    if (firstRead) { firstRead = false; return 0; }
                    return slowSeed + t;
                };
                ctx.SleepAsync = (ms, ct) => { t += ms; return Task.CompletedTask; };
            }
            _owner._lastLog = services.Log;
            if (_skipEmits)
            {
                // ReportJobAllowed fails (a blocking flow runs): the flow
                // skips log-bundle, so the scripted step never runs either.
                for (var i = _script.Count - 1; i >= 0; i--)
                {
                    var expect = (_script[i] as JsonObject)!["expect"] as JsonObject;
                    if (expect?["job"]?.GetValue<string?>() == "log-bundle")
                        _script.RemoveAt(i);
                }
            }
            ctx.RunId = RunIdFor(_flow, _script, _root);
            services.RunId = ctx.RunId;
            ctx.Emit = text => _live.Add(text);
            services.Emit = text => { _live.Add(text); return ""; };
            services.Helper = _helper;
            _helper.HelperRoot = _owner._helperRoot;
            var transport = Transport;
            services.Jobs = new ExecJobManager(transport) { RunId = ctx.RunId };
            services.Jobs.Clock = ctx.ClockNowMs;
            services.ProgramFolder = _programFolder;
            _programFolder.Path = Path.Combine(_owner._temp, "pf");
            services.Registration = _registration;
            _helper.ReportStagingSecret = () => AdminSecret;

            PrecomputeProgress();
            WireHelper();
            WireTransport();

            using var cts = new CancellationTokenSource();
            Task<FlowRunResult>? run = null;
            var cancelFixture = _rel.Contains("cancel-mid", StringComparison.Ordinal);
            if (!cancelFixture)
            {
                var result = await FlowHost.RunFlowAsync(services, ctx, _flow, _params, cts.Token);
                AssertFlow(result);
            }
            else
            {
                run = FlowHost.RunFlowAsync(services, ctx, _flow, _params, cts.Token);
                await WaitForPollAsync();
                cts.Cancel();
                var result = await run;
                AssertFlow(result);
            }
        }

        private static string RunIdFor(string flow, JsonArray script, string root)
        {
            foreach (var step in script)
            {
                var reply = (step as JsonObject)?["reply"]?.GetValue<string?>();
                if (reply is null) continue;
                string? runId = null;
                try
                {
                    var file = Path.Combine(root, reply.Replace('/', Path.DirectorySeparatorChar));
                    if (File.Exists(file))
                        runId = (JsonNode.Parse(File.ReadAllText(file)) as JsonObject)?["run_id"]?.GetValue<string?>();
                }
                catch { }
                if (!string.IsNullOrEmpty(runId)) return runId;
            }
            var prefix = flow.StartsWith("maint.", StringComparison.Ordinal) ? "maintenance-20261214T000000Z-bbbb02"
                : flow.StartsWith("update.", StringComparison.Ordinal) ? "update-20261214T000000Z-cccc03"
                : flow.StartsWith("uninstall.", StringComparison.Ordinal) ? "uninstall-20261214T000000Z-dddd04"
                : flow.StartsWith("report.", StringComparison.Ordinal) ? "report-20261214T000000Z-eeee05"
                : "install-20261214T000000Z-aaaa01";
            return prefix;
        }

        // Static pre-pass: per script step, the progress lines the fake
        // stages (<out>.progress / stderr). The script's own progress array
        // wins; otherwise lines derive from the fixture's flow.line emits at
        // that step (position-matched), so the fake never invents content
        // the fixture does not show.
        private void PrecomputeProgress()
        {
            var cursor = 0;
            for (var i = 0; i < _script.Count; i++)
            {
                // A scripted retry repeats the previous step: it owns no emits.
                if ((_script[i] as JsonObject)?["retry"]?.GetValue<bool?>() == true)
                {
                    _progressByStep[i] = [];
                    continue;
                }
                // flow.slow is a position-independent marker (it can sit
                // between a step's neighbors); it never owns progress lines.
                while (cursor < _emits.Count &&
                    ((_emits[cursor] as JsonObject)?["event"]?.GetValue<string?>()) == "flow.slow")
                    cursor++;
                var listed = ((_script[i] as JsonObject)?["progress"] as JsonArray)?
                    .Select(n => n!.GetValue<string>()).ToArray();
                if (cursor < _emits.Count &&
                    ((_emits[cursor] as JsonObject)?["event"]?.GetValue<string?>()) == "flow.step")
                {
                    cursor++;
                    var lines = new List<string>();
                    while (cursor < _emits.Count &&
                        ((_emits[cursor] as JsonObject)?["event"]?.GetValue<string?>()) == "flow.line")
                    {
                        var data = (_emits[cursor] as JsonObject)!["data"] as JsonObject;
                        lines.Add($"progress {data!["job"]!.GetValue<string>()} " +
                            $"{data["n"]!.GetValue<int>()}/{data["total"]!.GetValue<int>()} " +
                            $"{data["key"]!.GetValue<string>()} done");
                        cursor++;
                    }
                    if (cursor < _emits.Count &&
                        ((_emits[cursor] as JsonObject)?["event"]?.GetValue<string?>()) == "flow.step")
                        cursor++;
                    _progressByStep[i] = listed is { Length: > 0 } ? listed : lines.ToArray();
                }
                else
                {
                    _progressByStep[i] = [];
                }
            }
        }

        private void WireHelper()
        {
            _helper.Responder = record =>
            {
                Assert.True(_consumed < _script.Count,
                    $"{_rel}: helper call {record.Action} beyond the script");
                var step = _script[_consumed] as JsonObject;
                var expect = step!["expect"] as JsonObject;
                var reply = step["reply"]!.GetValue<string>();
                Assert.Equal(expect!["helper"]?.GetValue<string>(), record.Action);
                AssertHelperArgs(expect, record);
                _consumed++;
                if (reply == "helper/_timeout")
                    return ("", []);
                var raw = File.ReadAllText(Path.Combine(_root,
                    reply.Replace('/', Path.DirectorySeparatorChar) + ".json"));
                return (raw, _progressByStep.TryGetValue(_consumed - 1, out var lines) ? lines : []);
            };
        }

        private void AssertHelperArgs(JsonObject expect, FakeHelper.CallRecord record)
        {
            var strings = new Dictionary<string, string>(StringComparer.Ordinal);
            var switches = new List<string>();
            var files = new Dictionary<string, string>(StringComparer.Ordinal);
            var i = 0;
            while (i < record.Extra.Count)
            {
                var flag = record.Extra[i];
                if (flag is "-PemFile" or "-InputFile" or "-Domain" or "-Drive" or
                    "-Label" or "-Stage" or "-Job" or "-RequestId" or "-SetupPath" or "-DataRoot")
                {
                    Assert.True(i + 1 < record.Extra.Count, $"{_rel}: flag {flag} without a value");
                    if (flag is "-PemFile" or "-InputFile") files[flag.Substring(1)] = record.Extra[i + 1];
                    else strings[ReverseFlag(flag)] = record.Extra[i + 1];
                    i += 2;
                }
                else if (flag.StartsWith('-'))
                {
                    switches.Add(flag.Substring(1));
                    i++;
                }
                else
                {
                    Assert.Fail($"{_rel}: unexpected argv token {flag}");
                    i++;
                }
            }
            foreach (var kv in (expect["args"] as JsonObject) ?? new JsonObject())
            {
                if (kv.Value is JsonValue v && v.TryGetValue<bool>(out var b) && b)
                {
                    var name = char.ToUpperInvariant(kv.Key[0]) + kv.Key.Substring(1);
                    Assert.Contains(name, switches);
                    switches.Remove(name);
                }
                else if (kv.Key is "pemFile" or "inputFile")
                {
                    var name = char.ToUpperInvariant(kv.Key[0]) + kv.Key.Substring(1);
                    Assert.True(files.TryGetValue(name, out var actual),
                        $"{_rel}: missing file arg {name}");
                    Assert.Equal(NormalizePath(kv.Value!.GetValue<string>()), actual);
                    files.Remove(name);
                }
                else
                {
                    Assert.True(strings.TryGetValue(kv.Key, out var actual),
                        $"{_rel}: missing arg {kv.Key}");
                    Assert.Equal(NormalizePath(kv.Value!.GetValue<string>()), actual);
                    strings.Remove(kv.Key);
                }
            }
            Assert.Empty(strings);
            Assert.Empty(switches);
            Assert.Empty(files);
        }

        private static string ReverseFlag(string flag) => flag switch
        {
            "-Domain" => "domain",
            "-Drive" => "drive",
            "-Label" => "label",
            "-Stage" => "stage",
            "-Job" => "job",
            "-RequestId" => "requestId",
            "-SetupPath" => "setupPath",
            "-DataRoot" => "dataRoot",
            _ => flag,
        };

        private string NormalizePath(string value) => value
            .Replace("<runDir>", _owner._runDir, StringComparison.Ordinal)
            .Replace("<cli path>", "D:\\slateops-setup.exe", StringComparison.Ordinal);

        private void WireTransport()
        {
            Transport.OnSubmit = submit =>
            {
                Assert.True(_consumed < _script.Count,
                    $"{_rel}: job submit {submit.Job} beyond the script");
                var expect = ((_script[_consumed] as JsonObject)!["expect"] as JsonObject)!;
                Assert.Equal(expect["job"]?.GetValue<string>(), submit.Job);
                AssertJobInput(expect, submit);
                // Prime engine progress/stdout at submit: the flow's first
                // poll may already return done, and progress must precede it.
                if (_progressByStep.TryGetValue(_consumed, out var lines) && lines.Length > 0)
                    Transport.StderrByRequest[submit.RequestId] = string.Join("\n", lines) + "\n";
                if (expect["job"]?.GetValue<string>() == "restore")
                    Transport.StdoutByRequest[submit.RequestId] =
                        """{"backup_time":"2026-12-14T00:00:00Z"}""";
                return "started";
            };
            Transport.OnPoll = async (requestId, runId, ct) =>
            {
                Assert.True(_consumed < _script.Count,
                    $"{_rel}: job poll beyond the script");
                var step = _script[_consumed] as JsonObject;
                var expect = step!["expect"] as JsonObject;
                var reply = step["reply"]!.GetValue<string>();
                Assert.True(expect["job"]?.GetValue<string>() is not null,
                    $"{_rel}: poll for a helper step");
                _consumed++;
                if (_consumed < _script.Count &&
                    ((_script[_consumed] as JsonObject)!["expect"] as JsonObject)?["helper"]?.GetValue<string?>() == "job-stop")
                {
                    // cancel-mid-bg: park this job's poll until the test
                    // cancels (async: the test thread must stay free to do it).
                    await Task.Delay(Timeout.Infinite, ct).ConfigureAwait(false);
                }
                if (reply.StartsWith("job/", StringComparison.Ordinal))
                {
                    var raw = File.ReadAllText(Path.Combine(_root,
                        reply.Replace('/', Path.DirectorySeparatorChar) + ".json"));
                    return new PollAnswer("done", raw, "");
                }
                var pipeRaw = File.ReadAllText(Path.Combine(_root,
                    reply.Replace('/', Path.DirectorySeparatorChar) + ".json"));
                var pipe = JsonNode.Parse(pipeRaw) as JsonObject;
                var pipeCode = pipe!["code"]!.GetValue<string>();
                var submit = Transport.Submitted.FindLast(s => s.RequestId == requestId);
                if (expect["job"]?.GetValue<string>() == "pipe-test")
                {
                    var sha = FlowShared.PipeChallengeSha(submit!.InputText ?? "");
                    pipeRaw = new JsonObject { ["code"] = "pipe_ok", ["sha256"] = sha }.ToJsonString();
                    pipeCode = "pipe_ok";
                }
                return new PollAnswer("done",
                    FakeExecTransport.PipeEnvelope(expect["job"]!.GetValue<string>(),
                        requestId, runId, pipeCode), pipeRaw);
            };
            Transport.OnStop = (requestId, runId) =>
            {
                Assert.True(_consumed < _script.Count,
                    $"{_rel}: job-stop beyond the script");
                var step = _script[_consumed] as JsonObject;
                Assert.Equal("job-stop", (step!["expect"] as JsonObject)!["helper"]?.GetValue<string>());
                _consumed++;
                return Task.CompletedTask;
            };
        }

        private async Task WaitForPollAsync()
        {
            for (var i = 0; i < 300; i++)
            {
                if (Transport.Polls.Count > 0) return;
                await Task.Delay(10);
            }
            Assert.Fail($"{_rel}: the flow never polled a job");
        }

        private void AssertJobInput(JsonObject expect, FakeExecTransport.SubmitRecord submit)
        {
            var expected = expect["input"];
            if (expected is null)
            {
                Assert.True(submit.InputText is null,
                    $"{_rel}: unexpected job input {submit.InputText}");
                return;
            }
            if (expected is JsonValue)
            {
                Assert.Equal(expected.GetValue<string>(), submit.InputText);
                return;
            }
            var actual = JsonNode.Parse(submit.InputText ?? "") as JsonObject;
            var want = expected as JsonObject;
            Assert.NotNull(actual);
            Assert.NotNull(want);
            foreach (var key in new[] { "admin_password", "password" })
            {
                var actualHas = actual.TryGetPropertyValue(key, out _);
                var wantHas = want.TryGetPropertyValue(key, out var placeholder);
                var wantPlaceholder = wantHas &&
                    placeholder?.GetValue<string?>() is string ph &&
                    ph.StartsWith("[held", StringComparison.Ordinal);
                if (actualHas && !wantHas)
                {
                    // The secret travels the pipe only: present in the real
                    // input, absent from the fixture. Assert and normalize.
                    var text = actual[key]!.GetValue<string>();
                    Assert.True(text == AdminSecret || text == SmtpSecret,
                        $"{_rel}: unexpected secret in {submit.Job} input");
                    actual.Remove(key);
                }
                else if (wantPlaceholder)
                {
                    Assert.True(actualHas, $"{_rel}: missing secret in {submit.Job} input");
                    actual[key] = placeholder!.DeepClone();
                }
            }
            Assert.True(JsonNode.DeepEquals(want, actual),
                $"{_rel}: job input mismatch want={want.ToJsonString()} actual={actual.ToJsonString()}");
        }

        private void AssertFlow(FlowRunResult result)
        {
            var outcome = result.Done["outcome"]?.GetValue<string>();
            // Failed flows stop early (rolled_back never runs update-done);
            // the consumed calls must be the script's prefix in order.
            Assert.True(_consumed <= _script.Count, $"{_rel}: consumed beyond the script");
            if (outcome == "ok")
                Assert.True(_script.Count == _consumed,
                    $"{_rel}: script steps={_script.Count} consumed={_consumed}");
            // Program-folder and registration calls: ok verdicts of install,
            // update and uninstall copy/remove and register exactly once.
            if (outcome == "ok" && _flow is "setup.install" or "update.run" or "uninstall.run")
            {
                if (_flow == "uninstall.run")
                {
                    Assert.Equal(1, _programFolder.Removed);
                    Assert.Single(_registration.Applied);
                    Assert.Equal("uninstall", _registration.Applied[0].Phase);
                }
                else
                {
                    Assert.Single(_programFolder.Installed);
                    Assert.Equal(1, _programFolder.LegacyRemoved);
                    Assert.Single(_registration.Applied);
                    var phase = _flow == "setup.install" ? "install" : "update";
                    Assert.Equal(phase, _registration.Applied[0].Phase);
                    Assert.Equal("1.2.3", _registration.Applied[0].Version);
                }
            }
            else
            {
                Assert.Empty(_programFolder.Installed);
                Assert.Equal(0, _programFolder.LegacyRemoved);
                Assert.Equal(0, _programFolder.Removed);
                Assert.Empty(_registration.Applied);
            }
            if (!_skipEmits)
                AssertEmits(result.Events);
            AssertMilestones(result.Events);
            AssertCanary(result.Events);
        }

        private void AssertEmits(IReadOnlyList<(string Event, JsonObject Data)> recorded)
        {
            var recordedText = string.Join("\n",
                recorded.Select((e, i) => $"{i}: {e.Event} {e.Data.ToJsonString()}"));
            Assert.True(_emits.Count == recorded.Count,
                $"{_rel}: emit count want={_emits.Count} got={recorded.Count}\n{recordedText}");
            var flowId = recorded.Count > 0
                ? (recorded[0].Data["flowId"]?.GetValue<string>() ?? "")
                : "";
            for (var i = 0; i < _emits.Count; i++)
            {
                var expected = _emits[i] as JsonObject;
                Assert.Equal(expected!["event"]?.GetValue<string>(), recorded[i].Event);
                var want = NormalizeExpected(expected["data"] as JsonObject, flowId);
                var got = NormalizeActual(recorded[i].Data);
                Assert.True(JsonNode.DeepEquals(want, got),
                    $"{_rel} emit {i}: want={want?.ToJsonString()} got={got?.ToJsonString()}");
            }
        }

        private static JsonObject? NormalizeExpected(JsonObject? data, string flowId)
        {
            if (data is null) return null;
            var clone = data.DeepClone() as JsonObject;
            Replace(clone, "$id", flowId);
            return clone;
        }

        private static void Replace(JsonNode? node, string from, string to)
        {
            if (node is JsonObject o)
            {
                foreach (var kv in o.ToList())
                {
                    if (kv.Value is JsonValue v && v.TryGetValue<string>(out var s) && s == from)
                        o[kv.Key] = to;
                    else Replace(kv.Value, from, to);
                }
            }
            else if (node is JsonArray a)
            {
                for (var i = 0; i < a.Count; i++)
                {
                    if (a[i] is JsonValue v && v.TryGetValue<string>(out var s) && s == from)
                        a[i] = to;
                    else Replace(a[i], from, to);
                }
            }
        }

        private static JsonObject? NormalizeActual(JsonObject? data)
        {
            // Only the volatile "at" timestamps are scrubbed: the recorded
            // flowId must equal the fixture's substituted $id exactly.
            if (data is null) return null;
            var clone = data.DeepClone() as JsonObject;
            ScrubAt(clone);
            return clone;
        }

        private static void ScrubAt(JsonNode? node)
        {
            if (node is JsonObject o)
            {
                foreach (var kv in o.ToList())
                {
                    if (kv.Key == "at") o[kv.Key] = "$at";
                    else ScrubAt(kv.Value);
                }
            }
            else if (node is JsonArray a)
            {
                foreach (var item in a) ScrubAt(item);
            }
        }

        private static void AssertMilestones(IReadOnlyList<(string Event, JsonObject Data)> recorded)
        {
            var max = 0;
            foreach (var (name, data) in recorded)
            {
                if (name != "flow.step") continue;
                var milestone = data["milestone"]?.GetValue<int>() ?? 0;
                Assert.True(milestone >= max, $"milestone went backwards: {milestone} after {max}");
                max = milestone;
            }
        }

        private void AssertCanary(IReadOnlyList<(string Event, JsonObject Data)> recorded)
        {
            // Secrets stay host-side: in memory and the pipe only, the PEM in
            // its RunDir file. Nothing secret in events, logs, argv or files.
            var pem = File.ReadAllText(Path.Combine(_root, "pipe", "install", "installed.json"));
            var pemText = (JsonNode.Parse(pem) as JsonObject)?["ca_certificate_pem"]?.GetValue<string>() ?? "";
            var keyText = "TEST-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF";
            var events = string.Join("\n", _live);
            var recordedText = string.Join("\n",
                recorded.Select(e => e.Data.ToJsonString()));
            foreach (var secret in new[] { AdminSecret, SmtpSecret })
            {
                Assert.DoesNotContain(secret, events, StringComparison.Ordinal);
                Assert.DoesNotContain(secret, recordedText, StringComparison.Ordinal);
            }
            Assert.DoesNotContain(keyText, events, StringComparison.Ordinal);
            Assert.DoesNotContain(keyText, recordedText, StringComparison.Ordinal);
            // Every helper argv, scanned as one blob: no secret travels the
            // command line (job inputs carry them through the pipe only).
            var argv = string.Join("\n", _helper.Calls.SelectMany(c => c.Extra));
            foreach (var secret in new[] { AdminSecret, SmtpSecret, keyText, pemText })
            {
                if (secret == "") continue;
                Assert.DoesNotContain(secret, argv, StringComparison.Ordinal);
            }
            // The held host log lines: registered secrets redact to [redacted].
            var held = string.Join("\n", _owner._lastLog?.Snapshot() ?? []);
            foreach (var secret in new[] { AdminSecret, SmtpSecret, keyText })
                Assert.DoesNotContain(secret, held, StringComparison.Ordinal);
            // Files under RunDir/HelperRoot: only ca.pem may hold the PEM.
            foreach (var file in Directory.GetFiles(_owner._runDir, "*", SearchOption.AllDirectories)
                .Concat(Directory.GetFiles(_owner._helperRoot, "*", SearchOption.AllDirectories)))
            {
                var content = File.ReadAllText(file);
                var name = Path.GetFileName(file);
                foreach (var secret in new[] { AdminSecret, SmtpSecret, keyText })
                    Assert.DoesNotContain(secret, content, StringComparison.Ordinal);
                if (name != "ca.pem")
                    Assert.DoesNotContain(pemText, content, StringComparison.Ordinal);
                if (name == "ca.pem")
                    Assert.StartsWith(_owner._runDir, Path.GetFullPath(file), StringComparison.Ordinal);
            }
            // The report staging file with the secret is gone before the zip.
            var staging = Directory.GetDirectories(_owner._helperRoot, "report-*");
            foreach (var dir in staging)
                Assert.DoesNotContain(Directory.GetFiles(dir),
                    f => Path.GetFileName(f) == "staged-admin.txt");
        }
    }
}
