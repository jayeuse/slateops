// SecretPipe: port of Wizard.iss:1917-1946 (OpenPipe/Frame/ClosePipe) and the
// Exec.ps1:299-390 server side. One pipe per request:
// name \\.\pipe\SlateOps-<requestId>, first instance, reject-remote clients,
// owner Administrators, access Administrators + slateops-svc only, 8-digit length frame.
namespace SlateOpsApp;

using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;

[SupportedOSPlatform("windows")]
internal static class SecretPipe
{
    public const int PipeInBuffer = 65536;
    public const int PipeOutBuffer = 65536;

    public static string PipeName(string requestId) => @"\\.\pipe\SlateOps-" + requestId;

    // Wizard.iss:1930 SDDL: owner Administrators (BA), access Administrators + service account only.
    public static string SddlFor(string serviceSid) => SddlForOwner("BA", serviceSid);

    public static string SddlForOwner(string ownerSid, string serviceSid) =>
        "O:" + ownerSid + "D:P(A;;GRGW;;;BA)(A;;GRGW;;;" + serviceSid + ")";

    // Wizard.iss:1943-1946 Frame: 8 ASCII digits of length + bytes.
    public static byte[] Frame(byte[] payload)
    {
        var header = Encoding.ASCII.GetBytes(payload.Length.ToString("D8", System.Globalization.CultureInfo.InvariantCulture));
        var frame = new byte[header.Length + payload.Length];
        Buffer.BlockCopy(header, 0, frame, 0, header.Length);
        Buffer.BlockCopy(payload, 0, frame, header.Length, payload.Length);
        return frame;
    }

    public static bool TryParseFrameLength(byte[] header8, out int length)
    {
        length = 0;
        if (header8.Length != 8) return false;
        foreach (var b in header8)
            if (b < '0' || b > '9') return false;
        return int.TryParse(Encoding.ASCII.GetString(header8), out length);
    }

    // Opens the single instance. Returns an invalid handle when the service SID
    // is unknown or the pipe cannot be created (Wizard.iss:1919-1941).
    public static SafePipeHandle Open(string requestId, string serviceSid) =>
        Open(requestId, serviceSid, "BA");

    internal static SafePipeHandle Open(string requestId, string serviceSid, string ownerSid)
    {
        if (string.IsNullOrEmpty(serviceSid)) return new SafePipeHandle(IntPtr.Zero, false);
        if (!Guid.TryParseExact(requestId, "D", out _)) return new SafePipeHandle(IntPtr.Zero, false);
        var sddl = SddlForOwner(ownerSid, serviceSid);
        if (!Native.ConvertStringSecurityDescriptorToSecurityDescriptor(sddl, 1, out var descriptor, IntPtr.Zero))
            return new SafePipeHandle(IntPtr.Zero, false);
        try
        {
            var attrs = new Native.SECURITY_ATTRIBUTES
            {
                nLength = (uint)Marshal.SizeOf<Native.SECURITY_ATTRIBUTES>(),
                lpSecurityDescriptor = descriptor.DangerousGetHandle(),
                bInheritHandle = false,
            };
            var handle = Native.CreateNamedPipe(
                PipeName(requestId),
                Native.PIPE_ACCESS_DUPLEX | Native.FILE_FLAG_FIRST_PIPE_INSTANCE,
                Native.PIPE_NOWAIT | Native.PIPE_REJECT_REMOTE_CLIENTS,
                1, PipeInBuffer, PipeOutBuffer, 0, ref attrs);
            if (handle.IsInvalid) return new SafePipeHandle(IntPtr.Zero, false);
            return handle;
        }
        finally
        {
            descriptor.Dispose();
        }
    }

    // One pipe session: PollPipe port. Poll() never blocks: it connects, sends
    // the input frame in chunks, and collects the output. OutputText returns
    // the complete frame payload (PipeResult), else "".
    public sealed class Session : IDisposable
    {
        private readonly SafePipeHandle _handle;
        private byte[] _frame = [];
        private int _sent;
        private readonly List<byte> _output = new();
        private bool _connected;
        private bool _expectOutput;
        private bool _disposed;

        public Session(SafePipeHandle handle, byte[] inputFrame, bool expectOutput)
        {
            _handle = handle;
            _frame = inputFrame;
            _expectOutput = expectOutput;
        }

        public bool IsValid => !_handle.IsInvalid;

        public void Poll()
        {
            if (_disposed || _handle.IsInvalid) return;
            if (!_connected)
            {
                if (Native.ConnectNamedPipe(_handle, IntPtr.Zero)) _connected = true;
                else
                {
                    var error = Marshal.GetLastWin32Error();
                    if (error == 535) _connected = true; // ERROR_PIPE_CONNECTED
                    else if (error != 536) return; // ERROR_PIPE_LISTENING: keep waiting
                    else return;
                }
            }
            if (!_connected) return;
            while (_sent < _frame.Length)
            {
                var rest = _frame.Length - _sent;
                var chunk = new byte[Math.Min(rest, 65536)];
                Buffer.BlockCopy(_frame, _sent, chunk, 0, chunk.Length);
                if (!Native.WriteFile(_handle, chunk, chunk.Length, out var done, IntPtr.Zero) || done <= 0) break;
                _sent += done;
            }
            if (!_expectOutput) return;
            if (Native.PeekNamedPipe(_handle, IntPtr.Zero, 0, IntPtr.Zero, out var available, IntPtr.Zero))
            {
                if (available > 0)
                {
                    var chunk = new byte[available];
                    if (Native.ReadFile(_handle, chunk, chunk.Length, out var done, IntPtr.Zero) && done > 0)
                        _output.AddRange(chunk.Take(done));
                }
            }
            else if (Marshal.GetLastWin32Error() == 109) _expectOutput = false; // ERROR_BROKEN_PIPE
        }

        public string OutputText()
        {
            if (_output.Count < 8) return "";
            var header = _output.Take(8).ToArray();
            if (!TryParseFrameLength(header, out var size) || size <= 0) return "";
            if (_output.Count < 8 + size) return "";
            return Encoding.ASCII.GetString(_output.Skip(8).Take(size).ToArray());
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            try { Native.DisconnectNamedPipe(_handle); } catch { }
            _handle.Dispose();
            Array.Clear(_frame, 0, _frame.Length);
            GC.SuppressFinalize(this);
        }
    }

    private static class Native
    {
        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool ConnectNamedPipe(SafePipeHandle hNamedPipe, IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool WriteFile(SafePipeHandle hFile, byte[] lpBuffer, int nNumberOfBytesToWrite, out int lpNumberOfBytesWritten, IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool ReadFile(SafePipeHandle hFile, byte[] lpBuffer, int nNumberOfBytesToRead, out int lpNumberOfBytesRead, IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool PeekNamedPipe(SafePipeHandle hNamedPipe, IntPtr lpBuffer, uint nBufferSize, IntPtr lpBytesRead, out uint lpTotalBytesAvail, IntPtr lpBytesLeftThisMessage);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool DisconnectNamedPipe(SafePipeHandle hNamedPipe);

        public const uint PIPE_ACCESS_DUPLEX = 0x00000003;
        public const uint FILE_FLAG_FIRST_PIPE_INSTANCE = 0x00080000;
        public const uint PIPE_NOWAIT = 0x00000001;
        public const uint PIPE_REJECT_REMOTE_CLIENTS = 0x00000008;

        [StructLayout(LayoutKind.Sequential)]
        public struct SECURITY_ATTRIBUTES
        {
            public uint nLength;
            public IntPtr lpSecurityDescriptor;
            [MarshalAs(UnmanagedType.Bool)] public bool bInheritHandle;
        }

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(
            string StringSecurityDescriptor, uint StringSDRevision,
            out SafeLocalAllocHandle SecurityDescriptor, IntPtr SecurityDescriptorSize);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern SafePipeHandle CreateNamedPipe(
            string lpName, uint dwOpenMode, uint dwPipeMode,
            uint nMaxInstances, uint nOutBufferSize, uint nInBufferSize,
            uint nDefaultTimeOut, ref SECURITY_ATTRIBUTES lpSecurityAttributes);
    }

    public sealed class SafeLocalAllocHandle : SafeHandle
    {
        public SafeLocalAllocHandle() : base(IntPtr.Zero, true) { }
        public override bool IsInvalid => handle == IntPtr.Zero;
        protected override bool ReleaseHandle() => LocalFree(handle) == IntPtr.Zero;
        [DllImport("kernel32.dll")]
        private static extern IntPtr LocalFree(IntPtr hMem);
    }

    public sealed class SafePipeHandle : SafeHandle
    {
        public SafePipeHandle() : base(IntPtr.Zero, true) { }
        public SafePipeHandle(IntPtr handle, bool ownsHandle) : base(IntPtr.Zero, ownsHandle) =>
            SetHandle(handle);
        public override bool IsInvalid => handle == IntPtr.Zero || handle == new IntPtr(-1);
        protected override bool ReleaseHandle() => CloseHandle(handle);
        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseHandle(IntPtr hObject);
    }
}
