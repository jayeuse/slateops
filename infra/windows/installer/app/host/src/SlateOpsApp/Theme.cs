// Theme: Windows light/dark + high-contrast detection, DWM dark title bar and
// Mica (PROTOCOL.md section 2 window rules). Changes surface as theme.changed.
namespace SlateOpsApp;

using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using Microsoft.Win32;

internal enum AppTheme { Light, Dark }

internal static class Theme
{
    public static AppTheme Current()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            var value = key?.GetValue("AppsUseLightTheme");
            if (value is int i) return i == 0 ? AppTheme.Dark : AppTheme.Light;
        }
        catch { }
        return AppTheme.Light;
    }

    public static bool HighContrast() => System.Windows.Forms.SystemInformation.HighContrast;

    [SupportedOSPlatform("windows")]
    public static void ApplyToWindow(IntPtr hwnd, AppTheme theme)
    {
        var dark = theme == AppTheme.Dark ? 1 : 0;
        // DWMWA_USE_IMMERSIVE_DARK_MODE = 20.
        DwmSetWindowAttribute(hwnd, 20, ref dark, sizeof(int));
        // DWMWA_SYSTEMBACKDROP_TYPE = 38, DWMSBT_MAINWINDOW (Mica) = 2.
        var mica = 2;
        DwmSetWindowAttribute(hwnd, 38, ref mica, sizeof(int));
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
}
