import { Reader, bytes, concat, le16, le32, packetCheck } from './wire.mjs';

// MS-RDPEA: PCM playback on the reliable static channel, versions 2 through 8.
export class AudioChannel {
  constructor(send, notify) {
    this.send = send;
    this.notify = notify;
    this.formats = [];
  }

  pdu(type, body) { this.send(concat(bytes(type, 0), le16(body.length), body)); }

  negotiate(reader) {
    reader.take(14); // Flags, volume, pitch, UDP port
    const count = reader.u16();
    reader.u8();
    const version = Math.min(reader.u16(), 8);
    reader.u8();
    packetCheck(count <= 256 && version >= 2);
    this.formats = [];
    const definitions = [];
    for (let i = 0; i < count; i++) {
      const start = reader.offset;
      const tag = reader.u16(), channels = reader.u16(), rate = reader.u32(), bytesPerSecond = reader.u32();
      const align = reader.u16(), bits = reader.u16(), extra = reader.u16();
      reader.take(extra);
      if (tag === 1 && [1, 2].includes(channels) && [8, 16].includes(bits) && rate >= 8000 && rate <= 96000
        && align === channels * bits / 8 && bytesPerSecond === rate * align) {
        definitions.push(reader.bytes.subarray(start, reader.offset));
        this.formats.push({ channels, rate, align, bits });
      }
    }
    packetCheck(reader.left === 0);
    this.pdu(7, concat(le32(definitions.length ? 1 : 0, 0, 0), le16(0, definitions.length),
      bytes(0), le16(version), bytes(0), ...definitions));
    if (version >= 6) this.pdu(0x0c, le16(0, 0));
  }

  wave(header, data) {
    const { timestamp, slot, block } = header;
    const format = this.formats[slot];
    packetCheck(format && data.length > 0 && data.length % format.align === 0);
    const duration = Math.round(1000 * data.length / (format.align * format.rate));
    this.pdu(5, concat(le16((timestamp + duration) & 0xffff), bytes(block, 0)));
    this.notify({ type: 'audio', rate: format.rate, channels: format.channels, bits: format.bits, data });
  }

  receive(data) {
    const reader = new Reader(data);
    if (this.partial) {
      const header = this.partial;
      this.partial = null;
      packetCheck(reader.u32() === 0 && data.length === header.size);
      this.wave(header, concat(header.prefix, reader.take(reader.left)));
      return;
    }
    const type = reader.u8();
    reader.u8();
    const size = reader.u16();
    if (type === 2 || type === 0x0d) {
      const timestamp = reader.u16(), slot = reader.u16(), block = reader.u8();
      reader.take(3);
      const header = { timestamp, slot, block };
      if (type === 2) {
        packetCheck(size >= 12 && reader.left === 4);
        this.partial = { ...header, size: size - 8, prefix: reader.take(4) };
      } else {
        packetCheck(size === data.length - 4);
        reader.u32(); // Audio timestamp for video synchronization.
        this.wave(header, reader.take(reader.left));
      }
      return;
    }
    packetCheck(size === reader.left);
    if (type === 7) this.negotiate(reader);
    else if (type === 6) this.pdu(6, reader.take(4)); // Training echo
    else if (type === 1) this.notify({ type: 'audio-stop' });
  }
}
