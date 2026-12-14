// WebView2 data-folder tests: a fresh per-process GUID folder in the system
// temp dir (never the SlateOps state root) with an Administrators + SYSTEM +
// running-user DACL set in one call, failing if it exists; a start-up sweep of stale ones.
using System.Security.AccessControl;
using System.Security.Principal;
using SlateOpsApp;

public sealed class UserDataFolderTests : IDisposable
{
    private readonly List<string> _created = new();

    public void Dispose()
    {
        foreach (var dir in _created)
            try { if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true); } catch { }
    }

    [Fact]
    public void FreshFolderHasAdminSystemAndTheRunningUserOnlyOutsideTheStateRoot()
    {
        var path = WebHost.CreateUserDataFolder(Environment.ProcessId);
        _created.Add(path);
        Assert.True(Directory.Exists(path));
        Assert.StartsWith(WebHost.WebViewTempBase() + Path.DirectorySeparatorChar, path, StringComparison.Ordinal);
        var acl = new DirectoryInfo(path).GetAccessControl();
        Assert.True(acl.AreAccessRulesProtected);
        var rules = acl.GetAccessRules(true, false, typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>().ToList();
        Assert.Equal(3, rules.Count);
        Assert.All(rules, r => Assert.Equal(AccessControlType.Allow, r.AccessControlType));
        var sids = rules.Select(r => r.IdentityReference.Value).ToList();
        Assert.Contains(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null).Value, sids);
        Assert.Contains(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null).Value, sids);
        Assert.Contains(WindowsIdentity.GetCurrent().User!.Value, sids);
    }

    [Fact]
    public void CreateProtectedFolderFailsIfItExists()
    {
        var path = Path.Combine(Path.GetTempPath(), $"slateops-wv-{Guid.NewGuid():N}");
        Directory.CreateDirectory(path);
        _created.Add(path);
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        Assert.Throws<System.IO.IOException>(() => WebHost.CreateProtectedFolder(path, security));
    }

    [Fact]
    public void SweepKeepsLivePidAndDeletesStale()
    {
        var baseDir = WebHost.WebViewTempBase();
        Directory.CreateDirectory(baseDir);
        var live = Path.Combine(baseDir, $"SlateOps-{Environment.ProcessId}-{Guid.NewGuid():N}");
        var stale = Path.Combine(baseDir, $"SlateOps-123456789-{new string('f', 32)}");
        var malformed = Path.Combine(baseDir, "SlateOps-abc");
        var unrelated = Path.Combine(baseDir, $"unrelated-{Guid.NewGuid():N}");
        foreach (var dir in new[] { live, stale, malformed, unrelated })
            Directory.CreateDirectory(dir);
        _created.Add(live);
        _created.Add(unrelated);
        try
        {
            WebHost.SweepStaleFolders();
            Assert.True(Directory.Exists(live));
            Assert.False(Directory.Exists(stale));
            Assert.False(Directory.Exists(malformed));
            Assert.True(Directory.Exists(unrelated));
        }
        finally
        {
            try { if (Directory.Exists(stale)) Directory.Delete(stale, recursive: true); } catch { }
            try { if (Directory.Exists(malformed)) Directory.Delete(malformed, recursive: true); } catch { }
        }
    }

    [Fact]
    public void ThemeReadsAValidValue()
    {
        var theme = Theme.Current();
        Assert.True(theme is AppTheme.Light or AppTheme.Dark);
    }
}
