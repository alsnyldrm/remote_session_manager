import { Reader, packetCheck } from './wire.mjs';
import { nsCodec } from './surface.mjs';

function color(r) {
  const b = r.u8(), g = r.u8(), red = r.u8();
  return 0xff000000 | b << 16 | g << 8 | red;
}

function run(r) {
  let n = r.u8();
  if (n === 255) n = r.u16();
  if (n === 65535) n = r.u32();
  return n;
}

function subImage(r, codec, w, h) {
  if (codec === 1) {
    const { pixels } = nsCodec(r.take(r.left), w, h);
    return new Uint32Array(pixels.buffer, pixels.byteOffset, w * h);
  }
  const pixels = new Uint32Array(w * h);
  if (!codec) {
    packetCheck(r.left === w * h * 3);
    for (let i = 0; i < pixels.length; i++) pixels[i] = color(r);
  } else {
    const count = r.u8();
    packetCheck(codec === 2 && count >= 1 && count <= 127);
    const palette = Array.from({ length: count }, () => color(r));
    const bits = Math.max(1, Math.ceil(Math.log2(count)));
    let offset = 0;
    while (r.left) {
      const code = r.u8(), repeat = run(r);
      const end = code & ((1 << bits) - 1), start = end - (code >> bits);
      packetCheck(start >= 0 && end < count && offset + repeat + end - start < pixels.length);
      pixels.fill(palette[start], offset, offset + repeat);
      offset += repeat;
      for (let i = start; i <= end; i++) pixels[offset++] = palette[i];
    }
    packetCheck(offset === pixels.length);
  }
  return pixels;
}

// MS-RDPEGFX ClearCodec. Vertical bars and glyphs survive frame boundaries.
export class ClearCodec {
  bars = [];
  short = [];
  next = 0;
  nextShort = 0;
  glyphs = [];
  glyphBytes = 0;

  decode(data, pixels, width, height) {
    const r = new Reader(data);
    const flags = r.u8();
    r.u8(); // Sequence number
    if (flags & 4) this.next = this.nextShort = 0;
    const index = flags & 1 ? r.u16() : -1;
    packetCheck(index < 4000);
    if (flags & 2) {
      const glyph = this.glyphs[index];
      packetCheck(glyph?.length === pixels.length);
      pixels.set(glyph);
      if (!r.left) return;
    }
    const sizes = [r.u32(), r.u32(), r.u32()];
    const [base, bands, subs] = sizes.map(n => new Reader(r.take(n)));
    packetCheck(!r.left);
    let offset = 0;
    while (base.left) {
      const value = color(base), length = run(base);
      packetCheck(offset + length <= pixels.length);
      pixels.fill(value, offset, offset + length);
      offset += length;
    }
    let work = 0;
    while (bands.left) {
      const left = bands.u16(), right = bands.u16(), top = bands.u16(), bottom = bands.u16();
      const background = color(bands), length = bottom - top + 1;
      packetCheck(left <= right && right < width && bottom < height && length > 0 && length <= 52);
      work += length * (right - left + 1);
      packetCheck(work <= pixels.length * 4);
      for (let x = left; x <= right; x++) {
        const code = bands.u16();
        let bar = this.bars[code & 32767];
        if (!(code & 32768)) {
          let strip, y;
          if (code & 16384) {
            strip = this.short[code & 16383];
            y = bands.u8();
          } else {
            y = code & 255;
            const count = (code >>> 8) - y;
            packetCheck(count >= 0 && count <= 52);
            strip = Uint32Array.from({ length: count }, () => color(bands));
            this.short[this.nextShort++ % 16384] = strip;
          }
          packetCheck(strip && y + strip.length <= length);
          bar = new Uint32Array(length).fill(background);
          bar.set(strip, y);
          this.bars[this.next++ % 32768] = bar;
        }
        packetCheck(bar?.length >= length);
        for (let i = 0; i < length; i++) pixels[(top + i) * width + x] = bar[i];
      }
    }
    while (subs.left) {
      const x = subs.u16(), y = subs.u16(), w = subs.u16(), h = subs.u16();
      const size = subs.u32(), id = subs.u8();
      work += w * h;
      packetCheck(w && h && x + w <= width && y + h <= height && work <= pixels.length * 8);
      const region = subImage(new Reader(subs.take(size)), id, w, h);
      for (let i = 0; i < h; i++) pixels.set(region.subarray(i * w, (i + 1) * w), (i + y) * width + x);
    }
    if (index >= 0) {
      this.glyphBytes += pixels.byteLength - (this.glyphs[index]?.byteLength ?? 0);
      packetCheck(this.glyphBytes <= 32 * 1024 * 1024);
      this.glyphs[index] = pixels.slice();
    }
  }
}
