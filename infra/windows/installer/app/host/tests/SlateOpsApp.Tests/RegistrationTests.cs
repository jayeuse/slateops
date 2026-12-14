// Registration tests (A-HOST-5): the new key, values, and shortcuts.
// The tests never touch the registry, firewall, hosts or tasks.
using SlateOpsApp;

public sealed class RegistrationTests
{
    [Fact]
    public void NewKeyIsNotTheInnoKey()
    {
        Assert.Equal(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps",
            Registration.UninstallKeyPath);
        Assert.DoesNotContain("_is1", Registration.UninstallKeyPath, StringComparison.Ordinal);
    }

    [Fact]
    public void ProtocolValues()
    {
        var values = Registration.ValuesFor(@"C:\Program Files\Slate Operations", "1.0.1");
        Assert.Equal("1.0.1", values.DisplayVersion);
        Assert.Equal(@"C:\Program Files\Slate Operations\SlateOpsApp.exe", values.DisplayIcon);
        Assert.Equal(@"C:\Program Files\Slate Operations", values.InstallLocation);
        Assert.Equal("\"C:\\Program Files\\Slate Operations\\SlateOpsApp.exe\" --mode=uninstall",
            values.UninstallString);
        Assert.Equal("\"C:\\Program Files\\Slate Operations\\SlateOpsApp.exe\" --mode=maintenance",
            values.ModifyPath);
    }

    [Fact]
    public void ShortcutAndResumeNames()
    {
        Assert.Equal("Slate Operations settings", Registration.SettingsShortcut);
        Assert.Equal("Continue Slate Operations setup", Registration.ResumeShortcut);
        Assert.Equal("SlateOpsSetup", Registration.ResumeRunOnceName);
    }

    [Fact]
    public void DesktopUrlIsAnIniFileWithTheAddress()
    {
        Assert.Equal("[InternetShortcut]\r\nURL=https://riverside-learning.local\r\n",
            Registration.DesktopUrlFileText("riverside-learning"));
        Assert.Null(Registration.DesktopUrlFileText(""));
        Assert.Null(Registration.DesktopUrlFileText("not a label!"));
    }

    [Fact]
    public void HostLabelComesFromInstallState()
    {
        var programData = Path.Combine(Path.GetTempPath(), $"slateops-pd-{Guid.NewGuid():N}");
        var state = Path.Combine(programData, "SlateOps", "state");
        Directory.CreateDirectory(state);
        try
        {
            File.WriteAllText(Path.Combine(state, "install.json"),
                """{"schema_version":1,"data_root":"E:\\SlateOps","vhd_size_gb":100,"host_label":"riverside-learning"}""");
            Assert.Equal("riverside-learning", SlateOpsApp.InstallState.HostLabelFor(programData));
            Assert.Equal("", SlateOpsApp.InstallState.HostLabelFor(
                Path.Combine(Path.GetTempPath(), $"slateops-pd-{Guid.NewGuid():N}")));
        }
        finally
        {
            try { Directory.Delete(programData, recursive: true); } catch { }
        }
    }

    private sealed class RecordingShortcuts : SlateOpsApp.IShortcutWriter
    {
        public readonly List<(string Path, string Target, string Args)> Written = new();
        public readonly List<string> Deleted = new();
        public void WriteShortcut(string path, string target, string arguments) =>
            Written.Add((path, target, arguments));
        public void Delete(string path) => Deleted.Add(path);
    }

    private static (SlateOpsApp.MemoryRegistryStore Registry, RecordingShortcuts Shortcuts, string Programs, string Desktop) NewApplierRoot()
    {
        var root = Path.Combine(Path.GetTempPath(), $"slateops-reg-{Guid.NewGuid():N}");
        var programs = Path.Combine(root, "programs");
        var desktop = Path.Combine(root, "desktop");
        Directory.CreateDirectory(programs);
        Directory.CreateDirectory(desktop);
        return (new SlateOpsApp.MemoryRegistryStore(), new RecordingShortcuts(), programs, desktop);
    }

    [Fact]
    public void ApplyInstallWritesExactValuesAndShortcuts()
    {
        // Spec 6.2 step 5: InstallLocation is the program folder, never the
        // stub's per-run stage folder (break D13).
        var (registry, shortcuts, programs, desktop) = NewApplierRoot();
        try
        {
            var target = Path.Combine(Path.GetTempPath(), $"slateops-pf-{Guid.NewGuid():N}");
            var apply = new SlateOpsApp.RegistrationApplier(registry, shortcuts, programs, desktop);
            apply.Apply("install", target, "1.2.3", "test-org");
            Assert.True(registry.KeyExists(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps"));
            Assert.Equal(target, registry.GetString(
                @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps", "InstallLocation"));
            Assert.Equal("1.2.3", registry.GetString(
                @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps", "DisplayVersion"));
            Assert.Equal($"\"{target}\\SlateOpsApp.exe\" --mode=maintenance", registry.GetString(
                @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps", "ModifyPath"));
            Assert.Contains(shortcuts.Written, w => w.Path.EndsWith(
                "Slate Operations settings.lnk", StringComparison.Ordinal));
            Assert.Equal("[InternetShortcut]\r\nURL=https://test-org.local\r\n",
                File.ReadAllText(Path.Combine(desktop, "Slate Operations.url")));
        }
        finally
        {
            try { Directory.Delete(Path.Combine(programs, ".."), recursive: true); } catch { }
        }
    }

    [Fact]
    public void ApplyUpdateRewritesTheVersion()
    {
        var (registry, shortcuts, programs, desktop) = NewApplierRoot();
        try
        {
            var apply = new SlateOpsApp.RegistrationApplier(registry, shortcuts, programs, desktop);
            apply.Apply("install", @"C:\Program Files\Slate Operations", "1.2.3", "test-org");
            apply.Apply("update", @"C:\Program Files\Slate Operations", "1.2.4", "test-org");
            Assert.Equal("1.2.4", registry.GetString(
                @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps", "DisplayVersion"));
        }
        finally
        {
            try { Directory.Delete(Path.Combine(programs, ".."), recursive: true); } catch { }
        }
    }

    [Fact]
    public void ApplyUninstallRemovesTheKeyAndTheShortcuts()
    {
        var (registry, shortcuts, programs, desktop) = NewApplierRoot();
        try
        {
            var apply = new SlateOpsApp.RegistrationApplier(registry, shortcuts, programs, desktop);
            apply.Apply("install", @"C:\Program Files\Slate Operations", "1.2.3", "test-org");
            apply.Apply("uninstall", @"C:\Program Files\Slate Operations", "", "");
            Assert.False(registry.KeyExists(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps"));
            Assert.Contains(shortcuts.Deleted, p => p.EndsWith(
                "Slate Operations settings.lnk", StringComparison.Ordinal));
            Assert.Contains(shortcuts.Deleted, p => p.EndsWith(
                "Slate Operations.url", StringComparison.Ordinal));
        }
        finally
        {
            try { Directory.Delete(Path.Combine(programs, ".."), recursive: true); } catch { }
        }
    }

    [Fact]
    public void ApplyNeverTouchesTheLegacyInnoKey()
    {
        // Spec 6.4: the legacy key goes only through RemoveLegacyInnoAsync.
        var (registry, shortcuts, programs, desktop) = NewApplierRoot();
        const string legacy = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{8B0C1D7E-3F4A-4E52-9A61-5C2D7B9E0F13}_is1";
        try
        {
            registry.WriteKey(legacy, new Dictionary<string, object> { ["DisplayName"] = "Slate Operations" });
            var apply = new SlateOpsApp.RegistrationApplier(registry, shortcuts, programs, desktop);
            apply.Apply("install", @"C:\Program Files\Slate Operations", "1.2.3", "test-org");
            apply.Apply("update", @"C:\Program Files\Slate Operations", "1.2.4", "test-org");
            apply.Apply("uninstall", @"C:\Program Files\Slate Operations", "", "");
            Assert.True(registry.KeyExists(legacy));
        }
        finally
        {
            try { Directory.Delete(Path.Combine(programs, ".."), recursive: true); } catch { }
        }
    }

    [Fact]
    public void ApplySkipsTheDesktopUrlWhenTheLabelIsUnknown()
    {
        var (registry, shortcuts, programs, desktop) = NewApplierRoot();
        try
        {
            var apply = new SlateOpsApp.RegistrationApplier(registry, shortcuts, programs, desktop);
            apply.Apply("install", @"C:\Program Files\Slate Operations", "1.2.3", "");
            Assert.DoesNotContain(shortcuts.Written, w => w.Path.EndsWith(
                "Slate Operations.url", StringComparison.Ordinal));
            Assert.False(File.Exists(Path.Combine(desktop, "Slate Operations.url")));
            Assert.Contains(shortcuts.Written, w => w.Path.EndsWith(
                "Slate Operations settings.lnk", StringComparison.Ordinal));
        }
        finally
        {
            try { Directory.Delete(Path.Combine(programs, ".."), recursive: true); } catch { }
        }
    }

    [Fact]
    public void ApplyRefusesAnUnknownPhase()
    {
        var (registry, shortcuts, programs, desktop) = NewApplierRoot();
        try
        {
            var apply = new SlateOpsApp.RegistrationApplier(registry, shortcuts, programs, desktop);
            Assert.Throws<ArgumentException>(
                () => apply.Apply("wipe", @"C:\Program Files\Slate Operations", "1.2.3", "test-org"));
        }
        finally
        {
            try { Directory.Delete(Path.Combine(programs, ".."), recursive: true); } catch { }
        }
    }

    [Fact]
    public void NoticesReadBothTexts()
    {
        // I-NOT-1: app.notices returns both texts from the app folder.
        var appDir = Path.Combine(Path.GetTempPath(), $"slateops-not-{Guid.NewGuid():N}");
        Directory.CreateDirectory(appDir);
        try
        {
            File.WriteAllText(Path.Combine(appDir, "THIRD-PARTY-NOTICES.txt"), "third party");
            File.WriteAllText(Path.Combine(appDir, "SOURCE-OFFER.txt"), "source");
            var texts = SlateOpsApp.Notices.Read(appDir);
            Assert.Equal("third party", texts.ThirdParty);
            Assert.Equal("source", texts.SourceOffer);
            Assert.Throws<FileNotFoundException>(() => SlateOpsApp.Notices.Read(
                Path.Combine(Path.GetTempPath(), $"slateops-not-{Guid.NewGuid():N}")));
        }
        finally
        {
            try { Directory.Delete(appDir, recursive: true); } catch { }
        }
    }
}
