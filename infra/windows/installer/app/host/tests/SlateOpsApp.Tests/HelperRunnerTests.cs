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
}
