param([Parameter(Mandatory)][string] $Installer)

$ErrorActionPreference = 'Stop'
$Installer = (Resolve-Path -LiteralPath $Installer).Path
$product = 'Remote Session Manager'
$registry = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
$registered = Get-ItemProperty -Path "HKCU:\$registry", "HKLM:\$registry" -ErrorAction SilentlyContinue |
    Where-Object DisplayName -like "$product *"
if ($registered) { throw 'Güncelleme testi boş bir Windows ortamı gerektirir.' }

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class RsmInstallWindow
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string windowClass, string title);

    [DllImport("user32.dll")]
    public static extern IntPtr GetDlgItem(IntPtr window, int id);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr window);

    [DllImport("user32.dll")]
    public static extern bool IsWindowEnabled(IntPtr window);

    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam,
        IntPtr lParam, uint flags, uint timeout, out IntPtr result);

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode)]
    private static extern IntPtr ReadWindowText(IntPtr window, uint message, IntPtr wParam,
        StringBuilder text, uint flags, uint timeout, out IntPtr result);

    private delegate bool WindowVisitor(IntPtr window, IntPtr unused);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(WindowVisitor visit, IntPtr unused);

    [DllImport("user32.dll")]
    private static extern bool EnumChildWindows(IntPtr window, WindowVisitor visit, IntPtr unused);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);

    public static int LanguageCount(IntPtr combo)
    {
        IntPtr count;
        return SendMessageTimeout(combo, 0x146, IntPtr.Zero, IntPtr.Zero, 2, 500, out count)
            == IntPtr.Zero ? -1 : count.ToInt32();
    }

    public static int ProgressPosition(IntPtr bar)
    {
        const uint PBM_GETPOS = 0x408;
        const uint SMTO_ABORTIFHUNG = 2;
        IntPtr result;
        return SendMessageTimeout(bar, PBM_GETPOS, IntPtr.Zero, IntPtr.Zero, SMTO_ABORTIFHUNG, 200, out result)
            == IntPtr.Zero ? -1 : result.ToInt32();
    }

    public static string DescribeDialogs(uint pid)
    {
        var labels = new List<string>();
        WindowVisitor readLabel = (window, unused) => {
            if (IsWindowVisible(window)) {
                var text = new StringBuilder(512);
                IntPtr length;
                ReadWindowText(window, 0xD, (IntPtr)text.Capacity, text, 2, 100, out length);
                if (length != IntPtr.Zero) { labels.Add(text.ToString()); }
            }
            return true;
        };
        EnumWindows((window, unused) => {
            uint owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner == pid && IsWindowVisible(window)) {
                readLabel(window, IntPtr.Zero);
                EnumChildWindows(window, readLabel, IntPtr.Zero);
            }
            return true;
        }, IntPtr.Zero);
        return String.Join(" | ", labels);
    }
}
'@

function Wait-ForWindow($Process) {
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        $Process.Refresh()
        if ($Process.HasExited) { throw "Uygulama penceresi açılmadan kapandı ($($Process.ExitCode))." }
        if ($Process.MainWindowHandle -ne [IntPtr]::Zero) { return }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Uygulama penceresi açılmadı.'
}

$root = Join-Path ([IO.Path]::GetTempPath()) ('rsm-test-' + [guid]::NewGuid())
$installDir = Join-Path $root 'Uygulama dosyaları'
$stage = Join-Path $root 'updates\install-test'
$app = Join-Path $installDir "$product.exe"
$helper = Join-Path $installDir 'resources\update\RsmUpdate.exe'
$stagedInstaller = Join-Path $stage (Split-Path -Leaf $Installer)
$setupName = [IO.Path]::GetFileNameWithoutExtension($stagedInstaller)
function Get-TestSetup {
    Get-Process -Name $setupName -ErrorAction SilentlyContinue | Where-Object Path -eq $stagedInstaller
}
function Get-TestApp {
    Get-Process -Name $product -ErrorAction SilentlyContinue | Where-Object Path -eq $app
}

try {
    New-Item -ItemType Directory -Path $stage -Force | Out-Null
    Copy-Item -LiteralPath $Installer -Destination $stagedInstaller
    # Inspect the interactive language picker before exercising silent setup and upgrade.
    $picker = Start-Process -FilePath $Installer -PassThru
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(45)
        do {
            Start-Sleep -Milliseconds 150
            $picker.Refresh()
            $window = $picker.MainWindowHandle
            if ($window -ne [IntPtr]::Zero) {
                $combo = [RsmInstallWindow]::FindWindowEx($window, [IntPtr]::Zero, 'ComboBox', $null)
                if ($combo -ne [IntPtr]::Zero) { break }
            }
        } while (-not $picker.HasExited -and [DateTime]::UtcNow -lt $deadline)
        $labels = [RsmInstallWindow]::DescribeDialogs($picker.Id)
        if (-not $combo -or [RsmInstallWindow]::LanguageCount($combo) -ne 2 -or $labels -notmatch 'English') {
            throw "Kurucu iki dil sunmalı ve İngilizce seçili olmalı. $labels"
        }
        Write-Output 'Kurucuda iki dil ve varsayılan İngilizce doğrulandı.'
        [void][RsmInstallWindow]::PostMessage($window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)
        if (-not $picker.WaitForExit(10000)) { throw 'Dil penceresi kapanmadı.' }
    } finally {
        if (-not $picker.HasExited) { $picker.Kill() }
    }
    $firstTimer = [Diagnostics.Stopwatch]::StartNew()
    $first = Start-Process -FilePath $Installer -ArgumentList "/S /currentuser /D=$installDir" -PassThru
    if (-not $first.WaitForExit(120000) -or $first.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $app)) {
        throw 'İlk Windows kurulumu tamamlanmadı.'
    }
    if ((Get-Content -Raw -LiteralPath (Join-Path $installDir 'resources\language.txt')) -ne 'en') {
        throw 'Yeni kurulumun dili İngilizce olmalı.'
    }
    $firstTimer.Stop()
    Write-Output ('İlk kurulum tamamlandı. Süre {0:F2} sn.' -f $firstTimer.Elapsed.TotalSeconds)

    $original = Start-Process -FilePath $app -PassThru
    Wait-ForWindow $original
    # The installed helper uses the same command line as 1.4.14.
    $update = Start-Process -FilePath $helper -ArgumentList "$($original.Id) `"$stagedInstaller`"" -WindowStyle Hidden -PassThru
    if ($update.WaitForExit(500) -or (Get-TestSetup)) {
        throw 'Kurulum uygulamanın kapanmasını beklemedi.'
    }
    if (-not $original.CloseMainWindow() -or -not $original.WaitForExit(30000)) {
        throw 'Güncelleme öncesi uygulama kapanmadı.'
    }
    $upgradeTimer = [Diagnostics.Stopwatch]::StartNew()
    Write-Output 'Açık uygulama kapandı.'

    $deadline = [DateTime]::UtcNow.AddSeconds(120)
    $sawProgress = $false
    $positions = [Collections.Generic.HashSet[int]]::new()
    while (-not $update.HasExited -and [DateTime]::UtcNow -lt $deadline) {
        $setup = Get-TestSetup | Select-Object -First 1
        if ($setup -and $setup.MainWindowHandle -ne [IntPtr]::Zero) {
            $window = $setup.MainWindowHandle
            $page = [RsmInstallWindow]::FindWindowEx($window, [IntPtr]::Zero, '#32770', $null)
            $bar = [RsmInstallWindow]::GetDlgItem($page, 1004)
            if ([RsmInstallWindow]::IsWindowVisible($bar)) {
                if (-not $sawProgress) {
                    foreach ($id in 1, 2, 3) {
                        $button = [RsmInstallWindow]::GetDlgItem($window, $id)
                        if ([RsmInstallWindow]::IsWindowVisible($button) -and [RsmInstallWindow]::IsWindowEnabled($button)) {
                            throw "Güncelleme ekranında etkin kurulum düğmesi var ($id)."
                        }
                    }
                    # WM_CLOSE, as sent by Alt+F4. The same setup must still finish.
                    if (-not [RsmInstallWindow]::PostMessage($window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)) {
                        throw 'Kurucuda kapatma davranışı sınanamadı.'
                    }
                    $sawProgress = $true
                    Write-Output 'Güncelleme penceresinde ilerleme çubuğu açıldı.'
                }
                $position = [RsmInstallWindow]::ProgressPosition($bar)
                if ($position -ge 0) { $null = $positions.Add($position) }
            }
        }
        Start-Sleep -Milliseconds 50
    }
    if (-not $update.HasExited) {
        $setup = Get-TestSetup | Select-Object -First 1
        if ($setup) { Write-Output ([RsmInstallWindow]::DescribeDialogs($setup.Id)) }
        throw 'Kurucu kullanıcı işlemi bekliyor veya zaman aşımına uğradı.'
    }
    if (-not $sawProgress) { throw 'Uygulama kapandıktan sonra ilerleme ekranı görülmedi.' }
    if ($positions.Count -lt 2) { throw 'Kurulum sırasında ilerleme çubuğu hareket etmedi.' }
    if ($update.ExitCode -ne 0 -or (Test-Path -LiteralPath $stagedInstaller)) {
        throw "Güncelleme tamamlanmadı ($($update.ExitCode))."
    }

    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        $newApp = Get-TestApp | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
        if ($newApp) { break }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not $newApp -or $newApp.Id -eq $original.Id) { throw 'Güncelleme sonrasında uygulama yeniden açılmadı.' }
    $upgradeTimer.Stop()
    Write-Output 'Windows güncelleme ilerlemesi, kapatma girişimine rağmen tamamlanması ve uygulamanın yeniden açılması doğrulandı.'
    Write-Output ('Uygulamanın kapanmasından yeniden açılmasına kadar geçen süre {0:F2} sn.' -f $upgradeTimer.Elapsed.TotalSeconds)
} finally {
    if ($first -and -not $first.HasExited) { $first | Stop-Process -Force -ErrorAction SilentlyContinue }
    if ($update -and -not $update.HasExited) { $update | Stop-Process -Force -ErrorAction SilentlyContinue }
    Get-TestSetup | Stop-Process -Force -ErrorAction SilentlyContinue
    Get-TestApp | Stop-Process -Force -ErrorAction SilentlyContinue
    $uninstaller = Join-Path $installDir "Uninstall $product.exe"
    if (Test-Path -LiteralPath $uninstaller) {
        $remove = Start-Process -FilePath $uninstaller -ArgumentList '/S /currentuser --updated' -PassThru
        if (-not $remove.WaitForExit(30000)) { $remove | Stop-Process -Force -ErrorAction SilentlyContinue }
    }
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
