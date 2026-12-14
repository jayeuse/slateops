// Validators: ports of the Pascal validation rules the UI and host share
// (PROTOCOL.md section 6; Wizard.iss ports listed in R1 section 1).
// The UI ports the same limits for live feedback; the host re-validates.
namespace SlateOpsApp;

internal static class Validators
{
    // Wizard.iss:4317-4355 ValidEmail.
    public static bool ValidEmail(string s)
    {
        var at = s.IndexOf('@');
        if (at < 1 || at > 64 || s.Length > 254) return false;
        var local = s.Substring(0, at);
        var domain = s.Substring(at + 1);
        if (domain.Length == 0 || domain.Length > 253) return false;
        foreach (var c in local)
            if (c <= 32) return false;
        var dots = 0;
        var labelLen = 0;
        for (var i = 0; i < domain.Length; i++)
        {
            var c = domain[i];
            if (c == '.')
            {
                if (labelLen == 0 || domain[i - 1] == '-') return false;
                dots++;
                labelLen = 0;
            }
            else if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))
            {
                labelLen++;
            }
            else if (c == '-' && labelLen > 0)
            {
                labelLen++;
            }
            else
            {
                return false;
            }
            if (labelLen > 63) return false;
        }
        return dots > 0 && labelLen > 0 && domain[domain.Length - 1] != '-';
    }

    // Wizard.iss:4383-4413 PasswordProblem. Returns the copy key of the error, or "".
    public static string PasswordProblem(string s)
    {
        var chars = 0;
        var bytes = 0;
        var bad = false;
        for (var i = 0; i < s.Length; i++)
        {
            var code = (int)s[i];
            if (code < 32 || (code >= 127 && code <= 159)) bad = true;
            if (code >= 0xDC00 && code <= 0xDFFF) continue; // low surrogate: one char with the high
            chars++;
            if (code < 0x80) bytes += 1;
            else if (code < 0x800) bytes += 2;
            else if (code >= 0xD800 && code <= 0xDBFF) bytes += 4; // surrogate pair: 4 UTF-8 bytes
            else bytes += 3;
        }
        if (bad) return "s08_err_password_chars";
        if (chars < 12 || chars > 72) return "s08_err_password";
        if (bytes > 72) return "s08_err_password_long";
        return "";
    }

    // Wizard.iss:777-809 ValidLabel (DEC-0039): 1-63 lowercase alnum + single hyphens, not all digits.
    public static bool ValidLabel(string name)
    {
        if (name.Length == 0 || name.Length > 63) return false;
        var allDigits = true;
        char prev = '\0';
        foreach (var c in name)
        {
            var ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-';
            if (!ok) return false;
            if (c != '-' && !(c >= '0' && c <= '9')) allDigits = false;
            if (c == '-' && (prev == '\0' || prev == '-')) return false;
            prev = c;
        }
        if (name[name.Length - 1] == '-') return false;
        return !allDigits;
    }

    // Wizard.iss:4434-4446 LabelFromName default: cut at 30 chars (lowercased, hyphen-joined).
    public static string LabelFromName(string name)
    {
        var cut = name.Length > 30 ? name.Substring(0, 30) : name;
        return Slug(cut);
    }

    // Wizard.iss:4357-4381 UserFromName.
    public static string UserFromName(string name, string email)
    {
        var result = Slug(name);
        if (result == "") result = DefaultUser(email);
        while (result.Length < 3) result += "_";
        return result.Length > 100 ? result.Substring(0, 100) : result;
    }

    // Wizard.iss:4293-4310 DefaultSlug (DEC-0039): the install input slug.
    // Like Slug but with no 30-char cut, a 100-char cap, and an
    // 'organization' fallback.
    public static string DefaultSlug(string name)
    {
        var slug = Slug(name);
        if (slug == "") return "organization";
        return slug.Length > 100 ? slug.Substring(0, 100) : slug;
    }

    private static string Slug(string name)
    {
        var sb = new System.Text.StringBuilder();
        foreach (var c in name.ToLowerInvariant())
        {
            if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) sb.Append(c);
            else if (sb.Length > 0 && sb[sb.Length - 1] != '-') sb.Append('-');
        }
        while (sb.Length > 0 && sb[sb.Length - 1] == '-') sb.Length--;
        return sb.ToString();
    }

    private static string DefaultUser(string email)
    {
        var at = email.IndexOf('@');
        var local = at > 0 ? email.Substring(0, at) : email;
        var sb = new System.Text.StringBuilder();
        foreach (var c in local.ToLowerInvariant())
        {
            if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_') sb.Append(c);
        }
        return sb.ToString();
    }
}
