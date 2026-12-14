// AppInit: the host-built app.init value (PROTOCOL.md 10.1, spec 3.1/3.2).
// Implementer B registers app.init via AppInitBuilder.Build; this file owns
// the version read, entry normalization, routing and the close-4 mapping.
namespace SlateOpsApp;

using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

internal sealed class VersionInvalidException : InvalidOperationException
{
    public VersionInvalidException(string message) : base(message) { }
    public VersionInvalidException(string message, Exception inner) : base(message, inner) { }
}

internal static class JsonSafe
{
    public static string Str(JsonObject? obj, string name) =>
        obj?[name] is JsonValue v && v.TryGetValue<string>(out var s) ? s ?? "" : "";

    public static bool Flag(JsonObject? obj, string name) =>
        obj?[name] is JsonValue v && v.TryGetValue<bool>(out var b) && b;
}

internal static class VersionFiles
{
    public sealed record Versions(string Version, string WslVersion);

    // Reads scripts\version.json (Read-SetupVersion, Exec.ps1:838). Version is
    // required; wsl_version stays "" when the file predates it, never invented.
    public static Versions Read(string scriptsDir)
    {
        var path = Path.Combine(scriptsDir, "version.json");
        string text;
        try
        {
            text = File.ReadAllText(path);
        }
        catch (Exception ex)
        {
            throw new VersionInvalidException($"Cannot read {path}.", ex);
        }
        JsonObject? obj;
        try
        {
            obj = JsonNode.Parse(text) as JsonObject;
        }
        catch (Exception ex)
        {
            throw new VersionInvalidException($"Cannot parse {path}.", ex);
        }
        if (obj is null || Int(obj, "schema_version") != 1)
            throw new VersionInvalidException($"Unsupported schema in {path}.");
        var version = Str(obj, "version");
        if (!Regex.IsMatch(version, @"^(0|[1-9][0-9]{0,3})(\.(0|[1-9][0-9]{0,3})){2}(-rc\.[1-9][0-9]{0,3})?$"))
            throw new VersionInvalidException($"Bad version in {path}.");
        var wsl = Str(obj, "wsl_version");
        if (wsl != "" && !Regex.IsMatch(wsl, @"^[0-9]{1,4}(\.[0-9]{1,6}){3}$"))
            throw new VersionInvalidException($"Bad wsl_version in {path}.");
        return new Versions(version, wsl);
    }

    private static string Str(JsonObject? obj, string name) =>
        obj?[name] is JsonValue v && v.TryGetValue<string>(out var s) ? s ?? "" : "";

    private static int Int(JsonObject? obj, string name) =>
        obj?[name] is JsonValue v && v.TryGetValue<int>(out var n) ? n : -1;
}

internal static class AppRouting
{
    public sealed record Routed(AppMode Mode, JsonObject Entry);

    // The state-check codes that open the unsafe window instead of routing.
    internal static bool IsUnsafeCode(string code) =>
        code is "unsafe" or "unsafe_owner" or "unsafe_access" or "unsafe_link" or "";

    // Normalizes one raw helper entry (Get-SetupEntry: S01, welcome_back, ...)
    // into the camelCase UI entry, then routes the CLI mode (spec 3.2).
    public static Routed Route(AppMode cliMode, string code, JsonObject? rawEntry)
    {
        var unsafeCode = IsUnsafeCode(code)
            ? (code == "" ? "unsafe" : code)
            : (cliMode is AppMode.Setup or AppMode.Update && JsonSafe.Flag(rawEntry, "program_unreadable")
                ? "program_unreadable"
                : null);
        if (IsUnsafeCode(code))
        {
            return cliMode switch
            {
                AppMode.Uninstall => new Routed(AppMode.Uninstall, Entry("u-stopped", null, unsafeCode)),
                AppMode.Maintenance => new Routed(AppMode.Maintenance, Entry("m01-not-installed", null, unsafeCode)),
                _ => new Routed(AppMode.Setup, Entry("s01", null, unsafeCode)),
            };
        }
        var screen = JsonSafe.Str(rawEntry, "screen").ToUpperInvariant();
        return cliMode switch
        {
            AppMode.Maintenance when screen == "M01" =>
                new Routed(AppMode.Maintenance, Entry("m01", null, null)),
            AppMode.Maintenance =>
                new Routed(AppMode.Maintenance, Entry("m01-not-installed", null, null)),
            AppMode.Uninstall =>
                new Routed(AppMode.Uninstall, Entry("u01", null, null)),
            _ when screen == "M01" =>
                new Routed(AppMode.Maintenance, Entry("m01", null, null)),
            _ when screen == "M05" =>
                new Routed(AppMode.Update, Entry("m05", null, null)),
            _ => new Routed(cliMode, Normalize(rawEntry, unsafeCode)),
        };
    }

    private static JsonObject Normalize(JsonObject? raw, string? unsafeCode)
    {
        var screen = JsonSafe.Str(raw, "screen");
        if (screen == "") screen = "S01";
        var nextRaw = JsonSafe.Str(raw, "next");
        return Entry(
            screen.ToLowerInvariant(),
            nextRaw == "" ? null : nextRaw.ToLowerInvariant(),
            unsafeCode,
            JsonSafe.Flag(raw, "welcome_back"),
            JsonSafe.Flag(raw, "cleanup"),
            JsonSafe.Flag(raw, "new_recovery_key"));
    }

    private static JsonObject Entry(
        string screen, string? next, string? unsafeCode,
        bool welcomeBack = false, bool cleanup = false, bool newRecoveryKey = false) =>
        new()
        {
            ["screen"] = screen,
            ["next"] = next,
            ["welcomeBack"] = welcomeBack,
            ["cleanup"] = cleanup,
            ["newRecoveryKey"] = newRecoveryKey,
            ["unsafeCode"] = unsafeCode,
        };
}

public static class AppInitBuilder
{
    // Overridden by tests (fixtures pin osBuild 26100).
    internal static Func<int> OsBuildNumber = () => Environment.OSVersion.Version.Build;

    // Builds the app.init value from the state-check reply (spec 3.1).
    internal static object Build(HostServices services, string stateCheckJson)
    {
        JsonObject? root;
        try
        {
            root = JsonNode.Parse(stateCheckJson) as JsonObject;
        }
        catch (Exception ex)
        {
            throw new InvalidOperationException("The state-check reply is not an object.", ex);
        }
        if (root is null)
            throw new InvalidOperationException("The state-check reply is not an object.");
        var code = JsonSafe.Str(root, "code");
        var rawEntry = root["values"]?["entry"] as JsonObject;
        var route = AppRouting.Route(services.Mode, code, rawEntry);
        var versions = VersionFiles.Read(services.ScriptsDir);
        var installed = services.InstalledVersion != ""
            ? services.InstalledVersion
            : JsonSafe.Str(rawEntry, "installed");
        var label = InstallState.HostLabelFor(services.ProgramData);
        var next = JsonSafe.Str(route.Entry, "next");
        string? address = label != "" && (route.Mode != AppMode.Setup || next == "s14")
            ? $"https://{label}.local"
            : null;
        return new JsonObject
        {
            ["mode"] = route.Mode.ToString().ToLowerInvariant(),
            ["version"] = versions.Version,
            ["wslVersion"] = versions.WslVersion,
            ["installedVersion"] = installed == "" ? null : installed,
            ["runId"] = services.RunId,
            ["entry"] = route.Entry,
            ["address"] = address,
            ["theme"] = services.Theme,
            ["highContrast"] = services.HighContrast,
            ["dpiScale"] = services.DpiScale,
            ["osBuild"] = OsBuildNumber(),
            ["locale"] = "en",
            ["devBuild"] = services.DevBuild,
        };
    }

    // Unsafe state: app.close exits 4 (spec 3.1). Implementer B wires this
    // into AppClose (IpcMethods.cs): RequestExit(CloseExitCode(s, requested)).
    internal static int CloseExitCode(HostServices services, int requested) =>
        JsonSafe.Str(services.Entry, "unsafeCode") != ""
            ? ExitCodes.StateUnsafe
            : requested;
}
