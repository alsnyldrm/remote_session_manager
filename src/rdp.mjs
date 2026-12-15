import { tx, language } from '../renderer/static/js/language.js';
import dgram from 'node:dgram';
import net from 'node:net';
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { requireValue, UserError } from './errors.mjs';
import { endpointOf } from './workspace.mjs';
import { newRecording } from './recordings.mjs';
import { servePeer } from './peer.mjs';
import { keyboardCode, shortcutKeys } from './rdp/input.mjs';
import { KeyboardCapture } from './rdp/keyboard-capture.mjs';
import { startPcscBridge, startWindowsBridge } from './rdp/pcsc.mjs';
import { startClipboardBridge } from './rdp/clipboard-bridge.mjs';
import { CLIPBOARD_TEXT_LIMIT } from './rdp/file-clipboard.mjs';

const MAX_TIME = 90_000;
const ID = /^t[1-9][0-9]{0,12}$/;
const FINGERPRINT = /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/;
const stages = () => ({
  network: tx('Sunucuya bağlanılıyor…'),
  negotiation: tx('RDP güvenlik modu görüşülüyor…'),
  tls: tx('TLS bağlantısı kuruluyor…'),
  identity: tx('Sunucu sertifikası denetleniyor…'),
  nla: tx('NLA kimlik doğrulaması yapılıyor…'),
  'card-nla': tx('Windows penceresinde akıllı kartınızı seçip PIN’inizi girin.'),
  'card-touch': tx('Windows akıllı kartı doğruluyor. Kartınız dokunma onayı istiyorsa şimdi karta dokunun.'),
  mcs: tx('RDP oturum kanalları açılıyor…'),
  desktop: tx('Uzak masaüstü hazırlanıyor…'),
});

function checkOptions(options) {
  requireValue(!options.gateway_host, tx('Bu RDP motoru doğrudan bağlantı kurar. RD Gateway alanını temizleyin.'), 501);
  requireValue(!options.remote_app, tx('Bu sürüm masaüstü açar. Doğrudan bağlanmak için RemoteApp program alanını temizleyin.'), 501);
  requireValue(!options.multimon, tx('Bu sürüm tek ekranla bağlanır. Çoklu monitör seçeneğini kapatın.'), 501);
  if (options.authentication === 'smartcard' || options.smartcard) {
    requireValue(process.platform === 'win32', tx('Yerel akıllı kart yönlendirmesi Windows gerektirir.'), 501);
  }
  requireValue(['any', 'nla', 'nla-ext', 'tls'].includes(options.security),
    tx('Otomatik, NLA, NLA genişletilmiş veya TLS güvenliğini seçin.'), 501);
}

function pointerEvent(event) {
  requireValue(event && ['move', 'button', 'wheel'].includes(event.kind)
    && Number.isSafeInteger(event.x) && Number.isSafeInteger(event.y) && event.x >= 0 && event.y >= 0
    && event.x <= 4095 && event.y <= 4095, tx('Fare konumu geçersiz.'));
  const { kind, x, y } = event;
  if (kind === 'button') {
    requireValue(Number.isInteger(event.button) && event.button >= 0 && event.button <= 4 && typeof event.down === 'boolean',
      tx('Fare tuşu geçersiz.'));
    return { kind, x, y, button: event.button, down: event.down };
  }
  if (kind === 'wheel') {
    requireValue(Number.isInteger(event.delta) && event.delta !== 0 && event.delta >= -256 && event.delta <= 255,
      tx('Fare tekerleği girdisi geçersiz.'));
    return { kind, x, y, delta: event.delta, horizontal: event.horizontal === true };
  }
  return { kind, x, y };
}

async function wake(options, connection, signal) {
  if (!options.wol_mac) return;
  const mac = Buffer.from(options.wol_mac.replace(/[:-]/g, ''), 'hex');
  const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => mac)]);
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: false });
  try {
    await new Promise((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(() => {
        try {
          socket.setBroadcast(true);
          socket.send(packet, 9, options.wol_broadcast || '255.255.255.255', (error) => error ? reject(error) : resolve());
        } catch (error) { reject(error); }
      });
    });
  } catch { throw new UserError(502, tx('Wake-on-LAN paketi gönderilemedi. Yayın adresini ve ağı kontrol edin.')); }
  finally { try { socket.close(); } catch { /* The socket was not bound. */ } }
  const until = Date.now() + 30_000;
  while (!signal.aborted && Date.now() < until) {
    const live = await new Promise((resolve) => {
      const probe = net.createConnection({ host: connection.host, port: connection.port, signal });
      probe.setTimeout(1000);
      const done = (ok) => { probe.destroy(); resolve(ok); };
      probe.once('connect', () => done(true));
      probe.once('timeout', () => done(false));
      probe.once('error', () => done(false));
    });
    if (live) return;
    await delay(1000, undefined, { signal });
  }
}

export class RdpSessions {
  constructor(service, window, dialog, recordings, publish, imageFromBitmap, systemClipboard) {
    Object.assign(this, { service, window, dialog, recordings, publish, imageFromBitmap, systemClipboard });
    this.sessions = new Map();
    this.pending = new Set();
    this.selected = null;
    if (process.platform === 'win32') {
      this.keyboard = new KeyboardCapture(window, (row, input) => {
        if (this.keyboardTarget() !== row) return;
        if (input.kind === 'scan' && input.down && !this.service.touch()) return;
        this.send(row, input);
      }, (row) => {
        if (this.live(row)) {
          this.send(row, { kind: 'release' });
          this.event(row, { type: 'keyboard-unavailable' });
        }
      });
    }
  }

  get connectedCount() {
    return [...this.sessions.values()].filter((row) => row.status === 'connected').length;
  }

  live(row) { return this.sessions.get(row.id) === row && !row.abort.signal.aborted && this.service.same(row.token); }

  event(row, event) {
    if (!this.window.isDestroyed()) this.publish({ ...event, id: row.id, generation: row.generation });
  }

  begin({ id, generation, connection, geometry }) {
    const token = this.service.acquire();
    requireValue(typeof id === 'string' && ID.test(id) && Number.isSafeInteger(generation) && generation > 0 && typeof connection === 'string',
      tx('Oturum tanımı geçersiz.'));
    const details = this.service.connection(token, connection);
    requireValue((details.protocol??'rdp')==='rdp',tx('Bu bağlantı RDP protokolü değil.'));
    checkOptions(details.options);
    const old = this.sessions.get(id);
    requireValue(!old || generation > old.generation, tx('Oturum daha güncel bir bağlantı başlattı.'), 409);
    if (old) this.end(old, tx('Yeniden bağlanılıyor.'));
    const row = {
      id, generation, uid: token.id, token, connection, endpoint: endpointOf(details),
      host: details.host, name: details.name, options: details.options,
      status: 'connecting', abort: new AbortController(), visible: false,
    };
    this.sessions.set(id, row);
    this.view({ id, generation, geometry });
    void this.launch(row, details).catch((error) => {
      if (this.live(row)) this.end(row, error instanceof UserError ? error.message : tx('JavaScript RDP oturumu açılamadı.'), true);
    });
    return { ok: true };
  }

  async launch(row, details) {
    await wake(row.options, details, row.abort.signal);
    if (!this.live(row)) return;
    row.permit = new Int32Array(new SharedArrayBuffer(4));
    Atomics.store(row.permit, 0, 1);
    if (row.options.smartcard || row.options.authentication === 'smartcard') {
      row.pcsc = startPcscBridge(() => this.live(row) && Atomics.load(row.permit, 0) === 1, () => {
        if (this.live(row)) this.end(row, tx('Windows akıllı kart köprüsü çalıştırılamadı.'), true);
      });
    }
    const pcscPort = row.pcsc?.port;
    if (row.options.printing && process.platform === 'win32') {
      row.printer = startWindowsBridge('printer', 'RsmPrinter.exe',
        () => this.live(row) && row.authorized && Atomics.load(row.permit, 0) === 1,
        () => {
          if (this.live(row)) this.event(row, { type: 'resource-warning', message: tx('Windows yazıcı köprüsü çalıştırılamadı.') });
        }, 1024 * 1024 + 64, true);
    }
    if (row.options.clipboard && process.platform === 'win32') {
      row.clipboardSource = startWindowsBridge('clipboard', 'RsmClipboard.exe',
        () => this.live(row) && row.authorized && Atomics.load(row.permit, 0) === 1,
        () => {
          if (this.live(row)) this.event(row, { type: 'resource-warning', message: tx('Yerel Windows panosu okunamadı.') });
        }, 1024 * 1024 + 64, false, ['--local']);
    }
    const clipboardPort = row.clipboardSource?.port;
    const printerPort = row.printer?.port;
    const parentWindow = row.options.authentication === 'smartcard' ? this.window.getNativeWindowHandle().readBigUInt64LE() : undefined;
    const worker = new Worker(new URL('./rdp/worker.mjs', import.meta.url), {
      workerData: { language, host: row.host, port: details.port, options: row.options, machineId: row.uid, permit: row.permit.buffer,
        width: row.requested?.width, height: row.requested?.height, desktopScale: row.requested?.desktopScale,
        pcscPort, printerPort, clipboardPort, parentWindow, clipboardFiles: process.platform === 'win32' },
      transferList: [pcscPort, printerPort, clipboardPort].filter(Boolean),
    });
    row.worker = worker;
    this.armDeadline(row);
    worker.on('message', (event) => { if (this.live(row)) this.onWorker(row, event); });
    worker.once('error', () => { if (this.live(row)) this.end(row, tx('JavaScript RDP motorunda beklenmeyen bir hata oluştu.'), true); });
    worker.once('exit', () => { if (this.live(row)) this.end(row, tx('JavaScript RDP oturumu sonlandı.'), row.status === 'connecting'); });
    this.syncView(row);
  }

  armDeadline(row) {
    clearTimeout(row.deadline);
    row.deadline = setTimeout(() => {
      if (this.live(row)) this.end(row, tx('Uzak sunucu zamanında yanıt vermedi. ') + (stages()[row.stage] || ''), true);
    }, MAX_TIME);
  }

  onWorker(row, event) {
    if (event.type === 'progress') {
      row.stage = event.stage;
      this.event(row, { type: 'progress', message: stages()[event.stage] });
    } else if (event.type === 'identity') {
      void this.authorize(row, event.fingerprint);
    } else if (event.type === 'connected') {
      if (row.status !== 'connecting') return;
      clearTimeout(row.deadline);
      row.status = 'connected';
      void this.service.rdpAudit(row.connection, true, row.token).catch(() => {});
      this.event(row, event);
      this.syncView(row);
    } else if (event.type === 'frame') {
      if (row.visible) {
        row.inFlight = event.serial;
        this.event(row, event);
      } else this.send(row, { kind: 'ack', serial: event.serial });
    } else if (event.type === 'capture') {
      if (row.writer || row.share) this.captureImage(row, event);
    } else if (event.type === 'clipboard-files') {
      this.offerFiles(row, event);
    } else if (event.type === 'clipboard-text') {
      if (row.visible && row.authorized && row.options.clipboard && this.selected === row.id
          && (row.clipboardFocused || Date.now() < row.clipboardUntil || (event.manual && this.window.isFocused()))) {
        if (this.fileOffer?.row === row) this.clearFileOffer(this.fileOffer);
        try {
          this.systemClipboard.writeText(event.text);
          if (event.manual) this.event(row, { type: 'clipboard-text-ready' });
        } catch {
          this.event(row, { type: 'resource-warning', message: tx('Uzak metin yerel panoya yazılamadı.') });
        }
      }
    } else if (event.type === 'clipboard-files-clear' || event.type === 'clipboard-file-data') {
      const offer = this.fileOffer;
      if (offer?.row !== row || offer.id !== event.offerId) return;
      if (event.type === 'clipboard-files-clear') this.clearFileOffer(offer);
      else offer.bridge?.reply(event.requestId, event.data);
    } else if (event.type === 'microphone-start') {
      if (row.options.microphone && row.visible) {
        row.microphone = event.captureId;
        this.event(row, event);
      }
    } else if (event.type === 'microphone-stop') {
      row.microphone = null;
      this.event(row, event);
    } else if (event.type === 'ended') {
      this.end(row, event.message, event.error, event.code);
    } else if (event.type === 'size' || event.type === 'display-info' || event.type === 'resource-warning'
        || (row.visible && ['cursor', 'audio', 'audio-stop', 'operation', 'operation-ok'].includes(event.type))) {
      this.event(row, event);
    }
  }

  clearFileOffer(offer) {
    if (this.fileOffer !== offer) return;
    this.fileOffer = null;
    if (this.live(offer.row)) this.send(offer.row, { kind: 'clipboard-files-retire', offerId: offer.id });
    if (offer.bridge) {
      this.clipboardClosed = offer.bridge.close();
      this.track(this.clipboardClosed);
    }
  }

  offerFiles(row, event) {
    if (process.platform !== 'win32' || !row.options.clipboard || !row.authorized
        || (!row.clipboardFocused && Date.now() >= (row.clipboardUntil ?? 0))
        || (this.selected && this.selected !== row.id)) {
      this.send(row, { kind: 'clipboard-files-retire', offerId: event.offerId });
      return;
    }
    if (this.fileOffer) this.clearFileOffer(this.fileOffer);
    const offer = { row, id: event.offerId };
    this.fileOffer = offer;
    const start = async () => {
      await this.clipboardClosed;
      if (!this.live(row) || this.fileOffer !== offer) return;
      const failure = () => {
        this.clearFileOffer(offer);
        if (this.live(row)) this.event(row, { type: 'resource-warning', message: tx('Windows dosya panosu açılamadı.') });
      };
      offer.bridge = startClipboardBridge(event.descriptors, (request) => {
        if (!this.live(row) || this.fileOffer !== offer) return offer.bridge.reply(request.requestId, null);
        this.send(row, { ...request, kind: 'clipboard-file-read', offerId: offer.id });
      }, () => this.event(row, { type: 'clipboard-files-ready' }), failure);
      if (!offer.bridge) failure();
    };
    void start().catch(() => this.clearFileOffer(offer));
  }

  captureImage(row, event) {
    try {
      const image = this.imageFromBitmap(Buffer.from(event.buffer), { width: event.width, height: event.height });
      const jpeg = image.toJPEG(70);
      if (!jpeg.length || jpeg.length > 1_000_000) return;
      if (row.writer && !row.writer.push(jpeg)) void this.stopRecording(row).catch(() => {});
      row.share?.push(jpeg);
    } catch {
      if (row.writer) void this.stopRecording(row).catch(() => {});
      this.stopShare(row);
    }
  }

  currentConnection(row) {
    const current = this.service.connection(row.token, row.connection);
    requireValue(endpointOf(current) === row.endpoint && JSON.stringify(current.options) === JSON.stringify(row.options),
      tx('Bağlantı ayarları değişti. Yeniden bağlanın.'));
    return current;
  }

  async authorize(row, fingerprint) {
    if (row.authorizing || row.authorized) return;
    row.authorizing = true;
    try {
      requireValue(FINGERPRINT.test(fingerprint), tx('Sunucu sertifikasının parmak izi okunamadı.'));
      const current = this.currentConnection(row);
      const policy = current.options.cert_policy ?? 'ask';
      if (current.cert_fingerprint !== fingerprint && policy !== 'accept') {
        const changed = Boolean(current.cert_fingerprint);
        requireValue(policy !== 'reject', changed ? tx('RDP sunucu sertifikasının parmak izi değişti. Bağlantı reddedildi.')
          : tx('RDP sunucu sertifikası henüz onaylanmadı. Bağlantı reddedildi.'), 403);
        this.armDeadline(row);
        const { response } = await this.dialog.showMessageBox(this.window, {
          type: 'warning', title: changed ? tx('RDP sunucu sertifikası değişti') : tx('Bilinmeyen RDP sunucu sertifikası'),
          message: row.name + ' · ' + row.host,
          detail: (changed ? tx('Önceki SHA-256:\n') + current.cert_fingerprint + '\n\n' : '')
            + tx('Sunulan TLS sertifikasına ait SHA-256 parmak izi:\n') + fingerprint
            + tx('\n\nParmak izini güvenilir bir kaynaktan doğruladıysanız onaylayın. Onay bu bağlantıya kaydedilir.'),
          buttons: [tx('Vazgeç'), tx('Onayla ve bağlan')], defaultId: 0, cancelId: 0, noLink: true,
          signal: row.abort.signal,
        });
        if (!this.live(row)) return;
        requireValue(response === 1, tx('Sunucu sertifikası onaylanmadı.'));
        this.currentConnection(row);
        await this.service.rememberTrust(row.token, row.connection, row.endpoint, fingerprint);
        if (!this.live(row)) return;
        this.event(row, { type: 'trusted', fingerprint });
      }
      let driveRoot;
      if (row.options.drive) {
        this.armDeadline(row);
        const selection = await this.dialog.showOpenDialog(this.window, {
          title: row.name + tx(' · Aktarım klasörü seçin (okuma, yazma ve silme)'),
          buttonLabel: tx('Bu klasörü paylaş'), properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
        });
        if (!this.live(row)) return;
        if (!selection.canceled && selection.filePaths.length === 1) {
          driveRoot = await realpath(selection.filePaths[0]).catch(() => {
            throw new UserError(400, tx('Seçilen aktarım klasörü açılamadı.'));
          });
          const privateRoot = await realpath(path.dirname(this.service.store.directory));
          const inside = (parent, child) => {
            const relative = path.relative(parent, child);
            return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
          };
          requireValue(driveRoot !== path.parse(driveRoot).root && !inside(driveRoot, privateRoot) && !inside(privateRoot, driveRoot),
            tx('Aktarım için uygulama verilerinin dışında ayrı bir klasör seçin.'));
        }
        if (!this.live(row)) return;
      }
      const latest = this.currentConnection(row);
      requireValue(policy === 'accept' || latest.cert_fingerprint === fingerprint, tx('Onaylı sertifika parmak izi değişti. Yeniden bağlanın.'));
      const credentials = row.options.authentication === 'smartcard'
        ? { username: '', domain: '', password: '' }
        : this.service.connection(row.token, row.connection, true).credentials;
      try {
        const { username, domain, password } = credentials;
        row.authorized = true;
        this.armDeadline(row);
        this.send(row, { kind: 'identity', credentials: { username, domain, password, driveRoot } });
      } finally { for (const key of Object.keys(credentials)) credentials[key] = ''; }
    } catch (error) {
      if (this.live(row)) this.end(row, error instanceof UserError ? error.message : tx('Sunucu sertifikası onaylanamadı.'), true);
    } finally { row.authorizing = false; }
  }

  send(row, data) { row.worker?.postMessage(data); }

  view({ id, generation, geometry }) {
    const row = this.sessions.get(id);
    if (!row || row.generation !== generation || !this.live(row)) return { ok: false };
    if (!geometry || ![geometry.width, geometry.height].every(Number.isFinite)) return { ok: false };
    const width = Math.max(0, Math.min(4096, Math.round(geometry.width)));
    const height = Math.max(0, Math.min(4096, Math.round(geometry.height)));
    const desktopScale = Number.isFinite(geometry.desktopScale) ? Math.max(100, Math.min(500, Math.round(geometry.desktopScale))) : 100;
    row.requested = { width, height, desktopScale, visible: geometry.visible === true, input: geometry.input !== false,
      keyboard: geometry.keyboard === true };
    if (geometry.selected === true) {
      const old = this.sessions.get(this.selected);
      this.selected = row.id;
      if (old && old !== row) this.syncView(old);
    } else if (this.selected === id) this.selected = null;
    this.syncView(row);
    this.syncKeyboard();
    return { ok: true };
  }

  keyboardTarget() {
    const row = this.sessions.get(this.selected);
    return row?.visible && row.requested.input && row.requested.keyboard && this.live(row)
      && !this.window.isDestroyed() && this.window.isFocused() && !this.window.isMinimized() ? row : null;
  }

  microphoneAllowed() {
    const row = this.sessions.get(this.selected);
    return Boolean(row?.microphone && row.options.microphone && row.visible && row.requested.input
      && this.live(row) && this.window.isFocused() && !this.window.isMinimized());
  }

  syncKeyboard() { if (this.keyboard) this.keyboard.activate(this.keyboardTarget()); }

  syncView(row) {
    if (!row.requested) return;
    const selected = this.selected === row.id && !this.window.isMinimized();
    const visible = row.status === 'connected' && row.requested.visible && selected;
    const input = visible && row.requested.input && this.window.isFocused();
    if (row.clipboardFocused && !input) row.clipboardUntil = Date.now() + 5000;
    row.clipboardFocused = input;
    row.visible = visible;
    this.send(row, { ...row.requested, kind: 'view', selected, visible, input });
  }

  get(body) {
    const row = this.sessions.get(body.id);
    requireValue(row && row.generation === body.generation && this.live(row), tx('RDP oturumu bulunamadı.'), 404);
    return row;
  }

  pointer(body) {
    this.service.acquire();
    const row = this.get(body);
    if (row.status === 'connected') this.interact(row, 'pointer', body);
  }

  async command(action, body) {
    if (action === 'start') return this.begin(body);
    this.service.acquire();
    if (action === 'view') return this.view(body);
    const row = this.get(body);
    if (action === 'close') { this.end(row, tx('Bağlantı kapatıldı.')); return { ok: true }; }
    requireValue(row.status === 'connected', tx('RDP oturumu henüz bağlı değil.'), 409);
    if (action === 'ack') {
      if (Number.isSafeInteger(body.serial) && row.inFlight === body.serial) {
        row.inFlight = null;
        this.send(row, { kind: 'ack', serial: body.serial });
      }
    } else if (action === 'release') this.send(row, { kind: 'release' });
    else if (action === 'record-start') return this.startRecording(row, body.confirm);
    else if (action === 'record-stop') return this.stopRecording(row);
    else if (action === 'share-start') return this.startShare(row, body);
    else if (action === 'share-stop') this.stopShare(row);
    else if (action === 'microphone-result' || action === 'microphone-data') {
      requireValue(this.selected === row.id && this.microphoneAllowed() && row.microphone === body.captureId,
        tx('Mikrofon bu oturum için açık değil.'), 409);
      if (action === 'microphone-result') {
        requireValue(typeof body.ok === 'boolean', tx('Mikrofon durumu geçersiz.'));
        this.send(row, { kind: action, captureId: body.captureId, ok: body.ok });
      } else {
        requireValue(body.data instanceof ArrayBuffer && body.data.byteLength > 0 && body.data.byteLength <= 32768,
          tx('Mikrofon verisi geçersiz.'));
        this.send(row, { kind: action, captureId: body.captureId, data: body.data });
      }
    }
    else this.interact(row, action, body);
    return { ok: true };
  }

  interact(row, action, body) {
    const clipboard = action === 'clipboard' || action === 'clipboard-read';
    requireValue(row.visible && (clipboard || row.requested.input) && this.selected === row.id
      && this.window.isFocused() && !this.window.isMinimized(),
      tx('Önce bu oturumu etkinleştirin.'), 409);
    if (action === 'key') {
      requireValue(keyboardCode(body.code) && typeof body.down === 'boolean', tx('Klavye girdisi geçersiz.'));
      if (body.down && !this.service.touch()) return;
      this.send(row, { kind: 'key', code: body.code, down: body.down });
    } else if (action === 'keyboard-sync') {
      requireValue(Number.isInteger(body.flags) && body.flags >= 0 && body.flags <= 7, tx('Klavye durumu geçersiz.'));
      this.send(row, { kind: 'keyboard-sync', flags: body.flags });
    } else if (action === 'keys') {
      requireValue(Array.isArray(body.keys) && body.keys.length > 0 && body.keys.length <= 5 && shortcutKeys(body.keys),
        tx('Klavye kısayolu geçersiz.'));
      if (!this.service.touch()) return;
      this.send(row, { kind: 'keys', keys: body.keys });
    } else if (action === 'pointer') {
      const event = pointerEvent(body.event);
      if (event.kind === 'move' || this.service.touch()) this.send(row, { kind: 'pointer', event });
    } else if (clipboard) {
      requireValue(row.options.clipboard, tx('Bağlantıda pano yönlendirmesi kapalı.'));
      if (action === 'clipboard') {
        requireValue(typeof body.text === 'string' && body.text.length > 0 && body.text.length <= CLIPBOARD_TEXT_LIMIT && !body.text.includes('\0'),
          tx('Pano metni geçersiz.'));
        this.send(row, { kind: action, text: body.text });
      } else this.send(row, { kind: action });
    } else throw new UserError(404, tx('Oturum işlemi bulunamadı.'));
  }

  async startRecording(row, confirm) {
    requireValue(confirm === true, tx('Kayıt için kullanıcı onayı gerekir.'));
    requireValue(!row.writer && !row.startingRecord, tx('Bu oturum zaten kaydediliyor.'), 409);
    row.startingRecord = true;
    try {
      const token = this.service.acquire();
      const writer = await newRecording(this.recordings, row.uid, token.key, row.name);
      if (!this.live(row) || !this.service.same(token)) {
        await writer.stop();
        throw new UserError(423, tx('Oturum kapandı veya kasa kilitlendi.'));
      }
      row.writer = writer;
      this.capture(row);
      this.event(row, { type: 'recording', active: true });
      return { ok: true };
    } finally { row.startingRecord = false; }
  }

  async stopRecording(row) {
    if (!row.writer) return { ok: true, saved: false };
    const writer = row.writer;
    row.writer = null;
    this.capture(row);
    let saved = false;
    try {
      const record = await writer.stop();
      if (record) {
        saved = true;
        await this.service.recording(record, row.token).catch(() => {});
      }
      return { ok: true, saved };
    } finally { this.event(row, { type: 'recording', active: false, saved }); }
  }

  async startShare(row, body) {
    requireValue(body.confirm === true, tx('İzleme daveti için kullanıcı onayı gerekir.'));
    requireValue(!row.share && !row.startingShare, tx('Bu oturum zaten paylaşılıyor.'), 409);
    row.startingShare = true;
    try {
      const share = await servePeer(body.address, {
        join: () => this.event(row, { type: 'share-joined' }),
        end: () => {
          row.share = null;
          this.capture(row);
          this.event(row, { type: 'sharing', active: false });
        },
      });
      if (!this.live(row)) { share.close(); throw new UserError(423, tx('Oturum kapandı veya kasa kilitlendi.')); }
      row.share = share;
      this.capture(row);
      this.event(row, { type: 'sharing', active: true });
      return { code: share.code, expires: share.expires };
    } finally { row.startingShare = false; }
  }

  stopShare(row) { row.share?.close(); }
  capture(row) { this.send(row, { kind: 'capture', enabled: Boolean(row.writer || row.share) }); }

  track(promise) {
    this.pending.add(promise);
    void promise.finally(() => this.pending.delete(promise));
  }

  end(row, message, error = false, code = null) {
    if (row.permit) Atomics.store(row.permit, 0, 0);
    row.abort.abort();
    clearTimeout(row.deadline);
    if (this.sessions.get(row.id) === row) this.sessions.delete(row.id);
    if (this.selected === row.id) this.selected = null;
    this.syncKeyboard();
    this.stopShare(row);
    if (row.writer) this.track(this.stopRecording(row).catch(() => {}));
    if (row.status === 'connected') void this.service.rdpAudit(row.connection, false, row.token).catch(() => {});
    if (row.pcsc) this.track(row.pcsc.close().catch(() => {}));
    if (row.printer) this.track(row.printer.close().catch(() => {}));
    if (row.clipboardSource) this.track(row.clipboardSource.close().catch(() => {}));
    if (this.fileOffer?.row === row) this.clearFileOffer(this.fileOffer);
    if (row.worker) this.track(row.worker.terminate().catch(() => {}));
    const suffix = Number.isInteger(code) ? ' (0x' + (code >>> 0).toString(16).toUpperCase().padStart(8, '0') + ')' : '';
    this.event(row, { type: 'ended', message: message + suffix, error, code });
  }

  syncViews() {
    for (const row of this.sessions.values()) this.syncView(row);
    this.syncKeyboard();
  }

  hide() {
    this.selected = null;
    this.syncViews();
  }

  lock() {
    for (const row of this.sessions.values()) this.end(row, tx('Kasa kilitlendi. Uzak oturum kapatıldı.'));
    this.keyboard?.close();
  }

  async finish() {
    this.lock();
    await Promise.allSettled(this.pending);
  }
}
