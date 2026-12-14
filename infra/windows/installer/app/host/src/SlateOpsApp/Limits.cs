// Limits: every host constant in PROTOCOL.md section 7, with its Pascal source.
// Wizard.iss = infra/windows/installer/wizard/Wizard.iss,
// Maintenance.iss = infra/windows/installer/wizard/Maintenance.iss,
// Uninstall.iss = infra/windows/installer/wizard/Uninstall.iss,
// Exec.ps1 = infra/windows/installer/scripts/lib/Exec.ps1.
namespace SlateOpsApp;

internal static class Limits
{
    // Wizard.iss:55. Every helper wait limit.
    public const int HelperLimitMs = 600000;
    // Wizard.iss:81. The S02 PC check.
    public const int CheckLimitMs = 300000;
    // Wizard.iss:89. The S07 folder check (read-only).
    public const int DataCheckMs = 60000;
    // Wizard.iss:91. The S08 name check (one mDNS probe of 1.5 s plus the helper start).
    public const int NameCheckMs = 30000;
    // Wizard.iss:86. The S12 data-folder and feature-restart waits.
    public const int DataLimitMs = 1800000;
    // Wizard.iss:84. Each S12 helper step.
    public const int InstallStepMs = 600000;
    // Wizard.iss:85. The S12 install job.
    public const int InstallJobMinutes = 45;
    // Wizard.iss:116 (UPDATE_SLOW_MINUTES). The M05 update job.
    public const int UpdateJobMinutes = 60;
    // Maintenance.iss:323 (RESTORE_JOB_MINUTES). The M01 restore job.
    public const int RestoreMinutes = 300;
    // Wizard.iss:96. The job-result helper is asked every 15 s.
    public const int JobAskMs = 15000;
    // Wizard.iss:95. A job-result answer waits at most this long.
    public const int JobAnswerMs = 120000;
    // Wizard.iss:92. The submit answer waits at most this long.
    public const int SubmitLimitMs = 120000;
    // Wizard.iss:112. The M05 WSL step.
    public const int WslLimitMs = 1800000;
    // Windows.ps1:606-626. MSI 1618 busy retries: 3 waits of 60 s.
    public const int MsiBusyTries = 3;
    public const int MsiBusyWaitSec = 60;
    // Wizard.iss:115. The receive step waits for a busy engine at most this many times.
    public const int ReceiveBusyTries = 10;
    // Uninstall.iss:20-23 (U_SHORT_SEC, U_STOP_SEC, U_DATA_SEC, U_WINDOWS_SEC, U_REPORT_SEC).
    public const int UShortSec = 60;
    public const int UStopSec = 720;
    public const int UDataSec = 660;
    public const int UWindowsSec = 180;
    public const int UReportSec = 300;
    // Maintenance.iss:1356-1363. The setup-removal phases (AC-W8, spec 7.2 I-SET-7).
    public const int RemoveStepMs = 20000;
    public const int RemoveDataMs = 150000;
    public const int RemoveFeaturesMs = 200000;
    public const int RemoveWindowsMs = 90000;
    // Maintenance.iss: idle/status wait between polls.
    public const int UpdateWaitMs = 30000;

    // Exec.ps1 boundary caps ($SlateOpsExec).
    public const int PipeOutputCap = 1 * 1024 * 1024;
    public const int PipeTimeoutMs = 60000;
    public const int InputLimit = 64 * 1024;
    public const int ReceiveRequestLimit = 4 * 1024;
    public const long StdoutCap = 64L * 1024 * 1024;
    public const long StderrCap = 1L * 1024 * 1024;

    // Default per-action helper limits: the Pascal RunStep limit for each action.
    public static int HelperLimitFor(string action) => action switch
    {
        "data-check" => DataCheckMs,
        "name-check" => NameCheckMs,
        _ => HelperLimitMs,
    };

    // Default per-job limits in minutes (StartJob LimitMinutes / Maintenance).
    public static int JobMinutesFor(string job) => job switch
    {
        "install" => InstallJobMinutes,
        "update" => UpdateJobMinutes,
        "restore" => RestoreMinutes,
        _ => InstallJobMinutes,
    };
}
