// Progress parser tests: the strict engine line, helper keys, and the
// last-complete-line rule (Wizard.iss:2046-2093, SelfTest SelfProgressLines).
using SlateOpsApp;

public sealed class ProgressTests
{
    [Fact]
    public void ParsesEngineLine()
    {
        Assert.True(Progress.TryParse("progress install 8/13 provision start", false, out var parsed));
        Assert.NotNull(parsed);
        Assert.Equal(new ProgressLine("install", "provision", 8, 13, "start"), parsed);
    }

    [Fact]
    public void HelperKeysMayHoldDigits()
    {
        Assert.True(Progress.TryParse("progress check 12/30 c12 start", true, out _));
        Assert.False(Progress.TryParse("progress check 12/30 c12 start", false, out _));
    }

    [Theory]
    [InlineData("progress install 8/13 provision  start")] // double space
    [InlineData("progress install 8/13 provision")] // missing state
    [InlineData("progress install 8/13 provision begin")] // bad state
    [InlineData("progress install 8/x provision start")] // bad total
    [InlineData("progress install /13 provision start")] // missing number
    [InlineData("progress Install 8/13 provision start")] // upper-case job
    [InlineData("progress install 8/13 my-key start")] // hyphen in key
    [InlineData("progress install 8/13 provision start ")] // trailing extra
    [InlineData("progress install 8/13 provision start extra")] // extras rejected
    [InlineData("status install 8/13 provision start")] // wrong head
    [InlineData("")] // empty
    public void RejectsBadLines(string line)
    {
        Assert.False(Progress.TryParse(line, false, out _));
        Assert.False(Progress.TryParse(line, true, out _));
    }

    [Fact]
    public void LastCompleteLineWinsPartialWritesIgnored()
    {
        var text = "progress install 1/13 release start\nprogress install 2/13 release done\nprogress install 3/13 fold";
        var parsed = Progress.ReadLast(text, false, null);
        Assert.Equal(new ProgressLine("install", "release", 2, 13, "done"), parsed);
    }

    [Fact]
    public void KeepsPreviousWhenNothingMatches()
    {
        var keep = new ProgressLine("install", "release", 2, 13, "done");
        Assert.Equal(keep, Progress.ReadLast("noise\n", false, keep));
    }

    [Fact]
    public void CarriageReturnsStripped()
    {
        var parsed = Progress.ReadLast("progress install 1/2 folders start\r\n", false, null);
        Assert.Equal(new ProgressLine("install", "folders", 1, 2, "start"), parsed);
    }
}
