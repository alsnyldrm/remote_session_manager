import { TerminalSessions } from './shell/sessions.mjs';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, powerMonitor, protocol, safeStorage, session, shell } from 'electron';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileStore } from './store.mjs';
import { LocalService } from './service.mjs';
import { clearInterruptedRecordings, deleteRecording, playback } from './recordings.mjs';
import { localEndpoints, viewPeer } from './peer.mjs';
import { RdpSessions } from './rdp.mjs';
import { readPhoto, validatePhoto } from './profile-photo.mjs';
import { DEVICE_URL, GitHubBackup } from './github-backup.mjs';
import { requireValue, UserError } from './errors.mjs';
import { Updates } from './updates.mjs';
import { windowsUpdateProtector } from './update-access.mjs';

const HOME = 'rsm://desktop';
const githubBackup = new GitHubBackup();
const UPDATE_INTERVAL = 60 * 60 * 1000;
let updateReadToken = process.env.RSM_UPDATE_READ_TOKEN;
delete process.env.RSM_UPDATE_READ_TOKEN;
const ROOT = fileURLToPath(new URL('../renderer/', import.meta.url));
const CONTENT = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};
const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data:",
  "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  "frame-ancestors 'none'", "frame-src 'none'",
].join('; ');

app.setName('Remote Session Manager');
app.setAppUserModelId('app.remotesessionmanager.desktop');
protocol.registerSchemesAsPrivileged([{ scheme: 'rsm', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: false, codeCache: false,
} }]);

let mainWindow;
let service;
let rdp;
let terminals;
let updates;
let updateClock;
let updateJob = null;
let lastUpdateCheck = 0;
let updateNeedsUnlock = false;
let photoDialog = false;
let githubDeviceCode = null;
let transferBusy = false;
let closing = false;
let exitAllowed = false;
let shuttingDown = false;
let runtimeDirectory;
let vaultClock;
let player = null;
let viewing = null;
let startingView = false;

function navigation(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'rsm:' && parsed.host === 'desktop' && parsed.pathname === '/app';
  } catch { return false; }
}

async function asset(request) {
  if (request.method !== 'GET') return new Response(null, { status: 405 });
  const url = new URL(request.url);
  if (url.host !== 'desktop') return new Response(null, { status: 404 });
  const route = url.pathname;
  const page = route === '/app' ? 'app.html' : null;
  const relative = page ?? (/^\/static\/(?:css|data|fonts|img|js)\/[A-Za-z0-9_.-]+$/.test(route) ? route.slice(1) : '');
  const type = relative && CONTENT[path.extname(relative)];
  if (!type) return new Response(null, { status: 404 });
  try {
    const bytes = await readFile(path.join(ROOT, relative));
    return new Response(bytes, { headers: {
      'Content-Type': type, 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
    } });
  } catch { return new Response(null, { status: 404 }); }
}

function publish(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function stopMedia() {
  const record = player;
  player = null;
  void record?.close();
  const peer = viewing;
  viewing = null;
  peer?.close();
}

function checkSender(event) {
  return mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
    && event.senderFrame === event.sender.mainFrame && navigation(event.senderFrame?.url);
}

function handle(channel, action) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      requireValue(checkSender(event), 'Bu pencere yerel işlemlere erişemez.', 403);
      const result = await action(...args);
      return { ok: true, result };
    } catch (error) {
      if (error instanceof UserError) return { ok: false, status: error.status, message: error.message };
      return { ok: false, status: 500, message: 'Yerel işlem tamamlanamadı. Veri dosyalarını veya ayarları kontrol edin.' };
    }
  });
}

function object(input) {
  requireValue(input && typeof input === 'object' && !Array.isArray(input), 'İşlem geçersiz.');
  return input;
}

function registerHandlers() {
  handle('rsm:request', async (method, url, body) => {
    const result = await service.request(method, url, body);
    if (method === 'POST' && ['/api/vault/setup', '/api/vault/unlock', '/api/vault/import'].includes(url)) {
      void Promise.resolve(updateJob).catch(() => {}).then(() => {
        if (updateNeedsUnlock) void checkForUpdates();
      });
    }
    return result;
  });
  handle('rsm:window', (action) => {
    if (action === 'fullscreen') {
      service.acquire();
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
    } else requireValue(action === 'state', 'Pencere işlemi geçersiz.');
    return { fullscreen: mainWindow.isFullScreen() };
  });
  handle('rsm:update', () => {
    service.acquire();
    return checkForUpdates(true);
  });
  handle('rsm:clipboard',async()=>{const token=service.acquire();const value=await clipboard.readText();service.tick();requireValue(service.same(token),'Kasa kilitlendi.',423);requireValue(value.length<=2*1024*1024,'Pano metni en fazla 2 MiB olabilir.');return value;});
  handle('rsm:terminal', (action, body={}) => terminals.command(action,object(body)));
  handle('rsm:external', async (url) => { service.acquire();requireValue(typeof url==='string'&&url.length<=4096,'Adres geçersiz.');let parsed;try{parsed=new URL(url);}catch{throw new UserError(400,'Adres geçersiz.');}requireValue(['http:','https:'].includes(parsed.protocol)&&!parsed.username&&!parsed.password,'Yalnız HTTP veya HTTPS bağlantıları açılabilir.');await shell.openExternal(parsed.href);return true;});
  handle('rsm:rdp', (action, body) => rdp.command(action, object(body)));
  ipcMain.on('rsm:rdp-pointer', (event, body) => {
    if (!checkSender(event)) return;
    try { rdp.pointer(object(body)); }
    catch { /* A queued pointer event can outlive its authorized session. */ }
  });
  handle('rsm:media', (action, body = {}) => media(action, object(body)));
  handle('rsm:photo', updatePhoto);
  handle('rsm:github-backup', githubCommand);
  handle('rsm:transfer', (action, body = {}) => transfer(action, object(body)));
  handle('rsm:exit', () => { void requestExit(); return true; });
  ipcMain.on('rsm:activity', (event) => { if (checkSender(event)) service.touch(); });
}

function checkForUpdates(manual = false) {
  if (closing || !mainWindow || mainWindow.isDestroyed() || (!manual && !app.isPackaged)) return;
  if (updateJob) return manual ? updateJob.then(() => ({ state: 'handled' })) : updateJob;
  updateJob = runUpdateCheck(manual).finally(() => { updateJob = null; });
  return updateJob;
}

async function runUpdateCheck(manual) {
  let approved = false;
  lastUpdateCheck = Date.now();
  try {
    service.tick();
    const token = service.status().unlocked ? service.acquire() : null;
    const guard = () => {
      requireValue(!closing && !mainWindow.isDestroyed(), 'Uygulama kapanıyor.', 409);
      if (token) {
        service.tick();
        requireValue(service.same(token), 'Kasa kilitlendi.', 423);
      }
    };
    const result = await updates.check(guard, token?.key);
    updateNeedsUnlock = result.state === 'locked';
    if (result.state !== 'available' || !result.installable) return result;
    const notes = result.changes.map((line) => '• ' + line).join('\n');
    const { response } = await dialog.showMessageBox(mainWindow, {
      title: 'Yazılım Güncellemesi',
      type: 'question',
      message: `${result.version} sürümü hazır. Güncellensin mi?`,
      detail: [notes, 'Kurulum sırasında uygulama ve açık oturumlar kapanacak.'].filter(Boolean).join('\n\n'),
      buttons: ['Daha sonra', 'Güncelle'],
      defaultId: 0, cancelId: 0, noLink: true,
    });
    if (response !== 1) {
      updates.decline(result.id);
      return { state: 'handled' };
    }
    approved = true;
    try {
      await updates.approve(result.id, guard, ({ phase, percent }) => {
        if (!mainWindow.isDestroyed()) mainWindow.setProgressBar(phase === 'download' ? percent / 100 : 1);
      }, token?.key);
    } finally {
      if (!mainWindow.isDestroyed()) mainWindow.setProgressBar(-1);
    }
    void service.store.audit('update.installer_opened');
    shuttingDown = true;
    setImmediate(async () => {
      try { await shutdown(); }
      finally { exitAllowed = true; app.quit(); }
    });
    return { state: 'installing' };
  } catch (error) {
    if (manual) throw error;
    if (approved && !closing && !mainWindow.isDestroyed()) {
      void service.store.audit('update.check_failed');
      void dialog.showMessageBox(mainWindow, {
        type: 'error', title: 'Yazılım Güncellemesi',
        message: error instanceof UserError ? error.message : 'Güncelleme kurulamadı.',
      }).catch(() => {});
    }
    return { state: 'handled' };
  }
}

async function transfer(action, body) {
  if (action === 'discard') {
    if (typeof body.id === 'string') service.discardTransfer(body.id);
    return null;
  }
  const token = service.acquire();
  if (action === 'info') return service.transferInfo(token);
  if (action === 'locate') { shell.showItemInFolder(service.store.workspace); return null; }
  requireValue(!transferBusy, 'Başka bir aktarım işlemi sürüyor.', 409);
  transferBusy = true;
  const filters = [
    { name: 'Şifreli Remote Session Manager kasası', extensions: ['rsmcfg'] },
    { name: 'Bağlantı listesi', extensions: ['csv'] },
  ];
  try {
    if (action === 'browse') {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Aktarım dosyasını seç',
        filters: [
          { name: 'Çalışma alanı ve bağlantı dosyaları', extensions: ['rsmcfg', 'csv', 'xts', 'xsh', 'conf', 'txt'] },
          { name: 'Tüm dosyalar', extensions: ['*'] },
        ],
        properties: ['openFile'],
      });
      if (result.canceled) return null;
      return service.selectTransferFile(token, result.filePaths[0]);
    }
    if (action === 'preview') return await service.previewTransfer(token, body.id, body.password);
    if (action === 'import') return await service.applyTransfer(token, body.id, body.selection);
    if (action === 'export') {
      const { format } = body;
      requireValue(['rsmcfg', 'csv', 'backup'].includes(format), 'Dışa aktarım biçimi geçersiz.');
      const csv = format === 'csv';
      const extension = csv ? 'csv' : 'rsmcfg';
      const names = { csv: 'rsm-baglantilar', rsmcfg: 'rsm-aktarim', backup: 'rsm-tam-kasa-yedegi' };
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Aktarım dosyasını kaydet', defaultPath: names[format] + '.' + extension, filters: [filters[csv ? 1 : 0]],
        properties: ['showOverwriteConfirmation'],
      });
      if (result.canceled) return null;
      requireValue(path.extname(result.filePath).toLowerCase() === '.' + extension, 'Dosya uzantısı .' + extension + ' olmalı.');
      return await service.exportTransfer(token, result.filePath, format, body);
    }
    throw new UserError(404, 'Aktarım işlemi bulunamadı.');
  } finally { transferBusy = false; }
}

async function githubCommand(action) {
  const token = service.acquire();
  if (action === 'copy-code' || action === 'open-device') {
    requireValue(githubDeviceCode && service.githubOperation?.action === 'connect'
      && !service.githubOperation.controller.signal.aborted, 'GitHub bağlantı kodu artık geçerli değil.', 409);
    if (action === 'copy-code') clipboard.writeText(githubDeviceCode);
    else await shell.openExternal(DEVICE_URL);
    return null;
  }
  if (action === 'connect') {
    try {
      const result = await service.github(action, githubBackup, normalizePhoto, async (code) => {
        service.guardTransfer(token);
        githubDeviceCode = code;
        publish('rsm:github-device', { code });
        try { await shell.openExternal(DEVICE_URL); }
        catch { /* The same address can be opened again from the dialog. */ }
      });
      if (result && !closing && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
      return result;
    } finally {
      if (service.githubOperation?.action !== 'connect') githubDeviceCode = null;
    }
  }
  if (action === 'download') {
    const file = await dialog.showSaveDialog(mainWindow, {
      title: 'GitHub kasa yedeğini kaydet', defaultPath: 'workspace.rsmcfg',
      filters: [{ name: 'Şifreli kasa yedeği', extensions: ['rsmcfg'] }], properties: ['showOverwriteConfirmation'],
    });
    if (file.canceled) return null;
    requireValue(path.extname(file.filePath).toLowerCase() === '.rsmcfg', 'Dosya uzantısı .rsmcfg olmalı.');
    service.guardTransfer(token);
    const bytes = await service.github(action, githubBackup, normalizePhoto);
    await service.store.writeExport(file.filePath, bytes, () => service.guardTransfer(token));
    void service.store.audit('github.backup_downloaded');
    return { name: path.basename(file.filePath) };
  }
  return service.github(action, githubBackup, normalizePhoto);
}

function normalizePhoto(bytes) {
  const image = nativeImage.createFromBuffer(validatePhoto(bytes));
  requireValue(!image.isEmpty(), 'Geçerli bir PNG veya JPEG resmi seçin.');
  const { width, height } = image.getSize();
  const photo = Math.max(width, height) > 256 ? image.resize(width >= height ? { width: 256 } : { height: 256 }) : image;
  return photo.toPNG().toString('base64');
}

async function updatePhoto(action) {
  const token = service.acquire();
  if (action === 'remove') return { avatar: await service.setAvatar(token, null) };
  const preset = typeof action === 'string' && /^preset:(127691|27|40|40882|417|45627|62|71|87275|88572)$/.exec(action);
  if (preset) {
    const bytes = await readPhoto(path.join(ROOT, 'static', 'img', 'avatar-' + preset[1] + '.jpg'));
    return { avatar: await service.setAvatar(token, normalizePhoto(bytes)) };
  }
  requireValue(action === 'choose' && !photoDialog, 'Profil resmi seçimi zaten açık veya geçersiz.', 409);
  photoDialog = true;
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Profil resmi seç', properties: ['openFile'],
      filters: [{ name: 'Resimler', extensions: ['png', 'jpg', 'jpeg'] }],
    });
    if (result.canceled) return null;
    service.guardTransfer(token);
    const bytes = await readPhoto(result.filePaths[0]);
    return { avatar: await service.setAvatar(token, normalizePhoto(bytes)) };
  } finally { photoDialog = false; }
}

async function media(action, body) {
  const token = service.acquire();
  if (action === 'endpoints') return { addresses: localEndpoints() };
  if (action === 'view-open') {
    requireValue(!startingView && !viewing, 'Zaten bir izleme oturumu açık.', 409);
    startingView = true;
    try {
      const peer = await viewPeer(body.code, {
        frame: (jpeg) => { if (service.same(token)) publish('rsm:media-event', { type: 'viewer-frame', jpeg: new Uint8Array(jpeg) }); },
        end: () => { viewing = null; publish('rsm:media-event', { type: 'viewer-end' }); },
      });
      if (!service.same(token)) { peer.close(); throw new UserError(423, 'Kasa kilitlendi.'); }
      viewing = peer;
      return { ok: true };
    } finally { startingView = false; }
  }
  if (action === 'view-close') { viewing?.close(); viewing = null; return { ok: true }; }
  if (action === 'play-open') {
    requireValue(service.doc.space.recordings.some((item) => item.id === body.id), 'Oturum kaydı bulunamadı.', 404);
    requireValue(!player, 'Açık kayıt oynatımını kapatın.', 409);
    const reader = await playback(runtimeDirectory, token.id, body.id, token.key);
    if (!service.same(token) || player) { await reader.close(); throw new UserError(409, 'Oturum kaydı artık açılamıyor.'); }
    player = reader;
    return { ok: true };
  }
  if (action === 'play-next') {
    requireValue(player, 'Kayıt oynatımı sona erdi.', 404);
    const reader = player;
    try {
      const frame = await reader.next();
      requireValue(service.same(token) && reader === player, 'Kayıt oynatımı kapatıldı.', 423);
      if (frame.ended) player = null;
      return frame.ended ? frame : { wait: frame.wait, jpeg: new Uint8Array(frame.jpeg) };
    } catch (error) {
      if (player === reader) player = null;
      throw error;
    }
  }
  if (action === 'play-close') {
    const reader = player;
    player = null;
    await reader?.close();
    return { ok: true };
  }
  if (action === 'record-delete') {
    requireValue(body.confirm === true && typeof body.id === 'string', 'Silme onayı gerekir.');
    if (player?.id === body.id) { const reader = player; player = null; await reader.close(); }
    return service.removeRecording(body.id);
  }
  throw new UserError(404, 'Oturum içeriği işlemi bulunamadı.');
}

async function openWindow() {
  const desk = session.fromPartition('rsm-ui', { cache: false });
  desk.protocol.handle('rsm', asset);
  const allowedPermission = (name) => name === 'clipboard-sanitized-write' || name === 'fullscreen';
  desk.setPermissionRequestHandler((contents, perm, callback, details) =>
    callback(contents === mainWindow?.webContents && details.isMainFrame && navigation(details.requestingUrl)
      && (allowedPermission(perm) || (perm === 'media' && details.mediaTypes?.length === 1
        && details.mediaTypes[0] === 'audio' && rdp?.microphoneAllowed()))));
  desk.setPermissionCheckHandler((contents, perm, origin, details) =>
    contents === mainWindow?.webContents && origin.replace(/\/$/, '') === HOME
    && (allowedPermission(perm) || (perm === 'media' && details.isMainFrame && details.mediaType === 'audio'
      && rdp?.microphoneAllowed() === true)));
  desk.on('will-download', (event, item, contents) => {
    if (contents !== mainWindow?.webContents || !/^blob:rsm:\/\/desktop\//.test(item.getURL())) event.preventDefault();
  });
  mainWindow = new BrowserWindow({
    width: 1440, height: 920, minWidth: 900, minHeight: 600, show: false, backgroundColor: '#10070c',
    icon: path.join(ROOT, 'static', 'img', 'logo.png'), autoHideMenuBar: true,
    webPreferences: {
      session: desk, preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false,
      autoplayPolicy: 'no-user-gesture-required', devTools: !app.isPackaged,
    },
  });
  rdp = new RdpSessions(service, mainWindow, dialog, runtimeDirectory, (event) => publish('rsm:rdp-event', event),
    (bitmap, size) => nativeImage.createFromBitmap(bitmap, size), clipboard);
  terminals = new TerminalSessions(service, {send:event=>publish('rsm:terminal-event',event),dialogs:{
    open:async(title,extensions)=>{const r=await dialog.showOpenDialog(mainWindow,{title,filters:[{name:'Şifreli terminal kaydı',extensions}],properties:['openFile']});return r.canceled?null:r.filePaths[0];},
    directory:async()=>{const r=await dialog.showOpenDialog(mainWindow,{title:'Şifreli terminal kayıtları için klasör seç',properties:['openDirectory','createDirectory']});return r.canceled?null:r.filePaths[0];},
    openMany:async()=>{const r=await dialog.showOpenDialog(mainWindow,{title:'SFTP ile yüklenecek dosyaları seç',properties:['openFile','multiSelections']});return r.canceled?null:r.filePaths;},
    save:async(defaultPath,extensions)=>{const r=await dialog.showSaveDialog(mainWindow,{title:'Dosyayı kaydet',defaultPath,filters:extensions.length?[{name:'Şifreli terminal kaydı',extensions}]:undefined,properties:['showOverwriteConfirmation']});return r.canceled?null:r.filePath;},
    confirm:async(message)=>(await dialog.showMessageBox(mainWindow,{type:'question',message,buttons:['İptal','Üzerine yaz'],defaultId:0,cancelId:0,noLink:true})).response===1,
  }});
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => { if (!navigation(typeof url === 'string' ? url : url?.url ?? event.url)) event.preventDefault(); });
  mainWindow.webContents.on('will-redirect', (event) => event.preventDefault());
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
  mainWindow.webContents.on('render-process-gone', () => { service.lock('process'); if (!closing) void mainWindow.loadURL(HOME + '/app'); });
  mainWindow.on('minimize', () => rdp.hide());
  for (const event of ['restore', 'maximize', 'unmaximize']) {
    mainWindow.on(event, () => publish('rsm:rdp-event', { type: 'layout' }));
  }
  for (const event of ['enter-full-screen', 'leave-full-screen']) {
    mainWindow.on(event, () => {
      publish('rsm:window-layout', { fullscreen: mainWindow.isFullScreen() });
      publish('rsm:rdp-event', { type: 'layout' });
    });
  }
  mainWindow.on('blur', () => rdp.syncViews());
  mainWindow.on('focus', () => publish('rsm:rdp-event', { type: 'layout' }));
  mainWindow.on('close', (event) => {
    if (exitAllowed) return;
    event.preventDefault();
    void requestExit();
  });
  mainWindow.once('ready-to-show', () => {
    mainWindow.maximize();
    mainWindow.show();
    void checkForUpdates();
  });
  registerHandlers();
  await mainWindow.loadURL(HOME + '/app');
}

async function requestExit() {
  if (closing) return;
  closing = true;
  try {
    const live = (rdp?.connectedCount ?? 0)+(terminals?.connectedCount ?? 0);
    if (live && service.profile?.prefs.confirm_close !== false && mainWindow && !mainWindow.isDestroyed()) {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'question', message: String(live) + ' açık oturum kapatılacak.',
        buttons: ['İptal', 'Çıkış yap'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response !== 1) return;
    }
    shuttingDown = true;
    await shutdown();
    exitAllowed = true;
    app.quit();
  } finally { if (!shuttingDown) closing = false; }
}

async function shutdown() {
  clearInterval(vaultClock);
  clearInterval(updateClock);
  updates?.invalidate();
  service?.lock('exit');
  stopMedia();
  await rdp?.finish();
  await terminals?.finish();
  await service?.queue;
  await service?.store.auditQueue;
}

async function start() {
  requireValue(!app.isPackaged || (process.platform === 'win32' && process.arch === 'x64'), 'Bu paket Windows x64 için hazırlanmıştır.');
  const directory = path.join(app.getPath('userData'), 'secure');
  runtimeDirectory = path.join(directory, 'recordings');
  const files = await FileStore.initialize(directory);
  await clearInterruptedRecordings(runtimeDirectory);
  const updateHelper = app.isPackaged
    ? path.join(process.resourcesPath, 'update', 'RsmUpdate.exe')
    : path.join(app.getAppPath(), 'native', 'out', 'RsmUpdate.exe');
  updates = new Updates(path.join(app.getPath('userData'), 'updates'), app.getVersion(),
    app.isPackaged && process.platform === 'win32' && process.arch === 'x64' ? async installer => {
      closing = true;
      try {
        const child = spawn(updateHelper, [String(process.pid), installer], { windowsHide: true, detached: true, stdio: 'ignore' });
        await once(child, 'spawn');
        child.unref();
      } catch {
        closing = false;
        throw new UserError(500, 'Windows kurulum dosyasını başlatamadı.');
      }
    } : null, {
      managedToken: updateReadToken,
      protector: process.platform === 'win32' ? windowsUpdateProtector(updateHelper) : undefined,
      openLegacy: process.platform === 'win32' ? (bytes) => Buffer.from(safeStorage.decryptString(bytes), 'base64') : undefined,
    });
  updateReadToken = undefined;
  service = new LocalService(files, app.getVersion(), {
    send: (event) => publish('rsm:presence', event),
    lock: () => {
      rdp?.lock();
      terminals?.lock();
      updates.invalidate();
      stopMedia();
      if (!closing && mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
    },
    deleteRecordings: async (uid, ids) => { await Promise.all(ids.map((id) => deleteRecording(runtimeDirectory, uid, id))); },
  });
  Menu.setApplicationMenu(null);
  vaultClock = setInterval(() => service.tick(), 1000);
  vaultClock.unref();
  updateClock = setInterval(() => void checkForUpdates(), UPDATE_INTERVAL);
  updateClock.unref();
  powerMonitor.on('lock-screen', () => service.lockForSystem('screen'));
  powerMonitor.on('suspend', () => service.lockForSystem('suspend'));
  powerMonitor.on('resume', () => {
    service.tick();
    if (Date.now() - lastUpdateCheck >= UPDATE_INTERVAL) void checkForUpdates();
  });
  await openWindow();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  const browserState = mkdtempSync(path.join(app.getPath('temp'), 'rsm-chromium-'));
  app.setPath('sessionData', browserState);
  process.once('exit', () => {
    try { rmSync(browserState, { recursive: true, force: true }); } catch { /* The OS may still hold a Chromium cache file. */ }
  });
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on('before-quit', (event) => {
    if (exitAllowed || !service) return;
    event.preventDefault();
    void requestExit();
  });
  app.on('window-all-closed', () => { if (exitAllowed) app.quit(); });
  void app.whenReady().then(async () => {
    try { await start(); }
    catch (error) {
      dialog.showErrorBox('Remote Session Manager', error instanceof UserError ? error.message
        : 'Çalışma alanı başlatılamadı. Uygulamanın yerel veri klasörüne erişimi gerekli.');
      clearInterval(vaultClock);
      clearInterval(updateClock);
      service?.lock('exit', false);
      exitAllowed = true;
      app.quit();
    }
  });
}
