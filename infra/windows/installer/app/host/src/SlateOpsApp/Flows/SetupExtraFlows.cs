// SetupRestartFlow: setup.restart (spec 5.1 s02 restart row, 5.2). The S05
// feature restart runs restart directly (the save already happened); the
// check restart saves -Stage check_restart -SetupPath [-Prepared] first,
// then restarts (-Firmware for a firmware fix). resume_other_user and
// resume_path_unsafe come back as the resume code for S02 copy.
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal static class SetupRestartFlow
{
    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, JsonObject? p, CancellationToken ct)
    {
        var kind = FlowHost.Param(p, "kind") ?? "check";
        if (kind is not ("check" or "feature"))
            throw new FlowParamsException("params_invalid");
        var firmware = p?["firmware"]?.GetValue<bool?>() ?? false;
        if (kind == "check")
        {
            var args = new Dictionary<string, string?>
            {
                ["stage"] = "check_restart",
                ["setupPath"] = s.SetupPath,
            };
            List<HelperSwitch>? switches = null;
            if (s.PreparedThisRun || NextIsS07(s))
                switches = new List<HelperSwitch> { HelperSwitch.Prepared };
            var save = await r.HelperAsync("save", 0, 0, "save-progress", Limits.HelperLimitMs,
                args, switches?.ToArray(), ct: ct).ConfigureAwait(false);
            if (save.TimedOut)
                return r.DoneFailed("helper_timeout");
            var resumeCode = save.Code == "" ? "helper_failed" : save.Code;
            var restart = await r.HelperAsync("restart", 0, 0, "restart", Limits.HelperLimitMs,
                switches: firmware ? new[] { HelperSwitch.Firmware } : null, ct: ct)
                .ConfigureAwait(false);
            if (restart.TimedOut || restart.Code != "restarting")
                return r.DoneFailed(restart.TimedOut ? "helper_timeout"
                    : restart.Code == "" ? "helper_failed" : restart.Code);
            return r.DoneOk("restarting", new JsonObject { ["resumeCode"] = resumeCode });
        }
        var direct = await r.HelperAsync("restart", 0, 0, "restart", Limits.HelperLimitMs,
            switches: firmware ? new[] { HelperSwitch.Firmware } : null, ct: ct)
            .ConfigureAwait(false);
        if (direct.TimedOut || direct.Code != "restarting")
            return r.DoneFailed(direct.TimedOut ? "helper_timeout"
                : direct.Code == "" ? "helper_failed" : direct.Code);
        return r.DoneOk("restarting");
    }

    private static bool NextIsS07(HostServices s)
    {
        try { return s.Entry?["next"]?.GetValue<string?>() == "s07"; }
        catch { return false; }
    }
}

// SetupKeySavedFlow: setup.keySaved (spec 5.3 S14). save-progress -Stage
// key_saved, then the key leaves memory (recovery.discard) before S15.
internal static class SetupKeySavedFlow
{
    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, CancellationToken ct)
    {
        var save = await r.HelperAsync("save", 0, 0, "save-progress", Limits.HelperLimitMs,
            new Dictionary<string, string?> { ["stage"] = "key_saved" }, ct: ct)
            .ConfigureAwait(false);
        if (save.TimedOut)
            return r.DoneFailed("helper_timeout");
        if (save.Code != "saved")
            return r.DoneFailed(save.Code == "" ? "helper_failed" : save.Code);
        s.RecoveryKey.Discard();
        return r.DoneOk("saved");
    }
}

// SetupFixFlow: setup.fix (spec 5.1 s02 fix row). The UI-driven single fix:
// C10 fix-network-private, C17 fix-mdns, C29 leftovers remove-windows (else
// remove-kit), C04 firmware goes through the check-restart sequence, C22
// toggles the host-held lid flag for windows-steps. After a fix the UI runs
// check again (or recheck on S06/S11).
internal static class SetupFixFlow
{
    public static async Task<JsonObject> Run(
        HostServices s, FlowContext ctx, FlowRunner r, JsonObject? p, CancellationToken ct)
    {
        // Params are {id, code?}; {item, action?} from the spec text is
        // accepted as an alias (same values).
        var id = FlowHost.Param(p, "id") ?? FlowHost.Param(p, "item");
        var code = FlowHost.Param(p, "code") ?? FlowHost.Param(p, "action");
        switch (id)
        {
            case "C10":
            {
                var res = await r.HelperAsync("fix", 0, 0, "fix-network-private",
                    Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
                return res.TimedOut || res.Code == "" ? r.DoneFailed(res.TimedOut ? "helper_timeout" : "helper_failed")
                    : r.DoneOk(res.Code);
            }
            case "C17":
            {
                var res = await r.HelperAsync("fix", 0, 0, "fix-mdns",
                    Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
                return res.TimedOut || res.Code == "" ? r.DoneFailed(res.TimedOut ? "helper_timeout" : "helper_failed")
                    : r.DoneOk(res.Code);
            }
            case "C29":
            {
                var action = code == "uninstall_leftovers" ? "remove-windows" : "remove-kit";
                var res = await r.HelperAsync("fix", 0, 0, action,
                    Limits.HelperLimitMs, ct: ct).ConfigureAwait(false);
                return res.TimedOut || res.Code == "" ? r.DoneFailed(res.TimedOut ? "helper_timeout" : "helper_failed")
                    : r.DoneOk(res.Code);
            }
            case "C04":
            {
                // A firmware fix restarts through the check-restart sequence.
                // -Prepared only when S05 ran this run (AC-W9), like check.
                var args = new Dictionary<string, string?>
                {
                    ["stage"] = "check_restart",
                    ["setupPath"] = s.SetupPath,
                };
                List<HelperSwitch>? prepared = null;
                if (s.PreparedThisRun || NextIsS07(s))
                    prepared = new List<HelperSwitch> { HelperSwitch.Prepared };
                var save = await r.HelperAsync("save", 0, 0, "save-progress", Limits.HelperLimitMs,
                    args, prepared?.ToArray(), ct: ct).ConfigureAwait(false);
                if (save.TimedOut || (save.Code != "saved" && save.Code != "registered"))
                    return r.DoneFailed(save.TimedOut ? "helper_timeout" : save.Code == "" ? "helper_failed" : save.Code);
                var restart = await r.HelperAsync("restart", 0, 0, "restart", Limits.HelperLimitMs,
                    switches: new[] { HelperSwitch.Firmware }, ct: ct).ConfigureAwait(false);
                if (restart.TimedOut || restart.Code != "restarting")
                    return r.DoneFailed(restart.TimedOut ? "helper_timeout"
                        : restart.Code == "" ? "helper_failed" : restart.Code);
                return r.DoneOk("restarting");
            }
            case "C22":
            {
                s.LidHeld = !s.LidHeld;
                return r.DoneOk("ok", new JsonObject { ["lid"] = s.LidHeld });
            }
            default:
                throw new FlowParamsException("params_invalid");
        }
    }

    private static bool NextIsS07(HostServices s)
    {
        try { return s.Entry?["next"]?.GetValue<string?>() == "s07"; }
        catch { return false; }
    }
}
