// Ipc: the message envelope and dispatcher (PROTOCOL.md section 3).
// UI->host { v:1, id, type:"call", method, params } ; host->UI { v:1, id, type:"result", ok, value|error }.
// Unknown methods -> method_unknown, malformed params -> params_invalid.
// The UI never receives a stack trace, an outside path, or a secret.
namespace SlateOpsApp;

using System.Text.Json;
using System.Text.Json.Nodes;

internal sealed record IpcError(string Code, string Message);

internal static class Ipc
{
    public static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = null,
        WriteIndented = false,
    };

    public static string Result(string id, JsonNode? value) =>
        JsonSerializer.Serialize(new { v = 1, id, type = "result", ok = true, value }, Json);

    public static string Failure(string id, string code, string message) =>
        JsonSerializer.Serialize(new { v = 1, id, type = "result", ok = false, error = new { code, message } }, Json);

    public static string Event(string name, JsonNode? data) =>
        JsonSerializer.Serialize(new { v = 1, type = "event", @event = name, data }, Json);

    // Parses a UI->host call. Returns null with an error code when malformed.
    public static bool TryParseCall(string text, out string id, out string method, out JsonObject? @params, out string errorCode)
    {
        id = "";
        method = "";
        @params = null;
        errorCode = "";
        JsonNode? node;
        try { node = JsonNode.Parse(text); }
        catch { errorCode = "params_invalid"; return false; }
        if (node is not JsonObject obj) { errorCode = "params_invalid"; return false; }
        if (obj["v"]?.GetValue<int>() != 1) { errorCode = "params_invalid"; return false; }
        if (obj["type"]?.GetValue<string>() != "call") { errorCode = "params_invalid"; return false; }
        var idNode = obj["id"];
        var methodNode = obj["method"];
        if (idNode is null || methodNode is null) { errorCode = "params_invalid"; return false; }
        try
        {
            id = idNode.GetValue<string>();
            method = methodNode.GetValue<string>();
        }
        catch { errorCode = "params_invalid"; return false; }
        if (id == "" || method == "") { errorCode = "params_invalid"; return false; }
        var p = obj["params"];
        if (p is not null && p is not JsonObject) { errorCode = "params_invalid"; return false; }
        @params = p as JsonObject;
        return true;
    }
}

// Dispatches method calls to handlers. Handlers return (ok, value-or-error).
internal sealed class Dispatcher
{
    private readonly Dictionary<string, Func<JsonObject?, (bool, JsonNode?, IpcError?)>> _methods = new(StringComparer.Ordinal);

    public void Register(string method, Func<JsonObject?, (bool, JsonNode?, IpcError?)> handler) =>
        _methods[method] = handler;

    public string Dispatch(string text)
    {
        if (!Ipc.TryParseCall(text, out var id, out var method, out var @params, out var errorCode))
        {
            // No id to answer: malformed beyond use. Answer with an empty id is worse; drop it.
            return Ipc.Failure("", "params_invalid", "The message was not a call.");
        }
        if (!_methods.TryGetValue(method, out var handler))
            return Ipc.Failure(id, "method_unknown", "The host does not know this call.");
        try
        {
            var (ok, value, error) = handler(@params);
            return ok
                ? Ipc.Result(id, value)
                : Ipc.Failure(id, error?.Code ?? "failed", error?.Message ?? "The call failed.");
        }
        catch
        {
            // Never leak internals: no stack trace, no path.
            return Ipc.Failure(id, "failed", "The call failed.");
        }
    }
}
