namespace SlateOpsApp.Tests;

public class PrepFailTests
{
    [Theory]
    [InlineData("account_exists", "s12_account_exists")]
    [InlineData("manifest_check_unreachable", "s12_no_internet")]
    [InlineData("something_new", "s07_start_failed")]
    public void AFailedServerStepGetsItsOwnMessage(string code, string expectedKey)
    {
        Assert.Equal(expectedKey, FlowShared.PrepFail(code, "D:\\SlateOps").TextKey);
    }
}
