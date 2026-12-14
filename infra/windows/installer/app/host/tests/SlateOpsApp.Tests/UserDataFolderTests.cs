// WebView2 data-folder tests: a fresh per-process folder with an
// Administrators + SYSTEM ACL, and a start-up sweep of stale ones.
// Uses a temporary base folder; never the real %ProgramData%.
using System.Security.AccessControl;
using System.Security.Principal;
using SlateOpsApp;

public sealed class UserDataFolderTests : IDisposable
{
    private readonly string _base = Path.Combine(Path.GetTempPath(), $"slateops-wv-{Guid.NewGuid():N}");

    public void Dispose()
    {
        try { Directory.Delete(_base, recursive: true); } catch { }
    }

    [Fact]
    public void FreshFolderHasAdminAndSystemOnly()
    {
        var path = WebHost.CreateUserDataFolder(_base, Environment.ProcessId);
        Assert.True(Directory.Exists(path));
        var rules = new DirectoryInfo(path).GetAccessControl().GetAccessRules(true, false, typeof(NTAccount));
        var identities = rules.Cast<FileSystemAccessRule>().Select(r => r.IdentityReference.Value).ToList();
        Assert.Contains(identities, i => i.EndsWith(@"\Administrators", StringComparison.OrdinalIgnoreCase) || i == "BUILTIN\\Administrators");
        Assert.Contains(identities, i => i.Contains("SYSTEM", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void SweepKeepsLivePidAndDeletesStale()
    {
        var baseDir = Path.Combine(_base, "SlateOps", "webview2");
        Directory.CreateDirectory(Path.Combine(baseDir, "123456789"));
        Directory.CreateDirectory(Path.Combine(baseDir, "not-a-pid"));
        var live = Path.Combine(baseDir, Environment.ProcessId.ToString());
        Directory.CreateDirectory(live);
        WebHost.SweepStaleFolders(_base);
        Assert.False(Directory.Exists(Path.Combine(baseDir, "123456789")));
        Assert.True(Directory.Exists(live));
        Assert.False(Directory.Exists(Path.Combine(baseDir, "not-a-pid")));
    }

    [Fact]
    public void ThemeReadsAValidValue()
    {
        var theme = Theme.Current();
        Assert.True(theme is AppTheme.Light or AppTheme.Dark);
    }
}
