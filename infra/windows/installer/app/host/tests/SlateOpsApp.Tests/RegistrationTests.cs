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
        Assert.Equal("Slate Operations - Save report", Registration.ReportShortcut);
        Assert.Equal("Continue Slate Operations setup", Registration.ResumeShortcut);
        Assert.Equal("SlateOpsSetup", Registration.ResumeRunOnceName);
    }
}
