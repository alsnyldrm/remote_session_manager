using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;

// The helper holds only the Windows Kerberos context and smart-card credentials.
// Node still owns the socket, TLS, SPNEGO message framing and CredSSP key binding.
internal sealed class SmartcardNla : IDisposable
{
    internal const uint Select = 0x10000, Step = 0x10001, Seal = 0x10002, Unseal = 0x10003,
        Delegate = 0x10004, Close = 0x10005, Start = 0x10006;
    private const int CertificateLogon = 13, CertificateUnlock = 15;
    // KERB_CERTIFICATE_LOGON layout for the x64 helper.
    private const int HeaderLength = 72, FlagsOffset = 56, CspLengthOffset = 60, CspPointerOffset = 64;
    private const uint RequireProperties = 0x00010012; // Mutual authentication, confidentiality, integrity.
    private const int Continue = 0x00090312;
    private const uint Invalid = 0x80090308, NoCard = 0x8010000c;
    private const int MaximumToken = 62000;
    private const string Security = "secur32.dll";
    private readonly object gate = new object();
    private IntPtr token;
    private Handle credential, context;
    private CardCredential card;
    private string target;
    private bool hasCredential, hasContext, ready;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PromptInfo
    {
        public int Size;
        public IntPtr Parent;
        [MarshalAs(UnmanagedType.LPWStr)] public string Message;
        [MarshalAs(UnmanagedType.LPWStr)] public string Caption;
        public IntPtr Banner;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct LsaString
    {
        public ushort Length, Capacity;
        public IntPtr Buffer;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TokenSource
    {
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 8)] public byte[] Name;
        public long Identifier;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Quotas
    {
        public UIntPtr PagedPool, NonPagedPool, MinimumWorkingSet, MaximumWorkingSet, PageFile;
        public long Time;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Handle
    {
        public IntPtr Lower, Upper;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SecBuffer
    {
        public int Length, Type;
        public IntPtr Data;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SecDescriptor
    {
        public int Version, Count;
        public IntPtr Buffers;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ContextSizes
    {
        public uint Token, Signature, Block, Trailer;
    }

    [DllImport("credui.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint CredUIPromptForWindowsCredentialsW(ref PromptInfo info, uint authError, ref uint authPackage,
        IntPtr input, uint inputLength, out IntPtr output, out uint outputLength, IntPtr save, uint flags);
    [DllImport("advapi32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern bool CredIsProtectedW(IntPtr input, out uint protection);
    [DllImport("advapi32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern bool CredUnprotectW(bool asSelf, IntPtr input, uint inputChars, IntPtr output, ref uint outputChars);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool AllocateLocallyUniqueId(out long identifier);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport(Security)] private static extern int LsaConnectUntrusted(out IntPtr lsa);
    [DllImport(Security)] private static extern int LsaDeregisterLogonProcess(IntPtr lsa);
    [DllImport(Security)] private static extern int LsaLookupAuthenticationPackage(IntPtr lsa, ref LsaString name, out uint package);
    [DllImport(Security)] private static extern int LsaFreeReturnBuffer(IntPtr buffer);
    [DllImport(Security)]
    private static extern int LsaLogonUser(IntPtr lsa, ref LsaString origin, uint logonType, uint package,
        byte[] auth, uint length, IntPtr groups, ref TokenSource source, out IntPtr profile, out uint profileLength,
        out long logonId, out IntPtr token, out Quotas limits, out int subStatus);
    [DllImport(Security, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int AcquireCredentialsHandleW(string principal, string package, int usage, IntPtr logonId,
        IntPtr authData, IntPtr getKey, IntPtr keyArgument, out Handle credential, out long expiry);
    [DllImport(Security, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int InitializeSecurityContextW(ref Handle credential, IntPtr existing, string target,
        uint flags, uint reserved1, uint representation, IntPtr input, uint reserved2, out Handle context,
        ref SecDescriptor output, out uint attributes, out long expiry);
    [DllImport(Security, ExactSpelling = true)]
    private static extern int QueryContextAttributesW(ref Handle context, int attribute, out ContextSizes sizes);
    [DllImport(Security)] private static extern int EncryptMessage(ref Handle context, uint qop, ref SecDescriptor message, uint sequence);
    [DllImport(Security)] private static extern int DecryptMessage(ref Handle context, ref SecDescriptor message, uint sequence, out uint qop);
    [DllImport(Security)] private static extern int DeleteSecurityContext(ref Handle context);
    [DllImport(Security)] private static extern int FreeCredentialsHandle(ref Handle credential);

    private sealed class AuthenticationError : Exception
    {
        public readonly uint Status;
        public AuthenticationError(uint status) { Status = status; }
    }

    private static void Check(int status)
    {
        if (status != 0) throw new AuthenticationError(unchecked((uint)status));
    }

    internal uint Invoke(uint operation, BinaryReader input, BinaryWriter output)
    {
        lock (gate)
        {
            try
            {
                if (operation == Close) { Release(); return 0; }
                if (operation == Select) { SelectCard(input); return 0; }
                if (operation == Start)
                {
                    if (input.BaseStream.Position != input.BaseStream.Length) return Invalid;
                    Begin();
                    return Negotiate(new byte[0], output);
                }
                if (!hasContext) return Invalid;
                if (operation == Step && !ready) return Negotiate(ReadBytes(input, MaximumToken), output);
                if (!ready) return Invalid;
                switch (operation)
                {
                    case Seal:
                        var binding = ReadBytes(input, 32);
                        if (binding.Length != 32) return Invalid;
                        Protect(binding, output);
                        return 0;
                    case Unseal:
                        OpenProof(ReadBytes(input, 1024), output);
                        return 0;
                    case Delegate:
                        if (card == null) return Invalid;
                        var delegated = card.Encode();
                        try { Protect(delegated, output); }
                        finally { Wipe(delegated); card.Dispose(); card = null; }
                        return 0;
                    default: return Invalid;
                }
            }
            catch (AuthenticationError error)
            {
                Release();
                return error.Status;
            }
            catch (Exception)
            {
                Release();
                return Invalid;
            }
        }
    }

    private static byte[] ReadBytes(BinaryReader input, int maximum)
    {
        var size = input.BaseStream.Length - input.BaseStream.Position;
        if (size < 0 || size > maximum) throw new AuthenticationError(Invalid);
        return input.ReadBytes((int)size);
    }

    private void SelectCard(BinaryReader input)
    {
        if (card != null || hasCredential || token != IntPtr.Zero) throw new AuthenticationError(Invalid);
        var parent = new IntPtr(input.ReadInt64());
        var host = Encoding.ASCII.GetString(ReadBytes(input, 253));
        if (!Regex.IsMatch(host, @"\A[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}\z"))
            throw new AuthenticationError(Invalid);
        target = "TERMSRV/" + host;

        IntPtr lsa;
        Check(LsaConnectUntrusted(out lsa));
        try { card = Prompt(parent, host, Package(lsa, "Negotiate")); }
        finally { LsaDeregisterLogonProcess(lsa); }
    }

    private void Begin()
    {
        if (card == null || hasCredential || token != IntPtr.Zero) throw new AuthenticationError(Invalid);
        IntPtr lsa;
        Check(LsaConnectUntrusted(out lsa));
        try
        {
            uint kerberos = Package(lsa, "Kerberos");
            var serialization = card.LogonSerialization();
            try { token = Logon(lsa, kerberos, serialization); }
            finally { Wipe(serialization); }
        }
        finally { LsaDeregisterLogonProcess(lsa); }

        long expiry;
        using (WindowsIdentity.Impersonate(token))
        {
            Check(AcquireCredentialsHandleW(null, "Kerberos", 2, IntPtr.Zero, IntPtr.Zero,
                IntPtr.Zero, IntPtr.Zero, out credential, out expiry));
        }
        hasCredential = true;
    }

    private static LsaString StringFor(string value)
    {
        return new LsaString { Length = (ushort)value.Length, Capacity = (ushort)(value.Length + 1),
            Buffer = Marshal.StringToHGlobalAnsi(value) };
    }

    private static uint Package(IntPtr lsa, string name)
    {
        var entry = StringFor(name);
        try
        {
            uint id;
            Check(LsaLookupAuthenticationPackage(lsa, ref entry, out id));
            return id;
        }
        finally { Marshal.FreeHGlobal(entry.Buffer); }
    }

    private static IntPtr Logon(IntPtr lsa, uint package, byte[] serialization)
    {
        var origin = StringFor("RSM");
        var source = new TokenSource { Name = Encoding.ASCII.GetBytes("RsmCard\0") };
        try
        {
            if (!AllocateLocallyUniqueId(out source.Identifier)) throw new AuthenticationError(Invalid);
            IntPtr profile, accessToken;
            long logonId;
            uint size;
            Quotas quotas;
            int subStatus;
            int result = LsaLogonUser(lsa, ref origin, 2, package, serialization, (uint)serialization.Length,
                IntPtr.Zero, ref source, out profile, out size, out logonId, out accessToken, out quotas, out subStatus);
            if (profile != IntPtr.Zero) LsaFreeReturnBuffer(profile);
            if (result == 0) return accessToken;
            if (accessToken != IntPtr.Zero) CloseHandle(accessToken);
            Check(subStatus == 0 ? result : subStatus);
            return IntPtr.Zero;
        }
        finally { Marshal.FreeHGlobal(origin.Buffer); }
    }

    private static CardCredential Prompt(IntPtr parent, string host, uint package)
    {
        var info = new PromptInfo {
            Size = Marshal.SizeOf(typeof(PromptInfo)), Parent = parent,
            Caption = "Remote Session Manager",
            Message = Environment.GetEnvironmentVariable("RSM_UI_LANGUAGE") != "tr"
                ? "Select your smart card certificate to connect to " + host + "."
                : host + " uzak masaüstü bağlantısı için akıllı kart sertifikanızı seçin."
        };
        IntPtr credentials;
        uint size;
        uint result = CredUIPromptForWindowsCredentialsW(ref info, 0, ref package, IntPtr.Zero, 0,
            out credentials, out size, IntPtr.Zero, 0x10); // Filter by authentication package, without saving.
        if (result != 0) throw new AuthenticationError(result);
        try
        {
            if (credentials == IntPtr.Zero || size < sizeof(int) || size > ushort.MaxValue) throw new AuthenticationError(Invalid);
            var bytes = new byte[size];
            Marshal.Copy(credentials, bytes, 0, bytes.Length);
            try { return new CardCredential(bytes); }
            finally { Wipe(bytes); }
        }
        finally
        {
            if (credentials != IntPtr.Zero)
            {
                for (uint offset = 0; offset < size; offset++) Marshal.WriteByte(credentials, checked((int)offset), 0);
                Marshal.FreeCoTaskMem(credentials);
            }
        }
    }

    private uint Negotiate(byte[] incoming, BinaryWriter output)
    {
        bool first = !hasContext;
        IntPtr previous = IntPtr.Zero;
        var reply = new byte[MaximumToken];
        try
        {
            if (!first)
            {
                if (incoming.Length == 0) return Invalid;
                previous = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Handle)));
                Marshal.StructureToPtr(context, previous, false);
            }
            using (var outbound = new Buffers(reply, 2))
            using (var inbound = first ? null : new Buffers(incoming, 2))
            using (WindowsIdentity.Impersonate(token))
            {
                Handle updated;
                uint attributes;
                long expiry;
                var desc = outbound.Descriptor;
                int status = InitializeSecurityContextW(ref credential, previous, target, RequireProperties, 0, 0,
                    first ? IntPtr.Zero : inbound.Pointer, 0, out updated, ref desc, out attributes, out expiry);
                if (status != 0 && status != Continue) Check(status);
                context = updated;
                hasContext = true;
                ready = status == 0;
                if (ready && (attributes & RequireProperties) != RequireProperties) throw new AuthenticationError(Invalid);
                var buffer = outbound.Read(0);
                if (buffer.Length < 0 || buffer.Length > reply.Length) throw new AuthenticationError(Invalid);
                output.Write(ready ? 1u : 0u);
                output.Write(reply, 0, buffer.Length);
                return 0;
            }
        }
        finally
        {
            if (previous != IntPtr.Zero) Marshal.FreeHGlobal(previous);
            Wipe(incoming);
            Wipe(reply);
        }
    }

    private void Protect(byte[] data, BinaryWriter output)
    {
        using (WindowsIdentity.Impersonate(token))
        {
            ContextSizes sizes;
            Check(QueryContextAttributesW(ref context, 0, out sizes)); // SECPKG_ATTR_SIZES
            if (sizes.Trailer > 4096 || sizes.Block > 4096) throw new AuthenticationError(Invalid);
            var header = new byte[sizes.Trailer];
            var padding = new byte[sizes.Block];
            using (var buffers = new Buffers(header, 2, data, 1, padding, 9))
            {
                var descriptor = buffers.Descriptor;
                Check(EncryptMessage(ref context, 0, ref descriptor, 0));
                WriteBuffer(output, buffers.Read(0), header);
                WriteBuffer(output, buffers.Read(1), data);
                WriteBuffer(output, buffers.Read(2), padding);
            }
        }
    }

    private static void WriteBuffer(BinaryWriter output, SecBuffer buffer, byte[] array)
    {
        if (buffer.Length < 0 || buffer.Length > array.Length) throw new AuthenticationError(Invalid);
        output.Write(array, 0, buffer.Length);
    }

    private void OpenProof(byte[] data, BinaryWriter output)
    {
        var proof = new byte[32];
        try
        {
            using (WindowsIdentity.Impersonate(token))
            using (var buffers = new Buffers(data, 10, new byte[0], 1)) // SECBUFFER_STREAM and SECBUFFER_DATA
            {
                var descriptor = buffers.Descriptor;
                uint qop;
                Check(DecryptMessage(ref context, ref descriptor, 0, out qop));
                var decoded = buffers.Read(1);
                if (qop != 0 || decoded.Length != 32 || !buffers.Contains(0, decoded.Data, decoded.Length))
                    throw new AuthenticationError(Invalid);
                Marshal.Copy(decoded.Data, proof, 0, proof.Length);
                output.Write(proof);
            }
        }
        finally { Wipe(data); Wipe(proof); }
    }

    private void Release()
    {
        if (card != null) card.Dispose();
        card = null;
        if (token == IntPtr.Zero) return;
        try
        {
            using (WindowsIdentity.Impersonate(token))
            {
                if (hasContext) DeleteSecurityContext(ref context);
                if (hasCredential) FreeCredentialsHandle(ref credential);
            }
        }
        finally
        {
            hasContext = hasCredential = ready = false;
            CloseHandle(token);
            token = IntPtr.Zero;
        }
    }

    public void Dispose() { lock (gate) Release(); }

    private static void Wipe(byte[] data) { if (data != null) Array.Clear(data, 0, data.Length); }

    private sealed class Buffers : IDisposable
    {
        private static readonly int Size = Marshal.SizeOf(typeof(SecBuffer));
        private readonly GCHandle[] pins;
        private readonly int[] lengths;
        private readonly IntPtr entries;
        public SecDescriptor Descriptor;
        public readonly IntPtr Pointer;

        public Buffers(byte[] first, int firstType, byte[] second = null, int secondType = 0, byte[] third = null, int thirdType = 0)
        {
            int count = third != null ? 3 : second != null ? 2 : 1;
            pins = new GCHandle[count];
            lengths = new int[count];
            entries = Marshal.AllocHGlobal(Size * count);
            Pointer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SecDescriptor)));
            try
            {
                Set(0, first, firstType);
                if (second != null) Set(1, second, secondType);
                if (third != null) Set(2, third, thirdType);
                Descriptor = new SecDescriptor { Count = count, Buffers = entries };
                Marshal.StructureToPtr(Descriptor, Pointer, false);
            }
            catch { Dispose(); throw; }
        }

        private void Set(int index, byte[] value, int type)
        {
            lengths[index] = value.Length;
            IntPtr data = IntPtr.Zero;
            if (value.Length != 0)
            {
                pins[index] = GCHandle.Alloc(value, GCHandleType.Pinned);
                data = pins[index].AddrOfPinnedObject();
            }
            Marshal.StructureToPtr(new SecBuffer { Length = value.Length, Type = type, Data = data },
                IntPtr.Add(entries, index * Size), false);
        }

        public SecBuffer Read(int index)
        {
            return (SecBuffer)Marshal.PtrToStructure(IntPtr.Add(entries, index * Size), typeof(SecBuffer));
        }

        public bool Contains(int index, IntPtr address, int length)
        {
            if (!pins[index].IsAllocated || address == IntPtr.Zero) return false;
            long offset = address.ToInt64() - pins[index].AddrOfPinnedObject().ToInt64();
            return offset >= 0 && length >= 0 && offset <= lengths[index] - length;
        }

        public void Dispose()
        {
            foreach (var pin in pins) if (pin.IsAllocated) pin.Free();
            Marshal.FreeHGlobal(entries);
            Marshal.FreeHGlobal(Pointer);
        }
    }

    private sealed class CardCredential : IDisposable
    {
        private readonly byte[] domain, user, pin, csp;
        private readonly byte[][] names;
        private readonly uint keySpec, flags;

        public CardCredential(byte[] bytes)
        {
            var type = BitConverter.ToInt32(bytes, 0);
            // The Windows prompt can also return a password. Accept only a card serialization.
            if (type != CertificateLogon && type != CertificateUnlock) throw new AuthenticationError(NoCard);
            if (bytes.Length < HeaderLength) throw new AuthenticationError(Invalid);
            flags = BitConverter.ToUInt32(bytes, FlagsOffset);
            if ((flags & 2) != 0) throw new AuthenticationError(NoCard); // Certificate-info credentials do not describe a card CSP.
            domain = ReadUnicode(bytes, 8);
            user = ReadUnicode(bytes, 24);
            var cspLength = BitConverter.ToUInt32(bytes, CspLengthOffset);
            var cspOffset = BitConverter.ToUInt64(bytes, CspPointerOffset);
            if (cspLength < 42 || cspLength > bytes.Length || cspOffset < HeaderLength || cspOffset > (ulong)(bytes.Length - cspLength))
                throw new AuthenticationError(Invalid);
            csp = new byte[cspLength];
            Buffer.BlockCopy(bytes, (int)cspOffset, csp, 0, csp.Length);
            if (BitConverter.ToUInt32(csp, 0) > cspLength || BitConverter.ToUInt32(csp, 4) != 1)
                throw new AuthenticationError(Invalid);
            keySpec = BitConverter.ToUInt32(csp, 20);
            names = new byte[4][];
            for (int i = 0; i < names.Length; i++)
            {
                uint offset = BitConverter.ToUInt32(csp, 24 + 4 * i);
                if (offset > (csp.Length - 42) / 2) throw new AuthenticationError(Invalid);
                int start = 40 + 2 * (int)offset;
                int end = start;
                while (end + 1 < csp.Length && (csp[end] != 0 || csp[end + 1] != 0)) end += 2;
                if (end + 1 >= csp.Length) throw new AuthenticationError(Invalid);
                names[i] = new byte[end - start];
                Buffer.BlockCopy(csp, start, names[i], 0, names[i].Length);
            }
            if (names[2].Length == 0) throw new AuthenticationError(Invalid);
            var suppliedPin = ReadUnicode(bytes, 40);
            try { pin = Unprotect(suppliedPin); }
            finally { Wipe(suppliedPin); }
        }

        private static byte[] ReadUnicode(byte[] bytes, int field)
        {
            ushort length = BitConverter.ToUInt16(bytes, field);
            ulong offset = BitConverter.ToUInt64(bytes, field + 8);
            if (length == 0) return new byte[0];
            if ((length & 1) != 0 || length > 4096 || offset < HeaderLength || offset > (ulong)(bytes.Length - length))
                throw new AuthenticationError(Invalid);
            var output = new byte[length];
            Buffer.BlockCopy(bytes, (int)offset, output, 0, output.Length);
            return output;
        }

        private static byte[] Unprotect(byte[] value)
        {
            if (value.Length == 0) return new byte[0];
            var terminated = new byte[value.Length + 2];
            Buffer.BlockCopy(value, 0, terminated, 0, value.Length);
            var input = GCHandle.Alloc(terminated, GCHandleType.Pinned);
            try
            {
                uint protection;
                if (!CredIsProtectedW(input.AddrOfPinnedObject(), out protection))
                    throw new AuthenticationError(unchecked((uint)Marshal.GetLastWin32Error()));
                if (protection == 0) return (byte[])value.Clone();
                uint count = 0;
                CredUnprotectW(true, input.AddrOfPinnedObject(), (uint)terminated.Length / 2, IntPtr.Zero, ref count);
                if (count == 0 || count > 2048) throw new AuthenticationError(Invalid);
                var clear = new byte[count * 2];
                var output = GCHandle.Alloc(clear, GCHandleType.Pinned);
                try
                {
                    if (!CredUnprotectW(true, input.AddrOfPinnedObject(), (uint)terminated.Length / 2,
                        output.AddrOfPinnedObject(), ref count))
                        throw new AuthenticationError(unchecked((uint)Marshal.GetLastWin32Error()));
                    int length = 0;
                    while (length + 1 < clear.Length && (clear[length] != 0 || clear[length + 1] != 0)) length += 2;
                    var result = new byte[length];
                    Buffer.BlockCopy(clear, 0, result, 0, length);
                    return result;
                }
                finally { Wipe(clear); output.Free(); }
            }
            finally { Wipe(terminated); input.Free(); }
        }

        public byte[] LogonSerialization()
        {
            var result = new byte[HeaderLength + domain.Length + user.Length + pin.Length + 6 + csp.Length];
            using (var writer = new BinaryWriter(new MemoryStream(result, true)))
            {
                writer.Write(CertificateLogon);
                int offset = HeaderLength;
                WriteUnicode(writer, 8, domain, ref offset);
                WriteUnicode(writer, 24, user, ref offset);
                WriteUnicode(writer, 40, pin, ref offset);
                writer.BaseStream.Position = FlagsOffset;
                writer.Write(flags);
                writer.Write(csp.Length);
                writer.BaseStream.Position = CspPointerOffset;
                writer.Write((long)offset);
                writer.BaseStream.Position = offset;
                writer.Write(csp);
            }
            return result;
        }

        private static void WriteUnicode(BinaryWriter writer, int position, byte[] value, ref int offset)
        {
            writer.BaseStream.Position = position;
            writer.Write((ushort)value.Length);
            writer.Write((ushort)(value.Length + 2));
            writer.BaseStream.Position = position + 8;
            writer.Write((long)offset);
            writer.BaseStream.Position = offset;
            writer.Write(value);
            writer.Write((ushort)0);
            offset += value.Length + 2;
        }

        public byte[] Encode()
        {
            var cardFields = new List<Der> { new Der(0xa0, Der.Number(keySpec)) };
            for (int i = 0; i < names.Length; i++)
                if (names[i].Length != 0) cardFields.Add(new Der((byte)(0xa1 + i), new Der(4, names[i])));
            var fields = new List<Der> { new Der(0xa0, new Der(4, pin)), new Der(0xa1, new Der(0x30, cardFields.ToArray())) };
            if (user.Length != 0) fields.Add(new Der(0xa2, new Der(4, user)));
            if (domain.Length != 0) fields.Add(new Der(0xa3, new Der(4, domain)));
            return new Der(0x30, new Der(0xa0, Der.Number(2)),
                new Der(0xa1, new Der(4, new Der(0x30, fields.ToArray())))).Serialize();
        }

        public void Dispose() { Wipe(pin); Wipe(user); Wipe(domain); Wipe(csp); foreach (var name in names) Wipe(name); }
    }

    // Build DER once into a single buffer so plaintext PIN copies can be erased.
    private sealed class Der
    {
        private readonly byte tag;
        private readonly byte[] data;
        private readonly Der[] children;
        private readonly int length;
        private int Size { get { return 1 + (length < 128 ? 1 : length <= 255 ? 2 : 3) + length; } }

        public Der(byte tag, byte[] data) { this.tag = tag; this.data = data; length = data.Length; }
        public Der(byte tag, params Der[] children)
        {
            this.tag = tag;
            this.children = children;
            foreach (var child in children) length += child.Size;
        }

        public static Der Number(uint value)
        {
            var bytes = new List<byte>();
            do { bytes.Insert(0, (byte)value); value >>= 8; } while (value != 0);
            if ((bytes[0] & 0x80) != 0) bytes.Insert(0, 0);
            return new Der(2, bytes.ToArray());
        }

        private void Write(BinaryWriter writer)
        {
            writer.Write(tag);
            if (length >= 128)
            {
                writer.Write((byte)(length <= 255 ? 0x81 : 0x82));
                if (length > 255) writer.Write((byte)(length >> 8));
            }
            writer.Write((byte)length);
            if (data != null) writer.Write(data);
            else foreach (var child in children) child.Write(writer);
        }

        public byte[] Serialize()
        {
            var output = new byte[Size];
            using (var writer = new BinaryWriter(new MemoryStream(output, true))) Write(writer);
            return output;
        }
    }
}
