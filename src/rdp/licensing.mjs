import { tx } from '../../renderer/static/js/language.js';
import { constants, createHash, createPublicKey, publicEncrypt, randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto';
import { Rc4 } from './credssp.mjs';
import { Reader, RdpError, bytes, concat, le16, le32, packetCheck } from './wire.mjs';

const LICENSE_PLATFORM = 0x04010000;
const blob = (type, data) => concat(le16(type, data.length), data);
const hash = (name, ...parts) => createHash(name).update(concat(...parts)).digest();

function readBlob(reader, expected) {
  const type = reader.u16();
  packetCheck(expected === undefined || type === expected);
  return reader.take(reader.u16());
}

function licenseKey(certificate, transportKey) {
  if (!certificate.length) return transportKey;
  const reader = new Reader(certificate);
  const version = reader.u32() & 0x7fffffff;
  if (version === 1) {
    packetCheck(reader.u32() === 1 && reader.u32() === 1);
    const rsa = new Reader(readBlob(reader, 6));
    packetCheck(rsa.take(4).equals(Buffer.from('RSA1')));
    const size = rsa.u32() - 8;
    packetCheck(size >= 64 && size <= 512 && rsa.u32() === size * 8);
    rsa.u32();
    const exponent = Buffer.from(rsa.take(4)).reverse();
    const modulus = Buffer.from(rsa.take(size)).reverse();
    return createPublicKey({ key: { kty: 'RSA', n: modulus.toString('base64url'), e: exponent.subarray(exponent.findIndex(Boolean)).toString('base64url') }, format: 'jwk' });
  }
  packetCheck(version === 2);
  const count = reader.u32();
  packetCheck(count >= 1 && count <= 32);
  let leaf;
  for (let i = 0; i < count; i++) leaf = reader.take(reader.u32());
  return new X509Certificate(leaf).publicKey;
}

function legacyLicenseRsa(key, input) {
  const { n } = key.export({ format: 'jwk' });
  const modulus = BigInt('0x' + Buffer.from(n, 'base64url').toString('hex'));
  const value = BigInt('0x' + input.toString('hex'));
  packetCheck(value < modulus);
  let power = value;
  for (let bit = 0; bit < 16; bit++) power = (power * power) % modulus;
  return Buffer.from(((power * value) % modulus).toString(16).padStart(input.length * 2, '0'), 'hex');
}

function rsaLittleEndian(key, secret) {
  const { modulusLength = 0, publicExponent } = key.asymmetricKeyDetails ?? {};
  const size = Math.ceil(modulusLength / 8);
  packetCheck(key.asymmetricKeyType === 'rsa' && Number.isInteger(size) && size >= 64 && size <= 512,
    tx('Sunucunun RDP lisans anahtarı desteklenmiyor.'));
  const input = Buffer.alloc(size);
  Buffer.from(secret).reverse().copy(input, size - secret.length);
  try {
    // The xrdp legacy licensing key has 511 significant bits in a 64-byte field.
    // This raw public operation is only used inside the approved RDP TLS connection.
    const encrypted = (modulusLength === 511 && publicExponent === 65537n
      ? legacyLicenseRsa(key, input) : publicEncrypt({ key, padding: constants.RSA_NO_PADDING }, input)).reverse();
    return concat(encrypted, Buffer.alloc(8));
  } finally { input.fill(0); }
}

function salted(secret, first, second) {
  return concat(...['A', 'BB', 'CCC'].map((label) => hash('md5', secret, hash('sha1', Buffer.from(label), secret, first, second))));
}

export class Licensing {
  constructor(send, transportKey, username, machineId) {
    this.send = send;
    this.transportKey = transportKey;
    this.user = username;
    this.hardware = concat(le32(LICENSE_PLATFORM), hash('sha256', Buffer.from(machineId)).subarray(0, 16));
    this.complete = false;
  }

  pdu(type, body) {
    this.send(concat(le32(0x80), bytes(type, 3), le16(body.length + 4), body));
  }

  newRequest(reader) {
    packetCheck(!this.key);
    const serverRandom = reader.take(32);
    reader.u32(); // Product version
    reader.take(reader.u32()); // Company name
    reader.take(reader.u32()); // Product ID
    const algorithms = new Reader(readBlob(reader, 0x0d));
    packetCheck(algorithms.u32() === 1);
    const key = licenseKey(readBlob(reader, 3), this.transportKey);
    const scopes = reader.u32();
    packetCheck(scopes <= 64);
    for (let i = 0; i < scopes; i++) readBlob(reader);
    packetCheck(reader.left === 0);

    const random = randomBytes(32);
    const premaster = randomBytes(48);
    const master = salted(premaster, random, serverRandom);
    const session = salted(master, serverRandom, random);
    this.macKey = Buffer.from(session.subarray(0, 16));
    this.key = hash('md5', session.subarray(16, 32), random, serverRandom);
    master.fill(0);
    session.fill(0);
    try {
      this.pdu(0x13, concat(le32(1, LICENSE_PLATFORM), random, blob(2, rsaLittleEndian(key, premaster)),
        blob(0x0f, Buffer.from(this.user + '\0', 'utf8')), blob(0x10, Buffer.from('RSM\0'))));
    } finally { premaster.fill(0); }
  }

  crypt(value) {
    packetCheck(this.key, tx('RDP lisans iletileri beklenen sırada gelmedi.'));
    const cipher = new Rc4(this.key);
    const output = cipher.transform(value);
    cipher.clear();
    return output;
  }

  mac(value) {
    const inner = hash('sha1', this.macKey, Buffer.alloc(40, 0x36), le32(value.length), value);
    return hash('md5', this.macKey, Buffer.alloc(48, 0x5c), inner);
  }

  challenge(reader) {
    reader.u32();
    const challenge = this.crypt(readBlob(reader));
    packetCheck(timingSafeEqual(this.mac(challenge), reader.take(16)) && reader.left === 0, tx('RDP lisans doğrulaması başarısız.'));
    const answer = concat(le16(0x0100, 3, challenge.length), challenge);
    this.pdu(0x15, concat(blob(9, this.crypt(answer)), blob(9, this.crypt(this.hardware)), this.mac(concat(answer, this.hardware))));
  }

  receive(payload) {
    const reader = new Reader(payload);
    const flags = reader.u16();
    reader.u16();
    packetCheck((flags & 0x80) && !(flags & 8));
    const type = reader.u8();
    const version = reader.u8() & 0x0f;
    packetCheck((version === 2 || version === 3) && reader.u16() === payload.length - 4);
    if (type === 0xff) {
      const code = reader.u32();
      const transition = reader.u32();
      readBlob(reader);
      if (code !== 7 || transition !== 2) throw new RdpError(tx('RDP sunucusunun lisans denetimi başarısız.'), code);
      this.complete = true;
    } else if (type === 1) this.newRequest(reader);
    else if (type === 2) this.challenge(reader);
    else if (type === 3 || type === 4) {
      const issued = this.crypt(readBlob(reader));
      packetCheck(timingSafeEqual(this.mac(issued), reader.take(16)) && reader.left === 0, tx('RDP lisansı doğrulanamadı.'));
      this.complete = true;
    } else throw new RdpError(tx('Sunucu tanınmayan bir RDP lisans iletisi gönderdi.'));
    if (this.complete) this.clear();
  }

  clear() {
    this.key?.fill(0);
    this.macKey?.fill(0);
    this.user = '';
  }
}
