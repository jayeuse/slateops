// Test doubles for the A2-owned program-folder and registration ports.
// Same shapes, recording behavior (brief: fakes of IProgramFolder and
// IRegistration under test-only names until A2's files land).
namespace SlateOpsApp.Tests;

using SlateOpsApp;

internal sealed class FakeProgramFolder : IProgramFolder
{
    public string Path { get; set; } = "";
    public List<(string StageDir, string Version, string RunId)> Installed { get; } = new();
    public int LegacyRemoved;
    public int Removed;
    public Func<string, string, string, string>? OnInstall;

    public Task<string> InstallAsync(string stageDir, string version, string runId, CancellationToken ct)
    {
        Installed.Add((stageDir, version, runId));
        if (OnInstall is not null) return Task.FromResult(OnInstall(stageDir, version, runId));
        return Task.FromResult(Path);
    }

    public Task RemoveLegacyInnoAsync(CancellationToken ct)
    {
        LegacyRemoved++;
        return Task.CompletedTask;
    }

    public Task RemoveAsync(CancellationToken ct)
    {
        Removed++;
        return Task.CompletedTask;
    }
}

internal sealed class FakeRegistration : IRegistration
{
    public List<(string Phase, string ProgramFolder, string Version, string Label)> Applied { get; } = new();

    public void Apply(string phase, string programFolder, string version, string label) =>
        Applied.Add((phase, programFolder, version, label));
}
