namespace SlateOpsApp.Tests;

public class InstallMemoryTests
{
    [Fact]
    public void FinishedStepsAreRememberedForTheSameFolderAndName()
    {
        var memory = new InstallMemory();
        memory.Begin(@"D:\SlateOps", "test-org");
        memory.Mark("service");
        memory.VhdGb = 45;
        memory.Begin(@"d:\slateops", "test-org");
        Assert.True(memory.IsDone("service"));
        Assert.Equal(45, memory.VhdGb);
    }

    [Fact]
    public void AnotherFolderOrNameForgetsThem()
    {
        var memory = new InstallMemory();
        memory.Begin(@"D:\SlateOps", "test-org");
        memory.Mark("service");
        memory.Begin(@"E:\SlateOps", "test-org");
        Assert.False(memory.IsDone("service"));
        memory.Mark("service");
        memory.Begin(@"E:\SlateOps", "other-org");
        Assert.False(memory.IsDone("service"));
    }

    [Fact]
    public void ResetForgetsEverything()
    {
        var memory = new InstallMemory();
        memory.Begin(@"D:\SlateOps", "test-org");
        memory.Mark("boot");
        memory.VhdGb = 45;
        memory.Reset();
        memory.Begin(@"D:\SlateOps", "test-org");
        Assert.False(memory.IsDone("boot"));
        Assert.Equal(0, memory.VhdGb);
    }
}
