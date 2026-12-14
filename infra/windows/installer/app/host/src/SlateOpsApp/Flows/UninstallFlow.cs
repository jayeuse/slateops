// UninstallFlow: uninstall.run (spec 5.8, U:341-465). uninstall-stop,
// uninstall-data (keep moves the disk first, F3 ordering), remove-windows,
// then the program-folder removal and registration. A kept data folder that
// cannot move stops the run with nothing more removed. keptFolder comes
// from the install state the helpers wrote (data_root).
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal static class UninstallFlow
{
    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, JsonObject? p, CancellationToken ct)
    {
        var keep = p?["keep"]?.GetValue<bool?>() ?? false;
        var deleteBackups = p?["deleteBackups"]?.GetValue<bool?>() ?? false;
        var stopSwitches = keep ? new[] { HelperSwitch.Keep } : null;
        var stop = await r.HelperAsync("stop", 0, 0, "uninstall-stop",
            Limits.UStopSec * 1000, switches: stopSwitches, ct: ct).ConfigureAwait(false);
        if (stop.TimedOut || stop.Code != "stopped")
            return r.DoneFailed(stop.TimedOut ? "helper_timeout" : stop.Code == "" ? "helper_failed" : stop.Code);
        HelperSwitch[]? dataSwitches = keep ? new[] { HelperSwitch.Keep }
            : deleteBackups ? new[] { HelperSwitch.DeleteBackups }
            : null;
        var data = await r.HelperAsync("data", 0, 0, "uninstall-data",
            Limits.UDataSec * 1000, switches: dataSwitches, ct: ct).ConfigureAwait(false);
        if (data.TimedOut)
            return r.DoneFailed("helper_timeout");
        var dataCode = data.Code == "" ? "helper_failed" : data.Code;
        if (keep && dataCode != "kept")
            return r.DoneFailed(dataCode);
        var leftovers = new List<string>();
        if (!keep && dataCode != "removed")
            leftovers.Add("data");
        var windowsSwitches = leftovers.Count > 0 ? new[] { HelperSwitch.DataLeft } : null;
        var windows = await r.HelperAsync("windows", 0, 0, "remove-windows",
            Limits.UWindowsSec * 1000, switches: windowsSwitches, ct: ct).ConfigureAwait(false);
        if (windows.TimedOut)
            return r.DoneFailed("helper_timeout");
        var windowsCode = windows.Code == "" ? "helper_failed" : windows.Code;
        var accountRestart = false;
        if (windowsCode == "leftovers")
            leftovers.Add("windows");
        else if (windowsCode == "removed_at_restart")
            accountRestart = true;
        ProgramFolderRemove(s, ctx);
        var leftoverArray = new JsonArray();
        foreach (var item in leftovers)
            leftoverArray.Add(item);
        if (keep)
        {
            var keptFolder = DataRootFor(s) + "\\kept";
            var values = new JsonObject
            {
                ["result"] = "kept",
                ["keptFolder"] = keptFolder,
                ["leftovers"] = leftoverArray,
            };
            if (accountRestart) values["accountRestart"] = true;
            return r.DoneOk("kept", values);
        }
        var deletedValues = new JsonObject
        {
            ["result"] = "deleted",
            ["leftovers"] = leftoverArray,
        };
        if (accountRestart) deletedValues["accountRestart"] = true;
        return r.DoneOk("removed", deletedValues);
    }

    private static string DataRootFor(HostServices s)
    {
        try
        {
            var path = Path.Combine(s.ProgramData, "SlateOps", "state", "install.json");
            var json = FlowRunner.ParseObject(File.ReadAllText(path));
            return json?["data_root"]?.GetValue<string?>() ?? "";
        }
        catch { return ""; }
    }

    private static void ProgramFolderRemove(HostServices s, FlowContext ctx)
    {
        var folder = s.ProgramFolder ?? throw new FlowParamsException("failed");
        var registration = s.Registration ?? throw new FlowParamsException("failed");
        try
        {
            folder.RemoveAsync(CancellationToken.None).GetAwaiter().GetResult();
            registration.Apply("uninstall", folder.Path, s.Version,
                InstallState.HostLabelFor(s.ProgramData));
        }
        catch (FlowParamsException) { throw; }
        catch
        {
            // No detail: an exception message can carry paths the UI must not see.
            throw new FlowStepException("failed", null, null);
        }
    }
}
