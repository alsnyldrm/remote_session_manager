import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { extractFile } from '@electron/asar';
import { validateInstaller } from '../src/updates.mjs';
import { UpdateAccess, windowsUpdateProtector } from '../src/update-access.mjs';

const project=JSON.parse(await readFile('package.json','utf8'));
const release=path.resolve(process.argv[2]||'dist');
const installer=path.join(release,'Remote-Session-Manager-'+project.version+'-win-x64.exe');
await validateInstaller(installer, project.version);
const verify=process.argv[3];
assert.ok(verify,'Paketin çıkarıldığı dizini ikinci argümanla verin.');
const app=path.resolve(verify),asar=path.join(app,'resources','app.asar');
const readPackagedFile = (file) => extractFile(asar, path.normalize(file));
const packageJson=JSON.parse(readPackagedFile('package.json'));
assert.equal(packageJson.license, 'GPL-3.0-only');
for (const { from, to } of project.build.win.extraFiles) {
  assert.deepEqual(await readFile(path.join(app, to)), await readFile(from), to);
}
assert.equal(packageJson.version,project.version);assert.equal(project.build.npmRebuild,false);
const locales = (await readdir(path.join(app, 'locales'))).filter((file) => file.endsWith('.pak')).sort();
assert.deepEqual(locales, project.build.win.electronLanguages.map((language) => language + '.pak').sort());
let sources=0;
async function compare(folder){for(const entry of await readdir(folder,{withFileTypes:true})){const file=path.join(folder,entry.name);if(entry.isDirectory())await compare(file);else{assert.deepEqual(readPackagedFile(file),await readFile(file),file);sources++;}}}
await compare('src');await compare('renderer');
const pe64=async(file)=>{const b=await readFile(file),pe=b.readUInt32LE(60);assert.equal(b.readUInt32LE(pe),0x4550);assert.equal(b.readUInt16LE(pe+4),0x8664,file);return b;};
await pe64(path.join(app,'Remote Session Manager.exe'));
for(const [directory,name]of [['smartcard','RsmSmartcard.exe'],['keyboard','RsmKeyboard.exe'],['clipboard','RsmClipboard.exe'],['printer','RsmPrinter.exe'],['update','RsmUpdate.exe']]){
 const bytes=await pe64(path.join(app,'resources',directory,name));assert.deepEqual(bytes,await readFile(path.join('native','out',name)));
}
const binding='node_modules/@serialport/bindings-cpp/prebuilds/win32-x64/@serialport+bindings-cpp.node';
const nativeFile=path.join(app,'resources','app.asar.unpacked',binding);const native=await pe64(nativeFile);assert.ok(native.includes(Buffer.from('napi_register_module_v1')),'Serial bağlayıcı Node-API kaydı bulunmalı.');assert.deepEqual(native,await readFile(path.join('node_modules','@serialport','bindings-cpp','prebuilds','win32-x64','@serialport+bindings-cpp.node')));
for(const file of ['renderer/static/js/vendor-xterm.js','renderer/static/js/vendor-addon-fit.js','src/shell/key-worker.mjs','src/shell/ppk.mjs'])assert.ok(readPackagedFile(file).length>100);

if (process.platform === 'win32') {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'rsm-package-device-access-'));
  try {
    const helper = path.join(app, 'resources', 'update', 'RsmUpdate.exe');
    const channel = { repository: 'fixture/windows-package', private: true };
    const managedToken = 'test-fixture-windows-update-credential';
    const provisioned = new UpdateAccess(directory, channel, { protector: windowsUpdateProtector(helper), managedToken });
    assert.equal((await provisioned.token(() => {})).accessToken, managedToken);
    const record = await readFile(path.join(directory, 'installation.json'), 'utf8');
    assert.equal(JSON.parse(record).format, 2);
    assert.ok(!record.includes(managedToken));
    const reopened = new UpdateAccess(directory, channel, { protector: windowsUpdateProtector(helper) });
    assert.equal((await reopened.token(() => {})).accessToken, managedToken);
    console.log('Paketin Windows DPAPI yardımcısı cihaz yetkisini ayrı işlemlerde yazdı ve tekrar açtı.');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const bytes=await readFile(installer);assert.ok(bytes.length>100*1024*1024,'Kurucu eksik veya yalnız ara NSIS dosyası.');const sha256=createHash('sha256').update(bytes).digest('hex');await writeFile(path.join(release,'SHA256SUMS.txt'),sha256+'  '+path.basename(installer)+'\n');
const report={version:packageJson.version,sourceFilesMatched:sources,applicationArchitecture:'AMD64',nativeHelpers:5,serialBindingArchitecture:'AMD64',serialNodeApi:true,installerBytes:bytes.length,sha256};await writeFile(path.join(release,'package-verification.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
