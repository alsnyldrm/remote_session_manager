import { tx } from '../renderer/static/js/language.js';
import { constants } from 'node:fs';
import { appendFile, copyFile, lstat, mkdir, open as openFile, readdir, realpath, rename, rm, rmdir, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { checkVaultPassword, configPasswordKey, open, seal } from './crypto.mjs';
import { requireValue, UserError } from './errors.mjs';

const FORMAT = Buffer.from('RSMCFG\x01');
const CONTEXT = 'portable-workspace/v1';
export const CONFIG_SALT_BYTES = 32;
const HEADER_BYTES = FORMAT.length + CONFIG_SALT_BYTES;
const MAX_AUDIT = 1024 * 1024;
const WORKSPACE = 'workspace.rsmcfg';
const CONFIG = 'Config';
const ARCHIVES = 'Config Archive';
const AUDIT = 'Audit';
const LOGS = 'Logs';
const RECORDINGS = 'Recordings';
const OWNER = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ARCHIVE = /^workspace-backup-(?:(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z)-)?[0-9a-f-]{36}\.rsmcfg$/;
const RECORDING = /^[0-9a-f-]{36}\.rsmrec(?:\.meta)?$/;
const MIGRATION = '.documents-migration-v1';
const MIGRATION_PENDING = '.documents-migration-v1.pending';
const LOCK_REASONS = new Set(['manual', 'timeout', 'screen', 'suspend', 'process', 'exit', 'vault_reset']);
export const MAX_CONFIG_BYTES = 64 * 1024 * 1024;

export async function readBounded(file, limit) {
  const handle = await openFile(file, 'r');
  try {
    const info = await handle.stat();
    requireValue(info.isFile() && info.size <= limit, tx('Yerel veri dosyası geçersiz veya boyut sınırını aşıyor.'));
    const output = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < output.length) {
      const { bytesRead } = await handle.read(output, offset, output.length - offset, offset);
      requireValue(bytesRead, tx('Yerel veri dosyası okunurken değişti.'));
      offset += bytesRead;
    }
    requireValue((await handle.stat()).size === info.size, tx('Yerel veri dosyası okunurken değişti.'));
    return output;
  } finally { await handle.close(); }
}

export async function atomicWrite(file, bytes, beforeCommit) {
  const temporary = file + '.' + randomUUID() + '.part';
  try {
    const handle = await openFile(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally { await handle.close(); }
    beforeCommit?.();
    await rename(temporary, file);
  } finally { await rm(temporary, { force: true }); }
}

export function encodeConfig(doc, fileKey, salt, key, transfer) {
  const bytes = Buffer.from(JSON.stringify({ doc, dataKey: key.toString('base64'), transfer }), 'utf8');
  try {
    requireValue(bytes.length <= MAX_CONFIG_BYTES - 1024, tx('Yerel çalışma alanı sınırı aşıldı.'));
    return Buffer.concat([FORMAT, salt, seal(fileKey, CONTEXT, bytes)]);
  } finally { bytes.fill(0); }
}

async function fileExists(file) {
  try { return (await stat(file)).isFile(); }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function directoryEntries(directory) {
  try { return await readdir(directory, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function copyOnce(source, destination) {
  try { await copyFile(source, destination, constants.COPYFILE_EXCL); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

async function latestArchive(directory) {
  const candidates = [];
  for (const entry of await directoryEntries(directory)) {
    const match = ARCHIVE.exec(entry.name);
    if (!entry.isFile() || !match) continue;
    const file = path.join(directory, entry.name);
    const info = await stat(file).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!info || info.size < HEADER_BYTES + 100 || info.size > MAX_CONFIG_BYTES) continue;
    const timestamp = match[1] && Date.parse(match[1].replace(/T(\d{2})-(\d{2})-/, 'T$1:$2:'));
    candidates.push({ file, date: Number.isFinite(timestamp) ? timestamp : info.mtimeMs });
  }
  candidates.sort((a, b) => b.date - a.date || b.file.localeCompare(a.file));
  return candidates[0]?.file ?? null;
}

async function migrateDocuments(previous, directory) {
  const marker = path.join(directory, MIGRATION);
  if (await fileExists(marker)) return;
  const pending = path.join(directory, MIGRATION_PENDING);
  if (!await fileExists(path.join(directory, WORKSPACE)) && !await fileExists(path.join(directory, CONFIG, WORKSPACE))
      && (await fileExists(pending) || (!await latestArchive(directory) && !await latestArchive(path.join(directory, ARCHIVES))))) {
    await atomicWrite(pending, '1\n');
    const allowed = new Set(['workspace.rsm', 'device.rsm', 'audit.log', 'audit.log.1']);
    const entries = await directoryEntries(previous);
    for (const entry of entries) {
      if (entry.isFile() && (allowed.has(entry.name) || ARCHIVE.test(entry.name))) {
        await copyOnce(path.join(previous, entry.name), path.join(directory, entry.name));
      }
    }
    const recordings = path.join(previous, 'recordings');
    for (const owner of await directoryEntries(recordings)) {
      if (!owner.isDirectory() || !OWNER.test(owner.name)) continue;
      const target = path.join(directory, 'recordings', owner.name);
      await mkdir(target, { mode: 0o700, recursive: true });
      for (const entry of await directoryEntries(path.join(recordings, owner.name))) {
        if (entry.isFile() && RECORDING.test(entry.name)) {
          await copyOnce(path.join(recordings, owner.name, entry.name), path.join(target, entry.name));
        }
      }
    }
    // Publish the active vault only after the companion files are available in Documents.
    if (entries.some((entry) => entry.isFile() && entry.name === WORKSPACE)) {
      await copyOnce(path.join(previous, WORKSPACE), path.join(directory, WORKSPACE));
    }
  }
  await atomicWrite(marker, '1\n');
  await rm(pending, { force: true });
}

function archiveName(date = new Date()) {
  return 'workspace-backup-' + date.toISOString().replaceAll(':', '-') + '-' + randomUUID() + '.rsmcfg';
}

async function moveLocalFile(source, target, conflict) {
  const exists = await lstat(target).then(() => true, (error) => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
  await rename(source, exists ? conflict(await stat(source)) : target);
}

const alternateName = (file) => {
  const { dir, name, ext } = path.parse(file);
  return path.join(dir, name + '-' + randomUUID() + ext);
};

async function mergeLocalDirectory(source, target) {
  const entries = await directoryEntries(source);
  for (const entry of entries) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      await mkdir(to, { mode: 0o700, recursive: true });
      await mergeLocalDirectory(from, to);
    } else if (entry.isFile()) await moveLocalFile(from, to, () => alternateName(to));
  }
  try { await rmdir(source); }
  catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
}

async function arrangeDocuments(directory) {
  const dirs = Object.fromEntries([CONFIG, ARCHIVES, AUDIT, LOGS].map((name) => [name, path.join(directory, name)]));
  const entries = await directoryEntries(directory);
  const oldLogs = path.join(directory, '.logs-layout-migration');
  if (entries.some((entry) => entry.isDirectory() && entry.name === 'logs')) {
    // Use an intermediate name for a case-only rename on Windows.
    const legacy = path.join(directory, 'logs');
    if (entries.some((entry) => entry.name === '.logs-layout-migration')) {
      await mergeLocalDirectory(legacy, oldLogs);
    } else await rename(legacy, oldLogs);
  }
  for (const folder of Object.values(dirs)) await mkdir(folder, { mode: 0o700, recursive: true });
  await mergeLocalDirectory(oldLogs, dirs[LOGS]);
  const recordings = path.join(dirs[LOGS], RECORDINGS);
  await mkdir(recordings, { mode: 0o700, recursive: true });
  await mergeLocalDirectory(path.join(directory, 'recordings'), recordings);
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const from = path.join(directory, entry.name);
    if (entry.name === WORKSPACE || ARCHIVE.test(entry.name)) {
      const to = path.join(entry.name === WORKSPACE ? dirs[CONFIG] : dirs[ARCHIVES], entry.name);
      await moveLocalFile(from, to, (info) => path.join(dirs[ARCHIVES], archiveName(info.mtime)));
    } else if (['audit.log', 'audit.log.1', 'workspace.rsm', 'device.rsm'].includes(entry.name)) {
      const isAudit = entry.name.startsWith('audit.');
      const to = path.join(isAudit ? dirs[AUDIT] : dirs[ARCHIVES], entry.name);
      await moveLocalFile(from, to, () => alternateName(to));
    }
  }
}

export class FileStore {
  constructor(directory, hasWorkspace, hasLegacy, recovery) {
    this.directory = directory;
    this.hasWorkspace = hasWorkspace;
    this.hasLegacy = hasLegacy;
    this.recovery = recovery;
    this.auditQueue = Promise.resolve();
    this.auditPath = path.join(directory, AUDIT, 'audit.log');
    this.workspace = path.join(directory, CONFIG, WORKSPACE);
    this.archivesDirectory = path.join(directory, ARCHIVES);
    this.logsDirectory = path.join(directory, LOGS);
    this.recordingsDirectory = path.join(this.logsDirectory, RECORDINGS);
  }

  static async initialize(directory, previousDirectory) {
    await mkdir(directory, { mode: 0o700, recursive: true });
    if (previousDirectory && path.resolve(previousDirectory) !== path.resolve(directory)) {
      await migrateDocuments(previousDirectory, directory);
    }
    await arrangeDocuments(directory);
    const [hasWorkspace, hasLegacy, recovery] = await Promise.all([
      fileExists(path.join(directory, CONFIG, WORKSPACE)), fileExists(path.join(directory, ARCHIVES, 'workspace.rsm')),
      latestArchive(path.join(directory, ARCHIVES)),
    ]);
    return new FileStore(directory, hasWorkspace, hasLegacy, recovery);
  }

  readConfig() { return readBounded(this.workspace, MAX_CONFIG_BYTES); }

  async unlock(password, config) {
    requireValue(checkVaultPassword(password), tx('Kasa şifresini girin.'));
    const bytes = config ?? await this.readConfig();
    requireValue(bytes.length <= MAX_CONFIG_BYTES && bytes.length >= HEADER_BYTES + 100
      && bytes.subarray(0, FORMAT.length).equals(FORMAT), tx('Taşınabilir çalışma alanı dosyası geçersiz.'));
    const salt = Buffer.from(bytes.subarray(FORMAT.length, HEADER_BYTES));
    const fileKey = await configPasswordKey(password, salt);
    let clear;
    try {
      try { clear = open(fileKey, CONTEXT, bytes.subarray(HEADER_BYTES)); }
      catch { throw new UserError(403, tx('Kasa şifresi hatalı veya dosya hasarlı.')); }
      let payload;
      try { payload = JSON.parse(clear.toString('utf8')); }
      catch { throw new UserError(400, tx('Çalışma alanı içeriği geçersiz.')); }
      const { doc, dataKey, transfer } = payload ?? {};
      requireValue(doc?.format === 3 && typeof doc.profile?.id === 'string' && doc.profile.prefs
        && ['folders', 'connections', 'credentials', 'recordings'].every((name) => Array.isArray(doc.space?.[name]))
        && typeof dataKey === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(dataKey), tx('Çalışma alanı içeriği geçersiz.'));
      requireValue(transfer === undefined || (typeof transfer?.settings === 'boolean' && typeof transfer.avatar === 'boolean'),
        tx('Aktarım kapsamı geçersiz.'));
      return { doc, salt, fileKey, key: Buffer.from(dataKey, 'base64'), transfer };
    } catch (error) {
      fileKey.fill(0);
      throw error;
    } finally { clear?.fill(0); }
  }

  backupPath() {
    return path.join(this.archivesDirectory, archiveName());
  }

  async importConfig(bytes, beforeCommit) {
    beforeCommit?.();
    if (this.hasWorkspace) {
      const archive = this.backupPath();
      await copyFile(this.workspace, archive, constants.COPYFILE_EXCL);
      this.recovery = archive;
    }
    await atomicWrite(this.workspace, bytes, beforeCommit);
    this.hasWorkspace = true;
  }

  async writeExport(file, bytes, beforeCommit) {
    const [directory, parent] = await Promise.all([realpath(this.directory), realpath(path.dirname(file))]);
    const relative = path.relative(directory, parent);
    requireValue(relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative),
      tx('Dışa aktarım için kasa klasörünün dışında bir konum seçin.'));
    beforeCommit();
    await atomicWrite(path.join(parent, path.basename(file)), bytes, beforeCommit);
  }

  async archive() {
    const archive = this.backupPath();
    await rename(this.workspace, archive);
    this.recovery = archive;
    this.hasWorkspace = false;
  }

  audit(action, reason) {
    const entry = JSON.stringify({ at: new Date().toISOString(), action,
      ...(LOCK_REASONS.has(reason) ? { reason } : {}) }) + '\n';
    const write = this.auditQueue.then(async () => {
      try {
        if ((await stat(this.auditPath)).size >= MAX_AUDIT) await rename(this.auditPath, this.auditPath + '.1');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await appendFile(this.auditPath, entry, { mode: 0o600 });
    });
    this.auditQueue = write.catch(() => { console.warn(tx('Yerel denetim günlüğü yazılamadı.')); });
    return this.auditQueue;
  }

  async save(doc, fileKey, salt, key, options = {}) {
    const bytes = encodeConfig(doc, fileKey, salt, key);
    if (options.backup) return this.importConfig(bytes, options.beforeCommit);
    await atomicWrite(this.workspace, bytes, options.beforeCommit);
    this.hasWorkspace = true;
  }
}
