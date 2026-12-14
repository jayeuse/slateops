// SingleInstance: one global mutex for all modes (PROTOCOL.md 10.1).
// A setup M01 handoff running beside a separate --mode=maintenance would run
// two Exec clients against one request slot, so the second start in any mode
// focuses the first window instead.
namespace SlateOpsApp;

using System.Runtime.InteropServices;
using System.Runtime.Versioning;

internal sealed class SingleInstance : IDisposable
{
    public const string GlobalMutexName = @"Local\SlateOpsApp";

    private Mutex? _mutex;
    private bool _owned;

    // The mode parameter stays so existing call sites compile; every mode
    // shares the global mutex.
    public static string MutexName(AppMode mode) => GlobalMutexName;

    public bool TryOwn(AppMode mode)
    {
        _mutex = new Mutex(initiallyOwned: true, name: GlobalMutexName, createdNew: out _owned);
        return _owned;
    }

    [SupportedOSPlatform("windows")]
    public static void FocusFirst(AppMode mode)
    {
        var title = Program.WindowTitle;
        Native.EnumWindows((hwnd, _) =>
        {
            var sb = new System.Text.StringBuilder(256);
            Native.GetWindowText(hwnd, sb, sb.Capacity);
            if (sb.ToString() == title && Native.IsWindowVisible(hwnd))
            {
                Native.SetForegroundWindow(hwnd);
                if (Native.IsIconic(hwnd)) Native.ShowWindow(hwnd, 9); // SW_RESTORE
                return false;
            }
            return true;
        }, IntPtr.Zero);
    }

    public void Dispose()
    {
        if (_owned) _mutex?.ReleaseMutex();
        _mutex?.Dispose();
        GC.SuppressFinalize(this);
    }

    private static class Native
    {
        public delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, System.Text.StringBuilder text, int max);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
    }
}
