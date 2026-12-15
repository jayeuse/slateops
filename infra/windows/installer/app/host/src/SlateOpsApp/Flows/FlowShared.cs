// FlowShared: the wizard ports every install-family flow uses (error maps,
// payload checks, the pipe-test channel check). Sources are the W:/M:/U:
// line refs in INTEGRATION-SPEC section 5.
namespace SlateOpsApp;

using System.Text.Json.Nodes;

internal static class FlowShared
{
    // Wizard.iss:5489-5559 StageOfCode: the install job's eight stages.
    public static int StageOfCode(string code)
    {
        if (code.Contains("pull", StringComparison.Ordinal) || code == "manifest_invalid" ||
            code == "image_missing" || code.Contains("prefetch", StringComparison.Ordinal)) return 1;
        if (code is "secrets_failed" or "env_render_failed" or "bundle_incomplete" or "install_state_mismatch") return 2;
        if (code == "ca_failed") return 3;
        if (code == "provisioning_failed") return 4;
        if (code == "https_not_ready" || code.Contains("api", StringComparison.Ordinal)) return 5;
        if (code.Contains("bootstrap", StringComparison.Ordinal)) return 6;
        if (code.Contains("backup", StringComparison.Ordinal) || code == "recovery_key_failed" ||
            code.Contains("restic", StringComparison.Ordinal)) return 7;
        return 0;
    }

    // Wizard.iss:5540-5558 PrepFailText: the message of a failed data folder
    // or server-part step. One fixture-driven correction: prepare-data
    // not_empty in S12 maps to s12's start failure (the S07 check already
    // passed), not to the S07 not_empty copy.
    public static (string TextKey, string? TextArg) PrepFail(string code, string dataRoot) => code switch
    {
        "helper_timeout" => ("s12_av_blocked", null),
        "job_timeout" => ("s12_step_limit", null),
        "manifest_check_unreachable" => ("s12_no_internet", null),
        "service_logon_failed" => ("s12_logon_failed", null),
        "account_exists" => ("s12_account_exists", null),
        "kept_mismatch" => ("s07_kept_unreadable", null),
        "data_folder_parent_unsafe" => ("s12_folder_changed", dataRoot),
        "payload_part_missing" => ("s12_folder_changed", dataRoot),
        _ => ("s07_start_failed", null),
    };

    // The staged payload parts (old data-unpack / upd-unpack). The stub
    // extracts them next to the helper; the names are versioned, so glob.
    public static readonly string[] InstallPayloadPatterns =
    {
        "slateops-linux-*", "slateops-engine-*", "slateops-server-*", "slateops-caddy-*",
        "release-manifest.json", "release-manifest.json.sigstore.json",
    };

    public static readonly string[] UpdatePayloadPatterns =
    {
        "slateops-engine-*", "slateops-server-*", "slateops-caddy-*",
        "release-manifest.json", "release-manifest.json.sigstore.json", "wsl.*",
    };

    public static bool PayloadPresent(string helperRoot, string[] patterns)
    {
        var dir = Path.Combine(helperRoot, "payload");
        if (!Directory.Exists(dir)) return false;
        foreach (var pattern in patterns)
        {
            try
            {
                if (Directory.GetFiles(dir, pattern).Length == 0) return false;
            }
            catch { return false; }
        }
        return true;
    }

    public static bool WslMsiPresent(string helperRoot)
    {
        try
        {
            var dir = Path.Combine(helperRoot, "payload");
            return Directory.Exists(dir) && Directory.GetFiles(dir, "wsl.*.msi").Length > 0;
        }
        catch { return false; }
    }

    // Wizard.iss:5605 InstallChannelCheck: 32 random bytes as 64 hex chars.
    public static string PipeChallenge(Func<byte[]> random32)
    {
        var bytes = random32();
        if (bytes.Length != 32)
            throw new FlowParamsException("failed");
        return Convert.ToHexString(bytes).ToLowerInvariant();
    }

    // The expected answer of a pipe-test: sha256 of the sent hex (lowercase).
    public static string PipeChallengeSha(string hex)
    {
        var bytes = Convert.FromHexString(hex);
        return Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant();
    }

    // Wizard.iss:5701-5712 + Maintenance.iss inst-r7/adminpw-r7/r7: the R7
    // answer decides whether the secret goes to the engine job.
    public static string? R7FailureCode(string code) => code switch
    {
        "clear" => null,
        "policy" => "c18_policy",
        "helper_timeout" => "helper_timeout",
        "service_logon_failed" => "service_logon_failed",
        _ => "c18_unreadable",
    };

    // Wizard.iss:5561-5569 VhdSizeGb: install.json vhd_size_gb, at least 25.
    public static int VhdSizeGb(JsonObject? prepareDataValues)
    {
        try
        {
            var vhd = prepareDataValues?["vhd_size_gb"]?.GetValue<int>() ?? 0;
            return vhd < 25 ? 25 : vhd;
        }
        catch { return 25; }
    }

    public static JsonObject TextValues(string textKey, string? textArg = null)
    {
        var values = new System.Text.Json.Nodes.JsonObject { ["textKey"] = textKey };
        if (textArg is not null) values["textArg"] = textArg;
        return values;
    }
}
