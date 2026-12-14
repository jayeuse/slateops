// FileDialogs: native IFileDialog for pick-folder and save-file
// (PROTOCOL.md section 5 dialogs). No WinForms fallback dialogs.
namespace SlateOpsApp;

using System.Runtime.InteropServices;
using System.Runtime.Versioning;

[SupportedOSPlatform("windows")]
internal static class FileDialogs
{
    private const uint FOS_PICKFOLDERS = 0x00000020;
    private const uint FOS_OVERWRITEPROMPT = 0x00000002;
    private const uint FOS_NOCHANGEDIR = 0x00000008;
    private const uint FOS_FORCEFILESYSTEM = 0x00000040;

    public static string? PickFolder(string title, string? initial)
    {
        var dialog = (IFileDialog)new FileOpenDialog();
        try
        {
            dialog.SetOptions(FOS_PICKFOLDERS | FOS_NOCHANGEDIR | FOS_FORCEFILESYSTEM);
            dialog.SetTitle(title);
            if (initial is not null && Directory.Exists(initial))
                SetFolder(dialog, initial);
            if (dialog.Show(IntPtr.Zero) != 0) return null;
            dialog.GetResult(out var item);
            try
            {
                item.GetDisplayName(0x80058000 /* SIGDN_FILESYSPATH */, out var path); // SIGDN_FILESYSPATH
                return path;
            }
            finally { Marshal.ReleaseComObject(item); }
        }
        catch { return null; }
        finally { Marshal.ReleaseComObject(dialog); }
    }

    public static string? SaveFile(string title, string suggestedName, string? initialDir)
    {
        var dialog = (IFileSaveDialog)new FileSaveDialog();
        try
        {
            dialog.SetOptions(FOS_OVERWRITEPROMPT | FOS_NOCHANGEDIR | FOS_FORCEFILESYSTEM);
            dialog.SetTitle(title);
            dialog.SetFileName(suggestedName);
            if (initialDir is not null && Directory.Exists(initialDir))
                SetFolder(dialog, initialDir);
            if (dialog.Show(IntPtr.Zero) != 0) return null;
            dialog.GetResult(out var item);
            try
            {
                item.GetDisplayName(0x80058000 /* SIGDN_FILESYSPATH */, out var path);
                return path;
            }
            finally { Marshal.ReleaseComObject(item); }
        }
        catch { return null; }
        finally { Marshal.ReleaseComObject(dialog); }
    }

    private static void SetFolder(IFileDialog dialog, string path)
    {
        SHCreateItemFromParsingName(path, IntPtr.Zero, typeof(IShellItem).GUID, out IShellItem item);
        try { dialog.SetFolder(item); }
        finally { if (item is not null) Marshal.ReleaseComObject(item); }
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHCreateItemFromParsingName(
        string pszPath, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
        [MarshalAs(UnmanagedType.Interface)] out IShellItem ppv);

    [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
    private class FileOpenDialog { }

    [ComImport, Guid("C0B4E2F3-BA21-4773-8DBA-335EC9E479EB")]
    private class FileSaveDialog { }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr hwndOwner);
        void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
        void SetFileTypeIndex(uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise(IntPtr pfde, out uint pdwCookie);
        void Unadvise(uint dwCookie);
        void SetOptions(uint fos);
        void GetOptions(out uint fos);
        void SetDefaultFolder(IShellItem psi);
        void SetFolder(IShellItem psi);
        void GetFolder(out IShellItem ppsi);
        void GetCurrentSelection(out IShellItem ppsi);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult(out IShellItem ppsi);
        void AddPlace(IShellItem psi, int fdap);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
        void Close(int hr);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr pFilter);
    }

    private interface IFileSaveDialog : IFileDialog { }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IModalWindow
    {
        [PreserveSig] int Show(IntPtr hwndOwner);
    }

    [ComImport, Guid("00000000-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler(IntPtr pbc, ref Guid rbhid, ref Guid riid, out IntPtr ppvOut);
        void GetParent(out IShellItem ppsi);
        void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
        void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
        void Compare(IShellItem psi, uint hint, out int piOrder);
    }
}
