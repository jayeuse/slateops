// Dialogs: native Win32 file dialogs (IFileDialog) for pick-folder and save-file
// (PROTOCOL.md section 5). Validation: fixed-NTFS (drive type Fixed + NTFS,
// never USB or network) with free-space reporting; backup-drive exclusion for
// the recovery key (port of Wizard.iss:5857-5858 IsBackupDrive).
namespace SlateOpsApp;

using System.Runtime.InteropServices;

internal sealed record PickedFolder(string Path, string DriveLetter, long FreeBytes, bool FixedNtfs);
internal sealed record UsbDrive(string Letter, string Label);

internal static class DialogRules
{
    // Pure rule: fixed (not USB/network) and NTFS, like Wizard.iss:3671-3672.
    public static bool IsFixedNtfs(bool isFixed, string fileSystem) =>
        isFixed && fileSystem.Equals("NTFS", StringComparison.OrdinalIgnoreCase);

    public static PickedFolder FromDrive(string path, string driveLetter, long freeBytes, bool isFixed, string fileSystem)
    {
        var fixedNtfs = IsFixedNtfs(isFixed, fileSystem);
        return new PickedFolder(path, driveLetter, freeBytes, fixedNtfs);
    }

    // Port of Wizard.iss IsBackupDrive: never the chosen backup drive, and a
    // drive holding a SlateOps-backups folder counts as one on resume.
    public static bool IsBackupDrive(string letter, string backupDrive, Func<string, bool> exists)
    {
        if (letter.Equals(backupDrive, StringComparison.OrdinalIgnoreCase)) return true;
        return exists(letter + @"\SlateOps-backups");
    }

    // The save target must not be a reparse point (Wizard.iss SaveKeyClick).
    public static bool IsReparsePoint(FileAttributes attributes) =>
        (attributes & FileAttributes.ReparsePoint) != 0;
}

internal static class UsbLister
{
    public static IReadOnlyList<UsbDrive> List()
    {
        var out_ = new List<UsbDrive>();
        foreach (var drive in DriveInfo.GetDrives())
        {
            if (drive.DriveType != DriveType.Removable) continue;
            string label;
            try { label = drive.VolumeLabel; } catch { label = ""; }
            out_.Add(new UsbDrive(drive.Name.TrimEnd('\\'), label));
        }
        return out_;
    }
}
