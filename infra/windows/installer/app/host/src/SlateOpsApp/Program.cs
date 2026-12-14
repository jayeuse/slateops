// Program: startup, CLI, single instance, state-folder gate, services wiring.
// PROTOCOL.md v2 10.1: state-check runs once with a provisional runId, the
// mode is routed (M01->maintenance, M05->update) before the final runId, run
// folder or log is written, and one global mutex covers all modes. Unsafe
// state opens the window on s01 with unsafeCode instead of exiting 4.
namespace SlateOpsApp;

using System.Runtime.Versioning;
using System.Text.Json.Nodes;

[SupportedOSPlatform("windows")]
internal static class Program
{
    public const string WindowTitle = "Slate Operations";

    private static int _exitCode = ExitCodes.Done;
    private static bool _exitRequested;

    public static void RequestExit(int code)
    {
        _exitCode = code;
        _exitRequested = true;
        try
        {
            if (System.Windows.Forms.Application.OpenForms.Count > 0)
            {
                var first = System.Windows.Forms.Application.OpenForms[0];
                if (first is not null)
                    first.BeginInvoke(() => System.Windows.Forms.Application.Exit());
                else
                    System.Windows.Forms.Application.Exit();
            }
            else
            {
                System.Windows.Forms.Application.Exit();
            }
        }
        catch { }
    }

    [STAThread]
    public static int Main(string[] args)
    {
        // S9: WebView2 honors WEBVIEW2_* process environment overrides. Clear
        // them before anything can create WebView2.
        SanitizeWebView2Environment();
        var screenshot = ScreenshotPath(args);
        if (screenshot is not null)
        {
#if DEBUG
            return SelftestScreenshot(StripScreenshotArg(args), screenshot);
#else
            return ExitCodes.Failed;
#endif
        }
        var options = Cli.Parse(args, out _);
        if (options is null) return ExitCodes.Failed;

        using var single = new SingleInstance();
        if (!single.TryOwn(options.Mode))
        {
            SingleInstance.FocusFirst(options.Mode);
            return ExitCodes.Done;
        }

        var programData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        var appDir = Path.GetDirectoryName(Environment.ProcessPath ?? AppContext.BaseDirectory)
            ?? AppContext.BaseDirectory;
        var scriptsDir = Path.Combine(appDir, "scripts");
        if (!Directory.Exists(scriptsDir)) return ExitCodes.Failed;

        var log = new HostLog(HostLog.LogPath(programData));
        var helperRoot = HostPaths.HelperRootFor(scriptsDir);
        var helper = new HelperRunner(PowerShellPath(), Path.Combine(scriptsDir, "setup-helper.ps1"), log);

        HostServices services;
        try
        {
            // The single state-check with the provisional install- runId. Nothing
            // under the state root is written before this returns: the scratch
            // file lives in the helper root and the log holds its lines.
            var (code, rawEntry, rawJson) = RunStateCheckOnce(helper, NewRunId(AppMode.Setup), helperRoot);
            services = BuildServices(options, log, programData, appDir, scriptsDir, helperRoot, helper,
                code, rawEntry, rawJson);
        }
        catch (VersionInvalidException)
        {
            return ExitCodes.Failed;
        }

        var folder = (ProgramFolder)services.ProgramFolder!;
        if (services.Mode == AppMode.Uninstall && !options.FromCopy)
        {
#if DEBUG
            if (options.E2eFixturesDir is string e2eDir && e2eDir != "")
            {
                // CI E2E: the production relaunch below forwards only
                // mode/from-copy, so relaunch the protected temp copy here
                // with the hooks attached. Same StageUninstallCopy and the
                // same --from-copy guard on the copy side (spec 6.3); only
                // the argument forwarding differs, Debug-only.
                try
                {
                    var e2eCopy = folder.StageUninstallCopy();
                    var psi = new System.Diagnostics.ProcessStartInfo
                    {
                        FileName = Path.Combine(e2eCopy, "SlateOpsApp.exe"),
                        UseShellExecute = false,
                    };
                    foreach (var entry in DebugHooks.E2eUninstallArgs(e2eDir, options.RemoteDebuggingPort))
                        psi.ArgumentList.Add(entry);
                    System.Diagnostics.Process.Start(psi);
                    return ExitCodes.Done;
                }
                catch
                {
                    return ExitCodes.Failed;
                }
            }
#endif
            // Spec 6.3: the PF process relaunches from a protected temp copy
            // and exits; the copy runs the flow and deletes the folder.
            string copy;
            try
            {
                copy = folder.StageUninstallCopy();
            }
            catch
            {
                return ExitCodes.Failed;
            }
            try
            {
                folder.RelaunchForUninstall(copy);
            }
            catch
            {
                return ExitCodes.Failed;
            }
            return ExitCodes.Done;
        }
        if (services.Mode == AppMode.Uninstall && !folder.IsFromCopy(Environment.ProcessPath))
            return ExitCodes.Failed;

        System.Windows.Forms.Application.EnableVisualStyles();
        System.Windows.Forms.Application.SetCompatibleTextRenderingDefault(false);
        System.Windows.Forms.Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        System.Windows.Forms.Application.Run(new WebHost(services, options.DevUrl ?? ""));
        services.Secrets.Dispose();
        services.RecoveryKey.Dispose();
        services.Log.Dispose();
        return _exitRequested ? _exitCode : ExitCodes.Done;
    }

    // Shared services construction for the real main path and the Debug
    // selftest screenshot: state-check once, routing, the routed runId, the
    // run folder, versions, install state, entry and StateCheckJson, the
    // program folder, the registration, and the job manager (with the E2E
    // wiring in Debug). The smoke must exercise what a real run does, so a
    // bare HostServices (blank first screen, CI run 49416228769) cannot
    // come back. Throws VersionInvalidException like the main path.
    internal static HostServices BuildServices(
        CliOptions options, HostLog log, string programData, string appDir, string scriptsDir,
        string helperRoot, HelperRunner helper,
        string code, JsonObject? rawEntry, string rawJson)
    {
        var route = AppRouting.Route(options.Mode, code, rawEntry);

        // The final runId carries the routed prefix, minted before the run
        // folder or any log line exists.
        var runId = NewRunId(route.Mode);
        var runDir = HostPaths.RunDirFor(appDir, runId);
        Directory.CreateDirectory(runDir);

        var versions = VersionFiles.Read(scriptsDir);

        var folder = new ProgramFolder();
        string installedVersion;
        try { installedVersion = InstallState.InstalledVersion(new WindowsRegistryStore()); }
        catch { installedVersion = ""; }
        var services = new HostServices
        {
            Mode = route.Mode,
            SetupPath = options.SetupPath,
            ProgramData = programData,
            AppDir = appDir,
            ScriptsDir = scriptsDir,
            HelperRoot = helperRoot,
            RunDir = runDir,
            PowerShell = PowerShellPath(),
            Log = log,
            RunId = runId,
            Version = versions.Version,
            WslVersion = versions.WslVersion,
            OsBuild = Environment.OSVersion.Version.Build,
            InstalledVersion = installedVersion,
            UnsafeState = route.Entry["unsafeCode"]?.GetValue<string>() is string unsafeCode && unsafeCode != "",
            ProgramFolder = folder,
            Registration = new RegistrationApplier(),
            Entry = route.Entry,
            StateCheckJson = rawJson,
            Theme = Theme.Current() == AppTheme.Dark ? "dark" : "light",
            HighContrast = Theme.HighContrast(),
#if DEBUG
            DevBuild = true,
#endif
        };
#if DEBUG
        IHelperInvoker helperInvoker = helper;
        IExecTransport execTransport = new HelperExecTransport(helper,
            Path.Combine(programData, "SlateOps", "svc-out"), ServiceSid, runDir);
        if (options.E2eFixturesDir is string fx && fx != "")
        {
            helperInvoker = new E2eHelper(helper, fx);
            execTransport = new E2eExecTransport(fx);
        }
        DebugHooks.RemoteDebuggingPort = options.RemoteDebuggingPort;
        services.Helper = helperInvoker;
        var jobs = new ExecJobManager(execTransport);
#else
        services.Helper = helper;
        var jobs = new ExecJobManager(new HelperExecTransport(helper,
            Path.Combine(programData, "SlateOps", "svc-out"), ServiceSid, runDir));
#endif
        jobs.RunId = runId;
        var clock = System.Diagnostics.Stopwatch.StartNew();
        jobs.Clock = () => clock.ElapsedMilliseconds;
        services.Jobs = jobs;
        return services;
    }

    private static string PowerShellPath() =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), @"WindowsPowerShell\v1.0\powershell.exe");

    internal static void SanitizeWebView2Environment()
    {
        foreach (var name in new[]
        {
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",
            "WEBVIEW2_USER_DATA_FOLDER",
        })
            Environment.SetEnvironmentVariable(name, null);
    }

    private static string ModeKind(AppMode mode) => mode switch
    {
        AppMode.Setup => "install",
        AppMode.Update => "update",
        AppMode.Maintenance => "maintenance",
        _ => "uninstall",
    };

    internal static string NewRunId(AppMode mode)
    {
        var stamp = DateTime.UtcNow.ToString("yyyyMMddTHHmmssZ",
            System.Globalization.CultureInfo.InvariantCulture);
        Span<byte> bytes = stackalloc byte[6];
        System.Security.Cryptography.RandomNumberGenerator.Fill(bytes);
        const string alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
        var suffix = new char[6];
        for (var i = 0; i < 6; i++) suffix[i] = alphabet[bytes[i] % alphabet.Length];
        return $"{ModeKind(mode)}-{stamp}-{new string(suffix)}";
    }

    // Runs state-check once and returns its code and raw entry. Unsafe and
    // unreadable states return ("", null) or the unsafe code with no entry:
    // the caller opens the window on s01 instead of exiting 4.
    internal static (string Code, JsonObject? Entry, string Raw) RunStateCheckOnce(
        HelperRunner helper, string runId, string helperRoot)
    {
        var outFile = HostPaths.ScratchFileFor(helperRoot, Guid.NewGuid().ToString("N"));
        try
        {
            var result = helper.RunAsync("state-check", runId, outFile, new List<string>(),
                new Dictionary<string, string?>(), Limits.HelperLimitMs, CancellationToken.None)
                .GetAwaiter().GetResult();
            if (result.TimedOut || result.Code == "") return ("", null, "");
            try
            {
                var json = JsonNode.Parse(result.Raw) as JsonObject;
                return (result.Code, json?["values"]?["entry"] as JsonObject, result.Raw);
            }
            catch { return (result.Code, null, ""); }
        }
        finally
        {
            try { if (File.Exists(outFile)) File.Delete(outFile); }
            catch { }
        }
    }

    private static string ServiceSid()
    {
        try
        {
            var account = new System.Security.Principal.NTAccount("slateops-svc");
            var sid = (System.Security.Principal.SecurityIdentifier)account.Translate(
                typeof(System.Security.Principal.SecurityIdentifier));
            return sid.Value;
        }
        catch { return ""; }
    }

    private static string? ScreenshotPath(string[] args)
    {
        for (var i = 0; i < args.Length; i++)
            if (args[i] == "--selftest-screenshot" && i + 1 < args.Length)
                return args[i + 1];
        return null;
    }

    private static string[] StripScreenshotArg(string[] args)
    {
        var list = new List<string>();
        for (var i = 0; i < args.Length; i++)
        {
            if (args[i] == "--selftest-screenshot") { i++; continue; }
            list.Add(args[i]);
        }
        return list.ToArray();
    }

#if DEBUG
    // Debug-only: loads the UI and writes a screenshot for native
    // verification. Uses the SAME services construction as the real main
    // path (BuildServices: state-check once, routing, versions, entry,
    // StateCheckJson, ProgramFolder, Registration), so the smoke proves
    // the first screen a real run shows. Only the Exec transport stays a
    // fake: no engine job runs before the shot.
    private static int SelftestScreenshot(string[] args, string pngPath)
    {
        var options = Cli.Parse(args, out _);
        if (options is null) return ExitCodes.Failed;
        var programData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        var appDir = Path.GetDirectoryName(Environment.ProcessPath ?? AppContext.BaseDirectory)
            ?? AppContext.BaseDirectory;
        var scriptsDir = Path.Combine(appDir, "scripts");
        if (!Directory.Exists(scriptsDir)) return ExitCodes.Failed;
        var log = new HostLog(HostLog.LogPath(programData));
        var helperRoot = HostPaths.HelperRootFor(scriptsDir);
        var helper = new HelperRunner(PowerShellPath(), Path.Combine(scriptsDir, "setup-helper.ps1"), log);
        HostServices services;
        try
        {
            var (code, rawEntry, rawJson) = RunStateCheckOnce(helper, NewRunId(AppMode.Setup), helperRoot);
            services = BuildServices(options, log, programData, appDir, scriptsDir, helperRoot, helper,
                code, rawEntry, rawJson);
        }
        catch (VersionInvalidException)
        {
            return ExitCodes.Failed;
        }
        // Screenshot-only: no engine job runs before the shot; keep the
        // fake transport so the smoke never touches the Exec task.
        services.Jobs = new ExecJobManager(new FakeShotTransport()) { RunId = services.RunId };
        System.Windows.Forms.Application.EnableVisualStyles();
        System.Windows.Forms.Application.SetCompatibleTextRenderingDefault(false);
        System.Windows.Forms.Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        var host = new WebHost(services, options.DevUrl ?? "");
        host.Shown += async (_, _) =>
        {
            // The smoke's CDP text check connects while the window is up;
            // keep it open long enough for a cold WebView2 start plus the
            // DOM read on a slow runner.
            await Task.Delay(30000);
            try
            {
                var field = typeof(WebHost).GetField("_web",
                    System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance);
                if (field?.GetValue(host) is Microsoft.Web.WebView2.WinForms.WebView2 web &&
                    web.CoreWebView2 is not null)
                {
                    using var stream = new MemoryStream();
                    await web.CoreWebView2.CapturePreviewAsync(
                        Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png, stream);
                    await File.WriteAllBytesAsync(pngPath, stream.ToArray());
                }
            }
            catch { }
            host.Close();
        };
        System.Windows.Forms.Application.Run(host);
        services.Secrets.Dispose();
        services.RecoveryKey.Dispose();
        log.Dispose();
        try { return File.Exists(pngPath) ? ExitCodes.Done : ExitCodes.Failed; }
        catch { return ExitCodes.Failed; }
    }

    private sealed class FakeShotTransport : IExecTransport
    {
        public Task<string> SubmitAsync(string job, string requestId, string runId, string? inputText, CancellationToken ct) =>
            Task.FromResult("started");
        public Task<PollAnswer> PollResultAsync(string requestId, string runId, CancellationToken ct) =>
            Task.FromResult(new PollAnswer("", "", ""));
        public string? ReadStderr(string requestId) => null;
    }
#endif
}
