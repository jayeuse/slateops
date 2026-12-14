// HelperRunner: runs setup-helper.ps1 exactly as Wizard.iss:566-612.
// Transport: powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass
//   -File <scripts>\setup-helper.ps1 -Action <name> -RunId <runId> -OutFile <file> [extra]
// Result code: the first "code" in the file (P2-2). Action and arguments are
// validated against the allow-list before spawning.
namespace SlateOpsApp;

using System.Diagnostics;
using System.Text.Json.Nodes;

// HelperSwitch: the typed setup-helper.ps1 switches a flow may pass
// (setup-helper.ps1:29-49). The UI can never supply switches or paths:
// IpcMethods maps UI string args only, and file args are host-built below.
internal enum HelperSwitch
{
    Keep,
    DeleteBackups,
    UseKept,
    KeptMark,
    Prepared,
    Firmware,
    Lid,
    Cancel,
    DataLeft,
    Restored,
}

// A host-built file argument: the host creates the file inside RunDir and
// passes its path. Never from UI params.
internal sealed record HelperFileArg(string Name, string Path);

internal interface IHelperInvoker
{
    Task<HelperResult> RunAsync(
        string action, string runId, string outFile, IReadOnlyList<string> extraArgs,
        IReadOnlyDictionary<string, string?> args, int limitMs,
        IProgress<ProgressLine>? progress, CancellationToken ct);
}

internal sealed record HelperResult(string Code, string Raw, int ExitCode, bool TimedOut);

// Spawns the helper process. Fakes implement this to serve fixture replies
// without Windows PowerShell.
internal interface IHelperProcess
{
    Task<(int ExitCode, bool TimedOut)> RunAsync(
        string powerShell, string helperScript, IReadOnlyList<string> argv,
        string outFile, int limitMs, CancellationToken ct);
}

internal sealed class ProcessHelperProcess : IHelperProcess
{
    public async Task<(int ExitCode, bool TimedOut)> RunAsync(
        string powerShell, string helperScript, IReadOnlyList<string> argv,
        string outFile, int limitMs, CancellationToken ct)
    {
        var psi = new ProcessStartInfo
        {
            FileName = powerShell,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
        };
        foreach (var token in argv)
            psi.ArgumentList.Add(token);
        // Secrets never travel in the environment. The child inherits nothing secret:
        // this process never stores secrets in environment variables either.
        using var process = Process.Start(psi);
        if (process is null)
            return (-1, false);
        var done = await WaitForExitAsync(process, limitMs, ct).ConfigureAwait(false);
        if (!done)
            return (-1, true);
        return (process.ExitCode, false);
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

internal sealed class HelperRunner : IHelperInvoker
{
    private readonly string _powerShell;
    private readonly string _helperScript;
    private readonly HostLog _log;
    private readonly IHelperProcess _process;

    public HelperRunner(string powerShell, string helperScript, HostLog log, IHelperProcess? process = null)
    {
        _powerShell = powerShell;
        _helperScript = helperScript;
        _log = log;
        _process = process ?? new ProcessHelperProcess();
        HelperRoot = HostPaths.HelperRootFor(Path.GetDirectoryName(helperScript) ?? "");
    }

    public string HelperRoot { get; }

    // Maps one action to its setup-helper.ps1 extra arguments (same names),
    // one argv entry per token: string args, then typed switches, then
    // host-built file args. Unknown string keys refuse the call (null).
    public static List<string>? BuildExtra(
        IReadOnlyDictionary<string, string?> args,
        IEnumerable<HelperSwitch>? switches = null,
        IEnumerable<HelperFileArg>? files = null)
    {
        var known = new HashSet<string>(StringComparer.Ordinal)
            { "domain", "drive", "label", "stage", "job", "requestId", "setupPath", "path", "dataRoot" };
        foreach (var key in args.Keys)
            if (!known.Contains(key)) return null;
        var extra = new List<string>();
        foreach (var key in new[] { "domain", "drive", "label", "stage", "job", "requestId", "setupPath", "path", "dataRoot" })
        {
            if (!args.TryGetValue(key, out var value) || value is null) continue;
            var flag = key switch
            {
                "domain" => "-Domain", "drive" => "-Drive", "label" => "-Label",
                "stage" => "-Stage", "job" => "-Job", "requestId" => "-RequestId",
                "setupPath" => "-SetupPath", _ => "-DataRoot",
            };
            extra.Add(flag);
            extra.Add(value);
        }
        if (switches is not null)
            foreach (var sw in switches.Distinct().OrderBy(s => s))
            {
                extra.Add("-" + sw.ToString());
            }
        if (files is not null)
            foreach (var file in files.OrderBy(f => f.Name, StringComparer.Ordinal))
            {
                if (file.Name is not ("PemFile" or "InputFile")) return null;
                extra.Add("-" + file.Name);
                extra.Add(file.Path);
            }
        return extra;
    }

    // File args must live inside the run dir (the UI never supplies them).
    public static string? RefuseFileArgs(IEnumerable<HelperFileArg> files, string runDir)
    {
        foreach (var file in files)
        {
            if (file.Name is not ("PemFile" or "InputFile")) return "argument_invalid";
            if (!IsInsideRoot(file.Path, runDir)) return "path_outside_root";
        }
        return null;
    }

    // Writes bytes to a host-built file inside the run dir (PEM, report input).
    public static string WriteRunFile(string runDir, string name, byte[] bytes)
    {
        Directory.CreateDirectory(runDir);
        var path = Path.Combine(runDir, name);
        File.WriteAllBytes(path, bytes);
        return path;
    }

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
    // Real helper files are compact JSON with "code" first (P2-2); contract
    // fixtures may pretty-print, so parse as JSON first and fall back to the
    // substring scan for partial or corrupt files.
    public static string ReadResultCode(string text)
    {
        try
        {
            if (JsonNode.Parse(text) is JsonObject root &&
                root["code"]?.GetValue<string>() is string code)
                return code;
        }
        catch { }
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
        IReadOnlyDictionary<string, string?> args, int limitMs,
        IProgress<ProgressLine>? progress, CancellationToken ct)
    {
        var result = await RunAsyncCore(action, runId, outFile, extraArgs, args, limitMs, progress, ct).ConfigureAwait(false);
        _log.NoteHelperResult(action, result.Code, result.TimedOut);
        return result;
    }

    // Back-compatible entry for callers with no progress interest.
    public Task<HelperResult> RunAsync(
        string action, string runId, string outFile, IReadOnlyList<string> extraArgs,
        IReadOnlyDictionary<string, string?> args, int limitMs, CancellationToken ct) =>
        RunAsync(action, runId, outFile, extraArgs, args, limitMs, null, ct);

    private async Task<HelperResult> RunAsyncCore(
        string action, string runId, string outFile, IReadOnlyList<string> extraArgs,
        IReadOnlyDictionary<string, string?> args, int limitMs,
        IProgress<ProgressLine>? progress, CancellationToken ct)
    {
        var refusal = Validate(action, runId, outFile, args, HelperRoot);
        if (refusal is not null)
            return new HelperResult(refusal, "", -1, false);
        try { if (File.Exists(outFile)) File.Delete(outFile); } catch { }
        var progressFile = outFile + ".progress";
        try { if (File.Exists(progressFile)) File.Delete(progressFile); } catch { }

        var argv = BuildArgumentList(_helperScript, action, runId, outFile, extraArgs);
        Task<(int ExitCode, bool TimedOut)> running =
            _process.RunAsync(_powerShell, _helperScript, argv, outFile, limitMs, ct);
        if (progress is not null)
            running = TailWhileRunning(progressFile, running, progress, ct);
        var (exitCode, timedOut) = await running.ConfigureAwait(false);
        if (timedOut)
        {
            _log.Append("WARN", $"helper.{action}: no answer in its time.");
            return new HelperResult("", "", -1, true);
        }
        if (exitCode == -1 && !File.Exists(outFile))
            return new HelperResult("helper_failed", "", -1, false);
        // The final tail: lines written just before the helper exited.
        if (progress is not null)
            ReportNewLines(progressFile, null, progress);
        string raw;
        try { raw = await File.ReadAllTextAsync(outFile, ct).ConfigureAwait(false); }
        catch { return new HelperResult("", "", exitCode, false); }
        return new HelperResult(ReadResultCode(raw), raw, exitCode, false);
    }

    // While the helper runs, reports new <out>.progress lines (helper parser).
    private static async Task<(int ExitCode, bool TimedOut)> TailWhileRunning(
        string progressFile, Task<(int ExitCode, bool TimedOut)> running,
        IProgress<ProgressLine> progress, CancellationToken ct)
    {
        ProgressLine? last = null;
        while (!running.IsCompleted)
        {
            try { await Task.Delay(500, ct).ConfigureAwait(false); }
            catch (OperationCanceledException) { break; }
            last = ReportNewLines(progressFile, last, progress);
        }
        return await running.ConfigureAwait(false);
    }

    private static ProgressLine? ReportNewLines(
        string progressFile, ProgressLine? last, IProgress<ProgressLine> progress)
    {
        string text;
        try
        {
            if (!File.Exists(progressFile)) return last;
            text = File.ReadAllText(progressFile);
        }
        catch { return last; }
        var parsed = Progress.ReadLast(text, helper: true, last);
        if (parsed is not null && !parsed.Equals(last))
        {
            progress.Report(parsed);
            return parsed;
        }
        return last;
    }
}
