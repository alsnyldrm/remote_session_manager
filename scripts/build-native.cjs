const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { copyFileSync, mkdirSync, readFileSync } = require('node:fs');
const path = require('node:path');

const native = path.join(__dirname, '..', 'native');
const output = path.join(native, 'out');
const interop = path.join(native, 'interop');
const binary = path.join(output, 'RsmRdpHost.exe');
const hashes = {
  'Interop.MSTSCLib.dll': 'cc2ad9c492fe7fecad5fd49358aa3793ab4f425b677cfda7f99ded0059b531fd',
  'AxInterop.MSTSCLib.dll': '0d69f3a704ca1a61607ecd6873bef1295e7137b541bc104ab199bd3968852440',
};
for (const [file, expected] of Object.entries(hashes)) {
  const actual = createHash('sha256').update(readFileSync(path.join(interop, file))).digest('hex');
  if (actual !== expected) throw new Error('ActiveX arayüz dosyası sağlama toplamı eşleşmedi: ' + file);
}
mkdirSync(output, { recursive: true });
const windows = process.platform === 'win32';
const compiler = windows
  ? path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  : 'mcs';
const refs = ['System.Windows.Forms', 'System.Drawing', 'System.Web.Extensions', 'System.Core']
  .map((name) => '-reference:' + name + '.dll');
const external = Object.keys(hashes).map((name) => '-reference:' + path.join(interop, name));
const args = [
  ...(windows ? [] : ['-sdk:4.8']), '-nologo', '-langversion:5', '-platform:x64', '-target:winexe',
  '-optimize+', '-warnaserror+', '-win32manifest:' + path.join(native, 'rsm.manifest'), '-out:' + binary,
  ...refs, ...external, path.join(native, 'RdpHost.cs'),
];
const command = spawnSync(compiler, args, { stdio: 'inherit', windowsHide: true });
if (command.error) throw command.error;
if (command.status !== 0) process.exit(command.status ?? 1);
for (const name of [...Object.keys(hashes), 'LICENSE-MsRdpEx.txt']) {
  copyFileSync(path.join(interop, name), path.join(output, name));
}
console.log('Windows x64 RDP köprüsü: ' + binary);
