import { Reader, concat, le16, le32, packetCheck } from './wire.mjs';
import { validateSize } from './protocol.mjs';
import { Zgfx } from './rdp8-lite.mjs';
import { planar } from './graphics.mjs';
import { ClearCodec } from './clear-codec.mjs';
import { remoteFx } from './remotefx.mjs';

const VERSION = 0x80004;
const pdu = (cmd, data) => concat(le16(cmd, 0), le32(data.length + 8), data);
const format = r => packetCheck([0x20, 0x21].includes(r.u8()));
const rgba = v => 0xff000000 | (v & 255) << 16 | (v & 65280) | ((v >>> 16) & 255);

function bounds(s, x, y, w, h) {
  packetCheck(w > 0 && h > 0 && x + w <= s.width && y + h <= s.height);
  return { x, y, w, h };
}

function rect(s, r) {
  const x = r.u16(), y = r.u16();
  return bounds(s, x, y, r.u16() - x, r.u16() - y);
}

function read(s, { x, y, w, h }) {
  const pixels = new Uint32Array(w * h);
  for (let i = 0; i < h; i++) {
    const start = (y + i) * s.width + x;
    pixels.set(s.pixels.subarray(start, start + w), i * w);
  }
  return pixels;
}

// One instance per RDP connection. MS-RDPEGFX v8 thin client uses RemoteFX
// instead of Progressive, and a 16 MiB bitmap cache. No AVC advertisement.
export class GraphicsChannel {
  constructor(desktop, resized) {
    this.desktop = desktop;
    this.resized = resized;
    this.close();
  }

  close() {
    this.send = this.zgfx = null;
    this.surfaces = new Map();
    this.cache = new Map();
    this.frames = this.cacheBytes = this.surfaceBytes = 0;
    this.confirmed = false;
    this.frame = null;
  }

  attach(send) {
    this.send = send;
    this.zgfx = new Zgfx();
    send(pdu(0x12, concat(le16(1), le32(VERSION, 4, 1))));
  }

  receive(data) {
    const stream = new Reader(this.zgfx.decode(data));
    this.budget = 128 * 1024 * 1024; // pixels processed per message
    while (stream.left) {
      const cmd = stream.u16();
      stream.u16();
      const r = new Reader(stream.take(stream.u32() - 8));
      packetCheck(this.confirmed || cmd === 0x13);
      this.command(cmd, r);
      packetCheck(!r.left);
    }
  }

  surface(id) {
    const s = this.surfaces.get(id);
    packetCheck(s);
    return s;
  }

  draw(s, area, pixels, codec) {
    const { x, y, w, h } = area;
    packetCheck((this.budget -= w * h) >= 0);
    if (pixels) {
      for (let i = 0; i < h; i++) s.pixels.set(pixels.subarray(i * w, (i + 1) * w), (y + i) * s.width + x);
    }
    if (codec) s.codec = codec;
    if (!s.output) return;
    const d = this.desktop;
    const left = s.output.x + x, top = s.output.y + y;
    const right = Math.min(d.width, left + w), bottom = Math.min(d.height, top + h);
    if (left >= right || top >= bottom) return;
    const target = new Uint32Array(d.pixels.buffer, d.pixels.byteOffset, d.width * d.height);
    for (let j = top; j < bottom; j++) {
      const start = (y + j - top) * s.width + x;
      target.set(s.pixels.subarray(start, start + right - left), j * d.width + left);
    }
    d.painted = true;
    d.bitmapDepth = 32;
    d.graphicsCodec = s.codec ?? 'rdpegfx';
    d.colorLoss = d.chromaSubsampling = null;
    d.markDirty([left, top, right, bottom]);
  }

  bitmap(r) {
    const s = this.surface(r.u16()), codec = r.u16();
    format(r);
    const area = rect(s, r), { w, h } = area;
    const data = r.take(r.u32());
    if (codec === 12) return; // Alpha-only change on an opaque desktop
    packetCheck(w * h <= this.budget);
    const pixels = codec === 3 || codec === 8 ? read(s, area) : new Uint32Array(w * h);
    if (codec === 0) {
      packetCheck(data.length === pixels.length * 4);
      for (let i = 0; i < pixels.length; i++) pixels[i] = rgba(data.readUInt32LE(i * 4));
    } else if (codec === 10) {
      const [red, green, blue] = planar(data, w, h);
      for (let i = 0; i < pixels.length; i++) pixels[i] = 0xff000000 | blue[i] << 16 | green[i] << 8 | red[i];
    } else if (codec === 8) s.clear.decode(data, pixels, w, h);
    else if (codec === 3) remoteFx(data, pixels, w, h);
    else packetCheck(false);
    this.draw(s, area, pixels, 'rdpegfx-' + ({ 0: 'raw', 3: 'remotefx', 8: 'clear', 10: 'planar' })[codec]);
  }

  command(cmd, r) {
    switch (cmd) {
      case 0x13:
        packetCheck(!this.confirmed && r.u32() === VERSION && r.u32() === 4);
        r.u32();
        this.confirmed = true;
        break;
      case 14: {
        const width = r.u32(), height = r.u32(), count = r.u32();
        packetCheck(count > 0 && count <= 16 && r.left === 320);
        r.take(320);
        this.desktop.resize(width, height);
        this.resized(width, height);
        for (const s of this.surfaces.values()) s.clear = new ClearCodec();
        break;
      }
      case 9: {
        const id = r.u16(), width = r.u16(), height = r.u16();
        format(r);
        validateSize(width, height);
        this.surfaceBytes += width * height * 4;
        packetCheck(!this.surfaces.has(id) && this.surfaces.size < 32 && this.surfaceBytes <= 192 * 1024 * 1024);
        this.surfaces.set(id, { width, height, pixels: new Uint32Array(width * height).fill(0xff000000), clear: new ClearCodec() });
        break;
      }
      case 10: {
        const id = r.u16();
        this.surfaceBytes -= this.surface(id).pixels.byteLength;
        this.surfaces.delete(id);
        break;
      }
      case 15: {
        const s = this.surface(r.u16());
        r.u16();
        s.output = { x: r.u32(), y: r.u32() };
        if (s.codec) this.draw(s, { x: 0, y: 0, w: s.width, h: s.height });
        break;
      }
      case 11:
        r.u32();
        this.frame = r.u32();
        break;
      case 12: {
        const id = r.u32();
        packetCheck(this.frame === id);
        this.frame = null;
        this.send(pdu(13, le32(0, id, ++this.frames)));
        break;
      }
      case 1: this.bitmap(r); break;
      case 4: {
        const s = this.surface(r.u16()), value = rgba(r.u32()), count = r.u16();
        for (let i = 0; i < count; i++) {
          const a = rect(s, r);
          for (let j = 0; j < a.h; j++) {
            const start = (a.y + j) * s.width + a.x;
            s.pixels.fill(value, start, start + a.w);
          }
          this.draw(s, a, null, s.codec ?? 'rdpegfx-fill');
        }
        break;
      }
      case 5:
      case 7: {
        const id = r.u16(), dst = this.surface(r.u16());
        let entry;
        if (cmd === 5) {
          const src = this.surface(id), a = rect(src, r);
          packetCheck((this.budget -= a.w * a.h) >= 0);
          entry = { ...a, pixels: read(src, a), codec: src.codec };
        } else entry = this.cache.get(id);
        packetCheck(entry);
        const count = r.u16();
        for (let i = 0; i < count; i++) {
          const area = bounds(dst, r.u16(), r.u16(), entry.w, entry.h);
          this.draw(dst, area, entry.pixels, entry.codec);
        }
        break;
      }
      case 6: {
        const src = this.surface(r.u16());
        r.take(8);
        const slot = r.u16(), a = rect(src, r);
        this.evict(slot);
        this.cacheBytes += a.w * a.h * 4;
        packetCheck(this.cacheBytes <= 16 * 1024 * 1024 && (this.budget -= a.w * a.h) >= 0);
        this.cache.set(slot, { ...a, pixels: read(src, a), codec: src.codec });
        break;
      }
      case 8: this.evict(r.u16()); break;
      default: packetCheck(false);
    }
  }

  evict(slot) {
    this.cacheBytes -= this.cache.get(slot)?.pixels.byteLength ?? 0;
    this.cache.delete(slot);
  }
}
