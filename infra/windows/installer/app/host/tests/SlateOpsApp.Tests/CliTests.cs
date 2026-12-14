// Cli tests (PROTOCOL.md A-HOST acceptance: exit codes 0-4, --mode, --resume, --dev-url).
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
        Assert.False(options.Resume);
    }

    [Fact]
    public void RejectsUnknownMode()
    {
        Assert.Null(Cli.Parse(["--mode=repair"], out _));
    }

    [Fact]
    public void ResumeOnlyForSetup()
    {
        var options = Cli.Parse(["--mode=setup", "--resume"], out _);
        Assert.NotNull(options);
        Assert.True(options!.Resume);
        Assert.Null(Cli.Parse(["--mode=maintenance", "--resume"], out _));
    }

    [Fact]
    public void SetupPathIsForwardedToTheHelper()
    {
        var options = Cli.Parse(["--mode=setup", @"--setup-path=D:\SlateOpsSetup.exe"], out _);
        Assert.NotNull(options);
        Assert.Equal(@"D:\SlateOpsSetup.exe", options!.SetupPath);
        // The flag is setup-only, like --resume.
        Assert.Null(Cli.Parse(["--mode=maintenance", @"--setup-path=D:\SlateOpsSetup.exe"], out _));
        Assert.Null(Cli.Parse(["--mode=setup", "--setup-path=not-a-path"], out _));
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

#if DEBUG
    [Fact]
    public void DevUrlAcceptedOnLoopbackInDebug()
    {
        var options = Cli.Parse(["--mode=setup", "--dev-url=http://localhost:5173/"], out _);
        Assert.NotNull(options);
        Assert.Equal("http://localhost:5173/", options!.DevUrl);
        Assert.Null(Cli.Parse(["--mode=setup", "--dev-url=https://example.com/"], out _));
    }
#else
    [Fact]
    public void DevUrlRejectedInRelease()
    {
        Assert.Null(Cli.Parse(["--mode=setup", "--dev-url=http://localhost:5173/"], out var error));
        Assert.Equal("dev-url is Debug-only", error);
    }
#endif
}
