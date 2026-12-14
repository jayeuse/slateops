// Program: startup, CLI, single instance, state-folder gate, services wiring.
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
        var runId = NewRunId(options.Mode);
        var helperRoot = HostPaths.HelperRootFor(scriptsDir);
        var runDir = HostPaths.RunDirFor(appDir, runId);
        Directory.CreateDirectory(runDir);
        var helper = new HelperRunner(PowerShellPath(), Path.Combine(scriptsDir, "setup-helper.ps1"), log);

        // State-folder gate: unsafe states exit 4 (PROTOCOL.md section 1).
        var entry = GateStateFolder(helper, runId, runDir, helperRoot, log);
        if (entry is null) return ExitCodes.StateUnsafe;

        var jobs = new ExecJobManager(new HelperExecTransport(helper,
            Path.Combine(programData, "SlateOps", "svc-out"), ServiceSid, runDir));
        jobs.RunId = runId;
        var clock = System.Diagnostics.Stopwatch.StartNew();
        jobs.Clock = () => clock.ElapsedMilliseconds;
        var services = new HostServices
        {
            Mode = options.Mode,
            Resume = options.Resume,
            SetupPath = options.SetupPath,
            ProgramData = programData,
            AppDir = appDir,
            ScriptsDir = scriptsDir,
            HelperRoot = helperRoot,
            RunDir = runDir,
            PowerShell = PowerShellPath(),
            Log = log,
            RunId = runId,
            Helper = helper,
            Jobs = jobs,
#if DEBUG
            DevBuild = true,
#endif
        };
        services.Entry = entry;
        services.Theme = Theme.Current() == AppTheme.Dark ? "dark" : "light";
        services.HighContrast = Theme.HighContrast();

        System.Windows.Forms.Application.EnableVisualStyles();
        System.Windows.Forms.Application.SetCompatibleTextRenderingDefault(false);
        System.Windows.Forms.Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        System.Windows.Forms.Application.Run(new WebHost(services, options.DevUrl ?? ""));
        services.Secrets.Dispose();
        services.RecoveryKey.Dispose();
        log.Dispose();
        return _exitRequested ? _exitCode : ExitCodes.Done;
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

    // Runs state-check once and returns the entry object, or null when unsafe.
    internal static JsonObject? GateStateFolder(HelperRunner helper, string runId, string runDir, string helperRoot, HostLog log)
    {
        var outFile = HostPaths.OutFileFor(runDir, "state-check", Guid.NewGuid().ToString("N"));
        var result = helper.RunAsync("state-check", runId, outFile, new List<string>(),
            new Dictionary<string, string?>(), Limits.HelperLimitMs, CancellationToken.None)
            .GetAwaiter().GetResult();
        if (result.TimedOut || result.Code == "") return null;
        if (result.Code is not ("safe" or "absent")) return null;
        try
        {
            var json = JsonNode.Parse(result.Raw) as JsonObject;
            return json?["values"]?["entry"] as JsonObject;
        }
        catch { return null; }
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
    // Debug-only: loads the UI and writes a screenshot for native verification.
    private static int SelftestScreenshot(string[] args, string pngPath)
    {
        var options = Cli.Parse(args, out _);
        if (options is null) return ExitCodes.Failed;
        var programData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        var services = new HostServices
        {
            Mode = options.Mode,
            ProgramData = programData,
            DevBuild = true,
        };
        services.Secrets = new SecretStore();
        var log = new HostLog(null);
        services.Log = log;
        var scriptsDir = Path.Combine(AppContext.BaseDirectory, "scripts");
        services.Helper = new HelperRunner(PowerShellPath(), Path.Combine(scriptsDir, "setup-helper.ps1"), log);
        services.Jobs = new ExecJobManager(new FakeShotTransport());
        System.Windows.Forms.Application.EnableVisualStyles();
        System.Windows.Forms.Application.SetCompatibleTextRenderingDefault(false);
        System.Windows.Forms.Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        var host = new WebHost(services, options.DevUrl ?? "");
        host.Shown += async (_, _) =>
        {
            await Task.Delay(8000);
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
