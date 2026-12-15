// IpcMethods: the typed contracts behind every PROTOCOL.md section 5 method.
// Unknown methods -> method_unknown, malformed params -> params_invalid, and
// the UI never receives a stack trace, an outside path, or a secret.
namespace SlateOpsApp;

using System.Text.Json.Nodes;

// HostServices stays internal (implementer B's member types are internal).
// AppInitBuilder (public class, internal members below) is callable from the
// same assembly with the mandated names and shapes.
internal sealed class HostServices
{
    public AppMode Mode;
    public bool Resume;
    // Implementer A (host foundation): the version default and the fields
    // below are additive. Version and WslVersion come from
    // scripts\version.json at runtime (no constant); OsBuild is pinned by
    // tests. ProgramFolder/Registration carry the spec 6 implementations.
    public string Version = "";
    public string WslVersion = "";
    public int OsBuild;
    public bool UnsafeState;
    public IProgramFolder? ProgramFolder;
    public IRegistration? Registration;
    public string RunId = "";
    public string ScriptsDir = "";
    public string AppDir = "";
    public string RunDir = "";
    public string HelperRoot = "";
    public string SetupPath = "";
    public string PowerShell = "";
    public string ServiceSid = "";
    public string SvcOutDir = "";
    public string ProgramData = "";
    public bool DevBuild;
    public string Theme = "light";
    public bool HighContrast;
    public double DpiScale = 1.0;
    public string InstalledVersion = "";
    public JsonObject? Entry;
    public bool Busy;
    // Implementer B (flows): the raw state-check reply for app.init
    // (AppInitBuilder.Build; Program.cs stashes it at startup), the S02 lid
    // choice (C22, host-held for windows-steps), whether S05 ran this run
    // (the -Prepared mark), and the single-write-flow gate.
    public string StateCheckJson = "";
    public bool LidHeld;
    public bool PreparedThisRun;
    public FlowGate FlowGate = new();
    public InstallMemory InstallDone = new();
    public SecretStore Secrets = new();
    public RecoveryKeyStore RecoveryKey = new();
    public HostLog Log = new(null);
    public IHelperInvoker Helper = null!;
    public ExecJobManager Jobs = null!;
    public Func<string, string> Emit = _ => "";
}

internal static class IpcMethods
{
    public static void RegisterAll(Dispatcher dispatcher, HostServices s)
    {
        dispatcher.Register("app.init", _ => AppInit(s));
        dispatcher.Register("app.openExternal", p => OpenExternal(p));
        dispatcher.Register("app.openSettings", p => OpenSettings(p));
        dispatcher.Register("app.notices", _ => AppNotices(s));
        dispatcher.Register("app.close", p => AppClose(p, s));
        dispatcher.Register("app.setBusy", p => SetBusy(p, s));
#if DEBUG
        // Release builds remove the raw helpers from the UI surface (spec
        // 4.1, Q3): the UI drives flows and queries; raw calls stay for dev.
        dispatcher.Register("helper.run", p => HelperRun(p, s));
        dispatcher.Register("helper.runLong", p => HelperRunLong(p, s));
        dispatcher.Register("exec.start", p => ExecStart(p, s));
#endif
        dispatcher.Register("exec.cancel", p => ExecCancel(p, s));
        dispatcher.Register("secret.set", p => SecretSet(p, s));
        dispatcher.Register("secret.clear", p => SecretClear(p, s));
        dispatcher.Register("secret.has", p => SecretHas(p, s));
        dispatcher.Register("recovery.get", _ => RecoveryGet(s));
        dispatcher.Register("recovery.save", p => RecoverySave(p, s));
        dispatcher.Register("recovery.print", p => RecoveryPrint(p, s));
        dispatcher.Register("recovery.discard", _ => RecoveryDiscard(s));
        dispatcher.Register("recovery.listUsb", _ => RecoveryListUsb());
        dispatcher.Register("dialog.pickFolder", p => PickFolder(p));
        dispatcher.Register("dialog.saveFile", p => SaveFile(p));
        dispatcher.Register("registration.apply", p => RegistrationApply(p, s));
        dispatcher.Register("resume.register", p => ResumeRegister(p, s));
        dispatcher.Register("resume.clear", _ => ResumeClear(s));
        dispatcher.Register("log.append", p => LogAppend(p, s));
        dispatcher.Register("flow.start", p => FlowHost.Start(s, p));
        dispatcher.Register("flow.cancel", p => FlowHost.Cancel(s, p));
        dispatcher.Register("query.drives", _ => QueryHelper(s, "drives", new Dictionary<string, string?>(), Limits.HelperLimitMs));
        dispatcher.Register("query.keptRead", p => QueryKeptRead(s, p));
        dispatcher.Register("query.dataCheck", p => QueryDataCheck(s, p));
        dispatcher.Register("query.nameCheck", p => QueryNameCheck(s, p));
        dispatcher.Register("query.driveCheck", p => QueryDriveCheck(s, p));
        dispatcher.Register("query.providerDetect", p => QueryProviderDetect(s, p));
        dispatcher.Register("query.uninstallInfo", _ => QueryHelper(s, "uninstall-info", new Dictionary<string, string?>(), Limits.UShortSec * 1000));
        dispatcher.Register("query.securityCode", _ => QueryHelper(s, "security-code", new Dictionary<string, string?>(), Limits.HelperLimitMs));
    }

    private static (bool, JsonNode?, IpcError?) Ok(JsonNode value) => (true, value, null);
    private static (bool, JsonNode?, IpcError?) Fail(string code, string message) => (false, null, new IpcError(code, message));

    private static string? Req(JsonObject? p, string name)
    {
        var v = p?[name];
        return v is null ? null : v.GetValue<string>();
    }

    // app.init: the host-built payload (spec 3.1). Once Program.cs stashes the
    // raw state-check reply on HostServices.StateCheckJson, the value comes
    // from AppInitBuilder.Build; until then the parsed entry fills the legacy
    // shape so the window still opens.
    private static (bool, JsonNode?, IpcError?) AppInit(HostServices s)
    {
        if (s.StateCheckJson != "")
        {
            var built = AppInitBuilder.Build(s, s.StateCheckJson);
            return Ok((JsonObject)built);
        }
        return Ok(LegacyAppInit(s));
    }

    private static JsonObject LegacyAppInit(HostServices s)
    {
        var value = new JsonObject
        {
            ["mode"] = s.Mode.ToString().ToLowerInvariant(),
            ["version"] = s.Version,
            ["runId"] = s.RunId,
            ["theme"] = s.Theme,
            ["highContrast"] = s.HighContrast,
            ["dpiScale"] = s.DpiScale,
            ["osBuild"] = Environment.OSVersion.Version.Build,
            ["locale"] = "en",
            ["devBuild"] = s.DevBuild,
        };
        if (s.InstalledVersion != "") value["installedVersion"] = s.InstalledVersion;
        if (s.Entry is not null) value["entry"] = s.Entry.DeepClone();
        return value;
    }

    private static (bool, JsonNode?, IpcError?) OpenExternal(JsonObject? p)
    {
        var url = Req(p, "url");
        var args = url is null ? null : ExternalNav.SafeArguments(url);
        if (args is null)
            return Fail("params_invalid", "The address is not on the allow-list.");
        try
        {
            // As the original user: Explorer de-elevates the browser start.
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = args,
                UseShellExecute = false,
            });
        }
        catch { return Fail("failed", "The address did not open."); }
        return Ok(new JsonObject());
    }

    // app.openSettings: the S02 fix links (spec 5.1; Wizard.iss:3097-3108).
    // Fixed targets only; ms-settings: pages go through Explorer so the
    // Settings app starts as the original user, like app.openExternal.
    private static (bool, JsonNode?, IpcError?) OpenSettings(JsonObject? p)
    {
        var page = Req(p, "page");
        if (page is null || !AllowLists.OpenSettingsPages.TryGetValue(page, out var target))
            return Fail("params_invalid", "A settings page is required.");
        try
        {
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
            {
                FileName = target.File,
                Arguments = target.Arguments,
                UseShellExecute = false,
            });
        }
        catch { return Fail("failed", "The settings page did not open."); }
        return Ok(new JsonObject());
    }

    // app.notices: the S04 third-party texts, read from the app folder
    // (spec 3.1). The stub stages both files next to the exe.
    private static (bool, JsonNode?, IpcError?) AppNotices(HostServices s)
    {
        Notices.Texts texts;
        try { texts = Notices.Read(s.AppDir); }
        catch { return Fail("failed", "The notices are missing."); }
        return Ok(new JsonObject
        {
            ["thirdParty"] = texts.ThirdParty,
            ["sourceOffer"] = texts.SourceOffer,
        });
    }

    private static (bool, JsonNode?, IpcError?) AppClose(JsonObject? p, HostServices s)
    {
        var node = p?["exitCode"];
        if (node is null) return Fail("params_invalid", "An exit code of 0 to 4 is required.");
        int code;
        try { code = node.GetValue<int>(); } catch { return Fail("params_invalid", "An exit code of 0 to 4 is required."); }
        if (code is < 0 or > 4) return Fail("params_invalid", "An exit code of 0 to 4 is required.");
        // An unsafe state folder closes with exit 4 (spec 3.1, I-INIT-4).
        Program.RequestExit(AppInitBuilder.CloseExitCode(s, code));
        return Ok(new JsonObject());
    }

    private static (bool, JsonNode?, IpcError?) SetBusy(JsonObject? p, HostServices s)
    {
        var node = p?["busy"];
        if (node is null) return Fail("params_invalid", "A busy flag is required.");
        bool busy;
        try { busy = node.GetValue<bool>(); } catch { return Fail("params_invalid", "A busy flag is required."); }
        s.Busy = busy;
        return Ok(new JsonObject());
    }

    private static (bool, JsonNode?, IpcError?) HelperRun(JsonObject? p, HostServices s)
    {
        var action = Req(p, "action");
        if (action is null) return Fail("params_invalid", "An action is required.");
        var args = new Dictionary<string, string?>(StringComparer.Ordinal);
        if (p?["args"] is JsonObject ao)
            foreach (var kv in ao)
                args[kv.Key] = kv.Value?.GetValue<string>();
        int limitMs = Limits.HelperLimitFor(action);
        var limitNode = p?["limitMs"];
        if (limitNode is not null)
        {
            try { limitMs = limitNode.GetValue<int>(); } catch { return Fail("params_invalid", "A number limit is required."); }
            if (limitMs <= 0 || limitMs > Limits.HelperLimitMs) return Fail("params_invalid", "The limit is outside the allowed range.");
        }
        var runId = s.RunId;
        Directory.CreateDirectory(s.RunDir);
        var outFile = HostPaths.OutFileFor(s.RunDir, "helper", Guid.NewGuid().ToString("N"));
        var extra = HelperExtra(action, args);
        if (extra is null) return Fail("params_invalid", "An argument is outside the allow-list.");
        var refusal = HelperRunner.Validate(action, runId, outFile, args, s.HelperRoot);
        if (refusal is not null) return Fail(RefusalCode(refusal), "The helper call was refused.");
        var result = s.Helper.RunAsync(action, runId, outFile, extra, args, limitMs, null, CancellationToken.None).GetAwaiter().GetResult();
        if (result.TimedOut) return Fail("helper_timeout", "The helper did not answer in its time.");
        if (result.Code == "") return Fail("helper_failed", "The helper gave no result.");
        JsonNode? fields;
        try { fields = JsonNode.Parse(result.Raw) as JsonObject; }
        catch { fields = null; }
        if (fields is null) return Fail("helper_failed", "The helper gave no result.");
        return Ok(fields);
    }

    // Maps one action to its setup-helper.ps1 extra arguments (same names), one
    // argv entry per token (S5: no manual quoting). The UI maps string args
    // only: switches and file args are host-built (HelperRunner.BuildExtra).
    internal static List<string>? HelperExtra(string action, IReadOnlyDictionary<string, string?> args) =>
        HelperRunner.BuildExtra(args);

    private static (bool, JsonNode?, IpcError?) HelperRunLong(JsonObject? p, HostServices s)
    {
        var action = Req(p, "action");
        if (action is null) return Fail("params_invalid", "An action is required.");
        if (!AllowLists.HelperActions.Contains(action))
            return Fail("action_unknown", "The helper does not have this action.");
        var jobId = Guid.NewGuid().ToString("D");
        var args = new Dictionary<string, string?>(StringComparer.Ordinal);
        if (p?["args"] is JsonObject ao)
            foreach (var kv in ao)
                args[kv.Key] = kv.Value?.GetValue<string>();
        int limitMs = Limits.HelperLimitFor(action);
        var limitNode = p?["limitMs"];
        if (limitNode is not null)
        {
            try { limitMs = limitNode.GetValue<int>(); } catch { return Fail("params_invalid", "A number limit is required."); }
            if (limitMs <= 0 || limitMs > Limits.HelperLimitMs) return Fail("params_invalid", "The limit is outside the allowed range.");
        }
        var extra = HelperExtra(action, args);
        if (extra is null) return Fail("params_invalid", "An argument is outside the allow-list.");
        var refusal = HelperRunner.Validate(action, s.RunId, HostPaths.OutFileFor(s.RunDir, "helper", "probe"), args, s.HelperRoot);
        if (refusal is not null) return Fail(RefusalCode(refusal), "The helper call was refused.");
        var runDir = s.RunDir;
        var runId = s.RunId;
        // Runs on the caller's thread pool; completion surfaces as helper.done.
        _ = Task.Run(async () =>
        {
            var outFile = HostPaths.OutFileFor(runDir, "helper", jobId);
            var result = await s.Helper.RunAsync(action, runId, outFile, extra, args, limitMs, null, CancellationToken.None);
            var data = new JsonObject { ["jobId"] = jobId, ["ok"] = result.Code != "" && !result.TimedOut, ["code"] = result.Code };
            s.Emit(Ipc.Event("helper.done", data));
        });
        return Ok(new JsonObject { ["jobId"] = jobId });
    }

    private static (bool, JsonNode?, IpcError?) ExecStart(JsonObject? p, HostServices s)
    {
        var job = Req(p, "job");
        if (job is null) return Fail("params_invalid", "A job is required.");
        var secrets = new List<string>();
        if (p?["secrets"] is JsonArray arr)
        {
            foreach (var item in arr)
            {
                string name;
                try { name = item!.GetValue<string>(); } catch { return Fail("params_invalid", "Secret names must be text."); }
                if (!SecretNames.IsKnown(name)) return Fail("params_invalid", "An unknown secret was named.");
                secrets.Add(name);
            }
        }
        int limitMinutes = Limits.JobMinutesFor(job);
        var limitNode = p?["limitMinutes"];
        if (limitNode is not null)
        {
            try { limitMinutes = limitNode.GetValue<int>(); } catch { return Fail("params_invalid", "A number limit is required."); }
            if (limitMinutes <= 0 || limitMinutes > 300) return Fail("params_invalid", "The limit is outside the allowed range.");
        }
        var task = s.Jobs.StartAsync(job, p?["input"] as JsonObject, secrets,
            name => TakeSecretText(s, name), limitMinutes, CancellationToken.None).GetAwaiter().GetResult();
        if (task.Immediate is not null)
            return Fail(task.Immediate.Code == "job_unknown" ? "job_unknown" : "params_invalid",
                task.Immediate.Code == "job_unknown" ? "The job is not allow-listed." : "The job call was refused.");
        return Ok(new JsonObject { ["jobId"] = task.JobId, ["requestId"] = task.RequestId });
    }

    private static (bool, JsonNode?, IpcError?) ExecCancel(JsonObject? p, HostServices s)
    {
        var jobId = Req(p, "jobId");
        if (jobId is null) return Fail("params_invalid", "A job ID is required.");
        s.Jobs.Cancel(jobId);
        return Ok(new JsonObject());
    }

    private static string? TakeSecretText(HostServices s, string name)
    {
        var bytes = s.Secrets.Take(name);
        if (bytes is null) return null;
        try
        {
            var text = System.Text.Encoding.UTF8.GetString(bytes);
            // S6: the redaction entry leaves with the secret.
            s.Log.UnregisterSecret(text);
            return text;
        }
        finally { Array.Clear(bytes, 0, bytes.Length); }
    }

    // Drops the log redaction entry for a still-held secret, if any.
    private static void UnregisterHeldSecret(HostServices s, string name)
    {
        var bytes = s.Secrets.PeekCopy(name);
        if (bytes is null) return;
        try { s.Log.UnregisterSecret(System.Text.Encoding.UTF8.GetString(bytes)); }
        finally { Array.Clear(bytes, 0, bytes.Length); }
    }

    private static (bool, JsonNode?, IpcError?) SecretSet(JsonObject? p, HostServices s)
    {
        var name = Req(p, "name");
        var value = Req(p, "value");
        if (name is null || value is null || !SecretNames.IsKnown(name))
            return Fail("params_invalid", "A known secret name and a value are required.");
        if (name == SecretNames.AdminPassword)
        {
            var problem = Validators.PasswordProblem(value);
            if (problem != "") return Fail("password_invalid", "The password does not meet the rule.");
        }
        else if (value == "")
        {
            return Fail("params_invalid", "A value is required.");
        }
        // An overwritten secret must not linger in the redaction list (S6).
        UnregisterHeldSecret(s, name);
        s.Secrets.Set(name, value);
        s.Log.RegisterSecret(value);
        return Ok(new JsonObject());
    }

    private static (bool, JsonNode?, IpcError?) SecretClear(JsonObject? p, HostServices s)
    {
        var name = p?["name"]?.GetValue<string?>();
        if (name is not null && !SecretNames.IsKnown(name))
            return Fail("params_invalid", "An unknown secret was named.");
        if (name is null)
        {
            UnregisterHeldSecret(s, SecretNames.AdminPassword);
            UnregisterHeldSecret(s, SecretNames.SmtpPassword);
        }
        else UnregisterHeldSecret(s, name);
        s.Secrets.Clear(name);
        return Ok(new JsonObject());
    }

    private static (bool, JsonNode?, IpcError?) SecretHas(JsonObject? p, HostServices s)
    {
        var name = Req(p, "name");
        if (name is null || !SecretNames.IsKnown(name))
            return Fail("params_invalid", "A known secret name is required.");
        return Ok(new JsonObject { ["set"] = s.Secrets.Has(name) });
    }

    // recovery.get: pulls the held key (spec 4.1, D12 fix). The recovery.key
    // event stays as a hint only; S14 subscribes too late to rely on it.
    private static (bool, JsonNode?, IpcError?) RecoveryGet(HostServices s)
    {
        var key = s.RecoveryKey.Peek();
        if (key is null) return Fail("recovery_key_missing", "There is no recovery key to show.");
        return Ok(new JsonObject
        {
            ["key"] = key,
            ["groups"] = RecoveryKeyStore.Group(key),
        });
    }

    private static (bool, JsonNode?, IpcError?) RecoverySave(JsonObject? p, HostServices s)
    {
        var drive = Req(p, "drive");
        if (drive is null || drive.Length != 2 || drive[1] != ':' || drive[0] < 'A' || drive[0] > 'Z')
            return Fail("params_invalid", "A drive letter is required.");
        var key = s.RecoveryKey.Peek();
        if (key is null) return Fail("recovery_key_missing", "There is no recovery key to save.");
        // The backup drive comes from install state, which the UI does not
        // send (the s14_backup_drive rule). The UI param stays as a fallback
        // for a state that predates the record.
        var backup = InstallState.BackupDriveFor(s.ProgramData);
        if (backup == "") backup = Req(p, "backupDrive") ?? "";
        if (DialogRules.IsBackupDrive(drive, backup, d => Directory.Exists(d)))
            return Fail("s14_backup_drive", "The recovery key never goes on the backup drive.");
        var removable = false;
        try
        {
            var info = new DriveInfo(drive);
            removable = info.DriveType == DriveType.Removable;
        }
        catch { }
        if (!removable) return Fail("params_invalid", "A removable drive is required.");
        var path = drive + @"\SlateOps-recovery-key.txt";
        try
        {
            var attrs = File.GetAttributes(path);
            if (DialogRules.IsReparsePoint(attrs)) return Fail("params_invalid", "The target is not a plain file.");
        }
        catch (FileNotFoundException) { }
        catch { return Fail("failed", "The key was not saved."); }
        try { File.WriteAllText(path, "Slate Operations recovery key\r\n\r\n" + key + "\r\n"); }
        catch { return Fail("failed", "The key was not saved."); }
        return Ok(new JsonObject { ["path"] = path });
    }

    private static (bool, JsonNode?, IpcError?) RecoveryPrint(JsonObject? p, HostServices s)
    {
        var key = s.RecoveryKey.Peek();
        if (key is null) return Fail("recovery_key_missing", "There is no recovery key to print.");
        var result = s.Helper.RunAsync("printers", s.RunId,
            HostPaths.OutFileFor(s.RunDir, "printers", Guid.NewGuid().ToString("N")), new List<string>(),
            new Dictionary<string, string?>(), Limits.HelperLimitMs, null, CancellationToken.None).GetAwaiter().GetResult();
        if (result.Code == "") return Fail("helper_failed", "The printer list did not arrive.");
        JsonObject? json;
        try { json = JsonNode.Parse(result.Raw) as JsonObject; }
        catch { return Fail("helper_failed", "The printer list did not arrive."); }
        var printers = Printing.ParsePrinterList(json);
        var chosen = PrinterForm.Choose(printers);
        if (chosen is null) return Fail("cancelled", "Printing was cancelled.");
        var refusal = Printing.RefuseFilePrinter(printers, chosen);
        if (refusal is not null) return Fail(refusal, "The recovery key only prints on a paper printer.");
        return Printing.PrintText(chosen, "Slate Operations recovery key", key)
            ? Ok(new JsonObject())
            : Fail("failed", "The key did not print.");
    }

    private static (bool, JsonNode?, IpcError?) RecoveryDiscard(HostServices s)
    {
        var key = s.RecoveryKey.Peek();
        s.RecoveryKey.Discard();
        // S6: the redaction entry leaves with the key.
        if (key is not null) s.Log.UnregisterSecret(key);
        return Ok(new JsonObject());
    }

    private static (bool, JsonNode?, IpcError?) RecoveryListUsb()
    {
        var drives = new JsonArray();
        foreach (var usb in UsbLister.List())
            drives.Add(new JsonObject { ["letter"] = usb.Letter, ["label"] = usb.Label });
        return Ok(new JsonObject { ["drives"] = drives });
    }

    private static (bool, JsonNode?, IpcError?) PickFolder(JsonObject? p)
    {
        var purpose = Req(p, "purpose");
        if (purpose is not ("program" or "data" or "backup"))
            return Fail("params_invalid", "A purpose of program, data or backup is required.");
        var initial = Req(p, "initial");
        var path = FileDialogs.PickFolder($"Slate Operations: {purpose} folder", initial);
        if (path is null) return Ok(new JsonObject { ["path"] = null });
        string letter = path.Length >= 2 && path[1] == ':' ? path.Substring(0, 2).ToUpperInvariant() : "";
        long free = 0;
        bool fixedDrive = false;
        string fs = "";
        try
        {
            var drive = new DriveInfo(letter == "" ? Path.GetPathRoot(path)! : letter);
            free = drive.AvailableFreeSpace;
            fixedDrive = drive.DriveType == DriveType.Fixed;
            fs = drive.DriveFormat;
        }
        catch { }
        var picked = DialogRules.FromDrive(path, letter, free, fixedDrive, fs);
        return Ok(new JsonObject
        {
            ["path"] = picked.Path,
            ["driveLetter"] = picked.DriveLetter,
            ["freeBytes"] = picked.FreeBytes,
            ["fixedNtfs"] = picked.FixedNtfs,
        });
    }

    private static (bool, JsonNode?, IpcError?) SaveFile(JsonObject? p)
    {
        var purpose = Req(p, "purpose");
        if (purpose is not ("report" or "recoveryKey"))
            return Fail("params_invalid", "A purpose of report or recoveryKey is required.");
        var name = Req(p, "suggestedName");
        if (string.IsNullOrEmpty(name) || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
            return Fail("params_invalid", "A plain file name is required.");
        var path = FileDialogs.SaveFile($"Slate Operations: save {purpose}", name, null);
        return Ok(new JsonObject { ["path"] = path });
    }

    private static (bool, JsonNode?, IpcError?) RegistrationApply(JsonObject? p, HostServices s)
    {
        var phase = Req(p, "phase");
        if (phase is not ("install" or "update" or "uninstall"))
            return Fail("params_invalid", "A phase of install, update or uninstall is required.");
        try
        {
            if (phase == "uninstall") Registration.Remove();
            else Registration.ApplyInstall(AppDir(), s.Version, s.ProgramData);
        }
        catch { return Fail("failed", "The registration did not change."); }
        return Ok(new JsonObject());
    }

    private static (bool, JsonNode?, IpcError?) ResumeRegister(JsonObject? p, HostServices s)
    {
        // The stub's own path arrives as --setup-path (PROTOCOL.md section 1):
        // the helper's Register-SetupResume needs the original setup file, and
        // the per-run stage folder is deleted on exit. The host never writes a
        // resume shortcut itself; the helper writes RunOnce and the shortcut.
        // A UI setupPath param is ignored: only the CLI flag is trusted.
        var setupPath = s.SetupPath;
        if (setupPath == "")
            return Fail("resume_path_unsafe", "The setup path is missing.");
        var outFile = HostPaths.OutFileFor(s.RunDir, "resume", Guid.NewGuid().ToString("N"));
        var args = new Dictionary<string, string?>
        {
            ["stage"] = "feature_restart",
            ["setupPath"] = setupPath,
        };
        var extra = HelperExtra("save-progress", args);
        if (extra is null) return Fail("params_invalid", "An argument is outside the allow-list.");
        var result = s.Helper.RunAsync("save-progress", s.RunId, outFile,
            extra, args, Limits.HelperLimitMs, null, CancellationToken.None).GetAwaiter().GetResult();
        if (result.TimedOut) return Fail("helper_timeout", "The resume entry was not written.");
        if (result.Code == "") return Fail("helper_failed", "The resume entry was not written.");
        if (result.Code is "resume_other_user" or "resume_path_unsafe")
            return Fail(result.Code, "The resume entry was not written.");
        return Ok(new JsonObject());
    }

    private static (bool, JsonNode?, IpcError?) ResumeClear(HostServices s)
    {
        var outFile = HostPaths.OutFileFor(s.RunDir, "resume", Guid.NewGuid().ToString("N"));
        s.Helper.RunAsync("clear-resume", s.RunId, outFile, new List<string>(),
            new Dictionary<string, string?>(), Limits.HelperLimitMs, null, CancellationToken.None).GetAwaiter().GetResult();
        Registration.RemoveResumeShortcut();
        return Ok(new JsonObject());
    }

    private static (bool, JsonNode?, IpcError?) LogAppend(JsonObject? p, HostServices s)
    {
        var level = Req(p, "level");
        var message = Req(p, "message");
        if (level is null || message is null) return Fail("params_invalid", "A level and a message are required.");
        var upper = level.ToUpperInvariant();
        if (upper is not ("INFO" or "WARN" or "ERROR")) return Fail("params_invalid", "A level of info, warn or error is required.");
        s.Log.Append(upper, message);
        return Ok(new JsonObject());
    }

    // Short read-only helper calls (spec 4.1). Each returns the helper result
    // normalized to {code, message_key, values}. The UI never supplies
    // switches or paths: string args validate against the allow-lists, and
    // flows (not the UI) build switch/file args.
    private static (bool, JsonNode?, IpcError?) QueryHelper(
        HostServices s, string action, Dictionary<string, string?> args, int limitMs)
    {
        var outFile = HostPaths.OutFileFor(s.RunDir, "query", Guid.NewGuid().ToString("N"));
        var extra = HelperRunner.BuildExtra(args);
        if (extra is null) return Fail("params_invalid", "An argument is outside the allow-list.");
        var refusal = HelperRunner.Validate(action, s.RunId, outFile, args, s.HelperRoot);
        if (refusal is not null) return Fail(RefusalCode(refusal), "The helper call was refused.");
        var result = s.Helper.RunAsync(action, s.RunId, outFile, extra, args,
            limitMs, null, CancellationToken.None).GetAwaiter().GetResult();
        if (result.TimedOut) return Fail("helper_timeout", "The helper did not answer in its time.");
        if (result.Code == "") return Fail("helper_failed", "The helper gave no result.");
        JsonObject? fields;
        try { fields = JsonNode.Parse(result.Raw) as JsonObject; }
        catch { fields = null; }
        if (fields is null) return Fail("helper_failed", "The helper gave no result.");
        fields.Remove("$source");
        return Ok(fields);
    }

    private static (bool, JsonNode?, IpcError?) QueryKeptRead(HostServices s, JsonObject? p)
    {
        var dataRoot = Req(p, "dataRoot");
        if (string.IsNullOrEmpty(dataRoot))
            return Fail("params_invalid", "A data folder is required.");
        return QueryHelper(s, "kept-read",
            new Dictionary<string, string?> { ["path"] = dataRoot }, Limits.HelperLimitMs);
    }

    private static (bool, JsonNode?, IpcError?) QueryDataCheck(HostServices s, JsonObject? p)
    {
        var dataRoot = Req(p, "dataRoot");
        if (string.IsNullOrEmpty(dataRoot))
            return Fail("params_invalid", "A data folder is required.");
        var args = new Dictionary<string, string?> { ["path"] = dataRoot };
        if (p?["useKept"]?.GetValue<bool>() == true)
            return QueryHelperWithSwitch(s, "data-check", args, new[] { HelperSwitch.UseKept }, Limits.DataCheckMs);
        return QueryHelper(s, "data-check", args, Limits.DataCheckMs);
    }

    private static (bool, JsonNode?, IpcError?) QueryHelperWithSwitch(
        HostServices s, string action, Dictionary<string, string?> args, HelperSwitch[] switches, int limitMs)
    {
        var outFile = HostPaths.OutFileFor(s.RunDir, "query", Guid.NewGuid().ToString("N"));
        var extra = HelperRunner.BuildExtra(args, switches);
        if (extra is null) return Fail("params_invalid", "An argument is outside the allow-list.");
        var refusal = HelperRunner.Validate(action, s.RunId, outFile, args, s.HelperRoot);
        if (refusal is not null) return Fail(RefusalCode(refusal), "The helper call was refused.");
        var result = s.Helper.RunAsync(action, s.RunId, outFile, extra, args,
            limitMs, null, CancellationToken.None).GetAwaiter().GetResult();
        if (result.TimedOut) return Fail("helper_timeout", "The helper did not answer in its time.");
        if (result.Code == "") return Fail("helper_failed", "The helper gave no result.");
        JsonObject? fields;
        try { fields = JsonNode.Parse(result.Raw) as JsonObject; }
        catch { fields = null; }
        if (fields is null) return Fail("helper_failed", "The helper gave no result.");
        fields.Remove("$source");
        return Ok(fields);
    }

    private static (bool, JsonNode?, IpcError?) QueryNameCheck(HostServices s, JsonObject? p)
    {
        var label = Req(p, "label");
        if (string.IsNullOrEmpty(label) || !Validators.ValidLabel(label))
            return Fail("params_invalid", "A valid short name is required.");
        return QueryHelper(s, "name-check",
            new Dictionary<string, string?> { ["label"] = label }, Limits.NameCheckMs);
    }

    private static (bool, JsonNode?, IpcError?) QueryDriveCheck(HostServices s, JsonObject? p)
    {
        var drive = Req(p, "drive");
        if (drive is null || !AllowLists.DrivePattern.IsMatch(drive))
            return Fail("params_invalid", "A drive letter is required.");
        return QueryHelper(s, "drive-check",
            new Dictionary<string, string?> { ["drive"] = drive.ToUpperInvariant() }, Limits.HelperLimitMs);
    }

    private static (bool, JsonNode?, IpcError?) QueryProviderDetect(HostServices s, JsonObject? p)
    {
        var domain = Req(p, "domain");
        if (domain is null || !AllowLists.DomainPattern.IsMatch(domain))
            return Fail("params_invalid", "A domain is required.");
        return QueryHelper(s, "provider-detect",
            new Dictionary<string, string?> { ["domain"] = domain }, Limits.HelperLimitMs);
    }

    private static string RefusalCode(string refusal) => refusal switch
    {
        "action_unknown" => "action_unknown",
        "run_id_invalid" => "run_id_invalid",
        "path_outside_root" => "path_outside_root",
        _ => "params_invalid",
    };

    private static string AppDir() =>
        Path.GetDirectoryName(Environment.ProcessPath ?? AppContext.BaseDirectory) ?? AppContext.BaseDirectory;
}
