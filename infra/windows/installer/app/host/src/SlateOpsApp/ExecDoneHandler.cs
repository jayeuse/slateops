// ExecDoneHandler: turns a finished job into host->UI events (PROTOCOL.md 3/4).
// The recovery key leaves a job only through the pipe output: it is emitted
// once as recovery.key, kept only in memory, and stripped from exec.done.result
// so the result carries small JSON with no secrets.
namespace SlateOpsApp;

using System.Text.Json;
using System.Text.Json.Nodes;

internal static class ExecDoneHandler
{
    // Emits recovery.key first when present, then returns the exec.done message.
    public static string Handle(HostServices s, ExecDone done)
    {
        var result = done.Result;
        if (result is JsonObject obj &&
            obj.TryGetPropertyValue("recovery_key", out var keyNode) && keyNode is not null)
        {
            string keyText;
            try { keyText = keyNode.GetValue<string>(); } catch { keyText = ""; }
            if (keyText != "")
            {
                s.RecoveryKey.Set(keyText);
                s.Log.RegisterSecret(keyText);
                s.Emit(Ipc.Event("recovery.key", new JsonObject
                {
                    ["key"] = keyText,
                    ["groups"] = RecoveryKeyStore.Group(keyText),
                }));
            }
            obj.Remove("recovery_key");
        }
        return Ipc.Event("exec.done", new JsonObject
        {
            ["jobId"] = done.JobId,
            ["ok"] = done.Ok,
            ["code"] = done.Code,
            ["result"] = result?.DeepClone(),
        });
    }

    // Stores a recovery key from a job result without emitting (flows hold the
    // key silently; the UI pulls it with recovery.get). Returns the key or "".
    public static string StoreRecoveryKeySilent(HostServices s, JsonNode? result)
    {
        if (result is JsonObject obj &&
            obj.TryGetPropertyValue("recovery_key", out var keyNode) && keyNode is not null)
        {
            string keyText;
            try { keyText = keyNode.GetValue<string>(); } catch { keyText = ""; }
            if (keyText != "")
            {
                s.RecoveryKey.Set(keyText);
                s.Log.RegisterSecret(keyText);
                obj.Remove("recovery_key");
                return keyText;
            }
        }
        return "";
    }
}
