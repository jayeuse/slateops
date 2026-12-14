// Logging: PROTOCOL.md section 5 log.append. Redacts secrets, caps at 4 KiB
// per call, writes %ProgramData%\SlateOps\logs\app-<date>.log.
//
// S1: nothing is written under C:\ProgramData\SlateOps until the helper has
// created the protected tree. A new log holds every line in memory; Release
// flushes the buffer to the file and switches to direct writes. The holder is
// released when Test-StateFolder returns safe (the state-check helper), or
// after a helper call that creates the tree (save-progress, prepare-pc,
// prepare-data). Redaction entries are dropped with the secrets (S6).
namespace SlateOpsApp;

using System.Text;
using System.Text.RegularExpressions;

internal sealed class HostLog : IDisposable
{
    public const int MaxCallBytes = 4 * 1024;

    private static readonly Regex SecretJsonField = new(
        "\"(adminPassword|smtpPassword|password|recovery_key|recoveryKey|admin_password)\"\\s*:\\s*\"[^\"]*\"",
        RegexOptions.Compiled);

    private readonly object _gate = new();
    private readonly List<string> _registered = new();
    private readonly List<string> _held = new();
    private readonly string? _path;
    private bool _holding = true;
    private bool _disposed;

    public HostLog(string? path) => _path = path;

    public static string LogPath(string programData) =>
        Path.Combine(programData, "SlateOps", "logs", $"app-{DateTime.UtcNow:yyyy-MM-dd}.log");

    public void RegisterSecret(string value)
    {
        if (value.Length < 4) return;
        lock (_gate)
        {
            if (_registered.Contains(value)) return;
            _registered.Add(value);
        }
    }

    // S6: the redaction list must not keep a secret for the whole process life.
    public void UnregisterSecret(string value)
    {
        lock (_gate) _registered.Remove(value);
    }

    public string Redact(string message)
    {
        var text = SecretJsonField.Replace(message, "\"$1\":\"[redacted]\"");
        List<string> registered;
        lock (_gate) registered = _registered.ToList();
        foreach (var secret in registered)
            text = text.Replace(secret, "[redacted]", StringComparison.Ordinal);
        return text;
    }

    // Lines held in memory (before Release flushes, or all of them when the
    // log has no file). Report.save copies them to <runDir>\host-log.txt.
    public IReadOnlyList<string> Snapshot()
    {
        lock (_gate) return _held.ToList();
    }

    public string DumpHeld() => string.Concat(Snapshot());

    // Flushes held lines to the file and switches to direct writes.
    public void Release()
    {
        List<string> held;
        lock (_gate)
        {
            _holding = false;
            held = _held.ToList();
            _held.Clear();
        }
        foreach (var line in held)
            WriteLine(line);
    }

    // Called with every helper result; releases the hold once the protected
    // tree is known to exist.
    public void NoteHelperResult(string action, string code, bool timedOut)
    {
        if (timedOut || code == "") return;
        if (action == "state-check")
        {
            if (code == "safe") Release();
            return;
        }
        if ((action == "save-progress" || action == "prepare-pc" || action == "prepare-data")
            && code != "unsafe")
            Release();
    }

    // Caps the call at 4 KiB (UTF-8), appends one line, returns the stored text.
    public string Append(string level, string message)
    {
        var clean = Redact(message);
        var bytes = Encoding.UTF8.GetBytes(clean);
        if (bytes.Length > MaxCallBytes)
        {
            clean = Encoding.UTF8.GetString(bytes, 0, MaxCallBytes);
            // Never split a UTF-8 sequence at the cut.
            while (clean.EndsWith("�", StringComparison.Ordinal) || HasCutSequence(bytes, clean))
                clean = clean.Substring(0, clean.Length - 1);
        }
        var line = $"{DateTime.UtcNow:O} {level} {clean}{Environment.NewLine}";
        lock (_gate)
        {
            if (_holding)
            {
                _held.Add(line);
                return clean;
            }
        }
        WriteLine(line);
        return clean;
    }

    private void WriteLine(string line)
    {
        if (_path is null) return;
        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        File.AppendAllText(_path, line, Encoding.UTF8);
    }

    private static bool HasCutSequence(byte[] bytes, string cut)
    {
        // The cut is clean when re-encoding it round-trips the prefix bytes.
        var prefix = Encoding.UTF8.GetBytes(cut);
        if (prefix.Length > MaxCallBytes) return true;
        for (var i = 0; i < prefix.Length; i++)
            if (prefix[i] != bytes[i]) return true;
        return false;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        lock (_gate)
        {
            _registered.Clear();
            _held.Clear();
        }
        GC.SuppressFinalize(this);
    }
}
