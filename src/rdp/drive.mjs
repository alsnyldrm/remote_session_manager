import fs from 'node:fs';
import path from 'node:path';
import { Reader, RdpError, bytes, concat, le32 } from './wire.mjs';

const STATUS = {
  EACCES: 0xc0000022, EPERM: 0xc0000022, ENOENT: 0xc0000034, EEXIST: 0xc0000035,
  EBADF: 0xc0000008, EINVAL: 0xc000000d, ENOTDIR: 0xc0000103, EISDIR: 0xc00000ba,
  ENOTEMPTY: 0xc0000101, ENOSPC: 0xc000007f, EBUSY: 0xc0000043, ENOTSUP: 0xc00000bb,
  ENOTMORE: 0x80000006,
};
const MAX_IO = 1024 * 1024;
const DOS_DEVICE = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:\.|$)/i;
const BAD_NAME = /[<>:"/\\|?*\u0000-\u001f]|[. ]$/u;
const FILETIME_EPOCH = 116444736000000000n;
const FILESYSTEM = Buffer.from('RSM', 'utf16le');
const LABEL = Buffer.from('Aktarim', 'utf16le');
const CREATE = 0, CLOSE = 2, READ = 3, WRITE = 4, QUERY_INFO = 5, SET_INFO = 6, FLUSH = 9,
  QUERY_VOLUME = 10, DIRECTORY = 12, DEVICE_CONTROL = 14;
export const DRIVE_ID = 2;

function check(ok, code = 'EINVAL') {
  if (!ok) throw Object.assign(new Error(code), { code });
}

function u64(value) {
  const data = Buffer.alloc(8);
  data.writeBigUInt64LE(BigInt(value));
  return data;
}

function readOffset(reader) {
  const value = Number(reader.take(8).readBigUInt64LE());
  check(Number.isSafeInteger(value));
  return value;
}

const nil = le32(0);
const sized = (data) => concat(le32(data.length), data);
const attributes = (info) => info.isDirectory() ? 0x10 : 0x80;
const fileTime = (ms) => u64(FILETIME_EPOCH + BigInt(Math.trunc(ms)) * 10_000n);
const times = (stat) => concat(fileTime(stat.birthtimeMs), fileTime(stat.atimeMs), fileTime(stat.mtimeMs), fileTime(stat.ctimeMs));
const fileSize = (info) => info.isDirectory() ? 0 : info.size;
const allocation = (info) => Math.ceil(fileSize(info) / 4096) * 4096;
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

function unicode(data) {
  check(data.length <= 32768 && data.length % 2 === 0);
  const text = data.toString('utf16le').replace(/\0$/, '');
  check(!text.includes('\0'));
  return text;
}

function validName(name) {
  return name.length > 0 && name.length <= 255 && !BAD_NAME.test(name) && !DOS_DEVICE.test(name);
}

function afterCreateFailure(major) {
  if (major === CREATE || major === WRITE || major === DIRECTORY) return Buffer.alloc(5);
  return nil;
}

// An RDPDR drive tied to the user-selected directory for one authenticated session.
export class DriveDevice {
  constructor(root, allowed) {
    this.root = fs.realpathSync.native(root);
    check(path.relative(root, this.root) === '', 'EACCES');
    this.rootInfo = fs.lstatSync(this.root);
    check(this.rootInfo.isDirectory() && this.root !== path.parse(this.root).root, 'EACCES');
    this.allowed = allowed;
    this.handles = new Map();
    this.nextId = 0;
  }

  announcement(version) {
    const name = Buffer.alloc(8);
    name.write('Aktarim');
    const detail = version === 2 ? Buffer.from('Aktarim\0', 'utf16le') : Buffer.alloc(0);
    return concat(le32(8, DRIVE_ID), name, sized(detail));
  }

  #verify(file, permitsMissing = false) {
    const relative = path.relative(this.root, file);
    check(!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative), 'EACCES');
    check(sameFile(this.rootInfo, fs.lstatSync(this.root)), 'EACCES');
    let candidate = this.root;
    const parts = relative ? relative.split(path.sep) : [];
    for (let i = 0; i < parts.length; i++) {
      candidate = path.join(candidate, parts[i]);
      const info = fs.lstatSync(candidate, { throwIfNoEntry: false });
      if (!info && i === parts.length - 1 && permitsMissing) return null;
      check(info, 'ENOENT');
      check(info.isDirectory() || (i === parts.length - 1 && info.isFile() && info.nlink === 1), 'EACCES');
      const resolved = path.relative(this.root, fs.realpathSync.native(candidate));
      check(!path.isAbsolute(resolved) && resolved !== '..' && !resolved.startsWith('..' + path.sep), 'EACCES');
      if (i === parts.length - 1) return info;
    }
    return this.rootInfo;
  }

  #resolve(remoteName) {
    check(!remoteName.startsWith('\\\\') && !remoteName.includes('/'), 'EACCES');
    const name = remoteName.replace(/^\\|\\$/g, '');
    const parts = name ? name.split('\\') : [];
    check(parts.every(validName), 'EACCES');
    return path.join(this.root, ...parts);
  }

  #create(reader) {
    check(this.handles.size < 256, 'EBUSY');
    const access = reader.u32();
    reader.take(16); // Allocation size, attributes and shared-access flags.
    const disposition = reader.u32(), options = reader.u32();
    const file = this.#resolve(unicode(reader.take(reader.u32())));
    check(disposition <= 5 && reader.left === 0);
    const before = this.#verify(file, true);
    const requireDirectory = Boolean(options & 1);
    const directory = before?.isDirectory() ?? requireDirectory;
    const create = !before && [0, 2, 3, 5].includes(disposition);
    const overwrite = Boolean(before) && [0, 4, 5].includes(disposition);
    check(!before || disposition !== 2, 'EEXIST');
    check(before || create, 'ENOENT');
    check(!requireDirectory || directory, 'ENOTDIR');
    check(!(options & 0x40) || !directory, 'EISDIR');
    check(!directory || !overwrite, 'EISDIR');
    const read = Boolean(access & 0x90000001);
    const write = Boolean(access & 0x50000006);
    const mayDelete = Boolean(access & 0x10010000) && file !== this.root;
    const writeAttributes = Boolean(access & 0x50000100) && file !== this.root;
    check(!(options & 0x1000) || mayDelete, 'EACCES');
    if (directory && create) fs.mkdirSync(file);
    let fd = null;
    try {
      const { O_RDONLY, O_WRONLY, O_RDWR, O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
      if (!directory) {
        check(!overwrite || write, 'EACCES');
        const mode = write ? (read ? O_RDWR : O_WRONLY) : O_RDONLY;
        fd = fs.openSync(file, mode | (create ? O_CREAT | O_EXCL : 0) | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0), 0o600);
      }
      const info = this.#verify(file);
      check(directory || (info.isFile() && sameFile(info, fs.fstatSync(fd))), 'EACCES');
      if (overwrite) fs.ftruncateSync(fd, 0);
      const id = ++this.nextId;
      this.handles.set(id, { file, info, fd, read, write, mayDelete, writeAttributes, directory, delete: Boolean(options & 0x1000) });
      return concat(le32(id), bytes(create ? 2 : overwrite ? 3 : 1));
    } catch (error) {
      if (fd !== null) fs.closeSync(fd);
      throw error;
    }
  }

  #finish(handle) {
    try { handle.list?.closeSync(); }
    finally { if (handle.fd !== null) fs.closeSync(handle.fd); }
  }

  #info(handle) {
    const current = this.#verify(handle.file);
    check(sameFile(handle.info, current), 'EACCES');
    return current;
  }

  #queryInfo(handle, reader) {
    const kind = reader.u32();
    const stat = this.#info(handle);
    if (kind === 4) return sized(concat(times(stat), le32(attributes(stat))));
    if (kind === 5) return sized(concat(u64(allocation(stat)), u64(fileSize(stat)), le32(stat.nlink),
      bytes(handle.delete ? 1 : 0, handle.directory ? 1 : 0)));
    if (kind === 35) return sized(le32(attributes(stat), 0));
    check(false, 'ENOTSUP');
  }

  #setInfo(handle, reader) {
    const kind = reader.u32(), length = reader.u32();
    reader.take(24);
    const data = new Reader(reader.take(length));
    const stat = this.#info(handle);
    if (kind === 4) {
      check(handle.writeAttributes, 'EACCES');
      data.take(8);
      const previousTime = (ms) => {
        const input = data.take(8).readBigInt64LE();
        if (input === 0n || input === -1n) return ms / 1000;
        return Number((input - FILETIME_EPOCH) / 10_000n) / 1000;
      };
      const access = previousTime(stat.atimeMs), modified = previousTime(stat.mtimeMs);
      if (handle.fd === null) fs.utimesSync(handle.file, access, modified);
      else fs.futimesSync(handle.fd, access, modified);
    } else if (kind === 19 || kind === 20) {
      check(handle.write && handle.fd !== null, 'EACCES');
      const size = readOffset(data);
      if (kind === 20 || size < stat.size) fs.ftruncateSync(handle.fd, size);
    } else if (kind === 13) {
      check(handle.mayDelete, 'EACCES');
      handle.delete = length === 0 || data.u8() !== 0;
    } else if (kind === 10) {
      const replace = data.u8();
      check(handle.mayDelete && data.u8() === 0, 'EACCES');
      const destination = this.#resolve(unicode(data.take(data.u32())));
      check(destination !== this.root, 'EACCES');
      check(!this.#verify(destination, true) || replace, 'EEXIST');
      const source = handle.file;
      fs.renameSync(source, destination);
      for (const open of this.handles.values()) {
        if (open.file === source) open.file = destination;
        else if (open.file.startsWith(source + path.sep)) open.file = path.join(destination, path.relative(source, open.file));
      }
    } else check(false, 'ENOTSUP');
    return le32(length);
  }

  #volume(kind) {
    this.#verify(this.root);
    if (kind === 1) return sized(concat(fileTime(this.rootInfo.birthtimeMs), le32(0x52534d, LABEL.length), bytes(0), LABEL));
    if (kind === 4) return sized(le32(7, 0));
    if (kind === 5) return sized(concat(le32(6, 255, FILESYSTEM.length), FILESYSTEM));
    if (kind === 3 || kind === 7) {
      const stats = fs.statfsSync(this.root, { bigint: true });
      const free = u64(stats.bavail);
      return sized(concat(u64(stats.blocks), free, kind === 7 ? free : Buffer.alloc(0), le32(1, Number(stats.bsize))));
    }
    check(false, 'ENOTSUP');
  }

  #directory(handle, reader) {
    check(handle.directory, 'ENOTDIR');
    const kind = reader.u32(), initial = reader.u8(), length = reader.u32();
    reader.take(23);
    const search = unicode(reader.take(length)).split('\\').at(-1) || '*';
    check([1, 2, 3, 12].includes(kind), 'ENOTSUP');
    this.#info(handle);
    if (initial) {
      handle.list?.closeSync();
      handle.list = fs.opendirSync(handle.file);
      const pattern = (search === '*.*' ? '*' : search).replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*').replace(/\?/g, '.');
      handle.search = new RegExp('^' + pattern + '$', 'iu');
    }
    while (handle.list) {
      const entry = handle.list.readSync();
      if (!entry) {
        handle.list.closeSync();
        handle.list = null;
        break;
      }
      if (!validName(entry.name) || !handle.search.test(entry.name)) continue;
      let stat;
      try { stat = this.#verify(path.join(handle.file, entry.name)); }
      catch (error) {
        if (error.code === 'EACCES' || error.code === 'ENOENT') continue;
        throw error;
      }
      const name = Buffer.from(entry.name, 'utf16le');
      const header = le32(0, 0);
      if (kind === 12) return sized(concat(header, sized(name)));
      const extra = kind === 3 ? Buffer.alloc(29) : kind === 2 ? Buffer.alloc(4) : Buffer.alloc(0);
      return sized(concat(header, times(stat), u64(fileSize(stat)), u64(allocation(stat)), le32(attributes(stat), name.length), extra, name));
    }
    check(false, 'ENOTMORE');
  }

  request(fileId, major, minor, reader) {
    try {
      check(this.allowed(), 'EACCES');
      if (major === CREATE) return [0, this.#create(reader)];
      const handle = this.handles.get(fileId);
      check(handle, 'EBADF');
      if (major === CLOSE) {
        this.handles.delete(fileId);
        this.#finish(handle);
        if (handle.delete) {
          this.#info(handle);
          if (handle.directory) fs.rmdirSync(handle.file);
          else fs.unlinkSync(handle.file);
        }
        return [0, nil];
      }
      if (major === READ || major === WRITE) {
        check(handle.fd !== null && (major === READ ? handle.read : handle.write), 'EACCES');
        check(fs.fstatSync(handle.fd).nlink === 1, 'EACCES');
        const length = reader.u32(), offset = readOffset(reader);
        check(length <= MAX_IO && Number.isSafeInteger(offset + length));
        if (major === READ) {
          const data = Buffer.alloc(length);
          return [0, sized(data.subarray(0, fs.readSync(handle.fd, data, 0, length, offset)))];
        }
        reader.take(20);
        const data = reader.take(length);
        let written = 0;
        while (written < length) {
          const count = fs.writeSync(handle.fd, data, written, length - written, offset + written);
          check(count > 0, 'ENOSPC');
          written += count;
        }
        return [0, concat(le32(written), bytes(0))];
      }
      if (major === QUERY_INFO) return [0, this.#queryInfo(handle, reader)];
      if (major === SET_INFO) return [0, this.#setInfo(handle, reader)];
      if (major === QUERY_VOLUME) return [0, this.#volume(reader.u32())];
      if (major === DIRECTORY && minor === 1) return [0, this.#directory(handle, reader)];
      if (major === FLUSH && handle.fd !== null) { fs.fsyncSync(handle.fd); return [0, nil]; }
      if (major === DEVICE_CONTROL) return [STATUS.ENOTSUP, nil];
      return [STATUS.ENOTSUP, afterCreateFailure(major)];
    } catch (error) {
      const status = error instanceof RdpError ? STATUS.EINVAL : STATUS[error.code] ?? 0xc0000001;
      return [status, afterCreateFailure(major)];
    }
  }

  close() {
    for (const handle of this.handles.values()) {
      try { this.#finish(handle); } catch { /* Release the remaining handles. */ }
    }
    this.handles.clear();
  }
}
