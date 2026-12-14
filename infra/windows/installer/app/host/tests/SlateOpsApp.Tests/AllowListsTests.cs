// Allow-list tests (A-HOST-2): every helper.run and exec.start call refuses
// names and arguments outside the allow-lists, with one test per refusal code.
using SlateOpsApp;

public sealed class AllowListsTests
{
    [Fact]
    public void HelperActionsMatchSetupHelperValidateSet()
    {
        // setup-helper.ps1 lines 19-25: 50 actions.
        Assert.Equal(50, AllowLists.HelperActions.Count);
        foreach (var action in new[] { "state-check", "check", "recheck", "service", "job", "job-result",
            "drives", "drive-check", "prepare-backup", "printers", "data-check", "name-check",
            "uninstall-info", "uninstall-stop", "uninstall-data", "remove-windows", "kept-read",
            "restore-kept", "kept-status", "kept-return", "kept-done", "engine-status", "repair",
            "start-with-windows-on", "start-with-windows-off" })
            Assert.Contains(action, AllowLists.HelperActions);
    }

    [Fact]
    public void ExecAllowListsMatchExecPs1()
    {
        Assert.Equal(17, AllowLists.EngineJobs.Count);
        Assert.Equal(7, AllowLists.WindowsJobs.Count);
        Assert.Equal(5, AllowLists.PipeInputJobs.Count);
        Assert.Equal(4, AllowLists.PipeOutputJobs.Count);
        Assert.Equal(new[] { "admin-password", "export-trust", "install", "log-bundle", "new-recovery-key",
            "prefetch", "prepare", "prepare-uninstall", "receive", "restore", "set-backup-target",
            "set-email", "smtp-test", "start", "status", "stop", "update" },
            AllowLists.EngineJobs.OrderBy(j => j, StringComparer.Ordinal).ToArray());
        Assert.Equal(new[] { "import-distro", "import-kept", "pipe-test", "terminate-distro",
            "unregister-distro", "wsl-facts", "wslconfig" },
            AllowLists.WindowsJobs.OrderBy(j => j, StringComparer.Ordinal).ToArray());
    }

    [Fact]
    public void RefusesUnknownHelperAction()
    {
        Assert.Equal("action_unknown",
            AllowLists.RefuseHelperCall("shell", new Dictionary<string, string?>()));
    }

    [Fact]
    public void RefusesUnknownArgumentName()
    {
        Assert.Equal("argument_invalid",
            AllowLists.RefuseHelperCall("check", new Dictionary<string, string?> { ["command"] = "x" }));
    }

    [Fact]
    public void RefusesBadDomainDriveLabel()
    {
        Assert.Equal("argument_invalid", AllowLists.RefuseHelperCall("provider-detect",
            new Dictionary<string, string?> { ["domain"] = "../../x" }));
        Assert.Null(AllowLists.RefuseHelperCall("provider-detect",
            new Dictionary<string, string?> { ["domain"] = "office-pc.local" }));
        Assert.Equal("argument_invalid", AllowLists.RefuseHelperCall("drive-check",
            new Dictionary<string, string?> { ["drive"] = "C" }));
        Assert.Null(AllowLists.RefuseHelperCall("drive-check",
            new Dictionary<string, string?> { ["drive"] = "D:" }));
        Assert.Equal("argument_invalid", AllowLists.RefuseHelperCall("name-check",
            new Dictionary<string, string?> { ["label"] = "-bad-" }));
        Assert.Null(AllowLists.RefuseHelperCall("name-check",
            new Dictionary<string, string?> { ["label"] = "office-pc" }));
    }

    [Fact]
    public void RefusesBadRunIdRequestIdStage()
    {
        Assert.Equal("argument_invalid", AllowLists.RefuseHelperCall("job",
            new Dictionary<string, string?> { ["requestId"] = "not-a-guid", ["job"] = "status" }));
        Assert.Null(AllowLists.RefuseHelperCall("job",
            new Dictionary<string, string?> { ["requestId"] = "0b9a1c64-6c2e-4f55-9b1e-2f0d3c7a8e11", ["job"] = "status" }));
        Assert.Equal("argument_invalid", AllowLists.RefuseHelperCall("save-progress",
            new Dictionary<string, string?> { ["stage"] = "installing" }));
        Assert.Null(AllowLists.RefuseHelperCall("save-progress",
            new Dictionary<string, string?> { ["stage"] = "feature_restart", ["setupPath"] = @"D:\s.exe" }));
        Assert.Matches(AllowLists.RunIdPattern, "install-20261117T032000Z-abc123");
        Assert.DoesNotMatch(AllowLists.RunIdPattern, "check-20261117T032000Z-abc123");
    }

    [Fact]
    public void RefusesUnknownExecJob()
    {
        Assert.Equal("job_unknown", AllowLists.RefuseExecStart("shell"));
        Assert.Equal("job_unknown", AllowLists.RefuseExecStart("STATUS"));
        Assert.Null(AllowLists.RefuseExecStart("status"));
        Assert.Null(AllowLists.RefuseExecStart("wslconfig"));
    }

    [Fact]
    public void OpenSettingsPagesAreFixedTargets()
    {
        // D19: the S02 fix links open fixed ms-settings:/control.exe targets;
        // anything else is refused before any process starts.
        Assert.Equal("ms-settings:windowsupdate",
            AllowLists.OpenSettingsPages["windowsupdate"].Arguments);
        Assert.Equal("ms-settings:storagesense",
            AllowLists.OpenSettingsPages["storagesense"].Arguments);
        Assert.Equal("ms-settings:dateandtime",
            AllowLists.OpenSettingsPages["dateandtime"].Arguments);
        var bitlocker = AllowLists.OpenSettingsPages["bitlocker"];
        Assert.EndsWith("control.exe", bitlocker.File, StringComparison.OrdinalIgnoreCase);
        Assert.Equal("/name Microsoft.BitLockerDriveEncryption", bitlocker.Arguments);
        Assert.False(AllowLists.OpenSettingsPages.ContainsKey("control-panel"));
        Assert.False(AllowLists.OpenSettingsPages.ContainsKey("ms-settings:windowsupdate"));
    }

    [Fact]
    public void DataRootValidatesLikeAPath()
    {
        Assert.Null(AllowLists.RefuseHelperCall("prepare-data",
            new Dictionary<string, string?> { ["dataRoot"] = @"D:\SlateOps", ["label"] = "test-org" }));
        Assert.Equal("argument_invalid", AllowLists.RefuseHelperCall("prepare-data",
            new Dictionary<string, string?> { ["dataRoot"] = "D:\\x\\", ["label"] = "test-org" }));
    }
}
