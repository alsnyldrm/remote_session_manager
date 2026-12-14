using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

internal static class UpdateLauncher
{
    private const int KeySize = 32;
    private const int ProtectedKeyLimit = 4096;
    private static readonly byte[] UpdateKeyEntropy = Encoding.UTF8.GetBytes("Remote Session Manager/update-device/v2");

    private static int Main(string[] args)
    {
        if (args.Length == 1 && (args[0] == "--protect-update-key" || args[0] == "--unprotect-update-key"))
            return ProcessDeviceKey(args[0] == "--protect-update-key");

        int ownerId;
        if (args.Length != 2 || !int.TryParse(args[0], out ownerId) || ownerId <= 0)
            return 1;

        try
        {
            string installer = Path.GetFullPath(args[1]);
            DirectoryInfo staging = new DirectoryInfo(Path.GetDirectoryName(installer));
            if (!Regex.IsMatch(Path.GetFileName(installer), @"^Remote-Session-Manager-\d+\.\d+\.\d+-win-x64\.exe$") ||
                !staging.Name.StartsWith("install-", StringComparison.Ordinal) ||
                staging.Parent == null || !String.Equals(staging.Parent.Name, "updates", StringComparison.OrdinalIgnoreCase) ||
                !File.Exists(installer))
                return 2;

            Process owner;
            try { owner = Process.GetProcessById(ownerId); }
            catch (ArgumentException) { owner = null; }
            if (owner != null)
            {
                using (owner)
                {
                    if (!owner.WaitForExit(120000))
                        return 3;
                }
            }

            var start = new ProcessStartInfo(installer, "/S --updated --force-run");
            start.UseShellExecute = true;
            using (Process setup = Process.Start(start))
            {
                if (setup == null)
                    return 4;
                setup.WaitForExit();
                int status = setup.ExitCode;
                if (status == 0)
                {
                    try
                    {
                        File.Delete(installer);
                        staging.Delete();
                    }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                }
                return status;
            }
        }
        catch
        {
            return 5;
        }
    }

    private static int ProcessDeviceKey(bool protect)
    {
        var input = new byte[(protect ? KeySize : ProtectedKeyLimit) + 1];
        byte[] payload = null, result = null;
        try
        {
            int length = 0;
            using (Stream stream = Console.OpenStandardInput())
            {
                while (length < input.Length)
                {
                    int received = stream.Read(input, length, input.Length - length);
                    if (received == 0) break;
                    length += received;
                }
            }
            if (protect ? length != KeySize : length == 0 || length > ProtectedKeyLimit)
                return 2;

            payload = new byte[length];
            Buffer.BlockCopy(input, 0, payload, 0, length);
            result = protect
                ? ProtectedData.Protect(payload, UpdateKeyEntropy, DataProtectionScope.CurrentUser)
                : ProtectedData.Unprotect(payload, UpdateKeyEntropy, DataProtectionScope.CurrentUser);
            if (protect ? result.Length > ProtectedKeyLimit : result.Length != KeySize)
                return 2;

            using (Stream stream = Console.OpenStandardOutput())
                stream.Write(result, 0, result.Length);
            return 0;
        }
        catch (CryptographicException) { return 5; }
        catch (IOException) { return 5; }
        finally
        {
            Array.Clear(input, 0, input.Length);
            if (payload != null) Array.Clear(payload, 0, payload.Length);
            if (result != null) Array.Clear(result, 0, result.Length);
        }
    }
}
