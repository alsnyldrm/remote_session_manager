using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class PrinterBridge
{
    private const int Limit = 1024 * 1024 + 64;
    private const uint Invalid = 0xc000000d, Failed = 0xc0000001, InvalidHandle = 0xc0000008;
    private static readonly List<Printer> Printers = new List<Printer>();
    private static readonly Dictionary<uint, Job> Jobs = new Dictionary<uint, Job>();
    private static uint nextId;

    private sealed class Printer
    {
        public string Name, Driver;
        public bool Default, Network;
    }

    private sealed class Job
    {
        public IntPtr Handle;
        public uint Printer;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PrinterInfo
    {
        public IntPtr Server, Name, Share, Port, Driver, Comment, Location, DevMode, Separator, Processor, DataType, Parameters, Security;
        public uint Attributes, Priority, DefaultPriority, StartTime, UntilTime, Status, Jobs, AveragePages;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DocInfo
    {
        [MarshalAs(UnmanagedType.LPWStr)] public string Name, Output, Type;
    }

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool EnumPrintersW(uint flags, string name, uint level, IntPtr data, uint capacity, out uint needed, out uint count);
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool GetDefaultPrinterW(StringBuilder printer, ref uint length);
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool OpenPrinterW(string name, out IntPtr printer, IntPtr defaults);
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint StartDocPrinterW(IntPtr printer, uint level, ref DocInfo info);
    [DllImport("winspool.drv")] private static extern bool WritePrinter(IntPtr printer, byte[] data, uint length, out uint written);
    [DllImport("winspool.drv")] private static extern bool EndDocPrinter(IntPtr printer);
    [DllImport("winspool.drv")] private static extern bool AbortPrinter(IntPtr printer);
    [DllImport("winspool.drv")] private static extern bool ClosePrinter(IntPtr printer);

    private static uint ListPrinters(BinaryWriter output)
    {
        if (Jobs.Count != 0) return Invalid;
        Printers.Clear();
        uint length = 0;
        GetDefaultPrinterW(null, ref length);
        var defaultName = new StringBuilder((int)Math.Min(length, 4096));
        if (length <= 4096 && length > 0) GetDefaultPrinterW(defaultName, ref length);
        uint needed, count;
        EnumPrintersW(6, null, 2, IntPtr.Zero, 0, out needed, out count);
        if (needed > 0 && needed <= 16 * 1024 * 1024)
        {
            IntPtr data = Marshal.AllocHGlobal((int)needed);
            try
            {
                if (!EnumPrintersW(6, null, 2, data, needed, out needed, out count)) return Failed;
                int size = Marshal.SizeOf(typeof(PrinterInfo));
                if (count > needed / size) return Failed;
                for (int i = 0; i < count && Printers.Count < 32; i++)
                {
                    var item = (PrinterInfo)Marshal.PtrToStructure(IntPtr.Add(data, i * size), typeof(PrinterInfo));
                    string name = Marshal.PtrToStringUni(item.Name), driver = Marshal.PtrToStringUni(item.Driver);
                    if (String.IsNullOrEmpty(name) || String.IsNullOrEmpty(driver) || name.Length > 255 || driver.Length > 255) continue;
                    if (Printers.Exists(printer => String.Equals(printer.Name, name, StringComparison.OrdinalIgnoreCase))) continue;
                    Printers.Add(new Printer { Name = name, Driver = driver,
                        Default = String.Equals(name, defaultName.ToString(), StringComparison.OrdinalIgnoreCase),
                        Network = (item.Attributes & 0x10) != 0 });
                }
            }
            finally { Marshal.FreeHGlobal(data); }
        }
        output.Write((uint)Printers.Count);
        foreach (var printer in Printers)
        {
            output.Write((printer.Default ? 2u : 0u) | (printer.Network ? 4u : 0u));
            WriteName(output, printer.Driver);
            WriteName(output, printer.Name);
        }
        return 0;
    }

    private static void WriteName(BinaryWriter output, string text)
    {
        byte[] bytes = Encoding.Unicode.GetBytes(text + "\0");
        output.Write((uint)bytes.Length);
        output.Write(bytes);
    }

    private static uint Execute(uint operation, BinaryReader input, BinaryWriter output)
    {
        if (operation == 0) return ListPrinters(output);
        if (operation == 4) { AbortAll(); return 0; }
        uint printer = input.ReadUInt32();
        if (printer >= Printers.Count) return Invalid;
        if (operation == 1)
        {
            if (Jobs.Count >= 32) return Failed;
            IntPtr handle;
            if (!OpenPrinterW(Printers[(int)printer].Name, out handle, IntPtr.Zero)) return Failed;
            var doc = new DocInfo { Name = "Remote Session Manager", Type = "RAW", Output = null };
            if (StartDocPrinterW(handle, 1, ref doc) == 0) { ClosePrinter(handle); return Failed; }
            Jobs[++nextId] = new Job { Handle = handle, Printer = printer };
            output.Write(nextId);
            return 0;
        }
        uint jobId = input.ReadUInt32();
        Job job;
        if (!Jobs.TryGetValue(jobId, out job) || job.Printer != printer) return InvalidHandle;
        if (operation == 2)
        {
            var data = input.ReadBytes((int)(input.BaseStream.Length - input.BaseStream.Position));
            try
            {
                uint written;
                if (!WritePrinter(job.Handle, data, (uint)data.Length, out written) || written != data.Length)
                {
                    AbortPrinter(job.Handle);
                    ClosePrinter(job.Handle);
                    Jobs.Remove(jobId);
                    return Failed;
                }
                output.Write(written);
                return 0;
            }
            finally { Array.Clear(data, 0, data.Length); }
        }
        if (operation != 3) return Invalid;
        Jobs.Remove(jobId);
        try
        {
            if (EndDocPrinter(job.Handle)) return 0;
            AbortPrinter(job.Handle);
            return Failed;
        }
        finally { ClosePrinter(job.Handle); }
    }

    private static void AbortAll()
    {
        foreach (var job in Jobs.Values) { AbortPrinter(job.Handle); ClosePrinter(job.Handle); }
        Jobs.Clear();
    }

    private static int Main()
    {
        using (var input = new BinaryReader(Console.OpenStandardInput()))
        using (var output = new BinaryWriter(Console.OpenStandardOutput()))
        try
        {
            while (true)
            {
                int length = input.ReadInt32();
                if (length < 8 || length > Limit) return 1;
                var frame = input.ReadBytes(length);
                if (frame.Length != length) return 1;
                try
                {
                    using (var request = new BinaryReader(new MemoryStream(frame, false)))
                    using (var reply = new MemoryStream())
                    using (var data = new BinaryWriter(reply))
                    {
                        uint id = request.ReadUInt32(), operation = request.ReadUInt32();
                        uint status;
                        try { status = Execute(operation, request, data); }
                        catch (Exception) { status = Failed; }
                        int size = status == 0 ? (int)reply.Length : 0;
                        output.Write(8 + size);
                        output.Write(id);
                        output.Write(status);
                        output.Write(reply.GetBuffer(), 0, size);
                        output.Flush();
                    }
                }
                finally { Array.Clear(frame, 0, frame.Length); }
            }
        }
        catch (IOException) { return 0; }
        finally { AbortAll(); }
    }
}
