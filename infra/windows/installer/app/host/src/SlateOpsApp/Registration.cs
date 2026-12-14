// Registration: PROTOCOL.md section 5, phase in install|update|uninstall.
// install writes HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps,
// the Start-menu shortcuts and the desktop address shortcut; uninstall/update
// remove exactly those again. Resume reuses the existing PowerShell
// Register-SetupResume logic via the save-progress / clear-resume helper actions.
namespace SlateOpsApp;

using Microsoft.Win32;
using System.Runtime.InteropServices;

public interface IRegistration
{
    void Apply(string phase, string programFolder, string version, string label);
}

public interface IShortcutWriter
{
    void WriteShortcut(string path, string target, string arguments);
    void Delete(string path);
}

public sealed class WindowsShortcutWriter : IShortcutWriter
{
    public void WriteShortcut(string path, string target, string arguments)
    {
        Type? shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType is null) throw new InvalidOperationException("no shell for shortcuts");
        dynamic shell = Activator.CreateInstance(shellType)!;
        try
        {
            dynamic link = shell.CreateShortcut(path);
            try
            {
                link.TargetPath = target;
                link.Arguments = arguments;
                link.Save();
            }
            finally { Marshal.FinalReleaseComObject(link); }
        }
        finally { Marshal.FinalReleaseComObject(shell); }
    }

    public void Delete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); }
        catch { }
    }
}

// IRegistration over injectable stores (spec 6.2 step 5, 6.3 step 4d).
// The static Registration below keeps its behavior for existing callers.
public sealed class RegistrationApplier : IRegistration
{
    private readonly IRegistryStore _registry;
    private readonly IShortcutWriter _shortcuts;
    private readonly string _programsDir;
    private readonly string _desktopDir;

    public RegistrationApplier(
        IRegistryStore? registry = null,
        IShortcutWriter? shortcuts = null,
        string? programsDir = null,
        string? desktopDir = null)
    {
        _registry = registry ?? new WindowsRegistryStore();
        _shortcuts = shortcuts ?? new WindowsShortcutWriter();
        _programsDir = programsDir ?? Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms);
        _desktopDir = desktopDir ?? Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory);
    }

    // phase in install|update|uninstall (PROTOCOL.md section 5). Install and
    // update write the key and the shortcuts; uninstall removes exactly those.
    // The legacy Inno key is never touched here (spec 6.4).
    public void Apply(string phase, string programFolder, string version, string label)
    {
        if (phase is not ("install" or "update" or "uninstall"))
            throw new ArgumentException("A phase of install, update or uninstall is required.", nameof(phase));
        if (phase == "uninstall")
        {
            _registry.DeleteKeyTree(Registration.UninstallKeyPath);
            RemoveShortcuts();
            return;
        }
        var values = Registration.ValuesFor(programFolder, version);
        _registry.WriteKey(Registration.UninstallKeyPath, new Dictionary<string, object>
        {
            ["DisplayName"] = Registration.DisplayName,
            ["DisplayVersion"] = values.DisplayVersion,
            ["DisplayIcon"] = values.DisplayIcon,
            ["Publisher"] = Registration.Publisher,
            ["InstallLocation"] = values.InstallLocation,
            ["UninstallString"] = values.UninstallString,
            ["ModifyPath"] = values.ModifyPath,
            ["NoModify"] = 0,
            ["NoRepair"] = 1,
        });
        CreateShortcuts(programFolder, label);
    }

    private void CreateShortcuts(string programFolder, string hostLabel)
    {
        _shortcuts.WriteShortcut(
            Path.Combine(_programsDir, Registration.SettingsShortcut + ".lnk"),
            Path.Combine(programFolder, "SlateOpsApp.exe"),
            "--mode=maintenance");
        var url = Registration.DesktopUrlFileText(hostLabel);
        if (url is null)
            return;
        File.WriteAllText(Path.Combine(_desktopDir, "Slate Operations.url"),
            url, new System.Text.UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
    }

    private void RemoveShortcuts()
    {
        _shortcuts.Delete(Path.Combine(_programsDir, Registration.SettingsShortcut + ".lnk"));
        _shortcuts.Delete(Path.Combine(_desktopDir, "Slate Operations.url"));
    }
}

internal static class Registration
{
    public const string UninstallKeyPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps";
    public const string Publisher = "Slate Operations";
    public const string DisplayName = "Slate Operations";
    public const string SettingsShortcut = "Slate Operations settings";
    public const string ResumeShortcut = "Continue Slate Operations setup";
    public const string ResumeRunOnceName = "SlateOpsSetup";

    public sealed record RegistrationValues(
        string DisplayVersion, string DisplayIcon, string InstallLocation,
        string UninstallString, string ModifyPath);

    public static RegistrationValues ValuesFor(string appDir, string version) => new(
        DisplayVersion: version,
        DisplayIcon: Path.Combine(appDir, "SlateOpsApp.exe"),
        InstallLocation: appDir,
        UninstallString: $"\"{Path.Combine(appDir, "SlateOpsApp.exe")}\" --mode=uninstall",
        ModifyPath: $"\"{Path.Combine(appDir, "SlateOpsApp.exe")}\" --mode=maintenance");

    // Writes the install registration. Throws on failure (caller maps to failed).
    public static void ApplyInstall(string appDir, string version, string programData)
    {
        var values = ValuesFor(appDir, version);
        using var key = Registry.LocalMachine.CreateSubKey(UninstallKeyPath, writable: true)
            ?? throw new InvalidOperationException("cannot open the uninstall key");
        key.SetValue("DisplayName", DisplayName, RegistryValueKind.String);
        key.SetValue("DisplayVersion", values.DisplayVersion, RegistryValueKind.String);
        key.SetValue("DisplayIcon", values.DisplayIcon, RegistryValueKind.String);
        key.SetValue("Publisher", Publisher, RegistryValueKind.String);
        key.SetValue("InstallLocation", values.InstallLocation, RegistryValueKind.String);
        key.SetValue("UninstallString", values.UninstallString, RegistryValueKind.String);
        key.SetValue("ModifyPath", values.ModifyPath, RegistryValueKind.String);
        key.SetValue("NoModify", 0, RegistryValueKind.DWord);
        key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        CreateShortcuts(appDir, InstallState.HostLabelFor(programData));
    }

    // Removes exactly what ApplyInstall wrote. Never touches the legacy Inno key.
    public static void Remove()
    {
        Registry.LocalMachine.DeleteSubKeyTree(UninstallKeyPath, throwOnMissingSubKey: false);
        RemoveShortcuts();
    }

    public static void CreateShortcuts(string appDir, string hostLabel)
    {
        var programs = Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms);
        var exe = Path.Combine(appDir, "SlateOpsApp.exe");
        // No Save report shortcut: no CLI mode saves a report headlessly, and the
        // settings shortcut (--mode=maintenance) already offers Save report.
        WriteShortcut(Path.Combine(programs, SettingsShortcut + ".lnk"), exe, "--mode=maintenance", "");
        var desktopUrl = DesktopUrlFileText(hostLabel);
        if (desktopUrl is null) return;
        var desktop = Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory);
        File.WriteAllText(Path.Combine(desktop, "Slate Operations.url"), desktopUrl,
            new System.Text.UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
    }

    public static void RemoveShortcuts()
    {
        var programs = Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms);
        TryDelete(Path.Combine(programs, SettingsShortcut + ".lnk"));
        TryDelete(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory),
            "Slate Operations.url"));
    }

    public static void RemoveResumeShortcut() =>
        TryDelete(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
            ResumeShortcut + ".lnk"));

    // The desktop address shortcut as an INI .url file. A .lnk through
    // WScript.Shell cannot hold a URL (TargetPath must be a file); null when the
    // install address is unknown, so no bogus shortcut is written.
    public static string? DesktopUrlFileText(string hostLabel)
    {
        if (string.IsNullOrWhiteSpace(hostLabel)) return null;
        var label = hostLabel.Trim().ToLowerInvariant();
        if (!System.Text.RegularExpressions.Regex.IsMatch(label, "^[a-z0-9]+(-[a-z0-9]+)*$"))
            return null;
        return "[InternetShortcut]\r\nURL=https://" + label + ".local\r\n";
    }

    private static void WriteShortcut(string path, string target, string arguments, string extra)
    {
        Type? shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType is null) throw new InvalidOperationException("no shell for shortcuts");
        dynamic shell = Activator.CreateInstance(shellType)!;
        try
        {
            dynamic link = shell.CreateShortcut(path);
            try
            {
                link.TargetPath = target;
                link.Arguments = arguments;
                if (extra != "") link.Description = extra;
                link.Save();
            }
            finally { System.Runtime.InteropServices.Marshal.FinalReleaseComObject(link); }
        }
        finally { System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shell); }
    }

    private static void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); }
        catch { }
    }
}
