// IPC envelope tests (PROTOCOL.md section 3).
using System.Text.Json.Nodes;
using SlateOpsApp;

public sealed class IpcTests
{
    private static Dispatcher DispatcherWithEcho()
    {
        var dispatcher = new Dispatcher();
        dispatcher.Register("app.setBusy", _ => (true, new JsonObject(), null));
        return dispatcher;
    }

    [Fact]
    public void ResultEnvelopeShape()
    {
        var text = Ipc.Result("1", new JsonObject { ["a"] = 1 });
        var json = JsonNode.Parse(text)!.AsObject();
        Assert.Equal(1, json["v"]!.GetValue<int>());
        Assert.Equal("1", json["id"]!.GetValue<string>());
        Assert.Equal("result", json["type"]!.GetValue<string>());
        Assert.True(json["ok"]!.GetValue<bool>());
    }

    [Fact]
    public void FailureEnvelopeHasCodeOnly()
    {
        var text = Ipc.Failure("1", "method_unknown", "The host does not know this call.");
        var json = JsonNode.Parse(text)!.AsObject();
        Assert.False(json["ok"]!.GetValue<bool>());
        Assert.Equal("method_unknown", json["error"]!["code"]!.GetValue<string>());
        Assert.DoesNotContain("stack", text, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void UnknownMethodGivesMethodUnknown()
    {
        var reply = DispatcherWithEcho().Dispatch(
            """{"v":1,"id":"7","type":"call","method":"nope","params":{}}""");
        var json = JsonNode.Parse(reply)!.AsObject();
        Assert.Equal("method_unknown", json["error"]!["code"]!.GetValue<string>());
        Assert.Equal("7", json["id"]!.GetValue<string>());
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("""{"v":2,"id":"1","type":"call","method":"x","params":{}}""")]
    [InlineData("""{"v":1,"id":"1","type":"event","method":"x"}""")]
    [InlineData("""{"v":1,"type":"call","method":"x"}""")]
    [InlineData("""{"v":1,"id":"","type":"call","method":"x"}""")]
    [InlineData("""{"v":1,"id":"1","type":"call","method":"x","params":[]}""")]
    public void MalformedCallsGiveParamsInvalid(string text)
    {
        var reply = DispatcherWithEcho().Dispatch(text);
        Assert.Contains("params_invalid", reply, StringComparison.Ordinal);
    }

    [Fact]
    public void HandlerThrowingNeverLeaksInternals()
    {
        var dispatcher = new Dispatcher();
        dispatcher.Register("boom", _ => throw new InvalidOperationException(@"C:\secret\path leak"));
        var reply = dispatcher.Dispatch("""{"v":1,"id":"9","type":"call","method":"boom"}""");
        Assert.DoesNotContain(@"C:\secret", reply, StringComparison.Ordinal);
        Assert.DoesNotContain("InvalidOperationException", reply, StringComparison.Ordinal);
        Assert.DoesNotContain("at ", reply, StringComparison.Ordinal);
    }

    [Fact]
    public void EventEnvelopeShape()
    {
        var text = Ipc.Event("theme.changed", new JsonObject { ["theme"] = "dark" });
        var json = JsonNode.Parse(text)!.AsObject();
        Assert.Equal(1, json["v"]!.GetValue<int>());
        Assert.Equal("event", json["type"]!.GetValue<string>());
        Assert.Equal("theme.changed", json["event"]!.GetValue<string>());
    }
}
