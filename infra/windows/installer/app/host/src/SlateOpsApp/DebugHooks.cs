// DebugHooks: Debug-only switches consumed by the CI E2E (spec 7.3).
// Parsing only, no side effects; implementer B/W3 consume the values later.
// Compiled out of Release entirely (spec R7).
#if DEBUG
namespace SlateOpsApp;

internal static class DebugHooks
{
    public const string E2eFixturesPrefix = "--e2e-fixtures=";
    public const string RemoteDebuggingPortPrefix = "--remote-debugging-port=";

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
}
#endif
