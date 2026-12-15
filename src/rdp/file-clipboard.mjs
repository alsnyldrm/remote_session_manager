import { tx } from '../../renderer/static/js/language.js';
import { le32 } from './wire.mjs';

const DESCRIPTOR = 592;
const NAME_OFFSET = 72;
const MAX_FILES = 1600;
const DIRECTORY = 0x10;
const FILE_SIZE = 0x40;
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *$/i;

export const FILE_CHUNK = 256 * 1024;
export const MAX_UPLOAD_CHUNK = 1024 * 1024;
export const MAX_FILE_GROUP = 4 + MAX_FILES * DESCRIPTOR;
export const CLIPBOARD_TEXT_LIMIT = 524288;

export function clipboardText(data) {
  if (data.length < 2 || data.length > (CLIPBOARD_TEXT_LIMIT + 1) * 2 || data.length % 2) return '';
  const text = data.toString('utf16le').split('\0', 1)[0];
  return text.length <= CLIPBOARD_TEXT_LIMIT ? text : '';
}

function relativeName(name) {
  return name.split('\\').every((part) => part && !/[\x00-\x1f<>:"/|?*]/.test(part)
    && !/[. ]$/.test(part) && !RESERVED.test(part.split('.', 1)[0]));
}

export function fileGroup(input) {
  if (input.length < 4) return null;
  const count = input.readUInt32LE(0);
  const length = 4 + count * DESCRIPTOR;
  if (!count || count > MAX_FILES || input.length < length || input.length - length > 4
      || !input.subarray(length).every((octet) => octet === 0)) return null;
  const descriptors = Buffer.from(input.subarray(0, length));
  const names = new Set();
  const files = [];
  for (let index = 0; index < count; index++) {
    const at = 4 + index * DESCRIPTOR;
    const flags = input.readUInt32LE(at);
    const attributes = input.readUInt32LE(at + 36);
    const directory = Boolean((flags & 4) && (attributes & DIRECTORY));
    const field = input.toString('utf16le', at + NAME_OFFSET, at + DESCRIPTOR);
    const end = field.indexOf('\0');
    if (end < 1) return null;
    const name = field.slice(0, end);
    const key = name.toUpperCase();
    if (!relativeName(name) || names.has(key) || ((flags & 4) && (attributes & 0x400))) return null;
    names.add(key);
    let size = directory ? 0 : null;
    if (!directory && (flags & FILE_SIZE)) {
      size = input.readUInt32LE(at + 64) * 0x100000000 + input.readUInt32LE(at + 68);
      if (!Number.isSafeInteger(size)) return null;
    }
    descriptors.writeUInt32LE(((flags & 0x38) | 4 | 0x4000 | 0x80000000 | (size === null || directory ? 0 : FILE_SIZE)) >>> 0, at);
    descriptors.fill(0, at + 4, at + 36);
    descriptors.writeUInt32LE(directory ? DIRECTORY : 0x80, at + 36);
    if (directory || size === null) descriptors.fill(0, at + 64, at + 72);
    descriptors.fill(0, at + NAME_OFFSET + end * 2, at + DESCRIPTOR);
    files.push({ directory, size });
  }
  return { descriptors, files };
}

export class LocalClipboardSource {
  constructor(bridge, notify) {
    Object.assign(this, { bridge, notify });
  }

  async poll() {
    const data = await this.bridge.call(0, Buffer.alloc(0));
    if (data.length < 4) return undefined;
    const status = data.readUInt32LE(0);
    if (status === 1 || status > 2) return undefined;
    if (status === 0 && data.length >= 8) {
      const id = data.readUInt32LE(4);
      if (!id) return null;
      if (id === 0xffffffff) {
        try {
          const text = clipboardText(data.subarray(8));
          return text ? { text } : null;
        } finally { data.fill(0); }
      }
      const group = fileGroup(data.subarray(8));
      if (group) return { id, ...group };
    }
    this.notify({ type: 'resource-warning', message: tx('Yerel panodaki dosya seçimi hazırlanamadı.') });
    return null;
  }

  async read(id, index, offset, length) {
    const data = await this.bridge.call(1, le32(id, index, offset >>> 0, Math.floor(offset / 0x100000000), length));
    if (data.length === length + 4 && data.readUInt32LE(0) === 0) return data.subarray(4);
    return null;
  }
}
