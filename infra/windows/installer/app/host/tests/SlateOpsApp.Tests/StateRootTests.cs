// S1 (SEC-R6): a fresh-PC start must not create or touch the SlateOps state
// root. The WebView2 data folder lives in the system temp dir, and the host
// log holds lines in memory until the helper has created the protected tree.
using SlateOpsApp;

public sealed class StateRootTests
{
    [Fact]
    public void FreshStartTouchesNoStateRoot()
    {
        var programData = Path.Combine(Path.GetTempPath(), $"slateops-pd-{Guid.NewGuid():N}");
        Directory.CreateDirectory(programData);
        var webview = WebHost.CreateUserDataFolder(Environment.ProcessId);
        try
        {
            // The data folder is outside the state root entirely.
            Assert.StartsWith(WebHost.WebViewTempBase() + Path.DirectorySeparatorChar, webview, StringComparison.Ordinal);
            var log = new HostLog(HostLog.LogPath(programData));
            log.Append("INFO", "boot");
            log.Dispose();
            Assert.False(Directory.Exists(Path.Combine(programData, "SlateOps")));
        }
        finally
        {
            try { Directory.Delete(webview, recursive: true); } catch { }
            try { Directory.Delete(programData, recursive: true); } catch { }
        }
    }

    [Fact]
    public void HeldLinesFlushWhenTheTreeBecomesSafe()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"slateops-log-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        var path = Path.Combine(dir, "app.log");
        var log = new HostLog(path);
        try
        {
            log.Append("INFO", "before");
            Assert.False(File.Exists(path));
            log.NoteHelperResult("state-check", "safe", false);
            Assert.True(File.Exists(path));
            Assert.Contains("before", File.ReadAllText(path), StringComparison.Ordinal);
            log.Append("INFO", "after");
            Assert.Contains("after", File.ReadAllText(path), StringComparison.Ordinal);
        }
        finally
        {
            log.Dispose();
            try { Directory.Delete(dir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void AbsentTreeKeepsHoldingAndTreeMakersRelease()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"slateops-log-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        var path = Path.Combine(dir, "app.log");
        var log = new HostLog(path);
        try
        {
            log.NoteHelperResult("state-check", "absent", false);
            log.Append("INFO", "fresh pc");
            Assert.False(File.Exists(path));
            log.NoteHelperResult("check", "ready", false);
            Assert.False(File.Exists(path));
            log.NoteHelperResult("save-progress", "registered", false);
            Assert.True(File.Exists(path));
        }
        finally
        {
            log.Dispose();
            try { Directory.Delete(dir, recursive: true); } catch { }
        }
    }
}
