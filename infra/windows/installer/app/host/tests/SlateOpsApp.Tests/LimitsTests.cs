// Limits tests: every constant matches PROTOCOL.md section 7.
using SlateOpsApp;

public sealed class LimitsTests
{
    [Fact]
    public void HelperLimits()
    {
        Assert.Equal(600000, Limits.HelperLimitMs);
        Assert.Equal(300000, Limits.CheckLimitMs);
        Assert.Equal(60000, Limits.DataCheckMs);
        Assert.Equal(30000, Limits.NameCheckMs);
        Assert.Equal(1800000, Limits.DataLimitMs);
        Assert.Equal(600000, Limits.InstallStepMs);
        Assert.Equal(15000, Limits.JobAskMs);
        Assert.Equal(120000, Limits.JobAnswerMs);
        Assert.Equal(120000, Limits.SubmitLimitMs);
        Assert.Equal(1800000, Limits.WslLimitMs);
        Assert.Equal(30000, Limits.UpdateWaitMs);
    }

    [Fact]
    public void JobLimits()
    {
        Assert.Equal(45, Limits.InstallJobMinutes);
        Assert.Equal(60, Limits.UpdateJobMinutes);
        Assert.Equal(300, Limits.RestoreMinutes);
        Assert.Equal(10, Limits.ReceiveBusyTries);
        Assert.Equal(3, Limits.MsiBusyTries);
        Assert.Equal(60, Limits.MsiBusyWaitSec);
    }

    [Fact]
    public void UninstallLimits()
    {
        Assert.Equal(60, Limits.UShortSec);
        Assert.Equal(720, Limits.UStopSec);
        Assert.Equal(660, Limits.UDataSec);
        Assert.Equal(180, Limits.UWindowsSec);
        Assert.Equal(300, Limits.UReportSec);
    }

    [Fact]
    public void ExecCaps()
    {
        Assert.Equal(1048576, Limits.PipeOutputCap);
        Assert.Equal(60000, Limits.PipeTimeoutMs);
        Assert.Equal(65536, Limits.InputLimit);
        Assert.Equal(4096, Limits.ReceiveRequestLimit);
        Assert.Equal(67108864L, Limits.StdoutCap);
        Assert.Equal(1048576L, Limits.StderrCap);
    }

    [Fact]
    public void DefaultsFollowThePascalLimits()
    {
        Assert.Equal(60000, Limits.HelperLimitFor("data-check"));
        Assert.Equal(30000, Limits.HelperLimitFor("name-check"));
        Assert.Equal(600000, Limits.HelperLimitFor("check"));
        Assert.Equal(45, Limits.JobMinutesFor("install"));
        Assert.Equal(60, Limits.JobMinutesFor("update"));
        Assert.Equal(300, Limits.JobMinutesFor("restore"));
    }
}
