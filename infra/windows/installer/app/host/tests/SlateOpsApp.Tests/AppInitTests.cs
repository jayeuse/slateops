// AppInit tests: version from scripts\version.json (I-INIT-1), the routing
// table of spec 3.2 against the committed ipc/app.init fixtures (I-INIT-2),
// the M01/M05 handoff with a routed runId prefix and one global mutex
// (I-INIT-3), and the unsafe-state window with no state-root writes (I-INIT-4).
using System.Text.Json;
using System.Text.Json.Nodes;
using SlateOpsApp;

public sealed class AppInitTests : IDisposable
{
    private static readonly Func<int> RealOsBuild = AppInitBuilder.OsBuildNumber;
    private readonly List<string> _tempDirs = new();

    public AppInitTests()
    {
        AppInitBuilder.OsBuildNumber = () => 26100;
    }

    public void Dispose()
    {
        AppInitBuilder.OsBuildNumber = RealOsBuild;
        foreach (var dir in _tempDirs)
            try { Directory.Delete(dir, recursive: true); } catch { }
    }

    // -- version -----------------------------------------------------------

    [Fact]
    public void VersionComesFromVersionJson()
    {
        // I-INIT-1: given scripts\version.json {"version":"1.2.3", ...},
        // VersionFiles reports 1.2.3.
        var scripts = NewScriptsDir("""
            {"schema_version":1,"version":"1.2.3","wsl_version":"2.5.4.0","wsl_msi_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","linux_image_sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}
            """);
        var versions = VersionFiles.Read(scripts);
        Assert.Equal("1.2.3", versions.Version);
        Assert.Equal("2.5.4.0", versions.WslVersion);
    }

    [Fact]
    public void VersionFileWithoutWslVersionGivesEmptyWslVersion()
    {
        // I-INIT-1 pins version; wsl_version stays unset rather than invented.
        var scripts = NewScriptsDir("""{"schema_version":1,"version":"1.2.3"}""");
        var versions = VersionFiles.Read(scripts);
        Assert.Equal("1.2.3", versions.Version);
        Assert.Equal("", versions.WslVersion);
    }

    [Fact]
    public void MissingOrBadVersionFileThrows()
    {
        var missing = NewTempDir();
        Assert.Throws<VersionInvalidException>(() => VersionFiles.Read(missing));
        var bad = NewScriptsDir("""{"schema_version":1,"version":"not-a-version"}""");
        Assert.Throws<VersionInvalidException>(() => VersionFiles.Read(bad));
    }

    // -- init payload equals the fixtures ----------------------------------

    public static IEnumerable<object[]> InitCases()
    {
        // state-check fixture, CLI mode, services installedVersion, host label, init fixture.
        yield return new object[] { "absent.s01", "setup", "", "", "setup-s01" };
        yield return new object[] { "safe.s01", "setup", "", "", "setup-s01" };
        yield return new object[] { "safe.s01-cleanup", "setup", "", "", "setup-s01-cleanup" };
        yield return new object[] { "safe.s02-welcome-back", "setup", "", "", "setup-s02-welcome-back" };
        yield return new object[] { "safe.s06-s07", "setup", "", "test-org", "setup-resume-s07" };
        yield return new object[] { "safe.s06-s14", "setup", "", "test-org", "setup-resume-s14" };
        yield return new object[] { "safe.m01", "setup", "1.2.3", "test-org", "maintenance-m01" };
        yield return new object[] { "safe.m01", "maintenance", "1.2.3", "test-org", "maintenance-m01" };
        yield return new object[] { "safe.m05", "setup", "", "test-org", "update-m05" };
        yield return new object[] { "safe.s01", "uninstall", "1.2.3", "test-org", "uninstall-u01" };
        yield return new object[] { "safe.s01", "maintenance", "", "", "maintenance-not-installed" };
        yield return new object[] { "unsafe_owner", "setup", "", "", "setup-unsafe" };
    }

    [Theory]
    [MemberData(nameof(InitCases))]
    public void InitEqualsFixtureForStateCheckReply(
        string stateCheck, string cliMode, string installedVersion, string label, string expected)
    {
        // I-INIT-2: AppInitBuilder output for the matching state-check reply
        // equals the committed ipc/app.init fixture.
        var services = NewServices(cliMode, RunIdFor(expected), installedVersion, label);
        var reply = File.ReadAllText(Path.Combine(ContractDir(), "helper", "state-check", stateCheck + ".json"));
        var actual = Assert.IsType<JsonObject>(AppInitBuilder.Build(services, reply));
        var wanted = JsonNode.Parse(
            File.ReadAllText(Path.Combine(ContractDir(), "ipc", "app.init", expected + ".json"))).AsObject();
        wanted.Remove("$source");
        Assert.Equal(Canon(wanted), Canon(actual));
    }

    [Fact]
    public void InitHasNoResumeKey()
    {
        // PROTOCOL v2 10.1: --resume and init.resume are removed.
        var services = NewServices("setup", "install-20261214T000000Z-aaaa01", "", "");
        var reply = File.ReadAllText(Path.Combine(ContractDir(), "helper", "state-check", "safe.s01.json"));
        var actual = Assert.IsType<JsonObject>(AppInitBuilder.Build(services, reply));
        Assert.False(actual.ContainsKey("resume"));
    }

    [Fact]
    public void InstalledVersionReadsTheUninstallKey()
    {
        // Spec 3.1: entry.installed wins, else the registered DisplayVersion.
        var registry = new MemoryRegistryStore();
        Assert.Equal("", InstallState.InstalledVersion(registry));
        registry.WriteKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SlateOps",
            new Dictionary<string, object> { ["DisplayVersion"] = "1.2.3" });
        Assert.Equal("1.2.3", InstallState.InstalledVersion(registry));
    }

    [Fact]
    public void ProgramUnreadableOpensS01WithUnsafeCode()
    {
        // Spec 3.2: setup with S01 program_unreadable stops on s01.
        var route = AppRouting.Route(AppMode.Setup, "safe",
            JsonNode.Parse("""{"screen":"S01","next":"","program_unreadable":true}""")!.AsObject());
        Assert.Equal(AppMode.Setup, route.Mode);
        Assert.Equal("s01", route.Entry["screen"]!.GetValue<string>());
        Assert.Equal("program_unreadable", route.Entry["unsafeCode"]!.GetValue<string>());
    }

    // -- routing ------------------------------------------------------------

    [Fact]
    public void SetupHandoffToMaintenanceAndUpdate()
    {
        // I-INIT-3: M01 in setup mode becomes maintenance, M05 becomes update.
        var m01 = AppRouting.Route(AppMode.Setup, "safe",
            JsonNode.Parse("""{"screen":"M01","next":"","installed":"1.0.1"}""")!.AsObject());
        Assert.Equal(AppMode.Maintenance, m01.Mode);
        Assert.Equal("m01", m01.Entry["screen"]!.GetValue<string>());
        var m05 = AppRouting.Route(AppMode.Setup, "safe",
            JsonNode.Parse("""{"screen":"M05","next":"","installed":"1.0.1"}""")!.AsObject());
        Assert.Equal(AppMode.Update, m05.Mode);
        Assert.Equal("m05", m05.Entry["screen"]!.GetValue<string>());
    }

    [Theory]
    [InlineData(AppMode.Setup, "install-")]
    [InlineData(AppMode.Update, "update-")]
    [InlineData(AppMode.Maintenance, "maintenance-")]
    [InlineData(AppMode.Uninstall, "uninstall-")]
    public void RunIdPrefixMatchesTheRoutedMode(AppMode mode, string prefix)
    {
        // Spec 3.2: the final runId is minted with the routed prefix.
        Assert.StartsWith(prefix, Program.NewRunId(mode), StringComparison.Ordinal);
    }

    [Fact]
    public void SingleMutexCoversAllModes()
    {
        // I-INIT-3: one global mutex, so setup plus a Start-menu M01 never run
        // two Exec clients against one request slot.
        Assert.Equal(@"Local\SlateOpsApp", SingleInstance.MutexName(AppMode.Setup));
        Assert.Equal(SingleInstance.MutexName(AppMode.Setup), SingleInstance.MutexName(AppMode.Update));
        Assert.Equal(SingleInstance.MutexName(AppMode.Setup), SingleInstance.MutexName(AppMode.Maintenance));
        Assert.Equal(SingleInstance.MutexName(AppMode.Setup), SingleInstance.MutexName(AppMode.Uninstall));
    }

    // -- unsafe state --------------------------------------------------------

    [Fact]
    public void UnsafeStateOpensS01WithUnsafeCode()
    {
        // I-INIT-4: the window opens on s01 with the reason.
        var route = AppRouting.Route(AppMode.Setup, "unsafe_owner", null);
        Assert.Equal(AppMode.Setup, route.Mode);
        Assert.Equal("s01", route.Entry["screen"]!.GetValue<string>());
        Assert.Equal("unsafe_owner", route.Entry["unsafeCode"]!.GetValue<string>());
    }

    [Fact]
    public void UnsafeStateWritesNothingUnderTheStateRoot()
    {
        // I-INIT-4: while the state folder is unsafe the log holds its lines
        // in memory instead of writing under %ProgramData%\SlateOps.
        var programData = NewTempDir();
        var log = new HostLog(HostLog.LogPath(programData));
        log.NoteHelperResult("state-check", "unsafe_owner", timedOut: false);
        log.Append("INFO", "unsafe state seen");
        Assert.False(Directory.Exists(Path.Combine(programData, "SlateOps")));
    }

    [Fact]
    public void AppCloseExits4WhenUnsafe()
    {
        // Spec 3.1: the unsafe window opens, and app.close then exits 4.
        var unsafeServices = new HostServices { Mode = AppMode.Setup };
        unsafeServices.Entry = AppRouting.Route(AppMode.Setup, "unsafe_owner", null).Entry;
        Assert.Equal(ExitCodes.StateUnsafe, AppInitBuilder.CloseExitCode(unsafeServices, 0));
        var safeServices = new HostServices { Mode = AppMode.Setup };
        safeServices.Entry = AppRouting.Route(AppMode.Setup, "safe",
            JsonNode.Parse("""{"screen":"S01","next":""}""")!.AsObject()).Entry;
        Assert.Equal(0, AppInitBuilder.CloseExitCode(safeServices, 0));
    }

    // -- helpers -------------------------------------------------------------

    private HostServices NewServices(string cliMode, string runId, string installedVersion, string label)
    {
        var programData = NewTempDir();
        if (label != "")
        {
            var state = Path.Combine(programData, "SlateOps", "state");
            Directory.CreateDirectory(state);
            File.WriteAllText(Path.Combine(state, "install.json"),
                """{"schema_version":1,"data_root":"E:\\SlateOps","vhd_size_gb":100,"host_label":"test-org"}""");
        }
        var mode = cliMode switch
        {
            "setup" => AppMode.Setup,
            "update" => AppMode.Update,
            "maintenance" => AppMode.Maintenance,
            _ => AppMode.Uninstall,
        };
        return new HostServices
        {
            Mode = mode,
            RunId = runId,
            ScriptsDir = SharedScriptsDir(),
            ProgramData = programData,
            Theme = "light",
            HighContrast = false,
            DpiScale = 1.0,
            InstalledVersion = installedVersion,
            DevBuild = false,
        };
    }

    private string? _sharedScriptsDir;

    private string SharedScriptsDir()
    {
        _sharedScriptsDir ??= NewScriptsDir("""
            {"schema_version":1,"version":"1.2.3","wsl_version":"2.5.4.0","wsl_msi_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","linux_image_sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}
            """);
        return _sharedScriptsDir;
    }

    private string NewScriptsDir(string versionJson)
    {
        var dir = NewTempDir();
        File.WriteAllText(Path.Combine(dir, "version.json"), versionJson);
        return dir;
    }

    private string NewTempDir()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"slateops-appinit-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        _tempDirs.Add(dir);
        return dir;
    }

    private static string RunIdFor(string expected) => expected switch
    {
        "maintenance-m01" => "maintenance-20261214T000000Z-bbbb02",
        "maintenance-not-installed" => "maintenance-20261214T000000Z-bbbb02",
        "update-m05" => "update-20261214T000000Z-cccc03",
        "uninstall-u01" => "uninstall-20261214T000000Z-dddd04",
        _ => "install-20261214T000000Z-aaaa01",
    };

    internal static string ContractDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null)
        {
            var candidate = Path.Combine(dir.FullName, "infra", "windows", "installer", "app", "contract");
            if (Directory.Exists(candidate))
                return candidate;
            dir = dir.Parent;
        }
        throw new InvalidOperationException("contract dir not found");
    }

    internal static string Canon(JsonNode? node) => node switch
    {
        JsonObject o => "{" + string.Join(",", o
            .OrderBy(kv => kv.Key, StringComparer.Ordinal)
            .Select(kv => JsonSerializer.Serialize(kv.Key) + ":" + Canon(kv.Value))) + "}",
        JsonArray a => "[" + string.Join(",", a.Select(Canon)) + "]",
        JsonValue v => v.ToJsonString(),
        null => "null",
        _ => throw new InvalidOperationException("unexpected JSON node"),
    };
}
