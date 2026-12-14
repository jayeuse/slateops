// Logging tests: redaction and the 4 KiB cap.
using SlateOpsApp;

public sealed class LoggingTests : IDisposable
{
    private readonly string _path = Path.Combine(Path.GetTempPath(), $"slateops-log-{Guid.NewGuid():N}.log");
    private readonly HostLog _log = new(null);

    public void Dispose()
    {
        _log.Dispose();
        try { File.Delete(_path); } catch { }
    }

    [Fact]
    public void RedactsSecretFieldsAndRegisteredSecrets()
    {
        var log = new HostLog(_path);
        log.Release();
        try
        {
            log.RegisterSecret("super-secret-value");
            var stored = log.Append("INFO", """{"adminPassword":"hunter2"} and super-secret-value stays""");
            Assert.DoesNotContain("hunter2", stored, StringComparison.Ordinal);
            Assert.DoesNotContain("super-secret-value", stored, StringComparison.Ordinal);
            Assert.Contains("[redacted]", stored, StringComparison.Ordinal);
            var file = File.ReadAllText(_path);
            Assert.DoesNotContain("hunter2", file, StringComparison.Ordinal);
            Assert.DoesNotContain("super-secret-value", file, StringComparison.Ordinal);
        }
        finally { log.Dispose(); }
    }

    [Fact]
    public void CapsAt4KiB()
    {
        var stored = _log.Append("INFO", new string('x', 9000));
        Assert.True(System.Text.Encoding.UTF8.GetByteCount(stored) <= 4096);
    }

    [Fact]
    public void LogPathHasDateName()
    {
        var path = HostLog.LogPath(@"C:\ProgramData");
        Assert.StartsWith(@"C:\ProgramData\SlateOps\logs\app-", path, StringComparison.Ordinal);
        Assert.EndsWith(".log", path, StringComparison.Ordinal);
    }
}
