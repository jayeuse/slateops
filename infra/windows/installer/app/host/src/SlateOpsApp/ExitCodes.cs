// ExitCodes: PROTOCOL.md section 1.
namespace SlateOpsApp;

internal static class ExitCodes
{
    public const int Done = 0;        // done or user closed after success
    public const int Cancelled = 1;   // cancelled
    public const int Failed = 2;      // failed
    public const int RuntimeMissing = 3; // WebView2 Runtime missing
    public const int StateUnsafe = 4; // state folder unsafe
}
