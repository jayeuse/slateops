// Cli tests: PROTOCOL.md v2 10.1 (--resume removed, --from-copy for uninstall,
// no version literal in host source) plus the section 1 rules that stay.
using SlateOpsApp;

public sealed class CliTests
{
    [Fact]
    public void RequiresMode()
    {
        Assert.Null(Cli.Parse([], out var error));
        Assert.Equal("--mode is required", error);
    }

    [Theory]
    [InlineData("setup", AppMode.Setup)]
    [InlineData("update", AppMode.Update)]
    [InlineData("maintenance", AppMode.Maintenance)]
    [InlineData("uninstall", AppMode.Uninstall)]
    public void ParsesEachMode(string mode, AppMode expected)
    {
        var options = Cli.Parse([$"--mode={mode}"], out _);
        Assert.NotNull(options);
        Assert.Equal(expected, options.Mode);
    }

    [Fact]
    public void RejectsUnknownMode()
    {
        Assert.Null(Cli.Parse(["--mode=repair"], out _));
    }

    [Fact]
    public void ResumeIsRemoved()
    {
        // PROTOCOL v2 10.1: resume state comes from entry only. The stub no
        // longer forwards --resume, and the host refuses it.
        Assert.Null(Cli.Parse(["--mode=setup", "--resume"], out var error));
        Assert.Equal("unknown argument", error);
        Assert.Null(Cli.Parse(["--mode=maintenance", "--resume"], out _));
    }

    [Fact]
    public void SetupPathIsForwardedToTheHelper()
    {
        var options = Cli.Parse(["--mode=setup", @"--setup-path=D:\SlateOpsSetup.exe"], out _);
        Assert.NotNull(options);
        Assert.Equal(@"D:\SlateOpsSetup.exe", options!.SetupPath);
        // The flag is setup-only, like before.
        Assert.Null(Cli.Parse(["--mode=maintenance", @"--setup-path=D:\SlateOpsSetup.exe"], out _));
        Assert.Null(Cli.Parse(["--mode=setup", "--setup-path=not-a-path"], out _));
    }

    [Fact]
    public void FromCopyIsUninstallOnly()
    {
        // Spec 6.3: --from-copy marks the relaunch from the protected temp copy.
        var options = Cli.Parse(["--mode=uninstall", "--from-copy"], out _);
        Assert.NotNull(options);
        Assert.Null(Cli.Parse(["--mode=setup", "--from-copy"], out _));
        Assert.Null(Cli.Parse(["--mode=maintenance", "--from-copy"], out _));
        Assert.Null(Cli.Parse(["--mode=update", "--from-copy"], out _));
    }

    [Fact]
    public void RejectsUnknownArguments()
    {
        Assert.Null(Cli.Parse(["--mode=setup", "--fast"], out _));
    }

    [Fact]
    public void ExitCodesAreProtocolValues()
    {
        Assert.Equal(0, ExitCodes.Done);
        Assert.Equal(1, ExitCodes.Cancelled);
        Assert.Equal(2, ExitCodes.Failed);
        Assert.Equal(3, ExitCodes.RuntimeMissing);
        Assert.Equal(4, ExitCodes.StateUnsafe);
    }

    [Fact]
    public void NoVersionLiteralInHostSource()
    {
        // I-INIT-1, break D4: the version comes from scripts\version.json at
        // runtime. A literal 1.0.1 anywhere under host src is a defect.
        var src = HostSrcDir();
        var hits = new List<string>();
        foreach (var file in Directory.GetFiles(src, "*", SearchOption.AllDirectories))
        {
            // Build output (obj, bin) lists NuGet package versions: not source.
            var relative = Path.GetRelativePath(src, file);
            if (relative.StartsWith("obj" + Path.DirectorySeparatorChar, StringComparison.Ordinal)
                || relative.StartsWith("bin" + Path.DirectorySeparatorChar, StringComparison.Ordinal))
                continue;
            string text;
            try { text = File.ReadAllText(file); }
            catch { continue; }
            if (text.Contains("1.0.1", StringComparison.Ordinal))
                hits.Add(Path.GetRelativePath(src, file));
        }
        Assert.True(hits.Count == 0, "version literals in host src: " + string.Join(", ", hits));
    }

    internal static string HostSrcDir()
    {
        // The host src dir is a fixed relative path below an ancestor of the
        // test binaries, in both the repo and CI checkouts.
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null)
        {
            var candidate = Path.Combine(dir.FullName, "app", "host", "src", "SlateOpsApp");
            if (File.Exists(Path.Combine(candidate, "SlateOpsApp.csproj")))
                return candidate;
            dir = dir.Parent;
        }
        throw new InvalidOperationException("host src dir not found");
    }

#if DEBUG
    [Fact]
    public void DevUrlAcceptedOnLoopbackInDebug()
    {
        var options = Cli.Parse(["--mode=setup", "--dev-url=http://localhost:5173/"], out _);
        Assert.NotNull(options);
        Assert.Equal("http://localhost:5173/", options!.DevUrl);
        Assert.Null(Cli.Parse(["--mode=setup", "--dev-url=https://example.com/"], out _));
    }

    [Fact]
    public void DebugHooksParseAsDataOnly()
    {
        // Spec R7/7.3: the E2E switches parse in Debug and change nothing else.
        var options = Cli.Parse(
            ["--mode=setup", "--e2e-fixtures=C:\\fixtures", "--remote-debugging-port=9222"], out _);
        Assert.NotNull(options);
        Assert.Equal(AppMode.Setup, options!.Mode);
        Assert.Equal(@"C:\fixtures", options.E2eFixturesDir);
        Assert.Equal(9222, options.RemoteDebuggingPort);
        Assert.Null(Cli.Parse(["--mode=setup", "--remote-debugging-port=0"], out _));
        Assert.Null(Cli.Parse(["--mode=setup", "--remote-debugging-port=abc"], out _));
    }
#else
    [Fact]
    public void DevUrlRejectedInRelease()
    {
        Assert.Null(Cli.Parse(["--mode=setup", "--dev-url=http://localhost:5173/"], out var error));
        Assert.Equal("dev-url is Debug-only", error);
    }

    [Fact]
    public void ReleaseRejectsDebugHooks()
    {
        // Spec R7: no E2E switch or DebugHooks type in Release.
        Assert.Null(Cli.Parse(["--mode=setup", "--e2e-fixtures=C:\\fixtures"], out _));
        Assert.Null(Cli.Parse(["--mode=setup", "--remote-debugging-port=9222"], out _));
        Assert.Null(Type.GetType("SlateOpsApp.DebugHooks"));
    }
#endif
}
