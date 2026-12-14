// Secrets: PROTOCOL.md section 4. Secret names: adminPassword, smtpPassword.
// Secrets travel only UI->host in secret.set, are pinned in memory, and are
// never returned, logged, put in events, URLs, command lines, environment
// variables, or files. Zeroed when used or on secret.clear.
namespace SlateOpsApp;

using System.Runtime.InteropServices;

internal static class SecretNames
{
    public const string AdminPassword = "adminPassword";
    public const string SmtpPassword = "smtpPassword";

    public static bool IsKnown(string name) => name == AdminPassword || name == SmtpPassword;
}

// A pinned, zeroable secret value. Never exposes a managed string copy.
internal sealed class PinnedSecret : IDisposable
{
    private byte[] _bytes;
    private GCHandle _pin;
    private bool _disposed;

    public PinnedSecret(byte[] bytes)
    {
        _bytes = bytes;
        _pin = GCHandle.Alloc(_bytes, GCHandleType.Pinned);
    }

    public int Length => _bytes.Length;

    public byte[] CopyBytes()
    {
        var copy = new byte[_bytes.Length];
        Buffer.BlockCopy(_bytes, 0, copy, 0, _bytes.Length);
        return copy;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (_bytes.Length > 0) Array.Clear(_bytes, 0, _bytes.Length);
        _bytes = [];
        if (_pin.IsAllocated) _pin.Free();
        GC.SuppressFinalize(this);
    }

    ~PinnedSecret() => Dispose();
}

internal sealed class SecretStore : IDisposable
{
    private readonly Dictionary<string, PinnedSecret> _secrets = new(StringComparer.Ordinal);
    private bool _disposed;

    public void Set(string name, string value)
    {
        if (!SecretNames.IsKnown(name)) throw new ArgumentException("unknown secret", nameof(name));
        Clear(name);
        _secrets[name] = new PinnedSecret(System.Text.Encoding.UTF8.GetBytes(value));
    }

    public bool Has(string name) => _secrets.ContainsKey(name);

    // Takes the secret out: the caller owns the copy and must zero it after use.
    public byte[]? Take(string name)
    {
        if (!_secrets.TryGetValue(name, out var secret)) return null;
        _secrets.Remove(name);
        try { return secret.CopyBytes(); }
        finally { secret.Dispose(); }
    }

    public byte[]? PeekCopy(string name)
    {
        if (!_secrets.TryGetValue(name, out var secret)) return null;
        return secret.CopyBytes();
    }

    public void Clear(string? name)
    {
        if (name is null)
        {
            foreach (var held in _secrets.Values) held.Dispose();
            _secrets.Clear();
            return;
        }
        if (_secrets.TryGetValue(name, out var secret))
        {
            _secrets.Remove(name);
            secret.Dispose();
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        Clear(null);
        GC.SuppressFinalize(this);
    }
}
