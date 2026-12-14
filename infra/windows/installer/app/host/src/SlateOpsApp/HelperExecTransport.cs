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
    private readonly string _serviceSid;
    private readonly Dictionary<string, SecretPipe.Session> _pipes = new(StringComparer.Ordinal);

    public HelperExecTransport(HelperRunner helper, string svcOutDir, string serviceSid)
    {
        _helper = helper;
        _svcOutDir = svcOutDir;
        _serviceSid = serviceSid;
    }

    public async Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct)
    {
        var pipeIn = AllowLists.PipeInputJobs.Contains(job);
        var pipeOut = AllowLists.PipeOutputJobs.Contains(job);
        string extra = $"-Job {job} -RequestId {requestId}";
        string outFile = Path.Combine(Path.GetTempPath(), $"job-{requestId}.json");
        if (pipeIn || pipeOut)
        {
            var handle = SecretPipe.Open(requestId, _serviceSid);
            if (handle.IsInvalid) return "pipe_unavailable";
            var frame = inputText is not null ? SecretPipe.Frame(Encoding.UTF8.GetBytes(inputText)) : [];
            _pipes[requestId] = new SecretPipe.Session(handle, frame, pipeOut);
        }
        else if (inputText is not null)
        {
            var inputFile = Path.Combine(Path.GetTempPath(), requestId + ".input.json");
            await File.WriteAllTextAsync(inputFile, inputText, ct).ConfigureAwait(false);
            extra += $" -InputFile \"{inputFile}\"";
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
        if (_pipes.TryGetValue(requestId, out var session)) session.Poll();
        string outFile = Path.Combine(Path.GetTempPath(), $"job-result-{requestId}.json");
        var args = new Dictionary<string, string?> { ["requestId"] = requestId };
        // The job-result helper answers in its own time; JOB_ANSWER_MS guards it.
        var result = await _helper.RunAsync("job-result", runId, outFile, $"-RequestId {requestId}", args, Limits.JobAnswerMs, ct).ConfigureAwait(false);
        if (result.TimedOut) return new PollAnswer("helper_timeout", "", "");
        if (result.Code == "") return new PollAnswer("", "", "");
        if (result.Code != "done") return new PollAnswer(result.Code, "", "");
        var pipeOut = "";
        if (_pipes.TryGetValue(requestId, out var done))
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

    private void DropPipe(string requestId)
    {
        if (_pipes.TryGetValue(requestId, out var session))
        {
            _pipes.Remove(requestId);
            session.Dispose();
        }
    }
}
