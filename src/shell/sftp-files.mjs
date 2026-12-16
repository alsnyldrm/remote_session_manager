import path from 'node:path';
import { tx } from '../../renderer/static/js/language.js';
import { requireValue, UserError } from '../errors.mjs';

export function sftpError(error, operation) {
  if (error instanceof UserError) return error;
  switch (error.code) {
    case 2: case 10: return new UserError(404, tx('Uzak dosya veya klasör bulunamadı. Listeyi yenileyin.'));
    case 3: return new UserError(403, operation === 'remove'
      ? tx('Silme izni reddedildi. Üst klasörün yazma ve geçiş izinlerini kontrol edin.')
      : tx('SFTP erişimi reddedildi. Uzak dosya ve klasör izinlerini kontrol edin.'));
    case 6: case 7: case 'ECONNRESET': return new UserError(409, tx('SFTP bağlantısı kesildi. Yeniden bağlanın.'));
    case 8: return new UserError(400, tx('Sunucu bu SFTP işlemini desteklemiyor.'));
    case 11: return new UserError(409, tx('Hedef zaten var; farklı bir ad seçin.'));
    case 12: return new UserError(403, tx('Uzak dosya sistemi salt okunur.'));
    case 14: case 15: return new UserError(400, tx('Uzak diskte yer veya kota kalmadı.'));
    case 18: return new UserError(409, tx('Klasör boş değil. Listeyi yenileyin.'));
  }
  if (error.message === 'No response from server') return new UserError(409, tx('SFTP bağlantısı kesildi. Yeniden bağlanın.'));
  if (operation === 'remove') return new UserError(400, tx('Sunucu silme işlemini reddetti. Klasör içeriği değişmiş veya bir öğe kullanımda olabilir.'));
  if (operation === 'list') return new UserError(400, tx('Uzak klasör listelenemedi. Yolu ve okuma iznini kontrol edin.'));
  return new UserError(400, tx('SFTP sunucusu işlemi tamamlayamadı. Ayrıntılı hata bilgisi alınamadı.'));
}

function checkName(name) {
  requireValue(typeof name === 'string' && name && name !== '.' && name !== '..' &&
    !/[\/\0\uFFFD]/.test(name), tx('Güvenli olmayan dosya adı nedeniyle işlem durduruldu.'));
}
const display = value => JSON.stringify(value).replace(/[\u202a-\u202e\u2066-\u2069]/g, '');

// Refuse aliases of directories, including paths through a replaced symlink.
// SFTP v3 has no unlinkat, so check again after each directory listing.
export async function removeSelection({ directory, items, call, confirm, elevated, guard, progress = () => {} }) {
  requireValue(typeof directory === 'string' && directory.startsWith('/') &&
    path.posix.normalize(directory) === directory && !directory.includes('\0') &&
    Array.isArray(items) && items.length > 0, tx('Silinecek yolu ve seçimi kontrol edin.'));
  for (const item of items) {
    checkName(item?.name);
    requireValue(typeof item.dir === 'boolean', tx('Silinecek yolu ve seçimi kontrol edin.'));
  }
  const changed = tx('Hedef değişti. Listeyi yenileyip yeniden seçin.');
  const verify = async file => requireValue(await call('realpath', file) === file, changed, 409);
  await verify(directory);
  const paths = items.map(item => path.posix.join(directory, item.name));
  const warning = items.some(item => item.dir)
    ? tx('Seçilen öğeler, tüm alt klasörler ve gizli dosyalar kalıcı olarak silinecek. Bu işlem geri alınamaz.')
    : tx('Seçilen öğeler kalıcı olarak silinecek. Bu işlem geri alınamaz.');
  const detail = paths.slice(0, 10).map(display).join('\n') + (paths.length > 10 ? '\n…' : '');
  if (!await confirm?.(`${elevated ? '[sudo · root] ' : ''}${warning}\n${tx('Seçilen öğe sayısı')} · ${paths.length}`, detail)) return { cancelled: true };
  guard();
  let removed = 0, current;
  async function visit(file, expectedDir) {
    current = file;
    const attrs = await call('lstat', file);
    const dir = !attrs.isSymbolicLink() && attrs.isDirectory();
    requireValue(dir === expectedDir, changed, 409);
    if (dir) {
      await verify(file);
      const entries = await call('readdir', file);
      for (const entry of entries) {
        if (entry.filename === '.' || entry.filename === '..') continue;
        checkName(entry.filename);
        current = file;
        await visit(path.posix.join(file, entry.filename), entry.attrs.isDirectory() && !entry.attrs.isSymbolicLink());
      }
      current = file;
      await verify(file);
      await call('rmdir', file);
    } else {
      await verify(path.posix.dirname(file));
      await call('unlink', file);
    }
    progress(++removed);
  }
  try {
    for (const [i, file] of paths.entries()) {
      current = file;
      await verify(directory);
      await visit(file, items[i].dir);
    }
    return { removed };
  } catch (error) {
    const cause = sftpError(error, 'remove');
    if (cause.status === 423) throw cause;
    throw new UserError(cause.status, `${cause.message} ${display(current)}` +
      (removed ? `\n${tx('Daha önce silinen öğe sayısı')} · ${removed}` : ''));
  }
}
