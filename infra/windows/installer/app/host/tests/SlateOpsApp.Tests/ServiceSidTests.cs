// F5: the slateops-svc SID resolves lazily when a pipe job is submitted,
// after the service account exists - never once at startup.
public sealed class ServiceSidTests
{
    [Fact]
    public async Task PipeSubmitResolvesTheSidAtSubmitTime()
    {
        var runDir = Path.Combine(Path.GetTempPath(), $"slateops-run-{Guid.NewGuid():N}");
        Directory.CreateDirectory(runDir);
        try
        {
            var log = new SlateOpsApp.HostLog(null);
            var helper = new SlateOpsApp.HelperRunner(
                "powershell.exe",
                Path.Combine(runDir, "setup-helper.ps1"),
                log);
            var calls = 0;
            var transport = new SlateOpsApp.HelperExecTransport(
                helper, runDir, () => { calls++; return ""; }, runDir);
            // Constructing the transport must not touch the account.
            Assert.Equal(0, calls);
            // install is a pipe job: without the account the pipe is unavailable.
            var code = await transport.SubmitAsync("install", Guid.NewGuid().ToString("D"),
                "install-20261117T032000Z-abc123", "{}", CancellationToken.None);
            Assert.Equal("pipe_unavailable", code);
            Assert.Equal(1, calls);
        }
        finally
        {
            try { Directory.Delete(runDir, recursive: true); } catch { }
        }
    }
}
