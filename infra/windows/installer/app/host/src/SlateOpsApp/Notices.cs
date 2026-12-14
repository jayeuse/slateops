// Notices: the app.notices reader (spec 3.1). The stub stages both files
// next to the exe; the method registration itself is implementer B's.
namespace SlateOpsApp;

public static class Notices
{
    public const string ThirdPartyName = "THIRD-PARTY-NOTICES.txt";
    public const string SourceOfferName = "SOURCE-OFFER.txt";

    public sealed record Texts(string ThirdParty, string SourceOffer);

    // Reads both texts from the app folder (spec 3.1, I-NOT-1). Missing
    // files are a host defect: the stub stages them for real builds.
    public static Texts Read(string appDir)
    {
        var thirdParty = Path.Combine(appDir, ThirdPartyName);
        var sourceOffer = Path.Combine(appDir, SourceOfferName);
        if (!File.Exists(thirdParty))
            throw new FileNotFoundException("The third-party notices are missing.", thirdParty);
        if (!File.Exists(sourceOffer))
            throw new FileNotFoundException("The source offer is missing.", sourceOffer);
        return new Texts(File.ReadAllText(thirdParty), File.ReadAllText(sourceOffer));
    }
}
