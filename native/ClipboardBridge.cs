using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Threading;
using ComDataObject = System.Runtime.InteropServices.ComTypes.IDataObject;

public static class ClipboardBridge {
    const int DescriptorSize = 592;
    const int Chunk = 256 * 1024;
    const int FormatError = unchecked((int)0x80040064);
    const int Reverted = unchecked((int)0x80030102);
    const int AccessDenied = unchecked((int)0x80030005);
    static readonly object Gate = new object();
    static readonly object OutputGate = new object();
    static readonly Dictionary<uint, Pending> Requests = new Dictionary<uint, Pending>();
    static BinaryReader input;
    static BinaryWriter output;
    static uint nextId, uiThread;
    static bool closed;
    static short groupFormat, contentsFormat, effectFormat;

    sealed class Pending {
        public byte[] Data;
        public bool Done;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Message {
        public IntPtr Window;
        public uint Id;
        public UIntPtr WParam;
        public IntPtr LParam;
        public uint Time;
        public int X, Y;
        public uint Private;
    }

    [DllImport("ole32.dll")] static extern int OleInitialize(IntPtr reserved);
    [DllImport("ole32.dll")] static extern void OleUninitialize();
    [DllImport("ole32.dll")] static extern int OleSetClipboard([MarshalAs(UnmanagedType.Interface)] ComDataObject data);
    [DllImport("ole32.dll")] static extern int OleIsCurrentClipboard([MarshalAs(UnmanagedType.Interface)] ComDataObject data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
    [DllImport("user32.dll")] static extern int GetMessage(out Message message, IntPtr window, uint first, uint last);
    [DllImport("user32.dll")] static extern bool PeekMessage(out Message message, IntPtr window, uint first, uint last, uint remove);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref Message message);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref Message message);
    [DllImport("user32.dll")] static extern bool PostThreadMessage(uint thread, uint message, UIntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr handle);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr handle);
    [DllImport("shell32.dll")] static extern int SHCreateStdEnumFmtEtc(uint count,
        [In, MarshalAs(UnmanagedType.LPArray)] FORMATETC[] formats, out IEnumFORMATETC enumerator);

    static COMException Failed(int status) { return new COMException(null, status); }

    [STAThread]
    public static int Main(string[] args) {
        if (args.Length == 1 && args[0] == "--local") return ClipboardSource.Run();
        try {
            input = new BinaryReader(Console.OpenStandardInput());
            output = new BinaryWriter(Console.OpenStandardOutput());
            int length = input.ReadInt32();
            if (length < 4 || length > 4 + 1600 * DescriptorSize) return 1;
            byte[] descriptors = input.ReadBytes(length);
            if (descriptors.Length != length) return 1;
            int count = BitConverter.ToInt32(descriptors, 0);
            if (count < 1 || count > 1600 || length != 4 + count * DescriptorSize) return 1;

            Marshal.ThrowExceptionForHR(OleInitialize(IntPtr.Zero));
            try {
                groupFormat = unchecked((short)RegisterClipboardFormat("FileGroupDescriptorW"));
                contentsFormat = unchecked((short)RegisterClipboardFormat("FileContents"));
                effectFormat = unchecked((short)RegisterClipboardFormat("Preferred DropEffect"));
                if (groupFormat == 0 || contentsFormat == 0 || effectFormat == 0) return 1;
                Message message;
                uiThread = GetCurrentThreadId();
                PeekMessage(out message, IntPtr.Zero, 0, 0, 0);
                var data = new VirtualFiles(descriptors, count);
                int result = OleSetClipboard(data);
                for (int attempts = 0; result == unchecked((int)0x800401d0) && attempts < 8; attempts++) {
                    Thread.Sleep(25);
                    result = OleSetClipboard(data);
                }
                Marshal.ThrowExceptionForHR(result);
                try {
                    Send(0, 0, 0, 0);
                    new Thread(Receive) { IsBackground = true }.Start();
                    while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) {
                        TranslateMessage(ref message);
                        DispatchMessage(ref message);
                    }
                } finally {
                    if (OleIsCurrentClipboard(data) == 0) OleSetClipboard(null);
                }
            } finally { OleUninitialize(); }
            return 0;
        } catch { return 1; }
    }

    static void Receive() {
        try {
            while (true) {
                uint id = input.ReadUInt32();
                int length = input.ReadInt32();
                if (length < -1 || length > Chunk) break;
                byte[] data = length < 0 ? null : input.ReadBytes(length);
                if (data != null && data.Length != length) break;
                lock (Gate) {
                    Pending request;
                    if (Requests.TryGetValue(id, out request)) {
                        request.Data = data;
                        request.Done = true;
                        Monitor.PulseAll(Gate);
                    } else if (data != null) Array.Clear(data, 0, data.Length);
                }
            }
        } catch (IOException) {
        } finally {
            lock (Gate) {
                closed = true;
                Monitor.PulseAll(Gate);
            }
            PostThreadMessage(uiThread, 0x12, UIntPtr.Zero, IntPtr.Zero);
        }
    }

    static void Send(uint id, int index, long offset, int length) {
        lock (OutputGate) {
            output.Write(id);
            output.Write(index);
            output.Write(offset);
            output.Write(length);
            output.Flush();
        }
    }

    static byte[] ReadRemote(int index, long offset, int length) {
        uint id;
        var request = new Pending();
        lock (Gate) {
            if (closed || Requests.Count >= 16) throw Failed(Reverted);
            id = ++nextId;
            Requests.Add(id, request);
        }
        try {
            Send(id, index, offset, length);
            long deadline = DateTime.UtcNow.Ticks + TimeSpan.FromSeconds(20).Ticks;
            lock (Gate) {
                while (!request.Done && !closed) {
                    long remaining = deadline - DateTime.UtcNow.Ticks;
                    if (remaining <= 0) break;
                    Monitor.Wait(Gate, TimeSpan.FromTicks(remaining));
                }
                if (closed || request.Data == null) throw Failed(Reverted);
                return request.Data;
            }
        } catch (IOException) { throw Failed(Reverted); }
        finally { lock (Gate) Requests.Remove(id); }
    }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class VirtualFiles : ComDataObject {
        readonly byte[] descriptors;
        readonly int count;

        public VirtualFiles(byte[] descriptors, int count) {
            this.descriptors = descriptors;
            this.count = count;
        }

        bool File(int index) {
            return index >= 0 && index < count
                && (BitConverter.ToUInt32(descriptors, 4 + index * DescriptorSize + 36) & 0x10) == 0;
        }

        static FORMATETC Format(short kind, TYMED medium) {
            return new FORMATETC { cfFormat = kind, dwAspect = DVASPECT.DVASPECT_CONTENT, lindex = -1, tymed = medium };
        }

        static STGMEDIUM Memory(byte[] data) {
            var handle = GlobalAlloc(2, (UIntPtr)data.Length);
            if (handle == IntPtr.Zero) throw new OutOfMemoryException();
            IntPtr pointer = GlobalLock(handle);
            if (pointer == IntPtr.Zero) {
                GlobalFree(handle);
                throw new OutOfMemoryException();
            }
            try { Marshal.Copy(data, 0, pointer, data.Length); }
            finally { GlobalUnlock(handle); }
            return new STGMEDIUM { tymed = TYMED.TYMED_HGLOBAL, unionmember = handle };
        }

        public int QueryGetData(ref FORMATETC format) {
            if (format.dwAspect != DVASPECT.DVASPECT_CONTENT) return FormatError;
            if (format.cfFormat == contentsFormat) {
                return (format.tymed & TYMED.TYMED_ISTREAM) != 0
                    && (format.lindex == -1 || File(format.lindex)) ? 0 : FormatError;
            }
            return (format.cfFormat == groupFormat || format.cfFormat == effectFormat)
                && (format.tymed & TYMED.TYMED_HGLOBAL) != 0 ? 0 : FormatError;
        }

        public void GetData(ref FORMATETC format, out STGMEDIUM medium) {
            if (QueryGetData(ref format) != 0) throw Failed(FormatError);
            if (format.cfFormat == groupFormat) medium = Memory(descriptors);
            else if (format.cfFormat == effectFormat) medium = Memory(BitConverter.GetBytes(1));
            else {
                int index = format.lindex == -1 && count == 1 ? 0 : format.lindex;
                if (!File(index)) throw Failed(FormatError);
                int offset = 4 + index * DescriptorSize;
                uint flags = BitConverter.ToUInt32(descriptors, offset);
                long size = (flags & 0x40) == 0 ? -1
                    : (long)BitConverter.ToUInt32(descriptors, offset + 64) * 0x100000000L
                      + BitConverter.ToUInt32(descriptors, offset + 68);
                var stream = new RemoteStream(index, size, 0);
                medium = new STGMEDIUM { tymed = TYMED.TYMED_ISTREAM,
                    unionmember = Marshal.GetComInterfaceForObject(stream, typeof(IStream)) };
            }
        }

        public IEnumFORMATETC EnumFormatEtc(DATADIR direction) {
            if (direction != DATADIR.DATADIR_GET) throw Failed(FormatError);
            FORMATETC[] values = { Format(groupFormat, TYMED.TYMED_HGLOBAL),
                Format(contentsFormat, TYMED.TYMED_ISTREAM), Format(effectFormat, TYMED.TYMED_HGLOBAL) };
            IEnumFORMATETC enumerator;
            Marshal.ThrowExceptionForHR(SHCreateStdEnumFmtEtc((uint)values.Length, values, out enumerator));
            return enumerator;
        }

        public int GetCanonicalFormatEtc(ref FORMATETC formatIn, out FORMATETC formatOut) {
            formatOut = formatIn;
            formatOut.ptd = IntPtr.Zero;
            return 0x00040130;
        }
        public void GetDataHere(ref FORMATETC format, ref STGMEDIUM medium) { throw Failed(FormatError); }
        public void SetData(ref FORMATETC format, ref STGMEDIUM medium, bool release) { throw Failed(FormatError); }
        public int DAdvise(ref FORMATETC format, ADVF flags, IAdviseSink sink, out int connection) {
            connection = 0;
            return unchecked((int)0x80040003);
        }
        public void DUnadvise(int connection) { throw Failed(unchecked((int)0x80040003)); }
        public int EnumDAdvise(out IEnumSTATDATA enumerator) {
            enumerator = null;
            return unchecked((int)0x80040003);
        }
    }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class RemoteStream : IStream {
        readonly int index;
        long size, position;

        public RemoteStream(int index, long size, long position) {
            this.index = index;
            this.size = size;
            this.position = position;
        }

        long Length() {
            if (size < 0) {
                byte[] data = ReadRemote(index, 0, -1);
                if (data.Length != 8) throw Failed(Reverted);
                size = BitConverter.ToInt64(data, 0);
                if (size < 0 || size > 9007199254740991L) throw Failed(Reverted);
            }
            return size;
        }

        int ReadBytes(byte[] buffer, int count) {
            long left = Length() - position;
            if (left <= 0 || count == 0) return 0;
            int wanted = (int)Math.Min(left, count);
            int read = 0;
            while (read < wanted) {
                int length = Math.Min(Chunk, wanted - read);
                byte[] data = ReadRemote(index, position, length);
                try {
                    if (data.Length == 0 || data.Length > length) throw Failed(Reverted);
                    Buffer.BlockCopy(data, 0, buffer, read, data.Length);
                    position += data.Length;
                    read += data.Length;
                } finally { Array.Clear(data, 0, data.Length); }
            }
            return read;
        }

        public void Read(byte[] buffer, int count, IntPtr result) {
            int read = ReadBytes(buffer, count);
            if (result != IntPtr.Zero) Marshal.WriteInt32(result, read);
        }

        public void Seek(long move, int origin, IntPtr result) {
            if (origin < 0 || origin > 2) throw Failed(AccessDenied);
            long start = origin == 0 ? 0 : origin == 1 ? position : Length();
            if (move < -start || move > Int64.MaxValue - start) throw Failed(AccessDenied);
            position = start + move;
            if (result != IntPtr.Zero) Marshal.WriteInt64(result, position);
        }

        public void CopyTo(IStream stream, long count, IntPtr read, IntPtr written) {
            if (count < 0) throw Failed(AccessDenied);
            byte[] buffer = new byte[Chunk];
            long copied = 0;
            IntPtr bytesWritten = Marshal.AllocCoTaskMem(4);
            try {
                while (copied < count) {
                    int length = ReadBytes(buffer, (int)Math.Min(Chunk, count - copied));
                    if (length == 0) break;
                    Marshal.WriteInt32(bytesWritten, 0);
                    stream.Write(buffer, length, bytesWritten);
                    if (Marshal.ReadInt32(bytesWritten) != length) throw Failed(Reverted);
                    copied += length;
                }
            } finally {
                Array.Clear(buffer, 0, buffer.Length);
                Marshal.FreeCoTaskMem(bytesWritten);
                if (read != IntPtr.Zero) Marshal.WriteInt64(read, copied);
                if (written != IntPtr.Zero) Marshal.WriteInt64(written, copied);
            }
        }

        public void Stat(out System.Runtime.InteropServices.ComTypes.STATSTG info, int flags) {
            info = new System.Runtime.InteropServices.ComTypes.STATSTG { type = 2, cbSize = Length() };
        }
        public void Clone(out IStream stream) { stream = new RemoteStream(index, size, position); }
        public void Commit(int flags) { }
        public void Write(byte[] data, int length, IntPtr written) { throw Failed(AccessDenied); }
        public void SetSize(long value) { throw Failed(AccessDenied); }
        public void Revert() { throw Failed(AccessDenied); }
        public void LockRegion(long offset, long count, int mode) { throw Failed(AccessDenied); }
        public void UnlockRegion(long offset, long count, int mode) { throw Failed(AccessDenied); }
    }
}
