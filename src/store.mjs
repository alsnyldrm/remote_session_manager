import { constants } from 'node:fs';
import { appendFile, copyFile, mkdir, open as openFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { checkVaultPassword, configPasswordKey, open, seal } from './crypto.mjs';
import { requireValue, UserError } from './errors.mjs';

const FORMAT = Buffer.from('RSMCFG\x01');
const CONTEXT = 'portable-workspace/v1';
export const CONFIG_SALT_BYTES = 32;
const HEADER_BYTES = FORMAT.length + CONFIG_SALT_BYTES;
const MAX_AUDIT = 1024 * 1024;
const LOCK_REASONS = new Set(['manual', 'timeout', 'screen', 'suspend', 'process', 'exit', 'vault_reset']);
export const MAX_CONFIG_BYTES = 64 * 1024 * 1024;

export async function readBounded(file, limit) {
  const handle = await openFile(file, 'r');
  try {
    const info = await handle.stat();
    requireValue(info.isFile() && info.size <= limit, 'Yerel veri dosyası geçersiz veya boyut sınırını aşıyor.');
    const output = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < output.length) {
      const { bytesRead } = await handle.read(output, offset, output.length - offset, offset);
      requireValue(bytesRead, 'Yerel veri dosyası okunurken değişti.');
      offset += bytesRead;
    }
    requireValue((await handle.stat()).size === info.size, 'Yerel veri dosyası okunurken değişti.');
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
    requireValue(bytes.length <= MAX_CONFIG_BYTES - 1024, 'Yerel çalışma alanı sınırı aşıldı.');
    return Buffer.concat([FORMAT, salt, seal(fileKey, CONTEXT, bytes)]);
  } finally { bytes.fill(0); }
}

export class FileStore {
  constructor(directory, hasWorkspace, hasLegacy) {
    this.directory = directory;
    this.hasWorkspace = hasWorkspace;
    this.hasLegacy = hasLegacy;
    this.auditQueue = Promise.resolve();
    this.auditPath = path.join(directory, 'audit.log');
    this.workspace = path.join(directory, 'workspace.rsmcfg');
  }

  static async initialize(directory) {
    await mkdir(directory, { mode: 0o700, recursive: true });
    const exists = (name) => stat(path.join(directory, name)).then(() => true, (error) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    const [hasWorkspace, hasLegacy] = await Promise.all([exists('workspace.rsmcfg'), exists('workspace.rsm')]);
    return new FileStore(directory, hasWorkspace, hasLegacy);
  }

  readConfig() { return readBounded(this.workspace, MAX_CONFIG_BYTES); }

  async unlock(password, config) {
    requireValue(checkVaultPassword(password), 'Kasa şifresini girin.');
    const bytes = config ?? await this.readConfig();
    requireValue(bytes.length <= MAX_CONFIG_BYTES && bytes.length >= HEADER_BYTES + 100
      && bytes.subarray(0, FORMAT.length).equals(FORMAT), 'Taşınabilir çalışma alanı dosyası geçersiz.');
    const salt = Buffer.from(bytes.subarray(FORMAT.length, HEADER_BYTES));
    const fileKey = await configPasswordKey(password, salt);
    let clear;
    try {
      try { clear = open(fileKey, CONTEXT, bytes.subarray(HEADER_BYTES)); }
      catch { throw new UserError(403, 'Kasa şifresi hatalı veya dosya hasarlı.'); }
      let payload;
      try { payload = JSON.parse(clear.toString('utf8')); }
      catch { throw new UserError(400, 'Çalışma alanı içeriği geçersiz.'); }
      const { doc, dataKey, transfer } = payload ?? {};
      requireValue(doc?.format === 3 && typeof doc.profile?.id === 'string' && doc.profile.prefs
        && ['folders', 'connections', 'credentials', 'recordings'].every((name) => Array.isArray(doc.space?.[name]))
        && typeof dataKey === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(dataKey), 'Çalışma alanı içeriği geçersiz.');
      requireValue(transfer === undefined || (typeof transfer?.settings === 'boolean' && typeof transfer.avatar === 'boolean'),
        'Aktarım kapsamı geçersiz.');
      return { doc, salt, fileKey, key: Buffer.from(dataKey, 'base64'), transfer };
    } catch (error) {
      fileKey.fill(0);
      throw error;
    } finally { clear?.fill(0); }
  }

  backupPath() { return path.join(this.directory, 'workspace-backup-' + randomUUID() + '.rsmcfg'); }

  async importConfig(bytes, beforeCommit) {
    if (this.hasWorkspace) await copyFile(this.workspace, this.backupPath(), constants.COPYFILE_EXCL);
    await atomicWrite(this.workspace, bytes, beforeCommit);
    this.hasWorkspace = true;
  }

  async writeExport(file, bytes, beforeCommit) {
    const [directory, parent] = await Promise.all([realpath(this.directory), realpath(path.dirname(file))]);
    const relative = path.relative(directory, parent);
    requireValue(relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative),
      'Dışa aktarım için kasa klasörünün dışında bir konum seçin.');
    beforeCommit();
    await atomicWrite(path.join(parent, path.basename(file)), bytes, beforeCommit);
  }

  async archive() {
    await rename(this.workspace, this.backupPath());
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
    this.auditQueue = write.catch(() => { console.warn('Yerel denetim günlüğü yazılamadı.'); });
    return this.auditQueue;
  }

  async save(doc, fileKey, salt, key, options = {}) {
    const bytes = encodeConfig(doc, fileKey, salt, key);
    if (options.backup) return this.importConfig(bytes, options.beforeCommit);
    await atomicWrite(this.workspace, bytes, options.beforeCommit);
    this.hasWorkspace = true;
  }
}
