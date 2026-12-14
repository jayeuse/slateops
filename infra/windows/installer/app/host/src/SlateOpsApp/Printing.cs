// Printing: the recovery key prints on paper printers only; file printers are
// refused (port of Wizard.iss:5857-6018 PrintKey/PrintKeyClick/ShowPrinterForm).
// The printer list comes from the helper 'printers' action; each entry carries
// writes_file, and the host refuses entries with writes_file=true (s14_file_printer).
namespace SlateOpsApp;

using System.Drawing.Printing;
using System.Text.Json.Nodes;

internal sealed record PrinterEntry(string Name, bool WritesFile, bool Default);

internal static class Printing
{
    public static IReadOnlyList<PrinterEntry> ParsePrinterList(JsonNode? result)
    {
        var out_ = new List<PrinterEntry>();
        var printers = (result?["printers"] ?? result?["values"]?["printers"]) as JsonArray;
        if (printers is null) return out_;
        foreach (var item in printers)
        {
            if (item is not JsonObject obj) continue;
            var name = obj["name"]?.GetValue<string>() ?? "";
            if (name == "") continue;
            out_.Add(new PrinterEntry(
                name,
                obj["writes_file"]?.GetValue<bool>() ?? false,
                obj["default"]?.GetValue<bool>() ?? false));
        }
        return out_;
    }

    // s14_file_printer when the chosen printer writes a file.
    public static string? RefuseFilePrinter(IReadOnlyList<PrinterEntry> printers, string name)
    {
        var entry = printers.FirstOrDefault(p => p.Name == name);
        if (entry is null) return "printer_unknown";
        return entry.WritesFile ? "s14_file_printer" : null;
    }

    public static bool PrintText(string printerName, string title, string body)
    {
        try
        {
            using var document = new PrintDocument
            {
                PrinterSettings = new PrinterSettings { PrinterName = printerName },
            };
            if (!document.PrinterSettings.IsValid) return false;
            var lines = body.Split('\n');
            document.PrintPage += (sender, e) =>
            {
                if (e.Graphics is null) return;
                using var font = new Font("Consolas", 11);
                var y = e.MarginBounds.Top;
                foreach (var line in lines)
                {
                    e.Graphics.DrawString(line, font, Brushes.Black, e.MarginBounds.Left, y);
                    y += (int)font.GetHeight(e.Graphics) + 4;
                }
                e.HasMorePages = false;
            };
            document.DocumentName = title;
            document.Print();
            return true;
        }
        catch
        {
            return false;
        }
    }
}
