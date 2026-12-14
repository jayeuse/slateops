// InstallState: reads the administrator-only install state the helpers wrote
// (New-SlateOpsLayout: %ProgramData%\SlateOps\state\). The host never takes
// these paths from the UI (plan 3.2 rule 2).
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal static class InstallState
{
    // The backup drive from state\windows-changes.json (Initialize-BackupFolder
    // records backup_folder, e.g. "F:\SlateOps-backups"), or "" when unknown.
    public static string BackupDriveFor(string programData)
    {
        try
        {
            var path = Path.Combine(programData, "SlateOps", "state", "windows-changes.json");
            var json = JsonNode.Parse(File.ReadAllText(path)) as JsonObject;
            var folder = json?["backup_folder"]?.GetValue<string>() ?? "";
            if (folder.Length >= 2 && folder[1] == ':' && char.IsLetter(folder[0]))
                return folder.Substring(0, 2).ToUpperInvariant();
        }
        catch { }
        return "";
    }

    // The install address label from state\install.json (Initialize-DataFolder
    // records host_label), or "" when unknown.
    public static string HostLabelFor(string programData)
    {
        try
        {
            var path = Path.Combine(programData, "SlateOps", "state", "install.json");
            var json = JsonNode.Parse(File.ReadAllText(path)) as JsonObject;
            var label = json?["host_label"]?.GetValue<string>() ?? "";
            if (System.Text.RegularExpressions.Regex.IsMatch(label, "^[a-z0-9]+(-[a-z0-9]+)*$"))
                return label;
        }
        catch { }
        return "";
    }

    // The installed program's DisplayVersion from the uninstall key (then the
    // legacy Inno key, like Get-InstalledProgram), or "" when none is
    // installed. The registry root is injectable so unit tests use the memory
    // store (spec 3.1: installedVersion).
    public static string InstalledVersion(IRegistryStore registry) =>
        registry.GetString(Registration.UninstallKeyPath, "DisplayVersion")
            ?? registry.GetString(ProgramFolder.LegacyUninstallKeyPath, "DisplayVersion")
            ?? "";
}
