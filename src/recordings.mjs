import { tx } from '../renderer/static/js/language.js';
import { randomUUID } from 'node:crypto';
import { mkdir, open as openFile, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { open, seal } from './crypto.mjs';
import { requireValue, UserError } from './errors.mjs';
import { atomicWrite } from './store.mjs';

const MAGIC = Buffer.from('RSMREC\x01\n');
const JPEG_LIMIT = 1024 * 1024;
const MAX_FILE = 512 * 1024 * 1024;
const MAX_TIME = 3_600_000;
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const FILE = /^([0-9a-f-]{36})\.rsmrec$/;
const META_LIMIT = 16 * 1024;

function location(directory, uid, id) {
  requireValue(ID.test(uid) && ID.test(id), tx('Oturum kaydı bulunamadı.'), 404);
  return path.join(directory, uid, id + '.rsmrec');
}

function frameContext(uid, id, index) { return ['recording-v1', uid, id, index].join('/'); }
function metaContext(uid, id) { return ['recording-meta/v1', uid, id].join('/'); }

export async function recordingIndex(directory, uid, key) {
  if (!ID.test(uid)) return [];
  const folder = path.join(directory, uid);
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
  const records = [];
  for (const name of files) {
    const match = FILE.exec(name);
    if (!match || !files.has(name + '.meta')) continue;
    const id = match[1];
    const file = await openFile(path.join(folder, name + '.meta'), 'r').catch(() => null);
    if (!file) continue;
    let clear;
    try {
      const { size } = await file.stat();
      if (size <= 100 || size > META_LIMIT) continue;
      clear = open(key, metaContext(uid, id), await exactRead(file, Buffer.alloc(size)));
      const record = JSON.parse(clear.toString('utf8'));
      if (record.id === id && typeof record.title === 'string' && typeof record.at === 'string'
        && Number.isSafeInteger(record.frames) && Number.isSafeInteger(record.duration)) records.push(record);
    } catch { /* Ignore an incomplete or unmatched encrypted index. */ }
    finally { clear?.fill(0); await file.close(); }
  }
  return records;
}

export async function clearInterruptedRecordings(directory) {
  const owners = await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const owner of owners) {
    if (!owner.isDirectory() || !ID.test(owner.name)) continue;
    const folder = path.join(directory, owner.name);
    for (const name of await readdir(folder)) {
      const candidate = name.endsWith('.part') && FILE.exec(name.slice(0, -5));
      if (candidate && ID.test(candidate[1])) await rm(path.join(folder, name), { force: true });
    }
  }
}

export async function newRecording(directory, uid, key, title) {
  const id = randomUUID();
  const target = location(directory, uid, id);
  const part = target + '.part';
  await mkdir(path.dirname(part), { recursive: true, mode: 0o700 });
  const file = await openFile(part, 'wx', 0o600);
  try { await file.writeFile(MAGIC); }
  catch (error) {
    await file.close();
    await rm(part, { force: true });
    throw error;
  }
  return new Writer(file, target, part, uid, id, key, title);
}

class Writer {
  constructor(file, target, part, uid, id, key, title) {
    this.file = file;
    this.target = target;
    this.part = part;
    this.uid = uid;
    this.id = id;
    this.title = title;
    this.key = Buffer.from(key);
    this.started = Date.now();
    this.index = 0;
    this.size = MAGIC.length;
    this.pending = null;
    this.ended = false;
    this.error = null;
  }

  async append(payload) {
    const envelope = seal(this.key, frameContext(this.uid, this.id, this.index), payload);
    const measure = Buffer.alloc(4);
    measure.writeUInt32BE(envelope.length);
    await this.file.writeFile(Buffer.concat([measure, envelope]));
    this.index++;
    this.size += measure.length + envelope.length;
  }

  push(jpeg) {
    const elapsed = Math.max(0, Date.now() - this.started);
    if (this.error || elapsed >= MAX_TIME || this.size + jpeg.length + 220 > MAX_FILE) return false;
    if (this.ended || this.pending || jpeg.length < 4 || jpeg.length > JPEG_LIMIT) return true;
    const plain = Buffer.alloc(5 + jpeg.length);
    plain[0] = 1;
    plain.writeUInt32BE(elapsed, 1);
    jpeg.copy(plain, 5);
    this.pending = this.append(plain).catch((error) => { this.error = error; }).finally(() => {
      plain.fill(0);
      this.pending = null;
    });
    return true;
  }

  stop() {
    if (this.ended) return this.result;
    this.ended = true;
    this.result = this.finish();
    return this.result;
  }

  async finish() {
    try {
      await this.pending;
      if (this.error) throw this.error;
      if (!this.index) return null;
      const frames = this.index;
      const duration = Math.min(MAX_TIME, Math.max(0, Date.now() - this.started));
      const footer = Buffer.alloc(9);
      footer.writeUInt32BE(frames, 1);
      footer.writeUInt32BE(duration, 5);
      await this.append(footer);
      await this.file.sync();
      await this.file.close();
      const record = { id: this.id, title: this.title, at: new Date(this.started).toISOString(), frames, duration };
      const meta = Buffer.from(JSON.stringify(record), 'utf8');
      try { await atomicWrite(this.target + '.meta', seal(this.key, metaContext(this.uid, this.id), meta)); }
      finally { meta.fill(0); }
      try { await rename(this.part, this.target); }
      catch (error) { await rm(this.target + '.meta', { force: true }); throw error; }
      return record;
    } finally {
      this.key.fill(0);
      await this.file.close().catch(() => {});
      await rm(this.part, { force: true });
    }
  }
}

async function exactRead(file, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null);
    if (!bytesRead) throw new UserError(400, tx('Oturum kaydı eksik veya hasarlı.'));
    offset += bytesRead;
  }
  return bytes;
}

export async function playback(directory, uid, id, key) {
  let file;
  try { file = await openFile(location(directory, uid, id), 'r'); }
  catch { throw new UserError(404, tx('Oturum kaydı açılamadı.')); }
  try {
    const size = (await file.stat()).size;
    requireValue(size > MAGIC.length && size <= MAX_FILE && MAGIC.equals(await exactRead(file, Buffer.alloc(MAGIC.length))),
      tx('Oturum kaydı biçimi geçersiz.'));
    return new Reader(file, uid, id, key, size);
  } catch (error) { await file.close(); throw error; }
}

class Reader {
  constructor(file, uid, id, key, size) {
    this.file = file;
    this.uid = uid;
    this.id = id;
    this.key = Buffer.from(key);
    this.size = size;
    this.index = 0;
    this.offset = MAGIC.length;
    this.previous = 0;
    this.busy = false;
    this.closed = false;
  }

  async next() {
    requireValue(!this.closed && !this.busy, tx('Kayıt oynatımı sona erdi.'));
    this.busy = true;
    try {
      const length = (await exactRead(this.file, Buffer.alloc(4))).readUInt32BE();
      this.offset += 4 + length;
      requireValue(length >= 101 && length <= JPEG_LIMIT + 128 && this.offset <= this.size, tx('Oturum kaydı hasarlı.'));
      const payload = open(this.key, frameContext(this.uid, this.id, this.index), await exactRead(this.file, Buffer.alloc(length)));
      if (payload[0] === 0) {
        requireValue(payload.length === 9 && this.offset === this.size && payload.readUInt32BE(1) === this.index,
          tx('Oturum kaydı sona ermeden kesilmiş.'));
        await this.close();
        return { ended: true };
      }
      requireValue(payload[0] === 1 && payload.length > 9 && payload[5] === 0xff && payload[6] === 0xd8, tx('Oturum kaydı çerçevesi geçersiz.'));
      this.index++;
      const now = payload.readUInt32BE(1);
      const wait = Math.max(0, now - this.previous);
      this.previous = now;
      return { wait, jpeg: payload.subarray(5) };
    } catch (error) { await this.close(); throw error; }
    finally { this.busy = false; }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.key.fill(0);
    await this.file.close().catch(() => {});
  }
}

export async function deleteRecording(directory, uid, id) {
  const file = location(directory, uid, id);
  await rm(file + '.meta', { force: true });
  await rm(file, { force: true });
}
