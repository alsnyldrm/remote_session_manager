import { tx } from '../../renderer/static/js/language.js';
import { Reader, RdpError, packetCheck } from './wire.mjs';
import { validateSize } from './protocol.mjs';

const MAX_UPDATE = 4 * 1024 * 1024;
const MAX_BITMAP_PIXELS = 4096 * 4096;
const MAX_DIRTY_REGIONS = 64;
const REGION_MERGE_SLACK = 128;
const MEGA = new Map([
  [0xf0, 0], [0xf1, 1], [0xf2, 2], [0xf3, 3], [0xf4, 4], [0xf6, 12], [0xf7, 13], [0xf8, 14],
]);

// MS-RDPBCGR 2.2.9.1.1.3.1.2.4. Pixels stay in their native format until
// background/foreground XOR operations have been applied.
export function interleaved(data, width, height, bpp) {
  const reader = new Reader(data);
  const pixels = new Uint32Array(width * height);
  const pixelBytes = Math.ceil(bpp / 8);
  const readPixel = () => reader.take(pixelBytes).readUIntLE(0, pixelBytes);
  const white = (1 << bpp) - 1;
  let foreground = white;
  let index = 0;
  let previousBackgroundStart = -1;
  const background = () => index >= width ? pixels[index - width] : 0;
  const writeMask = (length, initialMask) => {
    let mask = initialMask;
    for (let j = 0; j < length; j++) {
      if ((j & 7) === 0 && initialMask === undefined) mask = reader.u8();
      const pixel = background() ^ (mask & (1 << (j & 7)) ? foreground : 0);
      pixels[index++] = pixel;
    }
  };

  while (index < pixels.length) {
    const code = reader.u8();
    if (code === 0xfd || code === 0xfe) {
      pixels[index++] = code === 0xfd ? white : 0;
      previousBackgroundStart = -1;
      continue;
    }
    if (code === 0xf9 || code === 0xfa) {
      packetCheck(index + 8 <= pixels.length);
      writeMask(8, code === 0xf9 ? 3 : 5);
      previousBackgroundStart = -1;
      continue;
    }

    const mega = code >= 0xf0;
    const lite = code >= 0xc0 && !mega;
    const order = mega ? MEGA.get(code) : lite ? code >>> 4 : code >>> 5;
    packetCheck(order !== undefined && order !== 5);
    const masked = order === 2 || order === 13;
    const low = code & (lite ? 0x0f : 0x1f);
    let length = mega ? reader.u16() : masked ? (low ? low * 8 : reader.u8() + 1)
      : (low || reader.u8() + (lite ? 16 : 32));
    packetCheck(length > 0 && index + length * (order === 14 ? 2 : 1) <= pixels.length);
    if (order === 12 || order === 13) foreground = readPixel();
    if (order === 0) {
      const start = index;
      if (previousBackgroundStart >= 0 && (previousBackgroundStart < width) === (start < width)) {
        const pixel = background() ^ foreground;
        pixels[index++] = pixel;
        length--;
      }
      for (let j = 0; j < length; j++) {
        const pixel = background();
        pixels[index++] = pixel;
      }
      previousBackgroundStart = start;
      continue;
    }
    previousBackgroundStart = -1;
    switch (order) {
      case 1:
      case 12:
        for (let j = 0; j < length; j++) {
          const pixel = background() ^ foreground;
          pixels[index++] = pixel;
        }
        break;
      case 2:
      case 13:
        writeMask(length);
        break;
      case 3:
        pixels.fill(readPixel(), index, index + length);
        index += length;
        break;
      case 4:
        for (let j = 0; j < length; j++) pixels[index++] = readPixel();
        break;
      case 14: {
        const first = readPixel();
        const second = readPixel();
        for (let j = 0; j < length; j++) {
          pixels[index++] = first;
          pixels[index++] = second;
        }
        break;
      }
      default:
        throw new RdpError(tx('RDP bitmap sıkıştırma kodu geçersiz.'));
    }
  }
  packetCheck(reader.left === 0);
  return pixels;
}

function colorPlane(reader, width, height, rle) {
  if (!rle) return reader.take(width * height);
  const plane = Buffer.alloc(width * height);
  for (let row = 0; row < height; row++) {
    let x = 0, value = 0;
    const start = row * width;
    while (x < width) {
      const code = reader.u8();
      let raw = code >>> 4, run = code & 15;
      packetCheck(code !== 0);
      if (run === 1 || run === 2) {
        run = run * 16 + raw;
        raw = 0;
      }
      packetCheck(x + raw + run <= width);
      const literals = reader.take(raw);
      if (raw) value = literals[raw - 1];
      if (row === 0) {
        plane.set(literals, start + x);
        x += raw;
        plane.fill(value, start + x, start + x + run);
        x += run;
      } else {
        for (const literal of literals) {
          const difference = (literal >>> 1) ^ -(literal & 1);
          plane[start + x] = plane[start + x - width] + difference;
          x++;
        }
        const difference = (value >>> 1) ^ -(value & 1);
        const end = x + run;
        for (; x < end; x++) plane[start + x] = plane[start + x - width] + difference;
      }
    }
  }
  return plane;
}

// MS-RDPEGDI 2.2.2.5.1. We advertise RGB and alpha omission only.
export function planar(data, width, height) {
  const reader = new Reader(data);
  const flags = reader.u8();
  packetCheck((flags & 0x0f) === 0, tx('Sunucu müzakere edilmemiş bir RDP renk sıkıştırması kullandı.'));
  const rle = Boolean(flags & 0x10);
  if (!(flags & 0x20)) colorPlane(reader, width, height, rle);
  const red = colorPlane(reader, width, height, rle);
  const green = colorPlane(reader, width, height, rle);
  const blue = colorPlane(reader, width, height, rle);
  packetCheck(reader.left === 0 || (!rle && reader.left === 1));
  return [red, green, blue];
}

function rgb(target, offset, value, bpp, palette) {
  if (bpp === 8) value = palette[value] ?? 0;
  else if (bpp === 15 || bpp === 16) {
    const rgb565 = bpp === 16;
    const red = (value >>> (rgb565 ? 11 : 10)) & 31;
    const green = (value >>> 5) & (rgb565 ? 63 : 31);
    const blue = value & 31;
    value = ((red << 3 | red >>> 2) << 16) |
      ((rgb565 ? green << 2 | green >>> 4 : green << 3 | green >>> 2) << 8) | (blue << 3 | blue >>> 2);
  }
  target[offset] = (value >>> 16) & 255;
  target[offset + 1] = (value >>> 8) & 255;
  target[offset + 2] = value & 255;
  target[offset + 3] = 255;
}

function merge(a, b) {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

const regionArea = ([x, y, right, bottom]) => (right - x) * (bottom - y);

export class Desktop {
  constructor() {
    this.palette = new Uint32Array(256);
    this.cursors = new Map();
    this.dirty = [];
  }

  resize(width, height) {
    validateSize(width, height);
    if (this.width === width && this.height === height) return;
    this.width = width;
    this.height = height;
    this.pixels = Buffer.alloc(width * height * 4);
    this.painted = false;
    this.bitmapDepth = null;
    this.graphicsCodec = null;
    this.colorLoss = null;
    this.chromaSubsampling = null;
    this.markAll();
  }

  markAll() { if (this.pixels) this.dirty = [[0, 0, this.width, this.height]]; }

  markDirty(region) {
    for (let index = 0; index < this.dirty.length; index++) {
      const previous = this.dirty[index];
      const merged = merge(previous, region);
      if (regionArea(merged) <= regionArea(previous) + regionArea(region) + REGION_MERGE_SLACK) {
        this.dirty.splice(index--, 1);
        region = merged;
      }
    }
    if (this.dirty.length < MAX_DIRTY_REGIONS) {
      this.dirty.push(region);
      return;
    }
    let closest = 0, cost = Infinity;
    for (let index = 0; index < this.dirty.length; index++) {
      const previous = this.dirty[index];
      const added = regionArea(merge(previous, region)) - regionArea(previous);
      if (added < cost) { closest = index; cost = added; }
    }
    this.dirty[closest] = merge(this.dirty[closest], region);
  }

  update(data) {
    const reader = new Reader(data);
    const type = reader.u16();
    if (type === 1) this.bitmaps(reader);
    else if (type === 2) {
      reader.take(2);
      const count = reader.u32();
      packetCheck(count <= 256);
      for (let i = 0; i < count; i++) this.palette[i] = (reader.u8() << 16) | (reader.u8() << 8) | reader.u8();
    } else if (type === 0) {
      reader.take(2);
      packetCheck(reader.u16() === 0, tx('Sunucu müzakere edilmemiş RDP çizim komutları gönderdi.'));
    }
  }

  bitmaps(reader) {
    const count = reader.u16();
    packetCheck(this.pixels && count <= 4096 && count <= reader.left / 18);
    let decodedPixels = 0;
    for (let i = 0; i < count; i++) {
      const x = reader.u16(), y = reader.u16(), right = reader.u16(), bottom = reader.u16();
      const width = reader.u16(), height = reader.u16(), bpp = reader.u16(), flags = reader.u16();
      const length = reader.u16();
      packetCheck(width > 0 && height > 0 && width <= 4096 && height <= 4096 && right >= x && bottom >= y
        && [8, 15, 16, 24, 32].includes(bpp));
      decodedPixels += width * height;
      packetCheck(decodedPixels <= MAX_BITMAP_PIXELS, tx('RDP bitmap güncellemesi boyut sınırını aştı.'));
      const image = new Reader(reader.take(length));
      const compressed = Boolean(flags & 1);
      if (compressed && !(flags & 0x0400)) {
        image.u16();
        const compressedLength = image.u16();
        image.take(4);
        packetCheck(image.left === compressedLength);
      }
      const bitmap = image.take(image.left);
      const visibleWidth = Math.min(width, right - x + 1, this.width - x);
      const visibleHeight = Math.min(height, bottom - y + 1, this.height - y);
      if (visibleWidth > 0 && visibleHeight > 0) {
        this.paint(bitmap, x, y, width, height, visibleWidth, visibleHeight, bpp, compressed);
        this.bitmapDepth = Math.min(this.bitmapDepth ?? bpp, bpp);
        this.graphicsCodec = bpp === 32 && compressed ? 'bitmap-planar' : compressed ? 'bitmap-rle' : 'bitmap-raw';
        this.colorLoss = 0;
        this.chromaSubsampling = false;
      }
    }
    packetCheck(reader.left === 0);
  }

  paint(bitmap, x, y, width, height, visibleWidth, visibleHeight, bpp, compressed, rowStride = 0) {
    const pixelBytes = Math.ceil(bpp / 8);
    const stride = rowStride || (width * pixelBytes + 3) & ~3;
    const colors = compressed && bpp === 32 ? planar(bitmap, width, height) : null;
    const indices = compressed && bpp !== 32 ? interleaved(bitmap, width, height, bpp) : null;
    packetCheck(compressed || bitmap.length === stride * height);
    const pixels = this.pixels;
    for (let row = 0; row < visibleHeight; row++) {
      let offset = ((y + row) * this.width + x) * 4;
      const readRow = height - 1 - row;
      if (colors) {
        const [red, green, blue] = colors;
        const end = readRow * width + visibleWidth;
        for (let index = readRow * width; index < end; index++, offset += 4) {
          pixels[offset] = red[index];
          pixels[offset + 1] = green[index];
          pixels[offset + 2] = blue[index];
          pixels[offset + 3] = 255;
        }
      } else if (!compressed && bpp >= 24) {
        const end = readRow * stride + visibleWidth * pixelBytes;
        for (let source = readRow * stride; source < end; source += pixelBytes, offset += 4) {
          pixels[offset] = bitmap[source + 2];
          pixels[offset + 1] = bitmap[source + 1];
          pixels[offset + 2] = bitmap[source];
          pixels[offset + 3] = 255;
        }
      } else {
        for (let col = 0; col < visibleWidth; col++, offset += 4) {
          const value = indices ? indices[readRow * width + col] : bitmap.readUIntLE(readRow * stride + col * pixelBytes, pixelBytes);
          rgb(pixels, offset, value, bpp, this.palette);
        }
      }
    }
    this.markDirty([x, y, x + visibleWidth, y + visibleHeight]);
    this.painted = true;
  }

  patch() {
    if (!this.dirty.length) return null;
    const patches = this.dirty.map(([x, y, right, bottom]) => {
      const w = right - x, h = bottom - y;
      const buffer = new ArrayBuffer(w * h * 4);
      const bitmap = Buffer.from(buffer);
      if (w === this.width) {
        this.pixels.copy(bitmap, 0, y * w * 4, bottom * w * 4);
      } else {
        for (let row = 0; row < h; row++) {
          const start = ((y + row) * this.width + x) * 4;
          this.pixels.copy(bitmap, row * w * 4, start, start + w * 4);
        }
      }
      return { x, y, w, h, buffer };
    });
    this.dirty = [];
    return { width: this.width, height: this.height, patches };
  }

  snapshot() {
    if (!this.painted) return null;
    const scale = Math.min(1, 1280 / this.width, 800 / this.height);
    const width = Math.max(1, Math.round(this.width * scale));
    const height = Math.max(1, Math.round(this.height * scale));
    const buffer = new ArrayBuffer(width * height * 4);
    const bitmap = new Uint8Array(buffer);
    let target = 0;
    for (let y = 0; y < height; y++) {
      const row = Math.floor(y * this.height / height) * this.width;
      for (let x = 0; x < width; x++) {
        const source = (row + Math.floor(x * this.width / width)) * 4;
        bitmap[target++] = this.pixels[source + 2];
        bitmap[target++] = this.pixels[source + 1];
        bitmap[target++] = this.pixels[source];
        bitmap[target++] = 255;
      }
    }
    return { width, height, buffer };
  }

  pointer(kind, data) {
    const reader = new Reader(data);
    if (kind === 'default' || kind === 'hidden') return { kind };
    if (kind === 'cached') return this.cursors.get(reader.u16()) ?? { kind: 'default' };
    const bpp = kind === 'new' ? reader.u16() : 24;
    const index = reader.u16(), x = reader.u16(), y = reader.u16(), width = reader.u16(), height = reader.u16();
    const andLength = reader.u16(), xorLength = reader.u16();
    packetCheck(width > 0 && height > 0 && width <= 96 && height <= 96 && index < 32);
    const xor = reader.take(xorLength), and = reader.take(andLength);
    const stride = (Math.ceil(width * bpp / 8) + 1) & ~1;
    const andStride = (Math.ceil(width / 8) + 1) & ~1;
    if (![1, 8, 15, 16, 24, 32].includes(bpp) || xor.length !== stride * height ||
      (and.length && and.length !== andStride * height)) return { kind: 'default' };
    const bitmap = Buffer.alloc(width * height * 4);
    const bit = (mask, offset, column) => Number(Boolean(mask[offset + (column >>> 3)] & (0x80 >>> (column & 7))));
    for (let row = 0; row < height; row++) {
      const scan = height - 1 - row;
      for (let col = 0; col < width; col++) {
        const offset = (row * width + col) * 4;
        const pixel = scan * stride + col * Math.ceil(bpp / 8);
        const color = bpp === 1 ? bit(xor, scan * stride, col) * 0xffffff : xor.readUIntLE(pixel, Math.min(3, Math.ceil(bpp / 8)));
        rgb(bitmap, offset, color, bpp, this.palette);
        if (bpp === 32) bitmap[offset + 3] = xor[pixel + 3];
        else if (and.length && bit(and, scan * andStride, col) && color === 0) bitmap[offset + 3] = 0;
      }
    }
    const cursor = { kind: 'bitmap', x: Math.min(x, width - 1), y: Math.min(y, height - 1), width, height, bitmap };
    this.cursors.set(index, cursor);
    return cursor;
  }
}

export class FastPath {
  consume(data, update) {
    const reader = new Reader(data);
    while (reader.left) {
      const header = reader.u8();
      const type = header & 15;
      const fragment = (header >>> 4) & 3;
      packetCheck((header >>> 6) === 0, tx('Sunucu müzakere edilmemiş RDP paket sıkıştırması kullandı.'));
      const part = reader.take(reader.u16());
      if (fragment === 0) {
        packetCheck(!this.pending);
        update(type, part);
      } else if (fragment === 2) {
        packetCheck(!this.pending);
        this.pending = { type, parts: [part], size: part.length };
      } else {
        packetCheck(this.pending?.type === type && part.length > 0 && this.pending.size + part.length <= MAX_UPDATE);
        this.pending.parts.push(part);
        this.pending.size += part.length;
        if (fragment === 1) {
          const message = this.pending;
          this.pending = null;
          update(type, Buffer.concat(message.parts, message.size));
        }
      }
    }
  }
}
