// Csp: the WebView2 lockdown headers and navigation rules (PROTOCOL.md section 2).
namespace SlateOpsApp;

internal static class Csp
{
    // Exact header on every response (PROTOCOL.md section 2).
    public const string HeaderValue =
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
        "font-src 'self'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; " +
        "form-action 'none'";

    public const string AppOrigin = "https://app.slateops.invalid";
}

internal static class ExternalNav
{
    // app.openExternal allow-list (PROTOCOL.md section 2):
    // https://*.local and https://github.com/jayeuse/*, opened in the default
    // browser as the original user. Everything else is blocked.
    public static bool IsAllowed(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)) return false;
        if (uri.Scheme != Uri.UriSchemeHttps) return false;
        if (uri.Host.EndsWith(".local", StringComparison.OrdinalIgnoreCase)) return true;
        if (uri.Host.Equals("github.com", StringComparison.OrdinalIgnoreCase) &&
            uri.AbsolutePath.StartsWith("/jayeuse/", StringComparison.OrdinalIgnoreCase))
            return true;
        return false;
    }

    // S7: the raw UI string never reaches a command line. Returns the single
    // quoted argument (canonical absolute URI: quotes, spaces and other
    // specials escaped), or null when the URL is not allow-listed.
    public static string? SafeArguments(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)) return null;
        if (!IsAllowed(uri.AbsoluteUri)) return null;
        return "\"" + uri.AbsoluteUri + "\"";
    }
}

// The navigation decision for the WebView2 window (PROTOCOL.md section 2):
// only the embedded app origin loads; anything else is cancelled, and an
// allow-listed address opens in the default browser instead.
internal static class NavigationGuard
{
    // Exact scheme, host and port: a prefix test would pass https://app.slateops.invalid.evil.com.
    private static bool IsAppOrigin(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri)
        && uri.Scheme == Uri.UriSchemeHttps
        && uri.IsDefaultPort
        && uri.UserInfo.Length == 0
        && string.Equals(uri.Host, new Uri(Csp.AppOrigin).Host, StringComparison.OrdinalIgnoreCase);

    public static bool ShouldCancel(string url, out bool openExternal)
    {
        openExternal = false;
        if (IsAppOrigin(url)) return false;
        openExternal = ExternalNav.IsAllowed(url);
        return true;
    }
}
