import { tx } from '../../renderer/static/js/language.js';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import tls from 'node:tls';
import { setImmediate as yieldToInput } from 'node:timers/promises';
import { AudioChannel } from './audio.mjs';
import { ClipboardChannel, DisplayChannel, VirtualChannels } from './channels.mjs';
import { account, credssp, credsspSmartcard } from './credssp.mjs';
import { GraphicsChannel } from './gfx.mjs';
import { Desktop, FastPath } from './graphics.mjs';
import { surfaceCommands } from './surface.mjs';
import { RemoteInput, fastPointerPacket } from './input.mjs';
import { Licensing } from './licensing.mjs';
import { DeviceChannel } from './smartcard.mjs';
import { DriveDevice } from './drive.mjs';
import { LocalClipboardSource } from './file-clipboard.mjs';
import { MicrophoneChannel } from './microphone.mjs';
import { PrinterDevices } from './printer.mjs';
import { PROTOCOL, SERVER_CHANNEL, attachChannels, clientInfo, confirmActive, connectInitial, demandActive, fullColorDepth, negotiation,
  parseConnectResponse, parseNegotiation, readDataFrame, screenSize, sendDataFrame, shareData } from './protocol.mjs';
import { Reader, RdpError, SocketReader, bytes, concat, le16, le32, packetCheck, x224 } from './wire.mjs';

const FRAME_INTERVAL = 1000 / 60;
const RECEIVE_SLICE_MS = 4;
const STAGES = {
  network: tx('RDP sunucusuna ulaşılamadı. Adresi, portu ve ağ erişimini kontrol edin.'),
  negotiation: tx('RDP güvenlik müzakeresi tamamlanamadı.'),
  tls: tx('Uzak RDP sunucusuyla TLS el sıkışması tamamlanamadı.'),
  identity: tx('Sunucunun TLS anahtarı doğrulanamadı.'),
  nla: tx('NLA kimlik doğrulaması tamamlanamadı. Kullanıcı adı, etki alanı ve parolayı kontrol edin.'),
  'card-nla': tx('Akıllı kartla NLA tamamlanamadı. Okuyucuyu, sunucu DNS adını ve etki alanı erişimini kontrol edin.'),
  'card-touch': tx('Windows kartın kimlik doğrulamasını tamamlayamadı.'),
  mcs: tx('RDP oturum kanalları açılamadı.'),
  desktop: tx('RDP masaüstü oturumu sona erdi.'),
};
const MCS_PHASES = {
  resources: tx('Yerel kaynak hazırlığı'),
  conference: tx('MCS/GCC sunucu yanıtı'),
  channels: tx('MCS kanal kaydı'),
  clientInfo: tx('RDP oturum ayarları'),
};
const TLS_COMPATIBILITY_ERRORS = new Set([
  'ECONNRESET',
  'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION',
  'ERR_SSL_UNSUPPORTED_PROTOCOL',
  'ERR_SSL_VERSION_TOO_LOW',
  'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE',
  'ERR_SSL_NO_SHARED_CIPHER',
  'ERR_SSL_NO_SUITABLE_SIGNATURE_ALGORITHM',
  'ERR_SSL_LEGACY_SIGALG_DISALLOWED_OR_UNSUPPORTED',
  'ERR_SSL_DH_KEY_TOO_SMALL',
]);
// Standalone Node uses OpenSSL. Electron's BoringSSL rejects @SECLEVEL.
const OPENSSL_LEGACY_LEVEL = process.versions.electron ? '' : ':@SECLEVEL=0';
const TLS_MODERN_OPTIONS = { minVersion: 'TLSv1.2' };
const TLS_COMPATIBILITY_OPTIONS = { minVersion: 'TLSv1', maxVersion: 'TLSv1.2' };
if (OPENSSL_LEGACY_LEVEL) TLS_COMPATIBILITY_OPTIONS.ciphers = tls.DEFAULT_CIPHERS + OPENSSL_LEGACY_LEVEL;
const TLS_RSA_OPTIONS = {
  ...TLS_COMPATIBILITY_OPTIONS,
  // These suites use RSA key encipherment. TLS 1.3 requires a signing key.
  ciphers: 'AES128-GCM-SHA256:AES256-GCM-SHA384:AES128-SHA256:AES256-SHA256:AES128-SHA:AES256-SHA' + OPENSSL_LEGACY_LEVEL,
};
const TLS_RSA_SIGNATURE_OPTIONS = {
  ...TLS_COMPATIBILITY_OPTIONS,
  ciphers: 'ECDHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-RSA-AES128-SHA256:'
    + 'ECDHE-RSA-AES256-SHA384:ECDHE-RSA-AES128-SHA:ECDHE-RSA-AES256-SHA' + OPENSSL_LEGACY_LEVEL,
};
const SESSION_ERRORS = new Map([
  [1, tx('Uzak sunucu oturumu sonlandırdı.')],
  [2, tx('Uzak Windows oturumunda çıkış yapıldı.')],
  [3, tx('Boşta kalma süresi doldu.')],
  [4, tx('Sunucunun oturum süresi doldu.')],
  [5, tx('Başka bir bağlantı bu oturumun yerini aldı.')],
  [7, tx('Uzak sunucu bağlantıyı reddetti.')],
  [9, tx('Hesabın uzak masaüstüne bağlanma yetkisi yok.')],
  [0x100, tx('Uzak Windows sunucusu bir RDP lisansı sağlayamadı.')],
  [0x000010d1, tx('Uzak sunucu RDP ekran yenileme isteğini reddetti.')],
]);

function kerberosHost(host, peer) {
  if (net.isIP(host)) {
    const dns = (peer.subjectaltname || '').split(', ')
      .filter((entry) => entry.startsWith('DNS:')).map((entry) => entry.slice(4));
    const names = [...new Set(dns.filter((name) => /^[A-Za-z0-9.-]+$/.test(name)))];
    host = names.length === 1 ? names[0] : peer.subject?.CN;
  }
  packetCheck(typeof host === 'string' && /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(host) && !net.isIP(host),
    tx('Akıllı kartla NLA için bağlantı adresinde sunucunun tam DNS adını kullanın.'));
  return host;
}

export class RdpClient {
  constructor({ host, port, options, width, height, desktopScale = 100, machineId, permit, parentWindow, clipboardFiles = false }, {
    trust, notify, pcsc = null, printerBridge = null, clipboardBridge = null,
  }) {
    Object.assign(this, { host, port, options, machineId, trust, notify, pcsc, parentWindow, printerBridge, clipboardFiles, clipboardBridge });
    this.cardLogon = options.authentication === 'smartcard';
    this.permit = permit ? new Int32Array(permit) : null;
    this.initial = { ...screenSize(width, height), desktopScale, bpp: fullColorDepth(options) };
    this.desktop = new Desktop();
    this.fastPath = new FastPath();
    this.input = new RemoteInput((events) => this.data(0x1c, events), (type, flags, x, y) => {
      if (!this.settings?.fastPointer) return false;
      this.write(fastPointerPacket(type, flags, x, y));
      return true;
    });
    this.stage = 'network';
    this.frameSerial = 0;
    this.keyboardFlags = 0;
  }

  allowed() { return !this.closed && (!this.permit || Atomics.load(this.permit, 0) === 1); }

  progress(stage) {
    this.stage = stage;
    this.notify({ type: 'progress', stage });
  }

  failure(error) {
    const code = Number.isInteger(error?.code) ? error.code : null;
    const tlsCode = this.stage === 'tls' && typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code)
      ? ' (' + error.code + ')' : '';
    const ordinaryEnd = this.connected && (error?.code === 'ECONNRESET' || error?.message === tx('Sunucu uzak masaüstü bağlantısını kapattı.')
      || (this.serverEnd && code !== null && code >= 1 && code <= 5));
    let message = error instanceof RdpError ? error.message : STAGES[this.stage] + tlsCode;
    if (this.stage === 'mcs' && this.mcsPhase) {
      const reason = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code) ? ' / ' + error.code : '';
      message += ' (' + MCS_PHASES[this.mcsPhase] + reason + ')';
    }
    return {
      type: 'ended',
      message,
      error: !ordinaryEnd,
      code,
    };
  }

  async connectTransport(options, mode) {
    packetCheck(this.allowed(), tx('RDP bağlantısı iptal edildi.'));
    this.progress('network');
    const tcp = net.createConnection({ host: this.host, port: this.port });
    this.socket = tcp;
    this.reader = new SocketReader(tcp);
    tcp.setNoDelay(true);
    tcp.setKeepAlive(true, 30000);
    await once(tcp, 'connect');

    this.progress('negotiation');
    const { packet, requested, allowed } = negotiation(mode);
    tcp.write(packet);
    const reply = await this.reader.frame();
    const protocol = parseNegotiation(reply.data, allowed);
    packetCheck(!this.cardLogon || protocol !== PROTOCOL.TLS,
      tx('Akıllı kartla doğrudan oturum açmak için uzak sunucunun NLA sunması gerekiyor.'));
    this.protocol = protocol;

    this.progress('tls');
    this.reader.detach();
    const socket = tls.connect({ socket: tcp, servername: net.isIP(this.host) ? undefined : this.host,
      ...options, rejectUnauthorized: false });
    this.socket = socket;
    this.reader = new SocketReader(socket);
    await once(socket, 'secureConnect');
    return { socket, protocol, requested };
  }

  async connectRdp() {
    let options = TLS_MODERN_OPTIONS;
    // Older profiles saved smart-card logon as TLS. Offer NLA before prompting.
    const mode = this.cardLogon && this.options.security === 'tls' ? 'any' : this.options.security;
    for (;;) {
      try { return await this.connectTransport(options, mode); }
      catch (error) {
        if (!this.allowed()) throw error;
        if (this.stage !== 'tls') throw error;
        if (error.code === 'ERR_SSL_KEY_USAGE_BIT_INCORRECT' && options !== TLS_RSA_SIGNATURE_OPTIONS) {
          options = options === TLS_RSA_OPTIONS ? TLS_RSA_SIGNATURE_OPTIONS : TLS_RSA_OPTIONS;
        } else if (options === TLS_MODERN_OPTIONS && TLS_COMPATIBILITY_ERRORS.has(error.code)) {
          options = TLS_COMPATIBILITY_OPTIONS;
        } else throw error;
        // Start a fresh RDP handshake before any certificate approval or secret lookup.
        this.socket.destroy();
      }
    }
  }

  async open() {
    let credentials;
    try {
      const { socket, protocol, requested } = await this.connectRdp();
      const peer = socket.getPeerCertificate();
      packetCheck(peer?.raw, tx('Sunucu bir TLS sertifikası sunmadı.'));
      const certificate = new X509Certificate(peer.raw);
      const now = Date.now();
      packetCheck(now >= Date.parse(certificate.validFrom) && now <= Date.parse(certificate.validTo), tx('Sunucunun TLS sertifikası geçerlilik süresi dışında.'));
      const key = certificate.publicKey;
      const spki = key.export({ format: 'der', type: 'spki' });
      const fingerprint = createHash('sha256').update(spki).digest('hex').toUpperCase().match(/../g).join(':');

      this.progress('identity');
      // The main process applies the certificate policy before releasing credentials.
      credentials = await this.trust(fingerprint);
      packetCheck(credentials && this.allowed() && !socket.destroyed, tx('Sunucu sertifikası onaylanmadı.'));

      if (protocol !== PROTOCOL.TLS) {
        if (this.cardLogon) {
          this.progress('card-nla');
          await credsspSmartcard(socket, this.reader, this.pcsc, spki, kerberosHost(this.host, peer),
            this.parentWindow, () => this.allowed(), () => this.progress('card-touch'));
        } else {
          this.progress('nla');
          await credssp(socket, this.reader, credentials, spki, this.host, () => this.allowed());
        }
        if (protocol === PROTOCOL.NLA_EXT) {
          const status = (await this.reader.take(4)).readUInt32LE();
          if (status !== 0) throw new RdpError(tx('Sunucu bu hesabın uzak oturum açmasına izin vermedi.'), status);
        }
      }
      this.progress('mcs');
      this.mcsPhase = 'resources';
      const names = [];
      const drive = this.options.drive && credentials.driveRoot ? new DriveDevice(credentials.driveRoot, () => this.allowed()) : null;
      let printers = null;
      if (this.options.printing && this.printerBridge) {
        const devices = new PrinterDevices(this.printerBridge);
        if (await devices.list().catch(() => false)) printers = devices;
        else this.notify({ type: 'resource-warning', message: tx('Yönlendirilebilen bir yerel Windows yazıcısı bulunamadı.') });
      }
      let card = null;
      if (this.cardLogon || this.options.smartcard) {
        packetCheck(this.pcsc, tx('Yerel Windows akıllı kart köprüsü açılamadı.'));
        card = this.pcsc;
      }
      if (card || drive || printers) names.push('rdpdr');
      if (this.options.clipboard) names.push('cliprdr');
      if (this.options.audio) names.push('rdpsnd');
      if (this.initial.bpp === 32) {
        this.graphics = new GraphicsChannel(this.desktop, (width, height) => {
          if (this.connected) this.notify({ type: 'size', width, height });
        });
      }
      if (this.graphics || this.options.resize !== 'none' || this.options.microphone) names.push('drdynvc');
      this.mcsPhase = 'conference';
      this.gccSent = true;
      socket.write(connectInitial(this.options, this.initial, protocol, names));
      const joined = parseConnectResponse((await this.reader.frame()).data, requested, names);
      this.mcsPhase = 'channels';
      this.global = joined.globalId;
      this.messageId = joined.messageId;
      this.user = await attachChannels(socket, this.reader, joined);
      this.channels = new VirtualChannels((id, data, sensitive) => this.send(id, data, sensitive), joined.channels);
      this.clipboard = names.includes('cliprdr') ? new ClipboardChannel((data) => this.channels.push('cliprdr', data), this.notify, {
        files: this.clipboardFiles,
        autoText: true,
        source: this.clipboardBridge ? new LocalClipboardSource(this.clipboardBridge, this.notify) : null,
        canOffer: () => this.visible && (this.inputEnabled || Date.now() < this.clipboardFocusUntil),
        canUpload: () => this.visible && this.inputEnabled,
      }) : null;
      this.microphone = this.options.microphone ? new MicrophoneChannel(this.notify) : null;
      this.display = names.includes('drdynvc') ? new DisplayChannel((data, sensitive) => this.channels.push('drdynvc', data, sensitive),
        { display: this.options.resize !== 'none', microphone: this.microphone, graphics: this.graphics }) : null;
      this.handlers = new Map();
      if (names.includes('rdpdr')) {
        const channel = new DeviceChannel((data) => this.channels.push('rdpdr', data, true), {
          pcsc: card, drive, printers, onRejection: (device) => {
            if (!this.allowed()) return;
            const message = device === 'drive' ? tx('Uzak sunucu dosya aktarım klasörünü kabul etmedi.')
              : device === 'printer' ? tx('Uzak sunucu yazıcı yönlendirmesini kabul etmedi.')
              : tx('Uzak sunucu akıllı kart yönlendirmesini kabul etmedi.');
            if (device === 'card' && this.cardLogon) {
              this.notify({ type: 'ended', message, error: true });
              this.close();
            } else this.notify({ type: 'resource-warning', message });
          },
        });
        this.devices = channel;
        this.handlers.set(joined.channels.get('rdpdr'), channel);
      }
      if (this.clipboard) {
        this.clipboardId = joined.channels.get('cliprdr');
        this.handlers.set(this.clipboardId, this.clipboard);
      }
      if (this.display) this.handlers.set(joined.channels.get('drdynvc'), this.display);
      if (this.options.audio) this.handlers.set(joined.channels.get('rdpsnd'),
        new AudioChannel((data) => this.channels.push('rdpsnd', data), (event) => {
          if (this.visible && this.allowed()) this.notify(event);
        }));
      this.mcsPhase = 'clientInfo';
      this.licensing = new Licensing((data) => this.send(this.global, data), key, account(credentials).username, this.machineId);
      const info = clientInfo(credentials, this.options, protocol, socket.localAddress);
      try { this.send(this.global, info, true); }
      finally { info.fill(0); credentials.password = ''; credentials = null; }

      this.progress('desktop');
      this.timer = setInterval(() => this.flush(), 33);
      let yieldAt = performance.now() + RECEIVE_SLICE_MS;
      while (this.allowed()) {
        const { fast, data } = await this.reader.frame(true);
        if (!this.allowed()) break;
        if (fast) this.fastPath.consume(data, (type, update) => this.fastUpdate(type, update));
        else this.receive(data);
        this.scheduleFrame();
        if (performance.now() >= yieldAt) {
          await yieldToInput();
          yieldAt = performance.now() + RECEIVE_SLICE_MS;
        }
      }
    } catch (error) {
      if (this.allowed()) this.notify(this.failure(error));
    } finally {
      if (credentials) credentials.password = '';
      this.close();
    }
  }

  send(id, data, sensitive = false) {
    if (!this.allowed() || this.socket.destroyed) return;
    this.write(sendDataFrame(this.user, id, data), sensitive);
  }

  write(frame, sensitive = false) {
    if (!this.allowed() || this.socket.destroyed) return;
    if (this.socket.writableLength > 4 * 1024 * 1024) throw new RdpError(tx('RDP sunucusu gönderilen veriyi zamanında alamadı.'));
    this.socket.write(frame, sensitive ? () => frame.fill(0) : undefined);
  }

  data(type, body) {
    this.send(this.global, shareData(this.user, this.settings.shareId, type, body));
  }

  // MS-RDPBCGR 2.2.14: message-channel network characteristics detection.
  networkProbe(payload) {
    const r = new Reader(payload);
    if (!(r.u32() & 0x1000)) return;
    const length = r.u8();
    packetCheck(r.u8() === 0 && length >= 6 && length <= payload.length - 4);
    const seq = r.u16(), type = r.u16();
    const reply = (kind, ...values) => this.send(this.messageId,
      concat(le32(0x2000), bytes(6 + values.length * 4, 1), le16(seq, kind), le32(...values)));
    if (type === 1 || type === 0x1001) return reply(0);
    if ([0x14, 0x114, 0x1014].includes(type)) {
      this.probe = { start: performance.now(), size: 0 };
      return;
    }
    if (!this.probe) return;
    if (type === 2 || type === 0x2b) {
      this.probe.size += r.take(r.u16()).length;
      if (type === 2) return;
    }
    if ([0x2b, 0x429, 0x629].includes(type)) {
      reply(type === 0x2b ? 3 : 11, Math.max(1, Math.round(performance.now() - this.probe.start)), this.probe.size);
      this.probe = null;
    }
  }

  receive(frame) {
    const { channel, payload } = readDataFrame(frame);
    if (channel === this.messageId) return this.networkProbe(payload);
    if (channel !== this.global) {
      const handler = this.handlers.get(channel);
      if (handler) {
        try {
          const message = this.channels.receive(channel, payload);
          if (message !== null) handler.receive(message);
        } catch (error) {
          if (channel !== this.clipboardId || !(error instanceof RdpError)) throw error;
          this.channels.incoming.delete(channel);
          this.handlers.delete(channel);
          this.clipboard.close();
          this.clipboardBridge?.finish();
          this.clipboard = null;
          this.notify({ type: 'resource-warning', message: tx('Pano iletisi işlenemedi. Uzak masaüstü açık kaldı.') });
        }
      }
      return;
    }
    if (payload.length >= 8 && (payload.readUInt16LE(0) & ~0x0200) === 0x80
      && [2, 3].includes(payload[5] & 0x0f) && payload.readUInt16LE(6) === payload.length - 4) {
      this.licensing.receive(payload);
      return;
    }
    const sequence = new Reader(payload);
    while (sequence.left) {
      const length = sequence.u16();
      const pdu = new Reader(sequence.take(length - 2));
      const type = pdu.u16() & 15;
      if (pdu.left >= 2) pdu.u16(); // pduSource can be absent from an empty Deactivate All.
      if (type === 1) this.activate(pdu.take(pdu.left));
      else if (type === 6) {
        this.inputReady = false;
        this.input.reset();
        this.fastPath.pending = null;
      } else if (type === 7) this.share(pdu);
      else if (type === 10) throw new RdpError(tx('Sunucu bağlantıyı başka bir RDP hedefine yönlendirmek istiyor. Hedefe doğrudan bağlanın.'));
    }
  }

  activate(payload) {
    this.inputReady = false;
    this.settings = demandActive(payload, this.settings ?? this.initial);
    this.activationCount = (this.activationCount ?? 0) + 1;
    this.desktop.resize(this.settings.width, this.settings.height);
    this.desktop.bitmapDepth = null;
    this.desktop.graphicsCodec = null;
    this.desktop.colorLoss = null;
    this.desktop.chromaSubsampling = null;
    this.send(this.global, confirmActive(this.user, this.options, this.settings));
    this.data(0x1f, le16(1, SERVER_CHANNEL));
    this.data(0x14, concat(le16(4, 0), le32(0)));
    this.data(0x14, concat(le16(1, 0), le32(0)));
    this.data(0x27, le16(0, 0, 3, 50));
  }

  share(reader) {
    reader.take(8);
    const type = reader.u8();
    const compression = reader.u8();
    reader.u16();
    packetCheck(!(compression & 0x20), tx('Sunucu müzakere edilmemiş RDP paket sıkıştırması kullandı.'));
    if (type === 0x28) {
      packetCheck(this.settings);
      this.finalize();
    } else if (type === 0x02) this.desktop.update(reader.take(reader.left));
    else if (type === 0x1b) this.slowPointer(reader);
    else if (type === 0x2f) {
      const code = reader.u32();
      if (code) {
        this.serverEnd = true;
        throw new RdpError(SESSION_ERRORS.get(code) ?? tx('Uzak sunucu RDP oturumunu bir hata ile kapattı.'), code);
      }
    } else if (type === 0x37) {
      const count = reader.u32();
      if (count === 1 && reader.left === 20) {
        const left = reader.u32() | 0, top = reader.u32() | 0, right = reader.u32() | 0, bottom = reader.u32() | 0;
        this.desktop.resize(right - left + 1, bottom - top + 1);
        if (this.connected) this.notify({ type: 'size', width: this.desktop.width, height: this.desktop.height });
      }
    }
  }

  finalize() {
    if (this.inputReady) return;
    this.inputReady = true;
    const { width, height } = this.desktop;
    if (!this.connected) {
      this.connectedAt = performance.now();
      this.notify({ type: 'connected', width, height, security: this.protocol });
    } else this.notify({ type: 'size', width, height });
    this.connected = true;
    this.input.sync(this.keyboardFlags);
    // The server sends initial graphics after Font List. The local framebuffer
    // handles repaints, and some Windows servers reject a startup Refresh Rect.
    this.scheduleFrame();
  }

  slowPointer(reader) {
    const type = reader.u16();
    reader.u16();
    if (type === 1) this.publishCursor({ kind: reader.u32() === 0 ? 'hidden' : 'default' });
    else {
      const kind = { 6: 'color', 7: 'cached', 8: 'new' }[type];
      if (kind) this.publishCursor(this.desktop.pointer(kind, reader.take(reader.left)));
    }
  }

  fastUpdate(type, data) {
    if (type === 1 || type === 2) this.desktop.update(data);
    else if (type === 4) surfaceCommands(data, this.desktop, this.settings);
    else if (type === 0) packetCheck(new Reader(data).u16() === 0, tx('Sunucu müzakere edilmemiş RDP çizim komutları gönderdi.'));
    else if (type === 5 || type === 6) this.publishCursor({ kind: type === 5 ? 'hidden' : 'default' });
    else {
      const kind = { 9: 'color', 10: 'cached', 11: 'new' }[type];
      if (kind) this.publishCursor(this.desktop.pointer(kind, data));
    }
  }

  publishCursor(cursor) {
    this.cursor = cursor;
    if (this.visible) this.notify({ type: 'cursor', cursor });
  }

  flush() {
    if (!this.connected || !this.allowed()) return;
    const elapsed = performance.now();
    if (this.visible && elapsed >= (this.nextClipboardPoll ?? 0)) {
      this.nextClipboardPoll = elapsed + 150;
      this.syncClipboard();
    }
    if (this.inputReady) this.display?.flush(elapsed, this.desktop, this.initial.desktopScale);
    if (elapsed >= (this.nextDisplayReport ?? 0)) {
      this.nextDisplayReport = elapsed + 250;
      const info = {
        initial: [this.initial.width, this.initial.height], remote: [this.desktop.width, this.desktop.height],
        rdpGfx: Boolean(this.graphics?.confirmed), gfxFrames: this.graphics?.frames ?? 0,
        requestedColorDepth: this.initial.bpp, negotiatedColorDepth: this.settings?.bpp,
        remoteColorDepth: this.desktop.bitmapDepth ?? this.settings?.bpp,
        graphicsCodec: this.desktop.graphicsCodec ?? 'pending',
        colorLoss: this.desktop.colorLoss, chromaSubsampling: this.desktop.chromaSubsampling,
        surfaceCommands: Boolean(this.settings?.surfaceFlags), nsCodec: Boolean(this.settings?.nsCodec),
        pointerTransport: this.settings?.fastPointer ? 'fast-path' : 'slow-path',
        activations: this.activationCount, security: this.protocol,
        ...(this.display?.display ? this.display.details(elapsed, this.desktop, this.connectedAt) : null),
      };
      if (!this.display?.display) info.status = 'fixed';
      const key = JSON.stringify(info);
      if (key !== this.lastDisplayReport) {
        this.lastDisplayReport = key;
        this.notify({ type: 'display-info', info });
      }
    }
    const now = Date.now();
    if (this.capture && now >= (this.captureAfter ?? 0)) {
      this.captureAfter = now + 500;
      const image = this.desktop.snapshot();
      if (image) this.notify({ type: 'capture', ...image }, [image.buffer]);
    }
  }

  syncClipboard() {
    this.clipboard?.sync();
    void this.clipboard?.pollSource(this.visible && this.inputEnabled).catch(() => {
      if (this.allowed()) this.notify({ type: 'resource-warning', message: tx('Yerel pano güncellenemedi.') });
    });
  }

  canPublishFrame() {
    return this.connected && this.allowed() && this.visible && !this.inFlight
      && this.graphics?.frame == null && this.desktop.painted && this.desktop.dirty.length > 0;
  }

  scheduleFrame() {
    if (this.frameTimer || !this.canPublishFrame()) return;
    const delay = Math.max(0, (this.nextFrameAt ?? 0) - performance.now());
    this.frameTimer = setTimeout(() => {
      this.frameTimer = null;
      if (!this.canPublishFrame()) return;
      const frame = this.desktop.patch();
      this.inFlight = ++this.frameSerial;
      this.nextFrameAt = performance.now() + FRAME_INTERVAL;
      this.notify({ type: 'frame', serial: this.inFlight, ...frame }, frame.patches.map(({ buffer }) => buffer));
    }, delay);
  }

  acknowledge(serial) {
    if (this.inFlight !== serial) return;
    this.inFlight = null;
    this.scheduleFrame();
  }

  view({ visible, selected = visible, input = visible, width, height, desktopScale }) {
    const size = width > 8 && height > 8 ? { ...screenSize(width, height), desktopScale: desktopScale ?? this.initial.desktopScale } : null;
    if (selected && size && !this.gccSent && this.options.resize !== 'none') Object.assign(this.initial, size);
    const focusGained = input && !this.inputEnabled;
    if (this.inputEnabled && !input && this.inputReady) this.input.release();
    if (this.inputEnabled && !input) this.clipboardFocusUntil = Date.now() + 1500;
    this.inputEnabled = input;
    if (!this.visible && visible) {
      this.desktop.markAll();
      if (this.cursor) this.notify({ type: 'cursor', cursor: this.cursor });
    }
    this.visible = visible;
    if (visible && focusGained) this.syncClipboard();
    this.microphone?.sync(visible && input);
    this.scheduleFrame();
    this.display?.resize(visible ? size : null);
  }

  control(message) {
    if (!this.allowed()) return;
    if (message.kind === 'view') this.view(message);
    else if (message.kind === 'ack') this.acknowledge(message.serial);
    else if (message.kind === 'capture') this.capture = message.enabled;
    else if (message.kind === 'clipboard-file-read') this.clipboard?.readFile(message);
    else if (message.kind === 'clipboard-files-retire' && this.clipboard?.group?.id === message.offerId) this.clipboard.clearFiles();
    else if ((message.kind === 'clipboard' || message.kind === 'clipboard-read') && this.visible && this.connected) {
      const ok = message.kind === 'clipboard' ? this.clipboard?.offer(message.text) : this.clipboard?.request();
      if (!ok) this.notify({ type: 'operation', operation: message.kind });
    }
    else if (message.kind === 'microphone-result') this.microphone?.confirm(message.captureId, message.ok);
    else if (message.kind === 'microphone-data') {
      const data = Buffer.from(message.data);
      try { this.microphone?.capture(message.captureId, data); }
      finally { data.fill(0); }
    }
    else if (this.inputReady) {
      const { kind } = message;
      if (kind === 'release') this.input.release();
      else if (kind === 'keyboard-sync') { this.keyboardFlags = message.flags; this.input.sync(this.keyboardFlags); }
      else if (this.inputEnabled) {
        if (kind === 'key') this.input.key(message.code, message.down);
        else if (kind === 'scan') this.input.scan(message.scan, message.down);
        else if (kind === 'keys') this.input.shortcut(message.keys);
        else if (kind === 'pointer') this.input.pointer(message.event, this.desktop);
      }
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.frameTimer);
    this.licensing?.clear();
    this.devices?.close();
    this.clipboard?.close();
    this.clipboardBridge?.finish();
    this.microphone?.close();
    this.pcsc?.finish();
    this.printerBridge?.finish();
    if (this.user && this.socket?.writable) this.socket.end(x224(bytes(0x21, 0x80)));
    this.socket?.destroy();
  }
}
