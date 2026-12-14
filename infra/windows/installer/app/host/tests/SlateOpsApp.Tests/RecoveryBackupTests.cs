// F8: the recovery key never goes on the backup drive. The host reads the
// backup drive from install state (state\windows-changes.json, written by
// Initialize-BackupFolder), which the UI does not send.
public sealed class RecoveryBackupTests
{
    [Fact]
    public void ReadsTheBackupDriveFromInstallState()
    {
        var programData = Path.Combine(Path.GetTempPath(), $"slateops-pd-{Guid.NewGuid():N}");
        var state = Path.Combine(programData, "SlateOps", "state");
        Directory.CreateDirectory(state);
        try
        {
            File.WriteAllText(Path.Combine(state, "windows-changes.json"),
                """{"backup_folder":"F:\\SlateOps-backups"}""");
            Assert.Equal("F:", SlateOpsApp.InstallState.BackupDriveFor(programData));
        }
        finally
        {
            try { Directory.Delete(programData, recursive: true); } catch { }
        }
    }

    [Fact]
    public void MissingStateMeansNoKnownBackupDrive()
    {
        var programData = Path.Combine(Path.GetTempPath(), $"slateops-pd-{Guid.NewGuid():N}");
        Assert.Equal("", SlateOpsApp.InstallState.BackupDriveFor(programData));
    }

    [Fact]
    public void SaveRefusesTheStateBackupDrive()
    {
        var programData = Path.Combine(Path.GetTempPath(), $"slateops-pd-{Guid.NewGuid():N}");
        var state = Path.Combine(programData, "SlateOps", "state");
        Directory.CreateDirectory(state);
        try
        {
            File.WriteAllText(Path.Combine(state, "windows-changes.json"),
                """{"backup_folder":"Z:\\SlateOps-backups"}""");
            var services = new SlateOpsApp.HostServices();
            services.Log = new SlateOpsApp.HostLog(null);
            services.Secrets = new SlateOpsApp.SecretStore();
            services.ProgramData = programData;
            services.RecoveryKey.Set("AAAA-BBBB-CCCC-DDDD-EEEE-FFFF");
            var dispatcher = new SlateOpsApp.Dispatcher();
            SlateOpsApp.IpcMethods.RegisterAll(dispatcher, services);
            var reply = dispatcher.Dispatch(
                """{"v":1,"id":"1","type":"call","method":"recovery.save","params":{"drive":"Z:"}}""");
            Assert.Contains("s14_backup_drive", reply, StringComparison.Ordinal);
        }
        finally
        {
            try { Directory.Delete(programData, recursive: true); } catch { }
        }
    }
}
