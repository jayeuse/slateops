// S9: WebView2 honors WEBVIEW2_* process environment overrides (extra browser
// arguments, a rogue runtime folder, a redirected user-data folder). Startup
// clears them before creating WebView2.
using SlateOpsApp;

public sealed class WebView2EnvTests
{
    [Fact]
    public void StartupClearsWebView2EnvironmentOverrides()
    {
        Environment.SetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--disable-gpu");
        Environment.SetEnvironmentVariable("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", "C:\\evil");
        Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER", "C:\\evil");
        Environment.SetEnvironmentVariable("SLATEOPS_SENTINEL", "keep");
        try
        {
            Program.SanitizeWebView2Environment();
            Assert.Null(Environment.GetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"));
            Assert.Null(Environment.GetEnvironmentVariable("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER"));
            Assert.Null(Environment.GetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER"));
            Assert.Equal("keep", Environment.GetEnvironmentVariable("SLATEOPS_SENTINEL"));
        }
        finally
        {
            Environment.SetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", null);
            Environment.SetEnvironmentVariable("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", null);
            Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER", null);
            Environment.SetEnvironmentVariable("SLATEOPS_SENTINEL", null);
        }
    }
}
