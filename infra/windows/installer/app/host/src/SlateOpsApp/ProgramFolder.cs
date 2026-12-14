// ProgramFolder: install into %ProgramFiles%\Slate Operations with the
// PROTOCOL 10.3 ACL, legacy Inno cleanup, and uninstall self-delete (spec 6).
// Every external root is injectable so unit tests use temp folders and a fake
// registry wrapper and never touch the real HKLM or Program Files.
namespace SlateOpsApp;

using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using Microsoft.Win32;

public interface IRegistryStore
{
    void WriteKey(string path, IDictionary<string, object> values);
    void DeleteKeyTree(string path);
    bool KeyExists(string path);
    string? GetString(string path, string name);
}

public sealed class MemoryRegistryStore : IRegistryStore
{
    private readonly Dictionary<string, Dictionary<string, object>> _keys = new(StringComparer.OrdinalIgnoreCase);

    public void WriteKey(string path, IDictionary<string, object> values) =>
        _keys[path] = new Dictionary<string, object>(values, StringComparer.OrdinalIgnoreCase);

    public void DeleteKeyTree(string path) => _keys.Remove(path);

    public bool KeyExists(string path) => _keys.ContainsKey(path);

    public string? GetString(string path, string name) =>
        _keys.TryGetValue(path, out var values) && values.TryGetValue(name, out var value)
            ? value as string
            : null;

    internal IReadOnlyDictionary<string, object>? Raw(string path) =>
        _keys.TryGetValue(path, out var values) ? values : null;
}

[SupportedOSPlatform("windows")]
public sealed class WindowsRegistryStore : IRegistryStore
{
    public void WriteKey(string path, IDictionary<string, object> values)
    {
        using var key = Registry.LocalMachine.CreateSubKey(path, writable: true)
            ?? throw new InvalidOperationException("Cannot open the uninstall key.");
        foreach (var (name, value) in values)
            key.SetValue(name, value, value is int ? RegistryValueKind.DWord : RegistryValueKind.String);
    }

    public void DeleteKeyTree(string path) =>
        Registry.LocalMachine.DeleteSubKeyTree(path, throwOnMissingSubKey: false);

    public bool KeyExists(string path)
    {
        using var key = Registry.LocalMachine.OpenSubKey(path, writable: false);
        return key is not null;
    }

    public string? GetString(string path, string name)
    {
        using var key = Registry.LocalMachine.OpenSubKey(path, writable: false);
        return key?.GetValue(name) as string;
    }
}

public interface IAclPolicy
{
    void Protect(string path);
    void ProtectAdminOnly(string path);
}

[SupportedOSPlatform("windows")]
public sealed class WindowsAclPolicy : IAclPolicy
{
    public void Protect(string path) => Apply(path, adminOnly: false);

    public void ProtectAdminOnly(string path) => Apply(path, adminOnly: true);

    private static void Apply(string path, bool adminOnly)
    {
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        var admin = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
        var system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        security.AddAccessRule(new FileSystemAccessRule(admin,
            FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
            PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(system,
            FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
            PropagationFlags.None, AccessControlType.Allow));
        if (!adminOnly)
        {
            var users = new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null);
            security.AddAccessRule(new FileSystemAccessRule(users,
                FileSystemRights.ReadAndExecute, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                PropagationFlags.None, AccessControlType.Allow));
        }
        var info = new DirectoryInfo(path);
        if (!info.Exists)
            info.Create(security);
        else
            info.SetAccessControl(security);
    }
}

public interface IProcessLauncher
{
    void Start(string exe, string arguments);
}

public sealed class WindowsProcessLauncher : IProcessLauncher
{
    public void Start(string exe, string arguments) =>
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
        {
            FileName = exe,
            Arguments = arguments,
            UseShellExecute = false,
        });
}

public interface IProgramFolder
{
    string Path { get; }
    Task<string> InstallAsync(string stageDir, string version, string runId, CancellationToken ct);
    Task RemoveLegacyInnoAsync(CancellationToken ct);
    Task RemoveAsync(CancellationToken ct);
}

public sealed class ProgramFolder : IProgramFolder
{
    public const string ProductFolderName = "Slate Operations";
    public const string LegacyUninstallKeyPath =
        @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{8B0C1D7E-3F4A-4E52-9A61-5C2D7B9E0F13}_is1";
    public const string SettingsShortcutName = "Slate Operations settings";
    public const string ReportShortcutName = "Slate Operations - Save report";

    public static string DefaultPath => System.IO.Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), ProductFolderName);

    private static readonly string[] RequiredFiles =
    {
        "SlateOpsApp.exe",
        "version.json",
    };

    private static readonly string[] OptionalFiles =
    {
        "THIRD-PARTY-NOTICES.txt",
        "SOURCE-OFFER.txt",
    };

    private readonly string _target;
    private readonly IRegistryStore _registry;
    private readonly IAclPolicy _acl;
    private readonly IProcessLauncher _processes;
    private readonly Func<string, bool> _isReparsePoint;
    private readonly Action<string> _scheduleDeleteOnReboot;
    private readonly IRegistration _registration;
    private readonly string _programsDir;
    private readonly string _tempRoot;
    private readonly Func<string?> _processPath;
    private readonly Action<string, string> _copyFile;

    public ProgramFolder(
        string? targetPath = null,
        IRegistryStore? registry = null,
        IAclPolicy? acl = null,
        IProcessLauncher? processes = null,
        Func<string, bool>? isReparsePoint = null,
        Action<string>? scheduleDeleteOnReboot = null,
        IRegistration? registration = null,
        string? programsDir = null,
        string? tempRoot = null,
        Func<string?>? processPath = null,
        Action<string, string>? copyFile = null)
    {
        _target = targetPath ?? DefaultPath;
        _registry = registry ?? new WindowsRegistryStore();
        _acl = acl ?? new WindowsAclPolicy();
        _processes = processes ?? new WindowsProcessLauncher();
        _isReparsePoint = isReparsePoint ?? DefaultIsReparsePoint;
        _scheduleDeleteOnReboot = scheduleDeleteOnReboot ?? DefaultScheduleDeleteOnReboot;
        _registration = registration ?? new RegistrationApplier();
        _programsDir = programsDir ?? Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms);
        _tempRoot = tempRoot ?? System.IO.Path.GetTempPath();
        _processPath = processPath ?? (() => Environment.ProcessPath);
        _copyFile = copyFile ?? ((src, dst) => File.Copy(src, dst, overwrite: true));
    }

    public string Path => _target;

    // Spec 6.2: copy the 6.1 tree into target.new-<runId> with a protected
    // DACL, verify SHA-256, then swap it into place. The old folder stays
    // until the swap succeeds ("complete install or nothing", DEC-0041).
    public async Task<string> InstallAsync(string stageDir, string version, string runId, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(stageDir))
            throw new ArgumentException("A stage folder is required.", nameof(stageDir));
        if (_isReparsePoint(_target) || _isReparsePoint(ProgramFilesFolder()))
            throw new InvalidOperationException("The program folder or its root is a reparse point.");
        var staged = VersionFiles.Read(System.IO.Path.Combine(stageDir, "scripts"));
        if (!string.Equals(staged.Version, version, StringComparison.Ordinal))
            throw new InvalidOperationException("The staged build is not the requested version.");
        var newDir = _target + ".new-" + runId;
        if (Directory.Exists(newDir))
            Directory.Delete(newDir, recursive: true);
        Directory.CreateDirectory(newDir);
        try
        {
            _acl.Protect(newDir);
            await CopyTreeAsync(stageDir, newDir, ct).ConfigureAwait(false);
            var runDir = System.IO.Path.Combine(newDir, "run");
            Directory.CreateDirectory(runDir);
            _acl.ProtectAdminOnly(runDir);
            if (Directory.Exists(_target))
            {
                var oldDir = _target + ".old-" + runId;
                if (Directory.Exists(oldDir))
                    Directory.Delete(oldDir, recursive: true);
                Directory.Move(_target, oldDir);
                try
                {
                    Directory.Move(newDir, _target);
                }
                catch
                {
                    // Best effort: put the old folder back, then report.
                    try { Directory.Move(oldDir, _target); } catch { }
                    throw;
                }
                RemoveOldFolders();
            }
            else
            {
                Directory.Move(newDir, _target);
            }
        }
        catch
        {
            try { if (Directory.Exists(newDir)) Directory.Delete(newDir, recursive: true); } catch { }
            throw;
        }
        return _target;
    }

    // Spec 6.4: remove the legacy Inno record and files after the new key is
    // written. Never starts unins000.exe: it would run the uninstall helpers
    // and remove data. This method never touches the process launcher.
    public Task RemoveLegacyInnoAsync(CancellationToken ct)
    {
        _registry.DeleteKeyTree(LegacyUninstallKeyPath);
        foreach (var name in new[] { "unins000.exe", "unins000.dat", "unins000.msg", "SlateOpsSettings.exe" })
            TryDelete(System.IO.Path.Combine(_target, name));
        TryDelete(System.IO.Path.Combine(_programsDir, ReportShortcutName + ".lnk"));
        return Task.CompletedTask;
    }

    // Spec 6.3/5.8 step 4d: remove the program folder, the registration and
    // the shortcuts. Runs from the protected temp copy (see Program startup);
    // the copy's own folder is scheduled for reboot delete.
    public Task RemoveAsync(CancellationToken ct)
    {
        _registration.Apply("uninstall", _target, "", "");
        try
        {
            if (Directory.Exists(_target))
                Directory.Delete(_target, recursive: true);
        }
        catch (Exception ex)
        {
            throw new InvalidOperationException("The program folder could not be removed.", ex);
        }
        var exe = _processPath();
        var ownDir = string.IsNullOrEmpty(exe) ? "" : System.IO.Path.GetDirectoryName(exe) ?? "";
        if (ownDir != "" && IsUnderTempRoot(exe, _tempRoot))
            _scheduleDeleteOnReboot(ownDir);
        return Task.CompletedTask;
    }

    // Spec 6.3: stage the running build into a protected temp copy and return
    // its folder. The caller relaunches --mode=uninstall --from-copy from it.
    public string StageUninstallCopy()
    {
        var exe = _processPath();
        var source = string.IsNullOrEmpty(exe) ? "" : System.IO.Path.GetDirectoryName(exe) ?? "";
        if (source == "" || !File.Exists(System.IO.Path.Combine(source, "SlateOpsApp.exe")))
            throw new InvalidOperationException("The running program folder is unknown.");
        var copy = System.IO.Path.Combine(
            _tempRoot, "SlateOps-uninstall-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(copy);
        _acl.ProtectAdminOnly(copy);
        CopyIfPresent(System.IO.Path.Combine(source, "SlateOpsApp.exe"),
            System.IO.Path.Combine(copy, "SlateOpsApp.exe"), required: true);
        CopyIfPresent(System.IO.Path.Combine(source, "version.json"),
            System.IO.Path.Combine(copy, "version.json"), required: false);
        CopyDir(System.IO.Path.Combine(source, "scripts"), System.IO.Path.Combine(copy, "scripts"), required: true);
        foreach (var name in OptionalFiles)
            CopyIfPresent(System.IO.Path.Combine(source, name),
                System.IO.Path.Combine(copy, name), required: false);
        return copy;
    }

    // Spec 6.3: relaunch the staged copy for the uninstall flow.
    public void RelaunchForUninstall(string copyDir) => _processes.Start(
        System.IO.Path.Combine(copyDir, "SlateOpsApp.exe"), "--mode=uninstall --from-copy");

    // The --from-copy guard (spec 6.3): accepted only under the system temp
    // root with the protected DACL.
    public bool IsFromCopy(string? processPath) =>
        IsUnderTempRoot(processPath, _tempRoot)
        && HasProtectedAdminDacl(System.IO.Path.GetDirectoryName(processPath ?? "") ?? "");

    public static bool IsUnderTempRoot(string? processPath, string? tempRoot)
    {
        if (string.IsNullOrEmpty(processPath) || string.IsNullOrEmpty(tempRoot))
            return false;
        string full, root;
        try
        {
            full = System.IO.Path.GetFullPath(processPath);
            root = System.IO.Path.GetFullPath(tempRoot).TrimEnd(
                System.IO.Path.DirectorySeparatorChar, System.IO.Path.AltDirectorySeparatorChar)
                + System.IO.Path.DirectorySeparatorChar;
        }
        catch { return false; }
        return full.StartsWith(root, StringComparison.OrdinalIgnoreCase);
    }

    public static bool HasProtectedAdminDacl(string dir)
    {
        try
        {
            var security = new DirectoryInfo(dir).GetAccessControl();
            if (!security.AreAccessRulesProtected)
                return false;
            var admin = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null).Value;
            var system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null).Value;
            var count = 0;
            foreach (FileSystemAccessRule rule in security.GetAccessRules(includeExplicit: true, includeInherited: false, typeof(SecurityIdentifier)))
            {
                var sid = rule.IdentityReference.Value;
                if (rule.AccessControlType != AccessControlType.Allow)
                    return false;
                if (sid != admin && sid != system)
                    return false;
                count++;
            }
            return count > 0;
        }
        catch { return false; }
    }

    private async Task CopyTreeAsync(string stageDir, string newDir, CancellationToken ct)
    {
        foreach (var name in RequiredFiles)
        {
            var src = System.IO.Path.Combine(stageDir, name == "version.json"
                ? System.IO.Path.Combine("scripts", "version.json")
                : name);
            var dst = System.IO.Path.Combine(newDir, name);
            CopyVerified(src, dst);
        }
        CopyVerifiedDir(System.IO.Path.Combine(stageDir, "scripts"), System.IO.Path.Combine(newDir, "scripts"));
        foreach (var name in OptionalFiles)
            CopyIfPresent(System.IO.Path.Combine(stageDir, name),
                System.IO.Path.Combine(newDir, name), required: false);
        await Task.CompletedTask.ConfigureAwait(false);
        ct.ThrowIfCancellationRequested();
    }

    private void CopyVerifiedDir(string srcDir, string dstDir)
    {
        if (!Directory.Exists(srcDir))
            throw new InvalidOperationException($"The staged folder misses {srcDir}.");
        foreach (var src in Directory.GetFiles(srcDir, "*", SearchOption.AllDirectories))
        {
            var rel = System.IO.Path.GetRelativePath(srcDir, src);
            var dst = System.IO.Path.Combine(dstDir, rel);
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(dst)!);
            CopyVerified(src, dst);
        }
    }

    private void CopyVerified(string src, string dst)
    {
        if (!File.Exists(src))
            throw new InvalidOperationException($"The staged folder misses {src}.");
        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(dst)!);
        _copyFile(src, dst);
        if (!HashesEqual(src, dst))
            throw new InvalidOperationException($"The staged file {src} failed its SHA-256 check.");
    }

    private void CopyIfPresent(string src, string dst, bool required)
    {
        if (!File.Exists(src))
        {
            if (required)
                throw new InvalidOperationException($"The staged folder misses {src}.");
            return;
        }
        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(dst)!);
        _copyFile(src, dst);
    }

    private void CopyDir(string srcDir, string dstDir, bool required)
    {
        if (!Directory.Exists(srcDir))
        {
            if (required)
                throw new InvalidOperationException($"The staged folder misses {srcDir}.");
            return;
        }
        foreach (var src in Directory.GetFiles(srcDir, "*", SearchOption.AllDirectories))
        {
            var dst = System.IO.Path.Combine(dstDir, System.IO.Path.GetRelativePath(srcDir, src));
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(dst)!);
            _copyFile(src, dst);
        }
    }

    private void RemoveOldFolders()
    {
        var parent = System.IO.Path.GetDirectoryName(_target.TrimEnd(
            System.IO.Path.DirectorySeparatorChar, System.IO.Path.AltDirectorySeparatorChar));
        if (parent is null || !Directory.Exists(parent))
            return;
        var prefix = System.IO.Path.GetFileName(_target) + ".old-";
        foreach (var dir in Directory.GetDirectories(parent, prefix + "*"))
        {
            try { Directory.Delete(dir, recursive: true); }
            catch { _scheduleDeleteOnReboot(dir); }
        }
    }

    private static bool HashesEqual(string first, string second)
    {
        using var sha = SHA256.Create();
        using var a = File.OpenRead(first);
        using var b = File.OpenRead(second);
        return CryptographicOperations.FixedTimeEquals(sha.ComputeHash(a), sha.ComputeHash(b));
    }

    private static string ProgramFilesFolder()
    {
        try { return Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles); }
        catch { return ""; }
    }

    private static bool DefaultIsReparsePoint(string path)
    {
        try
        {
            if (!Directory.Exists(path) && !File.Exists(path))
                return false;
            return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;
        }
        catch { return false; }
    }

    private static void DefaultScheduleDeleteOnReboot(string path)
    {
        try { MoveFileEx(path, null, DelayUntilReboot); } catch { }
    }

    private const int DelayUntilReboot = 0x4;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool MoveFileEx(string existingFile, string? newFile, int flags);

    private static void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); }
        catch { }
    }
}
