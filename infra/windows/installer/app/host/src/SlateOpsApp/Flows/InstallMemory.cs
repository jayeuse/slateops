// InstallMemory: which install steps already finished in this setup session,
// so Try again after a failed step continues at that step instead of
// repeating the ones that cannot run twice (the service account refuses to
// be made again). A removal or a different data folder or name clears it.
namespace SlateOpsApp;

internal sealed class InstallMemory
{
    private readonly HashSet<string> _done = new(StringComparer.Ordinal);
    private string _key = "";

    public int VhdGb { get; set; }

    /// <summary>Starts a run for this data folder and name; a different one forgets the old steps.</summary>
    public void Begin(string dataRoot, string label)
    {
        var key = dataRoot.ToUpperInvariant() + "|" + label;
        if (key == _key) return;
        Reset();
        _key = key;
    }

    public bool IsDone(string step) => _done.Contains(step);

    public void Mark(string step) => _done.Add(step);

    public void Reset()
    {
        _done.Clear();
        _key = "";
        VhdGb = 0;
    }
}
