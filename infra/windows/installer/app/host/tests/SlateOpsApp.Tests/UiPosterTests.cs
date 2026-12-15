namespace SlateOpsApp.Tests;

public class UiPosterTests
{
    // The target getter stands in for WebView2.CoreWebView2: it throws
    // unless it runs inside the marshalled action (the UI thread).
    [Fact]
    public async Task TargetIsReadOnlyInsideTheMarshalledAction()
    {
        var onUi = false;
        var queue = new List<Action>();
        var posted = new List<string>();
        var poster = new UiPoster(
            marshal: action => { lock (queue) queue.Add(action); },
            closing: () => false,
            target: () =>
            {
                if (!onUi) throw new InvalidOperationException("CoreWebView2 can only be accessed from the UI thread.");
                return text => posted.Add(text);
            });

        await Task.Run(() => poster.Post("{\"event\":\"flow.done\"}"));

        Assert.Empty(posted);
        onUi = true;
        foreach (var action in queue) action();
        Assert.Equal(new[] { "{\"event\":\"flow.done\"}" }, posted);
    }

    [Fact]
    public void NothingIsPostedOnceClosing()
    {
        var closing = false;
        var queue = new List<Action>();
        var posted = new List<string>();
        var poster = new UiPoster(a => queue.Add(a), () => closing, () => text => posted.Add(text));
        poster.Post("a");
        closing = true;
        poster.Post("b");
        foreach (var action in queue) action();
        Assert.Empty(posted);
    }

    [Fact]
    public void ANotYetCreatedWindowDoesNotThrow()
    {
        var poster = new UiPoster(
            _ => throw new InvalidOperationException("Invoke or BeginInvoke cannot be called before the handle exists."),
            () => false,
            () => null);
        poster.Post("a");
    }
}
