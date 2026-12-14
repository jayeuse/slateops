// SetupExtraFlowsTests: focused tests for the setup.fix / setup.restart /
// setup.keySaved branches that have no contract fixture (C04 firmware path,
// non-leftover C29, the -Prepared mark). Fixture-covered paths live in
// FlowFixtureTests; these pin the remaining wizard behavior.
namespace SlateOpsApp.Tests;

using SlateOpsApp;
using System.Text.Json.Nodes;

public sealed class SetupExtraFlowsTests : IDisposable
{
    private readonly string _temp;
    private readonly HostServices _services;
    private readonly FakeHelper _helper;
    private readonly FakeExecTransport _transport;
    private readonly FlowContext _ctx;

    public SetupExtraFlowsTests()
    {
        _temp = Path.Combine(Path.GetTempPath(), "slateops-extra-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(_temp);
        _helper = new FakeHelper();
        _transport = new FakeExecTransport();
        _services = new HostServices
        {
            Mode = AppMode.Setup,
            Version = "1.2.3",
            RunId = "install-20261214T000000Z-aaaa01",
            ScriptsDir = _temp,
            AppDir = _temp,
            RunDir = Path.Combine(_temp, "run"),
            HelperRoot = Path.Combine(_temp, "helper"),
            SetupPath = "D:\\slateops-setup.exe",
            ProgramData = _temp,
            Log = new HostLog(null),
            Secrets = new SecretStore(),
            Helper = _helper,
            Jobs = new ExecJobManager(_transport) { RunId = "install-20261214T000000Z-aaaa01" },
            ProgramFolder = new FakeProgramFolder(),
            Registration = new FakeRegistration(),
        };
        Directory.CreateDirectory(_services.RunDir);
        Directory.CreateDirectory(_services.HelperRoot);
        _ctx = new FlowContext
        {
            FlowId = "11111111-2222-3333-4444-555555555555",
            ClockNowMs = () => 0,
            SleepAsync = (ms, ct) => Task.CompletedTask,
            RandomBytes32 = static () => new byte[32],
        };
        _ctx.RunId = _services.RunId;
        _services.Jobs.Clock = _ctx.ClockNowMs;
    }

    public void Dispose()
    {
        try { Directory.Delete(_temp, recursive: true); } catch { }
        _services.Secrets.Dispose();
        _services.Log.Dispose();
    }

    private void Script(params (string Action, string Code)[] steps)
    {
        var queue = new Queue<(string Action, string Code)>(steps);
        _helper.Responder = record =>
        {
            Assert.False(queue.Count == 0, $"unexpected helper call {record.Action}");
            var (action, code) = queue.Dequeue();
            Assert.Equal(action, record.Action);
            var raw = new JsonObject
            {
                ["code"] = code,
                ["message_key"] = "test." + code,
                ["values"] = new JsonObject(),
                ["action"] = action,
                ["run_id"] = _ctx.RunId,
            }.ToJsonString();
            return (raw, []);
        };
    }

    [Fact]
    public async Task FixC04FirmwareRunsCheckRestartWithFirmware()
    {
        // S05 did not run: no -Prepared mark (AC-W9).
        Script(("save-progress", "saved"), ("restart", "restarting"));
        var result = await FlowHost.RunFlowAsync(_services, _ctx, "setup.fix",
            JsonNode.Parse("""{"id":"C04"}""") as JsonObject, CancellationToken.None);
        Assert.Equal("ok", result.Done["outcome"]?.GetValue<string>());
        Assert.Equal("restarting", result.Done["code"]?.GetValue<string>());
        Assert.Equal(new[] { "-Stage", "check_restart", "-SetupPath", "D:\\slateops-setup.exe" },
            _helper.Calls[0].Extra);
        Assert.Equal(new[] { "-Firmware" }, _helper.Calls[1].Extra);
    }

    [Fact]
    public async Task FixC29OtherRemovesKit()
    {
        Script(("remove-kit", "removed"));
        var result = await FlowHost.RunFlowAsync(_services, _ctx, "setup.fix",
            JsonNode.Parse("""{"id":"C29","code":"other"}""") as JsonObject, CancellationToken.None);
        Assert.Equal("ok", result.Done["outcome"]?.GetValue<string>());
        Assert.Equal("removed", result.Done["code"]?.GetValue<string>());
    }

    [Fact]
    public async Task UnknownFixItemIsRefused()
    {
        var result = await FlowHost.RunFlowAsync(_services, _ctx, "setup.fix",
            JsonNode.Parse("""{"id":"C99"}""") as JsonObject, CancellationToken.None);
        Assert.Equal("failed", result.Done["outcome"]?.GetValue<string>());
        Assert.Equal("params_invalid", result.Done["code"]?.GetValue<string>());
    }

    [Fact]
    public async Task RestartCheckMarksPreparedWhenS05Ran()
    {
        _services.PreparedThisRun = true;
        Script(("save-progress", "saved"), ("restart", "restarting"));
        var result = await FlowHost.RunFlowAsync(_services, _ctx, "setup.restart",
            JsonNode.Parse("""{"kind":"check"}""") as JsonObject, CancellationToken.None);
        Assert.Equal("ok", result.Done["outcome"]?.GetValue<string>());
        Assert.Contains("-Prepared", _helper.Calls[0].Extra);
        Assert.Equal("saved",
            (result.Done["values"] as JsonObject)?["resumeCode"]?.GetValue<string>());
    }

    [Fact]
    public async Task RestartUnknownKindIsRefused()
    {
        var result = await FlowHost.RunFlowAsync(_services, _ctx, "setup.restart",
            JsonNode.Parse("""{"kind":"reboot"}""") as JsonObject, CancellationToken.None);
        Assert.Equal("params_invalid", result.Done["code"]?.GetValue<string>());
    }

    [Fact]
    public async Task KeySavedFailureSurfacesTheCode()
    {
        Script(("save-progress", "busy"));
        var result = await FlowHost.RunFlowAsync(_services, _ctx, "setup.keySaved",
            new JsonObject(), CancellationToken.None);
        Assert.Equal("failed", result.Done["outcome"]?.GetValue<string>());
        Assert.Equal("busy", result.Done["code"]?.GetValue<string>());
    }

    [Fact]
    public async Task LidTogglePersistsForWindowsSteps()
    {
        var first = await FlowHost.RunFlowAsync(_services, _ctx, "setup.fix",
            JsonNode.Parse("""{"id":"C22"}""") as JsonObject, CancellationToken.None);
        Assert.True((first.Done["values"] as JsonObject)?["lid"]?.GetValue<bool>());
        Assert.True(_services.LidHeld);
        var second = await FlowHost.RunFlowAsync(_services, _ctx, "setup.fix",
            JsonNode.Parse("""{"id":"C22"}""") as JsonObject, CancellationToken.None);
        Assert.False((second.Done["values"] as JsonObject)?["lid"]?.GetValue<bool>());
    }
}
