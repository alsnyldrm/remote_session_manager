import { tx } from '../../renderer/static/js/language.js';
// Framing shared by MS-RDPBCGR and MS-CSSP. Readers are bounded by their containing PDU.
export class RdpError extends Error {
  constructor(message, code = null) {
    super(message);
    this.code = code;
  }
}

export function packetCheck(condition, message = tx('Sunucudan geçersiz RDP paketi alındı.')) {
  if (!condition) throw new RdpError(message);
}

export class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.offset = 0;
  }

  get left() { return this.bytes.length - this.offset; }

  take(length) {
    packetCheck(Number.isSafeInteger(length) && length >= 0 && length <= this.left);
    const start = this.offset;
    this.offset += length;
    return this.bytes.subarray(start, this.offset);
  }

  u8() { return this.take(1)[0]; }
  u16() { return this.take(2).readUInt16LE(); }
  be16() { return this.take(2).readUInt16BE(); }
  u24() { return this.take(3).readUIntLE(0, 3); }
  u32() { return this.take(4).readUInt32LE(); }
  perLength() {
    const high = this.u8();
    return high & 0x80 ? ((high & 0x7f) << 8) | this.u8() : high;
  }
}

export const bytes = (...octets) => Buffer.from(octets);
export const concat = (...parts) => Buffer.concat(parts);

export function le16(...words) {
  const result = Buffer.alloc(words.length * 2);
  words.forEach((word, index) => result.writeUInt16LE(word, index * 2));
  return result;
}

export function be16(...words) {
  const result = Buffer.alloc(words.length * 2);
  words.forEach((word, index) => result.writeUInt16BE(word, index * 2));
  return result;
}

export function le32(...words) {
  const result = Buffer.alloc(words.length * 4);
  words.forEach((word, index) => result.writeUInt32LE(word >>> 0, index * 4));
  return result;
}

export function perLength(length) {
  packetCheck(length >= 0 && length <= 0x7fff);
  return length < 0x80 ? bytes(length) : be16(0x8000 | length);
}

export function derLength(length) {
  if (length < 0x80) return bytes(length);
  if (length <= 0xff) return bytes(0x81, length);
  if (length <= 0xffff) return concat(bytes(0x82), be16(length));
  throw new RdpError(tx('CredSSP veya MCS iletisi boyut sınırını aştı.'));
}

export function tlv(tag, ...parts) {
  const value = concat(...parts);
  return concat(typeof tag === 'number' ? bytes(tag) : tag, derLength(value.length), value);
}

export function asn(reader, tag) {
  const actual = reader.take(typeof tag === 'number' ? 1 : tag.length);
  packetCheck(typeof tag === 'number' ? actual[0] === tag : actual.equals(tag));
  const first = reader.u8();
  let length = first;
  if (first & 0x80) {
    const count = first & 0x7f;
    packetCheck(count > 0 && count <= 3);
    length = reader.take(count).readUIntBE(0, count);
  }
  return new Reader(reader.take(length));
}

export function asnUInt(reader, tag = 2) {
  const inner = asn(reader, tag);
  packetCheck(inner.left >= 1 && inner.left <= 5);
  const value = inner.take(inner.left).readUIntBE(0, inner.bytes.length);
  packetCheck(value <= 0xffffffff);
  return value;
}

export function integer(value) {
  const binary = Buffer.alloc(5);
  binary.writeUInt32BE(value, 1);
  let start = 0;
  while (start < 4 && binary[start] === 0 && binary[start + 1] < 0x80) start++;
  return tlv(2, binary.subarray(start));
}

export function tpkt(body) {
  return concat(bytes(3, 0), be16(body.length + 4), body);
}

export function x224(body) {
  return tpkt(concat(bytes(2, 0xf0, 0x80), body));
}

// Read precisely one record. In particular, bytes for the TLS upgrade are never
// read as cleartext, and TCP fragmentation/coalescing do not change PDU boundaries.
export class SocketReader {
  constructor(socket) {
    this.socket = socket;
    this.changed = () => this.wakeup?.();
    this.failed = (error) => { this.error = error; this.changed(); };
    socket.on('readable', this.changed).on('end', this.changed).on('close', this.changed).on('error', this.failed);
  }

  detach() {
    this.socket.off('readable', this.changed).off('end', this.changed).off('close', this.changed).off('error', this.failed);
  }

  async take(length) {
    if (!length) return Buffer.alloc(0);
    for (;;) {
      if (this.error) throw this.error;
      const data = this.socket.read(length);
      if (data?.length === length) return data;
      if (data || this.socket.readableEnded || this.socket.destroyed) {
        throw new RdpError(tx('Sunucu uzak masaüstü bağlantısını kapattı.'));
      }
      await new Promise((resolve) => { this.wakeup = resolve; });
      this.wakeup = null;
    }
  }

  async frame(allowFastPath = false) {
    const header = await this.take(2);
    if (header[0] === 3 && header[1] === 0) {
      const length = (await this.take(2)).readUInt16BE();
      packetCheck(length >= 7);
      return { data: await this.take(length - 4) };
    }
    packetCheck(allowFastPath && header[0] === 0);
    const more = (header[1] & 0x80) !== 0;
    const length = more ? ((header[1] & 0x7f) << 8) | (await this.take(1))[0] : header[1];
    const overhead = more ? 3 : 2;
    packetCheck(length > overhead);
    return { fast: true, data: await this.take(length - overhead) };
  }

  async der() {
    const header = await this.take(2);
    packetCheck(header[0] === 0x30, tx('CredSSP sunucusu geçersiz yanıt gönderdi.'));
    const count = header[1] & 0x7f;
    if (!(header[1] & 0x80)) return concat(header, await this.take(count));
    packetCheck(count >= 1 && count <= 2, tx('CredSSP yanıtının boyutu geçersiz.'));
    const size = await this.take(count);
    return concat(header, size, await this.take(size.readUIntBE(0, count)));
  }
}
