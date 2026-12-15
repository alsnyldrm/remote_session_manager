import { tx } from '../renderer/static/js/language.js';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { openText, sealText } from './crypto.mjs';
import { requireValue, UserError } from './errors.mjs';
import { atomicWrite, readBounded } from './store.mjs';

export function windowsUpdateProtector(helper) {
  const transform = (operation, bytes) => new Promise((resolve, reject) => {
    const child = execFile(helper, [operation], {
      encoding: 'buffer', windowsHide: true, timeout: 5000, maxBuffer: 4096,
    }, (error, result) => {
      if (error || !result.length) {
        result?.fill(0);
        reject(new UserError(409, tx('Windows, güncelleme cihaz anahtarını işleyemedi.')));
        return;
      }
      resolve(result);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
  return {
    seal: (key) => transform('--protect-update-key', key),
    open: (wrapped) => transform('--unprotect-update-key', wrapped),
  };
}

export function updateToken(input) {
  const token = typeof input === 'string' ? input.trim() : '';
  requireValue(/^[A-Za-z0-9._~-]{20,512}$/.test(token), tx('Bu cihazdaki GitHub güncelleme yetkisi geçersiz.'));
  return token;
}

async function readRecord(file) {
  try {
    return JSON.parse((await readBounded(file, 8192)).toString('utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export class UpdateAccess {
  constructor(directory, { repository, private: privateChannel }, { protector, openLegacy, managedToken } = {}) {
    this.directory = directory;
    this.file = path.join(directory, 'installation.json');
    this.legacyFile = path.join(directory, 'channel.json');
    this.repository = repository.toLowerCase();
    this.context = 'github-updates-device/v1/' + this.repository;
    this.privateChannel = privateChannel;
    this.protector = protector;
    this.openLegacy = openLegacy;
    this.managedToken = managedToken;
  }

  async token(guard, vaultKey) {
    if (!this.privateChannel) return {};
    const managed = this.managedToken ? updateToken(this.managedToken) : undefined;
    let unreadable = false;
    const record = this.protector ? await readRecord(this.file).catch((error) => {
      if (!managed && !(error instanceof SyntaxError)) throw error;
      unreadable = true;
      return null;
    }) : null;
    const current = typeof record?.repository === 'string' && record.repository.toLowerCase() === this.repository ? record : null;
    let deviceKey, stored;
    try {
      if (current && Object.hasOwn(current, 'sealedToken')) {
        try {
          const wrapped = Buffer.from(current.wrappedKey, 'base64');
          if (current.format === 2) deviceKey = await this.protector.open(wrapped);
          else if (current.format === 1) deviceKey = this.openLegacy?.(wrapped);
          requireValue(deviceKey?.length === 32, tx('Güncelleme cihaz anahtarı geçersiz.'));
          stored = updateToken(openText(deviceKey, this.context, current.sealedToken));
        } catch {
          unreadable = true;
          deviceKey?.fill(0);
          deviceKey = undefined;
        }
      }
      const legacy = managed || stored ? null : await readRecord(this.legacyFile);
      const legacyToken = typeof legacy?.repository === 'string' && legacy.repository.toLowerCase() === this.repository && legacy.sealedAccessToken;
      const needsUnlock = Boolean(legacyToken && !vaultKey);
      let migrated;
      if (legacyToken && vaultKey) {
        try {
          migrated = updateToken(openText(vaultKey, 'github-releases-access/v1/' + this.repository, legacyToken));
        } catch {
          throw new UserError(409, tx('Eski güncelleme yetkisi bu kasayla açılamadı. Kurulum yöneticisine başvurun.'));
        }
      }
      const accessToken = managed || stored || migrated;
      guard();
      if (!accessToken) return unreadable ? { needsUnlock, unreadable } : { needsUnlock };
      if (this.protector && (current?.format !== 2 || accessToken !== stored)) {
        deviceKey ??= randomBytes(32);
        const data = {
          format: 2,
          repository: this.repository,
          wrappedKey: (await this.protector.seal(deviceKey)).toString('base64'),
          sealedToken: sealText(deviceKey, this.context, accessToken),
        };
        await mkdir(this.directory, { mode: 0o700, recursive: true });
        await atomicWrite(this.file, JSON.stringify(data), guard);
        guard();
      }
      if (managed && this.protector) this.managedToken = undefined;
      return { accessToken, needsUnlock };
    } finally {
      deviceKey?.fill(0);
    }
  }
}
