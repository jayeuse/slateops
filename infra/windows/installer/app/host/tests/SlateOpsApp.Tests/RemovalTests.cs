namespace SlateOpsApp.Tests;

public class RemovalTests
{
    [Theory]
    [InlineData("helper_failed", true)]
    [InlineData("job_timeout", false)]
    [InlineData("engine_busy", false)]
    [InlineData("", false)]
    public void OnlyAJobThatCannotStartMeansThereIsNothingLeftToStop(string code, bool expected)
    {
        Assert.Equal(expected, RemovalFlow.NothingLeftToStop(code));
    }
}
