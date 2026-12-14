// HelperRunner tests: argument validation, exact transport shape
// (Wizard.iss:566-612), and the first-code result read (P2-2).
using SlateOpsApp;

public sealed class HelperRunnerTests
{
    // S5: one argv entry per token (ProcessStartInfo.ArgumentList), never a
    // hand-quoted string a trailing backslash could break out of.
    [Fact]
    public void ArgumentListMatchesWizardHelperParams()
    {
        var list = HelperRunner.BuildArgumentList(@"C:\s\setup-helper.ps1", "data-check",
            "install-20261117T032000Z-abc123", @"C:\o.json", new[] { "-DataRoot", "D:" });
        Assert.Equal(new[]
        {
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", @"C:\s\setup-helper.ps1", "-Action", "data-check",
            "-RunId", "install-20261117T032000Z-abc123", "-OutFile", @"C:\o.json",
            "-DataRoot", "D:",
        }, list);
    }

    [Fact]
    public void RefusesUnknownActionBadRunIdOutsideRoot()
    {
        Assert.Equal("action_unknown", HelperRunner.Validate("shell",
            "install-20261117T032000Z-abc123", @"C:\s\o.json",
            new Dictionary<string, string?>(), @"C:\s"));
        Assert.Equal("run_id_invalid", HelperRunner.Validate("check", "nope",
            @"C:\s\o.json", new Dictionary<string, string?>(), @"C:\s"));
        Assert.Equal("path_outside_root", HelperRunner.Validate("check",
            "install-20261117T032000Z-abc123", @"C:\other\o.json",
            new Dictionary<string, string?>(), @"C:\s"));
    }

    [Fact]
    public void JobResultNeedsARequestId()
    {
        Assert.Equal("argument_invalid", HelperRunner.Validate("job-result",
            "install-20261117T032000Z-abc123", @"C:\s\o.json",
            new Dictionary<string, string?>(), @"C:\s"));
    }

    [Theory]
    [InlineData("{\"code\":\"ready\",\"message_key\":\"check.verdict.ready\"}", "ready")]
    [InlineData("{\"message_key\":\"x\",\"code\":\"late\"}", "late")]
    [InlineData("no json here", "")]
    [InlineData("", "")]
    public void ReadsTheFirstCode(string text, string expected)
    {
        Assert.Equal(expected, HelperRunner.ReadResultCode(text));
    }

    [Fact]
    public async Task EndToEndWithRealPowerShell()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"slateops-helper-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        try
        {
            var outFile = Path.Combine(dir, "o.json");
            // A stand-in for setup-helper.ps1: it writes its result file, like the
            // real helper does, so the transport is proven without WSL or Inno.
            var script = Path.Combine(dir, "standin.ps1");
            await File.WriteAllTextAsync(script,
                "param($Action, $RunId, $OutFile) " +
                "[System.IO.File]::WriteAllText($OutFile, '{\"code\":\"ready\",\"message_key\":\"check.verdict.ready\"}')");
            var log = new HostLog(null);
            var runner = new HelperRunner(
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),
                    @"WindowsPowerShell\v1.0\powershell.exe"),
                script, log);
            var result = await runner.RunAsync("check",
                "install-20261117T032000Z-abc123", outFile, new List<string>(),
                new Dictionary<string, string?>(), 60000, CancellationToken.None);
            Assert.Equal("ready", result.Code);
            Assert.False(result.TimedOut);
        }
        finally
        {
            try { Directory.Delete(dir, recursive: true); } catch { }
        }
    }

    [Fact]
    public async Task TimeoutGivesNoResult()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"slateops-helper-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        try
        {
            var script = Path.Combine(dir, "slow.ps1");
            await File.WriteAllTextAsync(script,
                "param($Action, $RunId, $OutFile) Start-Sleep -Seconds 5");
            var runner = new HelperRunner(
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),
                    @"WindowsPowerShell\v1.0\powershell.exe"),
                script, new HostLog(null));
            var result = await runner.RunAsync("check",
                "install-20261117T032000Z-abc123", Path.Combine(dir, "o.json"), new List<string>(),
                new Dictionary<string, string?>(), 500, CancellationToken.None);
            Assert.True(result.TimedOut);
        }
        finally
        {
            try { Directory.Delete(dir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void BuildExtraMapsStringsSwitchesAndFiles()
    {
        var extra = HelperRunner.BuildExtra(
            new Dictionary<string, string?>
            {
                ["domain"] = "test-org.local",
                ["drive"] = "E:",
                ["stage"] = "install_started",
                ["path"] = @"D:\SlateOps",
            },
            new[] { HelperSwitch.Keep, HelperSwitch.UseKept },
            new[] { new HelperFileArg("PemFile", @"C:\run\ca.pem") });
        Assert.Equal(new[]
        {
            "-Domain", "test-org.local",
            "-Drive", "E:",
            "-Stage", "install_started",
            "-DataRoot", @"D:\SlateOps",
            "-Keep", "-UseKept",
            "-PemFile", @"C:\run\ca.pem",
        }, extra);
    }

    [Fact]
    public void BuildExtraRefusesUnknownKeys()
    {
        Assert.Null(HelperRunner.BuildExtra(
            new Dictionary<string, string?> { ["command"] = "evil" }));
        Assert.Null(HelperRunner.BuildExtra(
            new Dictionary<string, string?>(),
            files: new[] { new HelperFileArg("ExeFile", @"C:\x.exe") }));
    }

    [Fact]
    public void RefuseFileArgsStaysInsideRunDir()
    {
        var runDir = Path.Combine(Path.GetTempPath(), "slateops-run-x");
        Assert.Null(HelperRunner.RefuseFileArgs(
            new[] { new HelperFileArg("PemFile", Path.Combine(runDir, "ca.pem")) }, runDir));
        Assert.Equal("path_outside_root", HelperRunner.RefuseFileArgs(
            new[] { new HelperFileArg("PemFile", @"C:\other\ca.pem") }, runDir));
        Assert.Equal("argument_invalid", HelperRunner.RefuseFileArgs(
            new[] { new HelperFileArg("ExeFile", Path.Combine(runDir, "x.exe")) }, runDir));
    }

    [Fact]
    public void WriteRunFileStaysInsideRunDir()
    {
        var runDir = Path.Combine(Path.GetTempPath(), $"slateops-run-{Guid.NewGuid():N}");
        var path = HelperRunner.WriteRunFile(runDir, "ca.pem", new byte[] { 1, 2, 3 });
        Assert.Equal(Path.Combine(runDir, "ca.pem"), path);
        Assert.Equal(new byte[] { 1, 2, 3 }, File.ReadAllBytes(path));
        try { Directory.Delete(runDir, recursive: true); } catch { }
    }

    [Fact]
    public void ImplementsTheFlowInvokerSeam()
    {
        Assert.IsAssignableFrom<IHelperInvoker>(new HelperRunner(
            "powershell.exe", @"C:\s\setup-helper.ps1", new HostLog(null)));
    }

    private sealed class ScriptProcess : IHelperProcess
    {
        public Func<string, Task>? OnRun;
        public Task<(int ExitCode, bool TimedOut)> RunAsync(
            string powerShell, string helperScript, IReadOnlyList<string> argv,
            string outFile, int limitMs, CancellationToken ct)
        {
            if (OnRun is not null) return OnRun(outFile).ContinueWith(_ => (0, false));
            return Task.FromResult((0, false));
        }
    }

    [Fact]
    public async Task ProgressTailsTheHelperProgressFile()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"slateops-tail-{Guid.NewGuid():N}");
        Directory.CreateDirectory(Path.Combine(dir, "scripts"));
        var script = new ScriptProcess();
        var runner = new HelperRunner("powershell.exe",
            Path.Combine(dir, "scripts", "setup-helper.ps1"),
            new HostLog(null), script);
        var seen = new List<ProgressLine>();
        var progress = new Progress<ProgressLine>(line => seen.Add(line));
        var outFile = Path.Combine(dir, "o.json");
        try
        {
            script.OnRun = async outPath =>
            {
                await File.WriteAllTextAsync(outPath, """{"code":"prepared"}""");
                await File.WriteAllTextAsync(outPath + ".progress",
                    "progress pc 1/3 vmp done\nprogress pc 2/3 wsl done\n");
            };
            var result = await runner.RunAsync("prepare-pc",
                "install-20261117T032000Z-abc123", outFile, new List<string>(),
                new Dictionary<string, string?>(), 60000, progress, CancellationToken.None);
            Assert.Equal("prepared", result.Code);
            Assert.Contains(seen, l => l.Job == "pc" && l.Key == "wsl" && l.Number == 2 && l.Total == 3);
        }
        finally
        {
            try { Directory.Delete(dir, recursive: true); } catch { }
        }
    }
}
