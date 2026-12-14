// Cli: PROTOCOL.md section 1 with v2 10.1 (--resume removed, --from-copy
// for the uninstall self-delete) and the Debug-only E2E switches (spec R7).
// SlateOpsApp.exe --mode=setup|update|maintenance|uninstall [--from-copy]
//   [--setup-path=<file>] [--dev-url=<url>]
namespace SlateOpsApp;

public enum AppMode { Setup, Update, Maintenance, Uninstall }

internal sealed class CliOptions
{
    public required AppMode Mode { get; init; }
    public string SetupPath { get; init; } = "";
    public string? DevUrl { get; init; }
    public bool FromCopy { get; init; }
#if DEBUG
    public string? E2eFixturesDir { get; init; }
    public int? RemoteDebuggingPort { get; init; }
#endif
}

internal static class Cli
{
    // The stub's own path (SlateOpsBootstrap.iss {srcexe}): an absolute .exe
    // path, the same rule as setup-helper Register-SetupResume Test-SetupPath.
    internal static bool IsSetupPath(string value) =>
        System.Text.RegularExpressions.Regex.IsMatch(value, "^[A-Za-z]:\\\\[^\"><|?*\\x00-\\x1f]+\\.exe$",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    // Returns null when the arguments are unusable (caller exits Failed).
    public static CliOptions? Parse(string[] args, out string error)
    {
        error = "";
        AppMode? mode = null;
        var setupPath = "";
        var fromCopy = false;
        string? devUrl = null;
#if DEBUG
        string? e2eFixtures = null;
        int? remotePort = null;
#endif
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
            else if (arg == "--from-copy")
            {
                fromCopy = true;
            }
            else if (arg.StartsWith("--setup-path=", StringComparison.Ordinal))
            {
                setupPath = arg.Substring("--setup-path=".Length);
                if (!IsSetupPath(setupPath)) { error = "setup-path must be an absolute .exe path"; return null; }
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
#if DEBUG
            else if (DebugHooks.TryParseE2eFixtures(arg, out var dir))
            {
                e2eFixtures = dir;
            }
            else if (DebugHooks.TryParseRemoteDebuggingPort(arg, out var port))
            {
                remotePort = port;
            }
#endif
            else if (arg == "--selftest-screenshot")
            {
                // Handled by Program before Parse; never reaches here.
                error = "selftest-screenshot needs a path";
                return null;
            }
            else
            {
                // --resume included: resume state comes from entry only
                // (PROTOCOL.md 10.1), so the flag is refused, not ignored.
                error = "unknown argument";
                return null;
            }
        }
        if (mode is null) { error = "--mode is required"; return null; }
        if (setupPath != "" && mode is not AppMode.Setup) { error = "--setup-path is only for setup"; return null; }
        if (fromCopy && mode is not AppMode.Uninstall) { error = "--from-copy is only for uninstall"; return null; }
        return new CliOptions
        {
            Mode = mode.Value,
            SetupPath = setupPath,
            DevUrl = devUrl,
            FromCopy = fromCopy,
#if DEBUG
            E2eFixturesDir = e2eFixtures,
            RemoteDebuggingPort = remotePort,
#endif
        };
    }
}
