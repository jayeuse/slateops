// E2eHelper: the Debug-only CI end-to-end replay (INTEGRATION-SPEC 7.3).
// The Debug host drives the REAL process with the REAL UI on the elevated
// windows-latest runner. This helper serves fixture replies from the
// contract tree ONLY for the WSL/engine/destructive calls and passes
// everything else to the real setup-helper.ps1. Selection is an explicit
// allow-list in code; the default is the real helper.
//
// Fail-closed: a fixture-listed action with no valid plan entry answers
// e2e_no_fixture instead of running the real destructive helper, so a
// wrong plan fails the E2E instead of changing the runner.
// Compiled out of Release entirely (risk R7; E2eHooksTests pins absence).
#if DEBUG
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal sealed class E2eHelper : IHelperInvoker
{
    // Fixture replies ONLY for these actions (spec 7.3 plus the
    // engine-touching helpers the install/update/uninstall flows need to
    // reach their real program-folder/registration steps on a runner with
    // no WSL, no engine and no slateops-svc account: account-sid,
    // prepare-backup, engine-status, update-prepare, update-wsl,
    // update-done). Every queryable PC fact stays real (see RealActions).
    public static readonly IReadOnlySet<string> FixtureActions = new HashSet<string>(StringComparer.Ordinal)
    {
        "prepare-pc", "prepare-data", "service", "account-sid", "start-boot",
        "prepare-backup", "windows-steps", "https-check", "repair", "restart",
        "uninstall-stop", "uninstall-data", "remove-windows",
        "setup-remove-data", "remove-features",
        "engine-status", "update-prepare", "update-wsl", "update-done",
    };

    // Runner fallback for the real PC check only (spec 7.3 script): the
    // plan key "fallback.<action>" replaces the real verdict when the
    // runner is genuinely not suitable, so the ready path is still
    // covered. Anything else keeps the real helper, even when planned.
    public static readonly IReadOnlySet<string> FallbackActions = new HashSet<string>(StringComparer.Ordinal)
    {
        "check", "recheck",
    };

    // Must ALWAYS run the real helper: the entry/state gate and every
    // PC fact the E2E asserts, plus the report/uninstall reads and the
    // progress/save plumbing. A plan key for one of these is ignored.
    // check/recheck are NOT here: they default to real through
    // FallbackActions (plan key "fallback.<action>").
    public static readonly IReadOnlySet<string> RealActions = new HashSet<string>(StringComparer.Ordinal)
    {
        "state-check", "drives", "data-check", "drive-check",
        "name-check", "time-zone", "r7", "printers", "kept-read",
        "report-collect", "report-zip",
    };

    private readonly IHelperInvoker _real;
    private readonly string _fixturesDir;

    public E2eHelper(IHelperInvoker real, string fixturesDir)
    {
        _real = real;
        _fixturesDir = fixturesDir;
    }

    public Task<HelperResult> RunAsync(
        string action, string runId, string outFile, IReadOnlyList<string> extraArgs,
        IReadOnlyDictionary<string, string?> args, int limitMs,
        IProgress<ProgressLine>? progress, CancellationToken ct)
    {
        if (RealActions.Contains(action)
            || (!FixtureActions.Contains(action) && !FallbackActions.Contains(action)))
            return _real.RunAsync(action, runId, outFile, extraArgs, args, limitMs, progress, ct);
        var key = FixtureActions.Contains(action) ? "helper." + action : "fallback." + action;
        if (!TryLoadFixture(key, out var raw))
        {
            // The runner fallback defaults to real; a fixture-listed
            // action with no fixture fails closed (never the real
            // destructive helper).
            if (FallbackActions.Contains(action))
                return _real.RunAsync(action, runId, outFile, extraArgs, args, limitMs, progress, ct);
            return Task.FromResult(new HelperResult("e2e_no_fixture", "", -1, false));
        }
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(outFile) ?? ".");
            File.WriteAllText(outFile, raw);
        }
        catch
        {
            return Task.FromResult(new HelperResult("e2e_no_fixture", "", -1, false));
        }
        return Task.FromResult(new HelperResult(HelperRunner.ReadResultCode(raw), raw, 0, false));
    }

    // One plan entry: {"helper.<action>":"contract/helper/<a>/<c>.json", ...}.
    // The path must stay inside the fixtures dir; anything else (missing
    // plan, bad JSON, escape, missing file) counts as no fixture.
    internal bool TryLoadFixture(string key, out string raw)
    {
        raw = "";
        try
        {
            var planPath = Path.Combine(_fixturesDir, DebugHooks.PlanFileName);
            if (!File.Exists(planPath)) return false;
            var plan = JsonNode.Parse(File.ReadAllText(planPath)) as JsonObject;
            var rel = plan?[key]?.GetValue<string?>();
            if (string.IsNullOrEmpty(rel)) return false;
            if (Path.IsPathRooted(rel)) return false;
            var full = Path.GetFullPath(Path.Combine(_fixturesDir, rel));
            var root = Path.GetFullPath(_fixturesDir).TrimEnd(
                Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                + Path.DirectorySeparatorChar;
            if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase)) return false;
            if (!File.Exists(full)) return false;
            raw = File.ReadAllText(full);
            return true;
        }
        catch { return false; }
    }
}

// E2eExecTransport: the Debug-only CI E2E job runner (spec 7.3). Every
// Exec job (WSL import, engine install/update, pipe jobs) answers from
// the plan's contract fixtures; nothing ever spawns on the runner.
// pipe-test hashes what it got, like the engine (FlowFixtureTests rule).
// A job with no plan entry answers e2e_no_fixture (fail closed).
internal sealed class E2eExecTransport : IExecTransport
{
    private readonly string _fixturesDir;
    private readonly object _gate = new();
    private readonly Dictionary<string, (string Job, string? Input)> _byRequest = new(StringComparer.Ordinal);

    public E2eExecTransport(string fixturesDir) => _fixturesDir = fixturesDir;

    public Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct)
    {
        lock (_gate) _byRequest[requestId] = (job, inputText);
        return Task.FromResult("started");
    }

    public Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct)
    {
        (string Job, string? Input) entry;
        lock (_gate)
        {
            if (!_byRequest.TryGetValue(requestId, out entry))
                return Task.FromResult(new PollAnswer("e2e_no_fixture", "", ""));
        }
        if (AllowLists.PipeOutputJobs.Contains(entry.Job))
        {
            string pipeOut;
            string pipeCode;
            if (entry.Job == "pipe-test")
            {
                // ExecJobs passes a string input through as raw 64-hex text; a
                // JSON-quoted string is accepted too.
                var input = (entry.Input ?? "").Trim();
                if (input.StartsWith('"'))
                {
                    try { input = JsonNode.Parse(input)?.GetValue<string>() ?? ""; }
                    catch { input = ""; }
                }
                pipeCode = "pipe_ok";
                pipeOut = new JsonObject
                {
                    ["code"] = pipeCode,
                    ["sha256"] = FlowShared.PipeChallengeSha(input),
                }.ToJsonString();
            }
            else if (TryLoad("pipe." + entry.Job, out pipeOut))
            {
                try { pipeCode = (JsonNode.Parse(pipeOut) as JsonObject)?["code"]?.GetValue<string>() ?? ""; }
                catch { pipeCode = ""; }
            }
            else if (TryLoad("job." + entry.Job, out var envelopeRaw))
            {
                // The negative path: a pipe job whose job-result envelope
                // already carries the failure (no pipe frame, no key).
                return Task.FromResult(new PollAnswer("done", envelopeRaw, ""));
            }
            else
            {
                return Task.FromResult(new PollAnswer("e2e_no_fixture", "", ""));
            }
            return Task.FromResult(new PollAnswer("done",
                PipeEnvelope(entry.Job, requestId, runId, pipeCode), pipeOut));
        }
        if (!TryLoad("job." + entry.Job, out var raw))
            return Task.FromResult(new PollAnswer("e2e_no_fixture", "", ""));
        return Task.FromResult(new PollAnswer("done", raw, ""));
    }

    public string? ReadStderr(string requestId) => null;

    public string? ReadStdout(string requestId) => null;

    public Task StopAsync(string requestId, string runId, CancellationToken ct) =>
        Task.CompletedTask;

    // A job-result done envelope for a pipe reply (the envelope carries
    // the engine exit; the verdict comes from the pipe frame). Same shape
    // as the FlowFixtureTests fake.
    internal static string PipeEnvelope(string job, string requestId, string runId, string pipeCode) =>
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

    private bool TryLoad(string key, out string raw)
    {
        raw = "";
        try
        {
            var planPath = Path.Combine(_fixturesDir, DebugHooks.PlanFileName);
            if (!File.Exists(planPath)) return false;
            var plan = JsonNode.Parse(File.ReadAllText(planPath)) as JsonObject;
            var rel = plan?[key]?.GetValue<string?>();
            if (string.IsNullOrEmpty(rel)) return false;
            if (Path.IsPathRooted(rel)) return false;
            var full = Path.GetFullPath(Path.Combine(_fixturesDir, rel));
            var root = Path.GetFullPath(_fixturesDir).TrimEnd(
                Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                + Path.DirectorySeparatorChar;
            if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase)) return false;
            if (!File.Exists(full)) return false;
            raw = File.ReadAllText(full);
            return true;
        }
        catch { return false; }
    }
}
#endif
