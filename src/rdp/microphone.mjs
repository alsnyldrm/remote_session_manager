import { tx } from '../../renderer/static/js/language.js';
import { Reader, bytes, concat, le32, packetCheck } from './wire.mjs';

const PCM_GUID = Buffer.from('0100000000001000800000aa00389b71', 'hex');
const START_FAILED = 0x80070005;

function audioFormat(reader) {
  const start = reader.offset;
  const tag = reader.u16(), channels = reader.u16(), rate = reader.u32(), average = reader.u32();
  const align = reader.u16(), bits = reader.u16(), extra = reader.take(reader.u16());
  const pcm = (tag === 1 && extra.length === 0) || (tag === 0xfffe && extra.length === 22
    && extra.readUInt16LE(0) === 16 && extra.subarray(6).equals(PCM_GUID));
  return { channels, rate, wire: reader.bytes.subarray(start, reader.offset), supported: pcm && (channels === 1 || channels === 2)
    && rate >= 8000 && rate <= 96000 && bits === 16 && align === channels * 2 && average === rate * align };
}

export class MicrophoneChannel {
  constructor(notify) {
    this.notify = notify;
    this.serial = 0;
  }

  attach(send) { this.send = send; }

  receive(data) {
    const reader = new Reader(data);
    const type = reader.u8();
    if (type === 1) {
      const version = reader.u32();
      packetCheck(reader.left === 0 && (version === 1 || version === 2));
      this.version = version;
      this.send(concat(bytes(1), le32(version)));
    } else if (type === 2 && this.version) {
      const count = reader.u32();
      reader.u32();
      packetCheck(count <= 256 && count <= reader.left / 18);
      this.formats = Array.from({ length: count }, () => audioFormat(reader)).filter((format) => format.supported);
      packetCheck(reader.left === 0);
      const formats = concat(...this.formats.map(({ wire }) => wire));
      this.send(bytes(5));
      this.send(concat(bytes(2), le32(this.formats.length, 9 + formats.length), formats));
    } else if (type === 3 && this.formats) {
      const frames = reader.u32(), index = reader.u32();
      if (reader.left) audioFormat(reader); // The encoding index determines the capture stream.
      packetCheck(reader.left === 0);
      this.stop();
      this.frames = frames;
      this.index = index;
      this.opened = false;
      if (!this.formats[index] || frames < 1 || frames > 8192) {
        this.send(concat(bytes(4), le32(START_FAILED)));
        this.index = null;
      } else this.sync(this.enabled);
    } else if (type === 7 && this.opened) {
      const index = reader.u32();
      packetCheck(reader.left === 0 && this.formats?.[index]);
      this.stop();
      this.index = index;
      this.formatChanged = true;
      this.sync(this.enabled);
    }
  }

  sync(enabled) {
    this.enabled = enabled;
    if (!enabled) { this.stop(); return; }
    if (!this.send || this.index == null || this.current) return;
    const { rate, channels } = this.formats[this.index];
    this.current = { id: ++this.serial, bytes: this.frames * channels * 2, ready: false };
    this.notify({ type: 'microphone-start', captureId: this.current.id, rate, channels, frames: this.frames });
  }

  confirm(id, ok) {
    if (!this.enabled || this.current?.id !== id) return;
    if (!ok) {
      if (!this.opened) this.send(concat(bytes(4), le32(START_FAILED)));
      this.stop();
      this.index = null;
      this.notify({ type: 'resource-warning', message: tx('Yerel mikrofon açılamadı veya erişim izni verilmedi.') });
      return;
    }
    if (!this.opened) {
      if (this.version >= 2) this.send(concat(bytes(7), le32(this.index)));
      this.send(concat(bytes(4), le32(0)));
      this.opened = true;
    } else if (this.formatChanged) this.send(concat(bytes(7), le32(this.index)));
    this.formatChanged = false;
    this.current.ready = true;
  }

  capture(id, data) {
    if (!this.enabled || this.current?.id !== id || !this.current.ready || data.length !== this.current.bytes) return;
    this.send(bytes(5));
    this.send(concat(bytes(6), data), true);
  }

  stop() {
    if (!this.current) return;
    this.current = null;
    this.notify({ type: 'microphone-stop' });
  }

  close() {
    this.stop();
    this.send = null;
    this.index = null;
    this.formats = null;
    this.opened = this.formatChanged = false;
  }
}
