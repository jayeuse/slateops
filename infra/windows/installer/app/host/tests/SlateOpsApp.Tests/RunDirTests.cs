// F1: host-built helper paths must pass the real HelperRunner validation
// with the same root rule as setup-helper.ps1 ($helperRoot = parent of scripts\).
public sealed class RunDirTests
{
    [Fact]
    public void HostBuiltHelperPathsStayInsideTheHelperRoot()
    {
        // Arrange like production: <appDir>\scripts\setup-helper.ps1, where the
        // PowerShell root is the parent of scripts\ (setup-helper.ps1:57).
        var appDir = Path.Combine(Path.GetTempPath(), $"slateops-app-{Guid.NewGuid():N}");
        var scriptsDir = Path.Combine(appDir, "scripts");
        Directory.CreateDirectory(scriptsDir);
        try
        {
            var services = new SlateOpsApp.HostServices();
            services.Log = new SlateOpsApp.HostLog(null);
            services.Secrets = new SlateOpsApp.SecretStore();
            services.ScriptsDir = scriptsDir;
            services.AppDir = appDir;
            services.HelperRoot = appDir;
            services.RunDir = Path.Combine(appDir, "run", "install-20261117T032000Z-abc123");
            Directory.CreateDirectory(services.RunDir);
            services.RunId = "install-20261117T032000Z-abc123";
            services.Helper = new SlateOpsApp.HelperRunner(
                "powershell.exe",
                Path.Combine(scriptsDir, "setup-helper.ps1"),
                services.Log);
            services.Jobs = new SlateOpsApp.ExecJobManager(new NullTransport())
            {
                RunId = services.RunId,
            };
            var dispatcher = new SlateOpsApp.Dispatcher();
            SlateOpsApp.IpcMethods.RegisterAll(dispatcher, services);
            var reply = dispatcher.Dispatch(
                """{"v":1,"id":"1","type":"call","method":"helper.run","params":{"action":"check","args":{}}}""");
            // The temp-folder bug: outFile in the OS temp dir is outside the
            // helper root, so validation answers path_outside_root and Program
            // exits 4 at every launch. The host must build the file inside the
            // helper root instead.
            Assert.DoesNotContain("path_outside_root", reply, StringComparison.Ordinal);
        }
        finally
        {
            try { Directory.Delete(appDir, recursive: true); } catch { }
        }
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
