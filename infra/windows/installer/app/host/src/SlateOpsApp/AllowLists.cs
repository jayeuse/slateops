// AllowLists: the exact PowerShell allow-lists the host enforces (PROTOCOL.md section 6).
// setup-helper.ps1 = infra/windows/installer/scripts/setup-helper.ps1 (ValidateSet, lines 19-25)
// Exec.ps1 = infra/windows/installer/scripts/lib/Exec.ps1 ($SlateOpsExec, lines 14-40)
// Common.ps1 RunIdPattern = infra/windows/installer/scripts/lib/Common.ps1:68
namespace SlateOpsApp;

using System.Text.RegularExpressions;

internal static class AllowLists
{
    public static readonly IReadOnlySet<string> HelperActions = new HashSet<string>(StringComparer.Ordinal)
    {
        "state-check", "check", "recheck", "facts", "time-zone", "fix-network-private", "remove-kit",
        "save-progress", "clear-resume", "restart", "prepare-pc", "prepare-data", "service", "job",
        "job-result", "start-boot", "windows-steps", "account-sid", "r7", "provider-detect", "drives",
        "drive-check", "prepare-backup", "printers", "data-check", "name-check", "https-check",
        "job-stop", "report-collect", "report-zip", "fix-mdns", "uninstall-info", "uninstall-stop",
        "uninstall-data", "remove-windows", "kept-read", "restore-kept", "kept-status", "kept-return",
        "kept-done", "setup-remove-data", "remove-features", "engine-status", "repair", "security-code",
        "update-prepare", "update-wsl", "update-done", "start-with-windows-on", "start-with-windows-off",
    };

    public static readonly IReadOnlySet<string> EngineJobs = new HashSet<string>(StringComparer.Ordinal)
    {
        "receive", "prepare", "prefetch", "smtp-test", "install", "status", "update", "set-email",
        "set-backup-target", "new-recovery-key", "export-trust", "log-bundle", "prepare-uninstall",
        "restore", "admin-password", "stop", "start",
    };

    public static readonly IReadOnlySet<string> WindowsJobs = new HashSet<string>(StringComparer.Ordinal)
    {
        "wslconfig", "import-distro", "wsl-facts", "pipe-test", "terminate-distro",
        "unregister-distro", "import-kept",
    };

    public static readonly IReadOnlySet<string> PipeInputJobs = new HashSet<string>(StringComparer.Ordinal)
    {
        "smtp-test", "set-email", "install", "pipe-test", "admin-password",
    };

    public static readonly IReadOnlySet<string> PipeOutputJobs = new HashSet<string>(StringComparer.Ordinal)
    {
        "install", "new-recovery-key", "pipe-test", "smtp-test",
    };

    // app.openSettings allow-list (spec 5.1 s02 fix row; Wizard.iss:3097-3108).
    // ms-settings: pages open through Explorer (de-elevated); the BitLocker
    // page opens control.exe with a fixed argument only.
    public static readonly IReadOnlyDictionary<string, (string File, string Arguments)> OpenSettingsPages =
        new Dictionary<string, (string File, string Arguments)>(StringComparer.Ordinal)
        {
            ["windowsupdate"] = ("explorer.exe", "ms-settings:windowsupdate"),
            ["storagesense"] = ("explorer.exe", "ms-settings:storagesense"),
            ["dateandtime"] = ("explorer.exe", "ms-settings:dateandtime"),
            ["bitlocker"] = (BitLockerControlExe, "/name Microsoft.BitLockerDriveEncryption"),
        };

    internal static string BitLockerControlExe =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "control.exe");

    public static bool IsJob(string job) => EngineJobs.Contains(job) || WindowsJobs.Contains(job);

    // setup-helper.ps1 param patterns.
    public static readonly Regex DomainPattern = new(@"^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63}){1,8}$", RegexOptions.Compiled);
    public static readonly Regex DrivePattern = new(@"^[A-Z]:$", RegexOptions.Compiled);
    public static readonly Regex LabelPattern = new(@"^[a-z0-9]+(-[a-z0-9]+)*$", RegexOptions.Compiled);
    public static readonly Regex RunIdPattern = new(@"^(install|update|uninstall|maintenance|report|boot|backup|package-night|renewal)-[0-9]{8}T[0-9]{6}Z-[a-z0-9]{6}$", RegexOptions.Compiled);
    public static readonly Regex VersionPattern = new(@"^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})(-rc\.[1-9][0-9]{0,3})?$", RegexOptions.Compiled);

    public static readonly IReadOnlySet<string> Stages = new HashSet<string>(StringComparer.Ordinal)
    {
        "", "check_restart", "feature_restart", "continue_later",
        "install_started", "install_finished", "key_saved",
    };

    // Refusal codes for helper.run / exec.start arguments outside the allow-lists.
    // Returns null when the action and arguments are accepted.
    public static string? RefuseHelperCall(string action, IReadOnlyDictionary<string, string?> args)
    {
        if (!HelperActions.Contains(action)) return "action_unknown";
        foreach (var (key, value) in args)
        {
            var v = value ?? "";
            var ok = key switch
            {
                "domain" => v == "" || DomainPattern.IsMatch(v),
                "drive" => v == "" || DrivePattern.IsMatch(v),
                "label" => v == "" || (LabelPattern.IsMatch(v) && v.Length <= 63),
                "stage" => Stages.Contains(v),
                "runId" => RunIdPattern.IsMatch(v),
                "requestId" => Guid.TryParseExact(v, "D", out _),
                "job" => AllowLists.IsJob(v),
                "setupPath" => IsSafePath(v),
                "path" => IsSafePath(v),
                "dataRoot" => IsSafePath(v),
                _ => false,
            };
            if (!ok) return "argument_invalid";
        }
        return null;
    }

    public static string? RefuseExecStart(string job)
    {
        if (!IsJob(job)) return "job_unknown";
        return null;
    }

    private static bool IsSafePath(string v)
    {
        if (v == "") return true;
        if (v.IndexOfAny(['<', '>', '"', '|', '?', '*']) >= 0) return false;
        if (v.Contains("..", StringComparison.Ordinal)) return false;
        // S5: a trailing backslash would escape the closing quote, turning the
        // rest of the command line into switches the allow-list never saw.
        if (v.EndsWith("\\", StringComparison.Ordinal)) return false;
        return true;
    }
}
