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
}
