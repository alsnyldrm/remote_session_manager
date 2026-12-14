import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { requireValue, UserError } from './errors.mjs';
import { PHOTO_LIMIT } from './profile-photo.mjs';
import { MAX_CONFIG_BYTES } from './store.mjs';

const API = 'https://api.github.com';
export const DEVICE_URL = 'https://github.com/login/device';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';
const CLIENT_ID = 'Ov23ct1pMqtKp28ohuw0';
const DESCRIPTION = 'Remote Session Manager vault backup';
const MANIFEST = 'workspace.rsmcfg.json';
const CHUNK = 512 * 1024;
const GIST_ID = /^[a-f0-9]{32}$/i;
const partName = (index) => 'workspace.rsmcfg.part-' + String(index + 1).padStart(3, '0') + '.base64';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function readResponse(response, limit) {
  const reader = response.body?.getReader();
  requireValue(reader, 'GitHub boş bir yanıt gönderdi.', 502);
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      requireValue(size <= limit, 'GitHub yanıtı boyut sınırını aşıyor.', 502);
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
}

function grantCredentials(grant) {
  const valid = (token) => typeof token === 'string' && /^[A-Za-z0-9_]{20,512}$/.test(token);
  requireValue(grant?.token_type === 'bearer' && valid(grant.access_token)
    && typeof grant.scope === 'string' && grant.scope.split(/[, ]+/).includes('gist'),
  'GitHub Gist izni alınamadı. GitHub’a yeniden bağlanın.', 401);
  return {
    access: grant.access_token,
    refresh: valid(grant.refresh_token) ? grant.refresh_token : null,
    expiresAt: Number.isSafeInteger(grant.expires_in) && grant.expires_in > 0 ? Date.now() + grant.expires_in * 1000 : null,
  };
}

export class GitHubBackup {
  constructor(fetcher = fetch, wait = delay) {
    this.fetch = fetcher;
    this.wait = wait;
  }

  async request(url, options, signal) {
    try {
      return await this.fetch(url, {
        ...options, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      });
    } catch { throw new UserError(502, 'GitHub bağlantısı kurulamadı veya zaman aşımına uğradı.'); }
  }

  async json(response, limit) {
    try { return JSON.parse(await readResponse(response, limit)); }
    catch { throw new UserError(502, 'GitHub yanıtı okunamadı.'); }
  }

  async oauth(url, fields, signal) {
    const response = await this.request(url, {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: CLIENT_ID, ...fields }),
    }, signal);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new UserError(502, 'GitHub yetkilendirme isteği tamamlanamadı.');
    }
    return this.json(response, 16 * 1024);
  }

  async api(route, access, signal, { method = 'GET', body, discard = false, missing = false, limit = 2 * 1024 * 1024 } = {}) {
    const response = await this.request(API + route, {
      method, headers: {
        Authorization: 'Bearer ' + access, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Remote-Session-Manager',
        ...(body && { 'Content-Type': 'application/json' }),
      }, body: body && JSON.stringify(body),
    }, signal);
    if (response.ok && !discard) return this.json(response, limit);
    await response.body?.cancel().catch(() => {});
    if (response.ok || (missing && response.status === 404)) return null;
    if (response.status === 401) throw new UserError(401, 'GitHub oturumu sona erdi. GitHub’a yeniden bağlanın.');
    if (response.status === 403 || response.status === 429) throw new UserError(403, 'GitHub Gist erişimini veya istek sınırını denetleyip tekrar deneyin.');
    throw new UserError(502, 'GitHub Gist işlemi tamamlanamadı. Bir süre sonra tekrar deneyin.');
  }

  async connect(signal, showCode) {
    const device = await this.oauth(DEVICE_URL + '/code', { scope: 'gist' }, signal);
    requireValue(device?.verification_uri === DEVICE_URL && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(device.user_code)
      && typeof device.device_code === 'string' && /^[a-zA-Z0-9_-]{20,512}$/.test(device.device_code)
      && Number.isSafeInteger(device.expires_in) && device.expires_in > 0 && device.expires_in <= 1800
      && Number.isSafeInteger(device.interval) && device.interval > 0 && device.interval <= 60,
    'GitHub cihaz kodu alınamadı. Yeniden bağlanmayı deneyin.', 502);
    const expiresAt = Date.now() + device.expires_in * 1000;
    await showCode(device.user_code);
    let interval = device.interval * 1000;
    while (Date.now() + interval < expiresAt) {
      await this.wait(interval, undefined, { signal });
      const grant = await this.oauth(TOKEN_URL,
        { device_code: device.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }, signal);
      if (grant.error === 'authorization_pending') continue;
      if (grant.error === 'slow_down') {
        interval = Math.max(interval + 5000, Number.isSafeInteger(grant.interval) ? grant.interval * 1000 : 0);
        continue;
      }
      if (grant.error === 'expired_token') break;
      requireValue(grant.error !== 'access_denied', 'GitHub bağlantısına izin verilmedi.', 403);
      const credentials = grantCredentials(grant);
      const user = await this.api('/user', credentials.access, signal);
      requireValue(user.type === 'User' && typeof user.login === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(user.login)
        && Number.isSafeInteger(user.id) && user.id > 0, 'Kişisel GitHub hesabı doğrulanamadı.', 403);
      return { login: user.login, accountId: user.id, credentials };
    }
    throw new UserError(408, 'GitHub bağlantı kodunun süresi doldu. Yeniden bağlanın.');
  }

  async refresh(credentials, signal) {
    if (!credentials.expiresAt || credentials.expiresAt > Date.now() + 60_000) return credentials;
    requireValue(credentials.refresh, 'GitHub oturumu sona erdi. GitHub’a yeniden bağlanın.', 401);
    return grantCredentials(await this.oauth(TOKEN_URL, { grant_type: 'refresh_token', refresh_token: credentials.refresh }, signal));
  }

  async avatar(accountId, signal) {
    requireValue(Number.isSafeInteger(accountId) && accountId > 0, 'GitHub hesabı geçersiz.');
    const response = await this.request('https://avatars.githubusercontent.com/u/' + accountId + '?s=256', {}, signal);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new UserError(502, 'GitHub profil resmi alınamadı.');
    }
    return readResponse(response, PHOTO_LIMIT);
  }

  owns(gist, target) {
    return gist?.public === false && gist.owner?.id === target.accountId && typeof gist.id === 'string' && GIST_ID.test(gist.id);
  }

  async upload(target, access, bytes, signal, guard) {
    requireValue(bytes.length > 0 && bytes.length <= MAX_CONFIG_BYTES && bytes.subarray(0, 7).equals(Buffer.from('RSMCFG\x01')),
      'Şifreli yedek dosyası geçersiz.');
    guard();
    const gist = await this.api('/gists', access, signal, { method: 'POST', body: {
      public: false, description: DESCRIPTION + ' (pending)',
      files: { 'README.txt': { content: 'Encrypted Remote Session Manager backup. Download using the app.' } },
    } });
    requireValue(this.owns(gist, target), 'Liste dışı GitHub yedeğinin sahibi doğrulanamadı.', 403);
    const path = '/gists/' + gist.id;
    const parts = Math.ceil(bytes.length / CHUNK);
    for (let index = 0; index < parts; index += 4) {
      const files = {};
      for (let part = index; part < Math.min(parts, index + 4); part++) {
        files[partName(part)] = { content: bytes.subarray(part * CHUNK, (part + 1) * CHUNK).toString('base64') };
      }
      const last = index + 4 >= parts;
      if (last) files[MANIFEST] = { content: JSON.stringify({ version: 1, parts, bytes: bytes.length, sha256: digest(bytes) }) };
      guard();
      await this.api(path, access, signal, { method: 'PATCH', discard: true, body: {
        files, ...(last && { description: DESCRIPTION }),
      } });
    }
    return { name: 'workspace.rsmcfg', gistId: gist.id };
  }

  async latest(target, access, signal) {
    for (let page = 1; ; page++) {
      const gists = await this.api('/gists?per_page=30&page=' + page, access, signal, { limit: 8 * 1024 * 1024 });
      requireValue(Array.isArray(gists), 'GitHub yedek listesi geçersiz.', 502);
      const found = gists.find((gist) => this.owns(gist, target) && gist.description === DESCRIPTION && gist.files?.[MANIFEST]);
      if (found) return found.id;
      if (gists.length < 30) return null;
    }
  }

  async download(target, access, signal) {
    const gistId = await this.latest(target, access, signal);
    requireValue(gistId, 'Bu GitHub hesabında tamamlanmış bir kasa yedeği bulunamadı.', 404);
    const gist = await this.api('/gists/' + gistId, access, signal, { limit: 2 * MAX_CONFIG_BYTES });
    requireValue(this.owns(gist, target) && gist.description === DESCRIPTION, 'GitHub yedek sahibi doğrulanamadı.', 403);
    const readPart = (name) => {
      const item = gist.files?.[name];
      requireValue(item && item.truncated === false && typeof item.content === 'string', 'GitHub yedeği eksik veya hasarlı.');
      return item.content;
    };
    let manifest;
    try { manifest = JSON.parse(readPart(MANIFEST)); }
    catch { throw new UserError(400, 'GitHub yedek bildirimi geçersiz.'); }
    requireValue(manifest?.version === 1 && Number.isSafeInteger(manifest.bytes) && manifest.bytes > 0
      && manifest.bytes <= MAX_CONFIG_BYTES && manifest.parts === Math.ceil(manifest.bytes / CHUNK)
      && /^[a-f0-9]{64}$/.test(manifest.sha256), 'GitHub yedek bildirimi geçersiz.');
    const chunks = [];
    for (let index = 0; index < manifest.parts; index++) {
      const text = readPart(partName(index));
      const expected = Math.min(CHUNK, manifest.bytes - index * CHUNK);
      requireValue(text.length === 4 * Math.ceil(expected / 3) && /^[A-Za-z0-9+/]+={0,2}$/.test(text), 'GitHub yedek parçası geçersiz.');
      const bytes = Buffer.from(text, 'base64');
      requireValue(bytes.length === expected, 'GitHub yedek parçası eksik.');
      chunks.push(bytes);
    }
    const bytes = Buffer.concat(chunks, manifest.bytes);
    requireValue(digest(bytes) === manifest.sha256 && bytes.subarray(0, 7).equals(Buffer.from('RSMCFG\x01')),
      'GitHub yedeğinin bütünlüğü doğrulanamadı.');
    return bytes;
  }
}
