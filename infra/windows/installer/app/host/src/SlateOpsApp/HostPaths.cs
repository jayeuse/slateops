// HostPaths: one per-run folder under the app directory for every helper,
// job and resume file, so the PowerShell root rule always holds.
// setup-helper.ps1:57 sets $helperRoot to the parent of scripts\, and
// Assert-InsideRoot requires every -OutFile/-InputFile inside it.
namespace SlateOpsApp;

internal static class HostPaths
{
    // The PowerShell helper root: the parent of scripts\ (= the app directory).
    public static string HelperRootFor(string scriptsDir)
    {
        var trimmed = scriptsDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        return Path.GetDirectoryName(trimmed) ?? scriptsDir;
    }

    // One per-run folder: <appDir>\run\<runId>\. Created on first use.
    public static string RunDirFor(string appDir, string runId) =>
        Path.Combine(appDir, "run", runId);

    public static string OutFileFor(string runDir, string prefix, string id)
    {
        Directory.CreateDirectory(runDir);
        return Path.Combine(runDir, $"{prefix}-{id}.json");
    }

    // A helper result file outside any run folder: the state-check runs once
    // with the provisional runId before the routed runId, run folder and log
    // exist (spec 3.2). Still inside the helper root, deleted after reading.
    public static string ScratchFileFor(string helperRoot, string id) =>
        Path.Combine(helperRoot, $"state-check-{id}.json");
}
