// RecoveryKey: the recovery key lives in memory only (PROTOCOL.md section 4).
// The host emits it once as recovery.key and keeps it for recovery.save and
// recovery.print; the UI drops it with recovery.discard.
namespace SlateOpsApp;

internal sealed class RecoveryKeyStore : IDisposable
{
    private PinnedSecret? _key;
    private bool _disposed;

    // The key in groups of four characters, as the IPC contract sends them
    // (recovery.get and recovery.key: groups is an array of strings).
    public static System.Text.Json.Nodes.JsonArray Group(string key)
    {
        var clean = key.Replace("-", "", StringComparison.Ordinal).Replace(" ", "", StringComparison.Ordinal);
        var parts = new System.Text.Json.Nodes.JsonArray();
        for (var i = 0; i < clean.Length; i += 4)
            parts.Add(clean.Substring(i, Math.Min(4, clean.Length - i)));
        return parts;
    }

    public void Set(string key)
    {
        _key?.Dispose();
        _key = new PinnedSecret(System.Text.Encoding.UTF8.GetBytes(key));
    }

    public string? Peek()
    {
        if (_key is null) return null;
        var copy = _key.CopyBytes();
        try { return System.Text.Encoding.UTF8.GetString(copy); }
        finally { Array.Clear(copy, 0, copy.Length); }
    }

    public bool Has => _key is not null;

    public void Discard()
    {
        _key?.Dispose();
        _key = null;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        Discard();
        GC.SuppressFinalize(this);
    }
}
