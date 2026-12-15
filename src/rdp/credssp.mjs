import { tx } from '../../renderer/static/js/language.js';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { md4 } from 'hash-wasm';
import { Reader, RdpError, asn, asnUInt, bytes, concat, integer, le16, le32, packetCheck, tlv } from './wire.mjs';

const NTLM_MAGIC = Buffer.from('NTLMSSP\0', 'ascii');
const NTLM_VERSION = bytes(10, 0, 0, 0, 0, 0, 0, 15);
const NTLM_FLAGS = 0xe2088235;
// Unicode, NTLM, signing, sealing, extended session security and a 128-bit key.
const REQUIRED_FLAGS = 0x20080231;
const VERSION_FLAG = 0x02000000;
const KEY_EXCHANGE = 0x40000000;
const NTLM_WORKSTATION = 'RSM';
const CREDS_VERSION = 6;

const md5 = (...parts) => digest('md5', parts);
const hmac = (key, ...parts) => {
  const hash = createHmac('md5', key);
  for (const part of parts) hash.update(part);
  return hash.digest();
};

function digest(algorithm, parts) {
  const hash = createHash(algorithm);
  for (const part of parts) hash.update(part);
  return hash.digest();
}

// NTLMv2 uses RC4 for its own per-direction GSS sealing inside the pinned TLS
// connection. Node's TLS context does not enable RC4 cipher suites.
export class Rc4 {
  constructor(key) {
    this.table = Uint8Array.from({ length: 256 }, (_, index) => index);
    this.i = this.j = 0;
    let j = 0;
    for (let i = 0; i < 256; i++) {
      j = (j + this.table[i] + key[i % key.length]) & 0xff;
      this.swap(i, j);
    }
  }

  swap(i, j) {
    const previous = this.table[i];
    this.table[i] = this.table[j];
    this.table[j] = previous;
  }

  transform(input) {
    const output = Buffer.alloc(input.length);
    for (let offset = 0; offset < input.length; offset++) {
      this.i = (this.i + 1) & 0xff;
      this.j = (this.j + this.table[this.i]) & 0xff;
      this.swap(this.i, this.j);
      output[offset] = input[offset] ^ this.table[(this.table[this.i] + this.table[this.j]) & 0xff];
    }
    return output;
  }

  clear() { this.table.fill(0); }
}

export class NtlmSeal {
  constructor(key, direction, keyExchange) {
    this.signingKey = md5(key, Buffer.from('session key to ' + direction + ' signing key magic constant\0'));
    const sealKey = md5(key, Buffer.from('session key to ' + direction + ' sealing key magic constant\0'));
    this.cipher = new Rc4(sealKey);
    sealKey.fill(0);
    this.keyExchange = keyExchange;
    this.sequence = 0;
  }

  signature(plain) {
    const counter = le32(this.sequence++);
    const checksum = hmac(this.signingKey, counter, plain).subarray(0, 8);
    return concat(le32(1), this.keyExchange ? this.cipher.transform(checksum) : checksum, counter);
  }

  wrap(plain) {
    const cipherText = this.cipher.transform(plain);
    return concat(this.signature(plain), cipherText);
  }

  unwrap(signed) {
    packetCheck(signed.length >= 16, tx('CredSSP sunucu imzası geçersiz.'));
    const plain = this.cipher.transform(signed.subarray(16));
    if (!timingSafeEqual(signed.subarray(0, 16), this.signature(plain))) {
      plain.fill(0);
      throw new RdpError(tx('CredSSP sunucu imzası doğrulanamadı.'));
    }
    return plain;
  }

  clear() { this.signingKey.fill(0); this.cipher.clear(); }
}

function ntlmNegotiate() {
  return concat(NTLM_MAGIC, le32(1, NTLM_FLAGS), Buffer.alloc(16), NTLM_VERSION);
}

function securityBuffer(message, offset) {
  const size = message.readUInt16LE(offset);
  const start = message.readUInt32LE(offset + 4);
  packetCheck(start <= message.length && size <= message.length - start, tx('NTLM sunucu meydan okuması geçersiz.'));
  return message.subarray(start, start + size);
}

function parseTargetInfo(data) {
  const reader = new Reader(data);
  const attributes = new Map();
  while (reader.left) {
    const type = reader.u16();
    const length = reader.u16();
    if (type === 0) {
      packetCheck(length === 0 && reader.left === 0);
      return attributes;
    }
    packetCheck(!attributes.has(type));
    attributes.set(type, reader.take(length));
  }
  throw new RdpError(tx('NTLM hedef bilgisi eksik.'));
}

export function account(credentials) {
  const separator = credentials.username.indexOf('\\');
  if (separator < 0) return { username: credentials.username, domain: credentials.domain, password: credentials.password };
  return {
    username: credentials.username.slice(separator + 1),
    domain: credentials.username.slice(0, separator),
    password: credentials.password,
  };
}

async function answerChallenge(negotiate, challenge, credentials, host) {
  packetCheck(challenge.length >= 48 && challenge.subarray(0, 8).equals(NTLM_MAGIC) && challenge.readUInt32LE(8) === 2,
    tx('Sunucu NTLMv2 kimlik doğrulaması sunmadı.'));
  const flags = (challenge.readUInt32LE(20) & NTLM_FLAGS) >>> 0;
  packetCheck((flags & REQUIRED_FLAGS) === REQUIRED_FLAGS, tx('Sunucunun NTLM oturum güvenliği yetersiz.'));
  const attributes = parseTargetInfo(securityBuffer(challenge, 40));
  const timestamp = attributes.get(7);
  const avFlags = attributes.get(6);
  packetCheck((!timestamp || timestamp.length === 8) && (!avFlags || avFlags.length === 4));
  attributes.set(6, le32((avFlags?.readUInt32LE() ?? 0) | 2));
  // CredSSP authenticates the TLS server key separately with pubKeyAuth.
  attributes.set(10, Buffer.alloc(16));
  attributes.set(9, Buffer.from('TERMSRV/' + host, 'utf16le'));
  const targetInfo = concat(...Array.from(attributes, ([type, value]) => concat(le16(type, value.length), value)), le32(0));
  const { username, domain: explicitDomain, password } = account(credentials);
  const domain = explicitDomain === '.' ? attributes.get(1)?.toString('utf16le') ?? '.'
    : explicitDomain || (username.includes('@') ? '' : attributes.get(2)?.toString('utf16le') ?? '');
  packetCheck(username.length > 0, tx('NLA bağlantısı için bir RDP kullanıcı adı kaydedin.'));
  const passwordBytes = Buffer.from(password, 'utf16le');
  let ntHash;
  try { ntHash = Buffer.from(await md4(passwordBytes), 'hex'); }
  finally { passwordBytes.fill(0); }
  const responseKey = hmac(ntHash, Buffer.from(username.toUpperCase() + domain, 'utf16le'));
  ntHash.fill(0);

  const clientChallenge = randomBytes(8);
  const time = Buffer.alloc(8);
  time.writeBigUInt64LE((BigInt(Date.now()) + 11644473600000n) * 10000n);
  const serverChallenge = challenge.subarray(24, 32);
  const clientBlob = concat(bytes(1, 1), Buffer.alloc(6), timestamp ?? time, clientChallenge, le32(0), targetInfo, le32(0));
  const proof = hmac(responseKey, serverChallenge, clientBlob);
  const key = hmac(responseKey, proof);
  const lm = timestamp ? Buffer.alloc(24) : concat(hmac(responseKey, serverChallenge, clientChallenge), clientChallenge);
  responseKey.fill(0);
  const keyExchange = Boolean(flags & KEY_EXCHANGE);
  const sessionKey = keyExchange ? randomBytes(16) : key;
  let encryptedKey = Buffer.alloc(0);
  if (keyExchange) {
    const cipher = new Rc4(key);
    encryptedKey = cipher.transform(sessionKey);
    cipher.clear();
    key.fill(0);
  }

  const version = flags & VERSION_FLAG ? NTLM_VERSION : Buffer.alloc(0);
  const micOffset = 64 + version.length;
  let offset = micOffset + 16;
  const payload = [
    lm, concat(proof, clientBlob), Buffer.from(domain, 'utf16le'), Buffer.from(username, 'utf16le'),
    Buffer.from(NTLM_WORKSTATION, 'utf16le'), encryptedKey,
  ];
  const fields = payload.map((field) => {
    packetCheck(field.length <= 0xffff);
    const entry = concat(le16(field.length, field.length), le32(offset));
    offset += field.length;
    return entry;
  });
  const authenticate = concat(NTLM_MAGIC, le32(3), ...fields, le32(flags), version, Buffer.alloc(16), ...payload);
  hmac(sessionKey, negotiate, challenge, authenticate).copy(authenticate, micOffset);
  return { authenticate, keyExchange, sessionKey, username, domain, password };
}

function request({ version = CREDS_VERSION, token, publicKey, nonce, credentials }) {
  const fields = [tlv(0xa0, integer(version))];
  if (token) fields.push(tlv(0xa1, tlv(0x30, tlv(0x30, tlv(0xa0, tlv(4, token))))));
  if (credentials) fields.push(tlv(0xa2, tlv(4, credentials)));
  if (publicKey) fields.push(tlv(0xa3, tlv(4, publicKey)));
  if (nonce) fields.push(tlv(0xa5, tlv(4, nonce)));
  return tlv(0x30, ...fields);
}

const NLA_STATUS = new Map([
  [0xc0000064, tx('Uzak sunucu kullanıcı hesabını bulamadı.')],
  [0xc000006a, tx('Uzak sunucu RDP parolasını reddetti.')],
  [0xc000006d, tx('Uzak sunucu NLA oturum açma isteğini reddetti. Bağlantının kimlik bilgisi ve etki alanı ayarlarını kontrol edin.')],
  [0xc000006e, tx('Uzak sunucu, hesabın oturum açma kısıtlaması nedeniyle bağlantıyı reddetti.')],
  [0xc0000071, tx('Uzak sunucudaki hesabın parolasının süresi dolmuş.')],
  [0xc0000072, tx('Uzak sunucudaki kullanıcı hesabı devre dışı.')],
  [0xc000015b, tx('Hesaba uzak masaüstü ile oturum açma yetkisi verilmemiş.')],
  [0xc0000224, tx('Uzak sunucudaki hesabın parolası değiştirilmeli.')],
  [0xc0000234, tx('Uzak sunucudaki kullanıcı hesabı kilitli.')],
]);

function response(data, card = false) {
  const root = new Reader(data);
  const fields = asn(root, 0x30);
  const version = asnUInt(asn(fields, 0xa0));
  let token, publicKey;
  let previous = 0xa0;
  while (fields.left) {
    const field = fields.bytes[fields.offset];
    packetCheck(field > previous && field <= 0xa5);
    previous = field;
    const value = asn(fields, field);
    if (field === 0xa1) {
      const octets = asn(asn(asn(asn(value, 0x30), 0x30), 0xa0), 4);
      token = octets.take(octets.left);
    } else if (field === 0xa3) {
      const octets = asn(value, 4);
      publicKey = octets.take(octets.left);
    } else if (field === 0xa4) {
      const code = asnUInt(value);
      if (code) throw new RdpError(card ? tx('Uzak sunucu akıllı kartla NLA kimlik doğrulamasını reddetti.')
        : NLA_STATUS.get(code >>> 0) ?? tx('Uzak sunucu NLA kimlik doğrulamasını reddetti.'), code);
    }
  }
  packetCheck(root.left === 0 && version >= 5, tx('Sunucu güncel CredSSP sunucu anahtarı bağlamasını desteklemiyor.'));
  return { version, token, publicKey };
}

export function subjectKey(spki) {
  const outer = asn(new Reader(spki), 0x30);
  asn(outer, 0x30);
  const key = asn(outer, 3);
  packetCheck(key.u8() === 0 && key.left > 0 && outer.left === 0, tx('Sunucu sertifikasının anahtarı okunamadı.'));
  return key.take(key.left);
}

export async function credssp(socket, reader, credentials, spki, host, allowed) {
  packetCheck(allowed(), tx('RDP bağlantısı kapatıldı.'));
  const negotiate = ntlmNegotiate();
  socket.write(request({ token: negotiate }));
  const challenge = response(await reader.der());
  const version = Math.min(CREDS_VERSION, challenge.version);
  packetCheck(challenge.token, tx('Sunucu CredSSP NTLMv2 meydan okuması göndermedi.'));
  const auth = await answerChallenge(negotiate, challenge.token, credentials, host);
  const send = new NtlmSeal(auth.sessionKey, 'client-to-server', auth.keyExchange);
  const receive = new NtlmSeal(auth.sessionKey, 'server-to-client', auth.keyExchange);
  auth.sessionKey.fill(0);
  try {
    packetCheck(allowed(), tx('RDP bağlantısı kapatıldı.'));
    const nonce = randomBytes(32);
    const key = subjectKey(spki);
    const binding = (direction) => digest('sha256', [Buffer.from('CredSSP ' + direction + ' Binding Hash\0'), nonce, key]);
    socket.write(request({ version, token: auth.authenticate, nonce, publicKey: send.wrap(binding('Client-To-Server')) }));
    auth.authenticate.fill(0);
    const reply = response(await reader.der());
    packetCheck(reply.version >= version && reply.publicKey, tx('CredSSP sunucusu TLS anahtarını doğrulayamadı.'));
    const actual = receive.unwrap(reply.publicKey);
    const expected = binding('Server-To-Client');
    packetCheck(actual.length === expected.length && timingSafeEqual(actual, expected), tx('CredSSP ile TLS sunucu anahtarı eşleşmedi.'));

    packetCheck(allowed(), tx('RDP bağlantısı kapatıldı.'));
    const password = Buffer.from(auth.password, 'utf16le');
    const passwordCredentials = tlv(0x30, tlv(0xa0, tlv(4, Buffer.from(auth.domain, 'utf16le'))),
      tlv(0xa1, tlv(4, Buffer.from(auth.username, 'utf16le'))), tlv(0xa2, tlv(4, password)));
    const delegated = tlv(0x30, tlv(0xa0, integer(1)), tlv(0xa1, tlv(4, passwordCredentials)));
    try { socket.write(request({ version, credentials: send.wrap(delegated) })); }
    finally { password.fill(0); passwordCredentials.fill(0); delegated.fill(0); }
  } finally {
    auth.password = '';
    auth.authenticate.fill(0);
    send.clear();
    receive.clear();
  }
}

const CARD_NLA = { select: 0x10000, step: 0x10001, seal: 0x10002, unseal: 0x10003, delegate: 0x10004, close: 0x10005, start: 0x10006 };
const CARD_ERRORS = new Map([
  [1223, tx('Akıllı kart seçimi iptal edildi.')],
  [0x8010000c, tx('Windows kimlik bilgisi penceresinde akıllı kart sertifikanızı seçin.')],
  [0x8010006b, tx('Akıllı kart PIN’i reddedildi.')],
  [0x8010006c, tx('Akıllı kart PIN’i kilitlendi.')],
  [0x80090303, tx('Kerberos hedefi bulunamadı. Sunucunun tam DNS adını kullanın.')],
  [0x80090311, tx('Windows, Kerberos etki alanı denetleyicisine erişemedi.')],
  [0xc000005e, tx('Windows, Kerberos etki alanı denetleyicisine erişemedi.')],
  [0x80090322, tx('Kerberos hedef adı uyuşmuyor. Sunucunun tam DNS adını kullanın.')],
]);

export async function credsspSmartcard(socket, reader, pcsc, spki, host, parentWindow, allowed, onCardSelected) {
  packetCheck(pcsc, tx('Windows akıllı kart köprüsü açılamadı.'));
  const active = () => packetCheck(allowed() && !socket.destroyed, tx('RDP bağlantısı kapatıldı.'));
  const native = async (operation, data = Buffer.alloc(0)) => {
    active();
    const result = new Reader(await pcsc.call(CARD_NLA[operation], data));
    active();
    const status = result.u32();
    if (status) {
      throw new RdpError(CARD_ERRORS.get(status) ?? tx('Windows kartla Kerberos kimlik doğrulamasını tamamlayamadı.'), status);
    }
    return result;
  };
  const target = Buffer.alloc(8);
  target.writeBigUInt64LE(parentWindow ?? 0n);
  let version = CREDS_VERSION;
  try {
    await native('select', concat(target, Buffer.from(host, 'ascii')));
    onCardSelected();
    let state = await native('start');
    for (let round = 0; ; round++) {
      const status = state.u32();
      const token = state.take(state.left);
      packetCheck(status === 0 || status === 1);
      if (status === 1) {
        const nonce = randomBytes(32);
        const key = subjectKey(spki);
        const binding = (direction) => digest('sha256', [Buffer.from('CredSSP ' + direction + ' Binding Hash\0'), nonce, key]);
        const proof = await native('seal', binding('Client-To-Server'));
        active();
        socket.write(request({ version, token: token.length ? token : undefined, publicKey: proof.take(proof.left), nonce }));
        const message = response(await reader.der(), true);
        packetCheck(message.version >= version && message.publicKey && !message.token,
          tx('CredSSP sunucusu TLS anahtarını doğrulayamadı.'));
        const unsealed = await native('unseal', Buffer.from(message.publicKey));
        const actual = unsealed.take(unsealed.left);
        const expected = binding('Server-To-Client');
        packetCheck(actual.length === expected.length && timingSafeEqual(actual, expected),
          tx('CredSSP ile TLS sunucu anahtarı eşleşmedi.'));
        const sealed = await native('delegate');
        active();
        const delegated = sealed.take(sealed.left);
        packetCheck(delegated.length > 0, tx('Windows akıllı kart kimlik bilgisini şifreleyemedi.'));
        socket.write(request({ version, credentials: delegated }));
        return;
      }
      packetCheck(token.length > 0 && round < 12, tx('Kerberos güvenlik müzakeresi tamamlanamadı.'));
      socket.write(request({ version, token }));
      const message = response(await reader.der(), true);
      packetCheck(message.token && !message.publicKey, tx('Sunucu Kerberos kimlik doğrulama yanıtı göndermedi.'));
      version = Math.min(version, message.version);
      state = await native('step', Buffer.from(message.token));
    }
  } finally {
    if (allowed()) await pcsc.call(CARD_NLA.close, Buffer.alloc(0)).catch(() => {});
  }
}
