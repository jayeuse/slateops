// WebHost: the WebView2 window (PROTOCOL.md section 2).
// Embedded UI served from https://app.slateops.invalid/ with the strict CSP
// header on every response; DevTools, context menu, zoom, drag-drop and new
// windows off in Release; outside navigation blocked; openExternal uses the
// allow-list. The userDataFolder is fresh per process under %ProgramData% with
// an Administrators + SYSTEM ACL, deleted on exit with a stale sweep at start.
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
        services.Emit = text =>
        {
            if (_web?.CoreWebView2 is not null && !_closing)
                BeginInvoke(() => _web.CoreWebView2.PostWebMessageAsString(text));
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

    public static string BaseUserDataFolder(string programData) =>
        Path.Combine(programData, "SlateOps", "webview2");

    // Fresh per-process folder with a DACL for Administrators and SYSTEM only
    // (protected: no inherited entries; any other explicit entry removed). The
    // owner stays the creator: assigning another owner needs SeSecurityPrivilege,
    // and access is governed by the DACL.
    public static string CreateUserDataFolder(string programData, int pid)
    {
        var path = Path.Combine(BaseUserDataFolder(programData), pid.ToString());
        var info = Directory.CreateDirectory(path);
        var security = info.GetAccessControl();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        var admin = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
        var system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        var inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        security.AddAccessRule(new FileSystemAccessRule(admin, FileSystemRights.FullControl,
            inherit, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl,
            inherit, PropagationFlags.None, AccessControlType.Allow));
        foreach (FileSystemAccessRule rule in security.GetAccessRules(true, false, typeof(SecurityIdentifier)))
        {
            if (rule.IdentityReference == admin || rule.IdentityReference == system) continue;
            security.RemoveAccessRule(rule);
        }
        info.SetAccessControl(security);
        return path;
    }

    public static void SweepStaleFolders(string programData)
    {
        var baseDir = BaseUserDataFolder(programData);
        if (!Directory.Exists(baseDir)) return;
        foreach (var dir in Directory.GetDirectories(baseDir))
        {
            var name = Path.GetFileName(dir);
            if (!int.TryParse(name, out var pid) || !IsRunning(pid))
                TryDelete(dir);
        }
    }

    private static bool IsRunning(int pid)
    {
        try { using var p = System.Diagnostics.Process.GetProcessById(pid); return !p.HasExited; }
        catch { return false; }
    }

    private static void TryDelete(string dir)
    {
        try { Directory.Delete(dir, recursive: true); } catch { }
    }

    protected override async void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        var programData = _services.ProgramData;
        SweepStaleFolders(programData);
        _userDataFolder = CreateUserDataFolder(programData, Environment.ProcessId);
        try
        {
            _env = await CoreWebView2Environment.CreateAsync(userDataFolder: _userDataFolder);
        }
        catch
        {
            MissingRuntime();
            return;
        }
        _web = new WebView2 { Dock = DockStyle.Fill };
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
        core.NewWindowRequested += (_, args) => args.Handled = true;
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
            var reply = "";
            _ = Task.Run(() =>
            {
                reply = _dispatcher.Dispatch(args.WebMessageAsJson);
                BeginInvoke(() => core.PostWebMessageAsString(reply));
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
        try
        {
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = $"\"{url}\"",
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
