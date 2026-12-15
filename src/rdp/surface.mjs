import { tx } from '../../renderer/static/js/language.js';
import { Reader, packetCheck } from './wire.mjs';
import { validateSize } from './protocol.mjs';

// MS-RDPNSC 2.2.2 and 3.1.8.4. The last four bytes of an RLE plane are literals.
function plane(data, size) {
  if (!data.length) return Buffer.alloc(size, 255);
  if (data.length >= size) return data.subarray(0, size);
  const reader = new Reader(data);
  const output = Buffer.alloc(size);
  let offset = 0;
  while (size - offset > 4) {
    const value = reader.u8();
    if (size - offset === 5 || reader.bytes[reader.offset] !== value) {
      output[offset++] = value;
    } else {
      reader.u8();
      const length = reader.u8();
      const count = length === 255 ? reader.u32() : length + 2;
      packetCheck(count > 0 && count <= size - offset - 4, tx('NSCodec düzlemindeki tekrar uzunluğu geçersiz.'));
      output.fill(value, offset, offset + count);
      offset += count;
    }
  }
  reader.take(size - offset).copy(output, offset);
  packetCheck(reader.left === 0);
  return output;
}

const clamp = (value) => Math.min(255, Math.max(0, value));

export function nsCodec(data, width, height) {
  validateSize(width, height);
  const reader = new Reader(data);
  const lengths = [reader.u32(), reader.u32(), reader.u32(), reader.u32()];
  const colorLoss = reader.u8(), subsampling = reader.u8();
  reader.take(2);
  packetCheck(colorLoss >= 1 && colorLoss <= 7 && subsampling <= 1, tx('NSCodec renk ayarları geçersiz.'));
  const stride = subsampling ? (width + 7) & ~7 : width;
  const chromaSize = subsampling ? (stride / 2) * Math.ceil(height / 2) : width * height;
  const sizes = [stride * height, chromaSize, chromaSize, width * height];
  const [luma, orange, green] = lengths.map((length, index) => plane(reader.take(length), sizes[index]));
  packetCheck(reader.left === 0);
  const pixels = Buffer.alloc(width * height * 4);
  const shift = colorLoss - 1;
  // Both raw surface bits and NSCodec scan lines are bottom-up on the wire.
  for (let y = 0; y < height; y++) {
    let target = (height - 1 - y) * width * 4;
    for (let x = 0; x < width; x++, target += 4) {
      const position = y * width + x;
      const chroma = subsampling ? (y >>> 1) * (stride / 2) + (x >>> 1) : position;
      const co = (orange[chroma] << (shift + 24)) >> 24;
      const cg = (green[chroma] << (shift + 24)) >> 24;
      const value = luma[y * stride + x];
      pixels[target] = clamp(value + co - cg);
      pixels[target + 1] = clamp(value + cg);
      pixels[target + 2] = clamp(value - co - cg);
      // The primary desktop is opaque, just like the legacy bitmap path.
      pixels[target + 3] = 255;
    }
  }
  return { pixels, colorLoss, subsampling };
}

// MS-RDPBCGR 2.2.9.2. Surface bits use exclusive right/bottom coordinates.
export function surfaceCommands(data, desktop, settings) {
  packetCheck(settings?.surfaceFlags, tx('Sunucu müzakere edilmemiş RDP yüzey güncellemeleri gönderdi.'));
  const reader = new Reader(data);
  let decoded = 0;
  while (reader.left) {
    const type = reader.u16();
    if (type === 4) {
      packetCheck(reader.u16() <= 1);
      reader.u32(); // Frame markers do not require an acknowledgement unless negotiated.
      continue;
    }
    packetCheck(type === 1 || type === 6, tx('RDP yüzey komutu desteklenmiyor.'));
    const x = reader.u16(), y = reader.u16(), right = reader.u16(), bottom = reader.u16();
    const bpp = reader.u8(), flags = reader.u8();
    reader.u8();
    const codec = reader.u8(), width = reader.u16(), height = reader.u16(), length = reader.u32();
    validateSize(width, height);
    decoded += width * height;
    packetCheck([8, 15, 16, 24, 32].includes(bpp) && (flags & ~1) === 0 && decoded <= 4096 * 4096
      && x < right && y < bottom && right <= desktop.width && bottom <= desktop.height
      && right - x <= width && bottom - y <= height, tx('RDP yüzey bitmap boyutu veya biçimi geçersiz.'));
    if (flags & 1) reader.take(24);
    const bitmap = reader.take(length);
    if (codec === 0) {
      desktop.paint(bitmap, x, y, width, height, right - x, bottom - y, bpp, false, width * Math.ceil(bpp / 8));
      desktop.graphicsCodec = 'surface-raw';
      desktop.colorLoss = 0;
      desktop.chromaSubsampling = false;
    } else {
      packetCheck(settings.nsCodec && codec === 1 && bpp === 32, tx('Sunucu müzakere edilmemiş bir RDP yüzey kodlayıcısı kullandı.'));
      const image = nsCodec(bitmap, width, height);
      for (let row = 0; row < bottom - y; row++) {
        const source = row * width * 4;
        image.pixels.copy(desktop.pixels, ((y + row) * desktop.width + x) * 4, source, source + (right - x) * 4);
      }
      desktop.markDirty([x, y, right, bottom]);
      desktop.painted = true;
      desktop.graphicsCodec = 'surface-nscodec';
      desktop.colorLoss = image.colorLoss;
      desktop.chromaSubsampling = Boolean(image.subsampling);
    }
    desktop.bitmapDepth = codec === 0 ? bpp : 32;
  }
}
