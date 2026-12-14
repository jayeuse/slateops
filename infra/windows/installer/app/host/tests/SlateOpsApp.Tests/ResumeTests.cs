// F7: resume.register carries the stub's own path (--setup-path) to the
// helper as -SetupPath, and never writes a shortcut itself.
public sealed class ResumeTests
{
    [Fact]
    public void ResumeRegisterWithoutSetupPathIsRefused()
    {
        var services = new SlateOpsApp.HostServices();
        services.Log = new SlateOpsApp.HostLog(null);
        services.Secrets = new SlateOpsApp.SecretStore();
        services.Helper = new SlateOpsApp.HelperRunner(
            "powershell.exe", "C:\\s\\setup-helper.ps1", services.Log);
        services.Jobs = new SlateOpsApp.ExecJobManager(new NullTransport())
        {
            RunId = "install-20261117T032000Z-abc123",
        };
        services.RunId = "install-20261117T032000Z-abc123";
        services.ScriptsDir = "C:\\s";
        services.HelperRoot = "C:\\";
        services.AppDir = "C:\\";
        services.RunDir = Path.Combine(Path.GetTempPath(), $"slateops-run-{Guid.NewGuid():N}");
        Directory.CreateDirectory(services.RunDir);
        var dispatcher = new SlateOpsApp.Dispatcher();
        SlateOpsApp.IpcMethods.RegisterAll(dispatcher, services);
        // No --setup-path flag reached the host (fresh HostServices): the host
        // must refuse instead of forwarding its own app folder, which the stub
        // deletes on exit, and writing a shortcut itself.
        var reply = dispatcher.Dispatch(
            """{"v":1,"id":"1","type":"call","method":"resume.register","params":{}}""");
        Assert.Contains("resume_path_unsafe", reply, StringComparison.Ordinal);
    }

    private sealed class NullTransport : SlateOpsApp.IExecTransport
    {
        public Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct) =>
            Task.FromResult("started");
        public Task<SlateOpsApp.PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct) =>
            Task.FromResult(new SlateOpsApp.PollAnswer("", "", ""));
        public string? ReadStderr(string requestId) => null;
    }
}
