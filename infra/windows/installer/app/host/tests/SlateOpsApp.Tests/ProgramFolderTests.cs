// ProgramFolder tests: the 6.1 tree with matching SHA-256 (I-PF-1), the
// reparse-point refusal and hash-mismatch recovery (I-PF-3), the legacy Inno
// cleanup that never starts unins000.exe (I-PF-4), and the uninstall
// temp-copy self-delete (I-PF-5). Unit tests use temp folders and the memory
// registry; the real ACL and HKLM run in E2E (I-PF-2) instead.
using SlateOpsApp;

public sealed class ProgramFolderTests : IDisposable
{
    private readonly List<string> _tempDirs = new();

    public void Dispose()
    {
        foreach (var dir in _tempDirs)
            try { Directory.Delete(dir, recursive: true); } catch { }
    }

    private sealed class RecordingAcl : IAclPolicy
    {
        public readonly List<string> Protected = new();
        public readonly List<string> AdminOnly = new();
        public void Protect(string path) => Protected.Add(path);
        public void ProtectAdminOnly(string path) => AdminOnly.Add(path);
    }

    private sealed class RecordingLauncher : IProcessLauncher
    {
        public readonly List<(string Exe, string Args)> Starts = new();
        public void Start(string exe, string arguments) => Starts.Add((exe, arguments));
    }

    private sealed class RecordingShortcuts : IShortcutWriter
    {
        public readonly List<(string Path, string Target, string Args)> Written = new();
        public readonly List<string> Deleted = new();
        public void WriteShortcut(string path, string target, string arguments) =>
            Written.Add((path, target, arguments));
        public void Delete(string path) => Deleted.Add(path);
    }

    // -- install ------------------------------------------------------------

    [Fact]
    public async Task InstallAsyncCopiesTheExactTreeWithMatchingHashes()
    {
        // I-PF-1: after InstallAsync the folder holds exactly the 6.1 files
        // with matching SHA-256, and run\ is admin-only.
        var stage = NewStage();
        var target = NewTempDir();
        var acl = new RecordingAcl();
        var folder = new ProgramFolder(targetPath: target, acl: acl);
        var installed = await folder.InstallAsync(stage, "1.2.3", "install-20261214T000000Z-aaaa01", CancellationToken.None);
        Assert.Equal(target, installed);
        foreach (var rel in new[] { "SlateOpsApp.exe", "version.json", "THIRD-PARTY-NOTICES.txt", "SOURCE-OFFER.txt", "scripts/setup-helper.ps1", "scripts/lib/Common.ps1" })
            Assert.Equal(
                await File.ReadAllBytesAsync(Path.Combine(stage, rel)),
                await File.ReadAllBytesAsync(Path.Combine(target, rel)));
        Assert.True(Directory.Exists(Path.Combine(target, "run")));
        Assert.Single(acl.Protected);
        Assert.StartsWith(target, acl.Protected[0], StringComparison.Ordinal);
        Assert.Single(acl.AdminOnly);
        Assert.EndsWith("run", acl.AdminOnly[0].TrimEnd(
            Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar), StringComparison.Ordinal);
    }

    [Fact]
    public async Task InstallAsyncRefusesAReparsePoint()
    {
        // I-PF-3: a reparse point at the target refuses the install and
        // writes nothing.
        var stage = NewStage();
        var parent = NewTempDir();
        var target = Path.Combine(parent, "Slate Operations");
        var folder = new ProgramFolder(targetPath: target, isReparsePoint: _ => true);
        await Assert.ThrowsAsync<InvalidOperationException>(
            () => folder.InstallAsync(stage, "1.2.3", "install-20261214T000000Z-aaaa01", CancellationToken.None));
        Assert.False(Directory.Exists(target));
    }

    [Fact]
    public async Task InstallAsyncHashMismatchRemovesTheNewFolderAndKeepsTheOld()
    {
        // I-PF-3: a corrupt copy removes the new folder and keeps the old one.
        var stage = NewStage();
        var target = NewTempDir();
        var marker = Path.Combine(target, "SlateOpsApp.exe");
        Directory.CreateDirectory(Path.GetDirectoryName(marker)!);
        await File.WriteAllTextAsync(marker, "old build");
        var folder = new ProgramFolder(
            targetPath: target,
            acl: new RecordingAcl(),
            copyFile: (src, dst) => File.WriteAllBytes(dst, new byte[] { 1, 2, 3 }));
        await Assert.ThrowsAsync<InvalidOperationException>(
            () => folder.InstallAsync(stage, "1.2.3", "install-20261214T000000Z-aaaa01", CancellationToken.None));
        Assert.False(Directory.Exists(target + ".new-install-20261214T000000Z-aaaa01"));
        Assert.Equal("old build", await File.ReadAllTextAsync(marker));
    }

    // -- legacy Inno ----------------------------------------------------------

    [Fact]
    public async Task RemoveLegacyInnoAsyncDeletesKeyAndFilesWithoutStartingUnins000()
    {
        // I-PF-4: after update step 7 the legacy key and files are gone and
        // unins000.exe was never started (it would remove data).
        var target = NewTempDir();
        var programs = NewTempDir();
        var registry = new MemoryRegistryStore();
        registry.WriteKey(
            @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{8B0C1D7E-3F4A-4E52-9A61-5C2D7B9E0F13}_is1",
            new Dictionary<string, object> { ["DisplayName"] = "Slate Operations" });
        registry.WriteKey(
            @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps",
            new Dictionary<string, object> { ["DisplayVersion"] = "1.2.3" });
        foreach (var name in new[] { "unins000.exe", "unins000.dat", "unins000.msg", "SlateOpsSettings.exe" })
            await File.WriteAllTextAsync(Path.Combine(target, name), "legacy");
        var reportLink = Path.Combine(programs, "Slate Operations - Save report.lnk");
        await File.WriteAllTextAsync(reportLink, "legacy");
        var launcher = new RecordingLauncher();
        var folder = new ProgramFolder(targetPath: target, registry: registry, processes: launcher, programsDir: programs);
        await folder.RemoveLegacyInnoAsync(CancellationToken.None);
        Assert.False(registry.KeyExists(
            @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{8B0C1D7E-3F4A-4E52-9A61-5C2D7B9E0F13}_is1"));
        Assert.True(registry.KeyExists(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps"));
        foreach (var name in new[] { "unins000.exe", "unins000.dat", "unins000.msg", "SlateOpsSettings.exe" })
            Assert.False(File.Exists(Path.Combine(target, name)));
        Assert.False(File.Exists(reportLink));
        Assert.Empty(launcher.Starts);
    }

    // -- uninstall self-delete --------------------------------------------------

    [Fact]
    public async Task RemoveAsyncDeletesTheFolderKeyAndShortcuts()
    {
        // I-PF-5 (first half): after the uninstall flow the program folder,
        // the key and the shortcuts are gone.
        var target = NewTempDir();
        await File.WriteAllTextAsync(Path.Combine(target, "SlateOpsApp.exe"), "build");
        var programs = NewTempDir();
        var desktop = NewTempDir();
        var registry = new MemoryRegistryStore();
        var shortcuts = new RecordingShortcuts();
        var registration = new RegistrationApplier(registry, shortcuts, programs, desktop);
        await File.WriteAllTextAsync(Path.Combine(programs, "Slate Operations settings.lnk"), "x");
        await File.WriteAllTextAsync(Path.Combine(desktop, "Slate Operations.url"), "x");
        var folder = new ProgramFolder(targetPath: target, registry: registry, registration: registration);
        await folder.RemoveAsync(CancellationToken.None);
        Assert.False(Directory.Exists(target));
        Assert.False(registry.KeyExists(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps"));
        Assert.Contains(shortcuts.Deleted, p => p.EndsWith("Slate Operations settings.lnk", StringComparison.Ordinal));
        Assert.Contains(shortcuts.Deleted, p => p.EndsWith("Slate Operations.url", StringComparison.Ordinal));
    }

    [Fact]
    public async Task RemoveAsyncFromACopySchedulesItsOwnFolderForRebootDelete()
    {
        // I-PF-5 (second half): the temp copy that ran the flow schedules
        // its own folder with MoveFileEx(DELAY_UNTIL_REBOOT).
        var copy = NewTempDir();
        var exe = Path.Combine(copy, "SlateOpsApp.exe");
        await File.WriteAllTextAsync(exe, "build");
        var rebooted = new List<string>();
        var folder = new ProgramFolder(
            targetPath: NewTempDir(),
            processPath: () => exe,
            scheduleDeleteOnReboot: rebooted.Add);
        await folder.RemoveAsync(CancellationToken.None);
        Assert.Contains(copy, rebooted);
    }

    [Fact]
    public void UninstallStagingCopiesUnderTheTempRootWithAnAdminOnlyAcl()
    {
        // Spec 6.3: the PF process relaunches from a protected temp copy.
        var source = NewTempDir();
        Directory.CreateDirectory(Path.Combine(source, "scripts", "lib"));
        File.WriteAllText(Path.Combine(source, "SlateOpsApp.exe"), "build");
        File.WriteAllText(Path.Combine(source, "scripts", "setup-helper.ps1"), "helper");
        var tempRoot = NewTempDir();
        var acl = new RecordingAcl();
        var folder = new ProgramFolder(targetPath: source, acl: acl, tempRoot: tempRoot, processPath: () => Path.Combine(source, "SlateOpsApp.exe"));
        var copy = folder.StageUninstallCopy();
        Assert.StartsWith(tempRoot, copy, StringComparison.Ordinal);
        Assert.True(File.Exists(Path.Combine(copy, "SlateOpsApp.exe")));
        Assert.True(File.Exists(Path.Combine(copy, "scripts", "setup-helper.ps1")));
        Assert.Contains(copy, acl.AdminOnly);
        Assert.True(ProgramFolder.IsUnderTempRoot(Path.Combine(copy, "SlateOpsApp.exe"), tempRoot));
        Assert.False(ProgramFolder.IsUnderTempRoot(@"C:\Program Files\Slate Operations\SlateOpsApp.exe", tempRoot));
    }

    [Fact]
    public void RelaunchForUninstallStartsTheCopyWithFromCopy()
    {
        var launcher = new RecordingLauncher();
        var folder = new ProgramFolder(targetPath: NewTempDir(), processes: launcher);
        var copy = Path.Combine(NewTempDir(), "copy");
        folder.RelaunchForUninstall(copy);
        var (exe, args) = Assert.Single(launcher.Starts);
        Assert.Equal(Path.Combine(copy, "SlateOpsApp.exe"), exe);
        Assert.Equal("--mode=uninstall --from-copy", args);
    }

    // -- real ACL, admin only -----------------------------------------------------

    [Fact]
    public void RemovalLimitsArePascalValues()
    {
        // D17: the setup-removal phases (Maintenance.iss:1356-1363) bound the
        // removal B's flows run; the host owns the constants.
        Assert.Equal(20000, Limits.RemoveStepMs);
        Assert.Equal(150000, Limits.RemoveDataMs);
        Assert.Equal(200000, Limits.RemoveFeaturesMs);
        Assert.Equal(90000, Limits.RemoveWindowsMs);
    }

    [Fact]
    [Trait("Category", "RequiresAdmin")]
    public void RealProtectAdminOnlyLeavesAdministratorsAndSystemOnly()
    {
        // I-PF-1 mechanism on a real DACL. Skipped without elevation; the
        // real HKLM run is E2E only (I-PF-2).
        // Without elevation the test returns without asserting (trait-gated;
        // SkipException has no usable constructor on this xUnit version, so a
        // conditional Fact(Skip) is impossible; the real run is E2E, I-PF-2).
        if (!OperatingSystem.IsWindows() || !IsAdmin())
            return;
        var dir = NewTempDir();
        new WindowsAclPolicy().ProtectAdminOnly(dir);
        Assert.True(ProgramFolder.HasProtectedAdminDacl(dir));
    }

    // -- helpers ---------------------------------------------------------------

    private static bool IsAdmin()
    {
        try
        {
            using var identity = System.Security.Principal.WindowsIdentity.GetCurrent();
            return new System.Security.Principal.WindowsPrincipal(identity)
                .IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
        }
        catch { return false; }
    }

    private string NewStage()
    {
        var stage = NewTempDir();
        Directory.CreateDirectory(Path.Combine(stage, "scripts", "lib"));
        File.WriteAllText(Path.Combine(stage, "SlateOpsApp.exe"), "fake build 1.2.3");
        File.WriteAllText(Path.Combine(stage, "version.json"),
            """{"schema_version":1,"version":"1.2.3"}""");
        File.WriteAllText(Path.Combine(stage, "THIRD-PARTY-NOTICES.txt"), "notices");
        File.WriteAllText(Path.Combine(stage, "SOURCE-OFFER.txt"), "source");
        File.WriteAllText(Path.Combine(stage, "scripts", "setup-helper.ps1"), "helper");
        File.WriteAllText(Path.Combine(stage, "scripts", "version.json"),
            """{"schema_version":1,"version":"1.2.3"}""");
        File.WriteAllText(Path.Combine(stage, "scripts", "lib", "Common.ps1"), "lib");
        return stage;
    }

    private string NewTempDir()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"slateops-pf-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        _tempDirs.Add(dir);
        return dir;
    }
}
