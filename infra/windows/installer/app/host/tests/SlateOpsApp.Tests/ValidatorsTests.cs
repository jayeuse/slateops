// Validator tests: ports of ValidEmail, PasswordProblem, ValidLabel,
// LabelFromName, UserFromName (Wizard.iss:777-809, 4317-4446).
using SlateOpsApp;

public sealed class ValidatorsTests
{
    [Theory]
    [InlineData("maria@office-pc.local", true)]
    [InlineData("a@b.co", true)]
    [InlineData("@office-pc.local", false)]
    [InlineData("maria@", false)]
    [InlineData("ma ria@office-pc.local", false)]
    [InlineData("maria@office-pc", false)]
    [InlineData("maria@-bad.local", false)]
    [InlineData("maria@bad-.local", false)]
    [InlineData("maria@bad..local", false)]
    public void EmailRules(string address, bool expected)
    {
        Assert.Equal(expected, Validators.ValidEmail(address));
    }

    [Fact]
    public void EmailLengthRules()
    {
        Assert.False(Validators.ValidEmail(new string('a', 65) + "@b.co")); // local over 64
        Assert.False(Validators.ValidEmail("a@" + new string('b', 64) + ".co")); // label over 63
        Assert.False(Validators.ValidEmail(new string('a', 250) + "@b.co")); // whole over 254
    }

    [Theory]
    [InlineData("twelve-chars!!", "")]
    [InlineData("short1!", "s08_err_password")]
    [InlineData("has\nnewline12", "s08_err_password_chars")]
    [InlineData("has\ttabbed1234", "s08_err_password_chars")]
    public void PasswordProblems(string password, string expected)
    {
        Assert.Equal(expected, Validators.PasswordProblem(password));
    }

    [Fact]
    public void PasswordByteRule()
    {
        // 25 CJK chars: 25 code points, 75 UTF-8 bytes.
        Assert.Equal("s08_err_password_long", Validators.PasswordProblem(new string('汉', 25)));
        // 18 emoji (surrogate pairs): 18 code points, 72 bytes.
        Assert.Equal("", Validators.PasswordProblem(string.Concat(Enumerable.Repeat("\U0001F600", 18))));
        // 19 emoji: 19 code points, 76 bytes.
        Assert.Equal("s08_err_password_long", Validators.PasswordProblem(string.Concat(Enumerable.Repeat("\U0001F600", 19))));
    }

    [Theory]
    [InlineData("office-pc", true)]
    [InlineData("a", true)]
    [InlineData("", false)]
    [InlineData("-bad", false)]
    [InlineData("bad-", false)]
    [InlineData("ba--d", false)]
    [InlineData("123", false)]
    [InlineData("UPPER", false)]
    [InlineData("under_score", false)]
    public void LabelRules(string label, bool expected)
    {
        Assert.Equal(expected, Validators.ValidLabel(label));
    }

    [Fact]
    public void LabelLengthRule()
    {
        Assert.True(Validators.ValidLabel(new string('a', 63)));
        Assert.False(Validators.ValidLabel(new string('a', 64)));
    }

    [Fact]
    public void LabelFromNameCutsAt30()
    {
        Assert.Equal("maria-musterfrau-supervisor-ex",
            Validators.LabelFromName("Maria Musterfrau Supervisor Extra Long Name Here"));
    }

    [Fact]
    public void UserFromNameFallsBackAndPads()
    {
        Assert.Equal("maria-musterfrau", Validators.UserFromName("Maria Musterfrau", "maria@x.local"));
        Assert.Equal("ab_", Validators.UserFromName("!!!", "ab@x.local"));
    }

    [Fact]
    public void DefaultSlugHasNoCutAndFallsBack()
    {
        // Wizard.iss:4293-4310: like the UI slug, but no 30-char cut and an
        // 'organization' fallback. The install input slug.
        Assert.Equal("test-org", Validators.DefaultSlug("Test Org"));
        Assert.Equal("organization", Validators.DefaultSlug("!!!"));
        Assert.Equal(new string('a', 100), Validators.DefaultSlug(new string('A', 120)));
    }
}
