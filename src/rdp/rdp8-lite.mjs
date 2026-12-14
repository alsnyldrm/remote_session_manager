import { Reader, packetCheck } from './wire.mjs';

const HISTORY_SIZE = 8192;
const PACKET_COMPRESSED = 0x20;

// MS-RDPEGFX static Huffman assignments within the RDP8-Lite distance limit.
const matches = new Map([
  [17, [5, 0]], [18, [7, 32]], [19, [9, 160]], [20, [10, 672]], [21, [12, 1696]], [44, [14, 5792]],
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
  history = Buffer.alloc(HISTORY_SIZE);
  written = 0;

  decode(segment) {
    const reader = new Reader(segment);
    packetCheck(reader.u8() === 0xe0);
    const flags = reader.u8();
    packetCheck((flags & 0x0f) === 6);
    const encoded = reader.take(reader.left);
    if (!(flags & PACKET_COMPRESSED)) {
      packetCheck(encoded.length <= HISTORY_SIZE);
      for (const value of encoded) this.history[this.written++ % HISTORY_SIZE] = value;
      return encoded;
    }

    const padding = encoded[encoded.length - 1];
    packetCheck(encoded.length >= 2 && padding <= 7);
    const end = (encoded.length - 1) * 8 - padding;
    let bit = 0, size = 0;
    const output = Buffer.allocUnsafe(HISTORY_SIZE);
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
      this.history[this.written++ % HISTORY_SIZE] = value;
    };
    while (bit < end) {
      if (read(1) === 0) {
        emit(read(8));
        continue;
      }
      let prefix = 16 | read(4);
      while (!matches.has(prefix) && !literals.has(prefix) && prefix < 128) {
        prefix = (prefix << 1) | read(1);
      }
      const literal = literals.get(prefix);
      if (literal !== undefined) {
        emit(literal);
        continue;
      }
      const match = matches.get(prefix);
      packetCheck(match);
      const distance = match[1] + read(match[0]);
      if (distance === 0) {
        const length = read(15);
        bit = Math.ceil(bit / 8) * 8;
        packetCheck(bit + length * 8 <= end && size + length <= output.length);
        for (let i = 0; i < length; i++, bit += 8) emit(encoded[bit >>> 3]);
        continue;
      }
      packetCheck(distance <= Math.min(this.written, HISTORY_SIZE));
      let length = 3;
      if (read(1)) {
        let extra = 2;
        while (read(1)) packetCheck(++extra <= 13);
        length = (1 << extra) + read(extra);
      }
      packetCheck(size + length <= output.length);
      for (let i = 0; i < length; i++) emit(this.history[(this.written - distance) % HISTORY_SIZE]);
    }
    return output.subarray(0, size);
  }
}
