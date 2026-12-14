using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

internal static class ClipboardSource {
    const int Chunk = 1024 * 1024;
    const int MaxFiles = 1600;
    const int MaxTextBytes = Chunk + 2;
    const uint TextSnapshot = UInt32.MaxValue;
    const uint DirectoryAttribute = 0x10, ReparsePoint = 0x400;
    static readonly Dictionary<uint, List<Entry>> Snapshots = new Dictionary<uint, List<Entry>>();
    static readonly Queue<uint> Order = new Queue<uint>();
    static uint sequence, snapshot;
    static bool observed;

    [StructLayout(LayoutKind.Sequential)]
    struct Info {
        public uint Attributes, CreatedLow, CreatedHigh, AccessedLow, AccessedHigh, WriteLow, WriteHigh;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    sealed class Entry {
        public string Path, Name;
        public Info Info;
        public bool Directory { get { return (Info.Attributes & DirectoryAttribute) != 0; } }
        public long Length { get { return (long)Info.SizeHigh * 0x100000000L + Info.SizeLow; } }
    }

    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr owner);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
    [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr memory);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr memory);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr memory);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern uint DragQueryFileW(IntPtr drop, uint index, StringBuilder name, uint capacity);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security,
        uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder path, uint length, uint flags);
    [DllImport("kernel32.dll")] static extern bool GetFileInformationByHandle(SafeFileHandle file, out Info info);
    [DllImport("kernel32.dll")] static extern uint GetFileType(SafeFileHandle file);

    static SafeFileHandle Open(string path, uint access, out Info info) {
        info = new Info();
        var handle = CreateFileW(path, access, 1, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
        if (handle.IsInvalid) { handle.Dispose(); return null; }
        var actual = new StringBuilder(32768);
        uint length = GetFinalPathNameByHandleW(handle, actual, (uint)actual.Capacity, 0);
        string normalized = actual.ToString();
        if (normalized.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) normalized = @"\\" + normalized.Substring(8);
        else if (normalized.StartsWith(@"\\?\", StringComparison.Ordinal)) normalized = normalized.Substring(4);
        if (length == 0 || length >= actual.Capacity || GetFileType(handle) != 1
            || !String.Equals(path, normalized, StringComparison.OrdinalIgnoreCase)
            || !GetFileInformationByHandle(handle, out info) || (info.Attributes & ReparsePoint) != 0) {
            handle.Dispose();
            return null;
        }
        return handle;
    }

    static void Walk(string path, string name, List<Entry> entries, HashSet<string> names) {
        if (name.Length == 0 || name.Length >= 260 || entries.Count >= MaxFiles || !names.Add(name)) throw new IOException();
        Info info;
        using (var handle = Open(path, 0x80, out info)) {
            if (handle == null) throw new IOException();
            var entry = new Entry { Path = path, Name = name, Info = info };
            if (entry.Length < 0 || entry.Length > 9007199254740991L) throw new IOException();
            entries.Add(entry);
            if (entry.Directory) {
                foreach (string child in System.IO.Directory.EnumerateFileSystemEntries(path)) {
                    Walk(child, name + "\\" + System.IO.Path.GetFileName(child), entries, names);
                }
            }
        }
    }

    static void Descriptor(BinaryWriter writer, Entry entry) {
        writer.Write(entry.Directory ? 0x8000403cu : 0x8000407cu);
        writer.Write(new byte[32]);
        writer.Write(entry.Directory ? DirectoryAttribute : 0x80);
        writer.Write(entry.Info.CreatedLow); writer.Write(entry.Info.CreatedHigh);
        writer.Write(entry.Info.AccessedLow); writer.Write(entry.Info.AccessedHigh);
        writer.Write(entry.Info.WriteLow); writer.Write(entry.Info.WriteHigh);
        writer.Write(entry.Directory ? 0 : entry.Info.SizeHigh);
        writer.Write(entry.Directory ? 0 : entry.Info.SizeLow);
        byte[] name = Encoding.Unicode.GetBytes(entry.Name);
        writer.Write(name);
        writer.Write(new byte[520 - name.Length]);
    }

    static void Text(BinaryWriter output) {
        IntPtr handle = GetClipboardData(13); // CF_UNICODETEXT
        if (handle == IntPtr.Zero) { output.Write(0u); return; }
        int length = (int)Math.Min((ulong)MaxTextBytes, GlobalSize(handle).ToUInt64()) & ~1;
        IntPtr address = GlobalLock(handle);
        if (address == IntPtr.Zero) { output.Write(0u); return; }
        byte[] text = new byte[length];
        try {
            Marshal.Copy(address, text, 0, length);
            for (int end = 0; end < length; end += 2) {
                if (text[end] != 0 || text[end + 1] != 0) continue;
                output.Write(end == 0 ? 0u : TextSnapshot);
                if (end != 0) output.Write(text, 0, end + 2);
                return;
            }
            output.Write(0u);
        } finally {
            Array.Clear(text, 0, text.Length);
            GlobalUnlock(handle);
        }
    }

    static uint Poll(BinaryWriter output) {
        uint current = GetClipboardSequenceNumber();
        if (observed && current == sequence) return 1;
        if (!OpenClipboard(IntPtr.Zero)) return 1;
        var roots = new List<string>();
        try {
            // Explorer files take priority over any text representation of the same clipboard.
            IntPtr drop = GetClipboardData(15); // CF_HDROP
            if (drop != IntPtr.Zero) {
                uint count = DragQueryFileW(drop, UInt32.MaxValue, null, 0);
                if (count > MaxFiles) return 2;
                for (uint i = 0; i < count; i++) {
                    uint length = DragQueryFileW(drop, i, null, 0);
                    if (length == 0 || length > 32760) return 2;
                    var name = new StringBuilder((int)length + 1);
                    if (DragQueryFileW(drop, i, name, (uint)name.Capacity) != length) return 1;
                    roots.Add(name.ToString());
                }
            }
            if (roots.Count == 0) Text(output);
            current = GetClipboardSequenceNumber();
        } finally { CloseClipboard(); }
        observed = true;
        sequence = current;
        if (roots.Count == 0) return 0;
        var entries = new List<Entry>();
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string root in roots) {
            bool drive = root.Length >= 3 && Char.IsLetter(root[0]) && root[1] == ':' && root[2] == '\\';
            bool unc = root.StartsWith(@"\\", StringComparison.Ordinal)
                && !root.StartsWith(@"\\?\", StringComparison.Ordinal) && !root.StartsWith(@"\\.\", StringComparison.Ordinal);
            if (!drive && !unc) return 2;
            string path = System.IO.Path.GetFullPath(root);
            Walk(path, System.IO.Path.GetFileName(path), entries, names);
        }
        if (current != GetClipboardSequenceNumber()) return 1;
        if (snapshot == TextSnapshot - 1) snapshot = 0;
        uint id = ++snapshot;
        Snapshots.Add(id, entries);
        Order.Enqueue(id);
        if (Order.Count > 12) Snapshots.Remove(Order.Dequeue());
        output.Write(id);
        output.Write((uint)entries.Count);
        foreach (var entry in entries) Descriptor(output, entry);
        return 0;
    }

    static bool SameFile(Entry entry, Info info) {
        return info.Volume == entry.Info.Volume && info.IndexLow == entry.Info.IndexLow && info.IndexHigh == entry.Info.IndexHigh
            && info.SizeLow == entry.Info.SizeLow && info.SizeHigh == entry.Info.SizeHigh
            && info.WriteLow == entry.Info.WriteLow && info.WriteHigh == entry.Info.WriteHigh;
    }

    static uint Read(BinaryReader input, BinaryWriter output) {
        uint id = input.ReadUInt32(), index = input.ReadUInt32();
        long offset = input.ReadInt64();
        int length = input.ReadInt32();
        List<Entry> entries;
        if (offset < 0 || length < 1 || length > Chunk || !Snapshots.TryGetValue(id, out entries) || index >= entries.Count) return 2;
        Entry entry = entries[(int)index];
        if (entry.Directory || offset > entry.Length || length > entry.Length - offset) return 2;
        Info info;
        using (var handle = Open(entry.Path, 0x80000000, out info)) {
            if (handle == null || !SameFile(entry, info)) return 2;
            using (var stream = new FileStream(handle, FileAccess.Read)) {
                stream.Position = offset;
                byte[] data = new byte[length];
                try {
                    for (int read = 0; read < length;) {
                        int part = stream.Read(data, read, length - read);
                        if (part == 0) return 2;
                        read += part;
                    }
                    output.Write(data);
                } finally { Array.Clear(data, 0, data.Length); }
            }
        }
        return 0;
    }

    internal static int Run() {
        using (var input = new BinaryReader(Console.OpenStandardInput()))
        using (var output = new BinaryWriter(Console.OpenStandardOutput()))
        try {
            while (true) {
                int length = input.ReadInt32();
                if (length < 8 || length > 32) return 1;
                byte[] data = input.ReadBytes(length);
                if (data.Length != length) return 1;
                using (var request = new BinaryReader(new MemoryStream(data, false)))
                using (var response = new MemoryStream())
                using (var result = new BinaryWriter(response)) {
                    uint id = request.ReadUInt32(), operation = request.ReadUInt32(), status = 2;
                    try {
                        if (operation == 0 && length == 8) status = Poll(result);
                        else if (operation == 1 && length == 28) status = Read(request, result);
                    } catch (IOException) { } catch (UnauthorizedAccessException) { } catch (ArgumentException) { }
                    int size = status == 0 ? (int)response.Length : 0;
                    output.Write(8 + size);
                    output.Write(id);
                    output.Write(status);
                    byte[] bytes = response.GetBuffer();
                    try { output.Write(bytes, 0, size); output.Flush(); }
                    finally { Array.Clear(bytes, 0, bytes.Length); }
                }
            }
        } catch (IOException) { return 0; }
    }
}
