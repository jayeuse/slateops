// WebHost: the WebView2 window (PROTOCOL.md section 2).
// Embedded UI served from https://app.slateops.invalid/ with the strict CSP
// header on every response; DevTools, context menu, zoom, drag-drop and new
// windows off in Release; outside navigation blocked; openExternal uses the
// allow-list. The userDataFolder is a fresh per-process GUID folder in the
// system temp dir with an Administrators + SYSTEM DACL, deleted on exit with
// a stale sweep at start. It is never under C:\ProgramData\SlateOps, so a
// fresh install's state-folder check stays clean (S1).
namespace SlateOpsApp;

using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[SupportedOSPlatform("windows")]
internal sealed class WebHost : Form
{
    public const int DefaultWidth = 1040;
    public const int DefaultHeight = 720;
    public const int MinWidth = 880;
    public const int MinHeight = 620;

    private readonly HostServices _services;
    private readonly Dispatcher _dispatcher = new();
    private readonly string _devUrl;
    private WebView2? _web;
    private CoreWebView2Environment? _env;
    private string _userDataFolder = "";
    private System.Windows.Forms.Timer? _poll;
    private bool _closing;

    public WebHost(HostServices services, string devUrl)
    {
        _services = services;
        _devUrl = devUrl;
        IpcMethods.RegisterAll(_dispatcher, services);
        Text = Program.WindowTitle;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(DefaultWidth, DefaultHeight);
        MinimumSize = new Size(MinWidth, MinHeight);
        Icon = LoadIcon();
        // Emit runs on any thread; CoreWebView2 is read only on the UI thread.
        var poster = new UiPoster(
            action => BeginInvoke(action),
            () => _closing,
            () => _web?.CoreWebView2 is { } core ? core.PostWebMessageAsJson : null);
        services.Emit = text =>
        {
            poster.Post(text);
            return "";
        };
    }

    private static Icon? LoadIcon()
    {
        try
        {
            var path = Environment.ProcessPath;
            if (path is not null && File.Exists(path))
                return Icon.ExtractAssociatedIcon(path);
        }
        catch { }
        return null;
    }

    public static string WebViewTempBase() =>
        Path.Combine(Path.GetTempPath(), "SlateOpsWebView2");

    // Fresh per-process folder with a DACL for Administrators, SYSTEM and the user running
    // this process, created with that DACL in one call (protected: no inherited entries).
    // The user entry is required: on a split-token PC the WebView2 browser process does
    // not use the Administrators group, and an Administrators/SYSTEM-only folder makes it
    // fail with "can't read and write to its data directory" (measured on Windows 11 with
    // the folder ACL variants; the CI runner, whose user is the admin, hid it). Only the
    // installing user is added; nothing else is in this folder but the WebView2 profile.
    // Never under the SlateOps state root, and fails if it already exists.
    public static string CreateUserDataFolder(int pid)
    {
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        var admin = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
        var system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        var inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        security.AddAccessRule(new FileSystemAccessRule(admin, FileSystemRights.FullControl,
            inherit, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl,
            inherit, PropagationFlags.None, AccessControlType.Allow));
        var user = WindowsIdentity.GetCurrent().User;
        if (user is not null)
            security.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl,
                inherit, PropagationFlags.None, AccessControlType.Allow));
        Directory.CreateDirectory(WebViewTempBase());
        var path = Path.Combine(WebViewTempBase(), $"SlateOps-{pid}-{Guid.NewGuid():N}");
        return CreateProtectedFolder(path, security);
    }

    // Creates one folder with the given security; fails if it already exists,
    // so a stale or planted folder is never silently reused.
    internal static string CreateProtectedFolder(string path, DirectorySecurity security)
    {
        var info = new DirectoryInfo(path);
        if (info.Exists) throw new IOException($"Refusing to reuse an existing folder: {path}");
        FileSystemAclExtensions.Create(info, security);
        return info.FullName;
    }

    public static void SweepStaleFolders()
    {
        var baseDir = WebViewTempBase();
        if (!Directory.Exists(baseDir)) return;
        foreach (var dir in Directory.GetDirectories(baseDir, "SlateOps-*"))
        {
            var name = Path.GetFileName(dir);
            if (!TryParsePid(name, out var pid) || !IsRunning(pid))
                TryDelete(dir);
        }
    }

    private static bool TryParsePid(string name, out int pid)
    {
        pid = 0;
        var parts = name.Split('-');
        return parts.Length == 3 && parts[0] == "SlateOps"
            && int.TryParse(parts[1], out pid) && parts[2].Length == 32;
    }

    private static bool IsRunning(int pid)
    {
        try { using var p = System.Diagnostics.Process.GetProcessById(pid); return !p.HasExited; }
        catch { return false; }
    }

    // S8: host messages are accepted only from the embedded page (the exact
    // origin document in production, the loopback dev server in Debug builds).
    internal static bool AcceptsMessageSource(string? source, string devUrl)
    {
        if (string.IsNullOrEmpty(source)) return false;
        if (!string.IsNullOrEmpty(devUrl))
        {
            return Uri.TryCreate(source, UriKind.Absolute, out var dev) &&
                (dev.Scheme == Uri.UriSchemeHttp || dev.Scheme == Uri.UriSchemeHttps) && dev.IsLoopback;
        }
        return string.Equals(source, Csp.AppOrigin + "/index.html", StringComparison.Ordinal);
    }

    private static void TryDelete(string dir)
    {
        try { Directory.Delete(dir, recursive: true); } catch { }
    }

    protected override async void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        SweepStaleFolders();
        _userDataFolder = CreateUserDataFolder(Environment.ProcessId);
        try
        {
#if DEBUG
            // CI E2E only: the Debug-only --remote-debugging-port maps to
            // WebView2 browser arguments bound to 127.0.0.1. The host's
            // SanitizeWebView2Environment still strips env overrides above.
            CoreWebView2EnvironmentOptions? e2eOptions = null;
            if (DebugHooks.RemoteDebuggingPort is int e2ePort)
                e2eOptions = new CoreWebView2EnvironmentOptions(DebugHooks.BuildRemoteDebuggingArgs(e2ePort));
            _env = await CoreWebView2Environment.CreateAsync(null, _userDataFolder, e2eOptions);
#else
            _env = await CoreWebView2Environment.CreateAsync(userDataFolder: _userDataFolder);
#endif
        }
        catch
        {
            MissingRuntime();
            return;
        }
        _web = new WebView2 { Dock = DockStyle.Fill, AllowExternalDrop = false };
        Controls.Add(_web);
        await _web.EnsureCoreWebView2Async(_env);
        var core = _web.CoreWebView2;
#if !DEBUG
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
#endif
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsPinchZoomEnabled = false;
        core.NewWindowRequested += (_, args) => args.Handled = true;
        core.DownloadStarting += (_, args) => args.Cancel = true;
        core.NavigationStarting += (_, args) =>
        {
            var cancel = NavigationGuard.ShouldCancel(args.Uri, out var open);
            args.Cancel = cancel;
            if (open)
                IpcMethods_OpenExternal(args.Uri);
        };
        core.AddWebResourceRequestedFilter($"{Csp.AppOrigin}/*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += (_, args) => ServeEmbedded(args);
        core.WebMessageReceived += (_, args) =>
        {
            // S8: ignore messages that did not come from the embedded page.
            if (!AcceptsMessageSource(args.Source, _devUrl)) return;
            // Read on the UI thread: the event args are only valid here.
            var requestText = args.WebMessageAsJson;
            _ = Task.Run(() =>
            {
                var reply = _dispatcher.Dispatch(requestText);
                BeginInvoke(() => core.PostWebMessageAsJson(reply));
            });
        };
        Microsoft.Win32.SystemEvents.UserPreferenceChanged += (_, _) => EmitTheme();
        ApplyTheme();
        _web.Source = string.IsNullOrEmpty(_devUrl)
            ? new Uri(Csp.AppOrigin + "/index.html")
            : new Uri(_devUrl);
        _poll = new System.Windows.Forms.Timer { Interval = 1000 };
        var draining = false;
        _poll.Tick += (_, _) =>
        {
            if (draining) return;
            draining = true;
            _ = Task.Run(async () =>
            {
                try { await DrainJobsAsync().ConfigureAwait(false); }
                finally { draining = false; }
            });
        };
        _poll.Start();
    }

    private void IpcMethods_OpenExternal(string url)
    {
        var args = ExternalNav.SafeArguments(url);
        if (args is null) return;
        try
        {
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = args,
                UseShellExecute = false,
            });
        }
        catch { }
    }

    private void ServeEmbedded(CoreWebView2WebResourceRequestedEventArgs args)
    {
        var path = args.Request.Uri.Substring(Csp.AppOrigin.Length).TrimStart('/');
        if (path == "") path = "index.html";
        var resource = "SlateOpsApp.wwwroot." + path.Replace('/', '.');
        using var stream = GetType().Assembly.GetManifestResourceStream(resource)
            ?? GetType().Assembly.GetManifestResourceStream("SlateOpsApp.wwwroot.index.html");
        if (stream is null)
        {
            args.Response = _env!.CreateWebResourceResponse(null, 404, "Not found", "");
            return;
        }
        var memory = new MemoryStream();
        stream.CopyTo(memory);
        memory.Position = 0;
        var headers = $"Content-Type: {ContentType(path)}\nContent-Security-Policy: {Csp.HeaderValue}";
        args.Response = _env!.CreateWebResourceResponse(memory, 200, "OK", headers);
    }

    internal static string ContentType(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".html" => "text/html",
        ".js" => "text/javascript",
        ".css" => "text/css",
        ".json" => "application/json",
        ".png" => "image/png",
        ".svg" => "image/svg+xml",
        ".woff2" => "font/woff2",
        ".woff" => "font/woff",
        ".ico" => "image/x-icon",
        _ => "application/octet-stream",
    };

    private void ApplyTheme()
    {
        _services.Theme = Theme.Current() == AppTheme.Dark ? "dark" : "light";
        _services.HighContrast = Theme.HighContrast();
        Theme.ApplyToWindow(Handle, Theme.Current());
        EmitTheme();
    }

    private void EmitTheme()
    {
        var theme = Theme.Current() == AppTheme.Dark ? "dark" : "light";
        var changed = theme != _services.Theme || Theme.HighContrast() != _services.HighContrast;
        _services.Theme = theme;
        _services.HighContrast = Theme.HighContrast();
        if (changed)
            _services.Emit(Ipc.Event("theme.changed",
                System.Text.Json.Nodes.JsonNode.Parse($"{{\"theme\":\"{theme}\",\"highContrast\":{_services.HighContrast.ToString().ToLowerInvariant()}}}")));
    }

    private async Task DrainJobsAsync()
    {
        if (_closing) return;
        var dones = await _services.Jobs.PollAsync(CancellationToken.None).ConfigureAwait(false);
        foreach (var evt in _services.Jobs.DrainEvents())
        {
            switch (evt)
            {
                case ExecProgress p:
                    _services.Emit(Ipc.Event("exec.progress", System.Text.Json.Nodes.JsonNode.Parse(
                        $"{{\"jobId\":\"{p.JobId}\",\"job\":\"{p.Job}\",\"key\":\"{p.Key}\",\"n\":{p.Number},\"total\":{p.Total},\"state\":\"{p.State}\",\"at\":{p.AtMs}}}")));
                    break;
                case ExecSlow s:
                    _services.Emit(Ipc.Event("exec.slow", System.Text.Json.Nodes.JsonNode.Parse(
                        $"{{\"jobId\":\"{s.JobId}\",\"afterMs\":{s.AfterMs}}}")));
                    break;
            }
        }
        foreach (var done in dones)
            _services.Emit(ExecDoneHandler.Handle(_services, done));
    }

    private void MissingRuntime()
    {
        TaskDialog.ShowDialog(new TaskDialogPage
        {
            Caption = Program.WindowTitle,
            Heading = "WebView2 Runtime is missing",
            Text = "Slate Operations needs the free Microsoft Edge WebView2 Runtime. Install it from https://go.microsoft.com/fwlink/p/?LinkId=2124703 and run setup again.",
            Buttons = { TaskDialogButton.OK },
            Icon = TaskDialogIcon.Error,
        });
        Program.RequestExit(ExitCodes.RuntimeMissing);
        Close();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (_services.Busy && !_closing)
        {
            e.Cancel = true;
            _services.Emit(Ipc.Event("app.closeRequested", new System.Text.Json.Nodes.JsonObject()));
            return;
        }
        base.OnFormClosing(e);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        _closing = true;
        _poll?.Stop();
        TryDelete(_userDataFolder);
        base.OnFormClosed(e);
    }
}
