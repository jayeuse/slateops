// HelperRunner: runs setup-helper.ps1 exactly as Wizard.iss:566-612.
// Transport: powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass
//   -File <scripts>\setup-helper.ps1 -Action <name> -RunId <runId> -OutFile <file> [extra]
// Result code: the first "code" in the file (P2-2). Action and arguments are
// validated against the allow-list before spawning.
namespace SlateOpsApp;

using System.Diagnostics;

internal sealed record HelperResult(string Code, string Raw, int ExitCode, bool TimedOut);

internal sealed class HelperRunner
{
    private readonly string _powerShell;
    private readonly string _helperScript;
    private readonly HostLog _log;

    public HelperRunner(string powerShell, string helperScript, HostLog log)
    {
        _powerShell = powerShell;
        _helperScript = helperScript;
        _log = log;
        HelperRoot = HostPaths.HelperRootFor(Path.GetDirectoryName(helperScript) ?? "");
    }

    public string HelperRoot { get; }

    // S5: one argv entry per token. ProcessStartInfo.ArgumentList quotes each
    // entry correctly (including trailing backslashes), so no value can break
    // out and become a switch the allow-list never saw.
    public static List<string> BuildArgumentList(string helperScript, string action, string runId, string outFile, IReadOnlyList<string> extraArgs)
    {
        var list = new List<string>
        {
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", helperScript, "-Action", action, "-RunId", runId, "-OutFile", outFile,
        };
        list.AddRange(extraArgs);
        return list;
    }

    // The exact refusal for the call, or null when it may run.
    public static string? Validate(string action, string runId, string outFile, IReadOnlyDictionary<string, string?> args, string helperRoot)
    {
        if (action == "job-result" && !args.ContainsKey("requestId")) return "argument_invalid";
        var refusal = AllowLists.RefuseHelperCall(action, args);
        if (refusal is not null) return refusal;
        if (!AllowLists.RunIdPattern.IsMatch(runId)) return "run_id_invalid";
        if (!IsInsideRoot(outFile, helperRoot)) return "path_outside_root";
        return null;
    }

    public static bool IsInsideRoot(string path, string root)
    {
        string full;
        try { full = Path.GetFullPath(path); }
        catch { return false; }
        var prefix = root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
            + Path.DirectorySeparatorChar;
        return full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
    }

    // Reads the first "code" in the file (Wizard.iss:595-612 ReadResultCode).
    public static string ReadResultCode(string text)
    {
        const string marker = "\"code\":\"";
        var start = text.IndexOf(marker, StringComparison.Ordinal);
        if (start < 0) return "";
        start += marker.Length;
        var stop = start;
        while (stop < text.Length && text[stop] != '"') stop++;
        return text.Substring(start, stop - start);
    }

    public async Task<HelperResult> RunAsync(
        string action, string runId, string outFile, IReadOnlyList<string> extraArgs,
        IReadOnlyDictionary<string, string?> args, int limitMs, CancellationToken ct)
    {
        var result = await RunAsyncCore(action, runId, outFile, extraArgs, args, limitMs, ct).ConfigureAwait(false);
        _log.NoteHelperResult(action, result.Code, result.TimedOut);
        return result;
    }

    private async Task<HelperResult> RunAsyncCore(
        string action, string runId, string outFile, IReadOnlyList<string> extraArgs,
        IReadOnlyDictionary<string, string?> args, int limitMs, CancellationToken ct)
    {
        var refusal = Validate(action, runId, outFile, args, HelperRoot);
        if (refusal is not null)
            return new HelperResult(refusal, "", -1, false);
        try { if (File.Exists(outFile)) File.Delete(outFile); } catch { }
        var progressFile = outFile + ".progress";
        try { if (File.Exists(progressFile)) File.Delete(progressFile); } catch { }

        var psi = new ProcessStartInfo
        {
            FileName = _powerShell,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
        };
        foreach (var token in BuildArgumentList(_helperScript, action, runId, outFile, extraArgs))
            psi.ArgumentList.Add(token);
        // Secrets never travel in the environment. The child inherits nothing secret:
        // this process never stores secrets in environment variables either.
        using var process = Process.Start(psi);
        if (process is null)
            return new HelperResult("helper_failed", "", -1, false);
        var done = await WaitForExitAsync(process, limitMs, ct).ConfigureAwait(false);
        if (!done)
        {
            _log.Append("WARN", $"helper.{action}: no answer in its time.");
            return new HelperResult("", "", -1, true);
        }
        string raw;
        try { raw = await File.ReadAllTextAsync(outFile, ct).ConfigureAwait(false); }
        catch { return new HelperResult("", "", process.ExitCode, false); }
        return new HelperResult(ReadResultCode(raw), raw, process.ExitCode, false);
    }

    private static async Task<bool> WaitForExitAsync(Process process, int limitMs, CancellationToken ct)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(limitMs);
        try
        {
            await process.WaitForExitAsync(cts.Token).ConfigureAwait(false);
            return true;
        }
        catch (OperationCanceledException)
        {
            return false;
        }
    }
}
