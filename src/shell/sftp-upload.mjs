import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { tx } from '../../renderer/static/js/language.js';
import { requireValue, UserError } from '../errors.mjs';
import { checkName, sftpError } from './sftp-files.mjs';

export async function uploadSelection({ sources, directory, guard, call, confirm, send, progress }) {
  const result = { files: 0, folders: 0, skipped: 0 };
  const changed = tx('Hedef değişti. Listeyi yenileyip yeniden seçin.');
  let current;
  const verify = async target => requireValue(await call('realpath', target) === target, changed, 409);
  async function inspect(target) {
    try { return await call('lstat', target); }
    catch (error) { if (error.code !== 2) throw error; }
  }
  async function copy(local, parent, relative, root) {
    guard();
    const name = path.basename(local);
    checkName(name);
    const target = path.posix.join(parent, name);
    current = target;
    const info = await lstat(local);
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) {
      result.skipped++;
      return;
    }
    // Check the local boundary again after waiting for remote operations or user input.
    const source = await realpath(local);
    const base = root ?? source;
    const checkLocal = async () => {
      const actual = await realpath(local);
      const within = path.relative(base, actual);
      requireValue(actual === source && !path.isAbsolute(within) && within !== '..' && !within.startsWith('..' + path.sep),
        tx('Yerel kaynak değişti. Yükleme durduruldu.'), 409);
      guard();
    };
    await checkLocal();
    const existing = await inspect(target);
    requireValue(!existing?.isSymbolicLink(), tx('Sembolik bağlantının üzerine yükleme yapılamaz.'), 409);
    if (info.isDirectory()) {
      progress(relative);
      if (existing) {
        requireValue(existing.isDirectory(), tx('Hedefte aynı adlı bir dosya var.'), 409);
      } else {
        await verify(parent);
        await call('mkdir', target);
      }
      await verify(target);
      result.folders++;
      await checkLocal();
      const children = await readdir(local);
      for (const child of children) {
        checkName(child);
        await copy(path.join(local, child), target, relative + '/' + child, base);
      }
      return;
    }
    if (existing) {
      requireValue(existing.isFile(), tx('Hedefte aynı adlı bir klasör veya özel dosya var.'), 409);
      if (!await confirm?.(tx('Uzak dosyanın üzerine yazılsın mı?') + '\n' + JSON.stringify(target))) {
        guard();
        result.skipped++;
        return;
      }
      guard();
      requireValue((await inspect(target))?.isFile(), changed, 409);
    }
    await verify(parent);
    await checkLocal();
    await send(local, target, relative, info.size, !!existing);
    result.files++;
  }
  try {
    const parent = await call('realpath', directory);
    requireValue(parent.startsWith('/') && (!directory.startsWith('/') || parent === directory), changed, 409);
    for (const local of sources) await copy(local, parent, path.basename(local), null);
    guard();
    return result;
  } catch (error) {
    guard();
    const cause = typeof error.code === 'string' && ['ENOENT', 'EPERM', 'EACCES', 'ENOTDIR'].includes(error.code)
      ? new UserError(400, tx('Yerel dosya veya klasör okunamadı.'))
      : sftpError(error, 'upload');
    if (!current || cause.status === 423) throw cause;
    throw new UserError(cause.status, cause.message + ' ' + JSON.stringify(current));
  }
}
