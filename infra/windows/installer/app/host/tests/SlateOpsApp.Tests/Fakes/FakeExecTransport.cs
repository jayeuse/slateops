// FakeExecTransport: an IExecTransport that serves contract job/* and
// pipe/* fixtures. Submit records the job and its (secret-carrying) input;
// polls answer per the scripted reply. pipe-test answers carry a sha256
// computed over the received input (the engine hashes what it got); the
// fixture pins the shape, not the hash.
namespace SlateOpsApp.Tests;

using SlateOpsApp;
using System.Text.Json.Nodes;

internal sealed class FakeExecTransport : IExecTransport
{
    public sealed record SubmitRecord(string Job, string RequestId, string RunId, string? InputText);

    public List<SubmitRecord> Submitted { get; } = new();
    public List<string> Stopped { get; } = new();
    public Dictionary<string, int> Polls { get; } = new();

    // Set by the runner: submit answer, poll answer per requestId, stderr
    // and stdout content per requestId.
    public Func<SubmitRecord, string>? OnSubmit;
    public Func<string, string, CancellationToken, Task<PollAnswer>>? OnPoll;
    public Func<string, string?>? StderrFor;
    public Func<string, string?>? StdoutFor;

    // Primed per requestId by the runner (engine progress / stdout content).
    public Dictionary<string, string?> StderrByRequest { get; } = new();
    public Dictionary<string, string?> StdoutByRequest { get; } = new();

    public FakeExecTransport()
    {
        StderrFor = rid => StderrByRequest.TryGetValue(rid, out var text) ? text : null;
        StdoutFor = rid => StdoutByRequest.TryGetValue(rid, out var text) ? text : null;
    }

    public Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct)
    {
        Submitted.Add(new SubmitRecord(job, requestId, runId, inputText));
        return Task.FromResult(OnSubmit is null ? "started" : OnSubmit(Submitted[^1]));
    }

    public async Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct)
    {
        Polls[requestId] = Polls.TryGetValue(requestId, out var n) ? n + 1 : 1;
        if (OnPoll is null) return new PollAnswer("", "", "");
        return await OnPoll(requestId, runId, ct).ConfigureAwait(false);
    }

    public string? ReadStderr(string requestId) => StderrFor?.Invoke(requestId);

    public string? ReadStdout(string requestId) => StdoutFor?.Invoke(requestId);

    public Task StopAsync(string requestId, string runId, CancellationToken ct)
    {
        Stopped.Add(requestId);
        return OnStop is null ? Task.CompletedTask : OnStop(requestId, runId);
    }

    // Set by the runner: consumes the scripted job-stop step on cancel.
    public Func<string, string, Task>? OnStop;

    // A job-result done envelope for a pipe reply (the envelope carries the
    // engine exit; the verdict comes from the pipe frame).
    public static string PipeEnvelope(string job, string requestId, string runId, string pipeCode) =>
        new JsonObject
        {
            ["code"] = "done",
            ["message_key"] = "exec.done",
            ["values"] = new JsonObject
            {
                ["exec"] = new JsonObject
                {
                    ["request_id"] = requestId,
                    ["job"] = job,
                    ["exit_code"] = 0,
                    ["code"] = pipeCode,
                    ["stdout_file"] = requestId + ".stdout.json",
                },
            },
            ["action"] = "job-result",
            ["run_id"] = runId,
        }.ToJsonString();
}
