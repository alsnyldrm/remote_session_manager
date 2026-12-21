import { Reader, packetCheck } from './wire.mjs';

const HISTORY_SIZE = 8192;
const PACKET_COMPRESSED = 0x20;

// MS-RDPEGFX static Huffman assignments within the RDP8-Lite distance limit.
const matches = new Map([
  [17, [5, 0]], [18, [7, 32]], [19, [9, 160]], [20, [10, 672]], [21, [12, 1696]], [44, [14, 5792]],
]);
const gfxMatches = new Map([...matches,
  [45, [15, 22176]], [92, [18, 54944]], [93, [20, 317088]], [188, [20, 1365664]],
  [189, [21, 2414240]], [380, [22, 4511392]], [381, [23, 8705696]], [382, [24, 17094304]],
]);
const literals = new Map([
  [24, 0], [25, 1],
  [52, 2], [53, 3], [54, 255],
  [110, 4], [111, 5], [112, 6], [113, 7], [114, 8], [115, 9], [116, 10], [117, 11],
  [118, 58], [119, 59], [120, 60], [121, 61], [122, 62], [123, 63], [124, 64], [125, 128],
  [252, 12], [253, 56], [254, 57], [255, 102],
]);

// MS-RDPEDYC uses a single RDP8 segment and a separate history per DVC.
export class Rdp8Lite {
  constructor(gfx = false) {
    this.history = Buffer.alloc(gfx ? 2500000 : HISTORY_SIZE);
    this.limit = gfx ? 65535 : HISTORY_SIZE;
    this.codes = gfx ? gfxMatches : matches;
  }
  written = 0;

  decode(segment) {
    const reader = new Reader(segment);
    packetCheck(reader.u8() === 0xe0);
    return this.segment(reader.take(reader.left));
  }

  segment(data) {
    const reader = new Reader(data);
    const flags = reader.u8();
    packetCheck((flags & 0x0f) === (this.codes === gfxMatches ? 4 : 6));
    const encoded = reader.take(reader.left);
    if (!(flags & PACKET_COMPRESSED)) {
      packetCheck(encoded.length <= this.limit);
      for (const value of encoded) this.history[this.written++ % this.history.length] = value;
      return encoded;
    }

    const padding = encoded[encoded.length - 1];
    packetCheck(encoded.length >= 2 && padding <= 7);
    const end = (encoded.length - 1) * 8 - padding;
    let bit = 0, size = 0;
    const output = Buffer.allocUnsafe(this.limit);
    const read = (count) => {
      packetCheck(bit + count <= end);
      let value = 0;
      for (let i = 0; i < count; i++, bit++) {
        value = (value << 1) | ((encoded[bit >>> 3] >>> (7 - (bit & 7))) & 1);
      }
      return value;
    };
    const emit = (value) => {
      packetCheck(size < output.length);
      output[size++] = value;
      this.history[this.written++ % this.history.length] = value;
    };
    while (bit < end) {
      if (read(1) === 0) {
        emit(read(8));
        continue;
      }
      let prefix = 16 | read(4);
      while (!this.codes.has(prefix) && !literals.has(prefix) && prefix < 256) {
        prefix = (prefix << 1) | read(1);
      }
      const literal = literals.get(prefix);
      if (literal !== undefined) {
        emit(literal);
        continue;
      }
      const match = this.codes.get(prefix);
      packetCheck(match);
      const distance = match[1] + read(match[0]);
      if (distance === 0) {
        const length = read(15);
        bit = Math.ceil(bit / 8) * 8;
        packetCheck(bit + length * 8 <= end && size + length <= output.length);
        for (let i = 0; i < length; i++, bit += 8) emit(encoded[bit >>> 3]);
        continue;
      }
      packetCheck(distance <= Math.min(this.written, this.history.length));
      let length = 3;
      if (read(1)) {
        let extra = 2;
        while (read(1)) packetCheck(++extra <= 15);
        length = (1 << extra) + read(extra);
      }
      packetCheck(size + length <= output.length);
      for (let i = 0; i < length; i++) emit(this.history[(this.written - distance) % this.history.length]);
    }
    return output.subarray(0, size);
  }
}

// MS-RDPEGFX 2.2.5.1. The history persists across segments and frames.
export class Zgfx extends Rdp8Lite {
  constructor() { super(true); }

  decode(data) {
    if (data[0] === 0xe0) return super.decode(data);
    const r = new Reader(data);
    packetCheck(r.u8() === 0xe1);
    const count = r.u16(), size = r.u32();
    packetCheck(count > 0 && size <= 72 * 1024 * 1024 && size <= count * this.limit && count * 5 <= r.left);
    const out = Buffer.allocUnsafe(size);
    let offset = 0;
    for (let i = 0; i < count; i++) {
      const part = this.segment(r.take(r.u32()));
      packetCheck(part.length && offset + part.length <= size);
      offset += part.copy(out, offset);
    }
    packetCheck(!r.left && offset === size);
    return out;
  }
}
