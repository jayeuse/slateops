// UiPoster: sends one host->UI message. Flows, exec jobs and the theme emit
// from thread-pool threads, but WebView2 (including reading CoreWebView2)
// works only on the UI thread. So the target is read inside the marshalled
// action, never on the calling thread.
namespace SlateOpsApp;

internal sealed class UiPoster
{
    private readonly Action<Action> _marshal;
    private readonly Func<bool> _closing;
    private readonly Func<Action<string>?> _target;

    public UiPoster(Action<Action> marshal, Func<bool> closing, Func<Action<string>?> target)
    {
        _marshal = marshal;
        _closing = closing;
        _target = target;
    }

    public void Post(string text)
    {
        if (_closing()) return;
        try
        {
            _marshal(() =>
            {
                if (_closing()) return;
                _target()?.Invoke(text);
            });
        }
        catch (InvalidOperationException) { }
    }
}
