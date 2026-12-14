const { spawnSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

const native = path.join(__dirname, '..', 'native');
const output = path.join(native, 'out');
const windows = process.platform === 'win32';
const compiler = windows
  ? path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  : 'mcs';
mkdirSync(output, { recursive: true });
const args = [
  ...(windows ? [] : ['-sdk:4.8']), '-nologo', '-langversion:5', '-platform:x64', '-target:exe',
  '-optimize+', '-warnaserror+',
];
const helpers = [
  ['RsmSmartcard.exe', 'SmartcardBridge.cs', 'SmartcardNla.cs'],
  ['RsmKeyboard.exe', 'KeyboardCapture.cs'],
  ['RsmClipboard.exe', 'ClipboardBridge.cs', 'ClipboardSource.cs'],
  ['RsmPrinter.exe', 'PrinterBridge.cs'],
  ['RsmUpdate.exe', 'UpdateLauncher.cs'],
];
for (const [exe, ...files] of (process.argv[2] === 'smartcard' ? helpers.slice(0, 1) : helpers)) {
  const references = exe === 'RsmUpdate.exe' ? ['-r:System.Security.dll'] : [];
  const build = spawnSync(compiler, [...args, ...references, '-out:' + path.join(output, exe), ...files.map((file) => path.join(native, file))],
    { stdio: 'inherit', windowsHide: true });
  if (build.error) throw build.error;
  if (build.status !== 0) {
    process.exitCode = build.status ?? 1;
    break;
  }
}
