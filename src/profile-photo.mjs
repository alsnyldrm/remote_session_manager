import { tx } from '../renderer/static/js/language.js';
import { open } from 'node:fs/promises';
import { requireValue } from './errors.mjs';

export const PHOTO_LIMIT = 10 * 1024 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_FRAME = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

export function photoSize(bytes) {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG) && bytes.toString('ascii', 12, 16) === 'IHDR') {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 3 < bytes.length && bytes[at++] === 0xff) {
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (marker === 0xda || marker === 0xd9 || at + 2 > bytes.length) break;
    const segment = bytes.readUInt16BE(at);
    if (segment < 2 || at + segment > bytes.length) break;
    if (JPEG_FRAME.has(marker) && segment >= 8) return {
      width: bytes.readUInt16BE(at + 5), height: bytes.readUInt16BE(at + 3),
    };
    at += segment;
  }
  return null;
}

export function validatePhoto(bytes) {
  const dimensions = photoSize(bytes);
  requireValue(dimensions?.width && dimensions.height, tx('Geçerli bir PNG veya JPEG resmi seçin.'));
  requireValue(dimensions.width <= 8192 && dimensions.height <= 8192 && dimensions.width * dimensions.height <= 32_000_000,
    tx('Bu profil resminin çözünürlüğü çok yüksek.'));
  return bytes;
}

export async function readPhoto(file) {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    requireValue(size > 0 && size <= PHOTO_LIMIT, tx('Profil resmi en fazla 10 MB olmalıdır.'));
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
      requireValue(bytesRead > 0, tx('Profil resmi okunamadı.'));
      offset += bytesRead;
    }
    return validatePhoto(bytes);
  } finally { await handle.close(); }
}
