// Progress: strict progress-line parser, port of Wizard.iss:2046-2093 ParseProgressLine
// and the last-complete-line rule (Wizard.iss:2095+, packaging/engine/progress.py).
// Engine lines: progress <job> <n>/<t> <key> <start|done>, one space, no extras.
// Helper lines (W14-D5): same shape, keys may hold digits (c12).
namespace SlateOpsApp;

internal sealed record ProgressLine(string Job, string Key, int Number, int Total, string State);

internal static class Progress
{
    private static string[] SplitAll(string line)
    {
        // Port of the Pascal loop: at most 6 parts, empties kept, exactly 5 required.
        var parts = new List<string>();
        var rest = line;
        while (parts.Count < 6)
        {
            var cut = rest.IndexOf(' ');
            if (cut < 0) { parts.Add(rest); break; }
            parts.Add(rest.Substring(0, cut));
            rest = rest.Substring(cut + 1);
        }
        return parts.ToArray();
    }

    public static bool TryParse(string line, bool helper, out ProgressLine? parsed)
    {
        parsed = null;
        var parts = SplitAll(line);
        if (parts.Length != 5) return false;
        if (parts[0] != "progress") return false;
        if (!AllIn(parts[1], "abcdefghijklmnopqrstuvwxyz-")) return false;
        var slash = parts[2].IndexOf('/');
        if (slash < 0) return false;
        if (!AllIn(parts[2].Substring(0, slash), "0123456789")) return false;
        if (!AllIn(parts[2].Substring(slash + 1), "0123456789")) return false;
        if (slash == 0 || slash == parts[2].Length - 1) return false;
        var keyChars = helper ? "abcdefghijklmnopqrstuvwxyz_0123456789" : "abcdefghijklmnopqrstuvwxyz_";
        if (!AllIn(parts[3], keyChars)) return false;
        if (parts[4] != "start" && parts[4] != "done") return false;
        if (!int.TryParse(parts[2].Substring(0, slash), out var n)) return false;
        if (!int.TryParse(parts[2].Substring(slash + 1), out var t)) return false;
        parsed = new ProgressLine(parts[1], parts[3], n, t, parts[4]);
        return true;
    }

    // The last complete line wins; a trailing partial line (no line break yet) is ignored.
    public static ProgressLine? ReadLast(string text, bool helper, ProgressLine? keep)
    {
        var result = keep;
        var stop = text.IndexOf('\n');
        while (stop >= 0)
        {
            var line = text.Substring(0, stop);
            text = text.Substring(stop + 1);
            if (line.EndsWith("\r", StringComparison.Ordinal)) line = line.Substring(0, line.Length - 1);
            if (TryParse(line, helper, out var parsed) && parsed is not null) result = parsed;
            stop = text.IndexOf('\n');
        }
        return result;
    }

    private static bool AllIn(string s, string allowed)
    {
        if (s.Length == 0) return false;
        foreach (var c in s)
            if (allowed.IndexOf(c) < 0) return false;
        return true;
    }
}
