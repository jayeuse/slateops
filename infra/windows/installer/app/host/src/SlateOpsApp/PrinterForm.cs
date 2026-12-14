// PrinterForm: the native printer choice for recovery.print, a port of
// Wizard.iss:5944-6018 ShowPrinterForm. Lists every printer; a file printer
// chosen here is refused (s14_file_printer), never used.
namespace SlateOpsApp;

internal static class PrinterForm
{
    public static string? Choose(IReadOnlyList<PrinterEntry> printers)
    {
        if (printers.Count == 0) return null;
        using var form = new Form
        {
            Text = "Print the recovery key",
            FormBorderStyle = FormBorderStyle.FixedDialog,
            StartPosition = FormStartPosition.CenterParent,
            MaximizeBox = false,
            MinimizeBox = false,
            Width = 380,
            Height = 140,
        };
        var combo = new ComboBox
        {
            DropDownStyle = ComboBoxStyle.DropDownList,
            Left = 12, Top = 14, Width = form.ClientSize.Width - 24,
            Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right,
        };
        foreach (var printer in printers) combo.Items.Add(printer.Name);
        var preferred = 0;
        for (var i = 0; i < printers.Count; i++)
            if (printers[i].Default) { preferred = i; break; }
        combo.SelectedIndex = preferred;
        form.Controls.Add(combo);
        var go = new Button { Text = "Print", DialogResult = DialogResult.OK, Left = form.ClientSize.Width - 216, Top = form.ClientSize.Height - 40, Width = 96 };
        var stop = new Button { Text = "Cancel", DialogResult = DialogResult.Cancel, Left = form.ClientSize.Width - 108, Top = form.ClientSize.Height - 40, Width = 96 };
        form.Controls.Add(go);
        form.Controls.Add(stop);
        form.AcceptButton = go;
        form.CancelButton = stop;
        return form.ShowDialog() == DialogResult.OK ? combo.SelectedItem as string : null;
    }
}
