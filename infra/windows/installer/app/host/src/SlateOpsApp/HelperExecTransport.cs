// HelperExecTransport: the production IExecTransport over the real helpers.
// Submit runs helper action 'job -Job <name> -RequestId <id> [-InputFile ...]'
// and reads 'started'. Pipe jobs open the SecretPipe server (single instance,
// reject-remote, Administrators + slateops-svc) and carry the input with
// secrets in memory only, never on disk (PROTOCOL.md section 4).
namespace SlateOpsApp;

using System.Runtime.Versioning;
using System.Text;

[SupportedOSPlatform("windows")]
internal sealed class HelperExecTransport : IExecTransport
{
    private readonly HelperRunner _helper;
    private readonly string _svcOutDir;
    private readonly Func<string> _serviceSidProvider;
    private readonly string _runDir;
    private readonly object _gate = new();
    private readonly Dictionary<string, SecretPipe.Session> _pipes = new(StringComparer.Ordinal);

    public HelperExecTransport(HelperRunner helper, string svcOutDir, string serviceSid)
        : this(helper, svcOutDir, () => serviceSid, Path.GetTempPath())
    {
    }

    public HelperExecTransport(HelperRunner helper, string svcOutDir, Func<string> serviceSidProvider, string runDir)
    {
        _helper = helper;
        _svcOutDir = svcOutDir;
        _serviceSidProvider = serviceSidProvider;
        _runDir = runDir;
    }

    public async Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct)
    {
        var pipeIn = AllowLists.PipeInputJobs.Contains(job);
        var pipeOut = AllowLists.PipeOutputJobs.Contains(job);
        var extra = new List<string> { "-Job", job, "-RequestId", requestId };
        string outFile = HostPaths.OutFileFor(_runDir, "job", requestId);
        if (pipeIn || pipeOut)
        {
            // The account does not exist until the service helper runs: resolve
            // the SID here, at submit time, not once at startup.
            var handle = SecretPipe.Open(requestId, _serviceSidProvider());
            if (handle.IsInvalid) return "pipe_unavailable";
            var frame = inputText is not null ? SecretPipe.Frame(Encoding.UTF8.GetBytes(inputText)) : [];
            lock (_gate) _pipes[requestId] = new SecretPipe.Session(handle, frame, pipeOut);
        }
        else if (inputText is not null)
        {
            var inputFile = HostPaths.OutFileFor(_runDir, "input", requestId).Replace(".json", ".input.json");
            await File.WriteAllTextAsync(inputFile, inputText, ct).ConfigureAwait(false);
            extra.Add("-InputFile");
            extra.Add(inputFile);
        }
        var args = new Dictionary<string, string?>
        {
            ["job"] = job, ["requestId"] = requestId, ["runId"] = runId,
        };
        var result = await _helper.RunAsync("job", runId, outFile, extra, args, Limits.SubmitLimitMs, ct).ConfigureAwait(false);
        if (result.TimedOut) return "helper_timeout";
        if (result.Code == "") return "helper_failed";
        if (result.Code != "started") DropPipe(requestId);
        return result.Code;
    }

    public async Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct)
    {
        SecretPipe.Session? session;
        lock (_gate) _pipes.TryGetValue(requestId, out session);
        session?.Poll();
        string outFile = HostPaths.OutFileFor(_runDir, "job-result", requestId);
        var args = new Dictionary<string, string?> { ["requestId"] = requestId };
        // The job-result helper answers in its own time; JOB_ANSWER_MS guards it.
        var result = await _helper.RunAsync("job-result", runId, outFile, new List<string> { "-RequestId", requestId }, args, Limits.JobAnswerMs, ct).ConfigureAwait(false);
        if (result.TimedOut) return new PollAnswer("helper_timeout", "", "");
        if (result.Code == "") return new PollAnswer("", "", "");
        if (result.Code != "done") return new PollAnswer(result.Code, "", "");
        var pipeOut = "";
        SecretPipe.Session? done;
        lock (_gate) _pipes.TryGetValue(requestId, out done);
        if (done is not null)
        {
            done.Poll();
            pipeOut = done.OutputText();
            DropPipe(requestId);
        }
        return new PollAnswer("done", result.Raw, pipeOut);
    }

    public string? ReadStderr(string requestId)
    {
        var path = Path.Combine(_svcOutDir, requestId.ToLowerInvariant() + ".stderr.txt");
        try
        {
            if (!File.Exists(path)) return null;
            using var stream = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            using var reader = new StreamReader(stream, Encoding.ASCII);
            var text = reader.ReadToEnd();
            return text.Length > 8192 ? text.Substring(text.Length - 8192) : text;
        }
        catch { return null; }
    }

    // The engine's small stdout JSON (flows read result fields like backup_time).
    public string? ReadStdout(string requestId)
    {
        var path = Path.Combine(_svcOutDir, requestId.ToLowerInvariant() + ".stdout.json");
        try
        {
            if (!File.Exists(path)) return null;
            using var stream = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            if (stream.Length > 64 * 1024) return null;
            using var reader = new StreamReader(stream, Encoding.UTF8);
            return reader.ReadToEnd();
        }
        catch { return null; }
    }

    private void DropPipe(string requestId)
    {
        SecretPipe.Session? session;
        lock (_gate)
        {
            if (!_pipes.TryGetValue(requestId, out session)) return;
            _pipes.Remove(requestId);
        }
        session.Dispose();
    }

    // exec.cancel: run the job-stop helper and drop the pipe session, so the
    // scheduled task and the pipe end with the job.
    public async Task StopAsync(string requestId, string runId, CancellationToken ct)
    {
        DropPipe(requestId);
        var outFile = HostPaths.OutFileFor(_runDir, "job-stop", requestId);
        try
        {
            await _helper.RunAsync("job-stop", runId, outFile, new List<string>(),
                new Dictionary<string, string?>(), Limits.HelperLimitMs, ct).ConfigureAwait(false);
        }
        catch { }
    }
}
