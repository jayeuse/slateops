// Dialog, USB and printing rule tests (Wizard.iss:5857-5858, 5944-6018 ports).
using SlateOpsApp;

public sealed class DialogsTests
{
    [Theory]
    [InlineData(true, "NTFS", true)]
    [InlineData(true, "ntfs", true)]
    [InlineData(false, "NTFS", false)]
    [InlineData(true, "FAT32", false)]
    [InlineData(true, "exFAT", false)]
    [InlineData(false, "FAT32", false)]
    public void FixedNtfsRule(bool fixedDrive, string fs, bool expected)
    {
        Assert.Equal(expected, DialogRules.IsFixedNtfs(fixedDrive, fs));
    }

    [Fact]
    public void BackupDriveIsNeverTheBackupDrive()
    {
        Assert.True(DialogRules.IsBackupDrive("D:", "D:", _ => false));
        Assert.True(DialogRules.IsBackupDrive("d:", "D:", _ => false)); // case-insensitive
        Assert.True(DialogRules.IsBackupDrive("E:", "D:", d => d == @"E:\SlateOps-backups")); // resume rule
        Assert.False(DialogRules.IsBackupDrive("E:", "D:", _ => false));
    }

    [Fact]
    public void ReparseTargetsRefused()
    {
        Assert.True(DialogRules.IsReparsePoint(System.IO.FileAttributes.ReparsePoint));
        Assert.False(DialogRules.IsReparsePoint(System.IO.FileAttributes.Archive));
    }
}

public sealed class PrintingTests
{
    [Fact]
    public void ParsesPrinterListAndRefusesFilePrinters()
    {
        var json = System.Text.Json.Nodes.JsonNode.Parse("""
            {"code":"listed","values":{"printers":[
              {"name":"Office Laser","writes_file":false,"default":true},
              {"name":"Print to PDF","writes_file":true,"default":false}]}}
            """);
        var printers = Printing.ParsePrinterList(json);
        Assert.Equal(2, printers.Count);
        Assert.Null(Printing.RefuseFilePrinter(printers, "Office Laser"));
        Assert.Equal("s14_file_printer", Printing.RefuseFilePrinter(printers, "Print to PDF"));
        Assert.Equal("printer_unknown", Printing.RefuseFilePrinter(printers, "Missing"));
    }

    [Fact]
    public void EmptyListWhenAbsent()
    {
        Assert.Empty(Printing.ParsePrinterList(null));
        Assert.Empty(Printing.ParsePrinterList(System.Text.Json.Nodes.JsonNode.Parse("""{"code":"x"}""")));
    }
}
