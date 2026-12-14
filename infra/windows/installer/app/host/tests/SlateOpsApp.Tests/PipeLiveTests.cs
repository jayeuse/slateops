// Pipe live test: a real named-pipe handshake between SecretPipe.Session
// (server) and a fake engine client, with the §4 name, SDDL shape and frame.
// Runs on Windows only, needs no elevation and no real WebView2 window.
using System.IO.Pipes;
using SlateOpsApp;

public sealed class PipeLiveTests
{
    [Fact]
    public void RejectsEmptySidAndBadRequestId()
    {
        var badSid = SecretPipe.Open(Guid.NewGuid().ToString("D"), "");
        Assert.True(badSid.IsInvalid);
        var badId = SecretPipe.Open("not-a-guid",
            System.Security.Principal.WindowsIdentity.GetCurrent().User?.Value ?? "");
        Assert.True(badId.IsInvalid);
    }

    [Fact]
    public async Task RoundtripWithFakeClient()
    {
        var sid = System.Security.Principal.WindowsIdentity.GetCurrent().User?.Value ?? "";
        Assert.NotEqual("", sid);
        var requestId = Guid.NewGuid().ToString("D");
        // Owner override: a non-elevated test token cannot assign owner
        // Administrators (ERROR_INVALID_OWNER); the app runs elevated and uses BA.
        using var handle = SecretPipe.Open(requestId, sid, sid);
        Assert.False(handle.IsInvalid);

        using var session = new SecretPipe.Session(
            handle, SecretPipe.Frame(System.Text.Encoding.UTF8.GetBytes("""{"a":1}""")), expectOutput: true);
        string? read = null;
        var clientTask = Task.Run(() =>
        {
            using var client = new NamedPipeClientStream(".", SecretPipe.PipeName(requestId).Replace(@"\\.\pipe\", ""),
                PipeDirection.InOut, PipeOptions.Asynchronous);
            client.Connect(10000);
            var header = new byte[8];
            var got = 0;
            while (got < 8) got += client.Read(header, got, 8 - got);
            Assert.True(SecretPipe.TryParseFrameLength(header, out var size));
            var body = new byte[size];
            got = 0;
            while (got < size) got += client.Read(body, got, size - got);
            read = System.Text.Encoding.UTF8.GetString(body);
            var output = SecretPipe.Frame(System.Text.Encoding.UTF8.GetBytes("""{"code":"ok"}"""));
            client.Write(output, 0, output.Length);
            client.Flush();
        });

        var deadline = DateTime.UtcNow.AddSeconds(15);
        string output = "";
        while (DateTime.UtcNow < deadline)
        {
            session.Poll();
            output = session.OutputText();
            if (output != "") break;
            await Task.Delay(50);
        }
        await clientTask;
        Assert.Equal("""{"a":1}""", read);
        Assert.Equal("""{"code":"ok"}""", output);
    }

    [Fact]
    public void SecondOpenFailsFirstInstance()
    {
        var sid = System.Security.Principal.WindowsIdentity.GetCurrent().User?.Value ?? "";
        var requestId = Guid.NewGuid().ToString("D");
        using var first = SecretPipe.Open(requestId, sid, sid);
        Assert.False(first.IsInvalid);
        using var second = SecretPipe.Open(requestId, sid, sid);
        // FILE_FLAG_FIRST_PIPE_INSTANCE: the second open of the same name fails.
        Assert.True(second.IsInvalid);
    }
}
