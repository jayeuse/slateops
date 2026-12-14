// DebugHooks: Debug-only switches consumed by the CI E2E (spec 7.3).
// Parsing only, no side effects; implementer B/W3 consume the values later.
// Compiled out of Release entirely (spec R7).
#if DEBUG
namespace SlateOpsApp;

internal static class DebugHooks
{
    public const string E2eFixturesPrefix = "--e2e-fixtures=";
    public const string RemoteDebuggingPortPrefix = "--remote-debugging-port=";

    // The per-phase replay plan inside the fixtures dir. The e2e script
    // rewrites it before each host run (setup-ok, setup-fail, update,
    // uninstall); the host re-reads it on every call.
    public const string PlanFileName = "plan.json";

    // Set by Program when --remote-debugging-port is present; WebHost
    // builds the WebView2 environment options from it. Debug only.
    public static int? RemoteDebuggingPort { get; set; }

    public static bool TryParseE2eFixtures(string arg, out string dir)
    {
        dir = "";
        if (!arg.StartsWith(E2eFixturesPrefix, StringComparison.Ordinal)) return false;
        dir = arg.Substring(E2eFixturesPrefix.Length);
        return dir.Length > 0;
    }

    public static bool TryParseRemoteDebuggingPort(string arg, out int port)
    {
        port = 0;
        if (!arg.StartsWith(RemoteDebuggingPortPrefix, StringComparison.Ordinal)) return false;
        if (!int.TryParse(arg.Substring(RemoteDebuggingPortPrefix.Length), out port)) return false;
        return port is >= 1 and <= 65535;
    }

    // WebView2 browser arguments for the CI E2E CDP hook (spec 7.3). The
    // DevTools server binds to 127.0.0.1 only; no off-loopback bind.
    public static string BuildRemoteDebuggingArgs(int port)
    {
        if (port is < 1 or > 65535)
            throw new ArgumentOutOfRangeException(nameof(port), "A CDP port of 1 to 65535 is required.");
        return $"--remote-debugging-port={port} --remote-debugging-address=127.0.0.1";
    }

    // Uninstall relaunch args for the protected temp copy: the production
    // RelaunchForUninstall forwards only mode/from-copy, so the Debug E2E
    // relaunches the copy itself with the hooks attached (spec 6.3 path,
    // hooks preserved). ArgumentList entries (no manual quoting).
    public static string[] E2eUninstallArgs(string fixturesDir, int? port)
    {
        var args = new List<string> { "--mode=uninstall", "--from-copy", E2eFixturesPrefix + fixturesDir };
        if (port is int p) args.Add(RemoteDebuggingPortPrefix + p);
        return args.ToArray();
    }
}
#endif
