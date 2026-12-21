import { Reader, packetCheck } from './wire.mjs';

// MS-RDPRFX: adaptive run-length and Golomb-Rice decoding, one 64x64 plane.
function coefficients(data, paired) {
  let pos = 0, k = 8, rice = 8, index = 0;
  const out = new Int16Array(4096);
  const bits = n => {
    let value = 0;
    for (let i = 0; i < n; i++, pos++) value = value * 2 + ((data[pos >>> 3] >>> (7 - (pos & 7))) & 1);
    return value;
  };
  const signed = n => n & 1 ? -((n + 1) >>> 1) : n >>> 1;
  const limit = n => Math.min(80, Math.max(0, n));
  while (index < 4096 && pos < data.length * 8) {
    const run = k >= 8;
    if (run) {
      while (!bits(1)) {
        index += 1 << (k >>> 3);
        if (index >= 4096) return out;
        k = limit(k + 4);
      }
      index += bits(k >>> 3);
      if (index >= 4096) break;
    }
    const negative = run && bits(1);
    let quotient = 0;
    while (bits(1)) packetCheck(++quotient <= 65535);
    const code = (quotient << (rice >>> 3)) + bits(rice >>> 3);
    rice = limit(rice + (quotient === 0 ? -2 : quotient === 1 ? 0 : quotient));
    if (run) {
      out[index++] = negative ? -1 - code : code + 1;
      k = limit(k - 6);
    } else if (paired) {
      const a = bits(32 - Math.clz32(code)), b = code - a;
      packetCheck(b >= 0);
      out[index++] = signed(a);
      out[index++] = signed(b);
      k = limit(k + (!code ? 6 : a && b ? -6 : 0));
    } else {
      out[index++] = signed(code);
      k = limit(k + (code ? -3 : 3));
    }
  }
  return out;
}

// Inverse 5/3 lifting, horizontal then vertical, with mirrored boundaries.
function lift(src, low, high, dst, start, step, n) {
  for (let i = 0; i < n; i++) {
    const h = high + i * step;
    dst[start + 2 * i * step] = src[low + i * step] - ((src[h] + src[i ? h - step : h] + 1) >> 1);
  }
  for (let i = 0; i < n; i++) {
    const j = start + 2 * i * step;
    dst[j + step] = 2 * src[high + i * step] + ((dst[j] + dst[i + 1 < n ? j + step * 2 : j]) >> 1);
  }
}

function plane(data, quant, paired) {
  packetCheck(quant && data.length);
  const out = coefficients(data, paired);
  for (let i = 4033; i < 4096; i++) out[i] += out[i - 1];
  let start = 0;
  for (const band of [8, 7, 9, 5, 4, 6, 2, 1, 3, 0]) {
    const end = start + (start < 3072 ? 1024 : start < 3840 ? 256 : 64);
    const shift = quant[band] - 1;
    packetCheck(shift >= 0);
    while (start < end) out[start++] <<= shift;
  }
  const temp = new Int16Array(4096);
  for (const n of [8, 16, 32]) {
    const area = n * n, base = 4096 - 4 * area;
    for (let i = 0; i < n; i++) {
      const row = base + i * n;
      lift(out, row + 3 * area, row, temp, 2 * i * n, 1, n);
      lift(out, row + area, row + 2 * area, temp, 2 * i * n + 2 * area, 1, n);
    }
    for (let i = 0; i < 2 * n; i++) lift(temp, i, i + 2 * area, out, base + i, n * 2, n);
  }
  return out;
}

export function remoteFx(data, pixels, width, height) {
  const r = new Reader(data);
  const clamp = v => Math.max(0, Math.min(255, Math.floor(v)));
  let tiles = 0, regions = [];
  while (r.left) {
    const type = r.u16(), block = new Reader(r.take(r.u32() - 6));
    packetCheck(type >= 0xccc0 && type <= 0xccc7);
    if (type === 0xccc6) {
      block.take(3);
      const count = block.u16();
      packetCheck(count <= 4096);
      regions = Array.from({ length: count }, () => {
        const x = block.u16(), y = block.u16();
        return [x, y, x + block.u16(), y + block.u16()];
      });
    }
    if (type !== 0xccc7) continue;
    block.take(2);
    packetCheck(block.u16() === 0xcac2);
    block.u16();
    const entropy = (block.u16() >>> 10) & 15;
    const tables = block.u8();
    packetCheck((entropy === 1 || entropy === 4) && block.u8() === 64);
    const count = block.u16(), size = block.u32();
    const quant = Array.from({ length: tables }, () => [...block.take(5)].flatMap(v => [v & 15, v >>> 4]));
    packetCheck(size === block.left);
    for (let t = 0; t < count; t++) {
      packetCheck(block.u16() === 0xcac3 && ++tiles <= Math.ceil(width / 64) * Math.ceil(height / 64));
      const tile = new Reader(block.take(block.u32() - 6));
      const indices = tile.take(3), x = tile.u16() * 64, y = tile.u16() * 64;
      packetCheck(x < width && y < height);
      const lengths = [tile.u16(), tile.u16(), tile.u16()];
      const [luma, cb, cr] = lengths.map((len, i) => plane(tile.take(len), quant[indices[i]], entropy === 4));
      packetCheck(!tile.left);
      // A tile can extend beyond the updated region. Preserve the other pixels.
      const mask = regions.length ? new Uint8Array(4096) : null;
      for (const [left, top, right, bottom] of regions) {
        if (left >= x + 64 || right <= x) continue;
        for (let j = Math.max(0, top - y); j < Math.min(64, bottom - y); j++) {
          mask.fill(1, j * 64 + Math.max(0, left - x), j * 64 + Math.min(64, right - x));
        }
      }
      for (let j = 0; j < 64 && y + j < height; j++) {
        for (let i = 0; i < 64 && x + i < width; i++) {
          const p = j * 64 + i;
          if (mask && !mask[p]) continue;
          const value = 128 + luma[p] / 32;
          const red = clamp(value + 1.402 * cr[p] / 32);
          const green = clamp(value - (0.344136 * cb[p] + 0.714136 * cr[p]) / 32);
          const blue = clamp(value + 1.772 * cb[p] / 32);
          pixels[(y + j) * width + x + i] = 0xff000000 | blue << 16 | green << 8 | red;
        }
      }
    }
    packetCheck(!block.left);
  }
  packetCheck(tiles);
}
