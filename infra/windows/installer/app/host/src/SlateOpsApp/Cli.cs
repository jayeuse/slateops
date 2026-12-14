// Cli: PROTOCOL.md section 1.
// SlateOpsApp.exe --mode=setup|update|maintenance|uninstall [--resume] [--dev-url=<url>]
namespace SlateOpsApp;

public enum AppMode { Setup, Update, Maintenance, Uninstall }

internal sealed record CliOptions(AppMode Mode, bool Resume, string? DevUrl);

internal static class Cli
{
    // Returns null when the arguments are unusable (caller exits Failed).
    public static CliOptions? Parse(string[] args, out string error)
    {
        error = "";
        AppMode? mode = null;
        var resume = false;
        string? devUrl = null;
        foreach (var arg in args)
        {
            if (arg.StartsWith("--mode=", StringComparison.Ordinal))
            {
                var value = arg.Substring("--mode=".Length);
                mode = value switch
                {
                    "setup" => AppMode.Setup,
                    "update" => AppMode.Update,
                    "maintenance" => AppMode.Maintenance,
                    "uninstall" => AppMode.Uninstall,
                    _ => null,
                };
                if (mode is null) { error = "unknown mode"; return null; }
            }
            else if (arg == "--resume")
            {
                resume = true;
            }
            else if (arg.StartsWith("--dev-url=", StringComparison.Ordinal))
            {
#if DEBUG
                devUrl = arg.Substring("--dev-url=".Length);
                if (!devUrl.StartsWith("http://localhost:", StringComparison.Ordinal)
                    && !devUrl.StartsWith("http://127.0.0.1:", StringComparison.Ordinal))
                {
                    error = "dev-url must be a loopback URL";
                    return null;
                }
#else
                error = "dev-url is Debug-only";
                return null;
#endif
            }
            else if (arg == "--selftest-screenshot")
            {
                // Handled by Program before Parse; never reaches here.
                error = "selftest-screenshot needs a path";
                return null;
            }
            else
            {
                error = "unknown argument";
                return null;
            }
        }
        if (mode is null) { error = "--mode is required"; return null; }
        if (resume && mode is not AppMode.Setup) { error = "--resume is only for setup"; return null; }
        return new CliOptions(mode.Value, resume, devUrl);
    }
}
