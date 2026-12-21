import { tx } from '../../renderer/static/js/language.js';
import { isIP } from 'node:net';
import { account } from './credssp.mjs';
import { Reader, RdpError, asn, asnUInt, be16, bytes, concat, integer, le16, le32, packetCheck, perLength, tlv, tpkt, x224 } from './wire.mjs';

export const PROTOCOL = Object.freeze({ TLS: 1, NLA: 2, NLA_EXT: 8 });
const SECURITY_MODES = {
  any: [1, 2, 8],
  tls: [1],
  nla: [2, 8],
  'nla-ext': [8],
};
export const SERVER_CHANNEL = 1002;
const USER_BASE = 1001;
const CLIENT_NAME = 'RSM';
const NSCODEC_GUID = Buffer.from('b91b8dca0f004f15589fae2d1a87e2d6', 'hex');
const X224_PREFIX = bytes(2, 0xf0, 0x80);
const GCC_OID = bytes(0, 5, 0, 0x14, 0x7c, 0, 1);
const MCS_RESULT = new Map([
  [1, tx('Sunucu TLS gerektiriyor.')],
  [2, tx('Sunucu TLS sunmuyor.')],
  [3, tx('Sunucunun TLS sertifikası yok.')],
  [4, tx('Sunucunun güvenlik protokolü bu bağlantıyla uyumlu değil.')],
  [5, tx('Sunucu NLA gerektiriyor. Bağlantı özelliklerinde Otomatik veya NLA seçin.')],
  [6, tx('Sunucu desteklenmeyen bir TLS istemci kimlik doğrulaması gerektiriyor.')],
]);
const KEYBOARD = {
  'tr-tr-qwerty': 0x041f, 'en-us-qwerty': 0x0409, 'en-gb-qwerty': 0x0809, 'de-de-qwertz': 0x0407,
  'fr-fr-azerty': 0x040c, 'de-ch-qwertz': 0x0807, 'es-es-qwerty': 0x040a, 'it-it-qwerty': 0x0410,
  'ja-jp-qwerty': 0x0411, 'pt-br-qwerty': 0x0416, 'sv-se-qwerty': 0x041d, failsafe: 0x0409,
};

export function screenSize(width, height) {
  const w = Number.isFinite(width) && width > 8 ? width : 1280;
  const h = Number.isFinite(height) && height > 8 ? height : 800;
  return {
    width: Math.min(4096, Math.max(200, Math.floor(w / 4) * 4)),
    height: Math.min(4096, Math.max(200, Math.floor(h))),
  };
}

export function monitorMetrics(width, height, scale) {
  const desktopScale = Number.isFinite(scale) ? Math.max(100, Math.min(500, Math.round(scale))) : 100;
  const deviceScale = desktopScale >= 180 ? 180 : desktopScale >= 140 ? 140 : 100;
  const mmPerPixel = 25.4 / (96 * desktopScale / 100);
  return {
    desktopScale, deviceScale,
    physicalWidth: Math.max(10, Math.round(width * mmPerPixel)),
    physicalHeight: Math.max(10, Math.round(height * mmPerPixel)),
  };
}

export function validateSize(width, height) {
  packetCheck(width > 0 && width <= 4096 && height > 0 && height <= 4096, tx('Sunucunun masaüstü boyutu sınır dışında.'));
}

export function negotiation(mode) {
  const allowed = SECURITY_MODES[mode];
  packetCheck(allowed, tx('Bu bağlantı için Otomatik, NLA, NLA genişletilmiş veya TLS güvenliğini seçin.'));
  // MS-RDPBCGR requires PROTOCOL_SSL alongside HYBRID, and HYBRID alongside HYBRID_EX.
  const requested = mode === 'tls' ? PROTOCOL.TLS : PROTOCOL.TLS | PROTOCOL.NLA | PROTOCOL.NLA_EXT;
  const packet = tpkt(concat(bytes(14, 0xe0), Buffer.alloc(5), bytes(1, 0), le16(8), le32(requested)));
  return { packet, requested, allowed };
}

export function parseNegotiation(data, allowed) {
  const reader = new Reader(data);
  packetCheck(reader.u8() === data.length - 1 && reader.u8() === 0xd0, tx('Sunucu RDP bağlantısı müzakeresine yanıt vermedi.'));
  reader.take(5);
  if (!reader.left) throw new RdpError(tx('Sunucu yalnızca standart RDP güvenliği sunuyor.'));
  const type = reader.u8();
  reader.u8();
  packetCheck(reader.u16() === 8 && reader.left === 4);
  const code = reader.u32();
  if (type === 3) throw new RdpError(MCS_RESULT.get(code) ?? tx('Sunucu RDP güvenlik müzakeresini reddetti.'), code);
  packetCheck(type === 2 && allowed.includes(code), tx('Sunucunun seçtiği güvenlik protokolü bağlantı ayarıyla uyumlu değil.'));
  return code;
}

const dataBlock = (type, data) => concat(le16(type, data.length + 4), data);
const domain = (...values) => tlv(0x30, ...values.map(integer));

const CHANNEL_OPTIONS = {
  drdynvc: 0xc0800000,
  rdpdr: 0x80800000,
};

export const CHANNEL_OPTION_SHOW_PROTOCOL = 0x00200000;
export const channelOptions = (name) => CHANNEL_OPTIONS[name] ?? (0x80000000 | CHANNEL_OPTION_SHOW_PROTOCOL);

export function fullColorDepth(options) {
  return options.color_depth === 24 ? 24 : 32;
}

export function connectInitial(options, size, selected, channels) {
  const keyLayout = KEYBOARD[options.keyboard] ?? KEYBOARD.failsafe;
  const name = Buffer.alloc(32);
  name.write(CLIENT_NAME, 'utf16le');
  const color = fullColorDepth(options);
  const gfx = color === 32 && channels.includes('drdynvc');
  // Valid connection type, network autodetect and dynamic graphics channel.
  const flags = 0x0001 | 0x0040 | (color === 32 ? 0x0002 : 0) | (gfx ? 0x01a0 : 0);
  const monitor = monitorMetrics(size.width, size.height, size.desktopScale);
  const core = dataBlock(0xc001, concat(
    le32(0x00080004), le16(size.width, size.height, 0xca01, 0xaa03),
    le32(keyLayout, 19045), name, le32(4, 0, 12), Buffer.alloc(64),
    // Request true color, while advertising every color mode the decoder supports.
    le16(0xca01, 1), le32(0), le16(24, 0x000f, flags),
    Buffer.alloc(64), bytes(gfx ? 7 : 0, 0), le32(selected, monitor.physicalWidth, monitor.physicalHeight),
    le16(0), le32(monitor.desktopScale, monitor.deviceScale),
  ));
  const security = dataBlock(0xc002, le32(0, 0));
  const channelDefs = channels.map((name) => {
    const ascii = Buffer.alloc(8);
    ascii.write(name, 'ascii');
    return concat(ascii, le32(channelOptions(name) >>> 0));
  });
  const network = dataBlock(0xc003, concat(le32(channels.length), ...channelDefs));
  const cluster = dataBlock(0xc004, le32(0x000d | (options.console ? 2 : 0), 0));
  const userData = concat(core, security, network, cluster, gfx ? dataBlock(0xc006, le32(0)) : Buffer.alloc(0));
  // T.124 ConferenceCreateRequest with the client-to-server H.221 key "Duca".
  const conference = concat(bytes(0, 8, 0, 0x10, 0, 1, 0xc0, 0), Buffer.from('Duca'), perLength(userData.length), userData);
  const gcc = concat(GCC_OID, perLength(conference.length), conference);
  return x224(tlv(bytes(0x7f, 0x65),
    tlv(4, bytes(1)), tlv(4, bytes(1)), tlv(1, bytes(0xff)),
    domain(34, 2, 0, 1, 0, 1, 65535, 2),
    domain(1, 1, 1, 1, 0, 1, 1056, 2),
    domain(65535, 64535, 65535, 1, 0, 1, 65535, 2),
    tlv(4, gcc)));
}

export function mcsData(data) {
  packetCheck(data.subarray(0, 3).equals(X224_PREFIX), tx('X.224 RDP başlığı geçersiz.'));
  return new Reader(data.subarray(3));
}

export function parseConnectResponse(frame, requested, names) {
  const outer = mcsData(frame);
  const response = asn(outer, bytes(0x7f, 0x66));
  const result = asnUInt(response, 0x0a);
  if (result !== 0) throw new RdpError(tx('Sunucu MCS oturum kurulumunu reddetti.'), result);
  asnUInt(response);
  asn(response, 0x30);
  const gcc = asn(response, 4);
  packetCheck(outer.left === 0 && response.left === 0 && gcc.take(GCC_OID.length).equals(GCC_OID));
  gcc.perLength(); // The RDP conference response encodes this length as a constant.
  packetCheck(gcc.u8() === 0x14);
  gcc.be16(); // nodeID
  const tagLength = gcc.perLength();
  packetCheck(tagLength > 0 && tagLength <= 4);
  gcc.take(tagLength);
  packetCheck(gcc.u8() === 0 && gcc.u8() === 1 && gcc.u8() === 0xc0 && gcc.u8() === 0);
  packetCheck(gcc.take(4).equals(Buffer.from('McDn')));
  const blocks = new Reader(gcc.take(gcc.perLength()));
  let globalId, channels, messageId;
  const seen = new Set();
  while (blocks.left) {
    const type = blocks.u16();
    const block = new Reader(blocks.take(blocks.u16() - 4));
    packetCheck(!seen.has(type));
    seen.add(type);
    if (type === 0x0c01) {
      packetCheck(block.u32() >= 0x00080001);
      if (block.left >= 4) packetCheck(block.u32() === requested, tx('Sunucu RDP güvenlik seçeneklerini doğrulamadı.'));
    } else if (type === 0x0c02) {
      packetCheck(block.u32() === 0 && block.u32() === 0 && block.left === 0, tx('TLS ile RDP şifreleme ayarları uyuşmuyor.'));
    } else if (type === 0x0c04) {
      messageId = block.u16();
      packetCheck(!block.left && messageId >= USER_BASE);
    } else if (type === 0x0c03) {
      globalId = block.u16();
      const count = block.u16();
      packetCheck(globalId >= USER_BASE && count === names.length);
      channels = new Map(names.map((name) => [name, block.u16()]));
      if (count % 2) block.take(2);
      const ids = [globalId, ...channels.values()];
      packetCheck(block.left === 0 && ids.every((id) => id >= USER_BASE) && new Set(ids).size === ids.length);
    }
  }
  packetCheck(seen.has(0x0c01) && seen.has(0x0c02) && channels);
  packetCheck(![globalId, ...channels.values()].includes(messageId));
  return { globalId, channels, messageId };
}

export async function attachChannels(socket, reader, session) {
  socket.write(x224(bytes(4, 1, 0, 1, 0))); // Erect Domain
  socket.write(x224(bytes(0x28))); // Attach User
  const attach = mcsData((await reader.frame()).data);
  packetCheck(attach.u8() === 0x2e && attach.u8() === 0, tx('Sunucu MCS kullanıcı kanalını açamadı.'));
  const user = attach.be16() + USER_BASE;
  const { globalId, channels, messageId } = session;
  const ids = [globalId, ...(messageId ? [messageId] : []), ...channels.values()];
  packetCheck(attach.left === 0 && user <= 0xffff && !ids.includes(user));
  for (const id of [user, ...ids]) {
    socket.write(x224(concat(bytes(0x38), be16(user - USER_BASE, id))));
    const join = mcsData((await reader.frame()).data);
    const type = join.u8();
    packetCheck(type === 0x3e && join.u8() === 0 && join.be16() === user - USER_BASE && join.be16() === id
      && join.be16() === id && join.left === 0, tx('Sunucu RDP veri kanalını açamadı.'));
  }
  return user;
}

export function clientInfo(credentials, options, protocol, address = '') {
  const card = options.authentication === 'smartcard';
  const { username, domain, password } = card ? { username: '', domain: '', password: '' } : account(credentials);
  // A delegated smart-card logon must be marked as auto-logon with a card PIN.
  // The PIN itself is only sent in encrypted TSSmartCardCreds, never repeated here.
  let autoLogon = 0;
  if (card && protocol !== PROTOCOL.TLS) autoLogon = 0x00040008;
  else if (protocol === PROTOCOL.TLS && username && password) autoLogon = 0x08;
  const flags = 0x00010173 | (options.audio ? 0 : 0x00080000) | (options.microphone ? 0x00200000 : 0) | autoLogon;
  const logon = [domain, username, protocol === PROTOCOL.TLS ? password : '', card ? '' : options.initial_program || '', ''];
  packetCheck(logon.every((value) => value.length <= 255), tx('RDP oturum açma bilgisi veya başlangıç programı sunucunun uzunluk sınırını aşıyor.'));
  const strings = logon.map((value) => Buffer.from(value + '\0', 'utf16le'));
  const clientAddress = Buffer.from((address || '0.0.0.0') + '\0', 'utf16le');
  const clientDir = Buffer.from('Remote Session Manager\0', 'utf16le');
  const performance = 0x0e | (options.wallpaper ? 0 : 0x01) | (options.font_smoothing ? 0x80 : 0);
  const result = concat(le32(0x40, 0, flags), le16(...strings.map((value) => value.length - 2)), ...strings,
    le16(isIP(address) === 6 ? 23 : 2, clientAddress.length), clientAddress, le16(clientDir.length), clientDir,
    Buffer.alloc(172), le32(0, performance), le16(0, 0, 0));
  strings[2].fill(0);
  return result;
}

export function sendDataFrame(user, channel, data) {
  return x224(concat(bytes(0x64), be16(user - USER_BASE, channel), bytes(0x70), perLength(data.length), data));
}

export function readDataFrame(data) {
  const frame = mcsData(data);
  const header = frame.u8();
  if ((header >>> 2) === 8) throw new RdpError(tx('Sunucu uzak masaüstü bağlantısını kapattı.'));
  packetCheck(header === 0x68);
  frame.be16(); // initiator
  const channel = frame.be16();
  const flags = frame.u8();
  packetCheck((flags & 0x30) === 0x30, tx('Sunucu desteklenmeyen bir MCS bölümlemesi gönderdi.'));
  const payload = frame.take(frame.perLength());
  packetCheck(frame.left === 0);
  return { channel, payload };
}

const capability = (type, data) => dataBlock(type, data);

function capabilities(options, { width, height, surfaceFlags = 0, nsCodec = false }) {
  const keyLayout = KEYBOARD[options.keyboard] ?? KEYBOARD.failsafe;
  return [
    capability(1, le16(1, 3, 0x0200, 0, 0, 0x0401, 0, 0, 0, 0)),
    capability(2, concat(le16(fullColorDepth(options), 1, 1, 1, width, height, 0, 1, 1), bytes(0, 8), le16(1, 0))),
    capability(3, concat(Buffer.alloc(20), le16(1, 20, 0, 1, 0, 10), Buffer.alloc(32), le16(0, 0), le32(0, 0), le16(0, 0, 0, 0))),
    capability(8, le16(1, 32, 32)),
    capability(9, le16(0, 0)),
    capability(10, le16(6, 0)), // Color table cache
    capability(13, concat(le16(0x012d, 0), le32(keyLayout, 4, 0, 12), Buffer.alloc(64))),
    capability(14, le16(1, 0)), // Font List / Font Map
    capability(20, le32(0, 1600)), // No virtual-channel bulk compression
    capability(26, le32(0x400000)), // Fragmented fast-path updates
    ...(surfaceFlags ? [capability(28, le32(surfaceFlags, 0))] : []),
    // The client assigns codec ID 1. No chroma subsampling or dynamic color loss.
    ...(surfaceFlags && nsCodec ? [capability(29, concat(bytes(1), NSCODEC_GUID, bytes(1), le16(3), bytes(0, 0, 1)))] : []),
  ];
}

export function demandActive(payload, initial) {
  const reader = new Reader(payload);
  const shareId = reader.u32();
  const sourceLength = reader.u16();
  const combinedLength = reader.u16();
  reader.take(sourceLength);
  const caps = new Reader(reader.take(combinedLength));
  const count = caps.u16();
  caps.u16();
  let width = initial.width, height = initial.height, bpp = initial.bpp, fastPointer = false;
  let surfaceFlags = 0, nsCodec = false;
  for (let index = 0; index < count; index++) {
    const type = caps.u16();
    const cap = new Reader(caps.take(caps.u16() - 4));
    if (type === 2) {
      bpp = cap.u16();
      cap.take(6);
      width = cap.u16();
      height = cap.u16();
      validateSize(width, height);
      packetCheck([8, 15, 16, 24, 32].includes(bpp), tx('Sunucu desteklenmeyen bir renk derinliği seçti.'));
    } else if (type === 13) fastPointer = Boolean(cap.u16() & 0x28);
    else if (type === 28) surfaceFlags = cap.u32() & 0x42;
    else if (type === 29) {
      const codecs = cap.u8();
      for (let i = 0; i < codecs; i++) {
        const guid = cap.take(16);
        cap.u8(); // Server codec ID is reserved; clients allocate their own IDs.
        cap.take(cap.u16());
        if (guid.equals(NSCODEC_GUID)) nsCodec = true;
      }
      packetCheck(cap.left === 0);
    }
  }
  packetCheck(caps.left === 0);
  return { shareId, bpp, width, height, fastPointer, surfaceFlags, nsCodec: Boolean(surfaceFlags && nsCodec) };
}

const shareControl = (type, user, body) => concat(le16(body.length + 6, 0x10 | type, user), body);

export function confirmActive(user, options, settings) {
  const source = Buffer.from('RSM\0');
  const caps = capabilities(options, settings);
  const combined = concat(le16(caps.length, 0), ...caps);
  return shareControl(3, user, concat(le32(settings.shareId), le16(SERVER_CHANNEL, source.length, combined.length), source, combined));
}

export function shareData(user, shareId, type, body) {
  return shareControl(7, user, concat(le32(shareId), bytes(0, 1), le16(body.length + 12), bytes(type, 0), le16(0), body));
}
