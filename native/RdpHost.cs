using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using AxMSTSCLib;
using MSTSCLib;

internal static class RdpHost
{
    [STAThread]
    private static void Main(string[] args)
    {
        if (!Environment.Is64BitProcess) return;
        if (Environment.OSVersion.Platform != PlatformID.Win32NT) return;
        using (var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true)))
        using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true })
        {
            if (args.Length != 0) return;
            string stage = "activex";
            try
            {
                Native.TryEnablePerMonitorDpi();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
                using (var window = new SessionWindow(input, output))
                {
                    Application.AddMessageFilter(window);
                    window.Shown += delegate { stage = "runtime"; };
                    try { Application.Run(window); }
                    finally { Application.RemoveMessageFilter(window); }
                }
            }
            catch (Exception error)
            {
                output.WriteLine("{\"type\":\"fatal\",\"stage\":\"" + stage + "\",\"code\":" +
                    error.HResult.ToString(CultureInfo.InvariantCulture) + "}");
            }
        }
    }
}

internal sealed class SessionWindow : Form, IMessageFilter
{
    private readonly AxMsRdpClient10NotSafeForScripting rdp = new AxMsRdpClient10NotSafeForScripting();
    private readonly StreamReader input;
    private readonly StreamWriter output;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 2200000, RecursionLimit = 10 };
    private readonly ManualResetEventSlim trustReady = new ManualResetEventSlim();
    private readonly System.Windows.Forms.Timer resize = new System.Windows.Forms.Timer { Interval = 250 };
    private readonly System.Windows.Forms.Timer capture = new System.Windows.Forms.Timer { Interval = 200 };
    private IMsRdpClientNonScriptable5 native;
    private IMsRdpClientAdvancedSettings8 settings;
    private IntPtr parent;
    private string pin = "";
    private string program = "";
    private string programDirectory = "";
    private string programArguments = "";
    private string security = "";
    private bool clientConfigured;
    private bool trustedKey;
    private bool authorized;
    private int trustPending;
    private volatile bool trustAllowed;
    private bool online;
    private bool inputEnabled;
    private bool dynamicSize;
    private bool scaled;
    private bool multimon;
    private bool visibleTab;
    private bool captureRequested;
    private int scalePercent = 100;
    private Size lastDesktop;
    private long lastActivity;

    internal SessionWindow(StreamReader reader, StreamWriter writer)
    {
        input = reader;
        output = writer;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(-30000, -30000);
        ClientSize = new Size(640, 480);
        BackColor = Color.Black;
        AutoScaleMode = AutoScaleMode.None;
        ((System.ComponentModel.ISupportInitialize)rdp).BeginInit();
        rdp.Dock = DockStyle.Fill;
        Controls.Add(rdp);
        ((System.ComponentModel.ISupportInitialize)rdp).EndInit();
        WireEvents();
        resize.Tick += delegate { resize.Stop(); ApplyDesktopSize(); };
        capture.Tick += delegate { CaptureFrame(); };
        Shown += delegate
        {
            var pipe = new Thread(ReadPipe) { IsBackground = true, Name = "RSM local pipe" };
            pipe.Start();
            Emit("ready");
        };
    }

    private void Emit(string type, params object[] pairs)
    {
        var data = new Dictionary<string, object> { { "type", type } };
        for (int i = 0; i < pairs.Length; i += 2) data.Add((string)pairs[i], pairs[i + 1]);
        try { output.WriteLine(json.Serialize(data)); }
        catch (IOException) { Close(); }
    }

    private void ReadPipe()
    {
        try
        {
            var reader = new JavaScriptSerializer { MaxJsonLength = 2200000, RecursionLimit = 10 };
            string line;
            while ((line = input.ReadLine()) != null)
            {
                if (line.Length > 2200000) break;
                var body = reader.DeserializeObject(line) as Dictionary<string, object>;
                if (body == null) break;
                var kind = FieldText(body, "kind");
                if (kind == "trust")
                {
                    if (Volatile.Read(ref trustPending) != 0)
                    {
                        trustAllowed = Flag(body, "allow");
                        trustReady.Set();
                    }
                    continue;
                }
                BeginInvoke((MethodInvoker)delegate { Command(body); });
            }
        }
        catch (Exception) { /* Pipe destruction closes this connection. */ }
        finally
        {
            trustAllowed = false;
            trustReady.Set();
            try { BeginInvoke((MethodInvoker)Close); }
            catch (InvalidOperationException) { }
        }
    }

    private void Command(Dictionary<string, object> body)
    {
        if (IsDisposed) return;
        var kind = FieldText(body, "kind");
        string connectStage = "settings";
        try
        {
            switch (kind)
            {
                case "connect": Connect(body, ref connectStage); break;
                case "view": SetView(body); break;
                case "focus": if (inputEnabled && visibleTab) rdp.Focus(); break;
                case "keys": if (inputEnabled && visibleTab) SendKeysList(body); break;
                case "clipboard": if (inputEnabled && settings.RedirectClipboard) SetClipboard(FieldText(body, "text")); break;
                case "upload": if (inputEnabled && settings.RedirectClipboard && settings.RedirectDrives) PutFiles(body); break;
                case "capture":
                    captureRequested = Flag(body, "enabled");
                    UpdateCapture();
                    break;
                case "close":
                    Close();
                    break;
            }
        }
        catch (Exception error)
        {
            if (kind == "connect")
            {
                Emit("fatal", "stage", connectStage, "code", error.HResult);
                Close();
            }
            else Emit("operation", "operation", kind, "code", error.HResult);
        }
    }

    private void Connect(Dictionary<string, object> body, ref string stage)
    {
        if (clientConfigured) throw new InvalidOperationException();
        var options = (Dictionary<string, object>)body["options"];
        var cred = (Dictionary<string, object>)body["credentials"];
        try
        {
            stage = "window";
            parent = new IntPtr(long.Parse(FieldText(body, "parent"), CultureInfo.InvariantCulture));
            if (!Native.IsWindow(parent)) throw new InvalidOperationException();
            Native.Attach(Handle, parent);
            object control = rdp.GetOcx();
            ((IRdpDialogParent)control).SetUIParentWindowHandle(parent);

            stage = "settings";
            native = (IMsRdpClientNonScriptable5)control;
            settings = rdp.AdvancedSettings9;
            native.AllowCredentialSaving = false;
            native.AllowPromptingForCredentials = true;
            bool smartCardLogon = FieldText(options, "authentication") == "smartcard";
            native.PromptForCredentials = smartCardLogon || FieldText(cred, "password").Length == 0;
            native.PromptForCredsOnClient = true;
            native.DisableConnectionBar = false;

            rdp.Server = FieldText(body, "host");
            rdp.UserName = smartCardLogon ? "" : FieldText(cred, "username");
            rdp.Domain = smartCardLogon ? "" : FieldText(cred, "domain");
            rdp.ConnectingText = "Uzak oturum açılıyor…";
            rdp.FullScreenTitle = rdp.Server;
            rdp.DesktopWidth = Number(body, "width", 320, 7680, 1280);
            rdp.DesktopHeight = Number(body, "height", 240, 4320, 720);
            rdp.ColorDepth = Number(options, "color_depth", 8, 32, 32);
            settings.RDPPort = Number(body, "port", 1, 65535, 3389);
            settings.overallConnectionTimeout = 90;
            settings.EnableAutoReconnect = false;
            settings.DisplayConnectionBar = true;
            settings.ConnectToAdministerServer = Flag(options, "console");
            settings.EnableMouse = 1;
            settings.HotKeyCtrlAltDel = (int)Keys.End;
            rdp.SecuredSettings2.KeyboardHookMode = 1;
            settings.KeyBoardLayoutStr = Keyboard(FieldText(options, "keyboard"));

            security = FieldText(options, "security");
            settings.EnableCredSspSupport = security != "tls" && security != "rdp";
            native.NegotiateSecurityLayer = security != "rdp";
            settings.AuthenticationLevel = 2;
            settings.NotifyTSPublicKey = true;
            pin = FieldText(body, "pin");
            if (security == "vmconnect") settings.PCB = FieldText(options, "vm_id");

            settings.RedirectClipboard = Flag(options, "clipboard");
            settings.RedirectDrives = Flag(options, "drive");
            settings.RedirectSmartCards = smartCardLogon || Flag(options, "smartcard");
            settings.RedirectPrinters = Flag(options, "printing");
            settings.RedirectPorts = false;
            settings.RedirectDevices = false;
            native.RedirectDynamicDevices = false;
            native.RedirectDynamicDrives = false;
            settings.AudioRedirectionMode = Flag(options, "audio") ? 0U : 2U;
            settings.AudioCaptureRedirectionMode = Flag(options, "microphone");
            settings.PerformanceFlags = (Flag(options, "wallpaper") ? 0 : 0x01) |
                (Flag(options, "font_smoothing") ? 0x80 : 0) | 0x02 | 0x04 | 0x08;
            settings.BitmapPersistence = 0;
            TryExtended("EnableHardwareMode", Flag(options, "gfx"));
            settings.BandwidthDetection = true;

            program = FieldText(options, "remote_app");
            programDirectory = FieldText(options, "remote_app_dir");
            programArguments = FieldText(options, "remote_app_args");
            if (!string.IsNullOrEmpty(program)) rdp.RemoteProgram2.RemoteProgramMode = true;
            else
            {
                var initial = FieldText(options, "initial_program");
                if (!string.IsNullOrEmpty(initial)) rdp.SecuredSettings2.StartProgram = initial;
            }

            multimon = Flag(options, "multimon");
            native.UseMultimon = multimon;
            rdp.FullScreen = multimon;
            dynamicSize = FieldText(options, "resize") == "display-update" && !multimon && program.Length == 0;
            scaled = Flag(body, "scaled");
            settings.SmartSizing = scaled || dynamicSize;
            lastDesktop = new Size(rdp.DesktopWidth, rdp.DesktopHeight);

            ConfigureGateway(options, cred);
            var password = FieldText(cred, "password");
            if (!smartCardLogon && password.Length > 0) native.ClearTextPassword = password;
            clientConfigured = true;
            stage = "connect";
            rdp.Connect();
        }
        finally { cred.Clear(); }
    }

    private void TryExtended(string name, object value)
    {
        try
        {
            var extended = (IMsRdpExtendedSettings)rdp.GetOcx();
            typeof(IMsRdpExtendedSettings).GetProperties()[0].SetValue(extended, value, new object[] { name });
        }
        catch (COMException) { /* Windows version or policy may omit an optional presenter setting. */ }
        catch (InvalidCastException) { }
        catch (System.Reflection.TargetInvocationException) { }
    }

    private void ConfigureGateway(Dictionary<string, object> options, Dictionary<string, object> cred)
    {
        var transport = rdp.TransportSettings3;
        string host = FieldText(options, "gateway_host");
        if (host.Length == 0)
        {
            transport.GatewayUsageMethod = 0;
            return;
        }
        int port = Number(options, "gateway_port", 1, 65535, 443);
        transport.GatewayProfileUsageMethod = 1;
        transport.GatewayUsageMethod = 1;
        transport.GatewayHostname = port == 443 ? host
            : (host.Contains(":") ? "[" + host + "]" : host) + ":" + port.ToString(CultureInfo.InvariantCulture);
        var user = FieldText(cred, "gateway_username");
        var password = FieldText(cred, "gateway_password");
        transport.GatewayCredSharing = 0;
        if (user.Length > 0)
        {
            transport.GatewayCredsSource = 0;
            transport.GatewayUsername = user;
            transport.GatewayDomain = FieldText(cred, "gateway_domain");
            transport.GatewayPassword = password;
        }
        else transport.GatewayCredsSource = 4;
    }

    private void WireEvents()
    {
        rdp.OnReceivedTSPublicKey += delegate(object sender, IMsTscAxEvents_OnReceivedTSPublicKeyEvent args)
        {
            args.pfContinueLogon = CheckPublicKey(args.publicKey);
        };
        rdp.OnConnected += delegate
        {
            // Wait for the native component to accept identity and logon.
            if (!trustedKey || !SecurityMatches())
            {
                Emit("identity-required");
                BeginInvoke((MethodInvoker)Close);
                return;
            }
            authorized = true;
            online = true;
            inputEnabled = true;
            Emit("connected", "width", rdp.DesktopWidth, "height", rdp.DesktopHeight, "auth", settings.AuthenticationType);
            UpdateCapture();
        };
        rdp.OnLoginComplete += delegate
        {
            if (!authorized || program.Length == 0) return;
            rdp.RemoteProgram2.ServerStartProgram(program, "", programDirectory, false, programArguments, false);
        };
        rdp.OnRemoteProgramResult += delegate(object sender, IMsTscAxEvents_OnRemoteProgramResultEvent args)
        {
            if ((int)args.lError != 0)
            {
                Emit("remote-app", "code", (int)args.lError);
                BeginInvoke((MethodInvoker)Close);
            }
        };
        rdp.OnDisconnected += delegate(object sender, IMsTscAxEvents_OnDisconnectedEvent args)
        {
            online = false;
            inputEnabled = false;
            capture.Stop();
            Emit("disconnected", "code", args.discReason, "extended", (int)rdp.ExtendedDisconnectReason);
            BeginInvoke((MethodInvoker)Close);
        };
        rdp.OnRemoteDesktopSizeChange += delegate(object sender, IMsTscAxEvents_OnRemoteDesktopSizeChangeEvent args)
        {
            Emit("size", "width", args.width, "height", args.height);
        };
        rdp.OnNetworkStatusChanged += delegate(object sender, IMsTscAxEvents_OnNetworkStatusChangedEvent args)
        {
            Emit("network", "rtt", args.rtt, "bandwidth", args.bandwidth, "quality", args.qualityLevel);
        };
        rdp.OnLeaveFullScreenMode += delegate
        {
            if (multimon) Emit("multimon-exited");
            else SetNativeVisibility();
        };
    }

    private bool SecurityMatches()
    {
        uint type = settings.AuthenticationType;
        if (security == "nla" || security == "nla-ext") return type != 0;
        if (security == "tls") return type == 1 || type == 3;
        if (security == "rdp") return type == 0;
        return true;
    }

    private bool CheckPublicKey(string publicKey)
    {
        if (string.IsNullOrEmpty(publicKey) || publicKey.Length > 32768) return false;
        var message = new byte[publicKey.Length * 2];
        Buffer.BlockCopy(publicKey.ToCharArray(), 0, message, 0, message.Length);
        string fingerprint;
        using (var digest = SHA256.Create()) fingerprint = BitConverter.ToString(digest.ComputeHash(message)).Replace('-', ':');
        if (string.Equals(pin, fingerprint, StringComparison.Ordinal)) return trustedKey = true;
        trustReady.Reset();
        trustAllowed = false;
        Volatile.Write(ref trustPending, 1);
        Emit("trust", "fingerprint", fingerprint);
        bool answer = trustReady.Wait(TimeSpan.FromSeconds(90)) && trustAllowed;
        Volatile.Write(ref trustPending, 0);
        if (answer) pin = fingerprint;
        trustedKey = answer;
        return answer;
    }

    private void SetView(Dictionary<string, object> body)
    {
        if (!clientConfigured) return;
        bool oldScale = scaled;
        visibleTab = Flag(body, "visible");
        scaled = Flag(body, "scaled");
        scalePercent = Number(body, "zoom", 100, 500, 100);
        if (oldScale != scaled) settings.SmartSizing = scaled || dynamicSize;
        if (!multimon)
        {
            int x = Number(body, "x", 0, 32000, 0);
            int y = Number(body, "y", 0, 32000, 0);
            int w = Number(body, "width", 1, 7800, 1280);
            int h = Number(body, "height", 1, 4500, 720);
            Native.SetWindowPos(Handle, IntPtr.Zero, x, y, w, h, 0x0010 | 0x0200);
            SetNativeVisibility();
            if (visibleTab)
            {
                resize.Stop();
                resize.Start();
            }
        }
        UpdateCapture();
    }

    private void SetNativeVisibility()
    {
        if (!multimon) Native.ShowWindow(Handle, visibleTab ? 4 : 0);
    }

    private void ApplyDesktopSize()
    {
        if (!online || !visibleTab || !dynamicSize || scaled) return;
        var size = new Size(Math.Max(320, Math.Min(7680, ClientSize.Width) & ~3),
            Math.Max(240, Math.Min(4320, ClientSize.Height) & ~1));
        if (size == lastDesktop) return;
        uint desktopScale = (uint)scalePercent;
        uint deviceScale = desktopScale <= 100 ? 100U : desktopScale <= 140 ? 140U : 180U;
        try
        {
            // The physical size fields are millimetres. Convert pixels at the local effective DPI.
            var widthMm = (uint)Math.Max(10, Math.Min(10000, size.Width * 2540L / (96 * desktopScale)));
            var heightMm = (uint)Math.Max(10, Math.Min(10000, size.Height * 2540L / (96 * desktopScale)));
            rdp.UpdateSessionDisplaySettings((uint)size.Width, (uint)size.Height, widthMm, heightMm, 0, desktopScale, deviceScale);
            lastDesktop = size;
        }
        catch (COMException) { /* Keep the current desktop and let Windows smart-scale it. */ }
    }

    private void SendKeysList(Dictionary<string, object> body)
    {
        var raw = body.ContainsKey("keys") ? body["keys"] as object[] : null;
        if (raw == null || raw.Length == 0 || raw.Length > 5) return;
        var codes = new List<int>();
        foreach (object item in raw)
        {
            if (!(item is int)) return;
            int scan;
            if (!Scans.TryGetValue((int)item, out scan)) return;
            codes.Add(scan);
        }
        bool release = false;
        foreach (int value in codes) { int scan = value; native.SendKeys(1, ref release, ref scan); }
        release = true;
        for (int index = codes.Count - 1; index >= 0; index--) { int scan = codes[index]; native.SendKeys(1, ref release, ref scan); }
        rdp.Focus();
    }

    private static readonly Dictionary<int, int> Scans = new Dictionary<int, int>
    {
        { 0xffe3, 0x1d }, { 0xffe9, 0x38 }, { 0xffff, 0x153 }, { 0xff57, 0x14f }, { 0xffe1, 0x2a },
        { 0xffeb, 0x15b }, { 0xff1b, 0x01 }, { 0xff09, 0x0f }, { 0x72, 0x13 }, { 0x65, 0x12 },
        { 0x6c, 0x26 }, { 0xffc1, 0x3e }, { 0xff61, 0x137 },
    };

    private static string Keyboard(string code)
    {
        switch (code)
        {
            case "en-us-qwerty": return "00000409";
            case "en-gb-qwerty": return "00000809";
            case "de-de-qwertz": return "00000407";
            case "fr-fr-azerty": return "0000040c";
            case "de-ch-qwertz": return "00000807";
            case "es-es-qwerty": return "0000040a";
            case "it-it-qwerty": return "00000410";
            case "ja-jp-qwerty": return "00000411";
            case "pt-br-qwerty": return "00010416";
            case "sv-se-qwerty": return "0000041d";
            case "failsafe": return "00000409";
            default: return "0000041f";
        }
    }

    private void SetClipboard(string text)
    {
        if (text.Length > 0 && text.Length <= 524288)
        {
            Clipboard.SetDataObject(text, false, 5, 50);
            rdp.Focus();
            Emit("operation-ok", "operation", "clipboard");
        }
    }

    private void PutFiles(Dictionary<string, object> data)
    {
        var raw = data.ContainsKey("paths") ? data["paths"] as object[] : null;
        if (raw == null || raw.Length == 0 || raw.Length > 50) return;
        var files = new StringCollection();
        foreach (object item in raw)
        {
            string file = item as string;
            if (file != null && Path.IsPathRooted(file) && File.Exists(file)) files.Add(file);
        }
        if (files.Count == 0) return;
        var content = new DataObject();
        content.SetFileDropList(files);
        Clipboard.SetDataObject(content, false, 5, 50);
        rdp.Focus();
        Emit("operation-ok", "operation", "upload");
    }

    private void UpdateCapture()
    {
        capture.Enabled = captureRequested && visibleTab && online && !multimon && program.Length == 0;
    }

    private void CaptureFrame()
    {
        if (!capture.Enabled || !rdp.IsHandleCreated || !Native.IsWindowVisible(rdp.Handle)) return;
        var size = rdp.ClientSize;
        if (size.Width < 32 || size.Height < 32 || (long)size.Width * size.Height > 20000000) return;
        try
        {
            using (var screen = new Bitmap(size.Width, size.Height, PixelFormat.Format32bppRgb))
            {
                using (var graphics = Graphics.FromImage(screen))
                {
                    IntPtr dc = graphics.GetHdc();
                    bool drawn;
                    try { drawn = Native.PrintWindow(rdp.Handle, dc, 2); }
                    finally { graphics.ReleaseHdc(dc); }
                    if (!drawn) return;
                }
                double ratio = Math.Min(1, Math.Min(1280.0 / size.Width, 800.0 / size.Height));
                using (var image = new Bitmap(screen, Math.Max(1, (int)(size.Width * ratio)), Math.Max(1, (int)(size.Height * ratio))))
                using (var bytes = new MemoryStream())
                {
                    image.Save(bytes, ImageFormat.Jpeg);
                    if (bytes.Length <= 1024 * 1024) Emit("frame", "jpeg", Convert.ToBase64String(bytes.ToArray()));
                }
            }
        }
        catch (ExternalException) { /* Skip a frame if Windows did not paint the control. */ }
        catch (ArgumentException) { }
    }

    public bool PreFilterMessage(ref Message message)
    {
        if (!inputEnabled || !rdp.IsHandleCreated || (message.HWnd != rdp.Handle && !Native.IsChild(rdp.Handle, message.HWnd))) return false;
        int kind = message.Msg;
        if (kind == 0x100 || kind == 0x104 || (kind >= 0x200 && kind <= 0x20e))
        {
            long now = DateTime.UtcNow.Ticks;
            if (now - lastActivity > TimeSpan.TicksPerSecond * 2) { lastActivity = now; Emit("activity"); }
        }
        if (kind != 0x100 && kind != 0x104) return false;
        Keys combo = (Keys)message.WParam.ToInt32() | ModifierKeys;
        string shortcut;
        switch (combo)
        {
            case Keys.Control | Keys.Alt | Keys.L: shortcut = "lock"; break;
            case Keys.Control | Keys.Alt | Keys.Left: shortcut = "previous"; break;
            case Keys.Control | Keys.Alt | Keys.Right: shortcut = "next"; break;
            case Keys.Control | Keys.Alt | Keys.Enter: shortcut = "fullscreen"; break;
            case Keys.F9: shortcut = "sidebar"; break;
            default: return false;
        }
        Emit("shortcut", "action", shortcut);
        return true;
    }

    protected override void OnFormClosing(FormClosingEventArgs args)
    {
        inputEnabled = false;
        online = false;
        resize.Stop();
        capture.Stop();
        trustAllowed = false;
        trustReady.Set();
        try { if (clientConfigured && rdp.Connected != 0) rdp.Disconnect(); }
        catch (COMException) { }
        base.OnFormClosing(args);
    }

    private static string FieldText(Dictionary<string, object> obj, string key)
    {
        object value;
        return obj.TryGetValue(key, out value) ? value as string ?? "" : "";
    }

    private static bool Flag(Dictionary<string, object> obj, string key)
    {
        object value;
        return obj.TryGetValue(key, out value) && value is bool && (bool)value;
    }

    private static int Number(Dictionary<string, object> obj, string key, int min, int max, int fallback)
    {
        object value;
        return obj.TryGetValue(key, out value) && value is int ? Math.Max(min, Math.Min(max, (int)value)) : fallback;
    }
}

// IMsRdpClientNonScriptable2. Keep the inherited slots in COM order. The imported
// setter takes a wireHWND, but the in-process ActiveX method takes an HWND by value.
[ComImport]
[Guid("17a5e535-4072-4fa4-af32-c8d0d47345e9")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IRdpDialogParent
{
    void SetClearTextPassword([MarshalAs(UnmanagedType.BStr)] string password);
    void SetPortablePassword([MarshalAs(UnmanagedType.BStr)] string password);
    [return: MarshalAs(UnmanagedType.BStr)]
    string GetPortablePassword();
    void SetPortableSalt([MarshalAs(UnmanagedType.BStr)] string salt);
    [return: MarshalAs(UnmanagedType.BStr)]
    string GetPortableSalt();
    void SetBinaryPassword([MarshalAs(UnmanagedType.BStr)] string password);
    [return: MarshalAs(UnmanagedType.BStr)]
    string GetBinaryPassword();
    void SetBinarySalt([MarshalAs(UnmanagedType.BStr)] string salt);
    [return: MarshalAs(UnmanagedType.BStr)]
    string GetBinarySalt();
    void ResetPassword();
    void NotifyRedirectDeviceChange(UIntPtr wParam, IntPtr lParam);
    void SendKeys(int count, [MarshalAs(UnmanagedType.VariantBool)] ref bool keyUp, ref int scanCode);
    void SetUIParentWindowHandle(IntPtr window);
}

internal static class Native
{
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetParent(IntPtr child, IntPtr parent);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)]
    private static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
    private static extern IntPtr SetWindowLongPtr(IntPtr hwnd, int index, IntPtr style);
    [DllImport("user32.dll", SetLastError = true)]
    internal static extern bool SetWindowPos(IntPtr target, IntPtr order, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")]
    internal static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")]
    internal static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    internal static extern bool IsChild(IntPtr parent, IntPtr child);
    [DllImport("user32.dll")]
    internal static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")]
    internal static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    internal static void Attach(IntPtr window, IntPtr parent)
    {
        const int style = -16;
        const long popup = 0x80000000L;
        const long child = 0x40000000L;
        const long clipSiblings = 0x04000000L;
        const long clipChildren = 0x02000000L;
        ShowWindow(window, 0);
        var next = (GetWindowLongPtr(window, style).ToInt64() & ~popup) | child | clipSiblings | clipChildren;
        SetWindowLongPtr(window, style, new IntPtr(next));
        if (SetParent(window, parent) == IntPtr.Zero && !IsChild(parent, window))
            throw new InvalidOperationException("Native window embedding failed.");
    }

    internal static void TryEnablePerMonitorDpi()
    {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
        catch (EntryPointNotFoundException) { }
    }
}
