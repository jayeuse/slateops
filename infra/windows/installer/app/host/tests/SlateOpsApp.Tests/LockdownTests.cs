// A-HOST-1: WebView2 lockdown. The header is exact; navigation allows only the
// app origin; openExternal allows only https://*.local and https://github.com/jayeuse/*.
using SlateOpsApp;

public sealed class LockdownTests
{
    [Fact]
    public void CspHeaderIsExact()
    {
        Assert.Equal("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
            "font-src 'self'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; " +
            "form-action 'none'", Csp.HeaderValue);
        Assert.Equal("https://app.slateops.invalid", Csp.AppOrigin);
    }

    [Theory]
    [InlineData("https://office-pc.local/", true)]
    [InlineData("https://office-pc.local/trust/ok", true)]
    [InlineData("https://deep.name.local/x", true)]
    [InlineData("https://github.com/jayeuse/slateops", true)]
    [InlineData("https://github.com/other/repo", false)]
    [InlineData("http://office-pc.local/", false)]
    [InlineData("file:///C:/x.html", false)]
    [InlineData("https://evil.com/", false)]
    [InlineData("https://office-pc.local.evil.com/", false)]
    [InlineData("not a url", false)]
    [InlineData("javascript:alert(1)", false)]
    public void OpenExternalAllowList(string url, bool expected)
    {
        Assert.Equal(expected, ExternalNav.IsAllowed(url));
    }

    [Fact]
    public void ContentTypesForEmbeddedUi()
    {
        Assert.Equal("text/html", WebHost.ContentType("index.html"));
        Assert.Equal("text/javascript", WebHost.ContentType("assets/app.js"));
        Assert.Equal("text/css", WebHost.ContentType("a.css"));
        Assert.Equal("font/woff2", WebHost.ContentType("f.woff2"));
    }

    [Fact]
    public void NavigationBlock()
    {
        // The embedded origin loads; everything else is cancelled (A-HOST-1).
        Assert.False(NavigationGuard.ShouldCancel("https://app.slateops.invalid/index.html", out var open));
        Assert.False(open);
        Assert.True(NavigationGuard.ShouldCancel("https://office-pc.local/", out open));
        Assert.True(open);
        Assert.True(NavigationGuard.ShouldCancel("https://evil.com/", out open));
        Assert.False(open);
        Assert.True(NavigationGuard.ShouldCancel("file:///C:/x.html", out open));
        Assert.False(open);
    }

    [Theory]
    [InlineData("https://app.slateops.invalid.evil.com/index.html")]
    [InlineData("https://app.slateops.invalid@evil.com/")]
    [InlineData("http://app.slateops.invalid/index.html")]
    [InlineData("https://app.slateops.invalid:8443/index.html")]
    public void LookalikeOriginsAreBlocked(string url)
    {
        Assert.True(NavigationGuard.ShouldCancel(url, out _));
    }

    [Fact]
    public void OpenExternalCanonicalizesQuotesAndSpaces()
    {
        // S7: the raw string never reaches the command line; the canonical
        // absolute URI (quotes and spaces escaped) is passed quoted.
        Assert.Equal("\"https://riverside-learning.local/a%22b%20c\"",
            ExternalNav.SafeArguments("https://riverside-learning.local/a\"b c"));
    }

    [Fact]
    public void OpenExternalRejectsOffAllowList()
    {
        Assert.Null(ExternalNav.SafeArguments("https://evil.com/x"));
        Assert.Null(ExternalNav.SafeArguments("not a url"));
    }

    [Theory]
    [InlineData("https://app.slateops.invalid/index.html", "", true)]
    [InlineData("https://app.slateops.invalid/", "", false)]
    [InlineData("https://app.slateops.invalid.evil.com/index.html", "", false)]
    [InlineData("https://evil.com/", "", false)]
    [InlineData("http://localhost:5174/", "http://localhost:5174/", true)]
    [InlineData("https://app.slateops.invalid/index.html", "http://localhost:5174/", false)]
    public void MessageSourceCheck(string source, string devUrl, bool expected)
    {
        Assert.Equal(expected, WebHost.AcceptsMessageSource(source, devUrl));
    }

    [Fact]
    public void MessageSourceRejectsNull()
    {
        Assert.False(WebHost.AcceptsMessageSource(null, ""));
    }
}
