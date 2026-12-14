using System;
using System.Collections.Concurrent;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// The RDPDR and NDR formats stay in JavaScript. This helper only accepts
// length-prefixed PC/SC calls through its inherited pipes.
internal static class SmartcardBridge
{
    private const uint InvalidHandle = 0x80100003;
    private const uint InvalidParameter = 0x80100004;
    private const uint InsufficientBuffer = 0x80100008;
    private const uint Unsupported = 0x80100022;
    private const uint Busy = 0x80100031;
    private const uint Timeout = 0x8010000a;
    private const int BufferLimit = 66560;
    private const uint GetFeatures = 0x00313520;
    private const string WinSCard = "winscard.dll";

    private sealed class Card
    {
        public readonly uint Context;
        public readonly IntPtr Handle;
        public volatile uint VerifyPin;
        public uint Transmits;
        public Card(uint context, IntPtr handle) { Context = context; Handle = handle; }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ReaderState
    {
        [MarshalAs(UnmanagedType.LPWStr)] public string Name;
        public IntPtr UserData;
        public uint Current, Event, AtrLength;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 36)] public byte[] Atr;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct AtrMask
    {
        public uint Length;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 36)] public byte[] Atr;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 36)] public byte[] Mask;
    }

    [DllImport(WinSCard, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint SCardLocateCardsByATRW(IntPtr context, [In] AtrMask[] masks, uint maskCount,
        [In, Out] ReaderState[] states, uint stateCount);

    [DllImport(WinSCard)] private static extern uint SCardEstablishContext(uint scope, IntPtr reserved1, IntPtr reserved2, out IntPtr context);
    [DllImport(WinSCard)] private static extern uint SCardReleaseContext(IntPtr context);
    [DllImport(WinSCard)] private static extern uint SCardIsValidContext(IntPtr context);
    [DllImport(WinSCard)] private static extern uint SCardCancel(IntPtr context);
    [DllImport(WinSCard)] private static extern uint SCardListReadersW(IntPtr context, byte[] groups, [Out] byte[] names, ref uint length);
    [DllImport(WinSCard)] private static extern uint SCardListReaderGroupsW(IntPtr context, [Out] byte[] groups, ref uint length);
    [DllImport(WinSCard, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint SCardGetStatusChangeW(IntPtr context, uint timeout, [In, Out] ReaderState[] states, uint count);
    [DllImport(WinSCard, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint SCardConnectW(IntPtr context, string reader, uint share, uint protocols, out IntPtr card, out uint active);
    [DllImport(WinSCard)] private static extern uint SCardReconnect(IntPtr card, uint share, uint protocols, uint disposition, out uint active);
    [DllImport(WinSCard)] private static extern uint SCardDisconnect(IntPtr card, uint disposition);
    [DllImport(WinSCard)] private static extern uint SCardBeginTransaction(IntPtr card);
    [DllImport(WinSCard)] private static extern uint SCardEndTransaction(IntPtr card, uint disposition);
    [DllImport(WinSCard)] private static extern uint SCardStatusW(IntPtr card, [Out] byte[] names, ref uint length,
        out uint state, out uint protocol, [Out] byte[] atr, ref uint atrLength);
    [DllImport(WinSCard)] private static extern uint SCardGetAttrib(IntPtr card, uint id, [Out] byte[] data, ref uint length);
    [DllImport(WinSCard)] private static extern uint SCardControl(IntPtr card, uint code, byte[] input, uint inputLength,
        [Out] byte[] output, uint outputLength, out uint returned);
    [DllImport(WinSCard)] private static extern uint SCardTransmit(IntPtr card, byte[] sendPci, byte[] input, uint inputLength,
        [In, Out] byte[] receivePci, [Out] byte[] output, ref uint length);

    private static readonly ConcurrentDictionary<uint, IntPtr> Contexts = new ConcurrentDictionary<uint, IntPtr>();
    private static readonly ConcurrentDictionary<uint, Card> Cards = new ConcurrentDictionary<uint, Card>();
    private static readonly SmartcardNla Nla = new SmartcardNla();
    private static int nextHandle, active;
    private static readonly object OutputLock = new object();

    private static uint NextHandle() { return unchecked((uint)Interlocked.Increment(ref nextHandle)); }
    private static Encoding NameEncoding(bool wide) { return wide ? Encoding.Unicode : Encoding.Default; }

    private static byte[] ReadBlob(BinaryReader input, int maximum = BufferLimit)
    {
        var length = input.ReadUInt32();
        if (length > maximum) throw new InvalidDataException();
        var data = input.ReadBytes((int)length);
        if (data.Length != length)
        {
            Array.Clear(data, 0, data.Length);
            throw new EndOfStreamException();
        }
        return data;
    }

    private static string ReadName(BinaryReader input, bool wide)
    {
        return NameEncoding(wide).GetString(ReadBlob(input, 2048)).TrimEnd('\0');
    }

    private static byte[] Multistring(byte[] utf16, uint units, bool wide)
    {
        if (units > utf16.Length / 2) throw new InvalidDataException();
        return NameEncoding(wide).GetBytes(Encoding.Unicode.GetString(utf16, 0, checked((int)units * 2)));
    }

    private static uint List(uint operation, IntPtr context, BinaryReader input, BinaryWriter output)
    {
        bool noBuffer = input.ReadUInt32() != 0;
        uint capacity = input.ReadUInt32();
        byte[] groups = ReadBlob(input);
        bool groupsOnly = operation == 0x90020 || operation == 0x90024;
        bool wide = operation == 0x90024 || operation == 0x9002c;
        if (groups.Length != 0)
        {
            string names = NameEncoding(wide).GetString(groups);
            if (!names.EndsWith("\0\0", StringComparison.Ordinal)) return InvalidParameter;
            groups = Encoding.Unicode.GetBytes(names);
        }
        var buffer = new byte[65536];
        uint units = (uint)buffer.Length / 2;
        uint result = groupsOnly
            ? SCardListReaderGroupsW(context, buffer, ref units)
            : SCardListReadersW(context, groups.Length == 0 ? null : groups, buffer, ref units);
        if (result != 0) return result;
        var namesBuffer = Multistring(buffer, units, wide);
        // A null buffer is a size query, signalled on RDPESC by returning the list.
        if (!noBuffer && namesBuffer.Length / (wide ? 2 : 1) > capacity) return InsufficientBuffer;
        output.Write(namesBuffer);
        return 0;
    }

    private static uint Change(IntPtr context, bool wide, bool locate, BinaryReader input, BinaryWriter output)
    {
        uint timeout = input.ReadUInt32(), count = input.ReadUInt32(), maskCount = input.ReadUInt32();
        if (count > 11 || maskCount > 800 || (!locate && maskCount != 0)) return InvalidParameter;
        if (count == 0) return 0;
        var masks = new AtrMask[maskCount];
        for (int i = 0; i < masks.Length; i++)
        {
            uint length = input.ReadUInt32();
            if (length > 36) return InvalidParameter;
            masks[i] = new AtrMask { Length = length, Atr = input.ReadBytes(36), Mask = input.ReadBytes(36) };
        }
        var states = new ReaderState[count];
        for (int i = 0; i < states.Length; i++)
        {
            uint current = input.ReadUInt32();
            states[i] = new ReaderState { Name = ReadName(input, wide), Current = current, Atr = new byte[36] };
        }
        uint result = locate
            ? SCardLocateCardsByATRW(context, masks, maskCount, states, count)
            : SCardGetStatusChangeW(context, timeout, states, count);
        if (result == 0 || result == Timeout)
        {
            foreach (var state in states)
            {
                output.Write(state.Current);
                output.Write(state.Event);
                output.Write(Math.Min(state.AtrLength, 36));
                output.Write(state.Atr);
            }
        }
        return result;
    }

    private static uint Status(uint operation, Card card, BinaryReader input, BinaryWriter output)
    {
        bool noBuffer = input.ReadUInt32() != 0;
        uint nameCapacity = input.ReadUInt32(), atrCapacity = input.ReadUInt32();
        var names = new byte[65536];
        uint nameUnits = (uint)names.Length / 2;
        var atr = new byte[32];
        uint atrLength = (uint)atr.Length;
        uint state, protocol;
        uint result = SCardStatusW(card.Handle, names, ref nameUnits, out state, out protocol, atr, ref atrLength);
        if (result != 0) return result;
        if (atrLength > atr.Length) return InsufficientBuffer;
        if (operation == 0x900c4 && noBuffer) atrLength = 0;
        if (atrCapacity != 0 && atrLength > atrCapacity) return InsufficientBuffer;
        output.Write(state);
        output.Write(protocol);
        output.Write(atrLength);
        output.Write(atr, 0, (int)atrLength);
        if (operation != 0x900c4)
        {
            bool wide = operation == 0x900cc;
            var list = Multistring(names, nameUnits, wide);
            if (!noBuffer && list.Length / (wide ? 2 : 1) > nameCapacity) return InsufficientBuffer;
            output.Write(list);
        }
        return 0;
    }

    private static uint BufferCall(bool control, Card card, BinaryReader input, BinaryWriter output)
    {
        uint code = input.ReadUInt32();
        bool noOutput = input.ReadUInt32() != 0;
        uint length = input.ReadUInt32();
        byte[] data = ReadBlob(input);
        byte[] response = null;
        try
        {
            if (noOutput) length = 0;
            if (length == uint.MaxValue) length = BufferLimit;
            if (length > BufferLimit) return InvalidParameter;
            // Allow standard feature discovery and the PIN-pad VerifyDirect feature
            // returned by this specific reader. Other vendor driver IOCTLs stay local.
            if (control && code != GetFeatures && (card.VerifyPin == 0 || code != card.VerifyPin)) return Unsupported;
            response = new byte[length];
            uint result = control
                ? SCardControl(card.Handle, code, data, (uint)data.Length, response, length, out length)
                : SCardGetAttrib(card.Handle, code, noOutput ? null : response, ref length);
            if (result != 0) return result;
            if (noOutput && !control)
            {
                output.Write(length);
                return 0;
            }
            if (length > response.Length) return InsufficientBuffer;
            if (control && code == GetFeatures)
            {
                card.VerifyPin = 0;
                for (int i = 0; i + 6 <= length && response[i + 1] == 4; i += 6)
                {
                    if (response[i] == 6)
                        card.VerifyPin = ((uint)response[i + 2] << 24) | ((uint)response[i + 3] << 16)
                            | ((uint)response[i + 4] << 8) | response[i + 5];
                }
            }
            output.Write(response, 0, (int)length);
            return 0;
        }
        finally
        {
            Array.Clear(data, 0, data.Length);
            if (response != null) Array.Clear(response, 0, response.Length);
        }
    }

    private static byte[] Pci(uint protocol, int extraLength)
    {
        var pci = new byte[8 + extraLength];
        Buffer.BlockCopy(BitConverter.GetBytes(protocol), 0, pci, 0, 4);
        Buffer.BlockCopy(BitConverter.GetBytes(pci.Length), 0, pci, 4, 4);
        return pci;
    }

    private static uint Transmit(Card card, BinaryReader input, BinaryWriter output)
    {
        uint protocol = input.ReadUInt32();
        bool noOutput = input.ReadUInt32() != 0;
        uint length = input.ReadUInt32();
        bool usePci = input.ReadUInt32() != 0;
        uint extraCapacity = input.ReadUInt32();
        if (length > BufferLimit || extraCapacity > 1024 || noOutput) return InvalidParameter;
        byte[] extra = ReadBlob(input, 1024), data = null, result = null, sendPci = null, receivePci = null;
        try
        {
            data = ReadBlob(input);
            result = new byte[length];
            sendPci = Pci(protocol, extra.Length);
            Buffer.BlockCopy(extra, 0, sendPci, 8, extra.Length);
            receivePci = usePci ? Pci(0, (int)extraCapacity) : null;
            uint status = SCardTransmit(card.Handle, sendPci, data, (uint)data.Length, receivePci, result, ref length);
            if (status != 0) return status;
            if (length > result.Length) return InsufficientBuffer;
            uint pciSize = usePci ? BitConverter.ToUInt32(receivePci, 4) : 8;
            if (pciSize < 8 || pciSize > 8 + extraCapacity) return InvalidParameter;
            uint pciExtra = pciSize - 8;
            output.Write(usePci ? BitConverter.ToUInt32(receivePci, 0) : 0);
            output.Write(pciExtra);
            if (pciExtra != 0) output.Write(receivePci, 8, (int)pciExtra);
            output.Write(result, 0, (int)length);
            lock (card) card.Transmits++;
            return 0;
        }
        finally
        {
            foreach (var secret in new[] { extra, data, result, sendPci, receivePci })
                if (secret != null) Array.Clear(secret, 0, secret.Length);
        }
    }

    private static uint Invoke(uint operation, BinaryReader input, BinaryWriter output)
    {
        if (operation >= SmartcardNla.Select && operation <= SmartcardNla.Start) return Nla.Invoke(operation, input, output);
        IntPtr context;
        if (operation == 0x90014 || operation == 0x900e0)
        {
            uint scope = operation == 0x90014 ? input.ReadUInt32() : 0;
            if (scope > 2) return InvalidParameter;
            if (Contexts.Count >= 64 && operation == 0x90014) return Busy;
            uint result = SCardEstablishContext(scope, IntPtr.Zero, IntPtr.Zero, out context);
            if (result != 0) return result;
            if (operation == 0x900e0) return SCardReleaseContext(context);
            var id = NextHandle();
            Contexts[id] = context;
            output.Write(id);
            return 0;
        }

        uint contextId = input.ReadUInt32();
        if (!Contexts.TryGetValue(contextId, out context)) return InvalidHandle;
        switch (operation)
        {
            case 0x90018:
                SCardCancel(context);
                uint released = SCardReleaseContext(context);
                if (released == 0)
                {
                    Contexts.TryRemove(contextId, out context);
                    foreach (var pair in Cards)
                    {
                        Card removed;
                        if (pair.Value.Context == contextId) Cards.TryRemove(pair.Key, out removed);
                    }
                }
                return released;
            case 0x9001c: return SCardIsValidContext(context);
            case 0x900a8: return SCardCancel(context);
            case 0x90020: case 0x90024: case 0x90028: case 0x9002c:
                return List(operation, context, input, output);
            case 0x900a0: case 0x900a4:
                return Change(context, operation == 0x900a4, false, input, output);
            case 0x900e8: case 0x900ec:
                return Change(context, operation == 0x900ec, true, input, output);
            case 0x900ac: case 0x900b0:
                if (Cards.Count >= 128) return Busy;
                uint share = input.ReadUInt32(), protocols = input.ReadUInt32();
                var name = ReadName(input, operation == 0x900b0);
                IntPtr handle;
                uint protocol;
                uint result = SCardConnectW(context, name, share, protocols, out handle, out protocol);
                if (result != 0) return result;
                var id = NextHandle();
                Cards[id] = new Card(contextId, handle);
                output.Write(protocol);
                output.Write(id);
                return 0;
        }

        uint cardId = input.ReadUInt32();
        Card card;
        if (!Cards.TryGetValue(cardId, out card) || card.Context != contextId) return InvalidHandle;
        switch (operation)
        {
            case 0x900b4:
                uint activeProtocol;
                uint result = SCardReconnect(card.Handle, input.ReadUInt32(), input.ReadUInt32(), input.ReadUInt32(), out activeProtocol);
                if (result == 0) output.Write(activeProtocol);
                return result;
            case 0x900b8:
                uint disconnected = SCardDisconnect(card.Handle, input.ReadUInt32());
                if (disconnected == 0) Cards.TryRemove(cardId, out card);
                return disconnected;
            case 0x900bc: return SCardBeginTransaction(card.Handle);
            case 0x900c0: return SCardEndTransaction(card.Handle, input.ReadUInt32());
            case 0x900c4: case 0x900c8: case 0x900cc: return Status(operation, card, input, output);
            case 0x900d0: return Transmit(card, input, output);
            case 0x900d4: case 0x900d8: return BufferCall(operation == 0x900d4, card, input, output);
            case 0x90100:
                lock (card) output.Write(card.Transmits);
                return 0;
            default: return Unsupported;
        }
    }

    private static void Respond(BinaryWriter output, byte[] frame)
    {
        using (var input = new BinaryReader(new MemoryStream(frame, false)))
        using (var bytes = new MemoryStream())
        using (var payload = new BinaryWriter(bytes))
        {
            uint id = input.ReadUInt32(), operation = input.ReadUInt32();
            uint result;
            try { result = Invoke(operation, input, payload); }
            catch (Exception) { result = InvalidParameter; bytes.SetLength(0); }
            finally { Array.Clear(frame, 0, frame.Length); }
            try
            {
                // On errors other than status-change timeout, no data accompanies the PC/SC code.
                int size = result == 0 || result == Timeout ? checked((int)bytes.Length) : 0;
                lock (OutputLock)
                {
                    output.Write(size + 8);
                    output.Write(id);
                    output.Write(result);
                    output.Write(bytes.GetBuffer(), 0, size);
                    output.Flush();
                }
            }
            catch (IOException) { Environment.Exit(0); }
            finally { Array.Clear(bytes.GetBuffer(), 0, bytes.GetBuffer().Length); }
        }
    }

    private static int Main()
    {
        int workers, callbacks;
        ThreadPool.GetMinThreads(out workers, out callbacks);
        ThreadPool.SetMinThreads(Math.Max(workers, 32), callbacks);
        var input = new BinaryReader(Console.OpenStandardInput());
        var output = new BinaryWriter(Console.OpenStandardOutput());
        try
        {
            while (true)
            {
                int length = input.ReadInt32();
                if (length < 8 || length > BufferLimit + 4096) return 1;
                byte[] frame = input.ReadBytes(length);
                if (frame.Length != length) return 1;
                if (Interlocked.Increment(ref active) > 32) return 1;
                ThreadPool.QueueUserWorkItem(_ =>
                {
                    try { Respond(output, frame); }
                    finally { Interlocked.Decrement(ref active); }
                });
            }
        }
        catch (IOException) { return 0; }
    }
}
